import { useState } from 'react';
import { api } from '../api';
import type { CampusGeoJSON, LiveSnapshot, Order } from '../types';
import Campus3DMap from './Campus3DMap';

interface Props { token: string; order: Order; orders: Order[]; campus: CampusGeoJSON | null; live: LiveSnapshot | null; onClose: () => void; onRefresh: () => Promise<void> }
const steps = [
  { label: 'Order placed', statuses: ['PLACED', 'AVAILABLE_PENDING_PAYMENT', 'PREPARING', 'RIDER_AT_CANTEEN', 'FOOD_RECEIVED', 'OUT_FOR_DELIVERY', 'ARRIVED_AT_HOSTEL', 'DELIVERED'] },
  { label: 'Food confirmed', statuses: ['AVAILABLE_PENDING_PAYMENT', 'PREPARING', 'RIDER_AT_CANTEEN', 'FOOD_RECEIVED', 'OUT_FOR_DELIVERY', 'ARRIVED_AT_HOSTEL', 'DELIVERED'] },
  { label: 'Payment', statuses: ['PREPARING_AWAITING_RIDER', 'OUT_FOR_DELIVERY', 'ARRIVED_AT_HOSTEL', 'DELIVERED'] },
  { label: 'Preparing', statuses: ['PREPARING_AWAITING_RIDER', 'OUT_FOR_DELIVERY', 'ARRIVED_AT_HOSTEL', 'DELIVERED'] },
  { label: 'Rider pickup', statuses: ['OUT_FOR_DELIVERY', 'ARRIVED_AT_HOSTEL', 'DELIVERED'] },
  { label: 'Food received', statuses: ['OUT_FOR_DELIVERY', 'ARRIVED_AT_HOSTEL', 'DELIVERED'] },
  { label: 'On the way', statuses: ['OUT_FOR_DELIVERY', 'ARRIVED_AT_HOSTEL', 'DELIVERED'] },
  { label: 'Delivered', statuses: ['DELIVERED'] },
];

