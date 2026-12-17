from __future__ import annotations

import heapq
import json
import logging
import math
import os
import tempfile
from pathlib import Path
from typing import Any

import networkx as nx
from shapely.geometry import LineString, mapping, Polygon
from shapely import wkt

log = logging.getLogger(__name__)
CENTER = (10.9027, 76.9006)
CACHE = Path(
    os.environ.get("CAMPUS_MAP_CACHE_DIR")
    or (
        Path(tempfile.gettempdir()) / "campus-connect-map"
        if os.environ.get("VERCEL")
        else Path(__file__).parent / "cache"
    )
)
GRAPH_FILE = CACHE / "amrita_graph.graphml"
ROADS_FILE = CACHE / "amrita_roads.geojson"
BUILDINGS_FILE = CACHE / "amrita_buildings.geojson"
GEOJSON_FILE = Path(__file__).parent / "data" / "amrita_campus.geojson"

CANTEENS: dict[str, tuple[float, float]] = {
    "Main Canteen": (76.9037, 10.90015),
    "IT Canteen": (76.89807, 10.90493),
    "MBA Canteen": (76.90215, 10.90462),
}
DESTINATIONS: dict[str, tuple[float, float]] = {
    "Amritam Gate": (76.90061, 10.89927),
    "Main gate": (76.90061, 10.89927),
    "Vasishta Gate": (76.89603, 10.90165),
    "Ganga Gate": (76.89619, 10.90304),
    "Yagnavalkya Gate": (76.9048, 10.90141),
    "Academic Block 1 (AB1)": (76.9028, 10.9005),
    "Academic Block 2": (76.89842, 10.90417),
    "Academic Block 3 (AB3)": (76.89752, 10.90622),
    "Academic Block 4": (76.90447, 10.905),
    "Adithi Bhavanam": (76.89886, 10.90743),
    "Agasthya Bhavanam": (76.89622, 10.90253),
    "Agastya/Gautama Bhavanam Mess": (76.89619, 10.90304),
    "Amrita Automative Research & Testing Centre": (76.89571, 10.90382),
    "Amrita Boys Gym": (76.90205, 10.90185),
    "Amrita Guest House": (76.89883, 10.90145),
    "Amrita School of Business": (76.90183, 10.90446),
    "Amriteshwari Hall": (76.90381, 10.90049),
    "Aroyga Sadhanam - Boys Gym": (76.89478, 10.9015),
    "Auditorium": (76.90259, 10.9045),
    "Brigu Bhavanam": (76.9067, 10.90488),
    "Central Kitchen": (76.90127, 10.90141),
    "Central Library": (76.8991, 10.9044),
    "Corporate and Industry Relations": (76.90191, 10.90543),
    "Cyber Lab": (76.89871, 10.90477),
    "Dhanlaxmi Bank": (76.90029, 10.89963),
    "Fabrication workshop": (76.89534, 10.90505),
    "Gargi Bhavanam": (76.89979, 10.90302),
    "Gauthama Bhavanam": (76.89715, 10.90278),
    "Kapila Hostel": (76.90055, 10.90438),
    "Maitheyi Bhavanam": (76.90125, 10.90076),
    "Mythreyi Bhavanam": (76.90125, 10.90076),
    "Nachiketas Bhavanam": (76.90477, 10.90051),
    "Natarajar statue": (76.89843, 10.9033),
    "Shrine": (76.90093, 10.90208),
    "Temple": (76.90115, 10.90214),
    "University Clinic": (76.90182, 10.90175),
    "Vasishta Bhavanam": (76.89603, 10.90165),
    "Vyasa Maharishi Bhavanam": (76.90576, 10.90166),
    "Yagnavalkya Bhavanam": (76.9048, 10.90141),
    "Yagnavalkya Bhavanam Annexe": (76.90503, 10.90285),
}


HIGHWAY_SPEED_KMH: dict[str, float] = {
    "residential": 22.0,
    "unclassified": 20.0,
    "service": 16.0,
    "campus_road": 20.0,
    "living_street": 15.0,
    "track": 14.0,
    "footway": 12.0,
    "path": 12.0,
    "steps": 6.0,
    "pedestrian": 12.0,
    "cycleway": 16.0,
}
DEFAULT_ROAD_SPEED_KMH = 18.0


def _distance_m(a: tuple[float, float], b: tuple[float, float]) -> float:
    return math.hypot((a[0] - b[0]) * 111_320 * math.cos(math.radians(a[1])), (a[1] - b[1]) * 111_320)


