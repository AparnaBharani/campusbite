import { useEffect, useMemo, useRef, useState } from 'react';
import { bearing as turfBearing, distance as turfDistance, lineSlice, lineString, nearestPointOnLine, point } from '@turf/turf';
import maplibregl, { type Map as MapLibreMap, type Marker, type StyleSpecification } from 'maplibre-gl';
import { createCampusRouter } from '../campusRouting';
import type { CampusGeoJSON, LiveSnapshot, Order } from '../types';

interface Props { token: string; campus: CampusGeoJSON | null; live: LiveSnapshot | null; orders?: Order[]; focusOrderId?: string; className?: string }
interface MarkerItem {
  marker: Marker;
  element: HTMLDivElement;
  label: HTMLSpanElement;
  name: HTMLSpanElement;
  speed: HTMLSpanElement;
  frame: number | null;
}

const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };
const localStyle: StyleSpecification = {
  version: 8,
  glyphs: 'https://tiles.basemaps.cartocdn.com/v/20261118-01/fonts/{fontstack}/{range}.pbf',
  sources: {},
  layers: [{ id: 'campus-background', type: 'background', paint: { 'background-color': '#e8eee4' } }],
};

function lineFeature(coordinates: [number, number][]): GeoJSON.Feature<GeoJSON.LineString> {
  return { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates } };
}