export default function OrderTrackerModal({ token, order, orders, campus, live, onClose, onRefresh }: Props) {
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const progress = order.status === 'CANCELLED' ? -1 : steps.reduce((last, step, index) => step.statuses.includes(order.status) ? index : last, 0);
  async function pay() {
    setBusy(true); setError('');
    try { await api(`/api/orders/${order.id}/pay`, token, { method: 'POST' }); await onRefresh(); }
    catch (err) { setError(err instanceof Error ? err.message : 'Payment failed'); }
    finally { setBusy(false); }
  }
  return <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/55 p-3 backdrop-blur-sm" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
    <section role="dialog" aria-modal="true" aria-labelledby="tracker-title" className="flex max-h-[94vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
      <header className="flex items-center justify-between border-b border-slate-100 px-5 py-4 sm:px-7">
        <div><div className="text-[10px] font-extrabold uppercase tracking-[.16em] text-swiggy-orange">Live campus order</div><h2 id="tracker-title" className="mt-1 text-lg font-extrabold">Order #{order.id}</h2><p className="text-xs text-slate-500">{order.canteen} → {order.destination}</p></div>
        <button onClick={onClose} aria-label="Close tracker" className="grid h-9 w-9 place-items-center rounded-full bg-slate-50 text-xl text-slate-500 hover:bg-slate-100">×</button>
      </header>
      <div className="space-y-5 overflow-y-auto p-5 sm:p-7">
        {order.status === 'CANCELLED' ? <div className="rounded-2xl border border-red-200 bg-red-50 p-5 text-red-800"><div className="text-sm font-extrabold">Order cancelled by the campus canteen</div><p className="mt-1 text-sm">Reason: <strong>{order.cancel_reason}</strong></p><p className="mt-2 text-xs text-red-700">The delivery route has stopped. You have not been charged.</p></div> : null}
        {order.status === 'DELIVERED' && <div className="rounded-2xl bg-emerald-50 p-4 text-sm font-extrabold text-emerald-800">🎉 Delivered to {order.destination}. Enjoy your meal!</div>}
        {['FOOD_RECEIVED', 'OUT_FOR_DELIVERY', 'ARRIVED_AT_HOSTEL', 'DELIVERED'].includes(order.status) && <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-extrabold text-emerald-800">✓ Delivery partner {order.rider_name ?? 'Ravi'} has received your food</div>}
        <div className="flex items-center justify-between gap-3 rounded-xl bg-slate-50 p-3 text-xs"><span className="font-semibold text-slate-600">{order.items.map((item) => `${item.name} × ${item.quantity}`).join(' · ')}</span><span className="shrink-0 text-sm font-extrabold">₹{order.total}</span></div>
        {order.status !== 'CANCELLED' && <div className="grid grid-cols-4 gap-2 sm:grid-cols-8">
          {steps.map((step, index) => <div key={step.label} className="flex flex-col items-center gap-1.5 text-center">
            <span className={`grid h-7 w-7 place-items-center rounded-full text-[10px] font-extrabold ${index <= progress ? 'bg-swiggy-green text-white' : 'bg-slate-100 text-slate-400'} ${index === progress ? 'ring-4 ring-emerald-100' : ''}`}>{index < progress ? '✓' : index + 1}</span>
            <span className={`text-[9px] font-bold leading-tight ${index <= progress ? 'text-slate-800' : 'text-slate-400'}`}>{step.label}</span>
          </div>)}
        </div>}
        {order.status === 'AVAILABLE_PENDING_PAYMENT' && <div className="rounded-xl border border-orange-100 bg-orange-50 p-4"><p className="text-xs font-semibold text-slate-700">The canteen confirmed your food is available. Complete the demo payment to {order.canteen}.</p><button disabled={busy} onClick={pay} className="mt-3 rounded-xl bg-swiggy-orange px-5 py-3 text-sm font-extrabold text-white disabled:opacity-60">{busy ? 'Processing…' : `Pay ₹${order.total} to ${order.canteen}`}</button></div>}
        {order.status === 'PREPARING_AWAITING_RIDER' && <div className="rounded-xl border border-orange-100 bg-orange-50 p-4"><div className="text-sm font-extrabold text-slate-900">Arriving in {order.total_eta_min} min</div><p className="mt-1 text-xs font-semibold text-slate-700">Prep: {Math.ceil(order.prep_remaining_sec / 60)} min + Ride: {Math.ceil(order.travel_eta_sec / 60)} min{order.rider_accepted ? ` · ${order.rider_name ?? 'Ravi'} accepted` : ' · waiting for Ravi to accept'}</p></div>}
        {order.status === 'OUT_FOR_DELIVERY' && <div className="rounded-xl border border-emerald-100 bg-emerald-50 p-4"><div className="text-sm font-extrabold text-emerald-900">Reaching {order.destination} in {order.travel_eta_sec > 30 ? `${Math.ceil(order.travel_eta_sec / 60)} mins` : 'Arriving now'}</div><p className="mt-1 text-xs font-semibold text-emerald-800">{order.remaining_meters.toLocaleString()} m away</p></div>}
        {order.rider_accepted && order.status === 'PREPARING_AWAITING_RIDER' && <div className="text-sm font-bold text-blue-800">{order.rider_name ?? 'Ravi'} accepted your delivery request and is heading to the canteen.</div>}
        {error && <div role="alert" className="text-xs font-semibold text-red-600">{error}</div>}
        {order.otp && order.payment_status === 'PAID' && <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-orange-300 bg-orange-50/70 p-4"><div><div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Your delivery OTP</div><div className="mt-1 text-xs text-slate-600">Share this code with Ravi when your order arrives.</div></div><div className="rounded-lg bg-white px-4 py-2 font-mono text-2xl font-extrabold tracking-[.25em] text-swiggy-orange">{order.otp}</div></div>}
        {order.status !== 'CANCELLED' && <Campus3DMap token={token} campus={campus} live={live} orders={orders} focusOrderId={order.id} />}
      </div>
    </section>
  </div>;
}