def _bearing_deg(a: tuple[float, float], b: tuple[float, float]) -> float:
    lon1, lat1, lon2, lat2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    y = math.sin(lon2 - lon1) * math.cos(lat2)
    x = math.cos(lat1) * math.sin(lat2) - math.sin(lat1) * math.cos(lat2) * math.cos(lon2 - lon1)
    return (math.degrees(math.atan2(y, x)) + 360.0) % 360.0


def _turn_angle_deg(b1: float, b2: float) -> float:
    diff = abs(b2 - b1) % 360.0
    return 360.0 - diff if diff > 180.0 else diff


def _route_weight(a: tuple[float, float], b: tuple[float, float]) -> float:
    lon1, lat1, lon2, lat2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    dlat = lat2 - lat1
    dlon = lon2 - lon1
    value = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlon / 2) ** 2
    return 2 * 6371 * math.asin(min(1.0, math.sqrt(value)))


def _feature_collection(features: list[dict[str, Any]]) -> dict[str, Any]:
    return {"type": "FeatureCollection", "features": features}


def _geojson_graph(data: dict[str, Any]) -> tuple[nx.MultiDiGraph, dict[str, Any], dict[str, Any]]:
    graph = nx.MultiDiGraph(crs="EPSG:4326", campus_connect_source="amrita_campus.geojson")
    roads: list[dict[str, Any]] = []
    buildings: list[dict[str, Any]] = []
    node_ids: dict[tuple[float, float], int] = {}
    adjacency: dict[int, list[tuple[int, float]]] = {}

    def get_node(coordinate: list[float]) -> int:
        key = (round(float(coordinate[0]), 7), round(float(coordinate[1]), 7))
        if key not in node_ids:
            node_id = len(node_ids) + 1
            node_ids[key] = node_id
            graph.add_node(node_id, x=key[0], y=key[1])
        return node_ids[key]

    for feature in data.get("features", []):
        properties = feature.get("properties") or {}
        geometry = feature.get("geometry") or {}
        coordinates = geometry.get("coordinates")
        if not isinstance(coordinates, list):
            continue
        if geometry.get("type") == "LineString" and properties.get("highway"):
            roads.append(feature)
            for first, second in zip(coordinates, coordinates[1:]):
                a = get_node(first)
                b = get_node(second)
                if a == b:
                    continue
                first_coord = (float(first[0]), float(first[1]))
                second_coord = (float(second[0]), float(second[1]))
                weight = _route_weight(first_coord, second_coord)
                graph.add_edge(a, b, length=weight, geometry=LineString((first_coord, second_coord)), highway=properties["highway"])
                graph.add_edge(b, a, length=weight, geometry=LineString((second_coord, first_coord)), highway=properties["highway"])
                adjacency.setdefault(a, []).append((b, weight))
                adjacency.setdefault(b, []).append((a, weight))
        if "building" in properties and geometry.get("type") in ("Polygon", "MultiPolygon"):
            buildings.append(feature)

    components = [set(component) for component in nx.connected_components(graph.to_undirected())]
    while len(components) > 1:
        best: tuple[float, int, int] | None = None
        for first_component in components:
            for second_component in components:
                if first_component is second_component:
                    continue
                for first in first_component:
                    first_coord = (float(graph.nodes[first]["x"]), float(graph.nodes[first]["y"]))
                    for second in second_component:
                        second_coord = (float(graph.nodes[second]["x"]), float(graph.nodes[second]["y"]))
                        distance = _distance_m(first_coord, second_coord)
                        if best is None or distance < best[0]:
                            best = (distance, first, second)
        if best is None:
            break
        distance, first, second = best
        first_coord = (float(graph.nodes[first]["x"]), float(graph.nodes[first]["y"]))
        second_coord = (float(graph.nodes[second]["x"]), float(graph.nodes[second]["y"]))
        weight = _route_weight(first_coord, second_coord)
        graph.add_edge(first, second, length=weight, geometry=LineString((first_coord, second_coord)), highway="campus_connector")
        graph.add_edge(second, first, length=weight, geometry=LineString((second_coord, first_coord)), highway="campus_connector")
        adjacency.setdefault(first, []).append((second, weight))
        adjacency.setdefault(second, []).append((first, weight))
        road_feature = {
            "type": "Feature",
            "properties": {"name": "Campus road connector", "highway": "campus_connector"},
            "geometry": mapping(LineString((first_coord, second_coord))),
        }
        roads.append(road_feature)
        data.setdefault("features", []).append(road_feature)
        merged = components.pop(components.index(next(component for component in components if first in component)))
        other = components.pop(components.index(next(component for component in components if second in component)))
        components.append(merged | other)

    graph.graph["campus_connect_adjacency"] = adjacency
    return graph, _feature_collection(roads), _feature_collection(buildings)


