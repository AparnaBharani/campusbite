import { centerOfMass, distance, point } from '@turf/turf';
import type { CampusGeoJSON, CampusRoute } from './types';

type Coordinate = [number, number];
interface Node { coordinate: Coordinate; edges: Map<string, number> }
export type CampusRouter = (startName: string, endName: string) => CampusRoute | null;

const aliases: Record<string, string[]> = {
  'amritam gate': ['main gate'],
  'vasishta gate': ['vasishta bhavanam'],
  'ganga gate': ['agastya/gautama bhavanam mess', 'agasthya bhavanam'],
  'yagnavalkya gate': ['yagnavalkya bhavanam'],
  'mythreyi bhavanam': ['maitheyi bhavanam'],
  'academic block 1 ab1': ['academic block 1 school of engineering'],
  'academic block 3 ab3': ['academic block 3 international school of law'],
};

function normalize(value: string): string {
  return value.toLocaleLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
}

function featureCenter(feature: GeoJSON.Feature<GeoJSON.Geometry, Record<string, unknown>>): Coordinate | null {
  if (feature.geometry.type === 'Point') return feature.geometry.coordinates.slice(0, 2) as Coordinate;
  if (feature.geometry.type !== 'Polygon' && feature.geometry.type !== 'MultiPolygon') return null;
  const center = centerOfMass(feature);
  return center.geometry.coordinates.slice(0, 2) as Coordinate;
}

function coordinateKey(coordinate: Coordinate): string {
  return `${coordinate[0].toFixed(7)},${coordinate[1].toFixed(7)}`;
}

export function createCampusRouter(campus: CampusGeoJSON): CampusRouter {
  const nodes = new Map<string, Node>();
  const landmarks = new Map<string, Coordinate>();
  const landmarkNames = new Map<string, string>();

  const addNode = (coordinate: Coordinate): string => {
    const key = coordinateKey(coordinate);
    if (!nodes.has(key)) nodes.set(key, { coordinate, edges: new Map() });
    return key;
  };

  for (const feature of campus.features) {
    const properties = feature.properties;
    if (typeof properties?.name === 'string') {
      const center = featureCenter(feature);
      if (center) {
        const key = normalize(properties.name);
        landmarks.set(key, center);
        landmarkNames.set(key, properties.name);
      }
    }

    if (feature.geometry.type !== 'LineString' || !properties || !('highway' in properties)) continue;
    const coordinates = feature.geometry.coordinates as Coordinate[];
    for (let index = 0; index < coordinates.length - 1; index += 1) {
      const start = coordinates[index];
      const end = coordinates[index + 1];
      const startKey = addNode(start);
      const endKey = addNode(end);
      const weight = distance(point(start), point(end), { units: 'kilometers' });
      if (weight <= 0) continue;
      const startNode = nodes.get(startKey)!;
      const endNode = nodes.get(endKey)!;
      startNode.edges.set(endKey, Math.min(startNode.edges.get(endKey) ?? Infinity, weight));
      endNode.edges.set(startKey, Math.min(endNode.edges.get(startKey) ?? Infinity, weight));
    }
  }

  const components: Set<string>[] = [];
  const unseen = new Set(nodes.keys());
  while (unseen.size) {
    const root = unseen.values().next().value as string;
    const component = new Set<string>([root]);
    const pending = [root];
    unseen.delete(root);
    while (pending.length) {
      const current = pending.pop()!;
      for (const neighbor of nodes.get(current)!.edges.keys()) {
        if (!unseen.delete(neighbor)) continue;
        component.add(neighbor);
        pending.push(neighbor);
      }
    }
    components.push(component);
  }
  while (components.length > 1) {
    let nearest: { first: string; second: string; distance: number } | null = null;
    for (let firstIndex = 0; firstIndex < components.length; firstIndex += 1) {
      for (let secondIndex = firstIndex + 1; secondIndex < components.length; secondIndex += 1) {
        for (const first of components[firstIndex]) {
          for (const second of components[secondIndex]) {
            const weight = distance(
              point(nodes.get(first)!.coordinate),
              point(nodes.get(second)!.coordinate),
              { units: 'kilometers' },
            );
            if (!nearest || weight < nearest.distance) nearest = { first, second, distance: weight };
          }
        }
      }
    }
    if (!nearest) break;
    nodes.get(nearest.first)!.edges.set(nearest.second, nearest.distance);
    nodes.get(nearest.second)!.edges.set(nearest.first, nearest.distance);
    const firstIndex = components.findIndex((component) => component.has(nearest!.first));
    const secondIndex = components.findIndex((component) => component.has(nearest!.second));
    const merged = new Set([...components[firstIndex], ...components[secondIndex]]);
    components.splice(Math.max(firstIndex, secondIndex), 1);
    components.splice(Math.min(firstIndex, secondIndex), 1);
    components.push(merged);
  }

  const resolveLandmark = (name: string): Coordinate | null => {
    const key = normalize(name);
    const exact = landmarks.get(key);
    if (exact) return exact;
    for (const alias of aliases[key] ?? []) {
      const match = landmarks.get(normalize(alias));
      if (match) return match;
    }
    const fuzzy = [...landmarks.entries()].find(([candidate]) => candidate.includes(key) || key.includes(candidate));
    return fuzzy?.[1] ?? null;
  };

  const nearestNode = (coordinate: Coordinate): string | null => {
    let nearest: string | null = null;
    let nearestDistance = Infinity;
    for (const [key, node] of nodes) {
      const candidate = distance(point(coordinate), point(node.coordinate), { units: 'kilometers' });
      if (candidate < nearestDistance) {
        nearest = key;
        nearestDistance = candidate;
      }
    }
    return nearest;
  };

  return (startName, endName) => {
    const startCoordinate = resolveLandmark(startName);
    const endCoordinate = resolveLandmark(endName);
    if (!startCoordinate || !endCoordinate || !nodes.size) return null;
    const start = nearestNode(startCoordinate);
    const end = nearestNode(endCoordinate);
    if (!start || !end) return null;

    const distances = new Map<string, number>([[start, 0]]);
    const previous = new Map<string, string>();
    const unvisited = new Set(nodes.keys());
    while (unvisited.size) {
      let current: string | null = null;
      let best = Infinity;
      for (const candidate of unvisited) {
        const value = distances.get(candidate) ?? Infinity;
        if (value < best) {
          current = candidate;
          best = value;
        }
      }
      if (current === null || best === Infinity) break;
      if (current === end) break;
      unvisited.delete(current);
      for (const [neighbor, weight] of nodes.get(current)!.edges) {
        if (!unvisited.has(neighbor)) continue;
        const candidateDistance = best + weight;
        if (candidateDistance < (distances.get(neighbor) ?? Infinity)) {
          distances.set(neighbor, candidateDistance);
          previous.set(neighbor, current);
        }
      }
    }

    const distanceKm = distances.get(end);
    if (distanceKm === undefined) return null;
    const keys = [end];
    while (keys[0] !== start) {
      const parent = previous.get(keys[0]);
      if (!parent) return null;
      keys.unshift(parent);
    }
    return {
      coordinates: keys.map((key) => nodes.get(key)!.coordinate),
      distance_m: Math.round(distanceKm * 1000),
      eta_min: Math.max(1, Math.round((distanceKm / 18) * 60)),
    };
  };
}
