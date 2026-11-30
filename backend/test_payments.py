from __future__ import annotations

import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import main  # noqa: E402
import payments  # noqa: E402
from auth import ACCOUNTS  # noqa: E402
from models import AcceptOrderRequest, CancelOrderRequest, CancelReason, CreateOrderRequest, OrderItemInput, OrderStatus, VerifyPaymentRequest  # noqa: E402


class FakeSimulator:
    def __init__(self) -> None:
        self.riders = {"RIDER-01": {"name": "Ravi", "status": "AVAILABLE"}}

    def request_rider(self, order: dict) -> str:
        return "RIDER-01"

    def route_distance(self, canteen: str, destination: str) -> float:
        return 420.0

    def remaining_meters(self, rider_id: str) -> float:
        return 420.0

    def snapshot(self) -> dict:
        return {"type": "live", "riders": [], "routes": []}

    def release(self, rider_id: str) -> None:
        pass


class PaymentFlowTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        main.orders.clear()
        main.simulator = FakeSimulator()

    def test_config_modes_and_signatures(self) -> None:
        with patch.dict(os.environ, {"RAZORPAY_KEY_ID": "", "RAZORPAY_KEY_SECRET": ""}, clear=False):
            cfg = payments.get_payment_config()
            self.assertEqual(cfg.mode, "sandbox")
            sig = payments.sign_razorpay_payload(cfg.key_secret, "order_1", "pay_1")
            self.assertTrue(payments.verify_razorpay_signature(cfg.key_secret, "order_1", "pay_1", sig))
            self.assertFalse(payments.verify_razorpay_signature(cfg.key_secret, "order_1", "pay_1", "0" * 64))

        with patch.dict(
            os.environ,
            {"RAZORPAY_KEY_ID": "rzp_test_123", "RAZORPAY_KEY_SECRET": "secret_abc"},
            clear=False,
        ):
            cfg = payments.get_payment_config()
            self.assertEqual(cfg.mode, "razorpay")
            self.assertEqual(cfg.key_mode, "test")
            self.assertEqual(cfg.key_id, "rzp_test_123")

        with patch.dict(
            os.environ,
            {"RAZORPAY_KEY_ID": "rzp_live_999", "RAZORPAY_KEY_SECRET": "secret_live"},
            clear=False,
        ):
            cfg = payments.get_payment_config()
            self.assertEqual(cfg.mode, "razorpay")
            self.assertEqual(cfg.key_mode, "live")

        self.assertEqual(payments.infer_upi_app("alice@okicici"), "Google Pay")
        self.assertEqual(payments.infer_upi_app("bob@ybl"), "PhonePe")
        self.assertEqual(payments.infer_upi_app("carol@paytm"), "Paytm")
        self.assertEqual(payments.infer_upi_app("dave@upi"), "BHIM UPI")

    def test_upi_uri_format(self) -> None:
        uri = payments.build_upi_uri("campusbite@okicici", "Campus Connect", 95, "ORD123", "Main Canteen")
        self.assertTrue(uri.startswith("upi://pay?"))
        self.assertIn("pa=campusbite%40okicici", uri)
        self.assertIn("am=95.00", uri)
        self.assertIn("cu=INR", uri)
        self.assertIn("tr=ORD123", uri)

    async def test_sandbox_create_and_verify_payment(self) -> None:
        student = ACCOUNTS["CB.SC.U4AIE24220"]
        canteen = ACCOUNTS["MC"]

        with patch.dict(os.environ, {"RAZORPAY_KEY_ID": "", "RAZORPAY_KEY_SECRET": ""}, clear=False):
            order = await main.create_order(
                CreateOrderRequest(
                    canteen="Main Canteen",
                    destination="Amritam Gate",
                    items=[OrderItemInput(item_id=4, quantity=1)],
                ),
                account=student,
            )
            order_id = order["id"]
            await main.accept_order(order_id, AcceptOrderRequest(prep_minutes=6), account=canteen)

            session = await main.create_order_payment(order_id, account=student)
            self.assertEqual(session["mode"], "sandbox")
            self.assertEqual(session["amount"], 7000)  # 45 + 25 = 70 INR -> 7000 paise
            self.assertIsNotNone(session["sandbox_payment_id"])
            self.assertIsNotNone(session["sandbox_signature"])

            with self.assertRaises(main.HTTPException) as bad_sig:
                await main.verify_order_payment(
                    order_id,
                    VerifyPaymentRequest(
                        gateway_order_id=session["gateway_order_id"],
                        payment_id=session["sandbox_payment_id"],
                        signature="f" * 64,
                        payment_app="Google Pay",
                    ),
                    account=student,
                )
            self.assertEqual(bad_sig.exception.status_code, 400)

            verified = await main.verify_order_payment(
                order_id,
                VerifyPaymentRequest(
                    gateway_order_id=session["gateway_order_id"],
                    payment_id=session["sandbox_payment_id"],
                    signature=session["sandbox_signature"],
                    payment_app="Google Pay",
                    upi_id="student@okicici",
                ),
                account=student,
            )
            self.assertEqual(verified["payment_status"], "PAID")
            self.assertEqual(verified["payment_app"], "Google Pay")
            self.assertEqual(verified["upi_id"], "student@okicici")
            self.assertEqual(verified["status"], OrderStatus.PREPARING_AWAITING_RIDER.value)
            self.assertEqual(verified["rider_id"], "RIDER-01")
            self.assertIsNotNone(verified["otp"])

    async def test_single_active_order_and_pay_before_canteen_accept(self) -> None:
        student = ACCOUNTS["CB.SC.U4AIE24220"]
        canteen = ACCOUNTS["MC"]

        with patch.dict(os.environ, {"RAZORPAY_KEY_ID": "", "RAZORPAY_KEY_SECRET": ""}, clear=False):
            first = await main.create_order(
                CreateOrderRequest(
                    canteen="Main Canteen",
                    destination="Gargi Bhavanam",
                    items=[OrderItemInput(item_id=4, quantity=1)],
                ),
                account=student,
            )

            # Second active order must be blocked.
            with self.assertRaises(main.HTTPException) as dup_exc:
                await main.create_order(
                    CreateOrderRequest(
                        canteen="Main Canteen",
                        destination="Gargi Bhavanam",
                        items=[OrderItemInput(item_id=4, quantity=1)],
                    ),
                    account=student,
                )
            self.assertEqual(dup_exc.exception.status_code, 409)

            # Student pays immediately while order is PLACED.
            session = await main.create_order_payment(first["id"], account=student)
            paid = await main.verify_order_payment(
                first["id"],
                VerifyPaymentRequest(
                    gateway_order_id=session["gateway_order_id"],
                    payment_id=session["sandbox_payment_id"],
                    signature=session["sandbox_signature"],
                    payment_app="PhonePe",
                ),
                account=student,
            )
            self.assertEqual(paid["payment_status"], "PAID")
            self.assertEqual(paid["payment_app"], "PhonePe")
            self.assertEqual(paid["status"], OrderStatus.PLACED.value)

            # Canteen accepting a pre-paid order dispatches rider immediately.
            accepted = await main.accept_order(first["id"], AcceptOrderRequest(prep_minutes=6), account=canteen)
            self.assertEqual(accepted["status"], OrderStatus.PREPARING_AWAITING_RIDER.value)
            self.assertEqual(accepted["rider_id"], "RIDER-01")
            self.assertNotIn("otp", accepted)
            self.assertIsNotNone(main.orders[first["id"]]["otp"])

            # Once cancelled, student can place a new order and cancel it while unpaid.
            await main.cancel_order(first["id"], CancelOrderRequest(reason=CancelReason.FOOD_OVER), account=canteen)
            second = await main.create_order(
                CreateOrderRequest(
                    canteen="Main Canteen",
                    destination="Amritam Gate",
                    items=[OrderItemInput(item_id=4, quantity=1)],
                ),
                account=student,
            )
            cancelled = await main.cancel_order(
                second["id"],
                CancelOrderRequest(reason=CancelReason.STUDENT_CANCELLED),
                account=student,
            )
            self.assertEqual(cancelled["status"], OrderStatus.CANCELLED.value)


if __name__ == "__main__":
    unittest.main()
