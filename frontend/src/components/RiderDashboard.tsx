import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { along, length, lineString } from '@turf/turf';
import { api, getMyRiderStats, listOrderMessages, listReviewsApi, markRiderArrivedCanteen, markRiderArrivedDestination, sendOrderMessage, simulateRiderDrop } from '../api';
import { createCampusRouter } from '../campusRouting';
import { notifyBrowser, playNotificationChime, requestNotificationPermission } from '../notifications';
import type { CampusGeoJSON, LiveSnapshot, Order, OrderMessage, OrderReview, RiderLocationMessage, RiderStats, Session } from '../types';
import CampusCalendarWidget from './CampusCalendarWidget';
import LazyCampus3DMap from './LazyCampus3DMap';
import StaffPasswordBanner from './StaffPasswordBanner';
import { formatDurationSec, formatPrepClock } from './SwiggyBrand';
import ToastStack, { type ToastItem } from './ToastStack';
import { useVoiceCall } from './VoiceCall';

interface Props { session: Session; orders: Order[]; campus: CampusGeoJSON | null; live: LiveSnapshot | null; liveError: string; sendLocation: (message: RiderLocationMessage) => boolean; onRefresh: () => Promise<void> }
const active = new Set(['PREPARING_AWAITING_RIDER', 'RIDER_AT_CANTEEN', 'FOOD_RECEIVED', 'OUT_FOR_DELIVERY', 'ARRIVED_AT_HOSTEL']);

