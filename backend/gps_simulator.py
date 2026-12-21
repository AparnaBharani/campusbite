from __future__ import annotations

import asyncio
import math
import time
from typing import Any, Awaitable, Callable

from campus_map import CampusMap

RIDER_SEEDS = [
    ("RIDER-01", "Ravi", 76.9006, 10.9027),
    ("RIDER-02", "Arjun", 76.8994, 10.9038),
    ("RIDER-03", "Karthik", 76.9021, 10.9021),
    ("RIDER-04", "Deepak", 76.9012, 10.9043),
    ("RIDER-05", "Vikram", 76.9001, 10.9032),
]
SIMULATION_SPEED_MULTIPLIER = 1.0


def _bearing(a: list[float], b: list[float]) -> float:
    lon1, lat1, lon2, lat2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    y = math.sin(lon2-lon1) * math.cos(lat2)
    x = math.cos(lat1)*math.sin(lat2) - math.sin(lat1)*math.cos(lat2)*math.cos(lon2-lon1)
    return (math.degrees(math.atan2(y, x)) + 360) % 360


def _angle_delta(b1: float, b2: float) -> float:
    diff = abs(b2 - b1) % 360.0
    return 360.0 - diff if diff > 180.0 else diff


def _segment_length(a: list[float], b: list[float]) -> float:
    return math.hypot((b[0]-a[0])*111_320*math.cos(math.radians((a[1]+b[1])/2)), (b[1]-a[1])*111_320)


