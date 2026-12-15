from __future__ import annotations

import sys
import unittest
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from campus_map import CANTEENS, DESTINATIONS, CampusMap  # noqa: E402
from gps_simulator import GpsSimulator  # noqa: E402


class CampusMapTests(unittest.TestCase):
    def setUp(self) -> None:
        self.campus = CampusMap()
        self.campus.load()

    def test_shared_geojson_road_graph_is_connected_and_routes_campus_landmarks(self) -> None:
        import networkx as nx

        self.assertEqual(self.campus.graph.number_of_nodes(), 513)
        self.assertEqual(nx.number_connected_components(self.campus.graph.to_undirected()), 1)
        for canteen in CANTEENS:
            for destination in DESTINATIONS:
                route = self.campus.route(canteen, destination)
                self.assertGreaterEqual(len(route), 2, f"{canteen} -> {destination}")
                self.assertTrue(all(76 <= point[0] <= 77 and 10 <= point[1] <= 11 for point in route))

    def test_live_rider_location_snaps_to_route_and_pauses_simulation(self) -> None:
        async def no_broadcast() -> None:
            return None

        simulator = GpsSimulator(self.campus, no_broadcast)
        order = {"id": "TEST-ROUTE", "canteen": "Main Canteen", "destination": "Gargi Bhavanam"}
        rider_id = simulator.assign_specific_rider("RIDER-01", order)
        rider = simulator.riders[rider_id]
        rider["status"] = "OUT_FOR_DELIVERY"
        route = rider["route"]
        expected = route[min(2, len(route) - 1)]

        snapped = simulator.update_external_location(rider_id, order["id"], expected, "simulation")
        initial_position = list(rider["position"])
        simulator._advance(rider, 100)

        self.assertEqual(snapped, expected)
        self.assertEqual(rider["position"], initial_position)
        self.assertEqual(rider["location_source"], "simulation")
        self.assertGreaterEqual(simulator.remaining_meters(rider_id), 0)

    def test_dynamic_speed_varies_along_route_and_stops_when_waiting(self) -> None:
        async def no_broadcast() -> None:
            return None

        simulator = GpsSimulator(self.campus, no_broadcast)
        order = {"id": "TEST-SPEED", "canteen": "Main Canteen", "destination": "Adithi Bhavanam"}
        rider_id = simulator.assign_specific_rider("RIDER-05", order)
        rider = simulator.riders[rider_id]
        # Before rider accepts, rider stays stationary at speed 0.
        simulator._advance(rider, 0.2)
        self.assertEqual(rider["speed_kmh"], 0.0)

        # Once out for delivery, speed accelerates and varies along route segments.
        simulator.handover(rider_id, order)
        speeds = set()
        for _ in range(80):
            simulator._advance(rider, 0.2)
            speeds.add(round(rider["speed_kmh"], 1))
            if rider["route_index"] >= len(rider["route"]) - 1:
                break
        self.assertGreater(len(speeds), 2, f"Expected speed to vary across path, got {speeds}")
        self.assertTrue(any(s > 0 for s in speeds))


if __name__ == "__main__":
    unittest.main()
