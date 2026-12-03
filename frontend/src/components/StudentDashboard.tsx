import { useEffect, useMemo, useState } from 'react';
import { api, createOrderPayment, getDispatchUtilization, getMenu, getPaymentConfig, submitOrderUtr, verifyOrderPayment } from '../api';
import { openRazorpayCheckout } from '../razorpay';
import type { CampusGeoJSON, FleetUtilization, LiveSnapshot, MenuItem, Order, PaymentConfigInfo, PaymentOrderSession, Session, SubmitUtrPayload, VerifyPaymentPayload } from '../types';
import OrderTrackerModal from './OrderTrackerModal';
import UpiPaymentModal from './UpiPaymentModal';

interface Props { session: Session; orders: Order[]; campus: CampusGeoJSON | null; live: LiveSnapshot | null; onRefresh: () => Promise<void> }
const destinations = ['Amritam Gate', 'Vasishta Gate', 'Ganga Gate', 'Yagnavalkya Gate', 'Agasthya Bhavanam', 'Vasishta Bhavanam', 'Yagnavalkya Bhavanam', 'Mythreyi Bhavanam', 'Gargi Bhavanam', 'Academic Block 1 (AB1)', 'Academic Block 3 (AB3)'];
const canteens = ['Main Canteen', 'IT Canteen', 'MBA Canteen'];
const paymentOptions = [
  { id: 'Google Pay', label: 'Google Pay', tab: 'apps' as const },
  { id: 'PhonePe', label: 'PhonePe', tab: 'apps' as const },
  { id: 'Paytm', label: 'Paytm', tab: 'apps' as const },
  { id: 'UPI ID', label: 'UPI ID', tab: 'vpa' as const },
];

