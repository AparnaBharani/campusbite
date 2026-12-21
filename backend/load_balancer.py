from __future__ import annotations

import math
import time
from dataclasses import dataclass, field
from datetime import date, datetime, timezone
from typing import Any
from zoneinfo import ZoneInfo

from campus_map import CANTEENS, CENTER, DESTINATIONS

_IST = ZoneInfo("Asia/Kolkata")


def is_order_scheduled_hold(order: dict[str, Any], now: float | None = None) -> tuple[bool, str | None]:
    """Return (held, badge) if an order is scheduled for a future calendar date/time or unready preorder."""
    if bool(order.get("ready_for_pickup")):
        return False, None
    now_ts = time.time() if now is None else now
    now_ist = datetime.fromtimestamp(now_ts, tz=_IST)
    prep_buffer_sec = float(order.get("prep_duration_sec") or (int(order.get("prep_minutes") or 6) * 60)) + 300.0

    raw_for = str(order.get("scheduled_for") or "").strip()
    if raw_for:
        try:
            dt = datetime.fromisoformat(raw_for.replace("Z", "+00:00"))
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=_IST)
            dt_ist = dt.astimezone(_IST)
            if (dt_ist.timestamp() - now_ts) > prep_buffer_sec:
                return True, f"Scheduled Hold · {dt_ist.strftime('%d %b %I:%M %p')}"
            return False, None
        except ValueError:
            pass

    raw_date = str(order.get("scheduled_date") or "").strip()
    if len(raw_date) == 10:
        try:
            sched_d = date.fromisoformat(raw_date)
            if sched_d > now_ist.date():
                return True, f"Scheduled Hold · {sched_d.isoformat()}"
        except ValueError:
            pass

    if bool(order.get("is_preorder")):
        return True, f"Preorder Hold · {order.get('preorder_slot') or 'Scheduled'}"
    return False, None


def _lnglat_to_xy(lng: float, lat: float) -> tuple[float, float]:
    lat0, lng0 = CENTER
    x = round((lng - lng0) * 111_320 * math.cos(math.radians(lat0)), 1)
    y = round((lat - lat0) * 111_320, 1)
    return (x, y)


# 2D Campus Coordinate Grid (meters relative to Ettimadai campus center 10.9027N, 76.9006E)
# Preserves calibrated core anchors while deriving all remaining GeoJSON landmarks.
_BASE_COORDS_XY: dict[str, tuple[float, float]] = {
    # 3 Campus Canteens
    "Main Canteen": (65.0, -22.0),
    "MC": (65.0, -22.0),
    "IT Canteen": (-87.0, 100.0),
    "IT": (-87.0, 100.0),
    "MBA Canteen": (175.0, -100.0),
    "MBA": (175.0, -100.0),
    # Core Hostel Gates & Landmarks
    "Amritam Gate": (426.0, -211.0),
    "Vasishta Gate": (-295.0, -11.0),
    "Ganga Gate": (-229.0, -89.0),
    "Yagnavalkya Gate": (-175.0, -167.0),
    "Agasthya Bhavanam": (-229.0, -89.0),
    "Vasishta Bhavanam": (-295.0, -11.0),
    "Yagnavalkya Bhavanam": (-175.0, -167.0),
    "Mythreyi Bhavanam": (131.0, 189.0),
    "Gargi Bhavanam": (218.0, 233.0),
    "Academic Block 1 (AB1)": (0.0, 22.0),
    "Academic Block 3 (AB3)": (-131.0, 155.0),
}

CAMPUS_COORDS_XY: dict[str, tuple[float, float]] = {
    **{name: _lnglat_to_xy(lng, lat) for name, (lng, lat) in DESTINATIONS.items()},
    **{name: _lnglat_to_xy(lng, lat) for name, (lng, lat) in CANTEENS.items()},
    **_BASE_COORDS_XY,
}

CANTEEN_ALIASES: dict[str, str] = {
    "MC": "Main Canteen",
    "Main Canteen": "Main Canteen",
    "IT": "IT Canteen",
    "IT Canteen": "IT Canteen",
    "MBA": "MBA Canteen",
    "MBA Canteen": "MBA Canteen",
}

