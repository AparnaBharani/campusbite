from __future__ import annotations

import sys
import time
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import load_balancer as lb  # noqa: E402
import main  # noqa: E402
from auth import ACCOUNTS  # noqa: E402
from campus_map import CANTEENS  # noqa: E402
from models import (  # noqa: E402
    CancelOrderRequest,
    CancelReason,
    CreateMenuItemRequest,
    CreateOrderRequest,
    ManualAssignRequest,
    OrderItemInput,
    OrderStatus,
    UpdateMenuItemRequest,
    VerifyOtpRequest,
    VerifyPaymentRequest,
)
from store import IST, ist_today_date, store_get_rider_stats  # noqa: E402


class FakeNearestSimulator:
    def __init__(self, positions: dict[str, list[float]] | None = None) -> None:
        defaults = {
            "RIDER-01": [76.9006, 10.9027],
            "RIDER-02": [76.8981, 10.9049],  # right outside IT Canteen
            "RIDER-03": [76.90215, 10.90462],
            "RIDER-04": [76.9037, 10.90015],  # right outside Main Canteen
            "RIDER-05": [76.8965, 10.9020],
        }
        pos_map = {**defaults, **(positions or {})}
        self.riders = {
            rid: {
                "id": rid,
                "name": name,
                "status": "AVAILABLE",
                "position": list(pos_map[rid]),
                "bearing": 0.0,
                "speed_kmh": 16.0,
                "order_id": None,
                "order_ids": [],
                "route": [list(pos_map[rid]), list(pos_map[rid])],
                "purpose": "PATROL",
                "remaining_meters": 0.0,
                "eta_sec": 0,
            }
            for rid, name, _ in lb.RIDER_FLEET
        }

    def assign_specific_rider(self, rider_id: str, order: dict) -> str:
        rider = self.riders[rider_id]
        rider["status"] = "RIDER_REQUESTED"
        rider["order_id"] = order["id"]
        if order["id"] not in rider["order_ids"]:
            rider["order_ids"].append(order["id"])
        return rider_id

    def route_distance(self, canteen: str, destination: str) -> float:
        return 420.0

    def remaining_meters(self, rider_id: str) -> float:
        return 120.0

    def remaining_eta_sec(self, rider_id: str) -> int:
        return 35

    def release(self, rider_id: str, order_id: str | None = None) -> None:
        rider = self.riders[rider_id]
        if order_id and order_id in rider["order_ids"]:
            rider["order_ids"].remove(order_id)
        elif not order_id:
            rider["order_ids"].clear()
        if not rider["order_ids"]:
            rider["status"] = "AVAILABLE"
            rider["order_id"] = None

    def snapshot(self) -> dict:
        return {
            "type": "live",
            "timestamp": time.time(),
            "riders": list(self.riders.values()),
            "routes": [
                {"order_id": r["order_id"], "rider_id": r["id"], "coordinates": r["route"]}
                for r in self.riders.values()
                if r["order_id"]
            ],
        }


