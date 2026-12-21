import { useEffect, useState } from 'react';
import {
  api,
  createOrderPayment,
  listOrderMessages,
  listReviewsApi,
  payOrderCod,
  sendOrderMessage,
  submitOrderReview,
  submitOrderUtr,
  verifyOrderPayment,
} from '../api';
import { openRazorpayCheckout } from '../razorpay';
import type {
  CampusGeoJSON,
  LiveSnapshot,
  Order,
  OrderMessage,
  OrderReview,
  PaymentOrderSession,
  SubmitUtrPayload,
  VerifyPaymentPayload,
} from '../types';
import LazyCampus3DMap from './LazyCampus3DMap';
import { describeOrderTelemetry, formatDurationSec, formatPrepClock } from './SwiggyBrand';
import UpiPaymentModal from './UpiPaymentModal';
import { useVoiceCall } from './VoiceCall';

interface Props {
  token: string;
  order: Order;
  orders: Order[];
  campus: CampusGeoJSON | null;
  live: LiveSnapshot | null;
  onClose: () => void;
  onRefresh: () => Promise<void>;
  onOpenInvoice?: (order: Order) => void;
  onOpenSupport?: (orderId: string) => void;
  onReorder?: (order: Order) => void;
  onReviewSubmitted?: () => void;
}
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

