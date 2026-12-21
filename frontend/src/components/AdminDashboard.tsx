import { useCallback, useEffect, useState } from 'react';
import {
  api,
  autoAssignDispatch,
  getAdminStats,
  getDispatchState,
  getRiderStats,
  listSupportTickets,
  manualAssignDispatch,
  markOrderReady,
  resolveSupportTicket,
  restoreDispatchRider,
  scaleAdminUsers,
  simulatePeakBurst,
  simulateRiderDrop,
} from '../api';
import type { AdminStats, CampusGeoJSON, CancelReason, DispatchState, LiveSnapshot, Order, RiderStats, Session, SupportTicket } from '../types';
import CampusCalendarWidget from './CampusCalendarWidget';
import LazyCampus3DMap from './LazyCampus3DMap';
import StaffPasswordBanner from './StaffPasswordBanner';

interface Props { session: Session; orders: Order[]; campus: CampusGeoJSON | null; live: LiveSnapshot | null; onRefresh: () => Promise<void> }
const reasons: CancelReason[] = ['Food Over', 'Bad Weather - Cannot Deliver', 'Delivery Partner Unavailable'];

const eventTone: Record<string, string> = {
  OrderCreated: 'bg-slate-100 text-slate-700',
  PrepStarted: 'bg-blue-100 text-blue-800',
  JITHold: 'bg-amber-100 text-amber-900',
  BipartiteMatched: 'bg-purple-100 text-purple-800',
  RiderAssigned: 'bg-emerald-100 text-emerald-800',
  RiderCancelled: 'bg-red-100 text-red-800',
  CompensatingReassign: 'bg-orange-100 text-orange-900',
  Delivered: 'bg-emerald-200 text-emerald-950',
};