RIDER_FLEET: tuple[tuple[str, str, tuple[float, float]], ...] = (
    ("RIDER-01", "Ravi", (0.0, 0.0)),
    ("RIDER-02", "Arjun", (-131.0, 122.0)),
    ("RIDER-03", "Karthik", (164.0, -67.0)),
    ("RIDER-04", "Deepak", (66.0, 178.0)),
    ("RIDER-05", "Vikram", (-60.0, 55.0)),
)

MAX_BATCH_CAPACITY = 2
MAX_RIDER_ORDERS_PER_DAY = 15
SURGE_UTILIZATION_THRESHOLD = 0.75
BATCH_GATE_DISTANCE_THRESHOLD_M = 220.0
BATCH_WINDOW_SECONDS = 180.0
CAMPUS_SPEED_M_PER_MIN = 250.0  # ~15 km/h effective campus road fallback speed

MENU_PREP_MINUTES: dict[int, int] = {
    3: 5,   # Paneer Roll
    4: 4,   # Veg Sandwich
    5: 6,   # Masala Dosa
    6: 6,   # Masala Dosa
    7: 7,   # Fried Rice
    8: 7,   # Veg Fried Rice
    9: 3,   # Samosa
    10: 2,  # Lime Juice
    11: 5,  # Paneer Roll
    12: 2,  # Tea
    13: 3,  # Cold Coffee
    14: 3,  # Veg Puff
    15: 7,  # Chilli Parotta
    16: 2,  # Filter Coffee
    17: 8,  # Veg Biryani
    18: 6,  # Chole Bhature
    19: 9,  # Chicken Biryani
    20: 6,  # Egg Fried Rice
    21: 6,  # Chicken Roll
    22: 3,  # Egg Puff
}


@dataclass(frozen=True)
class CostWeights:
    w1_first_mile: float = 5.0
    w2_active_load: float = 2.5
    w3_fatigue: float = 0.4
    w4_wait_time: float = 0.5


DEFAULT_WEIGHTS = CostWeights()


@dataclass
class RiderRuntime:
    id: str
    name: str
    coord: tuple[float, float]
    lnglat: tuple[float, float] | None = None
    active_orders: list[str] = field(default_factory=list)
    completed_deliveries_today: int = 0
    available: bool = True
    unavailable_reason: str | None = None


def resolve_coord(location: str) -> tuple[float, float]:
    if location in CAMPUS_COORDS_XY:
        return CAMPUS_COORDS_XY[location]
    canonical = CANTEEN_ALIASES.get(location)
    if canonical and canonical in CAMPUS_COORDS_XY:
        return CAMPUS_COORDS_XY[canonical]
    return (0.0, 0.0)


def calculate_distance(a: tuple[float, float], b: tuple[float, float], metric: str = "euclidean") -> float:
    dx = abs(a[0] - b[0])
    dy = abs(a[1] - b[1])
    if metric == "manhattan":
        return dx + dy
    return math.hypot(dx, dy)


def estimate_travel_minutes(distance_m: float, speed_m_per_min: float = CAMPUS_SPEED_M_PER_MIN) -> float:
    return round(max(0.5, distance_m / max(1.0, speed_m_per_min)), 2) if distance_m > 0 else 0.5


def compute_first_mile_time(
    rider_coord: tuple[float, float],
    canteen: str,
    metric: str = "euclidean",
    *,
    rider_lnglat: tuple[float, float] | None = None,
    campus_map: Any = None,
) -> float:
    canonical = CANTEEN_ALIASES.get(canteen, canteen)
    if campus_map is not None and rider_lnglat is not None:
        try:
            eta = campus_map.route_with_eta_from_coord(rider_lnglat, canonical)
            return float(eta["travel_min"])
        except Exception:
            pass
    canteen_coord = resolve_coord(canonical)
    dist = calculate_distance(rider_coord, canteen_coord, metric=metric)
    return estimate_travel_minutes(dist)


