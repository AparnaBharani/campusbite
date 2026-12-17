import { useEffect, useMemo, useRef, useState } from 'react';
import { along, bearing as turfBearing, distance as turfDistance, length as turfLength, lineSlice, lineString, nearestPointOnLine, point } from '@turf/turf';
import maplibregl, { type Map as MapLibreMap, type Marker, type StyleSpecification } from 'maplibre-gl';
import { createCampusRouter } from '../campusRouting';
import type { CampusGeoJSON, LiveSnapshot, Order, Rider } from '../types';

interface Props {
  token: string;
  campus: CampusGeoJSON | null;
  live: LiveSnapshot | null;
  orders?: Order[];
  focusOrderId?: string;
  onlyRiderId?: string | null;
  hideUnassignedRiders?: boolean;
  previewCanteen?: string;
  previewDestination?: string;
  className?: string;
}

interface MarkerItem {
  marker: Marker;
  element: HTMLDivElement;
  headingRing: HTMLSpanElement;
  label: HTMLSpanElement;
  name: HTMLSpanElement;
  speed: HTMLSpanElement;
  frame: number | null;
  currentPos: [number, number];
  currentBearing: number;
}

function lerpAngle(fromDeg: number, toDeg: number, factor: number): number {
  const delta = ((((toDeg - fromDeg) % 360) + 540) % 360) - 180;
  return ((fromDeg + delta * factor) % 360 + 360) % 360;
}

function interpolateAlongPath(
  pathCoords: [number, number][] | undefined,
  start: [number, number],
  target: [number, number],
  progress: number,
): [number, number] {
  if (pathCoords && pathCoords.length >= 2) {
    try {
      const pathLine = lineString(pathCoords);
      const snapStart = nearestPointOnLine(pathLine, point(start), { units: 'meters' });
      const snapTarget = nearestPointOnLine(pathLine, point(target), { units: 'meters' });
      if ((snapStart.properties.dist ?? 999) <= 45 && (snapTarget.properties.dist ?? 999) <= 45) {
        const sliced = lineSlice(snapStart, snapTarget, pathLine);
        const totalKm = turfLength(sliced, { units: 'kilometers' });
        if (totalKm > 0.0005 && progress < 1) {
          const alongPt = along(sliced, totalKm * progress, { units: 'kilometers' });
          return alongPt.geometry.coordinates as [number, number];
        }
      }
    } catch {
      /* Fall back to smooth linear segment interpolation. */
    }
  }
  return [
    start[0] + (target[0] - start[0]) * progress,
    start[1] + (target[1] - start[1]) * progress,
  ];
}

function filterVisibleRiders(
  riders: Rider[],
  assignedRiderId: string | null,
  onlyRiderId?: string | null,
  hideUnassignedRiders?: boolean,
): Rider[] {
  if (onlyRiderId) {
    return riders.filter((rider) => rider.id === onlyRiderId);
  }
  if (hideUnassignedRiders) {
    return assignedRiderId ? riders.filter((rider) => rider.id === assignedRiderId) : [];
  }
  return riders;
}

const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };
const localStyle: StyleSpecification = {
  version: 8,
  sources: {},
  layers: [{ id: 'campus-background', type: 'background', paint: { 'background-color': '#eef2ea' } }],
};

function lineFeature(coordinates: [number, number][]): GeoJSON.Feature<GeoJSON.LineString> {
  return { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates } };
}

