from __future__ import annotations

import os
import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from fastapi import HTTPException  # noqa: E402

import auth  # noqa: E402
import main  # noqa: E402
from db import DEFAULT_MENU  # noqa: E402
from recommendations import predict_demand  # noqa: E402
from redis_cache import enforce_rate_limit  # noqa: E402
from search_engine import infer_meal_category, search_menu_items  # noqa: E402


class UnifiedFeatureTests(unittest.IsolatedAsyncioTestCase):
    def test_hybrid_semantic_and_intent_search(self) -> None:
        self.assertEqual(infer_meal_category("something for breakfast"), "Meals")
        self.assertEqual(infer_meal_category("evening snacks"), "Snacks")
        self.assertEqual(infer_meal_category("thirsty need a cool drink"), "Drinks")

        drinks = search_menu_items("thirsty refreshing drink", DEFAULT_MENU)
        self.assertTrue(drinks)
        self.assertEqual(drinks[0]["category"], "Drinks")

        exact = search_menu_items("Paneer Roll", DEFAULT_MENU)
        self.assertTrue(exact)
        self.assertEqual(exact[0]["name"], "Paneer Roll")
        self.assertEqual(exact[0]["matched_by"], "exact-name")

    def test_demand_forecast_weights_recent_ist_slots(self) -> None:
        now = datetime(2026, 12, 13, 7, 0, tzinfo=timezone.utc)  # 12:30 IST Sunday
        history = [
            {"menu_item_id": 5, "occurred_at": now - timedelta(days=1), "quantity": 2},
            {"menu_item_id": 5, "occurred_at": now - timedelta(days=7), "quantity": 4},
            {"menu_item_id": 5, "occurred_at": now - timedelta(days=14), "quantity": 3},
            {"menu_item_id": 5, "occurred_at": now - timedelta(days=21), "quantity": 3},
            {"menu_item_id": 9, "occurred_at": now - timedelta(days=20, hours=5), "quantity": 2},
            {"menu_item_id": 99, "occurred_at": now - timedelta(days=45), "quantity": 10},  # Stale >28d ignored
        ]
        preds = predict_demand(history, target=now)
        ids = [p["menu_item_id"] for p in preds]
        self.assertEqual(ids[0], 5)
        self.assertNotIn(99, ids)

    async def test_auth_logout_revocation_and_staff_password_enforcement(self) -> None:
        with patch.dict(os.environ, {"DEMO_STUDENT_PASSWORD": "demo-pass"}, clear=False):
            tok, acc = await auth.login("CB.SC.U4AIE24220", "demo-pass")
        self.assertIsNotNone(await auth.resolve_session(tok))
        await auth.logout_session(tok)
        self.assertIsNone(await auth.resolve_session(tok))

        with patch.dict(os.environ, {"ENFORCE_STAFF_PASSWORDS": "true"}, clear=False):
            with self.assertRaises(HTTPException) as exc:
                await auth.login("Admin1")
            self.assertEqual(exc.exception.status_code, 401)
            await auth.set_account_password(auth.ACCOUNTS["Admin1"], "StrongPass123!")
            tok_admin, admin_acc = await auth.login("Admin1", "StrongPass123!")
            self.assertEqual(admin_acc.role.value, "ADMIN")
            self.assertTrue(tok_admin)
            # Reset memory password_hash for isolation of subsequent tests.
            auth._MEM_USERS["admin1"]["password_hash"] = None

    async def test_rate_limit_blocks_after_threshold(self) -> None:
        key = f"unit-test-{os.getpid()}"
        self.assertTrue(await enforce_rate_limit(key, 2, 60))
        self.assertTrue(await enforce_rate_limit(key, 2, 60))
        self.assertFalse(await enforce_rate_limit(key, 2, 60))


if __name__ == "__main__":
    unittest.main()