def compute_last_mile_time(
    canteen: str,
    destination: str,
    metric: str = "euclidean",
    *,
    campus_map: Any = None,
) -> float:
    canonical = CANTEEN_ALIASES.get(canteen, canteen)
    if campus_map is not None:
        try:
            eta = campus_map.route_with_eta(canonical, destination)
            return float(eta["travel_min"])
        except Exception:
            pass
    dist = calculate_distance(resolve_coord(canonical), resolve_coord(destination), metric=metric)
    return estimate_travel_minutes(dist)


def compute_delivery_time_estimate(
    assignment_delay_min: float,
    first_mile_min: float,
    prep_time_min: float,
    last_mile_min: float,
) -> float:
    """Swiggy core equation: DeliveryTime = max(AssignmentDelay + FirstMile, PrepTime) + LastMile."""
    return round(max(assignment_delay_min + first_mile_min, prep_time_min) + last_mile_min, 2)


def build_distance_matrix() -> dict[str, Any]:
    canteens = list(CANTEENS.keys())
    gates = list(DESTINATIONS.keys())
    matrix: dict[str, dict[str, dict[str, float]]] = {}
    for canteen in canteens:
        c_xy = resolve_coord(canteen)
        matrix[canteen] = {}
        for gate in gates:
            g_xy = resolve_coord(gate)
            euclid = round(calculate_distance(c_xy, g_xy, "euclidean"), 1)
            manhattan = round(calculate_distance(c_xy, g_xy, "manhattan"), 1)
            matrix[canteen][gate] = {
                "euclidean_m": euclid,
                "manhattan_m": manhattan,
                "last_mile_min": estimate_travel_minutes(euclid),
            }
    return {"coords": CAMPUS_COORDS_XY, "matrix": matrix}


def compute_remaining_prep_minutes(order: dict[str, Any], now: float | None = None) -> float:
    now_ts = time.time() if now is None else now
    if order.get("status") in ("OUT_FOR_DELIVERY", "ARRIVED_AT_HOSTEL", "DELIVERED", "CANCELLED"):
        return 0.0
    if order.get("ready_for_pickup"):
        return 0.0
    started = order.get("prep_started_at")
    duration_sec = float(order.get("prep_duration_sec", order.get("prep_minutes", 6) * 60))
    if not started:
        return round(duration_sec / 60.0, 2)
    remaining_sec = max(0.0, duration_sec - (now_ts - float(started)))
    return round(remaining_sec / 60.0, 2)


def compute_jit_status(
    order: dict[str, Any],
    riders: dict[str, RiderRuntime],
    now: float | None = None,
    *,
    campus_map: Any = None,
) -> dict[str, Any]:
    """Compute JIT Hold time: jitHoldTime = max(0, remainingPrepTime - minFirstMileETA)."""
    now_ts = time.time() if now is None else now
    remaining_prep_min = compute_remaining_prep_minutes(order, now_ts)
    available_riders = [
        r for r in riders.values()
        if r.available
        and len(r.active_orders) < MAX_BATCH_CAPACITY
        and (r.completed_deliveries_today + len(r.active_orders)) < MAX_RIDER_ORDERS_PER_DAY
    ]
    candidate_pool = available_riders or list(riders.values())
    min_first_mile = min(
        compute_first_mile_time(r.coord, order["canteen"], rider_lnglat=r.lnglat, campus_map=campus_map)
        for r in candidate_pool
    )

    jit_hold_min = round(max(0.0, remaining_prep_min - min_first_mile), 2)
    last_mile_min = compute_last_mile_time(order["canteen"], order["destination"], campus_map=campus_map)
    assignment_delay_min = float(order.get("assignment_delay_min", 0.25))
    est_delivery_min = compute_delivery_time_estimate(
        assignment_delay_min, min_first_mile, remaining_prep_min, last_mile_min
    )
    sched_held, sched_badge = is_order_scheduled_hold(order, now_ts)
    ready_to_dispatch = (jit_hold_min <= 0.01) and not sched_held
    wait_label = max(1, math.ceil(jit_hold_min)) if jit_hold_min > 0.01 else 0
    jit_badge = (
        (sched_badge or "Scheduled Hold")
        if sched_held
        else ("Ready for Dispatch" if ready_to_dispatch else f"JIT Hold (Wait {wait_label}m)")
    )
    return {
        "order_id": order["id"],
        "remaining_prep_min": remaining_prep_min,
        "min_first_mile_min": round(min_first_mile, 2),
        "last_mile_min": last_mile_min,
        "jit_hold_min": jit_hold_min,
        "ready_for_dispatch": ready_to_dispatch,
        "jit_badge": jit_badge,
        "estimated_delivery_min": est_delivery_min,
    }