def _normalize_landmark(value: str) -> str:
    return " ".join("".join(character.lower() if character.isalnum() else " " for character in value).split())


def _polygon_center(geometry: dict[str, Any]) -> tuple[float, float] | None:
    geometry_type = geometry.get("type")
    coordinates = geometry.get("coordinates")
    if geometry_type == "Point" and isinstance(coordinates, list) and len(coordinates) >= 2:
        return float(coordinates[0]), float(coordinates[1])
    if geometry_type == "Polygon":
        rings = [coordinates[0]] if coordinates else []
    elif geometry_type == "MultiPolygon":
        rings = [polygon[0] for polygon in coordinates if polygon]
    else:
        return None
    weighted_x = weighted_y = total_area = 0.0
    for ring in rings:
        area = center_x = center_y = 0.0
        for first, second in zip(ring, ring[1:]):
            cross = first[0] * second[1] - second[0] * first[1]
            area += cross
            center_x += (first[0] + second[0]) * cross
            center_y += (first[1] + second[1]) * cross
        if area:
            weighted_x += center_x / (3 * area) * abs(area / 2)
            weighted_y += center_y / (3 * area) * abs(area / 2)
            total_area += abs(area / 2)
    if total_area == 0:
        return None
    return weighted_x / total_area, weighted_y / total_area


LANDMARK_ALIASES = {
    "amritam gate": ("main gate",),
    "vasishta gate": ("vasishta bhavanam",),
    "ganga gate": ("agastya/gautama bhavanam mess", "agasthya bhavanam"),
    "yagnavalkya gate": ("yagnavalkya bhavanam",),
    "mythreyi bhavanam": ("maitheyi bhavanam",),
    "academic block 1 ab1": ("academic block 1 school of engineering",),
    "academic block 3 ab3": ("academic block 3 international school of law",),
}


def _geojson_landmarks(data: dict[str, Any]) -> dict[str, tuple[float, float]]:
    landmarks: dict[str, tuple[float, float]] = {}
    for feature in data.get("features", []):
        name = (feature.get("properties") or {}).get("name")
        if isinstance(name, str):
            center = _polygon_center(feature.get("geometry") or {})
            if center:
                landmarks[_normalize_landmark(name)] = center
    resolved: dict[str, tuple[float, float]] = {}
    for name in (*CANTEENS, *DESTINATIONS):
        key = _normalize_landmark(name)
        coordinate = landmarks.get(key)
        if coordinate is None:
            for alias in LANDMARK_ALIASES.get(key, ()):
                coordinate = landmarks.get(_normalize_landmark(alias))
                if coordinate is not None:
                    break
        if coordinate is None:
            coordinate = next((point for candidate, point in landmarks.items() if candidate in key or key in candidate), None)
        if coordinate is not None:
            resolved[name] = coordinate
    return resolved


def _catmull_rom(points: list[tuple[float, float]], steps: int = 8) -> list[tuple[float, float]]:
    """Interpolate a smooth campus road through each named landmark and bend."""
    if len(points) < 3:
        return points
    result: list[tuple[float, float]] = []
    padded = [points[0], *points, points[-1]]
    for index in range(1, len(padded) - 2):
        p0, p1, p2, p3 = padded[index - 1:index + 3]
        for step in range(steps):
            t = step / steps
            t2, t3 = t * t, t * t * t
            x = 0.5 * ((2*p1[0]) + (-p0[0]+p2[0])*t + (2*p0[0]-5*p1[0]+4*p2[0]-p3[0])*t2 + (-p0[0]+3*p1[0]-3*p2[0]+p3[0])*t3)
            y = 0.5 * ((2*p1[1]) + (-p0[1]+p2[1])*t + (2*p0[1]-5*p1[1]+4*p2[1]-p3[1])*t2 + (-p0[1]+3*p1[1]-3*p2[1]+p3[1])*t3)
            result.append((x, y))
    result.append(points[-1])
    return result


