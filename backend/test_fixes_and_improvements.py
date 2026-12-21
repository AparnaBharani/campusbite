from __future__ import annotations

import os
import re
import sys
import time
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import auth  # noqa: E402
import campus_map  # noqa: E402
import db  # noqa: E402
import main  # noqa: E402
from gps_simulator import GpsSimulator  # noqa: E402
from load_balancer import compute_jit_status, is_order_scheduled_hold  # noqa: E402

_IST = timezone(timedelta(hours=5, minutes=30))


class TestSmtpAndAuthFixes(unittest.TestCase):
    def test_placeholder_smtp_detected_as_unconfigured(self) -> None:
        env = {
            "SMTP_HOST": "smtp.gmail.com",
            "SMTP_PORT": "587",
            "SMTP_USER": "your-gmail@gmail.com",
            "SMTP_PASSWORD": "your-16-char-app-password",
            "SMTP_FROM": "Campus Connect <your-gmail@gmail.com>",
        }
        with patch.dict(os.environ, env, clear=False):
            status = auth.smtp_status()
            self.assertFalse(status["configured"])
            self.assertTrue(status["has_placeholder"])

    def test_real_smtp_not_flagged_as_placeholder(self) -> None:
        env = {
            "SMTP_HOST": "smtp.example.com",
            "SMTP_PORT": "587",
            "SMTP_USER": "mailer@example.com",
            "SMTP_PASSWORD": "real-app-password-value",
            "SMTP_FROM": "Campus Connect <no-reply@example.com>",
        }
        with patch.dict(os.environ, env, clear=False):
            status = auth.smtp_status()
            self.assertTrue(status["configured"])
            self.assertFalse(status["has_placeholder"])

    def test_multi_campus_and_researcher_email_domains_allowed(self) -> None:
        with patch.dict(os.environ, {}, clear=False), patch.object(auth, "load_local_env", return_value={}):
            os.environ.pop("ALLOWED_STUDENT_DOMAINS", None)
            self.assertTrue(auth.is_student_email("cb.sc.u4aie24220@cb.students.amrita.edu"))
            self.assertTrue(auth.is_student_email("phd.scholar@cb.amrita.edu"))
            self.assertTrue(auth.is_student_email("am.en.u4cse24001@am.students.amrita.edu"))
            self.assertTrue(auth.is_student_email("bl.en.u4ece24001@bl.students.amrita.edu"))
            self.assertFalse(auth.is_student_email("student@gmail.com"))

    def test_rider_login_accepts_rider_id_and_name(self) -> None:
        with patch.object(auth, "is_db_enabled", return_value=False):
            rider_row = next(r for r in auth._MEM_USERS.values() if r.get("rider_id") == "RIDER-01")
            rider_name = rider_row["credential"]
            token_id, acc_id = auth._mem_login("rider-01", None)
            self.assertTrue(token_id)
            self.assertEqual(acc_id.rider_id, "RIDER-01")
            token_name, acc_name = auth._mem_login(rider_name, None)
            self.assertTrue(token_name)
            self.assertEqual(acc_name.rider_id, "RIDER-01")
            self.assertFalse(auth.account_has_password_by_credential("RIDER-01"))


class TestGpsArrivalAndScheduledHolds(unittest.TestCase):
    def _make_simulator(self) -> GpsSimulator:
        cmap = campus_map.CampusMap()

        async def _noop() -> None:
            return None

        return GpsSimulator(cmap, _noop)

    def test_update_external_location_auto_arrives_at_destination(self) -> None:
        sim = self._make_simulator()
        order = {
            "id": "TEST-DEST-1",
            "canteen": "Main Canteen",
            "destination": "Ganga Gate",
            "status": "OUT_FOR_DELIVERY",
        }
        sim.assign_specific_rider("RIDER-01", order)
        sim.handover("RIDER-01", order)
        dest_point = sim.riders["RIDER-01"]["route"][-1]
        sim.update_external_location("RIDER-01", "TEST-DEST-1", dest_point, source="gps")
        self.assertEqual(sim.riders["RIDER-01"]["status"], "ARRIVED_AT_HOSTEL")

    def test_update_external_location_auto_arrives_at_canteen(self) -> None:
        sim = self._make_simulator()
        order = {
            "id": "TEST-CANT-1",
            "canteen": "IT Canteen",
            "destination": "Ganga Gate",
            "status": "PREPARING_AWAITING_RIDER",
        }
        sim.assign_specific_rider("RIDER-02", order)
        sim.accept_request("RIDER-02", order)
        canteen_point = sim.riders["RIDER-02"]["route"][-1]
        sim.update_external_location("RIDER-02", "TEST-CANT-1", canteen_point, source="gps")
        self.assertEqual(sim.riders["RIDER-02"]["status"], "AT_CANTEEN")

    def test_scheduled_calendar_hold_and_auto_release(self) -> None:
        now = time.time()
        future_dt = datetime.fromtimestamp(now + 7200, tz=_IST).isoformat()
        order_small = {
            "id": "SCHED-SMALL",
            "canteen": "Main Canteen",
            "destination": "Ganga Gate",
            "subtotal": 80,
            "prep_minutes": 6,
            "prep_duration_sec": 360,
            "scheduled_for": future_dt,
            "scheduled_date": datetime.fromtimestamp(now + 7200, tz=_IST).date().isoformat(),
            "ready_for_pickup": False,
            "is_preorder": False,
        }
        held, badge = is_order_scheduled_hold(order_small, now=now)
        self.assertTrue(held)
        self.assertIn("Scheduled Hold", badge or "")

        near_dt = datetime.fromtimestamp(now + 120, tz=_IST).isoformat()
        order_near = dict(order_small, scheduled_for=near_dt)
        held_near, _ = is_order_scheduled_hold(order_near, now=now)
        self.assertFalse(held_near)

        order_ready = dict(order_small, ready_for_pickup=True)
        held_ready, _ = is_order_scheduled_hold(order_ready, now=now)
        self.assertFalse(held_ready)

        from load_balancer import DispatchTracker
        riders = DispatchTracker().riders
        jit = compute_jit_status(order_small, riders, now=now)
        self.assertFalse(jit["ready_for_dispatch"])
        self.assertIn("Scheduled Hold", jit["jit_badge"])