export default function AdminDashboard({ session, orders, campus, live, onRefresh }: Props) {
  const [reasonById, setReasonById] = useState<Record<string, CancelReason>>({});
  const [manualRiderById, setManualRiderById] = useState<Record<string, string>>({});
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [dispatch, setDispatch] = useState<DispatchState | null>(null);
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [ticketRefundById, setTicketRefundById] = useState<Record<string, string>>({});
  const [ticketNoteById, setTicketNoteById] = useState<Record<string, string>>({});
  const [forceJit, setForceJit] = useState(false);
  const [logOpen, setLogOpen] = useState(true);
  const [focusedRiderId, setFocusedRiderId] = useState<string | null>(null);
  const [inspectedRiderStats, setInspectedRiderStats] = useState<RiderStats | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState('');

  const refreshDispatch = useCallback(async () => {
    try {
      const [st, ds, tkts] = await Promise.all([
        getAdminStats(session.token),
        getDispatchState(session.token),
        listSupportTickets(session.token),
      ]);
      setStats(st);
      setDispatch(ds);
      setTickets(tkts);
    } catch {
      /* Ignore transient refresh failures during rapid polling. */
    }
  }, [session.token]);

  useEffect(() => {
    void refreshDispatch();
  }, [refreshDispatch, orders.length, live?.timestamp]);

  async function cancel(order: Order) {
    setBusyId(order.id); setError(''); setNotice('');
    try {
      await api(`/api/orders/${order.id}/cancel`, session.token, {
        method: 'POST',
        body: JSON.stringify({ reason: reasonById[order.id] ?? reasons[0] }),
      });
      await Promise.all([onRefresh(), refreshDispatch()]);
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not cancel order'); }
    finally { setBusyId(''); }
  }

  async function updateOrder(order: Order, action: 'accept' | 'ready') {
    setBusyId(order.id); setError(''); setNotice('');
    try {
      if (action === 'ready') {
        await markOrderReady(session.token, order.id);
      } else {
        await api(`/api/orders/${order.id}/accept`, session.token, { method: 'POST' });
      }
      await Promise.all([onRefresh(), refreshDispatch()]);
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not update order'); }
    finally { setBusyId(''); }
  }

  async function handleScale(target: number) {
    setBusyId('scale'); setError(''); setNotice('');
    try {
      const updated = await scaleAdminUsers(session.token, target);
      setStats(updated);
      setNotice(`Scaled student pool to ${updated.students.toLocaleString()} students (${updated.total_users.toLocaleString()} total users).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not scale users');
    } finally {
      setBusyId('');
    }
  }

  async function handleAutoAssign() {
    setBusyId('auto'); setError(''); setNotice('');
    try {
      const res = await autoAssignDispatch(session.token, forceJit);
      await Promise.all([onRefresh(), refreshDispatch()]);
      setNotice(
        res.assigned_count
          ? `Bipartite Matcher assigned ${res.assigned_count} order(s): ${res.assigned_order_ids.join(', ')}`
          : 'No Ready-for-Dispatch unassigned orders found (enable "Include JIT Hold" or mark orders Ready).',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Auto-assign failed');
    } finally {
      setBusyId('');
    }
  }

  async function handleManualAssign(orderId: string) {
    const riderId = manualRiderById[orderId] ?? 'RIDER-01';
    setBusyId(orderId); setError(''); setNotice('');
    try {
      await manualAssignDispatch(session.token, orderId, riderId);
      await Promise.all([onRefresh(), refreshDispatch()]);
      setNotice(`Manually assigned ${riderId} to order #${orderId}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Manual assign failed');
    } finally {
      setBusyId('');
    }
  }

  async function handleSimulateDrop(orderId: string) {
    setBusyId(orderId); setError(''); setNotice('');
    try {
      const res = await simulateRiderDrop(session.token, orderId, 'Simulated breakdown / drop');
      await Promise.all([onRefresh(), refreshDispatch()]);
      setNotice(
        `SAGA recovery: ${res.dropped_rider_id} dropped -> reassigned ${res.reassigned_order_ids.join(', ') || 'none available'}`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Rider drop simulation failed');
    } finally {
      setBusyId('');
    }
  }

  async function handleRestoreRider(riderId: string) {
    setBusyId(riderId); setError(''); setNotice('');
    try {
      await restoreDispatchRider(session.token, riderId);
      await refreshDispatch();
      setNotice(`${riderId} restored to active dispatch fleet.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not restore rider');
    } finally {
      setBusyId('');
    }
  }

  async function handleResolveTicket(ticketId: string) {
    setBusyId(ticketId); setError(''); setNotice('');
    try {
      const refund = Math.max(0, Number(ticketRefundById[ticketId] ?? '0') || 0);
      const note = (ticketNoteById[ticketId] ?? 'Resolved by Campus Ops').trim();
      const updated = await resolveSupportTicket(session.token, ticketId, {
        status: 'RESOLVED',
        resolution_note: note,
        refund_amount: refund,
      });
      setTickets((prev) => prev.map((t) => (t.id === ticketId ? updated : t)));
      setNotice(`Resolved support ticket #${ticketId}${updated.refund_credited > 0 ? ` (+₹${updated.refund_credited} wallet credit)` : ''}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not resolve ticket');
    } finally {
      setBusyId('');
    }
  }

  async function handleSimulateBurst() {
    setBusyId('burst'); setError(''); setNotice('');
    try {
      const res = await simulatePeakBurst(session.token);
      await Promise.all([onRefresh(), refreshDispatch()]);
      setNotice(`Spawned 3 ready orders (${res.created_order_ids.join(', ')}). Click "Auto-Assign Optimal Riders" to run Bipartite Matching + Batching!`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not spawn peak orders');
    } finally {
      setBusyId('');
    }
  }

  const util = dispatch?.utilization;
  const costMatrix = dispatch?.cost_matrix ?? [];

  return (
    <div className="mx-auto max-w-[1400px] space-y-6 px-4 py-7 sm:px-6">
      <div className="flex flex-wrap items-end justify-between gap-4 rounded-2xl bg-swiggy-ink p-6 text-white shadow-card">
        <div>
          <div className="text-[10px] font-extrabold uppercase tracking-[.16em] text-swiggy-orange">Swiggy Ops · load-balanced dispatch</div>
          <h1 className="mt-1 font-display text-2xl font-extrabold">Campus operations</h1>
          <p className="mt-1 text-sm text-slate-300">5 fixed campus riders, JIT dispatch hold, minimum-cost bipartite matching, batching, and SAGA fault recovery.</p>
        </div>
        {stats && (
          <div className="flex flex-wrap items-center gap-2">
            <div className={`rounded-xl px-3.5 py-2 text-xs font-extrabold ${stats.connected ? 'bg-swiggy-green text-white' : 'bg-amber-400 text-swiggy-ink'}`}>
              DB: {stats.connected ? 'PostgreSQL Connected' : 'In-Memory Fallback'} · {stats.total_users.toLocaleString()} users
            </div>
            {[1200, 5000, 9000].map((target) => (
              <button
                key={target}
                disabled={busyId === 'scale' || stats.students >= target}
                onClick={() => void handleScale(target)}
                className="rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-xs font-extrabold text-white hover:bg-white/20 disabled:opacity-45"
              >
                Scale {target.toLocaleString()}
              </button>
            ))}
          </div>
        )}
      </div>

      {util && (
        <div className={`rounded-2xl border p-4 ${util.peak_surge_active ? 'border-amber-300 bg-amber-50' : 'border-slate-200 bg-white shadow-card'}`}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-extrabold uppercase tracking-wider text-slate-700">Fleet Utilization</span>
                <span className={`rounded-full px-2.5 py-0.5 text-[10px] font-extrabold ${util.peak_surge_active ? 'bg-amber-200 text-amber-950' : 'bg-emerald-100 text-emerald-800'}`}>
                  {util.utilization_pct}% ({util.active_orders}/{util.total_capacity} capacity)
                </span>
                {util.peak_surge_active && (
                  <span className="rounded-full bg-red-100 px-2.5 py-0.5 text-[10px] font-extrabold text-red-800">
                    PEAK-HOUR SURGE ACTIVE (&gt;= {util.surge_threshold_pct}%) — Load Shedding Slots Shown to Students
                  </span>
                )}
              </div>
              <div className="mt-2 h-2.5 w-full max-w-xl overflow-hidden rounded-full bg-slate-100">
                <div
                  className={`h-full transition-all ${util.peak_surge_active ? 'bg-amber-500' : 'bg-swiggy-green'}`}
                  style={{ width: `${Math.min(100, util.utilization_pct)}%` }}
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-[11px] font-bold text-slate-700">
                <input type="checkbox" checked={forceJit} onChange={(e) => setForceJit(e.target.checked)} />
                Include JIT Hold orders
              </label>
              <button
                disabled={busyId === 'burst'}
                onClick={() => void handleSimulateBurst()}
                className="rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs font-extrabold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
              >
                {busyId === 'burst' ? 'Spawning…' : 'Spawn Peak Test Orders (+3)'}
              </button>
              <button
                disabled={busyId === 'auto'}
                onClick={() => void handleAutoAssign()}
                className="rounded-xl bg-swiggy-orange px-4 py-2.5 text-xs font-extrabold text-white shadow-sm hover:bg-orange-600 disabled:opacity-50"
              >
                {busyId === 'auto' ? 'Matching…' : 'Auto-Assign Optimal Riders (Bipartite Match)'}
              </button>
            </div>
          </div>
        </div>
      )}

      {notice && <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-bold text-emerald-900">{notice}</div>}
      {error && <div role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-xs font-semibold text-red-700">{error}</div>}
      <StaffPasswordBanner session={session} />

      {stats && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <div className="rounded-2xl border border-slate-100 bg-white p-4 shadow-card"><div className="text-[10px] font-extrabold uppercase text-slate-400">Total Users</div><div className="mt-1 text-xl font-extrabold">{stats.total_users.toLocaleString()}</div></div>
          <div className="rounded-2xl border border-slate-100 bg-white p-4 shadow-card"><div className="text-[10px] font-extrabold uppercase text-slate-400">Students</div><div className="mt-1 text-xl font-extrabold">{stats.students.toLocaleString()}</div></div>
          <div className="rounded-2xl border border-slate-100 bg-white p-4 shadow-card"><div className="text-[10px] font-extrabold uppercase text-slate-400">Dispatch Riders</div><div className="mt-1 text-xl font-extrabold">{dispatch?.riders.length ?? 5}</div></div>
          <div className="rounded-2xl border border-slate-100 bg-white p-4 shadow-card"><div className="text-[10px] font-extrabold uppercase text-slate-400">Total Orders</div><div className="mt-1 text-xl font-extrabold">{stats.total_orders.toLocaleString()}</div></div>
          <div className="rounded-2xl border border-slate-100 bg-white p-4 shadow-card"><div className="text-[10px] font-extrabold uppercase text-slate-400">Active Orders</div><div className="mt-1 text-xl font-extrabold text-swiggy-orange">{stats.active_orders}</div></div>
          <div className="rounded-2xl border border-slate-100 bg-white p-4 shadow-card"><div className="text-[10px] font-extrabold uppercase text-slate-400">Paid Orders</div><div className="mt-1 text-xl font-extrabold text-emerald-700">{stats.paid_orders}</div></div>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-5">
        {(dispatch?.riders ?? []).map((dr) => {
          const liveRider = live?.riders.find((item) => item.id === dr.id);
          const isFocused = focusedRiderId === dr.id;
          const cap = dr.daily_cap ?? dispatch?.daily_cap ?? 15;
          const unlocked = (dr.badges ?? []).filter((b) => b.unlocked);
          return (
            <div
              key={dr.id}
              onClick={() => {
                const next = isFocused ? null : dr.id;
                setFocusedRiderId(next);
                if (next) {
                  void getRiderStats(session.token, next).then(setInspectedRiderStats).catch(() => {});
                } else {
                  setInspectedRiderStats(null);
                }
              }}
              className={`cursor-pointer rounded-2xl border p-4 shadow-card transition ${
                isFocused
                  ? 'border-swiggy-orange ring-2 ring-swiggy-orange/40 bg-orange-50/40'
                  : dr.available
                    ? 'border-slate-100 bg-white hover:border-orange-200'
                    : 'border-red-200 bg-red-50/70'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-extrabold">🛵 {dr.name} ({dr.id})</span>
                <span className={`h-2.5 w-2.5 rounded-full ${!dr.available ? 'bg-red-600' : dr.active_orders.length ? 'bg-swiggy-orange' : 'bg-emerald-500'}`} />
              </div>
              <div className="mt-2 text-[10px] font-bold uppercase text-slate-600">
                {dr.available ? (liveRider?.status?.replaceAll('_', ' ') ?? 'AVAILABLE') : 'DROPPED / UNAVAILABLE'}
              </div>
              <div className="mt-1 text-[10px] text-slate-500">
                Batch: <strong>{dr.active_orders.length}/2</strong> · Today: <strong>{dr.completed_deliveries_today}/{cap}</strong>
              </div>
              <div className="mt-0.5 text-[10px] text-slate-500">
                Week: <strong>{dr.week_count ?? 0}/100</strong> · Month: <strong>{dr.month_count ?? 0}/300</strong>
              </div>
              {unlocked.length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {unlocked.map((b) => (
                    <span key={b.id} className="rounded-full bg-amber-100 px-2 py-0.5 text-[9px] font-extrabold text-amber-800">
                      🏅 {b.title}
                    </span>
                  ))}
                </div>
              )}
              <div className="mt-1 font-mono text-[9px] text-slate-400">
                Grid: ({Math.round(dr.coord[0])}, {Math.round(dr.coord[1])})m
              </div>
              {!dr.available && (
                <button
                  disabled={busyId === dr.id}
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleRestoreRider(dr.id);
                  }}
                  className="mt-2 w-full rounded-lg bg-emerald-700 px-2 py-1.5 text-[10px] font-extrabold text-white hover:bg-emerald-800"
                >
                  Restore Rider
                </button>
              )}
            </div>
          );
        })}
      </div>

      <section className="rounded-2xl border border-slate-100 bg-white p-4 shadow-card">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-extrabold text-swiggy-ink">
              Live Fleet Telemetry {focusedRiderId ? `· Isolated View: ${focusedRiderId}` : '· All Campus Riders'}
            </h2>
            <p className="text-[11px] text-slate-500">
              Select any rider to focus the live map exclusively on them (hides all other riders).
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => { setFocusedRiderId(null); setInspectedRiderStats(null); }}
              className={`rounded-lg px-2.5 py-1 text-[11px] font-extrabold ${
                focusedRiderId === null ? 'bg-swiggy-ink text-white' : 'border border-slate-200 bg-white text-slate-700'
              }`}
            >
              All Riders
            </button>
            {(dispatch?.riders ?? []).map((dr) => (
              <button
                key={dr.id}
                type="button"
                onClick={() => {
                  setFocusedRiderId(dr.id);
                  void getRiderStats(session.token, dr.id).then(setInspectedRiderStats).catch(() => {});
                }}
                className={`rounded-lg px-2.5 py-1 text-[11px] font-extrabold ${
                  focusedRiderId === dr.id ? 'bg-swiggy-orange text-white' : 'border border-slate-200 bg-white text-slate-700 hover:border-swiggy-orange'
                }`}
              >
                {dr.name}
              </button>
            ))}
          </div>
        </div>
        <LazyCampus3DMap
          token={session.token}
          campus={campus}
          live={live}
          orders={orders}
          onlyRiderId={focusedRiderId}
        />
        {inspectedRiderStats && (
          <div className="mt-4 rounded-xl border border-orange-200 bg-orange-50/40 p-3.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <strong className="text-swiggy-ink">
                {inspectedRiderStats.rider_name} ({inspectedRiderStats.rider_id}) · Recent Deliveries ({inspectedRiderStats.today_count}/{inspectedRiderStats.daily_cap} today · {inspectedRiderStats.week_count} 7d · {inspectedRiderStats.month_count} 30d)
              </strong>
              <button
                type="button"
                onClick={() => { setFocusedRiderId(null); setInspectedRiderStats(null); }}
                className="text-[11px] font-extrabold text-swiggy-orange hover:underline"
              >
                Show All Riders
              </button>
            </div>
            {inspectedRiderStats.history.length > 0 ? (
              <div className="mt-2 flex flex-wrap gap-2">
                {inspectedRiderStats.history.slice(0, 6).map((h) => (
                  <span key={h.order_id} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold">
                    #{h.order_id}: {h.canteen} → {h.destination} (₹{h.grand_total})
                  </span>
                ))}
              </div>
            ) : (
              <p className="mt-1 text-[11px] text-slate-500">No completed deliveries logged yet for this rider.</p>
            )}
          </div>
        )}
      </section>

      <CampusCalendarWidget
        token={session.token}
        title="Campus-Wide Order Calendar & Schedule"
        ordersSignal={orders.length}
      />

      <section className="rounded-2xl border border-slate-100 bg-white p-5 shadow-card">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-extrabold">Dispatch Cost Matrix &amp; Decision Inspector</h2>
            {dispatch && (
              <p className="mt-0.5 text-[11px] text-slate-500">
                Formula: <code className="rounded bg-slate-100 px-1.5 py-0.5">Cost(r, o) = {dispatch.weights.w1_first_mile}·FirstMile + {dispatch.weights.w2_active_load}·ActiveLoad + {dispatch.weights.w3_fatigue}·CompletedToday - {dispatch.weights.w4_wait_time}·OrderWait - BatchBonus</code>
              </p>
            )}
          </div>
          <span className="text-xs font-bold text-slate-500">{costMatrix.length} candidate edges</span>
        </div>
        {costMatrix.length > 0 ? (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-[10px] uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="py-2 pr-3">Rider</th>
                  <th className="py-2 pr-3">Order(s)</th>
                  <th className="py-2 pr-3">Route</th>
                  <th className="py-2 pr-3">First Mile</th>
                  <th className="py-2 pr-3">Load</th>
                  <th className="py-2 pr-3">Fatigue</th>
                  <th className="py-2 pr-3">Wait</th>
                  <th className="py-2 pr-3">Total Cost</th>
                  <th className="py-2">Decision</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {costMatrix.map((row, idx) => (
                  <tr key={`${row.rider_id}-${row.order_ids.join('-')}-${idx}`} className={row.chosen ? 'bg-emerald-50/90 font-semibold' : ''}>
                    <td className="py-2 pr-3 font-bold">{row.rider_name} ({row.rider_id})</td>
                    <td className="py-2 pr-3 font-mono text-[11px]">{row.order_ids.map((id) => `#${id}`).join(' + ')}</td>
                    <td className="py-2 pr-3">{row.canteen} → {row.destinations.join(' & ')}</td>
                    <td className="py-2 pr-3">{row.first_mile_min}m</td>
                    <td className="py-2 pr-3">{row.active_order_load}</td>
                    <td className="py-2 pr-3">{row.completed_deliveries_today}</td>
                    <td className="py-2 pr-3">{row.order_wait_min}m</td>
                    <td className="py-2 pr-3 font-mono font-extrabold">{row.total_cost}</td>
                    <td className="py-2">
                      {row.chosen ? (
                        <span className="rounded-full bg-emerald-600 px-2.5 py-0.5 text-[10px] font-extrabold text-white">CHOSEN · {row.reason}</span>
                      ) : (
                        <span className="text-[11px] text-slate-500">{row.reason}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="mt-3 text-xs text-slate-400">Run "Auto-Assign Optimal Riders (Bipartite Match)" or "Simulate Rider Drop" to inspect live cost calculations.</p>
        )}
      </section>

      <section>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-lg font-extrabold">All campus orders</h2>
          <span className="text-xs font-semibold text-slate-500">{orders.length} total</span>
        </div>
        <div className="grid gap-3">
          {orders.map((order) => {
            const jit = dispatch?.orders_jit[order.id];
            const isAssignedActive = Boolean(order.rider_id) && !['DELIVERED', 'CANCELLED'].includes(order.status);
            return (
              <article key={order.id} className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-100 bg-white p-4 shadow-card">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-extrabold">#{order.id} · {order.canteen} → {order.destination}</span>
                    {(order.batch_size ?? 1) > 1 && (
                      <span className="rounded-full bg-purple-100 px-2.5 py-0.5 text-[10px] font-extrabold text-purple-800">
                        BATCHED ({order.batch_size} orders)
                      </span>
                    )}
                    {order.is_preorder && order.preorder_slot && (
                      <span className="rounded-full bg-indigo-100 px-2.5 py-0.5 text-[10px] font-extrabold text-indigo-800">
                        PREORDER · {order.preorder_slot}
                      </span>
                    )}
                    {(jit?.jit_badge || order.jit_state) && !['DELIVERED', 'CANCELLED'].includes(order.status) && (
                      <span className={`rounded-full px-2.5 py-0.5 text-[10px] font-extrabold ${(jit?.ready_for_dispatch ?? order.jit_hold_min === 0) ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-900'}`}>
                        {jit?.jit_badge ?? order.jit_state}
                      </span>
                    )}
                  </div>
                  <div className="mt-1 text-[10px] font-semibold text-slate-500">
                    {order.student} · {order.rider_name ? `${order.rider_name} (${order.rider_id})` : 'Unassigned rider'} · ₹{order.total} · {order.payment_status}
                    {order.delivery_slot ? ` · Slot: ${order.delivery_slot}` : ''}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-full bg-slate-100 px-2.5 py-1 text-[9px] font-extrabold">{order.status.replaceAll('_', ' ')}</span>
                  {order.status === 'PLACED' && (
                    <button disabled={busyId === order.id} onClick={() => void updateOrder(order, 'accept')} className="rounded-lg bg-swiggy-green px-3 py-2 text-[10px] font-extrabold text-white">Confirm food available</button>
                  )}
                  {(order.status === 'PREPARING' || (order.status === 'PREPARING_AWAITING_RIDER' && !order.ready_for_pickup)) && (
                    <button disabled={busyId === order.id} onClick={() => void updateOrder(order, 'ready')} className="rounded-lg bg-swiggy-orange px-3 py-2 text-[10px] font-extrabold text-white">Mark ready for pickup</button>
                  )}
                  {!order.rider_id && order.payment_status === 'PAID' && !['DELIVERED', 'CANCELLED'].includes(order.status) && (
                    <>
                      <select
                        aria-label={`Manual rider for ${order.id}`}
                        value={manualRiderById[order.id] ?? 'RIDER-01'}
                        onChange={(e) => setManualRiderById((v) => ({ ...v, [order.id]: e.target.value }))}
                        className="rounded-lg border border-slate-200 px-2 py-2 text-[10px] font-bold"
                      >
                        {(dispatch?.riders ?? []).filter((r) => r.available).map((r) => (
                          <option key={r.id} value={r.id}>{r.name} ({r.id})</option>
                        ))}
                      </select>
                      <button disabled={busyId === order.id} onClick={() => void handleManualAssign(order.id)} className="rounded-lg border border-slate-200 px-3 py-2 text-[10px] font-extrabold text-slate-700 hover:bg-slate-50">
                        Manual Assign
                      </button>
                    </>
                  )}
                  {isAssignedActive && (
                    <button
                      disabled={busyId === order.id}
                      onClick={() => void handleSimulateDrop(order.id)}
                      className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[10px] font-extrabold text-red-700 hover:bg-red-100"
                    >
                      Simulate Rider Drop / Breakdown
                    </button>
                  )}
                  {['PLACED', 'AVAILABLE_PENDING_PAYMENT', 'PREPARING'].includes(order.status) && (
                    <>
                      <select aria-label={`Cancel reason for ${order.id}`} value={reasonById[order.id] ?? reasons[0]} onChange={(event) => setReasonById((value) => ({ ...value, [order.id]: event.target.value as CancelReason }))} className="rounded-lg border border-slate-200 px-2 py-2 text-[10px]">{reasons.map((reason) => <option key={reason}>{reason}</option>)}</select>
                      <button disabled={busyId === order.id} onClick={() => void cancel(order)} className="rounded-lg border border-red-200 px-3 py-2 text-[10px] font-extrabold text-red-700">Cancel</button>
                    </>
                  )}
                </div>
              </article>
            );
          })}
          {!orders.length && <p className="rounded-xl bg-white p-8 text-center text-xs text-slate-500">No orders have been placed.</p>}
        </div>
      </section>

      <CampusCalendarWidget
        token={session.token}
        title="Campus-Wide Order Calendar & Schedule"
        ordersSignal={orders.length}
      />

      <section className="rounded-2xl border border-slate-100 bg-white p-5 shadow-card">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-extrabold">Student Support Tickets &amp; Wallet Refunds</h2>
            <p className="mt-0.5 text-[11px] text-slate-500">Review missing-item/delay reports and issue instant Campus Wallet credits</p>
          </div>
          <span className="rounded-full bg-orange-50 px-3 py-1 text-xs font-extrabold text-swiggy-orange">
            {tickets.filter((t) => t.status !== 'RESOLVED').length} Open
          </span>
        </div>
        <div className="mt-4 space-y-3">
          {tickets.map((t) => (
            <div key={t.id} className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-extrabold text-swiggy-ink">
                  #{t.id} · {t.student} · {t.category.replaceAll('_', ' ')}{t.order_id ? ` · Order #${t.order_id}` : ''}
                </span>
                <span className={`rounded-full px-2.5 py-0.5 text-[10px] font-extrabold ${
                  t.status === 'RESOLVED' ? 'bg-emerald-100 text-swiggy-green' : 'bg-amber-100 text-amber-900'
                }`}>
                  {t.status}
                </span>
              </div>
              <p className="mt-1 text-slate-700">{t.message}</p>
              {t.status === 'RESOLVED' ? (
                <div className="mt-2 font-bold text-emerald-700">
                  ✓ {t.resolution_note}{t.refund_credited > 0 ? ` · Credited ₹${t.refund_credited}` : ''}
                </div>
              ) : (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <input
                    value={ticketNoteById[t.id] ?? ''}
                    onChange={(e) => setTicketNoteById((prev) => ({ ...prev, [t.id]: e.target.value }))}
                    placeholder="Resolution note…"
                    className="flex-1 min-w-[180px] rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                  />
                  <input
                    type="number"
                    min={0}
                    max={2000}
                    value={ticketRefundById[t.id] ?? '0'}
                    onChange={(e) => setTicketRefundById((prev) => ({ ...prev, [t.id]: e.target.value }))}
                    placeholder="Refund ₹"
                    className="w-24 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                  />
                  <button
                    type="button"
                    disabled={busyId === t.id}
                    onClick={() => void handleResolveTicket(t.id)}
                    className="rounded-lg bg-swiggy-green px-3.5 py-1.5 text-[11px] font-extrabold text-white hover:bg-emerald-700 disabled:opacity-60"
                  >
                    Resolve &amp; Credit
                  </button>
                </div>
              )}
            </div>
          ))}
          {!tickets.length && <p className="text-xs text-slate-400">No support tickets raised yet.</p>}
        </div>
      </section>

      <CampusCalendarWidget
        token={session.token}
        title="Campus-Wide Order Calendar & Schedule"
        ordersSignal={orders.length}
      />

      <section className="rounded-2xl border border-slate-100 bg-white p-5 shadow-card">
        <button
          type="button"
          onClick={() => setLogOpen((open) => !open)}
          className="flex w-full items-center justify-between text-left"
        >
          <div>
            <h2 className="text-base font-extrabold">Live Dispatch Event Log (SAGA &amp; Matching Stream)</h2>
            <p className="mt-0.5 text-[11px] text-slate-500">OrderCreated · PrepStarted · JITHold · BipartiteMatched · RiderAssigned · RiderCancelled · CompensatingReassign · Delivered</p>
          </div>
          <span className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-extrabold text-slate-600">
            {logOpen ? 'Hide' : 'Show'} ({dispatch?.event_log.length ?? 0})
          </span>
        </button>
        {logOpen && (
          <div className="mt-4 max-h-72 space-y-2 overflow-y-auto pr-1">
            {(dispatch?.event_log ?? []).map((evt) => (
              <div key={evt.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[10px] text-slate-400">{evt.timestamp}</span>
                  <span className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold ${eventTone[evt.type] ?? 'bg-slate-200 text-slate-700'}`}>{evt.type}</span>
                  <span className="font-semibold text-slate-700">{evt.message}</span>
                </div>
                <span className="font-mono text-[10px] text-slate-400">{evt.id}</span>
              </div>
            ))}
            {!(dispatch?.event_log.length) && <p className="py-4 text-center text-xs text-slate-400">Events appear here as orders are placed, held for JIT, matched, or recovered.</p>}
          </div>
        )}
      </section>
    </div>
  );
}