def can_batch_orders(order_a: dict[str, Any], order_b: dict[str, Any]) -> bool:
    """VRP-Lite batching check: same canteen, same/adjacent gate, same ready window."""
    if order_a["id"] == order_b["id"]:
        return False
    if CANTEEN_ALIASES.get(order_a["canteen"], order_a["canteen"]) != CANTEEN_ALIASES.get(order_b["canteen"], order_b["canteen"]):
        return False
    gate_dist = calculate_distance(resolve_coord(order_a["destination"]), resolve_coord(order_b["destination"]))
    if gate_dist > BATCH_GATE_DISTANCE_THRESHOLD_M:
        return False
    ready_a = float(order_a.get("prep_started_at") or time.time()) + float(order_a.get("prep_duration_sec") or 0)
    ready_b = float(order_b.get("prep_started_at") or time.time()) + float(order_b.get("prep_duration_sec") or 0)
    return abs(ready_a - ready_b) <= BATCH_WINDOW_SECONDS


def group_compatible_batches(dispatchable_orders: list[dict[str, Any]]) -> list[list[dict[str, Any]]]:
    """Group dispatchable orders into singletons or compatible pairs (max batch size 2)."""
    sorted_orders = sorted(dispatchable_orders, key=lambda o: o.get("created_at", ""))
    used: set[str] = set()
    units: list[list[dict[str, Any]]] = []
    for index, primary in enumerate(sorted_orders):
        if primary["id"] in used:
            continue
        used.add(primary["id"])
        batch = [primary]
        for candidate in sorted_orders[index + 1 :]:
            if candidate["id"] in used:
                continue
            if can_batch_orders(primary, candidate):
                used.add(candidate["id"])
                batch.append(candidate)
                break
        units.append(batch)
    return units


def compute_edge_cost(
    rider: RiderRuntime,
    unit_orders: list[dict[str, Any]],
    weights: CostWeights = DEFAULT_WEIGHTS,
    now: float | None = None,
    *,
    campus_map: Any = None,
) -> dict[str, Any]:
    now_ts = time.time() if now is None else now
    primary = unit_orders[0]
    first_mile = compute_first_mile_time(
        rider.coord,
        primary["canteen"],
        rider_lnglat=rider.lnglat,
        campus_map=campus_map,
    )
    active_load = len(rider.active_orders)
    fatigue = rider.completed_deliveries_today
    wait_minutes = max(
        (max(0.0, (now_ts - float(o.get("paid_at") or o.get("prep_started_at") or now_ts)) / 60.0) for o in unit_orders),
        default=0.0,
    )
    # Slight batch efficiency bonus when serving 2 compatible orders in 1 trip.
    batch_bonus = 1.0 if len(unit_orders) == 2 else 0.0
    total_cost = (
        (weights.w1_first_mile * first_mile)
        + (weights.w2_active_load * active_load)
        + (weights.w3_fatigue * fatigue)
        - (weights.w4_wait_time * wait_minutes)
        - batch_bonus
    )
    return {
        "rider_id": rider.id,
        "rider_name": rider.name,
        "order_ids": [o["id"] for o in unit_orders],
        "canteen": primary["canteen"],
        "destinations": [o["destination"] for o in unit_orders],
        "first_mile_min": round(first_mile, 2),
        "active_order_load": active_load,
        "completed_deliveries_today": fatigue,
        "order_wait_min": round(wait_minutes, 2),
        "batch_bonus": batch_bonus,
        "total_cost": round(total_cost, 3),
    }