class Items1To9Tests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        main.orders.clear()
        main.dispatcher.reset_for_tests()
        main.campus.load()
        main.simulator = FakeNearestSimulator()
        main.dispatcher.sync_from_simulator(main.simulator)

    async def test_mba_canteen_pure_veg_only(self) -> None:
        mba_account = ACCOUNTS["MBA"]
        student = ACCOUNTS["CB.SC.U4AIE24220"]

        mba_menu = await main.get_menu(canteen="MBA Canteen")
        self.assertGreater(len(mba_menu), 0)
        self.assertTrue(all(item["vegetarian"] is True for item in mba_menu))

        with self.assertRaises(main.HTTPException) as create_exc:
            await main.create_menu_item(
                CreateMenuItemRequest(
                    canteen="MBA Canteen",
                    name="Chicken Wrap Test",
                    price=80,
                    category="Rolls",
                    vegetarian=False,
                    prep_minutes=5,
                ),
                account=mba_account,
            )
        self.assertEqual(create_exc.exception.status_code, 422)

        with self.assertRaises(main.HTTPException) as patch_exc:
            await main.update_menu_item(
                3,  # MBA Paneer Roll
                UpdateMenuItemRequest(vegetarian=False),
                account=mba_account,
            )
        self.assertEqual(patch_exc.exception.status_code, 422)

        # Simulate non-veg item slipped into MBA catalog -> create_order still blocks with 422
        bad_item = {
            "id": 999,
            "name": "Blocked NonVeg",
            "canteen": "MBA Canteen",
            "price": 100,
            "category": "Meals",
            "vegetarian": False,
            "rating": 4.0,
            "available": True,
            "prep_minutes": 5,
        }
        main.menu.append(bad_item)
        try:
            with self.assertRaises(main.HTTPException) as order_exc:
                await main.create_order(
                    CreateOrderRequest(
                        canteen="MBA Canteen",
                        destination="Amritam Gate",
                        items=[OrderItemInput(item_id=999, quantity=1)],
                    ),
                    account=student,
                )
            self.assertEqual(order_exc.exception.status_code, 422)
        finally:
            main.menu.remove(bad_item)

    async def test_google_maps_style_eta_and_real_prep_time(self) -> None:
        short_eta = main.campus.route_with_eta("Main Canteen", "Academic Block 1 (AB1)")
        long_eta = main.campus.route_with_eta("IT Canteen", "Brigu Bhavanam")
        self.assertGreater(long_eta["distance_m"], short_eta["distance_m"])
        self.assertGreater(long_eta["travel_sec"], short_eta["travel_sec"])

        api_eta = await main.get_campus_route_eta(origin="Main Canteen", destination="Amritam Gate")
        self.assertGreater(api_eta["distance_m"], 0)
        self.assertGreaterEqual(api_eta["travel_sec"], 15)
        self.assertGreater(api_eta["avg_speed_kmh"], 0)

        student = ACCOUNTS["CB.SC.U4AIE24220"]
        order = await main.create_order(
            CreateOrderRequest(
                canteen="Main Canteen",
                destination="Amritam Gate",
                items=[OrderItemInput(item_id=7, quantity=1)],  # 7 min prep
            ),
            account=student,
        )
        ses = await main.create_order_payment(order["id"], account=student)
        paid = await main.verify_order_payment(
            order["id"],
            VerifyPaymentRequest(
                gateway_order_id=ses["gateway_order_id"],
                payment_id=ses["sandbox_payment_id"],
                signature=ses["sandbox_signature"],
            ),
            account=student,
        )
        # No artificial 12-second override or hardcoded 300s travel ETA
        self.assertGreaterEqual(paid["prep_duration_sec"], 420)
        self.assertNotEqual(paid["travel_eta_sec"], 300)

    def test_nearest_rider_selected_from_live_simulator_coords(self) -> None:
        # Place RIDER-05 right outside MBA Canteen while RIDER-03 is far away across campus
        mba_lng, mba_lat = CANTEENS["MBA Canteen"]
        sim = FakeNearestSimulator(
            {
                "RIDER-01": [76.8950, 10.9000],
                "RIDER-02": [76.8955, 10.9010],
                "RIDER-03": [76.8948, 10.9015],  # moved far away from MBA Canteen
                "RIDER-04": [76.8960, 10.9055],
                "RIDER-05": [mba_lng, mba_lat],  # parked at MBA Canteen
            }
        )
        main.simulator = sim
        main.dispatcher.sync_from_simulator(sim)

        order = {
            "id": "NEAR01",
            "canteen": "MBA Canteen",
            "destination": "Auditorium",
            "created_at": datetime.now(timezone.utc).isoformat(),
            "prep_started_at": time.time(),
            "prep_duration_sec": 0,
        }
        res = lb.solve_min_cost_bipartite_matching(
            [order],
            main.dispatcher.riders,
            main.dispatcher.weights,
            campus_map=main.campus,
        )
        self.assertEqual(len(res["assignments"]), 1)
        self.assertEqual(res["assignments"][0]["rider_id"], "RIDER-05")

    async def test_rider_daily_15_cap_milestones_and_history(self) -> None:
        # Set RIDER-01 at 15 deliveries today -> must be ineligible for auto and manual assign
        main.dispatcher.riders["RIDER-01"].completed_deliveries_today = 15
        order_obj = {
            "id": "CAPR01",
            "canteen": "Main Canteen",
            "destination": "Academic Block 1 (AB1)",
            "created_at": datetime.now(timezone.utc).isoformat(),
            "prep_started_at": time.time(),
            "prep_duration_sec": 0,
        }
        res = lb.solve_min_cost_bipartite_matching(
            [order_obj],
            main.dispatcher.riders,
            main.dispatcher.weights,
            campus_map=main.campus,
        )
        self.assertEqual(len(res["assignments"]), 1)
        self.assertNotEqual(res["assignments"][0]["rider_id"], "RIDER-01")

        main.orders["MANUAL1"] = {
            "id": "MANUAL1",
            "student": "CB.SC.U4AIE24220",
            "canteen": "Main Canteen",
            "destination": "Amritam Gate",
            "items": [],
            "total": 45,
            "status": OrderStatus.PREPARING.value,
            "payment_status": "PAID",
            "created_at": datetime.now(timezone.utc).isoformat(),
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }
        with self.assertRaises(main.HTTPException) as cap_exc:
            await main.dispatch_manual_assign(
                ManualAssignRequest(order_id="MANUAL1", rider_id="RIDER-01"),
                account=ACCOUNTS["Admin1"],
            )
        self.assertEqual(cap_exc.exception.status_code, 409)

        # Populate 100+ weekly & 300+ monthly deliveries in memory store to verify badge unlocking & history
        now_ist = datetime.now(IST)
        for idx in range(105):
            dt_iso = (now_ist - timedelta(days=idx % 6, minutes=idx)).isoformat()
            main.orders[f"HIST-{idx:03d}"] = {
                "id": f"HIST-{idx:03d}",
                "student": "CB.SC.U4AIE24220",
                "canteen": "MBA Canteen",
                "destination": "Central Library",
                "items": [{"item_id": 6, "name": "Masala Dosa", "quantity": 1, "unit_price": 40, "vegetarian": True}],
                "total": 65,
                "grand_total": 65,
                "rider_tip": 10 if idx == 0 else 0,
                "status": OrderStatus.DELIVERED.value,
                "rider_id": "RIDER-02",
                "delivered_at": dt_iso,
                "created_at": dt_iso,
                "updated_at": dt_iso,
            }
        stats = store_get_rider_stats("RIDER-02", mem_orders=main.orders)
        self.assertEqual(stats["daily_cap"], 15)
        self.assertGreaterEqual(stats["week_count"], 100)
        badges_by_id = {b["id"]: b for b in stats["badges"]}
        self.assertTrue(badges_by_id["weekly_century"]["unlocked"])
        self.assertFalse(badges_by_id["monthly_legend"]["unlocked"])
        self.assertGreater(len(stats["history"]), 0)
        self.assertEqual(stats["history"][0]["destination"], "Central Library")

    async def test_student_2_orders_per_day_limit_and_calendar(self) -> None:
        student = ACCOUNTS["CB.SC.U4AIE24220"]
        today = ist_today_date().isoformat()
        tomorrow = (ist_today_date() + timedelta(days=1)).isoformat()

        o1 = await main.create_order(
            CreateOrderRequest(
                canteen="Main Canteen",
                destination="Amritam Gate",
                items=[OrderItemInput(item_id=4, quantity=1)],
                scheduled_date=today,
            ),
            account=student,
        )
        o2 = await main.create_order(
            CreateOrderRequest(
                canteen="MBA Canteen",
                destination="Auditorium",
                items=[OrderItemInput(item_id=6, quantity=1)],
                scheduled_date=tomorrow,
                scheduled_for=f"{tomorrow}T12:30:00+05:30",
            ),
            account=student,
        )
        with self.assertRaises(main.HTTPException) as exc:
            await main.create_order(
                CreateOrderRequest(
                    canteen="IT Canteen",
                    destination="Cyber Lab",
                    items=[OrderItemInput(item_id=5, quantity=1)],
                ),
                account=student,
            )
        self.assertEqual(exc.exception.status_code, 429)

        # Calendar endpoint returns role-scoped counts and date-filtered orders
        cal_student = await main.get_order_calendar(date=tomorrow, account=student)
        self.assertEqual([o["id"] for o in cal_student["orders"]], [o2["id"]])
        self.assertIn(today, cal_student["counts_by_date"])
        self.assertIn(tomorrow, cal_student["counts_by_date"])

        cal_mba = await main.get_order_calendar(date=tomorrow, account=ACCOUNTS["MBA"])
        self.assertEqual([o["id"] for o in cal_mba["orders"]], [o2["id"]])

        cal_admin = await main.get_order_calendar(date=today, account=ACCOUNTS["Admin1"])
        self.assertEqual([o["id"] for o in cal_admin["orders"]], [o1["id"]])

        # Cancelling 1 order frees daily quota slot
        await main.cancel_order(o1["id"], CancelOrderRequest(reason=CancelReason.STUDENT_CANCELLED), account=student)
        o3 = await main.create_order(
            CreateOrderRequest(
                canteen="IT Canteen",
                destination="Cyber Lab",
                items=[OrderItemInput(item_id=5, quantity=1)],
            ),
            account=student,
        )
        self.assertIsNotNone(o3["id"])

    def test_live_map_scoping_hides_other_riders(self) -> None:
        base = main.simulator.snapshot()
        student = ACCOUNTS["CB.SC.U4AIE24220"]
        rider2 = ACCOUNTS["Arjun"]  # RIDER-02
        admin = ACCOUNTS["Admin1"]

        student_order = {
            "id": "SCOPE1",
            "student": student.credential,
            "canteen": "Main Canteen",
            "destination": "Amritam Gate",
            "status": OrderStatus.OUT_FOR_DELIVERY.value,
            "rider_id": "RIDER-02",
        }
        scoped_student = main._scoped_live_payload(base, student, [student_order])
        self.assertEqual([r["id"] for r in scoped_student["riders"]], ["RIDER-02"])

        # Student with no assigned rider sees 0 riders
        scoped_unassigned = main._scoped_live_payload(base, student, [{**student_order, "rider_id": None}])
        self.assertEqual(scoped_unassigned["riders"], [])

        scoped_rider = main._scoped_live_payload(base, rider2, [student_order])
        self.assertEqual([r["id"] for r in scoped_rider["riders"]], ["RIDER-02"])

        scoped_admin = main._scoped_live_payload(base, admin, [student_order])
        self.assertEqual(len(scoped_admin["riders"]), 5)


if __name__ == "__main__":
    unittest.main()
