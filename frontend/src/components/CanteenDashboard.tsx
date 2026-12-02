import { useMemo, useState } from 'react';
import { api, confirmOrderUtr, markOrderReady } from '../api';
import type { CancelReason, Order, Session } from '../types';

interface Props { session: Session; orders: Order[]; onRefresh: () => Promise<void> }
const reasons: CancelReason[] = ['Food Over', 'Bad Weather - Cannot Deliver', 'Delivery Partner Unavailable'];
const canteenNames = ['Main Canteen', 'IT Canteen', 'MBA Canteen'];

export default function CanteenDashboard({ session, orders, onRefresh }: Props) {
  const [filter, setFilter] = useState(session.canteens[0] ?? canteenNames[0]); const [reason, setReason] = useState<CancelReason>(reasons[0]);
  const [prepMinutes, setPrepMinutes] = useState(6);
  const [busyId, setBusyId] = useState(''); const [error, setError] = useState('');
  const visible = useMemo(() => orders.filter((order) => order.canteen === filter), [orders, filter]);
  async function action(orderId: string, actionName: 'accept' | 'handover' | 'cancel') {
    setBusyId(orderId); setError('');
    try { await api(`/api/orders/${orderId}/${actionName}`, session.token, { method: 'POST', ...(actionName === 'cancel' ? { body: JSON.stringify({ reason }) } : actionName === 'accept' ? { body: JSON.stringify({ prep_minutes: prepMinutes }) } : {}) }); await onRefresh(); }
    catch (err) { setError(err instanceof Error ? err.message : 'Could not update order'); }
    finally { setBusyId(''); }
  }
  async function reviewUtr(orderId: string, approved: boolean) {
    setBusyId(orderId); setError('');
    try {
      await confirmOrderUtr(orderId, session.token, { approved, prep_minutes: prepMinutes });
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update UPI verification');
    } finally {
      setBusyId('');
    }
  }
  async function markReady(orderId: string) {
    setBusyId(orderId); setError('');
    try { await markOrderReady(session.token, orderId); await onRefresh(); }
    catch (err) { setError(err instanceof Error ? err.message : 'Could not mark order ready'); }
    finally { setBusyId(''); }
  }
  return <div className="mx-auto max-w-6xl px-4 py-7 sm:px-6">
    <div className="flex flex-wrap items-end justify-between gap-4"><div><div className="text-[10px] font-extrabold uppercase tracking-[.16em] text-swiggy-orange">Partner console</div><h1 className="mt-1 text-2xl font-extrabold">Canteen orders</h1><p className="mt-1 text-sm text-slate-500">Confirm food availability, track payment and ready orders for pickup.</p></div><label className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Canteen<select value={filter} onChange={(event) => setFilter(event.target.value)} className="mt-1 block rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs font-bold normal-case tracking-normal text-slate-800">{(session.canteens.length ? session.canteens : canteenNames).map((name) => <option key={name}>{name}</option>)}</select></label></div>
    {error && <div role="alert" className="mt-4 rounded-xl bg-red-50 p-3 text-xs font-semibold text-red-700">{error}</div>}
    <div className="mt-6 grid gap-4">{visible.map((order) => <article key={order.id} className="rounded-2xl border border-slate-100 bg-white p-5 shadow-card"><div className="flex flex-wrap items-start justify-between gap-3"><div><div className="flex flex-wrap items-center gap-2"><span className="text-sm font-extrabold">Order #{order.id}</span>{(order.batch_size ?? 1) > 1 && <span className="rounded-full bg-purple-100 px-2.5 py-0.5 text-[10px] font-extrabold text-purple-800">BATCHED ({order.batch_size} orders)</span>}{order.jit_state && <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[10px] font-bold text-slate-600">{order.jit_state}</span>}</div><div className="mt-1 text-xs text-slate-500">Student {order.student} · {order.destination} · {new Date(order.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</div><div className="mt-3 text-xs font-semibold text-slate-700">{order.items.map((item) => `${item.name} × ${item.quantity}`).join(' · ')}</div></div><div className="text-right"><span className={`rounded-full px-2.5 py-1 text-[10px] font-extrabold ${order.status === 'CANCELLED' ? 'bg-red-100 text-red-700' : 'bg-orange-100 text-orange-700'}`}>{order.status.replaceAll('_', ' ')}</span><div className="mt-2 text-sm font-extrabold">₹{order.total}</div>{order.payment_status === 'PAID' && <div className="mt-1 text-[10px] font-extrabold text-emerald-700">✓ PAID TO {order.paid_to?.toUpperCase()}{order.payment_app ? ` · ${order.payment_app.toUpperCase()}` : ''}</div>}{order.payment_status === 'PENDING_VERIFICATION' && <div className="mt-1 text-[10px] font-extrabold text-amber-700">⏳ VERIFY UTR {order.payment_utr}</div>}</div></div>
      {order.payment_status === 'PENDING_VERIFICATION' && (order.status === 'PLACED' || order.status === 'AVAILABLE_PENDING_PAYMENT') && (
        <div className="mt-4 space-y-2.5 rounded-xl border border-amber-200 bg-amber-50 p-4">
          <div className="text-xs font-extrabold text-amber-950">Verify ₹{order.total} UPI Payment in your bank/GPay app before confirming</div>
          <div className="text-xs text-amber-900">App: <strong>{order.payment_app ?? 'UPI'}</strong> · 12-digit UTR: <span className="rounded bg-white px-2 py-0.5 font-mono font-extrabold">{order.payment_utr}</span>{order.upi_id ? ` · From: ${order.upi_id}` : ''}</div>
          <div className="flex flex-wrap items-center gap-2">
            {order.status === 'PLACED' && (
              <select aria-label="Estimated kitchen preparation time" value={prepMinutes} onChange={(event) => setPrepMinutes(Number(event.target.value))} className="rounded-lg border border-amber-300 bg-white px-3 py-2 text-xs font-bold">
                {[5,6,8,12].map((minutes) => <option key={minutes} value={minutes}>{minutes} min</option>)}
              </select>
            )}
            <button disabled={busyId === order.id} onClick={() => void reviewUtr(order.id, true)} className="rounded-lg bg-swiggy-green px-4 py-2 text-xs font-extrabold text-white disabled:opacity-60">✓ Confirm UPI Received &amp; Dispatch Rider</button>
            <button disabled={busyId === order.id} onClick={() => void reviewUtr(order.id, false)} className="rounded-lg border border-red-200 bg-white px-3 py-2 text-xs font-extrabold text-red-700 disabled:opacity-60">✕ Not Received (Reject UTR)</button>
          </div>
        </div>
      )}
      {order.status === 'PLACED' && order.payment_status !== 'PENDING_VERIFICATION' && <div className="mt-4 space-y-2 border-t border-slate-100 pt-4">{order.payment_status === 'PAID' && <div className="text-xs font-bold text-emerald-700">Student already paid via {order.payment_app ?? 'UPI'}. Confirming availability starts prep and dispatches the rider immediately.</div>}<div className="flex flex-wrap items-center gap-2"><span className="text-xs font-bold text-slate-600">Prep time</span><select aria-label="Estimated kitchen preparation time" value={prepMinutes} onChange={(event) => setPrepMinutes(Number(event.target.value))} className="rounded-lg border border-slate-200 px-3 py-2.5 text-xs font-bold">{[5,6,8,12].map((minutes) => <option key={minutes} value={minutes}>{minutes} min</option>)}</select><button disabled={busyId === order.id} onClick={() => void action(order.id, 'accept')} className="rounded-lg bg-swiggy-green px-4 py-2.5 text-xs font-extrabold text-white disabled:opacity-60">Confirm Food Available</button></div></div>}
      {order.status === 'AVAILABLE_PENDING_PAYMENT' && <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-4"><span className="text-xs font-bold text-slate-600">Prep estimate: {order.prep_minutes} min · {order.payment_status === 'PENDING_VERIFICATION' ? 'waiting for UTR confirmation' : 'waiting for student payment'}</span><select aria-label="Cancellation reason" value={reason} onChange={(event) => setReason(event.target.value as CancelReason)} className="rounded-lg border border-slate-200 px-3 py-2.5 text-xs">{reasons.map((value) => <option key={value}>{value}</option>)}</select><button disabled={busyId === order.id} onClick={() => void action(order.id, 'cancel')} className="rounded-lg border border-red-200 px-4 py-2.5 text-xs font-extrabold text-red-700">Cancel Order</button></div>}
      {order.status === 'PREPARING' && <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4"><span className="text-xs font-semibold text-slate-600">{order.jit_state ?? 'Kitchen cooking'} · {Math.floor(order.prep_remaining_sec/60)}:{String(order.prep_remaining_sec%60).padStart(2,'0')} remaining</span><button disabled={busyId === order.id} onClick={() => void markReady(order.id)} className="rounded-lg bg-swiggy-orange px-4 py-2 text-xs font-extrabold text-white disabled:opacity-60">Mark Ready for Pickup</button></div>}
      {order.status === 'PREPARING_AWAITING_RIDER' && <div className="mt-4 space-y-3 border-t border-slate-100 pt-4"><div className="flex flex-wrap items-center justify-between gap-2"><div><div className="text-sm font-extrabold">Kitchen prep · {Math.floor(order.prep_remaining_sec/60)}:{String(order.prep_remaining_sec%60).padStart(2,'0')} remaining</div><div className="mt-1 text-xs font-semibold text-slate-500">{order.rider_name ?? 'Rider'}: {order.rider_status?.replaceAll('_',' ') ?? 'RIDER_REQUESTED'} · {order.rider_accepted ? 'accepted request' : 'awaiting acceptance'}</div></div><div className="flex items-center gap-2">{!order.ready_for_pickup && <button disabled={busyId === order.id} onClick={() => void markReady(order.id)} className="rounded-lg border border-orange-200 px-3 py-1.5 text-[11px] font-extrabold text-swiggy-orange hover:bg-orange-50">Mark Ready</button>}<span className="rounded-full bg-orange-50 px-3 py-1 text-[10px] font-extrabold text-swiggy-orange">Prep {order.prep_minutes}m</span></div></div>{order.prep_remaining_sec === 0 && order.rider_status === 'AT_CANTEEN' ? <button disabled={busyId === order.id} onClick={() => void action(order.id, 'handover')} className="rounded-lg bg-swiggy-orange px-4 py-2.5 text-xs font-extrabold text-white disabled:opacity-60">Handover Food to Rider ({order.rider_name ?? 'Rider'})</button> : <div className="text-xs font-semibold text-slate-500">Handover unlocks when prep is complete and {order.rider_name ?? 'Rider'} reaches the canteen.</div>}<div className="flex flex-wrap items-center gap-2"><select aria-label="Cancellation reason" value={reason} onChange={(event) => setReason(event.target.value as CancelReason)} className="rounded-lg border border-slate-200 px-3 py-2 text-xs">{reasons.map((value) => <option key={value}>{value}</option>)}</select><button disabled={busyId === order.id} onClick={() => void action(order.id, 'cancel')} className="rounded-lg border border-red-200 px-3 py-2 text-xs font-extrabold text-red-700">Cancel before handover</button></div></div>}
      {order.status === 'OUT_FOR_DELIVERY' && <div className="mt-4 rounded-xl bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-800">Ravi has received the food. The hostel ride is underway.</div>}
      {order.status === 'CANCELLED' && <div className="mt-3 text-xs font-bold text-red-700">Cancelled: {order.cancel_reason}</div>}
    </article>)}{!visible.length && <div className="rounded-2xl border border-dashed border-slate-200 bg-white p-12 text-center"><div className="text-3xl">🥡</div><p className="mt-2 text-sm font-extrabold">No orders for {filter}</p><p className="mt-1 text-xs text-slate-500">New student orders arrive here live.</p></div>}</div>
  </div>;
}
