from __future__ import annotations

import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import main  # noqa: E402
from auth import ACCOUNTS  # noqa: E402
from db import DEFAULT_MENU  # noqa: E402
from models import CreateOrderRequest, OrderItemInput, OrderStatus, VerifyPaymentRequest  # noqa: E402
from offers import PREORDER_SLOTS  # noqa: E402


class FakePreorderSim:
    def __init__(self) -> None:
        self.riders = {"RIDER-01": {"id": "RIDER-01", "name": "Ravi", "status": "AVAILABLE", "order_id": None, "order_ids": []}}

    def request_rider(self, order: dict) -> str:
        self.riders["RIDER-01"]["order_id"] = order["id"]
        self.riders["RIDER-01"]["order_ids"] = [order["id"]]
        return "RIDER-01"

    def assign_specific_rider(self, rider_id: str, order: dict) -> str:
        return self.request_rider(order)

    def route_distance(self, canteen: str, destination: str) -> float:
        return 300.0

    def remaining_meters(self, rider_id: str) -> float:
        return 120.0

    def release(self, rider_id: str, order_id: str | None = None) -> None:
        self.riders["RIDER-01"]["order_id"] = None
        self.riders["RIDER-01"]["order_ids"] = []

    def snapshot(self) -> dict:
        return {"type": "live", "riders": [], "routes": []}


class OffersAndPreorderTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        main.orders.clear()
        main.dispatcher.reset_for_tests()
        main.menu[:] = [dict(item) for item in DEFAULT_MENU]
        main.simulator = FakePreorderSim()

    async def test_offers_catalog_and_first_order_coupon(self) -> None:
        student = ACCOUNTS["CB.SC.U4AIE24220"]
        offers_res = await main.get_offers(account=student)
        codes = {o["code"] for o in offers_res["offers"]}
        self.assertEqual(codes, {"CAMPUSFIRST", "TEA10", "AMRITA20", "FEAST50"})
        self.assertTrue(offers_res["first_order_eligible"])
        self.assertEqual(offers_res["preorder_min_subtotal"], 200)

        # First order gets 25 INR off delivery via CAMPUSFIRST (Veg Sandwich = 45 + 25 - 25 = 45)
        order = await main.create_order(
            CreateOrderRequest(
                canteen="Main Canteen",
                destination="Amritam Gate",
                coupon_code="CAMPUSFIRST",
                items=[OrderItemInput(item_id=4, quantity=1)],
            ),
            account=student,
        )
        self.assertEqual(order["subtotal"], 45)
        self.assertEqual(order["discount_amount"], 25)
        self.assertEqual(order["coupon_code"], "CAMPUSFIRST")
        self.assertEqual(order["total"], 45)

        # Simulate completion of first order -> CAMPUSFIRST cannot be reused on second order
        main.orders[order["id"]]["status"] = OrderStatus.DELIVERED.value
        with self.assertRaises(HTTPException) as ctx:
            await main.create_order(
                CreateOrderRequest(
                    canteen="Main Canteen",
                    destination="Amritam Gate",
                    coupon_code="CAMPUSFIRST",
                    items=[OrderItemInput(item_id=4, quantity=1)],
                ),
                account=student,
            )
        self.assertEqual(ctx.exception.status_code, 422)

    async def test_preorder_strictly_above_200_and_feast50_coupon(self) -> None:
        student = ACCOUNTS["CB.SC.U4AIE24220"]

        # Item 19 = Chicken Biryani (120 INR). Qty 1 = 120 INR (<= 200) -> Preorder blocked!
        with self.assertRaises(HTTPException) as low_ctx:
            await main.create_order(
                CreateOrderRequest(
                    canteen="Main Canteen",
                    destination="Amritam Gate",
                    is_preorder=True,
                    preorder_slot=PREORDER_SLOTS[0],
                    items=[OrderItemInput(item_id=19, quantity=1)],
                ),
                account=student,
            )
        self.assertEqual(low_ctx.exception.status_code, 422)

        # Qty 2 Chicken Biryani = 240 INR (> 200) -> Preorder + FEAST50 accepted!
        with patch.dict(os.environ, {"RAZORPAY_KEY_ID": "", "RAZORPAY_KEY_SECRET": ""}, clear=False):
            preorder = await main.create_order(
                CreateOrderRequest(
                    canteen="Main Canteen",
                    destination="Amritam Gate",
                    is_preorder=True,
                    preorder_slot=PREORDER_SLOTS[1],
                    coupon_code="FEAST50",
                    items=[OrderItemInput(item_id=19, quantity=2)],
                ),
                account=student,
            )
            self.assertTrue(preorder["is_preorder"])
            self.assertEqual(preorder["preorder_slot"], PREORDER_SLOTS[1])
            self.assertEqual(preorder["subtotal"], 240)
            self.assertEqual(preorder["discount_amount"], 50)
            self.assertEqual(preorder["total"], 215)  # 240 + 25 - 50

            ses = await main.create_order_payment(preorder["id"], account=student)
            paid = await main.verify_order_payment(
                preorder["id"],
                VerifyPaymentRequest(
                    gateway_order_id=ses["gateway_order_id"],
                    payment_id=ses["sandbox_payment_id"],
                    signature=ses["sandbox_signature"],
                    payment_app="Google Pay",
                ),
                account=student,
            )
            self.assertEqual(paid["status"], OrderStatus.PREPARING.value)
            self.assertIn("Preorder Hold", paid["jit_state"])


if __name__ == "__main__":
    unittest.main()