class GpsSimulator:
    def __init__(self, campus: CampusMap, broadcast: Callable[[], Awaitable[None]]) -> None:
        self.campus = campus
        self.broadcast = broadcast
        self.riders: dict[str, dict[str, Any]] = {}
        self._task: asyncio.Task | None = None
        self._last_broadcast = 0.0
        self._seed_riders()

    def _seed_riders(self) -> None:
        graph_nodes = list(self.campus.graph.nodes) or []
        for index, (rider_id, name, lng, lat) in enumerate(RIDER_SEEDS):
            nearest = min(graph_nodes, key=lambda n: (float(self.campus.graph.nodes[n]["x"])-lng)**2+(float(self.campus.graph.nodes[n]["y"])-lat)**2) if graph_nodes else None
            start = [float(self.campus.graph.nodes[nearest]["x"]), float(self.campus.graph.nodes[nearest]["y"])] if nearest is not None else [lng, lat]
            patrol_target = graph_nodes[(index*17+43) % len(graph_nodes)] if graph_nodes else nearest
            route = self._node_path(nearest, patrol_target) if nearest is not None and patrol_target is not None else [start]
            self.riders[rider_id] = {"id": rider_id, "name": name, "status": "AVAILABLE", "position": start,
                                     "bearing": 0.0, "speed_kmh": 16.0, "order_id": None, "order_ids": [],
                                     "route": route, "purpose": "PATROL", "progress_m": 0.0, "route_index": 0,
                                     "patrol_index": (index*17+43) % max(1, len(graph_nodes)), "order": None,
                                     "location_source": None, "external_location_until": 0.0,
                                     "last_external_pos": None, "last_external_at": 0.0}

    def _node_path(self, start: Any, end: Any) -> list[list[float]]:
        if start is None or end is None:
            return []
        import networkx as nx
        try:
            nodes = nx.shortest_path(self.campus.graph, source=start, target=end, weight="length")
        except (nx.NetworkXNoPath, nx.NodeNotFound):
            nodes = nx.shortest_path(self.campus.graph.to_undirected(), source=start, target=end, weight="length")
        coords = [[float(self.campus.graph.nodes[n]["x"]), float(self.campus.graph.nodes[n]["y"])] for n in nodes]
        return coords if len(coords) > 1 else coords * 2

    def path(self, start: str, end: str) -> list[list[float]]:
        return self.campus.route(start, end)

    def route_distance(self, start: str, end: str) -> float:
        points = self.path(start, end)
        return sum(_segment_length(a, b) for a, b in zip(points, points[1:]))

    def assign_specific_rider(self, rider_id: str, order: dict[str, Any]) -> str:
        rider = self.riders.get(rider_id)
        if not rider:
            raise ValueError(f"Unknown rider {rider_id}")
        order_ids = rider.setdefault("order_ids", [])
        if order["id"] not in order_ids:
            order_ids.append(order["id"])
        rider["order_id"] = order_ids[0]
        rider["purpose"] = "ORDER"
        rider["order"] = order
        if rider["status"] == "AVAILABLE":
            rider["status"] = "RIDER_REQUESTED"
            rider["route"] = self.path(order["canteen"], order["destination"])
            rider["route_index"] = 0
            rider["progress_m"] = 0.0
            rider["speed_kmh"] = 0.0
        return rider["id"]

    def request_rider(self, order: dict[str, Any]) -> str:
        # Prefer idle riders among the 5-rider fleet, then allow batching up to 2.
        rider = next(
            (candidate for candidate in self.riders.values() if not candidate.get("order_ids")),
            None,
        )
        if not rider:
            rider = next(
                (candidate for candidate in self.riders.values() if len(candidate.get("order_ids", [])) < 2),
                None,
            )
        if not rider:
            raise ValueError("All campus riders are currently at full batch capacity; please retry shortly")
        return self.assign_specific_rider(rider["id"], order)

    def sync_active_orders(self, active_orders: dict[str, dict[str, Any]]) -> None:
        """Rebind riders on startup from persisted active PostgreSQL orders."""
        for order in active_orders.values():
            rider_id = order.get("rider_id")
            if not rider_id or rider_id not in self.riders:
                continue
            rider = self.riders[rider_id]
            rider["order_id"] = order["id"]
            order_ids = rider.setdefault("order_ids", [])
            if order["id"] not in order_ids:
                order_ids.append(order["id"])
            rider["purpose"] = "ORDER"
            rider["order"] = order
            if order["status"] in ("OUT_FOR_DELIVERY", "FOOD_RECEIVED"):
                rider["status"] = "OUT_FOR_DELIVERY"
                rider["route"] = self.path(order["canteen"], order["destination"])
                rider["route_index"] = 0
                rider["progress_m"] = 0.0
                rider["position"] = rider["route"][0]
                if order["status"] == "FOOD_RECEIVED":
                    order["food_received_at"] = time.time() - 1
            elif order["status"] == "RIDER_AT_CANTEEN":
                rider["status"] = "AT_CANTEEN"
                pickup = self.campus.graph.nodes[self.campus.landmark_nodes[order["canteen"]]]
                rider["route"] = [[float(pickup["x"]), float(pickup["y"])]]
                rider["route_index"] = 0
                rider["progress_m"] = 0.0
                rider["position"] = rider["route"][0]
            elif order["status"] == "ARRIVED_AT_HOSTEL":
                rider["status"] = "ARRIVED_AT_HOSTEL"
                rider["route"] = self.path(order["canteen"], order["destination"])
                rider["route_index"] = max(0, len(rider["route"]) - 1)
                if rider["route"]:
                    rider["position"] = rider["route"][-1]
            elif order.get("rider_accepted"):
                self.accept_request(rider_id, order)
            else:
                rider["status"] = "RIDER_REQUESTED"
                rider["route"] = self.path(order["canteen"], order["destination"])

    def accept_request(self, rider_id: str, order: dict[str, Any]) -> None:
        rider = self.riders[rider_id]
        target = self.campus.landmark_nodes[order["canteen"]]
        start = min(self.campus.graph.nodes, key=lambda n: (float(self.campus.graph.nodes[n]["x"])-rider["position"][0])**2+(float(self.campus.graph.nodes[n]["y"])-rider["position"][1])**2)
        rider["route"] = self._node_path(start, target)
        rider["route_index"] = 0
        rider["progress_m"] = 0.0
        rider["status"] = "HEADING_TO_CANTEEN"

    def handover(self, rider_id: str, order: dict[str, Any]) -> None:
        rider = self.riders[rider_id]
        rider["status"] = "OUT_FOR_DELIVERY"
        rider["route"] = self.path(order["canteen"], order["destination"])
        rider["route_index"] = 0
        rider["progress_m"] = 0.0
        rider["position"] = rider["route"][0]
        rider["location_source"] = "simulator"
        rider["external_location_until"] = 0.0

    def snap_rider_to_canteen(self, rider_id: str, canteen: str) -> None:
        rider = self.riders.get(rider_id)
        if not rider:
            return
        node_id = self.campus.landmark_nodes.get(canteen)
        if node_id is not None and node_id in self.campus.graph.nodes:
            node = self.campus.graph.nodes[node_id]
            pos = [float(node["x"]), float(node["y"])]
        elif rider.get("route"):
            pos = list(rider["route"][-1])
        else:
            pos = list(rider["position"])
        rider["position"] = pos
        rider["route"] = [pos, pos]
        rider["route_index"] = 1
        rider["progress_m"] = 0.0
        rider["speed_kmh"] = 0.0
        rider["status"] = "AT_CANTEEN"
        rider["external_location_until"] = 0.0

    def snap_rider_to_destination(self, rider_id: str, canteen: str, destination: str) -> None:
        rider = self.riders.get(rider_id)
        if not rider:
            return
        route = self.path(canteen, destination)
        rider["route"] = route
        rider["route_index"] = max(0, len(route) - 1)
        rider["progress_m"] = 0.0
        if route:
            rider["position"] = list(route[-1])
        rider["speed_kmh"] = 0.0
        rider["status"] = "ARRIVED_AT_HOSTEL"
        rider["external_location_until"] = 0.0

    def update_external_location(self, rider_id: str, order_id: str, position: list[float], source: str = "gps") -> list[float]:
        rider = self.riders.get(rider_id)
        if not rider or rider.get("order_id") != order_id or rider["status"] not in ("OUT_FOR_DELIVERY", "HEADING_TO_CANTEEN"):
            raise ValueError("Rider does not have this active delivery route")
        route = rider["route"]
        snapped, index, fraction = self.campus.snap_to_route(route, position)
        if _segment_length(position, snapped) > 250:
            raise ValueError("Rider location is too far from the active campus route")
        now_mono = time.monotonic()
        prev_pos = rider.get("last_external_pos") or rider["position"]
        prev_at = float(rider.get("last_external_at") or 0.0)
        dt = now_mono - prev_at if prev_at > 0 else 0.0
        if dt >= 0.25:
            moved_m = _segment_length(prev_pos, snapped)
            instant_kmh = min(42.0, max(0.0, (moved_m / dt) * 3.6))
            rider["speed_kmh"] = round(instant_kmh, 1)
        else:
            rider["speed_kmh"] = round(self._target_speed_kmh(rider), 1)
        rider["last_external_pos"] = snapped
        rider["last_external_at"] = now_mono
        rider["position"] = snapped
        rider["route_index"] = index
        rider["progress_m"] = _segment_length(route[index], route[index + 1]) * fraction
        rider["bearing"] = _bearing(route[index], route[index + 1])
        rider["location_source"] = source
        rider["external_location_until"] = now_mono + 12.0
        if (index >= len(route) - 2 and fraction >= 0.96) or self.remaining_meters(rider_id) <= 18.0:
            rider["position"] = list(route[-1])
            rider["route_index"] = len(route) - 1
            rider["progress_m"] = 0.0
            rider["speed_kmh"] = 0.0
            rider["external_location_until"] = 0.0
            if rider["status"] == "OUT_FOR_DELIVERY":
                rider["status"] = "ARRIVED_AT_HOSTEL"
            elif rider["status"] == "HEADING_TO_CANTEEN":
                rider["status"] = "AT_CANTEEN"
        return rider["position"]

    def remaining_meters(self, rider_id: str) -> float:
        rider = self.riders[rider_id]
        route = rider["route"]
        if len(route) < 2 or rider["route_index"] >= len(route) - 1:
            return 0.0
        remaining = max(0.0, _segment_length(route[rider["route_index"]], route[rider["route_index"]+1]) - rider["progress_m"])
        remaining += sum(_segment_length(a, b) for a, b in zip(route[rider["route_index"]+1:], route[rider["route_index"]+2:]))
        return remaining

    def remaining_eta_sec(self, rider_id: str) -> int:
        rider = self.riders[rider_id]
        route = rider["route"]
        idx = rider["route_index"]
        if len(route) < 2 or idx >= len(route) - 1 or rider.get("status") in ("AT_CANTEEN", "ARRIVED_AT_HOSTEL", "RIDER_REQUESTED"):
            return 0
        rem_m = self.remaining_meters(rider_id)
        if rem_m <= 1.0:
            return 0
        active_speed = float(rider.get("speed_kmh") or 0.0)
        speed_kmh = max(12.0, active_speed) if active_speed > 2.0 else 18.0
        base_sec = rem_m / (speed_kmh / 3.6)
        turn_delay = 0.0
        for seg_idx in range(idx, len(route) - 2):
            b1 = _bearing(route[seg_idx], route[seg_idx + 1])
            b2 = _bearing(route[seg_idx + 1], route[seg_idx + 2])
            turn = _angle_delta(b1, b2)
            if turn >= 55.0:
                turn_delay += 5.0
            elif turn >= 25.0:
                turn_delay += 2.5
        return max(5, round(base_sec + turn_delay))

    def release(self, rider_id: str, order_id: str | None = None) -> None:
        rider = self.riders.get(rider_id)
        if not rider:
            return
        order_ids = rider.setdefault("order_ids", [])
        if order_id and order_id in order_ids:
            order_ids.remove(order_id)
        elif not order_id:
            order_ids.clear()
        if order_ids:
            rider["order_id"] = order_ids[0]
            return
        rider["order_id"] = None
        rider["purpose"] = "PATROL"
        rider["status"] = "AVAILABLE"
        rider["order"] = None
        rider["route_index"] = 0
        nodes = list(self.campus.graph.nodes)
        if nodes:
            rider["patrol_index"] = (rider["patrol_index"] + 29) % len(nodes)
            nearest = min(nodes, key=lambda n: (float(self.campus.graph.nodes[n]["x"])-rider["position"][0])**2+(float(self.campus.graph.nodes[n]["y"])-rider["position"][1])**2)
            target = nodes[rider["patrol_index"]]
            rider["route"] = self._node_path(nearest, target)

    def _travelled_meters(self, rider: dict[str, Any]) -> float:
        route = rider["route"]
        idx = rider["route_index"]
        if len(route) < 2 or idx <= 0:
            return rider.get("progress_m", 0.0)
        done = sum(_segment_length(a, b) for a, b in zip(route[:idx], route[1:idx + 1]))
        return done + rider.get("progress_m", 0.0)

    def _target_speed_kmh(self, rider: dict[str, Any]) -> float:
        status = rider.get("status")
        route = rider["route"]
        idx = rider["route_index"]
        if status in ("RIDER_REQUESTED", "AT_CANTEEN", "ARRIVED_AT_HOSTEL") or len(route) < 2 or idx >= len(route) - 1:
            return 0.0

        seg_len = max(0.1, _segment_length(route[idx], route[idx + 1]))
        # Base speed scales with segment length (longer straightaways are faster than tight campus paths).
        base_speed = 24.0 if seg_len >= 40.0 else 19.5 if seg_len >= 18.0 else 15.0
        if status == "PATROL":
            base_speed *= 0.8

        # Turn-curvature slowdown when approaching or exiting a bend.
        turn_factor = 1.0
        if idx + 2 < len(route):
            seg_rem = max(0.0, seg_len - rider.get("progress_m", 0.0))
            if seg_rem <= 18.0:
                b1 = _bearing(route[idx], route[idx + 1])
                b2 = _bearing(route[idx + 1], route[idx + 2])
                turn = _angle_delta(b1, b2)
                if turn >= 55.0:
                    turn_factor = 0.48
                elif turn >= 25.0:
                    turn_factor = 0.68
                elif turn >= 10.0:
                    turn_factor = 0.85

        # Smooth acceleration from start and deceleration approaching pickup/hostel destination.
        travelled = self._travelled_meters(rider)
        remaining = self.remaining_meters(rider["id"])
        ramp_factor = 1.0
        if travelled < 20.0:
            ramp_factor = min(ramp_factor, 0.52 + 0.48 * (travelled / 20.0))
        if remaining < 35.0 and rider.get("purpose") == "ORDER":
            ramp_factor = min(ramp_factor, 0.38 + 0.62 * (remaining / 35.0))

        # Mild campus traffic moderation when multiple riders are simultaneously on delivery.
        busy_riders = sum(1 for r in self.riders.values() if r.get("purpose") == "ORDER")
        traffic_factor = 0.86 if busy_riders >= 4 else 0.93 if busy_riders >= 2 else 1.0

        return max(6.0, min(28.0, base_speed * turn_factor * ramp_factor * traffic_factor))

    def _advance(self, rider: dict[str, Any], dt_sec: float = 0.2) -> None:
        if rider.get("external_location_until", 0.0) > time.monotonic():
            return
        if rider.get("location_source") in ("gps", "simulation"):
            rider["location_source"] = "simulator"
        if rider.get("status") in ("RIDER_REQUESTED", "AT_CANTEEN", "ARRIVED_AT_HOSTEL"):
            rider["speed_kmh"] = 0.0
            return
        route = rider["route"]
        if not route or rider["route_index"] >= len(route) - 1:
            rider["speed_kmh"] = 0.0
            return
        target_speed = self._target_speed_kmh(rider)
        prev_speed = float(rider.get("speed_kmh") or 0.0)
        smoothed_speed = target_speed if prev_speed <= 0.5 else prev_speed + (target_speed - prev_speed) * 0.35
        rider["speed_kmh"] = round(smoothed_speed, 1)
        meters = (smoothed_speed / 3.6) * SIMULATION_SPEED_MULTIPLIER * dt_sec
        while meters > 0 and rider["route_index"] < len(route)-1:
            index = rider["route_index"]
            start, end = route[index], route[index+1]
            length = max(0.1, _segment_length(start, end))
            remaining = length-rider["progress_m"]
            if meters >= remaining:
                meters -= remaining
                rider["position"] = end
                rider["route_index"] += 1
                rider["progress_m"] = 0.0
            else:
                rider["progress_m"] += meters
                ratio = rider["progress_m"]/length
                rider["position"] = [start[0]+(end[0]-start[0])*ratio, start[1]+(end[1]-start[1])*ratio]
                meters = 0
            rider["bearing"] = _bearing(start, end)

    def snapshot(self) -> dict[str, Any]:
        riders = []
        active_routes = []
        for rider in self.riders.values():
            state = {key: rider[key] for key in ("id", "name", "status", "position", "bearing", "speed_kmh", "order_id", "route")}
            state["purpose"] = rider.get("purpose", "PATROL")
            state["remaining_meters"] = round(self.remaining_meters(rider["id"]), 1)
            state["eta_sec"] = self.remaining_eta_sec(rider["id"])
            if rider.get("location_source"):
                state["location_source"] = rider["location_source"]
            riders.append(state)
            if rider["order_id"]:
                active_routes.append({"order_id": rider["order_id"], "rider_id": rider["id"], "coordinates": rider["route"]})
        return {"type": "live", "timestamp": time.time(), "riders": riders, "routes": active_routes}

    async def run(self) -> None:
        while True:
            for rider in self.riders.values():
                self._advance(rider, 0.2)
                if rider["purpose"] == "ORDER" and rider["route_index"] >= len(rider["route"])-1:
                    if rider["status"] == "HEADING_TO_CANTEEN":
                        rider["status"] = "AT_CANTEEN"
                        rider["speed_kmh"] = 0.0
                    elif rider["status"] == "OUT_FOR_DELIVERY":
                        rider["status"] = "ARRIVED_AT_HOSTEL"
                        rider["speed_kmh"] = 0.0
                if rider["purpose"] == "PATROL" and rider["route_index"] >= len(rider["route"])-1:
                    nodes = list(self.campus.graph.nodes)
                    if nodes:
                        nearest = min(nodes, key=lambda n: (float(self.campus.graph.nodes[n]["x"])-rider["position"][0])**2+(float(self.campus.graph.nodes[n]["y"])-rider["position"][1])**2)
                        rider["patrol_index"] = (rider["patrol_index"] + 37) % len(nodes)
                        rider["route"] = self._node_path(nearest, nodes[rider["patrol_index"]])
                        rider["route_index"] = 0
                        rider["progress_m"] = 0.0
            now = time.monotonic()
            if now - self._last_broadcast >= 0.2:
                self._last_broadcast = now
                await self.broadcast()
            await asyncio.sleep(0.2)

    def start(self) -> None:
        self._task = asyncio.create_task(self.run(), name="campus-gps-simulator")

    async def stop(self) -> None:
        if self._task:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
