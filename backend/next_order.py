"""Next-order prediction: which dish is this student most likely to order now?

A conditional-logit (softmax) model over the menu. Eight interpretable features describe each
(student history, dish, time) pair and one shared weight vector is learned from every student's
past "history -> next order" step. An LSTM would need far more than two or three orders per student;
here the student's own history enters through the features, so predictions are personal from order two,
while the Gaussian prior keeps the weights sensible until the campus has generated enough data.
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

import numpy as np

from recommendations import IST

MIN_ORDERS = 2
HISTORY_WINDOW = 50
RECENCY_DECAY = 0.85
HOUR_BANDWIDTH = 2.0
PRIOR_STRENGTH = 10.0
DISLIKED_RATING = 2.5
TRUST_HALF_LIFE = 2.0  # orders at which the student's own pattern and campus demand count equally
MIN_PROBABILITY = 0.02  # below this a dish is noise, not a prediction

# Order matters: these index the feature axis.
FEATURES = (
    "repeat",  # recency-weighted share of past orders containing the dish
    "last_order",  # was in the most recent order
    "sequence",  # the student's own "after X comes Y" habit
    "hour",  # ordered by this student around this time of day
    "category",
    "canteen",
    "campus_hour",  # popular campus-wide around this time
    "campus_sequence",  # campus-wide "after X comes Y"
)
PRIOR_WEIGHTS = np.array([3.0, 0.3, 1.2, 2.0, 1.0, 0.7, 0.8, 0.8])

_HOURS = np.arange(24)
_HOUR_GAP = np.abs(_HOURS[:, None] - _HOURS[None, :])
HOUR_KERNEL = np.exp(-0.5 * (np.minimum(_HOUR_GAP, 24 - _HOUR_GAP) / HOUR_BANDWIDTH) ** 2)


def _parse_time(value: Any) -> datetime:
    parsed = value if isinstance(value, datetime) else datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def _softmax(scores: np.ndarray) -> np.ndarray:
    shifted = np.exp(scores - scores.max(axis=-1, keepdims=True))
    return shifted / shifted.sum(axis=-1, keepdims=True)


class NextOrderModel:
    def __init__(self, menu: list[dict[str, Any]]) -> None:
        self.item_ids = [int(item["id"]) for item in menu]
        self.index = {item_id: i for i, item_id in enumerate(self.item_ids)}
        self.same_category = self._same([item["category"] for item in menu])
        self.same_canteen = self._same([item["canteen"] for item in menu])
        size = len(menu)
        self.hour_counts = np.zeros((24, size))
        self.follow_counts = np.zeros((size, size))
        self.weights = PRIOR_WEIGHTS.copy()
        self.examples = 0

    @staticmethod
    def _same(labels: list[Any]) -> np.ndarray:
        column = np.array([str(label) for label in labels], dtype=object)
        return (column[:, None] == column[None, :]).astype(float)

    @classmethod
    def fit(cls, orders: list[dict[str, Any]], menu: list[dict[str, Any]]) -> "NextOrderModel":
        """Walk orders in time order so each training example only sees what happened before it."""
        model = cls(menu)
        histories: dict[str, list[tuple[int, np.ndarray]]] = {}
        examples: list[np.ndarray] = []
        targets: list[np.ndarray] = []
        for order in sorted(orders, key=lambda row: _parse_time(row["created_at"])):
            step = model._encode(order)
            if step is None:
                continue
            hour, basket = step
            history = histories.setdefault(str(order["student"]), [])
            if len(history) >= MIN_ORDERS:
                examples.append(model._features(history, hour))
                targets.append(basket / basket.sum())
            model.hour_counts[hour] += basket
            if history:
                model.follow_counts += np.outer(history[-1][1], basket)
            history.append(step)
            del history[:-HISTORY_WINDOW]
        if examples:
            model.examples = len(examples)
            model._learn(np.stack(examples), np.stack(targets))
        return model

    def _encode(self, order: dict[str, Any]) -> tuple[int, np.ndarray] | None:
        basket = np.zeros(len(self.item_ids))
        for item_id in order["item_ids"]:
            position = self.index.get(int(item_id))
            if position is not None:
                basket[position] = 1.0
        if not basket.any():
            return None  # every dish in it has since left the menu
        return _parse_time(order["created_at"]).astimezone(IST).hour, basket

    def _features(self, history: list[tuple[int, np.ndarray]], hour: int) -> np.ndarray:
        baskets = np.stack([basket for _, basket in history])
        hours = np.array([h for h, _ in history])
        last = baskets[-1]
        recency = RECENCY_DECAY ** np.arange(len(history) - 1, -1, -1)
        repeat = recency @ baskets / recency.sum()

        # How often did each dish follow a basket that overlaps the latest one?
        overlap = (baskets[:-1] @ last > 0).astype(float)
        sequence = overlap @ baskets[1:] / (overlap.sum() + 1.0)

        closeness = HOUR_KERNEL[hour][hours]
        by_hour = closeness @ baskets / (closeness.sum() + 0.5)

        taste = repeat / repeat.sum()
        campus_hour = HOUR_KERNEL[hour] @ self.hour_counts
        campus_next = last @ self.follow_counts
        return np.stack(
            [
                repeat,
                last,
                sequence,
                by_hour,
                self.same_category @ taste,
                self.same_canteen @ taste,
                campus_hour / (campus_hour.max() + 1.0),
                campus_next / (campus_next.sum() + 5.0),
            ],
            axis=1,
        )

    def _learn(self, features: np.ndarray, targets: np.ndarray) -> None:
        """Newton steps with halving on the convex MAP objective (softmax loss + Gaussian prior)."""

        def loss(weights: np.ndarray) -> float:
            log_probs = np.log(_softmax(features @ weights) + 1e-12)
            return float(-(targets * log_probs).sum() + 0.5 * PRIOR_STRENGTH * ((weights - PRIOR_WEIGHTS) ** 2).sum())

        weights, current = self.weights, loss(self.weights)
        for _ in range(12):
            probs = _softmax(features @ weights)
            mean = np.einsum("mn,mnf->mf", probs, features)
            gradient = np.einsum("mn,mnf->f", probs - targets, features) + PRIOR_STRENGTH * (weights - PRIOR_WEIGHTS)
            hessian = np.einsum("mn,mnf,mng->fg", probs, features, features) - mean.T @ mean
            hessian += PRIOR_STRENGTH * np.eye(len(weights))
            step = np.linalg.solve(hessian, gradient)
            scale = 1.0
            while scale > 1e-3 and loss(weights - scale * step) > current:
                scale /= 2
            if scale <= 1e-3:
                break
            weights = weights - scale * step
            previous, current = current, loss(weights)
            if previous - current < 1e-6:
                break
        self.weights = weights

    def predict(
        self,
        history: list[dict[str, Any]],
        *,
        menu: list[dict[str, Any]],
        ratings: dict[int, float] | None = None,
        now: datetime | None = None,
        limit: int = 3,
    ) -> list[dict[str, Any]]:
        """Rank the dishes on sale right now for one student. ``history`` must be one student's orders."""
        ordered = sorted(history, key=lambda row: _parse_time(row["created_at"]))
        steps = [step for step in map(self._encode, ordered) if step][-HISTORY_WINDOW:]
        if len(steps) < MIN_ORDERS:
            return []
        hour = _parse_time(now or datetime.now(timezone.utc)).astimezone(IST).hour
        features = self._features(steps, hour)
        # A short history says little, so mix in campus demand and let confidence grow with each order.
        campus = HOUR_KERNEL[hour] @ self.hour_counts + 1.0
        trust = len(steps) / (len(steps) + TRUST_HALF_LIFE)
        probs = trust * _softmax(features @ self.weights) + (1 - trust) * campus / campus.sum()

        by_id = {int(item["id"]): item for item in menu}
        for i, item_id in enumerate(self.item_ids):
            if not by_id.get(item_id, {}).get("available", False):
                probs[i] = 0.0
            elif (ratings or {}).get(item_id, 5.0) <= DISLIKED_RATING:
                probs[i] *= 0.2
        if probs.sum() <= 0:
            return []
        probs = probs / probs.sum()

        times_ordered = np.sum([basket for _, basket in steps], axis=0)
        results = []
        for i in np.argsort(-probs, kind="stable")[:limit]:
            if probs[i] < MIN_PROBABILITY:
                break
            results.append(
                {
                    **by_id[self.item_ids[i]],
                    "probability": round(float(probs[i]), 3),
                    "reason": self._explain(features[i], int(times_ordered[i]), len(steps)),
                }
            )
        return results

    def _explain(self, features: np.ndarray, times: int, total: int) -> str:
        """Name the signal that contributed most to this dish's score."""
        contribution = dict(zip(FEATURES, features * self.weights))
        if times:
            personal = max(("repeat", "sequence", "hour"), key=contribution.__getitem__)
            if personal == "hour":
                return "You usually order this around now"
            if personal == "sequence":
                return "Often your next pick after your last order"
            return f"In {times} of your last {total} orders"
        strongest = max(("category", "canteen", "campus_hour", "campus_sequence"), key=contribution.__getitem__)
        return {
            "category": "Similar to what you usually order",
            "canteen": "From your usual canteen",
            "campus_hour": "Popular on campus right now",
            "campus_sequence": "Students often order this next",
        }[strongest]