export default function StudentDashboard({ session, orders, campus, live, onRefresh }: Props) {
  const [menu, setMenu] = useState<MenuItem[]>([]); const [canteen, setCanteen] = useState(canteens[0]);
  const [destination, setDestination] = useState(destinations[0]); const [cart, setCart] = useState<Record<number, number>>({});
  const [trackerId, setTrackerId] = useState<string | null>(null); const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  const [pendingCheckout, setPendingCheckout] = useState<{ order: Order; paymentSession: PaymentOrderSession } | null>(null);
  const [paymentConfig, setPaymentConfig] = useState<PaymentConfigInfo | null>(null);
  const [utilization, setUtilization] = useState<FleetUtilization | null>(null);
  const [deliverySlot, setDeliverySlot] = useState<string>('SLOT_NOW');
  const [selectedUpiOption, setSelectedUpiOption] = useState<string>('Google Pay');
  const [customUpiId, setCustomUpiId] = useState('');
  useEffect(() => { getMenu().then(setMenu).catch((err) => setError(err.message)); }, []);
  useEffect(() => { if (live?.menu) setMenu(live.menu); }, [live?.menu]);
  useEffect(() => { getPaymentConfig(session.token).then(setPaymentConfig).catch(() => {}); }, [session.token]);
  useEffect(() => { getDispatchUtilization(session.token).then(setUtilization).catch(() => {}); }, [session.token, orders.length, live?.timestamp]);
  const items = useMemo(() => menu.filter((item) => item.canteen === canteen && item.available), [menu, canteen]);
  const activeOrder = useMemo(() => orders.find((order) => order.status !== 'DELIVERED' && order.status !== 'CANCELLED') ?? null, [orders]);
  const count = Object.values(cart).reduce((sum, quantity) => sum + quantity, 0);
  const subtotal = items.reduce((sum, item) => sum + item.price * (cart[item.id] ?? 0), 0);
  const total = subtotal + (count ? 25 : 0);

  async function submitCartOrder(): Promise<Order> {
    const order = await api<Order>('/api/orders', session.token, {
      method: 'POST',
      body: JSON.stringify({
        canteen,
        destination,
        delivery_slot: utilization?.peak_surge_active ? deliverySlot : null,
        items: Object.entries(cart).filter(([, quantity]) => quantity > 0).map(([item_id, quantity]) => ({ item_id: Number(item_id), quantity })),
      }),
    });
    setCart({});
    await onRefresh();
    return order;
  }

  async function placeOrder(payNow: boolean) {
    if (!count || activeOrder) return;
    if (payNow && selectedUpiOption === 'UPI ID') {
      const cleaned = customUpiId.trim();
      if (!cleaned.includes('@') || cleaned.includes(' ') || cleaned.length < 5) {
        setError('Enter a valid UPI ID (for example: yourname@okicici) before paying.');
        return;
      }
    }
    setBusy(true); setError('');
    let createdOrderId: string | null = null;
    try {
      const order = await submitCartOrder();
      createdOrderId = order.id;
      if (!payNow) {
        setTrackerId(order.id);
        return;
      }
      const paymentSession = await createOrderPayment(order.id, session.token);
      if (paymentSession.mode === 'sandbox' || paymentSession.mode === 'direct_upi') {
        setPendingCheckout({ order, paymentSession });
        return;
      }
      const verification = await openRazorpayCheckout(paymentSession, order.student);
      await verifyOrderPayment(order.id, session.token, verification);
      await onRefresh();
      setTrackerId(order.id);
    } catch (err) {
      if (createdOrderId) {
        setTrackerId(createdOrderId);
      }
      setError(err instanceof Error ? err.message : 'Could not place order');
    } finally {
      setBusy(false);
    }
  }

  async function confirmSandboxPayment(payload: VerifyPaymentPayload) {
    if (!pendingCheckout) return;
    setBusy(true); setError('');
    try {
      await verifyOrderPayment(pendingCheckout.order.id, session.token, payload);
      const paidOrderId = pendingCheckout.order.id;
      setPendingCheckout(null);
      await onRefresh();
      setTrackerId(paidOrderId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Payment verification failed');
    } finally {
      setBusy(false);
    }
  }

  async function submitDirectUtr(payload: SubmitUtrPayload) {
    if (!pendingCheckout) return;
    setBusy(true); setError('');
    try {
      await submitOrderUtr(pendingCheckout.order.id, session.token, payload);
      const orderId = pendingCheckout.order.id;
      setPendingCheckout(null);
      await onRefresh();
      setTrackerId(orderId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not submit UTR');
    } finally {
      setBusy(false);
    }
  }

  const trackerOrder = orders.find((order) => order.id === trackerId) ?? null;
  return <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
    <section className="overflow-hidden rounded-3xl bg-[#fff5ed] p-6 sm:p-9"><div className="max-w-2xl"><div className="text-[10px] font-extrabold uppercase tracking-[.18em] text-swiggy-orange">Amrita Ettimadai · Campus delivery</div><h1 className="mt-2 text-3xl font-extrabold tracking-tight sm:text-4xl">Good food, right at your hostel.</h1><p className="mt-2 text-sm leading-relaxed text-slate-600">Order vegetarian favourites from campus canteens and follow your rider across the 3D campus map.</p></div></section>
    {utilization?.peak_surge_active && (
      <div role="status" className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50 px-5 py-3.5 text-xs text-amber-950">
        <div>
          <span className="inline-flex rounded-full bg-amber-200 px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wider text-amber-950">Peak-Hour Surge · {utilization.utilization_pct}% Fleet Utilization</span>
          <p className="mt-1 font-semibold">High campus lunch demand ({utilization.active_orders}/{utilization.total_capacity} rider slots active). Choose a time-boxed delivery slot in your cart to avoid queue delays.</p>
        </div>
      </div>
    )}
    <div className="mt-7 grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
      <section>
        <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-xl font-extrabold">Canteen menu</h2><p className="mt-1 text-xs text-slate-500">Fresh vegetarian picks from around campus</p></div><select value={canteen} onChange={(event) => { setCanteen(event.target.value); setCart({}); }} className="rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs font-bold outline-none focus:border-swiggy-orange">
          {canteens.map((name) => <option key={name}>{name}</option>)}
        </select></div>
        {error && <div role="alert" className="mt-4 rounded-xl bg-red-50 p-3 text-xs font-semibold text-red-700">{error}</div>}
        <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {items.map((item) => <article key={item.id} className="rounded-2xl border border-slate-100 bg-white p-4 shadow-card transition hover:-translate-y-0.5 hover:shadow-lift">
            <div className="flex items-start justify-between"><span className="grid h-11 w-11 place-items-center rounded-xl bg-emerald-50 text-xl">{item.category === 'Drinks' ? '🍋' : item.category === 'Meals' ? '🍛' : item.category === 'Rolls' ? '🌯' : '🥪'}</span><span className={`rounded-lg px-2 py-1 text-[9px] font-extrabold ${item.vegetarian ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'}`}>{item.vegetarian ? 'VEG' : 'NON-VEG'} · ★ {item.rating}</span></div>
            <h3 className="mt-4 text-sm font-extrabold">{item.name}</h3><p className="mt-1 text-[10px] font-semibold text-slate-500">{item.category} · {item.canteen} · ~{item.prep_minutes ?? 4}m prep</p>
            <div className="mt-4 flex items-center justify-between"><span className="text-sm font-extrabold">₹{item.price}</span>{cart[item.id] ? <div className="flex items-center gap-3 rounded-lg border border-orange-200 px-2 py-1 text-sm font-extrabold text-swiggy-orange"><button onClick={() => setCart((value) => ({ ...value, [item.id]: Math.max(0, (value[item.id] ?? 0)-1) }))}>−</button><span>{cart[item.id]}</span><button onClick={() => setCart((value) => ({ ...value, [item.id]: (value[item.id] ?? 0)+1 }))}>+</button></div> : <button onClick={() => setCart((value) => ({ ...value, [item.id]: 1 }))} className="rounded-lg border border-orange-200 px-4 py-1.5 text-xs font-extrabold text-swiggy-orange hover:bg-orange-50">ADD</button>}</div>
          </article>)}
          {!items.length && <div className="rounded-2xl bg-slate-50 p-6 text-xs text-slate-500">{menu.length ? `All items at ${canteen} are currently paused / sold out.` : 'Loading campus menu…'}</div>}
        </div>
      </section>
      <aside className="space-y-4">
        <section className="rounded-2xl border border-slate-100 bg-white p-5 shadow-card"><div className="flex items-center justify-between"><h2 className="text-sm font-extrabold">Your campus cart</h2><span className="rounded-full bg-orange-50 px-2.5 py-1 text-[10px] font-extrabold text-swiggy-orange">{count} items</span></div>
          <label className="mt-4 block text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Drop-off point<select value={destination} onChange={(event) => setDestination(event.target.value)} className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs font-bold normal-case tracking-normal text-slate-800 outline-none focus:border-swiggy-orange">{destinations.map((place) => <option key={place}>{place}</option>)}</select></label>
          {utilization?.peak_surge_active && (
            <label className="mt-3 block text-[10px] font-extrabold uppercase tracking-wider text-amber-800">
              Peak-hour delivery slot
              <select value={deliverySlot} onChange={(event) => setDeliverySlot(event.target.value)} className="mt-1.5 w-full rounded-xl border border-amber-300 bg-amber-50 px-3 py-2.5 text-xs font-bold normal-case tracking-normal text-amber-950 outline-none">
                {utilization.delivery_slots.map((slot) => (
                  <option key={slot.id} value={slot.id}>{slot.label} ({slot.note})</option>
                ))}
              </select>
            </label>
          )}
          <div className="mt-4 space-y-2 border-t border-slate-100 pt-3 text-xs"><div className="flex justify-between text-slate-500"><span>Item total</span><span>₹{subtotal}</span></div><div className="flex justify-between text-slate-500"><span>Campus delivery</span><span>₹{count ? 25 : 0}</span></div><div className="flex justify-between border-t border-slate-100 pt-2 text-sm font-extrabold"><span>To pay</span><span>₹{total}</span></div></div>
          {activeOrder ? (
            <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">
              <div className="font-extrabold">Active order #{activeOrder.id} in progress</div>
              <p className="mt-1 text-[11px] text-amber-900">One person can place only one active order at a time.</p>
              <button type="button" onClick={() => setTrackerId(activeOrder.id)} className="mt-2.5 w-full rounded-lg bg-amber-900 px-3 py-2 text-[11px] font-extrabold text-white hover:bg-amber-950">
                {activeOrder.payment_status === 'UNPAID' && (activeOrder.status === 'PLACED' || activeOrder.status === 'AVAILABLE_PENDING_PAYMENT')
                  ? `Pay ₹${activeOrder.total} / Manage #${activeOrder.id}`
                  : `View Order #${activeOrder.id}`}
              </button>
            </div>
          ) : (
            <div className="mt-4 space-y-2.5">
              <div>
                <div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Pay via UPI</div>
                <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                  {paymentOptions.map((opt) => {
                    const active = selectedUpiOption === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setSelectedUpiOption(opt.id)}
                        className={`rounded-xl border px-2.5 py-2 text-left text-[11px] font-extrabold transition ${
                          active ? 'border-swiggy-orange bg-orange-50 text-swiggy-orange' : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
                {selectedUpiOption === 'UPI ID' && (
                  <input
                    value={customUpiId}
                    onChange={(event) => setCustomUpiId(event.target.value)}
                    placeholder="yourname@okicici / @ybl"
                    className="mt-2 w-full rounded-xl border border-slate-200 px-3 py-2 text-xs outline-none focus:border-swiggy-orange"
                  />
                )}
              </div>
              <button disabled={!count || busy} onClick={() => void placeOrder(true)} className="w-full rounded-xl bg-swiggy-orange py-3 text-xs font-extrabold text-white transition hover:bg-orange-600 disabled:cursor-not-allowed disabled:opacity-40">
                {busy ? 'Opening UPI checkout…' : count ? `PAY ₹${total} WITH ${selectedUpiOption.toUpperCase()}` : `PAY WITH ${selectedUpiOption.toUpperCase()}`}
              </button>
              <button disabled={!count || busy} onClick={() => void placeOrder(false)} className="w-full rounded-xl border border-slate-200 bg-white py-2.5 text-[11px] font-bold text-slate-600 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40">
                Place order first (pay later)
              </button>
              <p className="text-center text-[9px] text-slate-400">
                {paymentConfig?.mode === 'razorpay'
                  ? <span className="font-bold text-emerald-700">Razorpay {paymentConfig.key_mode === 'live' ? 'Live' : 'Test'} Connected</span>
                  : paymentConfig?.mode === 'direct_upi'
                    ? <span className="font-bold text-teal-700">Direct UPI ({paymentConfig.merchant_vpa})</span>
                    : <span className="font-bold text-amber-700">In-App UPI Checkout · Add MERCHANT_UPI_VPA in backend/.env for real QR</span>}
              </p>
            </div>
          )}
        </section>
        <section className="rounded-2xl border border-slate-100 bg-white p-5 shadow-card"><div className="flex items-center justify-between"><h2 className="text-sm font-extrabold">Recent orders</h2><button onClick={() => void onRefresh()} className="text-[10px] font-bold text-swiggy-orange">Refresh</button></div>
          <div className="mt-3 space-y-2">{orders.map((order) => <button key={order.id} onClick={() => setTrackerId(order.id)} className="flex w-full items-center justify-between gap-3 rounded-xl bg-slate-50 p-3 text-left hover:bg-orange-50"><span><span className="block text-xs font-extrabold">#{order.id} · {order.canteen}</span><span className="mt-1 block text-[10px] text-slate-500">{order.destination} · {order.payment_status === 'PAID' ? `Paid (${order.payment_app ?? 'UPI'})` : order.payment_status === 'PENDING_VERIFICATION' ? `Verifying UTR ${order.payment_utr ?? ''}` : 'Unpaid'}</span></span><span className={`rounded-full px-2 py-1 text-[9px] font-extrabold ${order.status === 'CANCELLED' ? 'bg-red-100 text-red-700' : order.status === 'DELIVERED' ? 'bg-emerald-100 text-emerald-700' : 'bg-orange-100 text-orange-700'}`}>{order.status.replaceAll('_', ' ')}</span></button>)}{!orders.length && <p className="py-3 text-xs text-slate-400">Your placed orders will appear here.</p>}</div>
        </section>
      </aside>
    </div>
    {trackerOrder && <OrderTrackerModal token={session.token} order={trackerOrder} orders={orders} campus={campus} live={live} onClose={() => setTrackerId(null)} onRefresh={onRefresh} />}
    {pendingCheckout && (
      <UpiPaymentModal
        order={pendingCheckout.order}
        paymentSession={pendingCheckout.paymentSession}
        busy={busy}
        initialApp={selectedUpiOption === 'UPI ID' ? 'Google Pay' : selectedUpiOption}
        initialTab={selectedUpiOption === 'UPI ID' ? 'vpa' : 'apps'}
        initialUpiId={customUpiId}
        onConfirm={confirmSandboxPayment}
        onSubmitUtr={submitDirectUtr}
        onClose={() => {
          if (!busy) {
            const orderId = pendingCheckout.order.id;
            setPendingCheckout(null);
            setTrackerId(orderId);
          }
        }}
      />
    )}
  </div>;
}
