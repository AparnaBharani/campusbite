from __future__ import annotations

import sys
import unittest
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import main  # noqa: E402
from auth import ACCOUNTS  # noqa: E402
from db import DEFAULT_MENU  # noqa: E402
from models import CreateOrderRequest, CreateReviewRequest, OrderItemInput, OrderStatus  # noqa: E402
from store import reset_parity_memory  # noqa: E402


class ReviewsAndRecommendationsTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        main.orders.clear()
        reset_parity_memory()
        main.dispatcher.reset_for_tests()
        main.menu[:] = [dict(item) for item in DEFAULT_MENU]

    async def test_delivery_review_updates_personalized_recommendations(self) -> None:
        student = ACCOUNTS["CB.SC.U4AIE24220"]

        # Create a delivered order with MBA Masala Dosa (id=6) and another low-rated dish
        liked_order = await main.create_order(
            CreateOrderRequest(
                canteen="MBA Canteen",
                destination="Amritam Gate",
                items=[OrderItemInput(item_id=6, quantity=1)],
            ),
            account=student,
        )
        main.orders[liked_order["id"]]["status"] = OrderStatus.DELIVERED.value
        main.orders[liked_order["id"]]["rider_id"] = "RIDER-01"

        review = await main.review_order(
            liked_order["id"],
            CreateReviewRequest(
                food_rating=5,
                rider_rating=5,
                tags=["Hot & Fresh", "Fast Delivery"],
                comment="Crisp dosa and super fast gate drop",
            ),
            account=student,
        )
        self.assertEqual(review["food_rating"], 5)
        self.assertEqual(main.orders[liked_order["id"]]["review"]["food_rating"], 5)

        # Also simulate a poorly rated past delivery for Item 4 (Veg Sandwich)
        disliked_order = await main.create_order(
            CreateOrderRequest(
                canteen="Main Canteen",
                destination="Amritam Gate",
                items=[OrderItemInput(item_id=4, quantity=1)],
            ),
            account=student,
        )
        main.orders[disliked_order["id"]]["status"] = OrderStatus.DELIVERED.value
        main.orders[disliked_order["id"]]["rider_id"] = "RIDER-02"
        await main.review_order(
            disliked_order["id"],
            CreateReviewRequest(food_rating=1, rider_rating=4, tags=[], comment="Cold sandwich"),
            account=student,
        )

        recs = await main.get_recommendations(account=student)
        self.assertEqual(recs["signals_used"]["delivered_orders"], 2)
        self.assertEqual(recs["signals_used"]["reviews"], 2)
        rec_items = recs["items"]
        self.assertTrue(any(item["id"] == 6 and item["personalized"] for item in rec_items))
        dosa_rec = next(item for item in rec_items if item["id"] == 6)
        self.assertIn("★5", dosa_rec["reason"])
        self.assertEqual(dosa_rec["past_rating"], 5.0)
        # Disliked item 4 should not appear before the 5-star liked item
        if any(item["id"] == 4 for item in rec_items):
            idx_4 = next(i for i, x in enumerate(rec_items) if x["id"] == 4)
            idx_6 = next(i for i, x in enumerate(rec_items) if x["id"] == 6)
            self.assertLess(idx_6, idx_4)


if __name__ == "__main__":
    unittest.main()