def solve_min_cost_bipartite_matching(
    dispatchable_orders: list[dict[str, Any]],
    riders: dict[str, RiderRuntime],
    weights: CostWeights = DEFAULT_WEIGHTS,
    now: float | None = None,
    all_orders: dict[str, dict[str, Any]] | None = None,
    allow_batching: bool = True,
    campus_map: Any = None,
) -> dict[str, Any]:
    """Exact minimum-cost bipartite matching (branch-and-bound) favoring nearest eligible riders."""
    now_ts = time.time() if now is None else now
    if not dispatchable_orders:
        return {"assignments": [], "cost_matrix": [], "total_cost": 0.0, "unassigned_order_ids": []}

    units = group_compatible_batches(dispatchable_orders) if allow_batching else [[o] for o in dispatchable_orders]
    eligible_riders = [
        r for r in riders.values()
        if r.available
        and len(r.active_orders) < MAX_BATCH_CAPACITY
        and (r.completed_deliveries_today + len(r.active_orders)) < MAX_RIDER_ORDERS_PER_DAY
    ]

    # Build full cost matrix across all riders (marking ineligible riders cleanly for inspection).
    all_matrix_rows: list[dict[str, Any]] = []
    unit_rider_costs: list[list[tuple[int, float, dict[str, Any]]]] = []

    for unit_idx, unit in enumerate(units):
        row_candidates: list[tuple[int, float, dict[str, Any]]] = []
        for rider_idx, rider in enumerate(riders.values()):
            edge = compute_edge_cost(rider, unit, weights=weights, now=now_ts, campus_map=campus_map)
            at_daily_cap = (rider.completed_deliveries_today + len(rider.active_orders) + len(unit)) > MAX_RIDER_ORDERS_PER_DAY
            can_take = rider.available and (len(rider.active_orders) + len(unit) <= MAX_BATCH_CAPACITY) and not at_daily_cap
            if can_take and len(rider.active_orders) > 0 and all_orders is not None:
                existing = all_orders.get(rider.active_orders[0])
                if existing and not can_batch_orders(existing, unit[0]):
                    can_take = False
            edge["eligible"] = can_take
            edge["chosen"] = False
            if at_daily_cap:
                edge["reason"] = f"Daily limit reached ({rider.completed_deliveries_today}/{MAX_RIDER_ORDERS_PER_DAY})"
            else:
                edge["reason"] = "Unavailable (dropped/busy)" if not can_take else "Nearest eligible candidate"
            all_matrix_rows.append(edge)
            if can_take:
                row_candidates.append((rider_idx, edge["total_cost"], edge))
        unit_rider_costs.append(sorted(row_candidates, key=lambda item: item[1]))

    rider_list = list(riders.values())
    best_cost = float("inf")
    best_pairs: dict[int, int] = {}

    # Exact branch-and-bound over units -> riders (each unit assigned to at most 1 distinct rider slot).
    # For N <= 5 riders, branching over min(len(units), 5) finishes in microseconds.
    max_assignable = min(len(units), len(eligible_riders))
    if max_assignable > 0:
        used_riders: set[int] = set()

        def dfs(unit_i: int, assigned_count: int, acc_cost: float, current: dict[int, int]) -> None:
            nonlocal best_cost, best_pairs
            if assigned_count == max_assignable or unit_i == len(units):
                if assigned_count > len(best_pairs) or (
                    assigned_count == len(best_pairs) and acc_cost < best_cost
                ):
                    best_cost = acc_cost
                    best_pairs = dict(current)
                return

            remaining_units = len(units) - unit_i
            if assigned_count + remaining_units < len(best_pairs):
                return

            for r_idx, cost_val, _ in unit_rider_costs[unit_i]:
                if r_idx in used_riders:
                    continue
                used_riders.add(r_idx)
                current[unit_i] = r_idx
                dfs(unit_i + 1, assigned_count + 1, acc_cost + cost_val, current)
                del current[unit_i]
                used_riders.remove(r_idx)

            # Allow skipping only if fewer riders than units.
            if len(units) > len(eligible_riders):
                dfs(unit_i + 1, assigned_count, acc_cost, current)

        dfs(0, 0, 0.0, {})

    assignments: list[dict[str, Any]] = []
    assigned_order_ids: set[str] = set()
    for unit_i, r_idx in best_pairs.items():
        rider = rider_list[r_idx]
        unit = units[unit_i]
        edge = compute_edge_cost(rider, unit, weights=weights, now=now_ts, campus_map=campus_map)
        for row in all_matrix_rows:
            if row["rider_id"] == rider.id and row["order_ids"] == edge["order_ids"]:
                row["chosen"] = True
                row["reason"] = (
                    f"Min-cost match (FirstMile {edge['first_mile_min']}m, Load {edge['active_order_load']}, Fatigue {edge['completed_deliveries_today']})"
                )
        assignments.append(
            {
                "rider_id": rider.id,
                "rider_name": rider.name,
                "order_ids": edge["order_ids"],
                "batched": len(unit) > 1,
                "batch_size": len(unit),
                "total_cost": edge["total_cost"],
                "first_mile_min": edge["first_mile_min"],
            }
        )
        assigned_order_ids.update(edge["order_ids"])

    unassigned = [o["id"] for o in dispatchable_orders if o["id"] not in assigned_order_ids]
    return {
        "assignments": assignments,
        "cost_matrix": all_matrix_rows,
        "total_cost": round(best_cost if best_cost < float("inf") else 0.0, 3),
        "unassigned_order_ids": unassigned,
    }


