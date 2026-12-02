from __future__ import annotations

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

CANTEENS: dict[str, tuple[float, float]] = {
    "Main Canteen": (76.9012, 10.9025),
    "IT Canteen": (76.8998, 10.9036),
    "MBA Canteen": (76.9022, 10.9018),
}
DESTINATIONS: dict[str, tuple[float, float]] = {
    "Amritam Gate": (76.9045, 10.9008),
    # Legacy hostel-gate names from the HTML prototype are retained. Their
    # campus-internal positions are approximate; each is road-snapped at load.
    "Vasishta Gate": (76.8979, 10.9026),
    "Ganga Gate": (76.8985, 10.9019),
    "Yagnavalkya Gate": (76.8990, 10.9012),
    "Agasthya Bhavanam": (76.8985, 10.9019),
    "Vasishta Bhavanam": (76.8979, 10.9026),
    "Yagnavalkya Bhavanam": (76.8990, 10.9012),
    "Mythreyi Bhavanam": (76.9018, 10.9044),
    "Gargi Bhavanam": (76.9026, 10.9048),
    "Academic Block 1 (AB1)": (76.9006, 10.9029),
    "Academic Block 3 (AB3)": (76.8994, 10.9041),
}


def _distance_m(a: tuple[float, float], b: tuple[float, float]) -> float:
    return math.hypot((a[0] - b[0]) * 111_320 * math.cos(math.radians(a[1])), (a[1] - b[1]) * 111_320)


def _feature_collection(features: list[dict[str, Any]]) -> dict[str, Any]:
    return {"type": "FeatureCollection", "features": features}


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

    def load(self) -> None:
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
                try:
                    self.landmark_nodes[name] = ox.distance.nearest_nodes(self.graph, X=lng, Y=lat)
                except Exception:
                    self.landmark_nodes[name] = min(self.graph.nodes, key=lambda n: _distance_m((lng, lat), (xs[list(self.graph.nodes).index(n)], ys[list(self.graph.nodes).index(n)])))
        except Exception:
            nodes = list(self.graph.nodes)
            for name, (lng, lat) in {**CANTEENS, **DESTINATIONS}.items():
                self.landmark_nodes[name] = min(nodes, key=lambda n: _distance_m((lng, lat), (float(self.graph.nodes[n]["x"]), float(self.graph.nodes[n]["y"]))))

    def route(self, start_name: str, end_name: str) -> list[list[float]]:
        if not self.landmark_nodes:
            self._snap_landmarks()
        start = self.landmark_nodes[start_name]
        end = self.landmark_nodes[end_name]
        graph = self.graph
        try:
            nodes = nx.shortest_path(graph, source=start, target=end, weight="length")
        except (nx.NetworkXNoPath, nx.NodeNotFound):
            nodes = nx.shortest_path(graph.to_undirected(), source=start, target=end, weight="length")
        points: list[list[float]] = []
        for a, b in zip(nodes, nodes[1:]):
            edge_data = graph.get_edge_data(a, b) or graph.to_undirected().get_edge_data(a, b) or {}
            data = min(edge_data.values(), key=lambda edge: float(edge.get("length", 0))) if edge_data else {}
            geometry = data.get("geometry")
            if isinstance(geometry, str):
                try:
                    geometry = wkt.loads(geometry)
                except Exception:
                    geometry = None
            coords = list(geometry.coords) if geometry is not None else [(self.graph.nodes[a]["x"], self.graph.nodes[a]["y"]), (self.graph.nodes[b]["x"], self.graph.nodes[b]["y"])]
            segment = [[float(x), float(y)] for x, y in coords]
            if points and segment and points[-1] == segment[0]:
                segment = segment[1:]
            points.extend(segment)
        if not points:
            node = self.graph.nodes[start]
            points = [[float(node["x"]), float(node["y"])]]
        return points

    def geojson(self) -> dict[str, Any]:
        return {"center": [CENTER[1], CENTER[0]], "roads": self.roads, "buildings": self.buildings,
                "canteens": {key: [lng, lat] for key, (lng, lat) in CANTEENS.items()},
                "destinations": {key: [lng, lat] for key, (lng, lat) in DESTINATIONS.items()}}
