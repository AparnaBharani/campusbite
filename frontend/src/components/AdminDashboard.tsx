import { useEffect, useState } from 'react';
import { api, getAdminStats, scaleAdminUsers } from '../api';
import type { AdminStats, CampusGeoJSON, CancelReason, LiveSnapshot, Order, Session } from '../types';
import Campus3DMap from './Campus3DMap';

interface Props { session: Session; orders: Order[]; campus: CampusGeoJSON | null; live: LiveSnapshot | null; onRefresh: () => Promise<void> }
const reasons: CancelReason[] = ['Food Over', 'Bad Weather - Cannot Deliver', 'Delivery Partner Unavailable'];

export default function AdminDashboard({ session, orders, campus, live, onRefresh }: Props) {
  const [reasonById, setReasonById] = useState<Record<string, CancelReason>>({});
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState('');
  useEffect(() => {
    getAdminStats(session.token).then(setStats).catch(() => {});
  }, [session.token, orders.length]);
  async function cancel(order: Order) {
    setBusyId(order.id); setError('');
    try { await api(`/api/orders/${order.id}/cancel`, session.token, { method: 'POST', body: JSON.stringify({ reason: reasonById[order.id] ?? reasons[0] }) }); await onRefresh(); }
    catch (err) { setError(err instanceof Error ? err.message : 'Could not cancel order'); }
    finally { setBusyId(''); }
  }
  async function updateOrder(order: Order, action: 'accept' | 'ready') {
    setBusyId(order.id); setError('');
    try { await api(`/api/orders/${order.id}/${action}`, session.token, { method: 'POST' }); await onRefresh(); }
    catch (err) { setError(err instanceof Error ? err.message : 'Could not update order'); }
    finally { setBusyId(''); }
  }
  async function handleScale(target: number) {
    setBusyId('scale');
    setError('');
    try {
      const updated = await scaleAdminUsers(session.token, target);
      setStats(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not scale users');
    } finally {
      setBusyId('');
    }
  }
  return <div className="mx-auto max-w-[1500px] space-y-6 px-4 py-7 sm:px-6">
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div><div className="text-[10px] font-extrabold uppercase tracking-[.16em] text-swiggy-orange">Admin ops · campus live view</div><h1 className="mt-1 text-2xl font-extrabold">Campus operations</h1><p className="mt-1 text-sm text-slate-500">{(live?.riders.length ?? 12)} campus riders, road-snapped routes, and live order status.</p></div>
      {stats && (
        <div className="flex flex-wrap items-center gap-2">
          <div className={`rounded-xl border px-3 py-2 text-xs font-extrabold ${stats.connected ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-amber-200 bg-amber-50 text-amber-900'}`}>
            DB: {stats.connected ? 'PostgreSQL Connected' : 'In-Memory Fallback'} · {stats.total_users.toLocaleString()} users
          </div>
          {[1200, 5000, 9000].map((target) => (
            <button
              key={target}
              disabled={busyId === 'scale' || stats.students >= target}
              onClick={() => void handleScale(target)}
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-extrabold text-slate-700 hover:bg-orange-50 disabled:opacity-45"
            >
              Scale {target.toLocaleString()}
            </button>
          ))}
        </div>
      )}
    </div>
    {stats && (
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <div className="rounded-2xl border border-slate-100 bg-white p-4 shadow-card"><div className="text-[10px] font-extrabold uppercase text-slate-400">Total Users</div><div className="mt-1 text-xl font-extrabold">{stats.total_users.toLocaleString()}</div></div>
        <div className="rounded-2xl border border-slate-100 bg-white p-4 shadow-card"><div className="text-[10px] font-extrabold uppercase text-slate-400">Students</div><div className="mt-1 text-xl font-extrabold">{stats.students.toLocaleString()}</div></div>
        <div className="rounded-2xl border border-slate-100 bg-white p-4 shadow-card"><div className="text-[10px] font-extrabold uppercase text-slate-400">Rider Fleet</div><div className="mt-1 text-xl font-extrabold">{stats.riders}</div></div>
        <div className="rounded-2xl border border-slate-100 bg-white p-4 shadow-card"><div className="text-[10px] font-extrabold uppercase text-slate-400">Total Orders</div><div className="mt-1 text-xl font-extrabold">{stats.total_orders.toLocaleString()}</div></div>
        <div className="rounded-2xl border border-slate-100 bg-white p-4 shadow-card"><div className="text-[10px] font-extrabold uppercase text-slate-400">Active Orders</div><div className="mt-1 text-xl font-extrabold text-swiggy-orange">{stats.active_orders}</div></div>
        <div className="rounded-2xl border border-slate-100 bg-white p-4 shadow-card"><div className="text-[10px] font-extrabold uppercase text-slate-400">Paid Orders</div><div className="mt-1 text-xl font-extrabold text-emerald-700">{stats.paid_orders}</div></div>
      </div>
    )}
    <div className="grid grid-cols-2 gap-3 md:grid-cols-4 lg:grid-cols-6">{(live?.riders ?? []).map((rider) => <div key={rider.id} className="rounded-2xl border border-slate-100 bg-white p-4 shadow-card"><div className="flex items-center justify-between"><span className="text-xs font-extrabold">🛵 {rider.name}</span><span className={`h-2 w-2 rounded-full ${rider.order_id ? 'bg-swiggy-orange' : 'bg-emerald-500'}`} /></div><div className="mt-2 text-[10px] font-bold uppercase text-slate-500">{rider.status.replaceAll('_', ' ')} · {rider.speed_kmh} km/h</div><div className="mt-1 text-[9px] text-slate-400">{rider.position[1].toFixed(5)}, {rider.position[0].toFixed(5)}</div></div>)}</div>
    <Campus3DMap token={session.token} campus={campus} live={live} orders={orders} />
    <section><div className="mb-3 flex items-center justify-between"><h2 className="text-lg font-extrabold">All campus orders</h2><span className="text-xs font-semibold text-slate-500">{orders.length} total</span></div>{error && <div role="alert" className="mb-3 rounded-xl bg-red-50 p-3 text-xs font-semibold text-red-700">{error}</div>}
      <div className="grid gap-3">{orders.map((order) => <article key={order.id} className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-100 bg-white p-4 shadow-card"><div><div className="text-xs font-extrabold">#{order.id} · {order.canteen} → {order.destination}</div><div className="mt-1 text-[10px] font-semibold text-slate-500">{order.student} · {order.rider_name ?? 'Unassigned rider'} · ₹{order.total}</div></div><div className="flex flex-wrap items-center gap-2"><span className="rounded-full bg-slate-100 px-2.5 py-1 text-[9px] font-extrabold">{order.status.replaceAll('_', ' ')}</span>{order.status === 'PLACED' && <button disabled={busyId === order.id} onClick={() => void updateOrder(order, 'accept')} className="rounded-lg bg-swiggy-green px-3 py-2 text-[10px] font-extrabold text-white">Confirm food available</button>}{order.status === 'PREPARING' && <button disabled={busyId === order.id} onClick={() => void updateOrder(order, 'ready')} className="rounded-lg bg-swiggy-orange px-3 py-2 text-[10px] font-extrabold text-white">Mark ready for pickup</button>}{['PLACED', 'AVAILABLE_PENDING_PAYMENT'].includes(order.status) && <><select aria-label={`Cancel reason for ${order.id}`} value={reasonById[order.id] ?? reasons[0]} onChange={(event) => setReasonById((value) => ({ ...value, [order.id]: event.target.value as CancelReason }))} className="rounded-lg border border-slate-200 px-2 py-2 text-[10px]">{reasons.map((reason) => <option key={reason}>{reason}</option>)}</select><button disabled={busyId === order.id} onClick={() => void cancel(order)} className="rounded-lg border border-red-200 px-3 py-2 text-[10px] font-extrabold text-red-700">Cancel</button></>}</div></article>)}{!orders.length && <p className="rounded-xl bg-white p-8 text-center text-xs text-slate-500">No orders have been placed.</p>}</div>
    </section>
  </div>;
}