export default function Campus3DMap({ token, campus, live, orders = [], focusOrderId, className = '' }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markersRef = useRef(new Map<string, MarkerItem>());
  const fittedOrderRef = useRef<string | null>(null);
  const latestRef = useRef({ campus, live, orders, focusOrderId, route: null as [number, number][] | null });
  const updateRef = useRef<() => void>(() => {});
  const [follow, setFollow] = useState(false);
  const [mapReady, setMapReady] = useState(false);
  const [mapError, setMapError] = useState('');
  const [usingFallback, setUsingFallback] = useState(false);

  const router = useMemo(() => campus ? createCampusRouter(campus) : null, [campus]);
  const selectedOrder = useMemo(
    () => orders.find((order) => order.id === focusOrderId) ?? orders.find((order) => !['DELIVERED', 'CANCELLED'].includes(order.status)),
    [orders, focusOrderId],
  );
  const route = useMemo(
    () => selectedOrder && router ? router(selectedOrder.canteen, selectedOrder.destination)?.coordinates ?? null : null,
    [router, selectedOrder?.id, selectedOrder?.canteen, selectedOrder?.destination],
  );
  latestRef.current = { campus, live, orders, focusOrderId, route };

  useEffect(() => {
    if (!containerRef.current) return;
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json',
      center: [76.8995, 10.9038], zoom: 16.5, pitch: 50, bearing: -20,
    });
    mapRef.current = map;
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
    let styleSeen = false;
    const fallbackTimer = window.setTimeout(() => {
      if (!styleSeen) {
        setUsingFallback(true);
        map.setStyle(localStyle);
      }
    }, 8500);

    function installLayers() {
      if (!map.getStyle()) return;
      if (!map.getSource('campus-data')) {
        map.addSource('campus-data', { type: 'geojson', data: latestRef.current.campus ?? EMPTY });
      }
      if (!map.getLayer('campus-roads')) {
        map.addLayer({
          id: 'campus-roads',
          type: 'line',
          source: 'campus-data',
          filter: ['all', ['has', 'highway'], ['==', ['geometry-type'], 'LineString']],
          paint: { 'line-color': '#94A3B8', 'line-width': 1.8, 'line-opacity': 0.62 },
        });
      }
      if (!map.getLayer('campus-buildings-3d')) {
        map.addLayer({
          id: 'campus-buildings-3d',
          type: 'fill-extrusion',
          source: 'campus-data',
          filter: ['all', ['has', 'building'], ['==', ['geometry-type'], 'Polygon']],
          paint: {
            'fill-extrusion-color': '#E2E8F0',
            'fill-extrusion-height': 14,
            'fill-extrusion-base': 0,
            'fill-extrusion-opacity': 0.9,
          },
        });
      }
      if (!map.getLayer('campus-building-labels')) {
        map.addLayer({
          id: 'campus-building-labels',
          type: 'symbol',
          source: 'campus-data',
          filter: ['all', ['has', 'building'], ['has', 'name'], ['==', ['geometry-type'], 'Polygon']],
          layout: {
            'text-field': ['get', 'name'],
            'text-font': ['Open Sans Bold'],
            'text-size': 11,
            'text-anchor': 'bottom',
            'text-offset': [0, -0.5],
            'text-allow-overlap': false,
          },
          paint: { 'text-color': '#334155', 'text-halo-color': '#FFFFFF', 'text-halo-width': 1.5 },
        });
      }
      if (!map.getSource('route-completed')) map.addSource('route-completed', { type: 'geojson', data: EMPTY });
      if (!map.getSource('route-remaining')) map.addSource('route-remaining', { type: 'geojson', data: EMPTY });
      if (!map.getLayer('route-completed-line')) {
        map.addLayer({
          id: 'route-completed-line',
          type: 'line',
          source: 'route-completed',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': '#94a3b8', 'line-width': 5, 'line-opacity': 0.84 },
        });
      }
      if (!map.getLayer('route-remaining-line')) {
        map.addLayer({
          id: 'route-remaining-line',
          type: 'line',
          source: 'route-remaining',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': '#fc8019', 'line-width': 6, 'line-opacity': 0.96 },
        });
      }
      updateRoute();
      updateMarkers();
    }

    function updateRoute() {
      if (!map.getStyle()) return;
      const completedSource = map.getSource('route-completed') as maplibregl.GeoJSONSource | undefined;
      const remainingSource = map.getSource('route-remaining') as maplibregl.GeoJSONSource | undefined;
      if (!completedSource || !remainingSource) return;
      const { live: snapshot, orders: orderList, focusOrderId: focus, route: coordinates } = latestRef.current;
      const selected = orderList.find((order) => order.id === focus) ?? orderList.find((order) => !['DELIVERED', 'CANCELLED'].includes(order.status));
      if (!selected) fittedOrderRef.current = null;
      if (!coordinates || coordinates.length < 2) {
        completedSource.setData(EMPTY);
        remainingSource.setData(EMPTY);
        return;
      }
      const routeLine = lineString(coordinates);
      if (fittedOrderRef.current !== selected?.id) {
        const bounds = new maplibregl.LngLatBounds(coordinates[0], coordinates[0]);
        for (const coordinate of coordinates) bounds.extend(coordinate);
        const riderId = snapshot?.routes.find((item) => item.order_id === selected?.id)?.rider_id ?? selected?.rider_id;
        const rider = riderId ? snapshot?.riders.find((item) => item.id === riderId) : undefined;
        if (rider) bounds.extend(rider.position);
        map.fitBounds(bounds, { padding: 72, maxZoom: 17.5, duration: 650 });
        fittedOrderRef.current = selected?.id ?? null;
      }
      const activeRoute = snapshot?.routes.find((item) => item.order_id === selected?.id);
      const riderId = activeRoute?.rider_id ?? selected?.rider_id;
      const rider = riderId ? snapshot?.riders.find((item) => item.id === riderId) : undefined;
      if (!rider) {
        completedSource.setData(EMPTY);
        remainingSource.setData({ type: 'FeatureCollection', features: [lineFeature(coordinates)] });
        return;
      }
      const snapped = nearestPointOnLine(routeLine, point(rider.position)).geometry.coordinates as [number, number];
      completedSource.setData({ type: 'FeatureCollection', features: [lineSlice(coordinates[0], snapped, routeLine)] });
      remainingSource.setData({ type: 'FeatureCollection', features: [lineSlice(snapped, coordinates[coordinates.length - 1], routeLine)] });
    }

    function updateMarkers() {
      if (!map.getStyle()) return;
      const riders = latestRef.current.live?.riders ?? [];
      const ids = new Set(riders.map((rider) => rider.id));
      for (const [id, item] of markersRef.current) {
        if (ids.has(id)) continue;
        if (item.frame !== null) cancelAnimationFrame(item.frame);
        item.marker.remove();
        markersRef.current.delete(id);
      }
      for (const rider of riders) {
        let item = markersRef.current.get(rider.id);
        if (!item) {
          const element = document.createElement('div');
          element.className = `scooty-marker${rider.id === 'RIDER-01' ? ' scooty-marker-ravi' : ''}`;
          const halo = document.createElement('span'); halo.className = 'scooty-halo';
          const arrow = document.createElement('span'); arrow.className = 'scooty-heading'; arrow.setAttribute('aria-hidden', 'true');
          const icon = document.createElement('div'); icon.className = 'scooty-icon';
          icon.innerHTML = '<svg viewBox="0 0 48 34" aria-hidden="true"><circle cx="12" cy="26" r="5.5" fill="#FC8019" stroke="white" stroke-width="2.5"/><circle cx="37" cy="26" r="5.5" fill="#FC8019" stroke="white" stroke-width="2.5"/><path d="M11 24h11l-4-9h8l6 9h6M19 15l-3-4h7l4 4M18 14c1-6 5-9 11-9 4 0 7 2 8 5h-9c-3 0-5 2-6 5M22 24h9" fill="none" stroke="white" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/><path d="M30 11h6" stroke="#FFE3CC" stroke-width="2.5" stroke-linecap="round"/></svg>';
          const label = document.createElement('span'); label.className = 'scooty-label';
          const name = document.createElement('span'); name.className = 'scooty-name';
          const speed = document.createElement('span'); speed.className = 'scooty-speed';
          label.append(name, speed); element.append(halo, arrow, icon, label);
          const marker = new maplibregl.Marker({ element, anchor: 'center', rotationAlignment: 'map', pitchAlignment: 'map' }).setLngLat(rider.position).addTo(map);
          item = { marker, element, label, name, speed, frame: null };
          markersRef.current.set(rider.id, item);
        }
        const current = item.marker.getLngLat();
        const start: [number, number] = [current.lng, current.lat];
        const target = rider.position;
        if (item.frame !== null) cancelAnimationFrame(item.frame);
        const startedAt = performance.now();
        const duration = rider.location_source === 'simulator' ? 250 : 1750;
        const movement = turfDistance(point(start), point(target), { units: 'meters' });
        const moveBearing = movement > 0.2 ? turfBearing(point(start), point(target)) : rider.bearing;
        const animate = (now: number) => {
          const progress = Math.min(1, (now - startedAt) / duration);
          const eased = 1 - (1 - progress) ** 3;
          item.marker.setLngLat([
            start[0] + (target[0] - start[0]) * eased,
            start[1] + (target[1] - start[1]) * eased,
          ]);
          item.marker.setRotation(moveBearing);
          item.label.style.setProperty('--counter-rotation', `${-moveBearing}deg`);
          if (progress < 1) item.frame = requestAnimationFrame(animate);
          else item.frame = null;
        };
        item.frame = requestAnimationFrame(animate);
        item.element.classList.toggle('scooty-marker-ravi', rider.id === 'RIDER-01');
        item.element.classList.toggle('scooty-marker-active', Boolean(rider.order_id));
        item.name.textContent = rider.name;
        item.speed.textContent = `${Math.round(rider.speed_kmh)} km/h`;
      }
      updateRoute();
    }

    const handleStyleLoad = () => {
      styleSeen = true;
      window.clearTimeout(fallbackTimer);
      setMapReady(true);
      setMapError('');
      installLayers();
    };
    const handleMapError = () => {
      if (!styleSeen) setMapError('Loading map style…');
    };
    map.on('style.load', handleStyleLoad);
    map.on('error', handleMapError);
    const update = () => { installLayers(); updateRoute(); updateMarkers(); };
    updateRef.current = update;
    return () => {
      window.clearTimeout(fallbackTimer);
      for (const item of markersRef.current.values()) {
        if (item.frame !== null) cancelAnimationFrame(item.frame);
        item.marker.remove();
      }
      markersRef.current.clear();
      map.remove();
      mapRef.current = null;
    };
  }, [token]);

  useEffect(() => {
    if (mapReady) updateRef.current();
  }, [live, orders, focusOrderId, campus, route, mapReady]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !campus || !map.isStyleLoaded()) return;
    const source = map.getSource('campus-data') as maplibregl.GeoJSONSource | undefined;
    source?.setData(campus);
    if (fittedOrderRef.current === null) {
      const bounds = new maplibregl.LngLatBounds([76.8995, 10.9038], [76.8995, 10.9038]);
      for (const feature of campus.features) {
        const geometry = feature.geometry;
        const points: number[][] = geometry.type === 'Point'
          ? [geometry.coordinates]
          : geometry.type === 'LineString'
            ? geometry.coordinates
            : geometry.type === 'Polygon'
              ? geometry.coordinates.flat()
              : geometry.type === 'MultiPolygon'
                ? geometry.coordinates.flat(2)
                : [];
        for (const coordinate of points) bounds.extend(coordinate as [number, number]);
      }
      map.fitBounds(bounds, { padding: 35, maxZoom: 16.8, duration: 500 });
    }
  }, [campus, mapReady]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !follow || !live) return;
    const selectedRiderId = orders.find((order) => order.id === focusOrderId)?.rider_id ?? 'RIDER-01';
    const rider = live.riders.find((item) => item.id === selectedRiderId);
    if (rider) map.easeTo({ center: rider.position, bearing: rider.bearing, pitch: 62, zoom: 17.5, duration: 250 });
  }, [follow, live, orders, focusOrderId]);

  const activeCount = useMemo(() => live?.riders.length ?? 0, [live]);
  return <div className={`map-shell ${className}`}>
    <div ref={containerRef} className="map-canvas" />
    <div className="absolute left-3 top-3 z-10 rounded-xl bg-white/95 px-3 py-2 shadow-card">
      <div className="text-xs font-extrabold">Amrita Ettimadai · 3D campus</div>
      <div className="mt-0.5 text-[10px] font-semibold text-swiggy-slate">{activeCount} live riders · {usingFallback ? 'offline campus basemap' : 'OpenStreetMap roads'}</div>
    </div>
    <button onClick={() => setFollow((value) => !value)} className={`absolute bottom-4 right-4 z-10 rounded-xl px-4 py-2.5 text-xs font-extrabold shadow-card ${follow ? 'bg-swiggy-orange text-white' : 'bg-white text-swiggy-ink'}`}>
      {follow ? 'FOLLOWING SCOOTY · STOP' : '🛵 SCOOTY VIEW'}
    </button>
    {!mapReady && <div className="absolute inset-0 z-[5] grid place-items-center bg-[#eef1ed] text-sm font-semibold text-swiggy-slate">{mapError || 'Preparing 3D campus map…'}</div>}
  </div>;
}