def _fallback() -> tuple[nx.MultiDiGraph, dict[str, Any], dict[str, Any]]:
    """Create an organic, landmark-led Ettimadai campus road model for offline use."""
    graph = nx.MultiDiGraph(crs="EPSG:4326", campus_connect_fallback="organic-v2")
    road_features: list[dict[str, Any]] = []
    node_ids: dict[tuple[float, float], int] = {}

    # Coordinates are [longitude, latitude]. Road bends follow the canteen,
    # academic, gate and hostel anchors supplied for the Ettimadai prototype.
    roads = [
        ("campus_spine", [(76.9045,10.9008),(76.9041,10.9011),(76.9035,10.9014),(76.9029,10.9016),(76.9022,10.9018),(76.9018,10.9020),(76.9012,10.9025),(76.9006,10.9029)]),
        ("academic_loop", [(76.9006,10.9029),(76.9001,10.9033),(76.8998,10.9036),(76.8994,10.9041),(76.8998,10.9045),(76.9005,10.9046),(76.9010,10.9042),(76.9011,10.9036),(76.9006,10.9029)]),
        ("hostel_north_spur", [(76.9012,10.9025),(76.9015,10.9030),(76.9017,10.9037),(76.9018,10.9044),(76.9026,10.9048),(76.9032,10.9045),(76.9034,10.9038),(76.9028,10.9031),(76.9015,10.9028)]),
        ("hostel_south_loop", [(76.9012,10.9025),(76.9004,10.9021),(76.8998,10.9018),(76.8990,10.9012),(76.8985,10.9019),(76.8979,10.9026),(76.8980,10.9032),(76.8986,10.9036),(76.8994,10.9036),(76.9001,10.9033),(76.9006,10.9029)]),
    ]

    def get_node(point: tuple[float, float]) -> int:
        key = (round(point[0], 7), round(point[1], 7))
        if key not in node_ids:
            node_id = len(node_ids) + 1
            node_ids[key] = node_id
            graph.add_node(node_id, x=key[0], y=key[1])
        return node_ids[key]

    for name, anchors in roads:
        path = _catmull_rom(anchors)
        road_features.append({"type":"Feature", "properties":{"name":name,"highway":"campus_road"}, "geometry":mapping(LineString(path))})
        for first, second in zip(path, path[1:]):
            a, b = get_node(first), get_node(second)
            if a == b:
                continue
            length = max(0.5, _distance_m(first, second))
            graph.add_edge(a, b, length=length, geometry=LineString((first, second)), highway="campus_road")
            graph.add_edge(b, a, length=length, geometry=LineString((second, first)), highway="campus_road")

    def offset(lng: float, lat: float, east_m: float, north_m: float) -> tuple[float, float]:
        return lng + east_m / (111_320 * math.cos(math.radians(lat))), lat + north_m / 111_320

    footprints = [
        [(0,-15),(11,-13),(16,-5),(13,5),(8,12),(-2,13),(-10,8),(-13,-2),(-8,-11)],
        [(0,-14),(12,-10),(14,-1),(8,5),(10,13),(0,15),(-9,9),(-12,1),(-7,-9)],
        [(0,-13),(8,-15),(14,-7),(11,1),(15,8),(6,13),(-4,11),(-12,6),(-10,-4)],
        [(0,-16),(9,-10),(12,-2),(7,6),(13,12),(2,14),(-7,9),(-13,2),(-8,-9)],
    ]
    landmark_sites = {**CANTEENS, **DESTINATIONS}
    unique_sites: dict[tuple[float, float], list[str]] = {}
    for name, (lng, lat) in landmark_sites.items():
        unique_sites.setdefault((lng, lat), []).append(name)
    buildings: list[dict[str, Any]] = []
    for index, ((lng, lat), names) in enumerate(unique_sites.items()):
        shape = footprints[index % len(footprints)]
        coords = [offset(lng, lat, east, north) for east, north in shape]
        coords.append(coords[0])
        buildings.append({"type":"Feature", "properties":{"name":" / ".join(names),"height":14 + (index % 6) * 2,"base":0}, "geometry":mapping(Polygon(coords))})
    return graph, _feature_collection(road_features), _feature_collection(buildings)


