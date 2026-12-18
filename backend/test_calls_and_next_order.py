from __future__ import annotations

import random
import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import main  # noqa: E402
from auth import ACCOUNTS, Account  # noqa: E402
from db import DEFAULT_MENU  # noqa: E402
from models import OrderStatus, Role  # noqa: E402
from next_order import NextOrderModel  # noqa: E402
from store import reset_parity_memory  # noqa: E402

STUDENT = ACCOUNTS["CB.SC.U4AIE24220"]
RIDER = ACCOUNTS["Ravi"]
CALL = "call-0001"


class FakeSocket:
    def __init__(self) -> None:
        self.sent: list[dict] = []

    async def send_json(self, message: dict) -> None:
        self.sent.append(message)

    @property
    def actions(self) -> list[str]:
        return [message["action"] for message in self.sent]


class CallSignalTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        main.orders.clear()
        main.connections.clear()
        main._next_order_cache.clear()
        self.addCleanup(main.connections.clear)
        self.addCleanup(main.orders.clear)
        self.order = {"id": "CALL1", "student": STUDENT.credential, "rider_id": "RIDER-01", "status": OrderStatus.OUT_FOR_DELIVERY.value}
        main.orders["CALL1"] = self.order

    def connect(self, account: Account) -> FakeSocket:
        socket = FakeSocket()
        main.connections[socket] = account
        return socket

    async def signal(self, socket: FakeSocket, account: Account, action: str, payload=None) -> None:
        await main.relay_call_signal(socket, account, {"order_id": "CALL1", "call_id": CALL, "action": action, "payload": payload})

    async def test_call_reaches_only_the_assigned_rider(self) -> None:
        student, rider, other = self.connect(STUDENT), self.connect(RIDER), self.connect(ACCOUNTS["Arjun"])
        await self.signal(student, STUDENT, "invite")
        self.assertEqual(rider.actions, ["invite"])
        self.assertEqual(rider.sent[0]["from_name"], "Student")
        self.assertEqual((student.sent, other.sent), ([], []))

        await self.signal(rider, RIDER, "accept")
        await self.signal(student, STUDENT, "offer", {"type": "offer", "sdp": "v=0"})
        self.assertEqual(student.actions, ["accept"])
        self.assertEqual(rider.sent[-1]["payload"]["sdp"], "v=0")

    async def test_accepting_in_one_tab_silences_the_others(self) -> None:
        self.connect(STUDENT)
        first, second = self.connect(RIDER), self.connect(RIDER)
        await self.signal(first, RIDER, "accept")
        self.assertEqual((first.actions, second.actions), ([], ["handled"]))

    async def test_offline_rider_is_reported(self) -> None:
        student = self.connect(STUDENT)
        await self.signal(student, STUDENT, "invite")
        self.assertEqual(student.actions, ["unavailable"])
        self.assertIn("not online", student.sent[0]["detail"])

    async def test_outsiders_and_finished_orders_cannot_call(self) -> None:
        rider = self.connect(RIDER)
        stranger = Account("CB.SC.U4CSE24001", Role.STUDENT, "Stranger")
        outsider = self.connect(stranger)
        await self.signal(outsider, stranger, "invite")
        self.assertEqual(outsider.actions, ["unavailable"])

        self.order["status"] = OrderStatus.DELIVERED.value
        student = self.connect(STUDENT)
        await self.signal(student, STUDENT, "invite")
        self.assertEqual(student.actions, ["unavailable"])
        self.assertEqual(rider.sent, [])

    async def test_malformed_signals_are_ignored(self) -> None:
        student, rider = self.connect(STUDENT), self.connect(RIDER)
        await self.signal(student, STUDENT, "shout")
        await self.signal(student, STUDENT, ["invite"])
        await self.signal(student, STUDENT, "offer", "x" * 40_000)
        self.assertEqual((student.sent, rider.sent), ([], []))


def order(student: str, when: datetime, *item_ids: int) -> dict:
    return {"student": student, "created_at": when.isoformat(), "item_ids": list(item_ids)}


NOON = datetime(2026, 12, 1, 7, 0, tzinfo=timezone.utc)  # 12:30 IST
EVENING = datetime(2026, 12, 1, 11, 30, tzinfo=timezone.utc)  # 17:00 IST
DAY = timedelta(days=1)


