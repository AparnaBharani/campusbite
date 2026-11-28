import { useEffect, useMemo, useRef, useState } from 'react';
import maplibregl, { type Map as MapLibreMap, type Marker, type StyleSpecification } from 'maplibre-gl';
import type { CampusGeoJSON, LiveSnapshot, Order } from '../types';

interface Props { token: string; campus: CampusGeoJSON | null; live: LiveSnapshot | null; orders?: Order[]; focusOrderId?: string; className?: string }
const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };
const localStyle: StyleSpecification = {
  version: 8,
  sources: {},
  layers: [{ id: 'campus-background', type: 'background', paint: { 'background-color': '#e8eee4' } }],
};

function lineFeature(coordinates: [number, number][]): GeoJSON.Feature<GeoJSON.LineString> {
  return { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates } };
}

export default function Campus3DMap({ token, campus, live, orders = [], focusOrderId, className = '' }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markersRef = useRef(new Map<string, { marker: Marker; element: HTMLDivElement; icon: HTMLDivElement; label: HTMLSpanElement; name: HTMLSpanElement; speed: HTMLSpanElement }>());
  const latestRef = useRef({ campus, live, orders, focusOrderId });
  const updateRef = useRef<() => void>(() => {});
  const [follow, setFollow] = useState(false);
  const [mapReady, setMapReady] = useState(false);
  const [mapError, setMapError] = useState('');
  const [usingFallback, setUsingFallback] = useState(false);
  latestRef.current = { campus, live, orders, focusOrderId };

  useEffect(() => {
    if (!containerRef.current) return;
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json',
      center: [76.9006, 10.9027], zoom: 16.3, pitch: 55, bearing: -20,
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
    map.on('style.load', () => {
      styleSeen = true;
      window.clearTimeout(fallbackTimer);
      setMapReady(true);
      setMapError('');
      installLayers();
    });
    map.on('error', () => {
      if (!styleSeen) setMapError('Loading map style…');
    });
    function installLayers() {
      const current = latestRef.current;
      if (current.campus) {
        const roads = current.campus.roads as GeoJSON.FeatureCollection;
        const buildings = current.campus.buildings as GeoJSON.FeatureCollection;
        if (!map.getSource('campus-roads')) map.addSource('campus-roads', { type: 'geojson', data: roads });
        if (!map.getSource('campus-buildings')) map.addSource('campus-buildings', { type: 'geojson', data: buildings });
        if (!map.getLayer('campus-road-casing')) map.addLayer({ id: 'campus-road-casing', type: 'line', source: 'campus-roads', paint: { 'line-color': '#1E293B', 'line-width': 9, 'line-opacity': 0.9 } });
        if (!map.getLayer('campus-road-inner')) map.addLayer({ id: 'campus-road-inner', type: 'line', source: 'campus-roads', paint: { 'line-color': '#FFFFFF', 'line-width': 6, 'line-opacity': 0.98 } });
        if (!map.getLayer('campus-buildings-3d')) map.addLayer({
          id: 'campus-buildings-3d', type: 'fill-extrusion', source: 'campus-buildings',
          paint: { 'fill-extrusion-color': '#E2E8F0', 'fill-extrusion-height': ['coalesce', ['get', 'height'], 16], 'fill-extrusion-base': ['coalesce', ['get', 'base'], 0], 'fill-extrusion-opacity': 0.9 },
        });
        if (!map.getLayer('campus-building-edges')) map.addLayer({ id: 'campus-building-edges', type: 'line', source: 'campus-buildings', paint: { 'line-color': '#CBD5E1', 'line-width': 1.1, 'line-opacity': 0.9 } });
      }
      if (!map.getSource('active-route')) map.addSource('active-route', { type: 'geojson', data: EMPTY });
      if (!map.getLayer('active-route-line')) map.addLayer({ id: 'active-route-line', type: 'line', source: 'active-route', paint: { 'line-color': '#FC8019', 'line-width': 6, 'line-opacity': 0.95 } });
      updateRoute();
      updateMarkers();
    }
    function updateRoute() {
      if (!map.isStyleLoaded() || !map.getSource('active-route')) return;
      const { live: snapshot, orders: orderList, focusOrderId: focus } = latestRef.current;
      const selected = orderList.find((order) => order.id === focus) ?? orderList.find((order) => !['DELIVERED', 'CANCELLED'].includes(order.status));
      const route = snapshot?.routes.find((entry) => entry.order_id === selected?.id);
      let data: GeoJSON.FeatureCollection = EMPTY;
      if (route?.coordinates.length) data = { type: 'FeatureCollection', features: [lineFeature(route.coordinates)] };
      else if (selected && latestRef.current.campus) {
        const from = latestRef.current.campus.canteens[selected.canteen];
        const to = latestRef.current.campus.destinations[selected.destination];
        if (from && to) data = { type: 'FeatureCollection', features: [lineFeature([from, to])] };
      }
      (map.getSource('active-route') as maplibregl.GeoJSONSource).setData(data);
    }
    function updateMarkers() {
      if (!map.isStyleLoaded()) return;
      const riders = latestRef.current.live?.riders ?? [];
      const ids = new Set(riders.map((rider) => rider.id));
      for (const [id, item] of markersRef.current) if (!ids.has(id)) { item.marker.remove(); markersRef.current.delete(id); }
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
          item = { marker, element, icon, label, name, speed };
          markersRef.current.set(rider.id, item);
        }
        item.marker.setLngLat(rider.position);
        item.marker.setRotation(rider.bearing);
        item.element.classList.toggle('scooty-marker-ravi', rider.id === 'RIDER-01');
        item.element.classList.toggle('scooty-marker-active', Boolean(rider.order_id));
        item.label.style.setProperty('--counter-rotation', `${-rider.bearing}deg`);
        item.name.textContent = rider.name;
        item.speed.textContent = `${Math.round(rider.speed_kmh)} km/h`;
      }
      updateRoute();
    }
    const onStyle = () => installLayers();
    const update = () => { installLayers(); updateRoute(); updateMarkers(); };
    updateRef.current = update;
    map.on('style.load', onStyle);
    return () => {
      window.clearTimeout(fallbackTimer);
      for (const item of markersRef.current.values()) item.marker.remove();
      markersRef.current.clear(); map.remove(); mapRef.current = null;
    };
  }, [token]);

  useEffect(() => {
    if (mapReady) updateRef.current();
  }, [live, orders, focusOrderId, campus, mapReady]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !campus || !map.isStyleLoaded()) return;
    const roads = map.getSource('campus-roads') as maplibregl.GeoJSONSource | undefined;
    const buildings = map.getSource('campus-buildings') as maplibregl.GeoJSONSource | undefined;
    roads?.setData(campus.roads as GeoJSON.FeatureCollection);
    buildings?.setData(campus.buildings as GeoJSON.FeatureCollection);
  }, [campus, mapReady]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !follow || !live) return;
    const ravi = live.riders.find((rider) => rider.id === 'RIDER-01');
    if (ravi) map.easeTo({ center: ravi.position, bearing: ravi.bearing, pitch: 62, zoom: 17.5, duration: 250 });
  }, [follow, live]);

  const activeCount = useMemo(() => live?.riders.length ?? 0, [live]);
  return <div className={`map-shell ${className}`}>
    <div ref={containerRef} className="map-canvas" />
    <div className="absolute left-3 top-3 z-10 rounded-xl bg-white/95 px-3 py-2 shadow-card">
      <div className="text-xs font-extrabold">Amrita Ettimadai · 3D campus</div>
      <div className="mt-0.5 text-[10px] font-semibold text-swiggy-slate">{activeCount} live riders · {usingFallback ? 'offline campus basemap' : 'OpenStreetMap roads'}</div>
    </div>
    <button onClick={() => setFollow((value) => !value)} className={`absolute bottom-4 right-4 z-10 rounded-xl px-4 py-2.5 text-xs font-extrabold shadow-card ${follow ? 'bg-swiggy-orange text-white' : 'bg-white text-swiggy-ink'}`}>
      {follow ? 'FOLLOWING RAVI · STOP' : '🛵 SCOOTY VIEW'}
    </button>
    {!mapReady && <div className="absolute inset-0 z-[5] grid place-items-center bg-[#eef1ed] text-sm font-semibold text-swiggy-slate">{mapError || 'Preparing 3D campus map…'}</div>}
  </div>;
}