def _from_osm() -> tuple[nx.MultiDiGraph, dict[str, Any], dict[str, Any]]:
    import osmnx as ox

    ox.settings.requests_timeout = 30
    graph = ox.graph_from_point((10.9027, 76.9006), dist=1300, network_type="all", simplify=True)
    features = ox.features_from_point((10.9027, 76.9006), tags={"building": True}, dist=1300)
    roads = ox.graph_to_gdfs(graph, nodes=False, edges=True, fill_edge_geometry=True).to_crs("EPSG:4326")
    buildings = features[features.geometry.notna()].to_crs("EPSG:4326")
    road_fc = json.loads(roads.to_json())
    building_features = []
    for feature in road_fc["features"]:
        feature["properties"]["length"] = float(feature["properties"].get("length", 0) or 0)
    for _, row in buildings.iterrows():
        geom = row.geometry
        if geom is None or geom.is_empty or geom.geom_type not in ("Polygon", "MultiPolygon"):
            continue
        building_features.append({"type": "Feature", "properties": {"name": str(row.get("name", "Campus building")), "height": 16, "base": 0}, "geometry": mapping(geom)})
    if not road_fc["features"] or not building_features:
        raise RuntimeError("OSM returned incomplete campus features")
    return graph, road_fc, _feature_collection(building_features)