class TestEndpointsAndBurstSchema(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self._orig_db = auth.is_db_enabled
        self._orig_main_db = main.is_db_enabled
        self._orig_sim = main.simulator
        auth.is_db_enabled = lambda: False
        main.is_db_enabled = lambda: False
        cmap = campus_map.CampusMap()

        async def _noop() -> None:
            return None

        main.simulator = GpsSimulator(cmap, _noop)

    def tearDown(self) -> None:
        auth.is_db_enabled = self._orig_db
        main.is_db_enabled = self._orig_main_db
        main.simulator = self._orig_sim

    async def test_rider_arrived_canteen_and_destination_endpoints(self) -> None:
        _, rider_acc = auth._mem_login("RIDER-01", None)
        oid = "ORD-ARRIVE-TEST"
        order = {
            "id": oid,
            "student_id": "CB.SC.U4AIE24220",
            "student_name": "Ishwarya",
            "canteen": "Main Canteen",
            "destination": "Ganga Gate",
            "items": [{"id": 1, "name": "Masala Dosa", "qty": 1, "price": 45}],
            "subtotal": 45,
            "delivery_fee": 25,
            "total": 70,
            "status": "PREPARING_AWAITING_RIDER",
            "payment_status": "PAID",
            "payment_mode": "sandbox",
            "rider_id": "RIDER-01",
            "rider_name": rider_acc.name,
            "rider_accepted": True,
            "rider_status": "HEADING_TO_CANTEEN",
            "canteen_confirmed": True,
            "prep_duration_sec": 300,
            "prep_minutes": 5,
            "created_at": main.now_iso(),
            "updated_at": main.now_iso(),
        }
        main.orders[oid] = order
        main.simulator.assign_specific_rider("RIDER-01", order)
        main.simulator.accept_request("RIDER-01", order)
        try:
            r1 = await main.rider_arrived_canteen(oid, rider_acc)
            self.assertEqual(r1["status"], "RIDER_AT_CANTEEN")
            self.assertEqual(main.simulator.riders["RIDER-01"]["status"], "AT_CANTEEN")

            main.orders[oid]["status"] = "OUT_FOR_DELIVERY"
            r2 = await main.rider_arrived_destination(oid, rider_acc)
            self.assertEqual(r2["status"], "ARRIVED_AT_HOSTEL")
            self.assertEqual(r2["remaining_meters"], 0)
            self.assertEqual(main.simulator.riders["RIDER-01"]["status"], "ARRIVED_AT_HOSTEL")
        finally:
            main.orders.pop(oid, None)

    async def test_dispatch_simulate_burst_has_all_db_insert_order_keys(self) -> None:
        import store
        store_src = Path(store.__file__).read_text(encoding="utf-8")
        m = re.search(r"INSERT INTO orders\s*\([^)]+\)\s*VALUES\s*\(([^\"']+?)\)\s*\"\"\"", store_src, re.S | re.I)
        self.assertIsNotNone(m, "Could not locate INSERT INTO orders VALUES (...) SQL")
        required_keys = set(re.findall(r"%\(([a-zA-Z0-9_]+)\)s", m.group(1)))
        self.assertGreater(len(required_keys), 30)

        if not main.menu:
            main.menu.extend([dict(item) for item in db.DEFAULT_MENU])
        _, admin_acc = auth._mem_login("Admin1", None)
        before_ids = set(main.orders.keys())
        try:
            res = await main.dispatch_simulate_burst(admin_acc)
            created_ids = res["created_order_ids"]
            self.assertEqual(len(created_ids), 3)
            for oid in created_ids:
                order = main.orders[oid]
                missing = required_keys - set(order.keys())
                self.assertEqual(missing, set(), f"Burst order {oid} missing DB keys: {sorted(missing)}")
        finally:
            for oid in list(main.orders.keys()):
                if oid not in before_ids:
                    main.orders.pop(oid, None)


if __name__ == "__main__":
    unittest.main()