class NextOrderModelTests(unittest.TestCase):
    def setUp(self) -> None:
        self.menu = [dict(item) for item in DEFAULT_MENU]

    def predict(self, history: list[dict], now: datetime, campus: list[dict] | None = None, **kwargs) -> list[dict]:
        return NextOrderModel.fit(campus or history, self.menu).predict(history, menu=self.menu, now=now, **kwargs)

    def test_needs_two_orders(self) -> None:
        self.assertEqual(self.predict([order("a", NOON, 19)], NOON + DAY), [])

    def test_two_repeat_orders_put_that_dish_first(self) -> None:
        result = self.predict([order("a", NOON, 19), order("a", NOON + DAY, 19)], NOON + 2 * DAY)
        self.assertEqual(result[0]["id"], 19)
        self.assertGreater(result[0]["probability"], 0.3)
        self.assertLessEqual(len(result), 3)
        self.assertTrue(all(item["probability"] >= 0.02 for item in result))

    def test_confidence_grows_with_history(self) -> None:
        campus = [order(f"s{i}", NOON, item["id"]) for i, item in enumerate(self.menu)]
        history = [order("a", NOON + day * DAY, 19) for day in range(10)]
        early = self.predict(history[:2], NOON + 2 * DAY, campus)[0]["probability"]
        later = self.predict(history, NOON + 10 * DAY, campus)[0]["probability"]
        self.assertLess(early, 0.65)
        self.assertGreater(later, early + 0.15)

    def test_prediction_follows_the_time_of_day(self) -> None:
        history = []
        for day in range(3):
            history += [order("a", NOON + day * DAY, 17), order("a", EVENING + day * DAY, 16)]
        self.assertEqual(self.predict(history, NOON + 3 * DAY)[0]["id"], 17)
        self.assertEqual(self.predict(history, EVENING + 3 * DAY)[0]["id"], 16)

    def test_sold_out_and_disliked_dishes_drop(self) -> None:
        history = [order("a", NOON, 19, 10), order("a", NOON + DAY, 19, 10)]
        self.assertEqual(self.predict(history, NOON + 2 * DAY, ratings={19: 1.0})[0]["id"], 10)
        next(item for item in self.menu if item["id"] == 19)["available"] = False
        self.assertNotIn(19, [item["id"] for item in self.predict(history, NOON + 2 * DAY)])

    def test_dishes_removed_from_the_menu_are_ignored(self) -> None:
        history = [order("a", NOON, 999), order("a", NOON + DAY, 19), order("a", NOON + 2 * DAY, 19)]
        self.assertEqual(self.predict(history, NOON + 3 * DAY)[0]["id"], 19)

    def test_training_beats_campus_popularity_on_unseen_orders(self) -> None:
        rng = random.Random(7)
        ids = [item["id"] for item in self.menu]
        train, held_out = [], []
        for s in range(60):
            lunch, snack = rng.sample(ids, 2)
            history = []
            for day in range(5):
                base, favourite = (NOON, lunch) if rng.random() < 0.5 else (EVENING, snack)
                dish = favourite if rng.random() < 0.8 else rng.choice(ids)
                history.append(order(f"s{s}", base + day * DAY, dish))
            train += history[:-1]
            held_out.append((history[:-1], history[-1]))
        model = NextOrderModel.fit(train, self.menu)
        self.assertEqual(model.examples, 120)
        counts = {i: sum(i in row["item_ids"] for row in train) for i in ids}
        popular = set(sorted(ids, key=counts.__getitem__, reverse=True)[:3])
        hits = baseline = 0
        for history, actual in held_out:
            top = model.predict(history, menu=self.menu, now=datetime.fromisoformat(actual["created_at"]))
            hits += actual["item_ids"][0] in {item["id"] for item in top}
            baseline += actual["item_ids"][0] in popular
        self.assertGreater(hits / 60, 0.55)
        self.assertGreater(hits, 2 * baseline)


class NextOrderEndpointTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        main.orders.clear()
        main._next_order_cache.clear()
        reset_parity_memory()
        main.menu[:] = [dict(item) for item in DEFAULT_MENU]
        self.addCleanup(main.orders.clear)
        self.addCleanup(main._next_order_cache.clear)

    def deliver(self, number: int, item_id: int) -> None:
        created = datetime.now(timezone.utc) - timedelta(days=5 - number)
        main.orders[f"N{number}"] = {
            "id": f"N{number}", "student": STUDENT.credential, "canteen": "Main Canteen", "status": OrderStatus.DELIVERED.value,
            "created_at": created.isoformat(), "items": [{"item_id": item_id, "quantity": 1}],
        }

    async def test_unlocks_on_the_second_delivery(self) -> None:
        self.deliver(1, 19)
        locked = await main.predict_next_order(STUDENT)
        self.assertEqual((locked["ready"], locked["orders_needed"], locked["items"]), (False, 1, []))
        self.deliver(2, 19)
        ready = await main.predict_next_order(STUDENT)
        self.assertTrue(ready["ready"])
        self.assertEqual(ready["items"][0]["id"], 19)


if __name__ == "__main__":
    unittest.main()