class CampusMap:
    def __init__(self) -> None:
        self.graph: nx.MultiDiGraph = nx.MultiDiGraph()
        self.roads: dict[str, Any] = _feature_collection([])
        self.buildings: dict[str, Any] = _feature_collection([])
        self.landmark_nodes: dict[str, int] = {}
        self.landmark_coordinates: dict[str, tuple[float, float]] = {}

    def load(self) -> None:
        if GEOJSON_FILE.is_file():
            try:
                data = json.loads(GEOJSON_FILE.read_text(encoding="utf-8"))
                self.graph, self.roads, self.buildings = _geojson_graph(data)
                self.landmark_coordinates = _geojson_landmarks(data)
                self._snap_landmarks()
                log.info(
                    "Loaded shared Ettimadai campus GeoJSON (%d road nodes, %d connected components)",
                    self.graph.number_of_nodes(),
                    nx.number_connected_components(self.graph.to_undirected()),
                )
                return
            except Exception as exc:
                log.warning("Shared campus GeoJSON could not be loaded; trying existing map sources: %s", exc)
        CACHE.mkdir(parents=True, exist_ok=True)
        try:
            if GRAPH_FILE.exists() and ROADS_FILE.exists() and BUILDINGS_FILE.exists():
                import osmnx as ox
                self.graph = ox.load_graphml(GRAPH_FILE)
                self.roads = json.loads(ROADS_FILE.read_text(encoding="utf-8"))
                self.buildings = json.loads(BUILDINGS_FILE.read_text(encoding="utf-8"))
                if self.graph.graph.get("campus_connect_fallback") != "organic-v2" and self.roads.get("features") and all(feature.get("properties", {}).get("highway") == "campus_road" for feature in self.roads["features"]):
                    raise ValueError("Ignoring the previous square-grid campus cache")
                self._snap_landmarks()
                log.info("Loaded cached Ettimadai campus graph")
                return
        except Exception as exc:
            log.warning("Campus cache could not be loaded; refreshing it: %s", exc)
        if os.environ.get("VERCEL"):
            self.graph, self.roads, self.buildings = _fallback()
            self._write_cache()
            log.info("Loaded instant offline Ettimadai campus model for Vercel runtime")
            self._snap_landmarks()
            return
        try:
            self.graph, self.roads, self.buildings = _from_osm()
            self._write_cache()
            log.info("Downloaded and cached OSM Ettimadai campus features")
        except Exception as exc:
            log.warning("OSM campus fetch unavailable; using offline road/building model: %s", exc)
            self.graph, self.roads, self.buildings = _fallback()
            self._write_cache()
        self._snap_landmarks()

    def _write_cache(self) -> None:
        ROADS_FILE.write_text(json.dumps(self.roads), encoding="utf-8")
        BUILDINGS_FILE.write_text(json.dumps(self.buildings), encoding="utf-8")
        try:
            import osmnx as ox
            ox.save_graphml(self.graph, GRAPH_FILE)
        except Exception:
            # Fallback GraphML is also a valid NetworkX GraphML artifact.
            nx.write_graphml(self.graph, GRAPH_FILE)

    def _snap_landmarks(self) -> None:
        if not self.graph.nodes:
            self.graph, self.roads, self.buildings = _fallback()
        try:
            import osmnx as ox
            xs = [float(self.graph.nodes[n]["x"]) for n in self.graph.nodes]
            ys = [float(self.graph.nodes[n]["y"]) for n in self.graph.nodes]
            for name, (lng, lat) in {**CANTEENS, **DESTINATIONS}.items():
                target = self.landmark_coordinates.get(name, (lng, lat))
                try:
                    self.landmark_nodes[name] = ox.distance.nearest_nodes(self.graph, X=target[0], Y=target[1])
                except Exception:
                    self.landmark_nodes[name] = min(self.graph.nodes, key=lambda n: _distance_m(target, (xs[list(self.graph.nodes).index(n)], ys[list(self.graph.nodes).index(n)])))
        except Exception:
            nodes = list(self.graph.nodes)
            for name, (lng, lat) in {**CANTEENS, **DESTINATIONS}.items():
                target = self.landmark_coordinates.get(name, (lng, lat))
                self.landmark_nodes[name] = min(nodes, key=lambda n: _distance_m(target, (float(self.graph.nodes[n]["x"]), float(self.graph.nodes[n]["y"]))))

    def _nearest_node(self, coord: tuple[float, float] | list[float]) -> int:
        if not self.landmark_nodes:
            self._snap_landmarks()
        target = (float(coord[0]), float(coord[1]))
        nodes = list(self.graph.nodes)
        if not nodes:
            raise nx.NetworkXNoPath("Campus road graph has no nodes")
        return min(
            nodes,
            key=lambda n: _distance_m(
                target,
                (float(self.graph.nodes[n]["x"]), float(self.graph.nodes[n]["y"])),
            ),
        )

    def _edge_speed_kmh(self, u: int, v: int) -> float:
        data_map = self.graph.get_edge_data(u, v) or self.graph.get_edge_data(v, u) or {}
        if isinstance(data_map, dict):
            for edge_data in data_map.values():
                if isinstance(edge_data, dict):
                    hw = str(edge_data.get("highway") or "").strip().lower()
                    if hw in HIGHWAY_SPEED_KMH:
                        return HIGHWAY_SPEED_KMH[hw]
        return DEFAULT_ROAD_SPEED_KMH

    def _build_adjacency(self, undirected: bool = False) -> dict[int, list[tuple[int, float]]]:
        adj: dict[int, list[tuple[int, float]]] = {}
        for a, b, data in self.graph.edges(data=True):
            w = max(0.5, float(data.get("length", 0) or _distance_m(
                (float(self.graph.nodes[a]["x"]), float(self.graph.nodes[a]["y"])),
                (float(self.graph.nodes[b]["x"]), float(self.graph.nodes[b]["y"])),
            )))
            adj.setdefault(a, []).append((b, w))
            if undirected:
                adj.setdefault(b, []).append((a, w))
        return adj

    def _dijkstra_nodes(self, start: int, end: int, adj: dict[int, list[tuple[int, float]]]) -> list[int] | None:
        if start == end:
            return [start]
        dist: dict[int, float] = {start: 0.0}
        prev: dict[int, int] = {}
        heap: list[tuple[float, int]] = [(0.0, start)]
        visited: set[int] = set()
        while heap:
            cur_dist, cur = heapq.heappop(heap)
            if cur in visited:
                continue
            visited.add(cur)
            if cur == end:
                break
            for nxt, weight in adj.get(cur, ()):
                cand = cur_dist + weight
                if cand < dist.get(nxt, math.inf):
                    dist[nxt] = cand
                    prev[nxt] = cur
                    heapq.heappush(heap, (cand, nxt))
        if end not in dist:
            return None
        path = [end]
        while path[0] != start:
            parent = prev.get(path[0])
            if parent is None:
                return None
            path.insert(0, parent)
        return path

    def _compute_path_eta(self, node_path: list[int]) -> dict[str, Any]:
        coords = [[float(self.graph.nodes[node]["x"]), float(self.graph.nodes[node]["y"])] for node in node_path]
        if len(node_path) < 2:
            return {
                "coordinates": coords,
                "distance_m": 0.0,
                "travel_sec": 15,
                "travel_min": 0.25,
                "avg_speed_kmh": DEFAULT_ROAD_SPEED_KMH,
            }
        total_m = 0.0
        total_sec = 0.0
        prev_bearing: float | None = None
        for u, v in zip(node_path, node_path[1:]):
            p1 = (float(self.graph.nodes[u]["x"]), float(self.graph.nodes[u]["y"]))
            p2 = (float(self.graph.nodes[v]["x"]), float(self.graph.nodes[v]["y"]))
            seg_len = max(0.5, _distance_m(p1, p2))
            speed_kmh = self._edge_speed_kmh(u, v)
            total_m += seg_len
            total_sec += seg_len / (speed_kmh / 3.6)
            bearing = _bearing_deg(p1, p2)
            if prev_bearing is not None and seg_len >= 2.0:
                turn = _turn_angle_deg(prev_bearing, bearing)
                if turn >= 55.0:
                    total_sec += 6.0
                elif turn >= 25.0:
                    total_sec += 3.0
                elif turn >= 10.0:
                    total_sec += 1.0
            prev_bearing = bearing
        travel_sec = max(15, round(total_sec))
        avg_speed = round((total_m / max(1.0, total_sec)) * 3.6, 1)
        return {
            "coordinates": coords,
            "distance_m": round(total_m, 1),
            "travel_sec": travel_sec,
            "travel_min": round(travel_sec / 60.0, 2),
            "avg_speed_kmh": avg_speed,
        }

    def route_with_eta(self, start_name: str, end_name: str) -> dict[str, Any]:
        if not self.landmark_nodes:
            self._snap_landmarks()
        start = self.landmark_nodes[start_name]
        end = self.landmark_nodes[end_name]
        adj = self.graph.graph.get("campus_connect_adjacency")
        if adj is None:
            adj = self._build_adjacency(undirected=False)
        node_path = self._dijkstra_nodes(start, end, adj)
        if node_path is None:
            node_path = self._dijkstra_nodes(start, end, self._build_adjacency(undirected=True))
        if node_path is None:
            raise nx.NetworkXNoPath(f"No campus road path between {start_name} and {end_name}")
        return self._compute_path_eta(node_path)

    def route_with_eta_from_coord(self, start_coord: tuple[float, float] | list[float], end_name: str) -> dict[str, Any]:
        if not self.landmark_nodes:
            self._snap_landmarks()
        start_node = self._nearest_node(start_coord)
        end_node = self.landmark_nodes[end_name]
        adj = self.graph.graph.get("campus_connect_adjacency")
        if adj is None:
            adj = self._build_adjacency(undirected=False)
        node_path = self._dijkstra_nodes(start_node, end_node, adj)
        if node_path is None:
            node_path = self._dijkstra_nodes(start_node, end_node, self._build_adjacency(undirected=True))
        if node_path is None:
            raise nx.NetworkXNoPath(f"No campus road path to {end_name}")
        return self._compute_path_eta(node_path)

    def route(self, start_name: str, end_name: str) -> list[list[float]]:
        return self.route_with_eta(start_name, end_name)["coordinates"]

    def snap_to_route(self, route: list[list[float]], position: list[float]) -> tuple[list[float], int, float]:
        if len(route) < 2:
            return (route[0] if route else position), 0, 0.0
        longitude_scale = 111_320 * math.cos(math.radians(position[1]))
        latitude_scale = 111_320
        px, py = position[0] * longitude_scale, position[1] * latitude_scale
        best_distance = math.inf
        snapped = route[0]
        best_index = 0
        best_fraction = 0.0
        for index, (first, second) in enumerate(zip(route, route[1:])):
            ax, ay = first[0] * longitude_scale, first[1] * latitude_scale
            bx, by = second[0] * longitude_scale, second[1] * latitude_scale
            dx, dy = bx - ax, by - ay
            denominator = dx * dx + dy * dy
            fraction = 0.0 if denominator == 0 else max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / denominator))
            candidate = [first[0] + (second[0] - first[0]) * fraction, first[1] + (second[1] - first[1]) * fraction]
            distance = math.hypot((candidate[0] - position[0]) * longitude_scale, (candidate[1] - position[1]) * latitude_scale)
            if distance < best_distance:
                best_distance = distance
                snapped = candidate
                best_index = index
                best_fraction = fraction
        return snapped, best_index, best_fraction

    def geojson(self) -> dict[str, Any]:
        return {
            "center": [CENTER[1], CENTER[0]],
            "roads": self.roads,
            "buildings": self.buildings,
            "canteens": {key: list(self.landmark_coordinates.get(key, val)) for key, val in CANTEENS.items()},
            "destinations": {key: list(self.landmark_coordinates.get(key, val)) for key, val in DESTINATIONS.items()},
        }
