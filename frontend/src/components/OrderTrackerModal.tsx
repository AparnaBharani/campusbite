import { useState } from 'react';
import { api, createOrderPayment, submitOrderUtr, verifyOrderPayment } from '../api';
import { openRazorpayCheckout } from '../razorpay';
import type { CampusGeoJSON, LiveSnapshot, Order, PaymentOrderSession, SubmitUtrPayload, VerifyPaymentPayload } from '../types';
import LazyCampus3DMap from './LazyCampus3DMap';
import { describeOrderTelemetry, formatDurationSec, formatPrepClock } from './SwiggyBrand';
import UpiPaymentModal from './UpiPaymentModal';

interface Props { token: string; order: Order; orders: Order[]; campus: CampusGeoJSON | null; live: LiveSnapshot | null; onClose: () => void; onRefresh: () => Promise<void> }
const steps = [
  { label: 'Order placed' },
  { label: 'Food confirmed' },
  { label: 'Payment' },
  { label: 'Preparing' },
  { label: 'Rider at canteen' },
  { label: 'Food received' },
  { label: 'On the way' },
  { label: 'Arrived' },
  { label: 'Delivered' },
];

export default function OrderTrackerModal({ token, order, orders, campus, live, onClose, onRefresh }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sandboxSession, setSandboxSession] = useState<PaymentOrderSession | null>(null);
  const liveRider = order.rider_id ? live?.riders.find((r) => r.id === order.rider_id) : null;

  const progress = order.status === 'CANCELLED'
    ? -1
    : order.status === 'DELIVERED'
      ? 8
      : order.payment_status === 'PAID' && !order.canteen_confirmed
        ? 1
        : order.status === 'ARRIVED_AT_HOSTEL'
          ? 7
          : order.status === 'OUT_FOR_DELIVERY'
            ? 6
            : order.status === 'FOOD_RECEIVED'
              ? 5
              : order.status === 'RIDER_AT_CANTEEN'
                ? 4
                : order.status === 'PREPARING' || order.status === 'PREPARING_AWAITING_RIDER'
                  ? 3
                  : order.status === 'AVAILABLE_PENDING_PAYMENT'
                    ? order.payment_status === 'PAID' ? 2 : 1
                    : 0;
  const trackerSteps = order.payment_status === 'PAID' && !order.canteen_confirmed
    ? [steps[0], steps[2], steps[1], ...steps.slice(3)]
    : steps;

  async function completeVerification(payload: VerifyPaymentPayload) {
    setBusy(true);
    setError('');
    try {
      await verifyOrderPayment(order.id, token, payload);
      setSandboxSession(null);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Payment verification failed');
    } finally {
      setBusy(false);
    }
  }

  async function submitDirectUtr(payload: SubmitUtrPayload) {
    setBusy(true);
    setError('');
    try {
      await submitOrderUtr(order.id, token, payload);
      setSandboxSession(null);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not submit UTR');
    } finally {
      setBusy(false);
    }
  }

  async function pay() {
    setBusy(true); setError('');
    try {
      const paymentSession = await createOrderPayment(order.id, token);
      if (paymentSession.mode === 'sandbox' || paymentSession.mode === 'direct_upi') {
        setSandboxSession(paymentSession);
        setBusy(false);
        return;
      }
      const verification = await openRazorpayCheckout(paymentSession, order.student);
      await verifyOrderPayment(order.id, token, verification);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Payment failed');
    } finally {
      setBusy(false);
    }
  }

  async function cancelUnpaidOrder() {
    setBusy(true); setError('');
    try {
      await api(`/api/orders/${order.id}/cancel`, token, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Cancelled by student' }),
      });
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not cancel order');
    } finally {
      setBusy(false);
    }
  }

  const canPayNow = order.payment_status === 'UNPAID' && (order.status === 'PLACED' || order.status === 'AVAILABLE_PENDING_PAYMENT');
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-swiggy-ink/60 p-3 backdrop-blur-sm" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section role="dialog" aria-modal="true" aria-labelledby="tracker-title" className="flex max-h-[94vh] w-full max-w-5xl flex-col overflow-hidden rounded-3xl bg-white shadow-2xl">
        <header className="flex items-center justify-between border-b border-slate-100 bg-swiggy-ink px-5 py-4 text-white sm:px-7">
          <div>
            <div className="text-[10px] font-extrabold uppercase tracking-[.16em] text-swiggy-orange">Live campus order</div>
            <h2 id="tracker-title" className="mt-1 font-display text-lg font-extrabold">Order #{order.id}</h2>
            <p className="text-xs text-slate-300">{order.canteen} → {order.destination} · {describeOrderTelemetry(order, liveRider)}</p>
          </div>
          <button onClick={onClose} aria-label="Close tracker" className="grid h-9 w-9 place-items-center rounded-full bg-white/10 text-xl text-white hover:bg-white/20">×</button>
        </header>
        <div className="space-y-5 overflow-y-auto p-5 sm:p-7">
          {order.status === 'CANCELLED' ? (
            <div className="rounded-2xl border border-red-200 bg-red-50 p-5 text-red-800">
              <div className="text-sm font-extrabold">Order cancelled</div>
              <p className="mt-1 text-sm">Reason: <strong>{order.cancel_reason}</strong></p>
              <p className="mt-2 text-xs text-red-700">{order.payment_status === 'PAID' ? `Your UPI payment of ₹${order.total} will be refunded.` : 'The delivery route has stopped. You have not been charged.'}</p>
            </div>
          ) : null}
          {order.status === 'DELIVERED' && <div className="rounded-2xl bg-emerald-50 p-4 text-sm font-extrabold text-swiggy-green">🎉 Delivered to {order.destination}. Enjoy your meal!</div>}
          {['FOOD_RECEIVED', 'OUT_FOR_DELIVERY', 'ARRIVED_AT_HOSTEL', 'DELIVERED'].includes(order.status) && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-extrabold text-swiggy-green">
              ✓ Delivery partner {order.rider_name ?? 'your delivery partner'} has received your food
            </div>
          )}
          {order.is_preorder && order.preorder_slot && (
            <div className="rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-2.5 text-xs font-extrabold text-indigo-900">
              ⏰ PREORDER SCHEDULED · {order.preorder_slot}
            </div>
          )}
          {order.coupon_code && (order.discount_amount ?? 0) > 0 && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-extrabold text-swiggy-green">
              🏷️ COUPON {order.coupon_code} APPLIED · SAVED ₹{order.discount_amount}
            </div>
          )}
          <div className="flex items-center justify-between gap-3 rounded-xl bg-swiggy-surface p-3.5 text-xs">
            <span className="font-semibold text-swiggy-charcoal">{order.items.map((item) => `${item.name} × ${item.quantity}`).join(' · ')}</span>
            <span className="shrink-0 text-sm font-extrabold text-swiggy-ink">₹{order.total}</span>
          </div>
          {order.status !== 'CANCELLED' && (
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-9">
              {trackerSteps.map((step, index) => (
                <div key={step.label} className="flex flex-col items-center gap-1.5 text-center">
                  <span className={`grid h-7 w-7 place-items-center rounded-full text-[10px] font-extrabold ${index <= progress ? 'bg-swiggy-green text-white' : 'bg-slate-100 text-slate-400'} ${index === progress ? 'ring-4 ring-emerald-100' : ''}`}>
                    {index < progress ? '✓' : index + 1}
                  </span>
                  <span className={`text-[9px] font-bold leading-tight ${index <= progress ? 'text-swiggy-ink' : 'text-slate-400'}`}>{step.label}</span>
                </div>
              ))}
            </div>
          )}
          {canPayNow && (
            <div className="rounded-2xl border border-orange-100 bg-orange-50 p-4">
              {order.payment_note && <div className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">{order.payment_note}</div>}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-semibold text-swiggy-charcoal">
                  {order.status === 'AVAILABLE_PENDING_PAYMENT'
                    ? 'The canteen confirmed your food is available. Pay securely via UPI to dispatch your delivery partner.'
                    : 'Complete your UPI payment now so kitchen prep & rider dispatch begin as soon as the canteen confirms.'}
                </p>
                <span className="rounded-full bg-white px-2.5 py-1 text-[10px] font-extrabold text-swiggy-slate">GPay · PhonePe · Paytm · UPI QR</span>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button disabled={busy} onClick={pay} className="rounded-xl bg-swiggy-orange px-5 py-3 text-sm font-extrabold text-white transition hover:bg-[#e64800] disabled:opacity-60">
                  {busy ? 'Opening UPI checkout…' : `Pay ₹${order.total} via UPI`}
                </button>
                <button disabled={busy} onClick={() => void cancelUnpaidOrder()} className="rounded-xl border border-red-200 bg-white px-4 py-3 text-xs font-extrabold text-red-700 hover:bg-red-50 disabled:opacity-60">
                  Cancel Order
                </button>
              </div>
            </div>
          )}
          {order.payment_status === 'PENDING_VERIFICATION' && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs font-semibold text-amber-950">
              <div className="font-extrabold">UPI Payment Pending Canteen Verification</div>
              <p className="mt-1">UTR <span className="font-mono font-bold">{order.payment_utr}</span> ({order.payment_app ?? 'UPI'}) has been submitted. {order.canteen} is verifying the ₹{order.total} credit before dispatching the rider.</p>
            </div>
          )}
          {order.status === 'PLACED' && order.payment_status === 'PAID' && (
            <div className="rounded-xl border border-blue-100 bg-blue-50 p-4 text-xs font-semibold text-blue-900">
              Waiting for {order.canteen} to confirm food availability and start kitchen preparation.
            </div>
          )}
          {order.payment_status === 'PAID' && !order.canteen_confirmed && order.status !== 'PLACED' && order.status !== 'DELIVERED' && (
            <div className="rounded-xl border border-blue-100 bg-blue-50 p-4 text-xs font-semibold text-blue-900">
              Payment received. {order.canteen} still needs to acknowledge food availability and the prep estimate.
            </div>
          )}
          {order.payment_status === 'PAID' && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-2.5 text-xs font-semibold text-emerald-900">
              <span>✓ Paid ₹{order.total} to {order.paid_to ?? order.canteen} via <strong>{order.payment_app ?? 'UPI'}</strong>{order.upi_id ? ` (${order.upi_id})` : ''}</span>
              <span className="font-mono text-[10px] text-emerald-700">{order.payment_id ?? 'VERIFIED'}{order.payment_mode === 'sandbox' ? ' · SANDBOX' : ''}</span>
            </div>
          )}
          {order.status === 'RIDER_AT_CANTEEN' && (
            <div className="rounded-xl border border-blue-200 bg-blue-50 p-4 text-sm font-extrabold text-blue-900">
              {order.rider_name ?? 'Your rider'} has arrived at {order.canteen} (0 km/h) · Prep {formatPrepClock(order.prep_remaining_sec)}
            </div>
          )}
          {order.status === 'FOOD_RECEIVED' && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm font-extrabold text-emerald-900">
              Food received by {order.rider_name ?? 'your rider'} · starting the {order.road_distance_m.toLocaleString()} m ride to {order.destination}.
            </div>
          )}
          {order.status === 'PREPARING' && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-sm font-extrabold text-amber-950">Kitchen Preparing · Est. total {Math.ceil(order.estimated_delivery_min || order.total_eta_min)} min</div>
                <span className="rounded-full bg-white px-2.5 py-1 text-[10px] font-extrabold text-amber-900">{order.jit_state ?? 'JIT Hold'}</span>
              </div>
              <p className="mt-1 text-xs font-semibold text-amber-900">Prep remaining: {formatPrepClock(order.prep_remaining_sec)} · Rider assigns automatically when JIT Hold completes.</p>
            </div>
          )}
          {order.status === 'PREPARING_AWAITING_RIDER' && (
            <div className="rounded-xl border border-orange-100 bg-orange-50 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-sm font-extrabold text-swiggy-ink">
                  {order.rider_accepted
                    ? `${order.rider_name ?? 'Rider'} heading to ${order.canteen} (${Math.round(liveRider?.speed_kmh ?? 0)} km/h)`
                    : `Awaiting ${order.rider_name ?? 'Rider'} acceptance`}
                </div>
                {(order.batch_size ?? 1) > 1 && <span className="rounded-full bg-purple-100 px-2.5 py-1 text-[10px] font-extrabold text-purple-800">BATCHED ({order.batch_size} orders)</span>}
              </div>
              <p className="mt-1 text-xs font-semibold text-swiggy-charcoal">
                {order.rider_accepted ? `${order.pickup_remaining_meters.toLocaleString()} m to canteen pickup · ` : ''}
                Prep: {formatPrepClock(order.prep_remaining_sec)} · Drop-off leg: {order.road_distance_m.toLocaleString()} m
              </p>
            </div>
          )}
          {order.status === 'OUT_FOR_DELIVERY' && (
            <div className="rounded-xl border border-emerald-100 bg-emerald-50 p-4">
              <div className="text-sm font-extrabold text-emerald-900">
                Reaching {order.destination} in {formatDurationSec(order.travel_eta_sec)}
              </div>
              <p className="mt-1 text-xs font-semibold text-emerald-800">
                {order.remaining_meters.toLocaleString()} m away · Live speed {Math.round(liveRider?.speed_kmh ?? 0)} km/h
              </p>
            </div>
          )}
          {error && <div role="alert" className="text-xs font-semibold text-red-600">{error}</div>}
          {order.otp && order.payment_status === 'PAID' && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-orange-300 bg-orange-50/70 p-4">
              <div>
                <div className="text-[10px] font-extrabold uppercase tracking-wider text-swiggy-slate">Your delivery OTP</div>
                <div className="mt-1 text-xs text-swiggy-charcoal">Share this code with {order.rider_name ?? 'your delivery partner'} when your order arrives.</div>
              </div>
              <div className="rounded-lg bg-white px-4 py-2 font-mono text-2xl font-extrabold tracking-[.25em] text-swiggy-orange shadow-sm">{order.otp}</div>
            </div>
          )}
          {order.status !== 'CANCELLED' && <LazyCampus3DMap token={token} campus={campus} live={live} orders={orders} focusOrderId={order.id} />}
        </div>
      </section>
      {sandboxSession && (
        <UpiPaymentModal
          order={order}
          paymentSession={sandboxSession}
          busy={busy}
          onConfirm={completeVerification}
          onSubmitUtr={submitDirectUtr}
          onClose={() => !busy && setSandboxSession(null)}
        />
      )}
    </div>
  );
}
