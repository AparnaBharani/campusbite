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

import load_balancer as lb  # noqa: E402
import main  # noqa: E402
from auth import ACCOUNTS  # noqa: E402
from models import (  # noqa: E402
    AcceptOrderRequest,
    AutoAssignRequest,
    CreateOrderRequest,
    OrderItemInput,
    OrderStatus,
    SimulateDropRequest,
)


class FakeMultiRiderSimulator:
    def __init__(self) -> None:
        self.riders = {
            rid: {"id": rid, "name": name, "status": "AVAILABLE", "order_id": None, "order_ids": []}
            for rid, name, _ in lb.RIDER_FLEET
        }

    def assign_specific_rider(self, rider_id: str, order: dict) -> str:
        rider = self.riders[rider_id]
        rider["status"] = "RIDER_REQUESTED"
        rider["order_id"] = order["id"]
        if order["id"] not in rider["order_ids"]:
            rider["order_ids"].append(order["id"])
        return rider_id

    def request_rider(self, order: dict) -> str:
        for rid, rider in self.riders.items():
            if not rider["order_ids"]:
                return self.assign_specific_rider(rid, order)
        raise ValueError("No riders free")

    def route_distance(self, canteen: str, destination: str) -> float:
        return lb.calculate_distance(lb.resolve_coord(canteen), lb.resolve_coord(destination))

    def remaining_meters(self, rider_id: str) -> float:
        return 250.0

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
        return {"type": "live", "riders": [], "routes": []}


class LoadBalancingTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        main.orders.clear()
        main.dispatcher.reset_for_tests()
        main.simulator = FakeMultiRiderSimulator()

    def test_spatial_model_and_delivery_equation(self) -> None:
        d_euclid = lb.calculate_distance((0.0, 0.0), (300.0, 400.0), "euclidean")
        d_manh = lb.calculate_distance((0.0, 0.0), (300.0, 400.0), "manhattan")
        self.assertAlmostEqual(d_euclid, 500.0)
        self.assertAlmostEqual(d_manh, 700.0)
        # Delivery Time = max(Assignment Delay + First Mile, Prep Time) + Last Mile
        eta = lb.compute_delivery_time_estimate(0.5, 2.0, 6.0, 3.0)
        self.assertAlmostEqual(eta, 9.0)
        dm = lb.build_distance_matrix()
        self.assertIn("MBA Canteen", dm["matrix"])
        self.assertIn("Amritam Gate", dm["matrix"]["MBA Canteen"])

    async def test_jit_hold_prevents_premature_rider_lock(self) -> None:
        student = ACCOUNTS["CB.SC.U4AIE24220"]
        canteen = ACCOUNTS["MC"]
        with patch.dict(os.environ, {"RAZORPAY_KEY_ID": "", "RAZORPAY_KEY_SECRET": "", "DEMO_PREP_SECONDS": "360"}, clear=False):
            order = await main.create_order(
                CreateOrderRequest(canteen="Main Canteen", destination="Amritam Gate", items=[OrderItemInput(item_id=7, quantity=1)]),
                account=student,
            )
            await main.accept_order(order["id"], AcceptOrderRequest(prep_minutes=8), account=canteen)
            ses = await main.create_order_payment(order["id"], account=student)
            paid = await main.verify_order_payment(
                order["id"],
                main.VerifyPaymentRequest(
                    gateway_order_id=ses["gateway_order_id"],
                    payment_id=ses["sandbox_payment_id"],
                    signature=ses["sandbox_signature"],
                    payment_app="Google Pay",
                ),
                account=student,
            )
            # 8m prep > min first-mile (~0.5m) => held for JIT, rider NOT prematurely locked!
            self.assertEqual(paid["status"], OrderStatus.PREPARING.value)
            self.assertIsNone(paid["rider_id"])
            self.assertIn("JIT Hold", paid["jit_state"])

            # Mark ready -> JIT hold clears -> Bipartite auto-assign matches rider!
            await main.ready_order(order["id"], account=canteen)
            res = await main.dispatch_auto_assign(AutoAssignRequest(force_jit=False), ACCOUNTS["Admin1"])
            self.assertEqual(res["assigned_count"], 1)
            self.assertIsNotNone(main.orders[order["id"]]["rider_id"])

    def test_bipartite_batching_and_fatigue_fairness(self) -> None:
        now = time.time()
        o1 = {"id": "O1", "canteen": "MBA Canteen", "destination": "Ganga Gate", "created_at": "1", "prep_started_at": now, "prep_duration_sec": 0}
        o2 = {"id": "O2", "canteen": "MBA Canteen", "destination": "Yagnavalkya Gate", "created_at": "2", "prep_started_at": now, "prep_duration_sec": 0}
        o3 = {"id": "O3", "canteen": "IT Canteen", "destination": "Amritam Gate", "created_at": "3", "prep_started_at": now, "prep_duration_sec": 0}

        self.assertTrue(lb.can_batch_orders(o1, o2))
        self.assertFalse(lb.can_batch_orders(o1, o3))

        riders = {
            rid: lb.RiderRuntime(id=rid, name=name, coord=coord)
            for rid, name, coord in lb.RIDER_FLEET
        }
        # Overwork RIDER-03 (closest to MBA) with fatigue=10 so matcher spreads load fairly.
        riders["RIDER-03"].completed_deliveries_today = 10
        res = lb.solve_min_cost_bipartite_matching([o1, o2, o3], riders, lb.DEFAULT_WEIGHTS, now=now)
        self.assertEqual(len(res["assignments"]), 2)
        batched = next(a for a in res["assignments"] if a["batched"])
        self.assertEqual(set(batched["order_ids"]), {"O1", "O2"})
        self.assertNotEqual(batched["rider_id"], "RIDER-03")

    async def test_peak_surge_load_shedding_and_saga_rider_drop(self) -> None:
        admin = ACCOUNTS["Admin1"]
        # Spawn 3 peak bursts -> 9 orders => 9 / (5*2) = 90% >= 75% surge!
        await main.dispatch_simulate_burst(admin)
        await main.dispatch_simulate_burst(admin)
        await main.dispatch_simulate_burst(admin)
        util = lb.compute_fleet_utilization(main.orders, main.dispatcher.riders)
        self.assertGreaterEqual(util["utilization_pct"], 75.0)
        self.assertTrue(util["peak_surge_active"])

        # Cancel 1 IT order so 8 active orders remain (80% surge) and RIDER-05 stays ready as SAGA backup.
        it_orders = [oid for oid, o in main.orders.items() if o["canteen"] == "IT Canteen"]
        await main.cancel_order(it_orders[0], main.CancelOrderRequest(reason=main.CancelReason.NO_RIDER), admin)

        assigned = await main.dispatch_auto_assign(AutoAssignRequest(force_jit=False), admin)
        self.assertGreater(assigned["assigned_count"], 0)
        # Pick an assigned order from a rider carrying 1 order (or any assigned order when backup capacity exists).
        target_oid = next(
            (oid for oid in assigned["assigned_order_ids"] if main.orders[oid]["batch_size"] == 1),
            assigned["assigned_order_ids"][0],
        )
        original_rider = main.orders[target_oid]["rider_id"]

        # Simulate rider breakdown/drop -> SAGA compensating reassigns to another rider!
        drop_res = await main.simulate_rider_drop(target_oid, SimulateDropRequest(reason="Flat tire"), admin)
        self.assertEqual(drop_res["dropped_rider_id"], original_rider)
        self.assertIn(target_oid, drop_res["reassigned_order_ids"])
        new_rider = main.orders[target_oid]["rider_id"]
        self.assertIsNotNone(new_rider)
        self.assertNotEqual(new_rider, original_rider)
        self.assertFalse(main.dispatcher.riders[original_rider].available)
        event_types = [e["type"] for e in main.dispatcher.event_log]
        self.assertIn("RiderCancelled", event_types)
        self.assertIn("CompensatingReassign", event_types)


if __name__ == "__main__":
    unittest.main()
