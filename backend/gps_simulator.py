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
SIMULATION_SPEED_MULTIPLIER = 1.5


def _bearing(a: list[float], b: list[float]) -> float:
    lon1, lat1, lon2, lat2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    y = math.sin(lon2-lon1) * math.cos(lat2)
    x = math.cos(lat1)*math.sin(lat2) - math.sin(lat1)*math.cos(lat2)*math.cos(lon2-lon1)
    return (math.degrees(math.atan2(y, x)) + 360) % 360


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
                                     "bearing": 0.0, "speed_kmh": 18.0, "order_id": None, "order_ids": [],
                                     "route": route, "purpose": "PATROL", "progress_m": 0.0, "route_index": 0,
                                     "patrol_index": (index*17+43) % max(1, len(graph_nodes)), "order": None}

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
            if order["status"] == "OUT_FOR_DELIVERY":
                rider["status"] = "OUT_FOR_DELIVERY"
                rider["route"] = self.path(order["canteen"], order["destination"])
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

    def remaining_meters(self, rider_id: str) -> float:
        rider = self.riders[rider_id]
        route = rider["route"]
        if len(route) < 2 or rider["route_index"] >= len(route) - 1:
            return 0.0
        remaining = max(0.0, _segment_length(route[rider["route_index"]], route[rider["route_index"]+1]) - rider["progress_m"])
        remaining += sum(_segment_length(a, b) for a, b in zip(route[rider["route_index"]+1:], route[rider["route_index"]+2:]))
        return remaining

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

    def _advance(self, rider: dict[str, Any], meters: float) -> None:
        route = rider["route"]
        if not route:
            return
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
            riders.append({key: rider[key] for key in ("id", "name", "status", "position", "bearing", "speed_kmh", "order_id", "route")})
            if rider["order_id"]:
                active_routes.append({"order_id": rider["order_id"], "rider_id": rider["id"], "coordinates": rider["route"]})
        return {"type": "live", "timestamp": time.time(), "riders": riders, "routes": active_routes}

    async def run(self) -> None:
        while True:
            for rider in self.riders.values():
                self._advance(rider, (rider["speed_kmh"] / 3.6) * SIMULATION_SPEED_MULTIPLIER * 0.2)
                if rider["purpose"] == "ORDER" and rider["route_index"] >= len(rider["route"])-1:
                    if rider["status"] == "HEADING_TO_CANTEEN":
                        rider["status"] = "AT_CANTEEN"
                    elif rider["status"] == "OUT_FOR_DELIVERY":
                        rider["status"] = "ARRIVED_AT_HOSTEL"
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
