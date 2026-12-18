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
from auth import ACCOUNTS  # noqa: E402
from models import (  # noqa: E402
    AddonSelectionInput,
    CampusOneToggleRequest,
    CancelOrderRequest,
    CancelReason,
    CouponPreviewRequest,
    CreateOrderRequest,
    CreateReviewRequest,
    CreateSupportTicketRequest,
    OrderItemInput,
    OrderStatus,
    ResolveSupportTicketRequest,
    SavedAddressRequest,
    SendOrderMessageRequest,
    VerifyOtpRequest,
)
from store import reset_parity_memory  # noqa: E402
from test_payments import FakeSimulator  # noqa: E402


class SwiggyParityTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        main.orders.clear()
        main.dispatcher.reset_for_tests()
        main.menu[:] = [main.enrich_menu_item(dict(item)) for item in main.DEFAULT_MENU]
        reset_parity_memory()
        main.simulator = FakeSimulator()

    async def test_customizations_coupons_campus_one_and_wallet_billing(self) -> None:
        student = ACCOUNTS["CB.SC.U4AIE24220"]
        canteen = ACCOUNTS["MC"]

        # Activate Campus One (waives Rs 25 delivery on subtotal >= 99)
        prof = await main.toggle_campus_one(CampusOneToggleRequest(active=True), account=student)
        self.assertTrue(prof["campus_one_member"])
        self.assertEqual(prof["wallet_balance"], 150)

        # Veg Biryani (id 17, MBA Canteen, 95) + Royal Handi Pack (+35) + Cooling Onion Raita (+10) = 140
        preview = await main.preview_coupon_bill(
            CouponPreviewRequest(
                canteen="MBA Canteen",
                items=[
                    OrderItemInput(
                        item_id=17,
                        quantity=1,
                        variant_label="Royal Handi Pack",
                        addons=[AddonSelectionInput(name="Cooling Onion Raita", price=10)],
                    )
                ],
                coupon_code="WELCOME50",
                rider_tip=10,
                use_wallet=True,
            ),
            account=student,
        )
        self.assertEqual(preview["subtotal"], 140)
        self.assertEqual(preview["delivery_fee"], 0)
        self.assertEqual(preview["packaging_fee"], 5)
        self.assertEqual(preview["gst_amount"], 7)
        self.assertEqual(preview["discount_amount"], 40)  # 50% capped at 40
        self.assertEqual(preview["rider_tip"], 10)
        # 140 + 5 + 0 + 7 + 10 - 40 = 122 grand_total, covered 100% by 150 wallet!
        self.assertEqual(preview["grand_total"], 122)
        self.assertEqual(preview["wallet_used"], 122)
        self.assertEqual(preview["to_pay"], 0)

        order = await main.create_order(
            CreateOrderRequest(
                canteen="MBA Canteen",
                destination="Gargi Bhavanam",
                items=[
                    OrderItemInput(
                        item_id=17,
                        quantity=1,
                        variant_label="Royal Handi Pack",
                        addons=[AddonSelectionInput(name="Cooling Onion Raita", price=10)],
                    )
                ],
                cooking_instructions="Less oil, extra mint",
                delivery_instructions="Leave at hostel security desk",
                no_contact_delivery=True,
                coupon_code="WELCOME50",
                rider_tip=10,
                use_wallet=True,
                payment_channel="wallet",
            ),
            account=student,
        )
        self.assertEqual(order["payment_status"], "PAID")
        self.assertEqual(order["payment_mode"], "wallet")
        self.assertEqual(order["grand_total"], 122)
        self.assertEqual(order["wallet_used"], 122)
        self.assertEqual(order["cooking_instructions"], "Less oil, extra mint")
        self.assertTrue(order["no_contact_delivery"])

        # Wallet balance should now be 150 - 122 = 28
        prof_after = await main.get_profile_summary(account=student)
        self.assertEqual(prof_after["wallet_balance"], 28)

        # Cancel by canteen -> auto-refund Rs 122 back to wallet (once!)
        mba_partner = ACCOUNTS["MBA"]
        cancelled = await main.cancel_order(
            order["id"],
            CancelOrderRequest(reason=CancelReason.FOOD_OVER),
            account=mba_partner,
        )
        self.assertEqual(cancelled["status"], OrderStatus.CANCELLED.value)
        self.assertEqual(cancelled["refund_status"], "CREDITED_TO_WALLET")
        self.assertEqual(cancelled["refund_amount"], 122)
        prof_refunded = await main.get_profile_summary(account=student)
        self.assertEqual(prof_refunded["wallet_balance"], 150)

    async def test_cod_lifecycle_chat_reviews_addresses_and_support_tickets(self) -> None:
        student = ACCOUNTS["CB.SC.U4AIE24220"]
        canteen = ACCOUNTS["MC"]
        rider = ACCOUNTS["Ravi"]
        admin = ACCOUNTS["Admin1"]

        # Saved addresses CRUD
        addr = await main.save_address(
            SavedAddressRequest(label="Hostel Room", landmark="Vasishta Bhavanam", note="Room C-304"),
            account=student,
        )
        addrs = await main.list_addresses(account=student)
        self.assertEqual(len(addrs), 1)
        self.assertEqual(addrs[0]["label"], "Hostel Room")

        # Place order and pay via COD
        with patch.dict(os.environ, {"RAZORPAY_KEY_ID": "", "RAZORPAY_KEY_SECRET": ""}, clear=False):
            order = await main.create_order(
                CreateOrderRequest(
                    canteen="Main Canteen",
                    destination="Vasishta Bhavanam",
                    items=[OrderItemInput(item_id=18, quantity=1)],
                    payment_channel="cod",
                ),
                account=student,
            )
            cod_order = await main.pay_order_cod(order["id"], account=student)
            self.assertEqual(cod_order["payment_mode"], "cod")
            self.assertEqual(cod_order["payment_status"], "UNPAID")
            self.assertEqual(cod_order["status"], OrderStatus.PREPARING.value)

            # Canteen marks ready -> nearest rider dispatched
            await main.ready_order(order["id"], account=ACCOUNTS["MC"])
            await main.dispatch_auto_assign(main.AutoAssignRequest(force_jit=False), ACCOUNTS["Admin1"])
            assigned_rid = main.orders[order["id"]]["rider_id"] or "RIDER-01"
            rider_account = next(a for a in ACCOUNTS.values() if a.rider_id == assigned_rid)

            # Customer <-> Rider masked live chat
            msg1 = await main.post_order_message(
                order["id"],
                SendOrderMessageRequest(body="Please call near Vasishta Gate"),
                account=student,
            )
            msg2 = await main.post_order_message(
                order["id"],
                SendOrderMessageRequest(body="On my way, reaching in 2 mins!"),
                account=rider_account,
            )
            msgs = await main.list_order_messages(order["id"], account=student)
            self.assertEqual(len(msgs), 2)
            self.assertEqual(msgs[0]["sender_role"], "STUDENT")
            self.assertEqual(msgs[1]["sender_role"], "RIDER")

            # Complete delivery & verify OTP -> COD settles to PAID automatically
            otp = main.orders[order["id"]]["otp"]
            main.orders[order["id"]].update(status=OrderStatus.ARRIVED_AT_HOSTEL.value, canteen_confirmed=True)
            delivered = await main.verify_otp(order["id"], VerifyOtpRequest(otp=otp), account=rider_account)
            self.assertEqual(delivered["status"], OrderStatus.DELIVERED.value)
            self.assertEqual(delivered["payment_status"], "PAID")
            self.assertEqual(delivered["payment_id"], f"COD-{order['id']}")

            # Post-delivery review updates menu rating & blocks duplicate review
            rev = await main.review_order(
                order["id"],
                CreateReviewRequest(food_rating=5, rider_rating=5, tags=["Hot & Fresh", "Fast Delivery"], comment="Crisp bhaturas!"),
                account=student,
            )
            self.assertEqual(rev["food_rating"], 5)
            with self.assertRaises(main.HTTPException) as dup_rev:
                await main.review_order(
                    order["id"],
                    CreateReviewRequest(food_rating=4, rider_rating=4),
                    account=student,
                )
            self.assertEqual(dup_rev.exception.status_code, 409)

            reviews_for_canteen = await main.list_reviews(canteen="Main Canteen", account=canteen)
            self.assertEqual(len(reviews_for_canteen), 1)

            # Support ticket creation & Admin resolution with partial wallet refund
            tkt = await main.create_support_ticket(
                CreateSupportTicketRequest(order_id=order["id"], category="MISSING_ITEM", message="Missing extra pickle sachet"),
                account=student,
            )
            resolved = await main.resolve_support_ticket(
                tkt["id"],
                ResolveSupportTicketRequest(status="RESOLVED", resolution_note="Credited ₹15 apology credit", refund_amount=15),
                admin,
            )
            self.assertEqual(resolved["status"], "RESOLVED")
            self.assertEqual(resolved["refund_credited"], 15)
            prof_end = await main.get_profile_summary(account=student)
            self.assertEqual(prof_end["wallet_balance"], 165)

        deleted = await main.delete_address(addr["id"], account=student)
        self.assertTrue(deleted["deleted"])
