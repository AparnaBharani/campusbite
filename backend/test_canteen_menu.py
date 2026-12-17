from __future__ import annotations

import sys
import unittest
from pathlib import Path

from fastapi import HTTPException

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import main  # noqa: E402
from auth import ACCOUNTS  # noqa: E402
from db import DEFAULT_MENU  # noqa: E402
from models import (  # noqa: E402
    BulkMenuAvailabilityRequest,
    CreateMenuItemRequest,
    CreateOrderRequest,
    OrderItemInput,
    UpdateMenuItemRequest,
)


class CanteenMenuTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        main.orders.clear()
        main.dispatcher.reset_for_tests()
        main.menu[:] = [dict(item) for item in DEFAULT_MENU]

    def tearDown(self) -> None:
        main.menu[:] = [dict(item) for item in DEFAULT_MENU]

    async def test_canteen_partner_permissions_across_mc_it_mba(self) -> None:
        it_partner = ACCOUNTS["IT"]
        mba_partner = ACCOUNTS["MBA"]
        mc_partner = ACCOUNTS["MC"]

        # IT partner can add to IT Canteen, cannot add to MBA Canteen or Main Canteen
        created = await main.create_menu_item(
            CreateMenuItemRequest(
                canteen="IT Canteen",
                name="IT Special Noodles",
                price=65,
                category="Meals",
                vegetarian=True,
                prep_minutes=9,
                available=True,
            ),
            account=it_partner,
        )
        self.assertEqual(created["canteen"], "IT Canteen")
        self.assertEqual(created["prep_minutes"], 9)

        with self.assertRaises(HTTPException) as ctx_mba:
            await main.create_menu_item(
                CreateMenuItemRequest(canteen="MBA Canteen", name="Unauthorized Dish", price=50),
                account=it_partner,
            )
        self.assertEqual(ctx_mba.exception.status_code, 403)

        with self.assertRaises(HTTPException) as ctx_mc:
            await main.update_menu_item(created["id"], UpdateMenuItemRequest(price=99), account=mba_partner)
        self.assertEqual(ctx_mc.exception.status_code, 403)

        # MC partner manages Main Canteen cleanly
        mc_item = await main.create_menu_item(
            CreateMenuItemRequest(canteen="Main Canteen", name="MC Fresh Wrap", price=75, category="Rolls", prep_minutes=6),
            account=mc_partner,
        )
        self.assertEqual(mc_item["canteen"], "Main Canteen")

    async def test_edit_prep_time_stock_toggle_and_delete(self) -> None:
        mba = ACCOUNTS["MBA"]
        student = ACCOUNTS["CB.SC.U4AIE24220"]

        created = await main.create_menu_item(
            CreateMenuItemRequest(canteen="MBA Canteen", name="MBA Brownie", price=55, category="Snacks", prep_minutes=4),
            account=mba,
        )
        # Duplicate name blocked
        with self.assertRaises(HTTPException) as dup_ctx:
            await main.create_menu_item(
                CreateMenuItemRequest(canteen="MBA Canteen", name="mba brownie", price=60),
                account=mba,
            )
        self.assertEqual(dup_ctx.exception.status_code, 409)

        # Edit price & prep_minutes -> reflected on student order creation
        edited = await main.update_menu_item(
            created["id"],
            UpdateMenuItemRequest(price=60, prep_minutes=11),
            account=mba,
        )
        self.assertEqual(edited["price"], 60)
        self.assertEqual(edited["prep_minutes"], 11)

        order = await main.create_order(
            CreateOrderRequest(
                canteen="MBA Canteen",
                destination="Amritam Gate",
                items=[OrderItemInput(item_id=created["id"], quantity=2)],
            ),
            account=student,
        )
        self.assertEqual(order["prep_minutes"], 11)
        self.assertEqual(order["total"], 156)  # 2 * 60 + 5 pkg + 25 delivery + 6 GST (5%)

        # Clear active order and bulk pause MBA menu -> ordering unavailable item returns 422
        main.orders.clear()
        paused = await main.bulk_menu_availability(
            BulkMenuAvailabilityRequest(canteen="MBA Canteen", available=False),
            account=mba,
        )
        self.assertGreater(paused["updated_count"], 0)
        with self.assertRaises(HTTPException) as unavail_ctx:
            await main.create_order(
                CreateOrderRequest(
                    canteen="MBA Canteen",
                    destination="Amritam Gate",
                    items=[OrderItemInput(item_id=created["id"], quantity=1)],
                ),
                account=student,
            )
        self.assertEqual(unavail_ctx.exception.status_code, 422)

        # Delete custom item cleanly
        deleted = await main.delete_menu_item(created["id"], account=mba)
        self.assertTrue(deleted["deleted"])
        self.assertFalse(any(i["id"] == created["id"] for i in main.menu))

    async def test_veg_nonveg_and_swiggy_menu_filters(self) -> None:
        veg_items = await main.get_menu(vegetarian=True)
        nonveg_items = await main.get_menu(vegetarian=False)
        self.assertTrue(all(item["vegetarian"] is True for item in veg_items))
        self.assertTrue(all(item["vegetarian"] is False for item in nonveg_items))
        self.assertEqual(len(nonveg_items), 4)
        self.assertFalse(any(i["canteen"] == "MBA Canteen" and not i["vegetarian"] for i in await main.get_menu()))

        budget_sorted = await main.get_menu(canteen="Main Canteen", max_price=80, sort_by="price_asc")
        self.assertTrue(all(item["price"] <= 80 for item in budget_sorted))
        self.assertEqual([item["price"] for item in budget_sorted], sorted(item["price"] for item in budget_sorted))

        fast_rated = await main.get_menu(min_rating=4.5, max_prep=5)
        self.assertTrue(all(item["rating"] >= 4.5 and item["prep_minutes"] <= 5 for item in fast_rated))


if __name__ == "__main__":
    unittest.main()
