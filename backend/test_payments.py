from __future__ import annotations

import os
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import patch

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import main  # noqa: E402
import payments  # noqa: E402
from store import reset_parity_memory  # noqa: E402
import auth  # noqa: E402
from auth import ACCOUNTS, login, register_student, request_email_otp, resolve_session  # noqa: E402
from models import (  # noqa: E402
    AcceptOrderRequest,
    CancelOrderRequest,
    CancelReason,
    ConfirmUtrRequest,
    CreateOrderRequest,
    ManualAssignRequest,
    OrderItemInput,
    OrderStatus,
    ScaleUsersRequest,
    SubmitUtrRequest,
    VerifyPaymentRequest,
)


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

    def release(self, rider_id: str, order_id: str | None = None) -> None:
        pass


class PaymentFlowTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        main.orders.clear()
        main.dispatcher.reset_for_tests()
        main.menu[:] = [main.enrich_menu_item(dict(item)) for item in main.DEFAULT_MENU]
        reset_parity_memory()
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
            await main.ready_order(order_id, account=canteen)

            session = await main.create_order_payment(order_id, account=student)
            self.assertEqual(session["mode"], "sandbox")
            self.assertEqual(session["amount"], 7700)  # 45 item + 5 pkg + 25 delivery + 2 GST = 77 INR -> 7700 paise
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

    async def test_multi_active_orders_cap_and_pay_before_canteen_accept(self) -> None:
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

            # Up to 3 concurrent active orders are supported (e.g., food + drinks); 4th must be blocked with 409.
            second_concurrent = await main.create_order(
                CreateOrderRequest(
                    canteen="IT Canteen",
                    destination="Gargi Bhavanam",
                    items=[OrderItemInput(item_id=5, quantity=1)],
                ),
                account=student,
            )
            third_concurrent = await main.create_order(
                CreateOrderRequest(
                    canteen="MBA Canteen",
                    destination="Gargi Bhavanam",
                    items=[OrderItemInput(item_id=3, quantity=1)],
                ),
                account=student,
            )
            self.assertNotEqual(second_concurrent["id"], first["id"])
            self.assertNotEqual(third_concurrent["id"], first["id"])

            with self.assertRaises(main.HTTPException) as cap_exc:
                await main.create_order(
                    CreateOrderRequest(
                        canteen="Main Canteen",
                        destination="Gargi Bhavanam",
                        items=[OrderItemInput(item_id=4, quantity=1)],
                    ),
                    account=student,
                )
            self.assertEqual(cap_exc.exception.status_code, 409)

            # Free the 2 extra slots so payment & cancellation assertions continue cleanly.
            await main.cancel_order(second_concurrent["id"], CancelOrderRequest(reason=CancelReason.STUDENT_CANCELLED), account=student)
            await main.cancel_order(third_concurrent["id"], CancelOrderRequest(reason=CancelReason.STUDENT_CANCELLED), account=student)

            # Student pays immediately while order is PLACED -> confirmed & rider dispatched right away.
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
            self.assertEqual(paid["status"], OrderStatus.PREPARING_AWAITING_RIDER.value)
            self.assertEqual(paid["rider_id"], "RIDER-01")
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

    async def test_paid_first_order_canteen_confirmation_is_idempotent(self) -> None:
        student = ACCOUNTS["CB.SC.U4AIE24220"]
        canteen = ACCOUNTS["MC"]
        order = await main.create_order(
            CreateOrderRequest(
                canteen="Main Canteen",
                destination="Gargi Bhavanam",
                items=[OrderItemInput(item_id=4, quantity=1)],
            ),
            account=student,
        )
        session = await main.create_order_payment(order["id"], account=student)
        paid = await main.verify_order_payment(
            order["id"],
            VerifyPaymentRequest(
                gateway_order_id=session["gateway_order_id"],
                payment_id=session["sandbox_payment_id"],
                signature=session["sandbox_signature"],
            ),
            account=student,
        )
        self.assertEqual(paid["status"], OrderStatus.PREPARING_AWAITING_RIDER.value)
        self.assertFalse(paid["canteen_confirmed"])

        acknowledged = await main.accept_order(
            order["id"], AcceptOrderRequest(prep_minutes=6), account=canteen
        )
        repeated = await main.accept_order(
            order["id"], AcceptOrderRequest(prep_minutes=6), account=canteen
        )
        self.assertTrue(acknowledged["canteen_confirmed"])
        self.assertEqual(repeated["status"], acknowledged["status"])
        self.assertTrue(repeated["canteen_confirmed"])

    def test_food_received_advances_when_auto_dispatch_is_disabled(self) -> None:
        order = {
            "id": "DEMO1234",
            "status": OrderStatus.FOOD_RECEIVED.value,
            "food_received_at": time.time() - 1,
        }
        main.orders[order["id"]] = order
        with (
            patch.object(main, "GpsSimulator", FakeSimulator),
            patch.dict(os.environ, {"AUTO_DISPATCH_DEMO": "false"}),
        ):
            changed = main.auto_progress_demo_orders()

        self.assertEqual(changed, [order])
        self.assertEqual(order["status"], OrderStatus.OUT_FOR_DELIVERY.value)
        self.assertEqual(order["rider_status"], "OUT_FOR_DELIVERY")

    async def test_manual_assignment_rejects_unpaid_or_terminal_orders_by_default(self) -> None:
        student = ACCOUNTS["CB.SC.U4AIE24220"]
        admin = ACCOUNTS["Admin1"]
        order = await main.create_order(
            CreateOrderRequest(
                canteen="Main Canteen",
                destination="Gargi Bhavanam",
                items=[OrderItemInput(item_id=4, quantity=1)],
            ),
            account=student,
        )
        with self.assertRaises(main.HTTPException) as unpaid:
            await main.dispatch_manual_assign(
                ManualAssignRequest(order_id=order["id"], rider_id="RIDER-01"),
                account=admin,
            )
        self.assertEqual(unpaid.exception.status_code, 409)

        main.orders[order["id"]].update(status=OrderStatus.DELIVERED.value, payment_status="PAID")
        with self.assertRaises(main.HTTPException) as terminal:
            await main.dispatch_manual_assign(
                ManualAssignRequest(order_id=order["id"], rider_id="RIDER-01"),
                account=admin,
            )
        self.assertEqual(terminal.exception.status_code, 409)

    async def test_direct_upi_utr_safety_and_canteen_verification(self) -> None:
        student = ACCOUNTS["CB.SC.U4AIE24220"]
        canteen = ACCOUNTS["MC"]

        self.assertFalse(payments.is_valid_real_vpa("campusbite@okicici"))
        self.assertTrue(payments.is_valid_real_vpa("amrita.canteen@okicici"))
        self.assertFalse(payments.is_plausible_utr("000000000000"))
        self.assertFalse(payments.is_plausible_utr("123456789012"))
        self.assertTrue(payments.is_plausible_utr("433512345678"))

        with patch.dict(
            os.environ,
            {
                "PAYMENT_MODE": "direct_upi",
                "RAZORPAY_KEY_ID": "",
                "RAZORPAY_KEY_SECRET": "",
                "MERCHANT_UPI_VPA": "amrita.canteen@okicici",
            },
            clear=False,
        ):
            order = await main.create_order(
                CreateOrderRequest(
                    canteen="Main Canteen",
                    destination="Amritam Gate",
                    items=[OrderItemInput(item_id=4, quantity=1)],
                ),
                account=student,
            )
            oid = order["id"]
            session = await main.create_order_payment(oid, account=student)
            self.assertEqual(session["mode"], "direct_upi")
            self.assertIn("pa=amrita.canteen%40okicici", session["upi_uri"])

            # Bypassing via legacy /pay or /verify must fail in direct_upi mode.
            with self.assertRaises(main.HTTPException) as pay_exc:
                await main.pay_order(oid, account=student)
            self.assertEqual(pay_exc.exception.status_code, 400)

            # Submitting trivial UTR must fail.
            with self.assertRaises(main.HTTPException) as utr_exc:
                await main.submit_order_utr(
                    oid,
                    SubmitUtrRequest(
                        gateway_order_id=session["gateway_order_id"],
                        session_token=session["sandbox_signature"],
                        utr="000000000000",
                        payment_app="Google Pay",
                    ),
                    account=student,
                )
            self.assertEqual(utr_exc.exception.status_code, 422)

            # Valid UTR moves payment to PENDING_VERIFICATION without dispatching rider yet.
            pending = await main.submit_order_utr(
                oid,
                SubmitUtrRequest(
                    gateway_order_id=session["gateway_order_id"],
                    session_token=session["sandbox_signature"],
                    utr="433512345678",
                    payment_app="Google Pay",
                    upi_id="student@okaxis",
                ),
                account=student,
            )
            self.assertEqual(pending["payment_status"], "PENDING_VERIFICATION")
            self.assertIsNone(pending["rider_id"])
            self.assertIsNone(pending.get("otp"))

            # Student cannot self-cancel while UTR is pending verification.
            with self.assertRaises(main.HTTPException) as cancel_exc:
                await main.cancel_order(
                    oid,
                    CancelOrderRequest(reason=CancelReason.STUDENT_CANCELLED),
                    account=student,
                )
            self.assertEqual(cancel_exc.exception.status_code, 409)

            # Canteen rejects UTR -> resets to UNPAID with rejection note.
            rejected = await main.confirm_order_utr(
                oid,
                ConfirmUtrRequest(approved=False, rejection_reason="Not credited in bank yet"),
                account=canteen,
            )
            self.assertEqual(rejected["payment_status"], "UNPAID")
            self.assertIsNone(rejected["payment_utr"])
            self.assertEqual(rejected["payment_note"], "Not credited in bank yet")

            # Student resubmits genuine UTR and canteen approves -> PAID + rider dispatched.
            await main.submit_order_utr(
                oid,
                SubmitUtrRequest(
                    gateway_order_id=session["gateway_order_id"],
                    session_token=session["sandbox_signature"],
                    utr="433598765432",
                    payment_app="Google Pay",
                ),
                account=student,
            )
            await main.ready_order(oid, account=canteen)
            approved = await main.confirm_order_utr(
                oid,
                ConfirmUtrRequest(approved=True, prep_minutes=6),
                account=canteen,
            )
            self.assertEqual(approved["payment_status"], "PAID")
            self.assertEqual(approved["status"], OrderStatus.PREPARING_AWAITING_RIDER.value)
            self.assertEqual(approved["rider_id"], "RIDER-01")
            self.assertIsNotNone(main.orders[oid]["otp"])

            # Reusing the same UTR on another order must be blocked (409).
            await main.cancel_order(oid, CancelOrderRequest(reason=CancelReason.FOOD_OVER), account=canteen)
            order2 = await main.create_order(
                CreateOrderRequest(
                    canteen="Main Canteen",
                    destination="Amritam Gate",
                    items=[OrderItemInput(item_id=4, quantity=1)],
                ),
                account=student,
            )
            session2 = await main.create_order_payment(order2["id"], account=student)
            with self.assertRaises(main.HTTPException) as replay_exc:
                await main.submit_order_utr(
                    order2["id"],
                    SubmitUtrRequest(
                        gateway_order_id=session2["gateway_order_id"],
                        session_token=session2["sandbox_signature"],
                        utr="433598765432",
                        payment_app="Google Pay",
                    ),
                    account=student,
                )
            self.assertEqual(replay_exc.exception.status_code, 409)

    async def test_student_registration_and_password_auth(self) -> None:
        email = "cb.sc.u4cse25999@cb.students.amrita.edu"
        with patch.object(auth, "_send_smtp_email") as send:
            await request_email_otp(email, "signup")
        token, acc = await register_student("Test Student", email, "secret123", send.call_args.args[1])
        self.assertEqual(acc.role.value, "STUDENT")
        resolved = await resolve_session(token)
        self.assertIsNotNone(resolved)
        self.assertEqual(resolved.credential, "CB.SC.U4CSE25999")

        with self.assertRaises(main.HTTPException) as bad_pw:
            await login("CB.SC.U4CSE25999", "wrongpass")
        self.assertEqual(bad_pw.exception.status_code, 401)

        tok2, acc2 = await login("cb.sc.u4cse25999@cb.students.amrita.edu", "secret123")
        self.assertEqual(acc2.credential, "CB.SC.U4CSE25999")
        self.assertTrue(tok2)

        admin = ACCOUNTS["Admin1"]
        initial = await main.admin_stats(admin)
        self.assertGreaterEqual(initial["students"], 1200)
        scaled = await main.admin_scale_users(ScaleUsersRequest(target_count=9000), admin)
        self.assertGreaterEqual(scaled["students"], 9000)
        self.assertGreaterEqual(scaled["total_users"], 9007)


if __name__ == "__main__":
    unittest.main()