def compute_fleet_utilization(orders: dict[str, dict[str, Any]], riders: dict[str, RiderRuntime]) -> dict[str, Any]:
    active_statuses = {"PLACED", "AVAILABLE_PENDING_PAYMENT", "PREPARING", "PREPARING_AWAITING_RIDER", "RIDER_AT_CANTEEN", "FOOD_RECEIVED", "OUT_FOR_DELIVERY", "ARRIVED_AT_HOSTEL"}
    active_count = sum(1 for o in orders.values() if o.get("status") in active_statuses)
    available_riders = sum(
        1 for r in riders.values()
        if r.available and (r.completed_deliveries_today + len(r.active_orders)) < MAX_RIDER_ORDERS_PER_DAY
    )
    total_riders = max(1, len(riders))
    total_capacity = total_riders * MAX_BATCH_CAPACITY
    utilization_ratio = active_count / total_capacity
    utilization_pct = round(min(100.0, utilization_ratio * 100.0), 1)
    peak_surge = utilization_ratio >= SURGE_UTILIZATION_THRESHOLD
    delivery_slots = [
        {"id": "SLOT_NOW", "label": "Immediate (10–20 min)", "recommended": not peak_surge, "note": "High demand — may batch" if peak_surge else "Standard dispatch"},
        {"id": "SLOT_20_30", "label": "Next Window (20–30 min)", "recommended": peak_surge, "note": "Recommended during peak surge" if peak_surge else "Scheduled"},
        {"id": "SLOT_30_40", "label": "Off-Peak Slot (30–40 min)", "recommended": False, "note": "Guaranteed smooth prep & delivery"},
    ]
    return {
        "active_orders": active_count,
        "total_riders": total_riders,
        "available_riders": available_riders,
        "max_batch_capacity": MAX_BATCH_CAPACITY,
        "total_capacity": total_capacity,
        "utilization_pct": utilization_pct,
        "surge_threshold_pct": int(SURGE_UTILIZATION_THRESHOLD * 100),
        "peak_surge_active": peak_surge,
        "delivery_slots": delivery_slots,
    }


