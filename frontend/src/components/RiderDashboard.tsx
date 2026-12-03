import { useEffect, useMemo, useRef, useState } from 'react';
import { along, length, lineString } from '@turf/turf';
import { api, simulateRiderDrop } from '../api';
import { createCampusRouter } from '../campusRouting';
import type { CampusGeoJSON, LiveSnapshot, Order, RiderLocationMessage, Session } from '../types';
import Campus3DMap from './Campus3DMap';

interface Props { session: Session; orders: Order[]; campus: CampusGeoJSON | null; live: LiveSnapshot | null; liveError: string; sendLocation: (message: RiderLocationMessage) => boolean; onRefresh: () => Promise<void> }
const active = new Set(['PREPARING_AWAITING_RIDER', 'OUT_FOR_DELIVERY', 'ARRIVED_AT_HOSTEL']);
const mins = (seconds: number) => Math.max(0, Math.ceil(seconds / 60));

export default function RiderDashboard({ session, orders, campus, live, liveError, sendLocation, onRefresh }: Props) {
  const [otp, setOtp] = useState(''); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const [gpsSharing, setGpsSharing] = useState(false); const [simulating, setSimulating] = useState(false);
  const gpsWatchRef = useRef<number | null>(null); const simulationTimerRef = useRef<number | null>(null);
  const activeOrders = orders.filter((item) => item.rider_id === session.rider_id && active.has(item.status));
  const order = activeOrders[0];
  const myRider = live?.riders.find((rider) => rider.id === session.rider_id);
  const riderName = session.name.split(' (')[0];
  const campusRoute = useMemo(
    () => campus && order ? createCampusRouter(campus)(order.canteen, order.destination) : null,
    [campus, order?.canteen, order?.destination],
  );
  const routeCoordinates = campusRoute?.coordinates
    ?? live?.routes.find((route) => route.order_id === order?.id)?.coordinates
    ?? myRider?.route;

  function stopGpsSharing() {
    if (gpsWatchRef.current !== null && navigator.geolocation) navigator.geolocation.clearWatch(gpsWatchRef.current);
    gpsWatchRef.current = null;
    setGpsSharing(false);
  }

  function stopSimulation() {
    if (simulationTimerRef.current !== null) window.clearInterval(simulationTimerRef.current);
    simulationTimerRef.current = null;
    setSimulating(false);
  }

  useEffect(() => {
    if (!order || order.status !== 'OUT_FOR_DELIVERY') {
      stopGpsSharing();
      stopSimulation();
    }
    return () => {
      if (gpsWatchRef.current !== null && navigator.geolocation) navigator.geolocation.clearWatch(gpsWatchRef.current);
      if (simulationTimerRef.current !== null) window.clearInterval(simulationTimerRef.current);
      gpsWatchRef.current = null;
      simulationTimerRef.current = null;
    };
  }, [order?.id, order?.status]);

  function toggleGpsSharing() {
    if (gpsSharing) { stopGpsSharing(); return; }
    if (!order || order.status !== 'OUT_FOR_DELIVERY') return;
    if (!navigator.geolocation) { setError('This browser does not support live GPS sharing.'); return; }
    stopSimulation();
    setError('');
    gpsWatchRef.current = navigator.geolocation.watchPosition(
      ({ coords }) => {
        const sent = sendLocation({
          type: 'rider_location',
          rider_id: session.rider_id ?? '',
          order_id: order.id,
          coordinates: [coords.latitude, coords.longitude],
          source: 'gps',
        });
        if (!sent) {
          stopGpsSharing();
          setError('Live connection is unavailable. Reconnect before sharing GPS.');
        }
      },
      (geoError) => {
        stopGpsSharing();
        setError(`Could not read live GPS: ${geoError.message}`);
      },
      { enableHighAccuracy: true, maximumAge: 1000, timeout: 15000 },
    );
    setGpsSharing(true);
  }

  function toggleSimulation() {
    if (simulating) { stopSimulation(); return; }
    if (!order || order.status !== 'OUT_FOR_DELIVERY') return;
    if (!routeCoordinates || routeCoordinates.length < 2) {
      setError('The active delivery route is not available for simulation.');
      return;
    }
    const route = lineString(routeCoordinates);
    const totalKm = length(route, { units: 'kilometers' });
    if (!Number.isFinite(totalKm) || totalKm <= 0) {
      setError('The active delivery route has no measurable distance.');
      return;
    }
    stopGpsSharing();
    setError('');
    let travelledKm = 0;
    const sendPoint = (distanceKm: number) => {
      const position = along(route, distanceKm, { units: 'kilometers' }).geometry.coordinates;
      const sent = sendLocation({
        type: 'rider_location',
        rider_id: session.rider_id ?? '',
        order_id: order.id,
        coordinates: [position[1], position[0]],
        source: 'simulation',
      });
      if (!sent) {
        stopSimulation();
        setError('Live connection is unavailable. Reconnect before simulating a ride.');
        return false;
      }
      return true;
    };
    if (!sendPoint(0)) return;
    simulationTimerRef.current = window.setInterval(() => {
      travelledKm = Math.min(totalKm, travelledKm + (18 / 3600) * 2);
      if (!sendPoint(travelledKm)) return;
      if (travelledKm >= totalKm) stopSimulation();
    }, 2000);
    setSimulating(true);
  }
  async function action(path: string, body?: object) {
    if (!order) return;
    setBusy(true); setError('');
    try { await api(`/api/orders/${order.id}/${path}`, session.token, { method: 'POST', ...(body ? { body: JSON.stringify(body) } : {}) }); await onRefresh(); }
    catch (err) { setError(err instanceof Error ? err.message : 'Could not update the delivery'); }
    finally { setBusy(false); }
  }
  async function dropDelivery() {
    if (!order) return;
    setBusy(true); setError('');
    try { await simulateRiderDrop(session.token, order.id, 'Rider self-drop / vehicle breakdown'); await onRefresh(); }
    catch (err) { setError(err instanceof Error ? err.message : 'Could not simulate rider drop'); }
    finally { setBusy(false); }
  }
  return <div className="mx-auto max-w-7xl px-4 py-7 sm:px-6">
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3"><div><div className="text-[10px] font-extrabold uppercase tracking-[.16em] text-swiggy-orange">Campus fleet · {session.rider_id ?? 'Rider'}</div><h1 className="mt-1 text-2xl font-extrabold">Ride safe, {riderName}.</h1><p className="mt-1 text-sm text-slate-500">Delivery requests and your road-snapped scooty route update live.</p></div><span className={`rounded-full px-3 py-1.5 text-[10px] font-extrabold ${order ? 'bg-orange-100 text-orange-700' : 'bg-emerald-100 text-emerald-700'}`}>{myRider?.status?.replaceAll('_', ' ') ?? 'AVAILABLE'}</span></div>
    {(error || liveError) && <div role="alert" className="mb-4 rounded-xl bg-red-50 p-3 text-xs font-semibold text-red-700">{error || liveError}</div>}
    {!order && <div className="rounded-2xl border border-slate-100 bg-white p-8 text-center shadow-card"><div className="text-3xl">🛵</div><h2 className="mt-2 font-extrabold">No delivery request yet</h2><p className="mt-1 text-xs text-slate-500">When a student pays, the new request will appear here.</p><div className="mt-5"><Campus3DMap token={session.token} campus={campus} live={live} orders={orders} /></div></div>}
    {order && !order.rider_accepted && order.status === 'PREPARING_AWAITING_RIDER' && <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_380px]"><div className="rounded-2xl border-2 border-orange-200 bg-white p-6 shadow-lift"><div className="inline-flex rounded-full bg-orange-50 px-3 py-1 text-[10px] font-extrabold uppercase tracking-wider text-swiggy-orange">New Delivery Request</div><h2 className="mt-3 text-xl font-extrabold">Accept delivery #{order.id}</h2><div className="mt-5 grid gap-3 sm:grid-cols-2"><div className="rounded-xl bg-slate-50 p-4"><div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">Pickup</div><div className="mt-1 text-sm font-extrabold">{order.canteen}</div></div><div className="rounded-xl bg-slate-50 p-4"><div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">Drop-off</div><div className="mt-1 text-sm font-extrabold">{order.destination}</div></div></div><div className="mt-4 grid grid-cols-2 gap-3"><div className="rounded-xl border border-slate-100 p-4"><div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">Road distance</div><div className="mt-1 text-lg font-extrabold">{order.road_distance_m.toLocaleString()} m</div></div><div className="rounded-xl border border-slate-100 p-4"><div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">Estimated ride</div><div className="mt-1 text-lg font-extrabold">~{mins(order.travel_eta_sec)} min</div></div></div><button disabled={busy} onClick={() => void action('rider-accept')} className="mt-5 w-full rounded-xl bg-swiggy-orange py-3.5 text-sm font-extrabold text-white shadow-sm hover:bg-orange-600 disabled:opacity-60">{busy ? 'Accepting…' : 'Accept Order'}</button><p className="mt-3 text-center text-[10px] text-slate-500">The map route starts as soon as you accept.</p></div><Campus3DMap token={session.token} campus={campus} live={live} orders={orders} focusOrderId={order.id} /></div>}
    {order && order.rider_accepted && <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_380px]"><Campus3DMap token={session.token} campus={campus} live={live} orders={orders} focusOrderId={order.id} />
      <aside><section className="rounded-2xl border border-slate-100 bg-white p-5 shadow-card"><div className="flex flex-wrap items-center justify-between gap-2"><div className="text-[10px] font-extrabold uppercase tracking-wider text-swiggy-orange">Delivery #{order.id}</div>{(activeOrders.length > 1 || (order.batch_size ?? 1) > 1) && <span className="rounded-full bg-purple-100 px-2.5 py-0.5 text-[10px] font-extrabold text-purple-800">BATCHED ({Math.max(activeOrders.length, order.batch_size ?? 1)} orders)</span>}</div><h2 className="mt-2 text-lg font-extrabold">{order.canteen} <span className="text-slate-300">→</span> {order.destination}</h2>
        {activeOrders.length > 1 && <div className="mt-2 rounded-xl bg-purple-50 p-2.5 text-[11px] font-bold text-purple-900">Batched trip includes: {activeOrders.map((o) => `#${o.id} (${o.destination})`).join(' · ')}</div>}
        <div className="mt-4 grid grid-cols-2 gap-2"><div className="rounded-xl bg-orange-50 p-3"><div className="text-[9px] font-extrabold uppercase tracking-wider text-slate-500">Pickup</div><div className="mt-1 text-xs font-extrabold">{order.canteen}</div></div><div className="rounded-xl bg-emerald-50 p-3"><div className="text-[9px] font-extrabold uppercase tracking-wider text-slate-500">Drop-off</div><div className="mt-1 text-xs font-extrabold">{order.destination}</div></div></div>
        {order.status === 'PREPARING_AWAITING_RIDER' && <div className="mt-4 space-y-2 rounded-xl bg-blue-50 p-4"><div className="text-sm font-extrabold text-blue-900">{riderName} accepted your delivery &amp; is heading to canteen</div>{myRider?.status === 'AT_CANTEEN' ? <p className="text-xs font-semibold text-blue-800">You’re at the pickup. The canteen will hand the order over when prep is complete.</p> : <p className="text-xs font-semibold text-blue-800">Pickup in about {Math.max(1, Math.ceil(order.pickup_remaining_meters / 7.5 / 60))} min · {order.pickup_remaining_meters} m to canteen</p>}<div className="text-[10px] font-bold text-blue-700">Kitchen prep remaining: {Math.floor(order.prep_remaining_sec/60)}:{String(order.prep_remaining_sec%60).padStart(2,'0')}</div></div>}
        {order.status === 'OUT_FOR_DELIVERY' && <div className="mt-4 space-y-3 rounded-xl bg-emerald-50 p-4"><div><div className="text-sm font-extrabold text-emerald-900">Reaching {order.destination} in {order.travel_eta_sec > 30 ? `${mins(order.travel_eta_sec)} mins` : 'Arriving now'}</div><p className="mt-1 text-xs font-semibold text-emerald-800">{order.remaining_meters.toLocaleString()} m away · follow the orange road route.</p></div><div className="grid gap-2 sm:grid-cols-2"><button type="button" onClick={toggleGpsSharing} className={`rounded-xl px-3 py-3 text-xs font-extrabold ${gpsSharing ? 'bg-slate-800 text-white' : 'bg-swiggy-orange text-white hover:bg-orange-600'}`}>{gpsSharing ? 'Stop Live GPS' : 'Share Live GPS'}</button><button type="button" onClick={toggleSimulation} className={`rounded-xl px-3 py-3 text-xs font-extrabold ${simulating ? 'bg-slate-800 text-white' : 'border border-orange-200 bg-white text-swiggy-orange hover:bg-orange-50'}`}>{simulating ? 'Stop Simulation' : 'Simulate Campus Ride'}</button></div><p className="text-[10px] font-semibold text-emerald-800">{gpsSharing ? 'GPS sharing is active and visible to other tabs in this browser.' : simulating ? 'Indoor simulation streams route points every 2 seconds at 18 km/h.' : 'Share device GPS or simulate a ride to update maps in this browser.'}</p></div>}
        {order.status === 'ARRIVED_AT_HOSTEL' && <div className="mt-4 rounded-xl border border-orange-200 bg-orange-50 p-4"><div className="text-sm font-extrabold">You’ve arrived at {order.destination}</div><p className="mt-1 text-xs text-slate-600">Ask the student for their spoken 4-digit delivery code.</p><form onSubmit={(event) => { event.preventDefault(); void action('verify-otp', { otp }); }} className="mt-3 space-y-3"><label className="block text-xs font-extrabold">Student OTP<input value={otp} onChange={(event) => setOtp(event.target.value.replace(/\D/g, '').slice(0,4))} inputMode="numeric" pattern="[0-9]{4}" maxLength={4} required className="mt-2 w-full rounded-xl border border-orange-200 bg-white px-4 py-3 font-mono text-xl tracking-[.3em] outline-none focus:border-swiggy-orange" /></label><button disabled={busy || otp.length !== 4} className="w-full rounded-xl bg-swiggy-green py-3 text-xs font-extrabold text-white disabled:opacity-50">Verify OTP &amp; Complete Delivery</button></form><p className="mt-2 text-[10px] text-slate-500">The student’s code is hidden from this account.</p></div>}
        <div className="mt-4 border-t border-slate-100 pt-4 text-xs font-semibold text-slate-600">{order.items.map((item) => <div key={item.item_id} className="flex justify-between py-1"><span>{item.name} × {item.quantity}</span><span>₹{item.unit_price*item.quantity}</span></div>)}</div>
        <button disabled={busy} onClick={() => void dropDelivery()} className="mt-4 w-full rounded-xl border border-red-200 bg-red-50 py-2.5 text-xs font-extrabold text-red-700 hover:bg-red-100 disabled:opacity-50">Simulate Rider Drop / Breakdown</button>
      </section></aside></div>}
    {orders.some((item) => item.rider_id === session.rider_id && item.status === 'DELIVERED') && !order && <div className="mt-4 rounded-xl bg-emerald-50 p-4 text-sm font-extrabold text-emerald-800">🎉 Delivery complete. You’re available for the next request.</div>}
  </div>;
}
