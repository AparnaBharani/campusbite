from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo

IST = ZoneInfo("Asia/Kolkata")


def _to_ist(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(IST)


def predict_demand(history: list[dict[str, Any]], target: datetime | None = None) -> list[dict[str, Any]]:
    now = target or datetime.now(timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)
    cutoff = now - timedelta(days=28)
    now_ist = _to_ist(now)
    target_weekday = now_ist.weekday()
    target_hour = now_ist.hour

    by_item: dict[int, dict[str, Any]] = {}
    for row in history:
        raw_dt = row.get("occurred_at")
        if isinstance(raw_dt, str):
            try:
                obs_dt = datetime.fromisoformat(raw_dt.replace("Z", "+00:00"))
            except ValueError:
                continue
        elif isinstance(raw_dt, datetime):
            obs_dt = raw_dt
        else:
            continue
        if obs_dt.tzinfo is None:
            obs_dt = obs_dt.replace(tzinfo=timezone.utc)
        if obs_dt > now or obs_dt < cutoff:
            continue

        obs_ist = _to_ist(obs_dt)
        age_days = (now - obs_dt).total_seconds() / 86400.0
        recency_weight = 1.5 if age_days <= 7.0 else 1.0
        slot_weight = (
            2.5
            if (obs_ist.weekday() == target_weekday and obs_ist.hour == target_hour)
            else 1.4
            if obs_ist.weekday() == target_weekday
            else 1.2
            if obs_ist.hour == target_hour
            else 1.0
        )

        item_id = int(row["menu_item_id"])
        bucket = by_item.setdefault(item_id, {"score": 0.0, "samples": 0, "matching_slots": 0})
        bucket["score"] += float(row.get("quantity") or 1) * recency_weight * slot_weight
        bucket["samples"] += 1
        if obs_ist.weekday() == target_weekday and obs_ist.hour == target_hour:
            bucket["matching_slots"] += 1

    results = []
    for item_id, stats in by_item.items():
        confidence = (
            "high"
            if (stats["matching_slots"] >= 3 and stats["samples"] >= 8)
            else "medium"
            if stats["samples"] >= 4
            else "early"
        )
        results.append(
            {
                "menu_item_id": item_id,
                "predicted_demand": round((stats["score"] / 28.0), 1),
                "confidence": confidence,
            }
        )
    results.sort(key=lambda r: r["predicted_demand"], reverse=True)
    return results


def fallback_memory_history(menu: list[dict[str, Any]], now: datetime | None = None) -> list[dict[str, Any]]:
    """Generate deterministic 28-day campus mealtime demand history when PostgreSQL is off."""
    base_now = (now or datetime.now(timezone.utc)).replace(minute=0, second=0, microsecond=0)
    history: list[dict[str, Any]] = []
    for item in menu:
        item_id = int(item["id"])
        cat = item.get("category", "Snacks")
        hours = range(14, 21) if cat in ("Drinks", "Snacks") else range(11, 15)
        for day_offset in range(0, 28, 2):
            day_dt = _to_ist(base_now - timedelta(days=day_offset))
            for hour in hours:
                bucket_dt = day_dt.replace(hour=hour, minute=0, second=0, microsecond=0)
                if bucket_dt <= _to_ist(base_now):
                    qty = 1 + ((item_id * 7 + bucket_dt.weekday()) % 4)
                    history.append({"menu_item_id": item_id, "occurred_at": bucket_dt.astimezone(timezone.utc), "quantity": qty})
    return history