class DispatchTracker:
    """In-memory spatial state, JIT status, cost matrix, and SAGA event stream."""

    def __init__(self) -> None:
        self.riders: dict[str, RiderRuntime] = {
            rid: RiderRuntime(id=rid, name=name, coord=coord)
            for rid, name, coord in RIDER_FLEET
        }
        self.event_log: list[dict[str, Any]] = []
        self.last_cost_matrix: list[dict[str, Any]] = []
        self.weights: CostWeights = DEFAULT_WEIGHTS
        self._jit_logged: set[str] = set()

    def reset_for_tests(self) -> None:
        self.__init__()

    def sync_from_simulator(self, gps_sim: Any) -> None:
        if gps_sim is None:
            return
        sim_riders = getattr(gps_sim, "riders", None)
        if not isinstance(sim_riders, dict):
            return
        for rid, sim_rider in sim_riders.items():
            rider = self.riders.get(rid)
            if not rider or not isinstance(sim_rider, dict):
                continue
            pos = sim_rider.get("position")
            if isinstance(pos, (list, tuple)) and len(pos) >= 2:
                lng, lat = float(pos[0]), float(pos[1])
                rider.lnglat = (lng, lat)
                rider.coord = _lnglat_to_xy(lng, lat)

    def emit_event(self, event_type: str, message: str, *, order_id: str | None = None, rider_id: str | None = None, metadata: dict[str, Any] | None = None) -> dict[str, Any]:
        entry = {
            "id": f"EVT-{len(self.event_log) + 1:04d}",
            "timestamp": time.strftime("%H:%M:%S"),
            "ts_epoch": round(time.time(), 3),
            "type": event_type,
            "order_id": order_id,
            "rider_id": rider_id,
            "message": message,
            "metadata": metadata or {},
        }
        self.event_log.insert(0, entry)
        if len(self.event_log) > 200:
            del self.event_log[200:]
        return entry

    def record_jit_if_held(self, order_id: str, jit_info: dict[str, Any]) -> None:
        if not jit_info["ready_for_dispatch"] and order_id not in self._jit_logged:
            self._jit_logged.add(order_id)
            self.emit_event(
                "JITHold",
                f"Order #{order_id} held for JIT ({jit_info['jit_badge']}) — prep {jit_info['remaining_prep_min']}m vs min first-mile {jit_info['min_first_mile_min']}m",
                order_id=order_id,
                metadata=jit_info,
            )

    def sync_rider_from_order_assignment(self, rider_id: str, order_id: str) -> None:
        rider = self.riders.get(rider_id)
        if rider and order_id not in rider.active_orders:
            rider.active_orders.append(order_id)

    def complete_order_for_rider(self, rider_id: str, order_id: str, dropoff_gate: str) -> None:
        rider = self.riders.get(rider_id)
        if not rider:
            return
        if order_id in rider.active_orders:
            rider.active_orders.remove(order_id)
        rider.completed_deliveries_today += 1
        rider.coord = resolve_coord(dropoff_gate)
        self.emit_event(
            "Delivered",
            f"{rider.name} ({rider.id}) delivered #{order_id} at {dropoff_gate}; rider location updated to {rider.coord}",
            order_id=order_id,
            rider_id=rider_id,
        )

    def release_order_from_rider(self, rider_id: str, order_id: str) -> None:
        rider = self.riders.get(rider_id)
        if rider and order_id in rider.active_orders:
            rider.active_orders.remove(order_id)

    def drop_rider(self, rider_id: str, reason: str = "Breakdown / Rider Drop") -> list[str]:
        rider = self.riders.get(rider_id)
        if not rider:
            return []
        affected = list(rider.active_orders)
        rider.available = False
        rider.unavailable_reason = reason
        rider.active_orders.clear()
        self.emit_event(
            "RiderCancelled",
            f"{rider.name} ({rider_id}) dropped ({reason}); releasing {len(affected)} order(s) for SAGA compensation",
            rider_id=rider_id,
            metadata={"affected_orders": affected, "reason": reason},
        )
        return affected

    def restore_rider(self, rider_id: str) -> None:
        rider = self.riders.get(rider_id)
        if rider:
            rider.available = True
            rider.unavailable_reason = None