export default function RiderDashboard({ session, orders, campus, live, liveError, sendLocation, onRefresh }: Props) {
  const [otp, setOtp] = useState(''); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const [gpsSharing, setGpsSharing] = useState(false); const [simulating, setSimulating] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const { startCall, inCall } = useVoiceCall();
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [messages, setMessages] = useState<OrderMessage[]>([]);
  const [chatText, setChatText] = useState('');
  const [reviews, setReviews] = useState<OrderReview[]>([]);
  const [riderStats, setRiderStats] = useState<RiderStats | null>(null);
  const [historyDateFilter, setHistoryDateFilter] = useState('');
  const seenAssignmentsRef = useRef<Set<string>>(new Set());
  const gpsWatchRef = useRef<number | null>(null); const simulationTimerRef = useRef<number | null>(null);
  const activeOrders = orders.filter((item) => item.rider_id === session.rider_id && active.has(item.status));
  const order = activeOrders[0];

  useEffect(() => {
    for (const item of activeOrders) {
      if (!seenAssignmentsRef.current.has(item.id)) {
        seenAssignmentsRef.current.add(item.id);
        if (!item.rider_accepted) {
          if (soundEnabled) playNotificationChime('order');
          notifyBrowser('New Delivery Assignment', `#${item.id}: ${item.canteen} → ${item.destination}`);
          setToasts((prev) => [
            { id: `${item.id}-${Date.now()}`, title: `New request #${item.id}`, message: `${item.canteen} → ${item.destination}`, tone: 'warning' },
            ...prev.slice(0, 3),
          ]);
        }
      }
    }
  }, [activeOrders, soundEnabled]);
  const myRider = live?.riders.find((rider) => rider.id === session.rider_id);
  const riderName = session.name.split(' (')[0];

  useEffect(() => {
    if (session.rider_id) {
      listReviewsApi(session.token, { rider_id: session.rider_id }).then(setReviews).catch(() => {});
    }
  }, [session.token, session.rider_id]);

  const refreshStats = useCallback(async (dateOverride?: string) => {
    if (!session.rider_id) return;
    try {
      const next = await getMyRiderStats(session.token, dateOverride || undefined);
      setRiderStats(next);
    } catch {
      /* Keep current rider stats on transient failure. */
    }
  }, [session.token, session.rider_id]);

  useEffect(() => {
    void refreshStats(historyDateFilter);
  }, [refreshStats, historyDateFilter, orders]);

  useEffect(() => {
    if (!order?.id) {
      setMessages([]);
      return;
    }
    listOrderMessages(order.id, session.token).then(setMessages).catch(() => {});
  }, [order?.id, session.token, live?.timestamp]);

  async function replyToStudent(text: string) {
    if (!order || !text.trim()) return;
    try {
      const sent = await sendOrderMessage(order.id, session.token, text.trim());
      setMessages((prev) => [...prev, sent]);
      setChatText('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send chat message');
    }
  }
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
          lat: coords.latitude,
          lon: coords.longitude,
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
        lat: position[1],
        lon: position[0],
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
      const remainingKm = Math.max(0, totalKm - travelledKm);
      const speedKmh = travelledKm < 0.025 ? 11 : remainingKm < 0.04 ? 9 : 22;
      travelledKm = Math.min(totalKm, travelledKm + (speedKmh / 3600) * 1.2);
      if (!sendPoint(travelledKm)) return;
      if (travelledKm >= totalKm) stopSimulation();
    }, 1200);
    setSimulating(true);
  }

  async function action(path: string, body?: object) {
    if (!order) return;
    setBusy(true); setError('');
    try {
      await api(`/api/orders/${order.id}/${path}`, session.token, { method: 'POST', ...(body ? { body: JSON.stringify(body) } : {}) });
      await onRefresh();
      await refreshStats(historyDateFilter);
    }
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

  const liveSpeedKmh = Math.round(myRider?.speed_kmh ?? 0);
  const pickupEtaSec = order ? Math.ceil(order.pickup_remaining_meters / Math.max(3.0, (liveSpeedKmh / 3.6) * 1.5)) : 0;

  return (
    <div className="mx-auto max-w-[1280px] px-4 py-7 sm:px-6">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3 rounded-2xl bg-swiggy-ink p-6 text-white shadow-card">
        <div>
          <div className="text-[10px] font-extrabold uppercase tracking-[.16em] text-swiggy-orange">Swiggy Delivery Fleet · {session.rider_id ?? 'Rider'}</div>
          <h1 className="mt-1 font-display text-2xl font-extrabold">Ride safe, {riderName}.</h1>
          <p className="mt-1 text-sm text-slate-300">Live speed: <strong>{liveSpeedKmh} km/h</strong> · Road-snapped campus telemetry synced via WebSocket.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setSoundEnabled((v) => !v);
              void requestNotificationPermission();
            }}
            className="rounded-xl border border-white/20 bg-white/10 px-3 py-1.5 text-[11px] font-extrabold text-white hover:bg-white/20"
          >
            {soundEnabled ? '🔔 Alerts On' : '🔕 Alerts Muted'}
          </button>
          <span className={`rounded-full px-3.5 py-1.5 text-[11px] font-extrabold ${order ? 'bg-swiggy-orange text-white' : 'bg-swiggy-green text-white'}`}>
            {myRider?.status?.replaceAll('_', ' ') ?? 'AVAILABLE'}
          </span>
          {reviews.length > 0 && (
            <span className="rounded-full bg-white/15 px-3 py-1.5 text-[11px] font-extrabold text-amber-200">
              ★ {(reviews.reduce((s, r) => s + r.rider_rating, 0) / reviews.length).toFixed(1)} ({reviews.length})
            </span>
          )}
        </div>
      </div>

      {(error || liveError) && <div role="alert" className="mb-4 rounded-xl bg-red-50 p-3.5 text-xs font-semibold text-red-700">{error || liveError}</div>}
      <StaffPasswordBanner session={session} />

      {!order && (
        <div className="rounded-2xl border border-slate-200/80 bg-white p-8 text-center shadow-card">
          <div className="text-3xl">🛵</div>
          <h2 className="mt-2 font-display text-lg font-extrabold text-swiggy-ink">No delivery request yet</h2>
          <p className="mt-1 text-xs text-swiggy-slate">When a student completes payment, the assignment request will appear here.</p>
          <div className="mt-5 text-left"><LazyCampus3DMap token={session.token} campus={campus} live={live} orders={orders} onlyRiderId={session.rider_id} /></div>
        </div>
      )}

      {order && !order.rider_accepted && order.status === 'PREPARING_AWAITING_RIDER' && (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_390px]">
          <div className="rounded-2xl border-2 border-swiggy-orange bg-white p-6 shadow-lift">
            <div className="inline-flex rounded-full bg-orange-50 px-3 py-1 text-[10px] font-extrabold uppercase tracking-wider text-swiggy-orange">New Delivery Request</div>
            <h2 className="mt-3 font-display text-xl font-extrabold text-swiggy-ink">Accept delivery #{order.id}</h2>
            <div className="mt-5 grid gap-3 sm:grid-cols-2">
              <div className="rounded-xl bg-swiggy-surface p-4"><div className="text-[10px] font-extrabold uppercase tracking-wider text-swiggy-slate">Pickup</div><div className="mt-1 text-sm font-extrabold text-swiggy-ink">{order.canteen}</div></div>
              <div className="rounded-xl bg-swiggy-surface p-4"><div className="text-[10px] font-extrabold uppercase tracking-wider text-swiggy-slate">Drop-off</div><div className="mt-1 text-sm font-extrabold text-swiggy-ink">{order.destination}</div></div>
            </div>
            <div className="mt-4 grid grid-cols-2 gap-3">
              <div className="rounded-xl border border-slate-200 p-4"><div className="text-[10px] font-extrabold uppercase tracking-wider text-swiggy-slate">Delivery route</div><div className="mt-1 text-lg font-extrabold text-swiggy-ink">{order.road_distance_m.toLocaleString()} m</div></div>
              <div className="rounded-xl border border-slate-200 p-4"><div className="text-[10px] font-extrabold uppercase tracking-wider text-swiggy-slate">Prep remaining</div><div className="mt-1 text-lg font-extrabold text-swiggy-ink">{formatPrepClock(order.prep_remaining_sec)}</div></div>
            </div>
            <button disabled={busy} onClick={() => void action('rider-accept')} className="mt-5 w-full rounded-xl bg-swiggy-orange py-3.5 text-sm font-extrabold uppercase tracking-wider text-white shadow-sm hover:bg-[#e64800] disabled:opacity-60">
              {busy ? 'Accepting…' : 'Accept Order'}
            </button>
            <p className="mt-3 text-center text-[10px] text-swiggy-slate">Your road-snapped pickup navigation starts immediately after acceptance.</p>
          </div>
          <LazyCampus3DMap token={session.token} campus={campus} live={live} orders={orders} focusOrderId={order.id} onlyRiderId={session.rider_id} />
        </div>
      )}

      {order && order.rider_accepted && (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_390px]">
          <LazyCampus3DMap token={session.token} campus={campus} live={live} orders={orders} focusOrderId={order.id} onlyRiderId={session.rider_id} />
          <aside>
            <section className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-card">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-[10px] font-extrabold uppercase tracking-wider text-swiggy-orange">Delivery #{order.id}</div>
                {(activeOrders.length > 1 || (order.batch_size ?? 1) > 1) && (
                  <span className="rounded-full bg-purple-100 px-2.5 py-0.5 text-[10px] font-extrabold text-purple-800">BATCHED ({Math.max(activeOrders.length, order.batch_size ?? 1)} orders)</span>
                )}
              </div>
              <h2 className="mt-2 font-display text-lg font-extrabold text-swiggy-ink">{order.canteen} <span className="text-slate-300">→</span> {order.destination}</h2>
              {activeOrders.length > 1 && <div className="mt-2 rounded-xl bg-purple-50 p-2.5 text-[11px] font-bold text-purple-900">Batched trip includes: {activeOrders.map((o) => `#${o.id} (${o.destination})`).join(' · ')}</div>}
              <div className="mt-4 grid grid-cols-2 gap-2">
                <div className="rounded-xl bg-orange-50 p-3"><div className="text-[9px] font-extrabold uppercase tracking-wider text-swiggy-slate">Pickup</div><div className="mt-1 text-xs font-extrabold text-swiggy-ink">{order.canteen}</div></div>
                <div className="rounded-xl bg-emerald-50 p-3"><div className="text-[9px] font-extrabold uppercase tracking-wider text-swiggy-slate">Drop-off</div><div className="mt-1 text-xs font-extrabold text-swiggy-ink">{order.destination}</div></div>
              </div>
              {(order.status === 'PREPARING_AWAITING_RIDER' || order.status === 'RIDER_AT_CANTEEN') && (
                <div className="mt-4 space-y-2 rounded-xl bg-blue-50 p-4">
                  <div className="text-sm font-extrabold text-blue-900">
                    {riderName} {order.status === 'RIDER_AT_CANTEEN' ? 'is at the canteen (0 km/h)' : `heading to ${order.canteen} (${liveSpeedKmh} km/h)`}
                  </div>
                  {order.status === 'RIDER_AT_CANTEEN' ? (
                    <p className="text-xs font-semibold text-blue-800">You’re at the pickup. The canteen will hand the order over when prep completes.</p>
                  ) : (
                    <p className="text-xs font-semibold text-blue-800">
                      {order.pickup_remaining_meters.toLocaleString()} m to canteen · ETA {formatDurationSec(pickupEtaSec)} · Drop leg: {order.road_distance_m.toLocaleString()} m
                    </p>
                  )}
                  <div className="text-[10px] font-bold text-blue-700">Kitchen prep remaining: {formatPrepClock(order.prep_remaining_sec)}</div>
                  {order.status === 'PREPARING_AWAITING_RIDER' && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true); setError('');
                        try { await markRiderArrivedCanteen(session.token, order.id); await onRefresh(); }
                        catch (err) { setError(err instanceof Error ? err.message : 'Could not mark canteen arrival'); }
                        finally { setBusy(false); }
                      }}
                      className="mt-2 w-full rounded-xl bg-blue-700 px-3 py-2 text-xs font-extrabold text-white hover:bg-blue-800 disabled:opacity-50"
                    >
                      ✓ Mark Reached {order.canteen}
                    </button>
                  )}
                </div>
              )}
              {order.status === 'FOOD_RECEIVED' && <div className="mt-4 rounded-xl bg-emerald-50 p-4 text-sm font-extrabold text-emerald-900">Food received · starting {order.road_distance_m.toLocaleString()} m ride to {order.destination}</div>}
              {order.status === 'OUT_FOR_DELIVERY' && (
                <div className="mt-4 space-y-3 rounded-xl bg-emerald-50 p-4">
                  <div>
                    <div className="text-sm font-extrabold text-emerald-900">Reaching {order.destination} in {formatDurationSec(order.travel_eta_sec)}</div>
                    <p className="mt-1 text-xs font-semibold text-emerald-800">{order.remaining_meters.toLocaleString()} m away · {liveSpeedKmh} km/h · follow the orange road route.</p>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <button type="button" onClick={toggleGpsSharing} className={`rounded-xl px-3 py-3 text-xs font-extrabold ${gpsSharing ? 'bg-swiggy-ink text-white' : 'bg-swiggy-orange text-white hover:bg-[#e64800]'}`}>{gpsSharing ? 'Stop Live GPS' : 'Share Live GPS'}</button>
                    <button type="button" onClick={toggleSimulation} className={`rounded-xl px-3 py-3 text-xs font-extrabold ${simulating ? 'bg-swiggy-ink text-white' : 'border border-orange-200 bg-white text-swiggy-orange hover:bg-orange-50'}`}>{simulating ? 'Stop Simulation' : 'Simulate Campus Ride'}</button>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true); setError('');
                      try { await markRiderArrivedDestination(session.token, order.id); await onRefresh(); }
                      catch (err) { setError(err instanceof Error ? err.message : 'Could not mark arrival'); }
                      finally { setBusy(false); }
                    }}
                    className="w-full rounded-xl bg-swiggy-green px-3 py-2 text-xs font-extrabold text-white hover:bg-emerald-700 disabled:opacity-50"
                  >
                    ✓ Mark Arrived at {order.destination}
                  </button>
                  <p className="text-[10px] font-semibold text-emerald-800">{gpsSharing ? 'Device GPS active (snaps to campus route within 250 m; off-campus browsers should use Simulate Campus Ride).' : simulating ? 'Dynamic route simulation active (accelerates on straights, slows at turns & arrival).' : 'Share device GPS or simulate a campus ride to drive live scooty updates.'}</p>
                </div>
              )}
              {order.status === 'ARRIVED_AT_HOSTEL' && (
                <div className="mt-4 rounded-xl border border-orange-200 bg-orange-50 p-4">
                  <div className="text-sm font-extrabold text-swiggy-ink">You’ve arrived at {order.destination}</div>
                  <p className="mt-1 text-xs text-swiggy-charcoal">Ask the student for their 4-digit delivery OTP.</p>
                  <form onSubmit={(event) => { event.preventDefault(); void action('verify-otp', { otp }); }} className="mt-3 space-y-3">
                    <label className="block text-xs font-extrabold">Student OTP<input value={otp} onChange={(event) => setOtp(event.target.value.replace(/\D/g, '').slice(0, 4))} inputMode="numeric" pattern="[0-9]{4}" maxLength={4} required className="mt-2 w-full rounded-xl border border-orange-200 bg-white px-4 py-3 font-mono text-xl tracking-[.3em] outline-none focus:border-swiggy-orange" /></label>
                    <button disabled={busy || otp.length !== 4} className="w-full rounded-xl bg-swiggy-green py-3 text-xs font-extrabold text-white disabled:opacity-50">Verify OTP &amp; Complete Delivery</button>
                  </form>
                  <p className="mt-2 text-[10px] text-swiggy-slate">The student’s code is hidden from this account.</p>
                </div>
              )}
              <div className="mt-4 border-t border-slate-100 pt-4 text-xs font-semibold text-swiggy-charcoal">
                {order.items.map((item, idx) => <div key={`${item.item_id}-${idx}`} className="flex justify-between py-1"><span>{item.name}{item.variant_label ? ` (${item.variant_label})` : ''} × {item.quantity}</span><span>₹{item.unit_price * item.quantity}</span></div>)}
              </div>
              {(order.payment_mode === 'cod' && order.payment_status !== 'PAID') && (
                <div className="mt-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] font-extrabold text-amber-950">
                  💵 Collect ₹{order.total} Cash / UPI on handover
                </div>
              )}
              {(order.delivery_instructions || order.no_contact_delivery) && (
                <div className="mt-2 rounded-xl bg-slate-50 px-3 py-2 text-[11px] font-bold text-swiggy-charcoal">
                  {order.no_contact_delivery ? '📦 No-contact drop-off · ' : ''}{order.delivery_instructions ?? 'Drop safely at entrance'}
                </div>
              )}
              <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <div className="font-extrabold text-swiggy-ink">Student Chat (#{order.id})</div>
                  <button type="button" disabled={inCall} onClick={() => startCall(order.id, 'Student')} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-extrabold text-swiggy-ink hover:border-swiggy-orange disabled:opacity-50">
                    📞 Call student
                  </button>
                </div>
                {messages.length > 0 && (
                  <div className="mt-2 max-h-28 space-y-1 overflow-y-auto rounded-lg bg-white p-2 border border-slate-100">
                    {messages.map((m) => (
                      <div key={m.id} className="text-[11px]">
                        <strong className={m.sender_role === 'RIDER' ? 'text-swiggy-green' : 'text-swiggy-orange'}>{m.sender_name}:</strong> {m.body}
                      </div>
                    ))}
                  </div>
                )}
                <div className="mt-2 flex flex-wrap gap-1">
                  {['Reached hostel gate', 'Calling on arrival', '5 mins away'].map((q) => (
                    <button key={q} type="button" onClick={() => void replyToStudent(q)} className="rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-bold hover:border-swiggy-orange">
                      {q}
                    </button>
                  ))}
                </div>
                <div className="mt-2 flex gap-1.5">
                  <input
                    aria-label="Reply to student"
                    value={chatText}
                    onChange={(e) => setChatText(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && void replyToStudent(chatText)}
                    placeholder="Reply to student…"
                    className="flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-swiggy-orange"
                  />
                  <button type="button" onClick={() => void replyToStudent(chatText)} className="rounded-lg bg-swiggy-ink px-3 py-1.5 text-[11px] font-extrabold text-white">
                    Send
                  </button>
                </div>
              </div>
              <button disabled={busy} onClick={() => void dropDelivery()} className="mt-4 w-full rounded-xl border border-red-200 bg-red-50 py-2.5 text-xs font-extrabold text-red-700 hover:bg-red-100 disabled:opacity-50">
                Simulate Rider Drop / Breakdown
              </button>
            </section>
          </aside>
        </div>
      )}

      {orders.some((item) => item.rider_id === session.rider_id && item.status === 'DELIVERED') && !order && (
        <div className="mt-4 rounded-xl bg-emerald-50 p-4 text-sm font-extrabold text-swiggy-green">
          🎉 Delivery complete. You’re available for the next request.
        </div>
      )}

      {/* Persistent Rider End-of-Day Counter, Weekly/Monthly Milestone Badges & Delivery Log */}
      {riderStats && (
        <div className="mt-6 space-y-6">
          <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-card">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-[11px] font-extrabold uppercase tracking-[.16em] text-swiggy-orange">
                  End-of-Day Count &amp; Milestone Badges
                </div>
                <h2 className="font-display text-lg font-extrabold text-swiggy-ink">
                  Daily Quota: {riderStats.today_count} / {riderStats.daily_cap} orders delivered today
                </h2>
              </div>
              <span className={`rounded-full px-3.5 py-1.5 text-xs font-extrabold ${
                riderStats.remaining_today === 0 ? 'bg-red-100 text-red-700' : 'bg-emerald-50 text-emerald-700'
              }`}>
                {riderStats.remaining_today === 0
                  ? 'Daily 15-order limit reached'
                  : `${riderStats.remaining_today} deliveries remaining today`}
              </span>
            </div>

            <div className="mt-3 h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
              <div
                className={`h-full transition-all ${riderStats.remaining_today === 0 ? 'bg-red-500' : 'bg-swiggy-green'}`}
                style={{ width: `${Math.min(100, Math.round((riderStats.today_count / riderStats.daily_cap) * 100))}%` }}
              />
            </div>

            <div className="mt-4 grid gap-4 md:grid-cols-2">
              {riderStats.badges.map((badge) => {
                const pct = Math.min(100, Math.round((badge.current / badge.target) * 100));
                return (
                  <div
                    key={badge.id}
                    className={`rounded-2xl border p-4 ${
                      badge.unlocked
                        ? 'border-amber-300 bg-gradient-to-br from-amber-50 to-orange-50'
                        : 'border-slate-200 bg-slate-50/70'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-sm font-extrabold text-swiggy-ink">
                        {badge.unlocked ? '🏅' : '🎯'} {badge.title}
                      </div>
                      <span className={`rounded-full px-2.5 py-0.5 text-[10px] font-extrabold ${
                        badge.unlocked ? 'bg-amber-500 text-white' : 'bg-slate-200 text-slate-700'
                      }`}>
                        {badge.current} / {badge.target}
                      </span>
                    </div>
                    <p className="mt-1 text-xs font-semibold text-swiggy-slate">{badge.motivation}</p>
                    <div className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-white">
                      <div
                        className={`h-full transition-all ${badge.unlocked ? 'bg-amber-500' : 'bg-swiggy-orange'}`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-card">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-[11px] font-extrabold uppercase tracking-[.16em] text-swiggy-orange">
                  Database-Backed Rider Ledger ({riderStats.lifetime_count} lifetime)
                </div>
                <h2 className="font-display text-lg font-extrabold text-swiggy-ink">
                  Completed Deliveries Log
                </h2>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="date"
                  aria-label="Filter delivery history by date"
                  value={historyDateFilter}
                  onChange={(e) => setHistoryDateFilter(e.target.value)}
                  className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-bold text-swiggy-ink outline-none focus:border-swiggy-orange"
                />
                {historyDateFilter && (
                  <button
                    type="button"
                    onClick={() => setHistoryDateFilter('')}
                    className="rounded-xl bg-slate-100 px-2.5 py-1.5 text-xs font-bold text-swiggy-charcoal"
                  >
                    All Dates
                  </button>
                )}
              </div>
            </div>

            {riderStats.history.filter((h) => !historyDateFilter || h.delivered_date === historyDateFilter).length === 0 ? (
              <p className="py-6 text-center text-xs font-semibold text-swiggy-slate">
                No completed deliveries recorded for this filter yet. Every completed OTP handover saves permanently to PostgreSQL.
              </p>
            ) : (
              <div className="mt-4 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 text-[10px] uppercase tracking-wider text-swiggy-slate">
                    <tr>
                      <th className="py-2 pr-3">Order</th>
                      <th className="py-2 pr-3">Pickup → Delivered To</th>
                      <th className="py-2 pr-3">Items</th>
                      <th className="py-2 pr-3">Total (Tip)</th>
                      <th className="py-2">Delivered At</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {riderStats.history
                      .filter((h) => !historyDateFilter || h.delivered_date === historyDateFilter)
                      .map((item) => (
                        <tr key={item.order_id}>
                          <td className="py-2.5 pr-3 font-mono font-bold text-swiggy-ink">#{item.order_id}</td>
                          <td className="py-2.5 pr-3 font-semibold text-swiggy-ink">
                            {item.canteen} → <span className="text-swiggy-green">{item.destination}</span>
                          </td>
                          <td className="py-2.5 pr-3 text-swiggy-slate">{item.items_summary}</td>
                          <td className="py-2.5 pr-3 font-bold">
                            ₹{item.grand_total}{item.rider_tip > 0 ? ` (+₹${item.rider_tip})` : ''}
                          </td>
                          <td className="py-2.5 text-swiggy-slate">
                            {new Date(item.delivered_at).toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short' })}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <CampusCalendarWidget
            token={session.token}
            title="Rider Order & Delivery Calendar"
            ordersSignal={orders.length}
          />
        </div>
      )}
      <ToastStack items={toasts} onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))} />
    </div>
  );
}