export default function Campus3DMap({
  token,
  campus,
  live,
  orders = [],
  focusOrderId,
  onlyRiderId,
  hideUnassignedRiders = false,
  previewCanteen,
  previewDestination,
  className = '',
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markersRef = useRef(new Map<string, MarkerItem>());
  const endpointMarkersRef = useRef<{ pickup: Marker | null; dropoff: Marker | null }>({ pickup: null, dropoff: null });
  const fittedRouteKeyRef = useRef<string | null>(null);
  const fallbackRef = useRef(false);
  const latestRef = useRef({
    campus,
    live,
    orders,
    focusOrderId,
    onlyRiderId,
    hideUnassignedRiders,
    route: null as [number, number][] | null,
    pickupLabel: undefined as string | undefined,
    dropoffLabel: undefined as string | undefined,
  });
  const updateRef = useRef<() => void>(() => {});
  const [follow, setFollow] = useState(false);
  const [mapReady, setMapReady] = useState(false);
  const [mapError, setMapError] = useState('');
  const [usingFallback, setUsingFallback] = useState(false);

  const router = useMemo(() => (campus ? createCampusRouter(campus) : null), [campus]);
  const selectedOrder = useMemo(
    () => orders.find((order) => order.id === focusOrderId) ?? orders.find((order) => !['DELIVERED', 'CANCELLED'].includes(order.status)),
    [orders, focusOrderId],
  );
  const activeCanteen = selectedOrder?.canteen ?? previewCanteen;
  const activeDestination = selectedOrder?.destination ?? previewDestination;
  const route = useMemo(
    () => (activeCanteen && activeDestination && router ? router(activeCanteen, activeDestination)?.coordinates ?? null : null),
    [router, activeCanteen, activeDestination],
  );
  latestRef.current = {
    campus,
    live,
    orders,
    focusOrderId,
    onlyRiderId,
    hideUnassignedRiders,
    route,
    pickupLabel: activeCanteen,
    dropoffLabel: activeDestination,
  };

  useEffect(() => {
    if (!containerRef.current) return;
    fallbackRef.current = false;
    setUsingFallback(false);
    setMapReady(false);

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json',
      center: [76.9006, 10.9027],
      zoom: 16.3,
      pitch: 48,
      bearing: -16,
    });
    mapRef.current = map;
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');

    let styleSeen = false;
    const switchToFallback = () => {
      if (fallbackRef.current) return;
      fallbackRef.current = true;
      setUsingFallback(true);
      map.setStyle(localStyle);
    };
    const fallbackTimer = window.setTimeout(() => {
      if (!styleSeen) switchToFallback();
    }, 2200);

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
          paint: { 'line-color': '#94A3B8', 'line-width': 2.2, 'line-opacity': 0.72 },
        });
      }
      if (!map.getLayer('campus-buildings-3d')) {
        map.addLayer({
          id: 'campus-buildings-3d',
          type: 'fill-extrusion',
          source: 'campus-data',
          filter: ['all', ['has', 'building'], ['==', ['geometry-type'], 'Polygon']],
          paint: {
            'fill-extrusion-color': '#CBD5E1',
            'fill-extrusion-height': 14,
            'fill-extrusion-base': 0,
            'fill-extrusion-opacity': 0.92,
          },
        });
      }
      if (!fallbackRef.current && !map.getLayer('campus-building-labels')) {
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
      if (!map.getSource('route-pickup')) map.addSource('route-pickup', { type: 'geojson', data: EMPTY });
      if (!map.getSource('route-completed')) map.addSource('route-completed', { type: 'geojson', data: EMPTY });
      if (!map.getSource('route-remaining')) map.addSource('route-remaining', { type: 'geojson', data: EMPTY });
      if (!map.getLayer('route-pickup-line')) {
        map.addLayer({
          id: 'route-pickup-line',
          type: 'line',
          source: 'route-pickup',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': '#2563eb', 'line-width': 4.5, 'line-dasharray': [2, 1.4], 'line-opacity': 0.9 },
        });
      }
      if (!map.getLayer('route-completed-line')) {
        map.addLayer({
          id: 'route-completed-line',
          type: 'line',
          source: 'route-completed',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': '#64748b', 'line-width': 5, 'line-opacity': 0.84 },
        });
      }
      if (!map.getLayer('route-remaining-line')) {
        map.addLayer({
          id: 'route-remaining-line',
          type: 'line',
          source: 'route-remaining',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': '#ff5200', 'line-width': 6, 'line-opacity': 0.96 },
        });
      }
    }

    function updateEndpointPins(coordinates: [number, number][] | null, pickupLabel?: string, dropoffLabel?: string) {
      if (!coordinates || coordinates.length < 2) {
        endpointMarkersRef.current.pickup?.remove();
        endpointMarkersRef.current.dropoff?.remove();
        endpointMarkersRef.current = { pickup: null, dropoff: null };
        return;
      }
      const start = coordinates[0];
      const end = coordinates[coordinates.length - 1];
      if (!endpointMarkersRef.current.pickup) {
        const el = document.createElement('div');
        el.className = 'campus-pin campus-pin-pickup';
        endpointMarkersRef.current.pickup = new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat(start).addTo(map);
      }
      endpointMarkersRef.current.pickup.setLngLat(start);
      endpointMarkersRef.current.pickup.getElement().textContent = `🍴 ${pickupLabel ?? 'Pickup'}`;

      if (!endpointMarkersRef.current.dropoff) {
        const el = document.createElement('div');
        el.className = 'campus-pin campus-pin-dropoff';
        endpointMarkersRef.current.dropoff = new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat(end).addTo(map);
      }
      endpointMarkersRef.current.dropoff.setLngLat(end);
      endpointMarkersRef.current.dropoff.getElement().textContent = `📍 ${dropoffLabel ?? 'Drop'}`;
    }

    function updateRoute() {
      if (!map.getStyle()) return;
      const pickupSource = map.getSource('route-pickup') as maplibregl.GeoJSONSource | undefined;
      const completedSource = map.getSource('route-completed') as maplibregl.GeoJSONSource | undefined;
      const remainingSource = map.getSource('route-remaining') as maplibregl.GeoJSONSource | undefined;
      if (!pickupSource || !completedSource || !remainingSource) return;
      const { live: snapshot, orders: orderList, focusOrderId: focus, route: coordinates, pickupLabel, dropoffLabel } = latestRef.current;
      const selected = orderList.find((order) => order.id === focus) ?? orderList.find((order) => !['DELIVERED', 'CANCELLED'].includes(order.status));
      updateEndpointPins(coordinates, pickupLabel, dropoffLabel);

      if (!coordinates || coordinates.length < 2) {
        pickupSource.setData(EMPTY);
        completedSource.setData(EMPTY);
        remainingSource.setData(EMPTY);
        fittedRouteKeyRef.current = null;
        return;
      }

      const activeRoute = selected ? snapshot?.routes.find((item) => item.order_id === selected.id) : undefined;
      const riderId = activeRoute?.rider_id ?? selected?.rider_id;
      const rider = riderId ? snapshot?.riders.find((item) => item.id === riderId) : undefined;
      const isHeadingToCanteen = rider?.status === 'HEADING_TO_CANTEEN';

      const routeKey = `${selected?.id ?? 'preview'}:${pickupLabel ?? ''}->${dropoffLabel ?? ''}:${isHeadingToCanteen ? 'pickup' : 'drop'}`;
      const routeLine = lineString(coordinates);
      if (fittedRouteKeyRef.current !== routeKey) {
        const bounds = new maplibregl.LngLatBounds(coordinates[0], coordinates[0]);
        for (const coordinate of coordinates) bounds.extend(coordinate);
        if (isHeadingToCanteen && activeRoute?.coordinates?.length) {
          for (const coordinate of activeRoute.coordinates) bounds.extend(coordinate);
        }
        if (rider) bounds.extend(rider.position);
        map.fitBounds(bounds, { padding: 72, maxZoom: 17.2, duration: 550 });
        fittedRouteKeyRef.current = routeKey;
      }

      if (!rider) {
        pickupSource.setData(EMPTY);
        completedSource.setData(EMPTY);
        remainingSource.setData({ type: 'FeatureCollection', features: [lineFeature(coordinates)] });
        return;
      }

      if (isHeadingToCanteen && activeRoute?.coordinates && activeRoute.coordinates.length >= 2) {
        const pickupLine = lineString(activeRoute.coordinates);
        const snappedPickup = nearestPointOnLine(pickupLine, point(rider.position)).geometry.coordinates as [number, number];
        pickupSource.setData({ type: 'FeatureCollection', features: [lineSlice(snappedPickup, activeRoute.coordinates[activeRoute.coordinates.length - 1], pickupLine)] });
        completedSource.setData(EMPTY);
        remainingSource.setData({ type: 'FeatureCollection', features: [lineFeature(coordinates)] });
        return;
      }

      pickupSource.setData(EMPTY);
      if (selected && ['PREPARING', 'PREPARING_AWAITING_RIDER', 'RIDER_AT_CANTEEN', 'PLACED', 'AVAILABLE_PENDING_PAYMENT'].includes(selected.status)) {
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
      const { live: snapshot, orders: orderList, focusOrderId: focus, onlyRiderId: isolatedRiderId, hideUnassignedRiders: hideIdle, route: orderRoute } = latestRef.current;
      const selected = orderList.find((order) => order.id === focus) ?? orderList.find((order) => !['DELIVERED', 'CANCELLED'].includes(order.status));
      const assignedRiderId = selected?.rider_id ?? null;
      const riders = filterVisibleRiders(snapshot?.riders ?? [], assignedRiderId, isolatedRiderId, hideIdle);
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
          element.className = 'scooty-marker';
          element.style.zIndex = '20';
          const halo = document.createElement('span');
          halo.className = 'scooty-halo';
          const headingRing = document.createElement('span');
          headingRing.className = 'scooty-heading-ring';
          const arrow = document.createElement('span');
          arrow.className = 'scooty-heading';
          arrow.setAttribute('aria-hidden', 'true');
          headingRing.append(arrow);
          const icon = document.createElement('div');
          icon.className = 'scooty-icon';
          icon.innerHTML =
            '<svg viewBox="0 0 48 34" aria-hidden="true"><g class="scooty-wheel scooty-wheel-back"><circle cx="12" cy="26" r="5.5" fill="#FC8019" stroke="white" stroke-width="2.4"/><path d="M12 21.5v9M7.5 26h9" stroke="#FFE3CC" stroke-width="1.4" stroke-linecap="round"/></g><g class="scooty-wheel scooty-wheel-front"><circle cx="37" cy="26" r="5.5" fill="#FC8019" stroke="white" stroke-width="2.4"/><path d="M37 21.5v9M32.5 26h9" stroke="#FFE3CC" stroke-width="1.4" stroke-linecap="round"/></g><path d="M11 24h11l-4-9h8l6 9h6M19 15l-3-4h7l4 4M18 14c1-6 5-9 11-9 4 0 7 2 8 5h-9c-3 0-5 2-6 5M22 24h9" fill="none" stroke="white" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M37 12l7-2.2v4.4z" fill="#FEF08A" opacity="0.88"/><path d="M30 11h6" stroke="#FFE3CC" stroke-width="2.5" stroke-linecap="round"/></svg>';
          const label = document.createElement('span');
          label.className = 'scooty-label';
          const name = document.createElement('span');
          name.className = 'scooty-name';
          const speed = document.createElement('span');
          speed.className = 'scooty-speed';
          label.append(name, speed);
          element.append(halo, headingRing, icon, label);
          const marker = new maplibregl.Marker({
            element,
            anchor: 'center',
            rotationAlignment: 'viewport',
            pitchAlignment: 'viewport',
          })
            .setLngLat(rider.position)
            .addTo(map);
          item = {
            marker,
            element,
            headingRing,
            label,
            name,
            speed,
            frame: null,
            currentPos: [...rider.position] as [number, number],
            currentBearing: rider.bearing ?? 0,
          };
          markersRef.current.set(rider.id, item);
        }

        const start: [number, number] = [...item.currentPos];
        const target: [number, number] = [...rider.position];
        if (item.frame !== null) cancelAnimationFrame(item.frame);
        const startedAt = performance.now();
        const duration = rider.location_source === 'gps' || rider.location_source === 'simulation' ? 950 : 210;
        const movement = turfDistance(point(start), point(target), { units: 'meters' });
        const moveBearing = movement > 0.2 ? turfBearing(point(start), point(target)) : rider.bearing;
        const targetBearing = ((moveBearing % 360) + 360) % 360;
        const startBearing = item.currentBearing;
        const pathCoords = (rider.route && rider.route.length >= 2) ? rider.route : (orderRoute ?? undefined);

        const animate = (now: number) => {
          const progress = Math.min(1, (now - startedAt) / duration);
          const nextPos = interpolateAlongPath(pathCoords, start, target, progress);
          const smoothedBearing = lerpAngle(startBearing, targetBearing, progress);
          item!.currentPos = nextPos;
          item!.currentBearing = smoothedBearing;
          item!.marker.setLngLat(nextPos);
          item!.headingRing.style.transform = `rotate(${smoothedBearing}deg)`;
          item!.element.classList.toggle('scooty-marker-flip', smoothedBearing > 180 && smoothedBearing < 360);
          if (progress < 1) item!.frame = requestAnimationFrame(animate);
          else item!.frame = null;
        };
        if (movement > 0.05) {
          item.frame = requestAnimationFrame(animate);
        } else {
          item.currentPos = target;
          item.currentBearing = targetBearing;
          item.marker.setLngLat(target);
          item.headingRing.style.transform = `rotate(${targetBearing}deg)`;
          item.element.classList.toggle('scooty-marker-flip', targetBearing > 180 && targetBearing < 360);
        }

        const isAssigned = assignedRiderId ? rider.id === assignedRiderId : Boolean(rider.order_id);
        const speedKmh = Math.round(rider.speed_kmh ?? 0);
        const isMoving = speedKmh > 0;
        item.element.classList.toggle('scooty-marker-assigned', isAssigned);
        item.element.classList.toggle('scooty-marker-ravi', isAssigned);
        item.element.classList.toggle('scooty-marker-active', Boolean(rider.order_id));
        item.element.classList.toggle('scooty-marker-moving', isMoving);
        item.element.classList.toggle('scooty-marker-stopped', !isMoving);
        item.name.textContent = rider.name;
        item.speed.textContent = isMoving ? `${speedKmh} km/h` : '0 km/h · Wait';
      }
    }

    const handleStyleLoad = () => {
      styleSeen = true;
      window.clearTimeout(fallbackTimer);
      setMapReady(true);
      setMapError('');
      installLayers();
      updateRoute();
      updateMarkers();
    };
    const handleMapError = () => {
      if (!styleSeen) {
        setMapError('Switching to local 3D campus map…');
        switchToFallback();
      }
    };
    map.on('style.load', handleStyleLoad);
    map.on('error', handleMapError);
    updateRef.current = () => {
      updateRoute();
      updateMarkers();
    };
    return () => {
      window.clearTimeout(fallbackTimer);
      for (const item of markersRef.current.values()) {
        if (item.frame !== null) cancelAnimationFrame(item.frame);
        item.marker.remove();
      }
      markersRef.current.clear();
      endpointMarkersRef.current.pickup?.remove();
      endpointMarkersRef.current.dropoff?.remove();
      endpointMarkersRef.current = { pickup: null, dropoff: null };
      map.remove();
      mapRef.current = null;
    };
  }, [token]);

  useEffect(() => {
    if (mapReady) updateRef.current();
  }, [live, orders, focusOrderId, onlyRiderId, hideUnassignedRiders, campus, route, mapReady]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !campus || !map.isStyleLoaded()) return;
    const source = map.getSource('campus-data') as maplibregl.GeoJSONSource | undefined;
    source?.setData(campus);
    if (fittedRouteKeyRef.current === null) {
      const bounds = new maplibregl.LngLatBounds([76.9006, 10.9027], [76.9006, 10.9027]);
      for (const feature of campus.features) {
        const geometry = feature.geometry;
        const points: number[][] =
          geometry.type === 'Point'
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
    const selected = orders.find((order) => order.id === focusOrderId) ?? orders.find((order) => !['DELIVERED', 'CANCELLED'].includes(order.status));
    const selectedRiderId = selected?.rider_id ?? live.riders.find((r) => r.order_id)?.id ?? 'RIDER-01';
    const rider = live.riders.find((item) => item.id === selectedRiderId);
    if (rider) map.easeTo({ center: rider.position, bearing: rider.bearing, pitch: 60, zoom: 17.5, duration: 220 });
  }, [follow, live, orders, focusOrderId]);

  const activeCount = useMemo(() => {
    const riders = live?.riders ?? [];
    const selected = orders.find((order) => order.id === focusOrderId) ?? orders.find((order) => !['DELIVERED', 'CANCELLED'].includes(order.status));
    return filterVisibleRiders(riders, selected?.rider_id ?? null, onlyRiderId, hideUnassignedRiders).length;
  }, [live, orders, focusOrderId, onlyRiderId, hideUnassignedRiders]);
  return (
    <div className={`map-shell ${className}`}>
      <div ref={containerRef} className="map-canvas" />
      <div className="absolute left-3 top-3 z-10 rounded-xl bg-white/95 px-3 py-2 shadow-card">
        <div className="text-xs font-extrabold">Amrita Ettimadai · 3D campus</div>
        <div className="mt-0.5 text-[10px] font-semibold text-swiggy-slate">
          {onlyRiderId ? `Focused on ${onlyRiderId}` : hideUnassignedRiders ? (activeCount ? 'Designated rider active' : 'Awaiting rider allocation') : `${activeCount} live riders`} · {usingFallback ? 'local 3D campus map' : 'OpenStreetMap + 3D buildings'}
        </div>
      </div>
      <button
        type="button"
        onClick={() => setFollow((value) => !value)}
        className={`absolute bottom-4 right-4 z-10 rounded-xl px-4 py-2.5 text-xs font-extrabold shadow-card ${follow ? 'bg-swiggy-orange text-white' : 'bg-white text-swiggy-ink'}`}
      >
        {follow ? 'FOLLOWING SCOOTY · STOP' : '🛵 SCOOTY VIEW'}
      </button>
      {!mapReady && (
        <div className="absolute inset-0 z-[5] grid place-items-center bg-[#eef1ed] text-sm font-semibold text-swiggy-slate">
          {mapError || 'Preparing 3D campus map…'}
        </div>
      )}
    </div>
  );
}