export default function OrderTrackerModal({ token, order, orders, campus, live, onClose, onRefresh, onOpenInvoice, onOpenSupport, onReorder, onReviewSubmitted }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sandboxSession, setSandboxSession] = useState<PaymentOrderSession | null>(null);
  const [messages, setMessages] = useState<OrderMessage[]>([]);
  const [chatInput, setChatInput] = useState('');
  const { startCall, inCall } = useVoiceCall();
  const [existingReview, setExistingReview] = useState<OrderReview | null>(order.review ?? null);
  const [foodRating, setFoodRating] = useState(5);
  const [riderRating, setRiderRating] = useState(5);
  const [reviewTags, setReviewTags] = useState<string[]>(['Hot & Fresh']);
  const [reviewComment, setReviewComment] = useState('');
  const [reviewNotice, setReviewNotice] = useState('');
  const liveRider = order.rider_id ? live?.riders.find((r) => r.id === order.rider_id) : null;

  useEffect(() => {
    if (!order.rider_id) return;
    listOrderMessages(order.id, token).then(setMessages).catch(() => {});
  }, [order.id, order.rider_id, token, live?.timestamp]);

  useEffect(() => {
    if (order.status !== 'DELIVERED') return;
    if (order.review) {
      setExistingReview(order.review);
      return;
    }
    listReviewsApi(token)
      .then((all) => setExistingReview(all.find((r) => r.order_id === order.id) ?? null))
      .catch(() => {});
  }, [order.id, order.status, order.review, token]);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !sandboxSession) {
        onClose();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, sandboxSession]);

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

  async function selectCod() {
    setBusy(true); setError('');
    try {
      await payOrderCod(order.id, token);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not switch to Cash on Delivery');
    } finally {
      setBusy(false);
    }
  }

  async function postChat(text: string) {
    const trimmed = text.trim();
    if (!trimmed) return;
    try {
      const sent = await sendOrderMessage(order.id, token, trimmed);
      setMessages((prev) => [...prev, sent]);
      setChatInput('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send message');
    }
  }

  async function submitReview() {
    setBusy(true); setError('');
    try {
      const saved = await submitOrderReview(order.id, token, {
        food_rating: foodRating,
        rider_rating: riderRating,
        tags: reviewTags,
        comment: reviewComment,
      });
      setExistingReview(saved);
      setReviewNotice('Thanks! Your ratings updated the canteen score & your recommendations.');
      onReviewSubmitted?.();
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not submit review');
    } finally {
      setBusy(false);
    }
  }

  const canPayNow = order.payment_status === 'UNPAID' && order.payment_mode !== 'cod' && (order.status === 'PLACED' || order.status === 'AVAILABLE_PENDING_PAYMENT');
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
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              {onOpenInvoice && (
                <button
                  type="button"
                  onClick={() => onOpenInvoice(order)}
                  className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-extrabold text-swiggy-ink hover:bg-slate-50"
                >
                  🧾 Tax Invoice
                </button>
              )}
              {onReorder && (
                <button
                  type="button"
                  onClick={() => {
                    onReorder(order);
                    onClose();
                  }}
                  className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-extrabold text-swiggy-green hover:bg-emerald-100"
                >
                  ↻ Reorder Items
                </button>
              )}
            </div>
            {onOpenSupport && (
              <button
                type="button"
                onClick={() => onOpenSupport(order.id)}
                className="rounded-xl border border-orange-200 bg-orange-50 px-3.5 py-2 text-xs font-extrabold text-swiggy-orange hover:bg-orange-100"
              >
                🛟 Help &amp; Support
              </button>
            )}
          </div>
          {order.status === 'CANCELLED' ? (
            <div className="rounded-2xl border border-red-200 bg-red-50 p-5 text-red-800">
              <div className="text-sm font-extrabold">Order cancelled</div>
              <p className="mt-1 text-sm">Reason: <strong>{order.cancel_reason}</strong></p>
              <p className="mt-2 text-xs text-red-700">
                {order.refund_status === 'CREDITED_TO_WALLET'
                  ? `✓ ₹${order.refund_amount} refunded automatically to your Campus Wallet.`
                  : order.payment_status === 'PAID'
                    ? `Your UPI payment of ₹${order.total} is being refunded.`
                    : 'The delivery route has stopped. You have not been charged.'}
              </p>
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
                  {busy ? 'Opening checkout…' : `Pay ₹${order.total} via UPI / Card`}
                </button>
                <button disabled={busy} onClick={() => void selectCod()} className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-extrabold text-swiggy-green hover:bg-emerald-100 disabled:opacity-60">
                  Cash on Delivery (₹{order.total})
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
          {order.otp && (order.payment_status === 'PAID' || order.payment_mode === 'cod') && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-orange-300 bg-orange-50/70 p-4">
              <div>
                <div className="text-[10px] font-extrabold uppercase tracking-wider text-swiggy-slate">
                  {order.payment_mode === 'cod' && order.payment_status !== 'PAID' ? `Your delivery OTP (Pay ₹${order.total} Cash/UPI on handover)` : 'Your delivery OTP'}
                </div>
                <div className="mt-1 text-xs text-swiggy-charcoal">Share this code with {order.rider_name ?? 'your delivery partner'} when your order arrives.</div>
              </div>
              <div className="rounded-lg bg-white px-4 py-2 font-mono text-2xl font-extrabold tracking-[.25em] text-swiggy-orange shadow-sm">{order.otp}</div>
            </div>
          )}

          {/* Post-Delivery Star Rating & Review Loop */}
          {order.status === 'DELIVERED' && (
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50/50 p-4 text-xs">
              {existingReview ? (
                <div>
                  <div className="font-extrabold text-swiggy-green">
                    ✓ Rated {existingReview.food_rating}★ Food · {existingReview.rider_rating}★ Delivery
                  </div>
                  {existingReview.comment && <p className="mt-1 text-swiggy-charcoal">&ldquo;{existingReview.comment}&rdquo;</p>}
                  {reviewNotice && <p className="mt-1 text-[11px] font-bold text-emerald-700">{reviewNotice}</p>}
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="font-extrabold text-swiggy-ink">Rate your experience</div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <span className="text-[11px] font-bold text-swiggy-slate">Food ({order.canteen})</span>
                      <div className="mt-1 flex gap-1">
                        {[1, 2, 3, 4, 5].map((n) => (
                          <button key={n} type="button" onClick={() => setFoodRating(n)} className={`rounded-lg px-2.5 py-1 text-xs font-extrabold ${n <= foodRating ? 'bg-swiggy-orange text-white' : 'bg-white text-slate-400 border border-slate-200'}`}>
                            {n}★
                          </button>
                        ))}
                      </div>
                    </div>
                    <div>
                      <span className="text-[11px] font-bold text-swiggy-slate">Rider ({order.rider_name ?? 'Campus Rider'})</span>
                      <div className="mt-1 flex gap-1">
                        {[1, 2, 3, 4, 5].map((n) => (
                          <button key={n} type="button" onClick={() => setRiderRating(n)} className={`rounded-lg px-2.5 py-1 text-xs font-extrabold ${n <= riderRating ? 'bg-swiggy-green text-white' : 'bg-white text-slate-400 border border-slate-200'}`}>
                            {n}★
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {['Hot & Fresh', 'Fast Delivery', 'Value for Money', 'Well Packed'].map((tag) => {
                      const active = reviewTags.includes(tag);
                      return (
                        <button
                          key={tag}
                          type="button"
                          onClick={() => setReviewTags((prev) => active ? prev.filter((t) => t !== tag) : [...prev, tag])}
                          className={`rounded-full border px-2.5 py-1 text-[10px] font-bold ${active ? 'border-swiggy-green bg-emerald-100 text-swiggy-green' : 'border-slate-200 bg-white text-swiggy-charcoal'}`}
                        >
                          {tag}
                        </button>
                      );
                    })}
                  </div>
                  <div className="flex gap-2">
                    <input
                      value={reviewComment}
                      onChange={(e) => setReviewComment(e.target.value)}
                      placeholder="Optional note for canteen & rider…"
                      className="flex-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs outline-none focus:border-swiggy-orange"
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void submitReview()}
                      className="rounded-xl bg-swiggy-green px-4 py-2 text-xs font-extrabold text-white hover:bg-emerald-700"
                    >
                      Submit Rating
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Customer <-> Rider Masked Chat & Call */}
          {order.rider_id && order.status !== 'CANCELLED' && (
            <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="font-extrabold text-swiggy-ink">Chat / Call {order.rider_name ?? order.rider_id}</div>
                  <div className="text-[11px] text-swiggy-slate">In-app call and chat. Your phone number is never shared.</div>
                </div>
                {order.status !== 'DELIVERED' && (
                  <button
                    type="button"
                    disabled={inCall}
                    onClick={() => startCall(order.id, order.rider_name ?? order.rider_id ?? 'Rider')}
                    className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-[11px] font-extrabold text-swiggy-ink hover:border-swiggy-orange disabled:opacity-50"
                  >
                    📞 Call rider
                  </button>
                )}
              </div>
              {messages.length > 0 && (
                <div className="mt-3 max-h-32 space-y-1.5 overflow-y-auto rounded-xl bg-white p-2.5 border border-slate-100">
                  {messages.map((m) => (
                    <div key={m.id} className={`flex ${m.sender_role === 'STUDENT' ? 'justify-end' : 'justify-start'}`}>
                      <span className={`rounded-xl px-2.5 py-1.5 text-[11px] ${m.sender_role === 'STUDENT' ? 'bg-orange-100 text-swiggy-ink font-semibold' : 'bg-emerald-50 text-emerald-950 font-semibold'}`}>
                        <strong>{m.sender_name}:</strong> {m.body}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {['Leave at hostel gate', 'Call on arrival', 'Coming down in 1 min'].map((quick) => (
                  <button
                    key={quick}
                    type="button"
                    onClick={() => void postChat(quick)}
                    className="rounded-full border border-slate-200 bg-white px-2.5 py-1 text-[10px] font-bold text-swiggy-charcoal hover:border-swiggy-orange"
                  >
                    {quick}
                  </button>
                ))}
              </div>
              <div className="mt-2 flex gap-2">
                <input
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && void postChat(chatInput)}
                  placeholder="Message your rider…"
                  aria-label="Message your rider"
                  className="flex-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs outline-none focus:border-swiggy-orange"
                />
                <button
                  type="button"
                  onClick={() => void postChat(chatInput)}
                  className="rounded-xl bg-swiggy-ink px-4 py-2 text-xs font-extrabold text-white"
                >
                  Send
                </button>
              </div>
            </div>
          )}

          {order.status !== 'CANCELLED' && (
            <LazyCampus3DMap
              token={token}
              campus={campus}
              live={live}
              orders={orders}
              focusOrderId={order.id}
              onlyRiderId={order.rider_id ?? null}
              hideUnassignedRiders={true}
            />
          )}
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
