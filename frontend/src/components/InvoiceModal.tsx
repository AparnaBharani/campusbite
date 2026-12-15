import type { Order } from '../types';

interface Props {
  order: Order | null;
  onClose: () => void;
}

export default function InvoiceModal({ order, onClose }: Props) {
  if (!order) return null;

  const itemTotal = order.items.reduce((sum, item) => sum + item.unit_price * item.quantity, 0);
  const packaging = order.packaging_fee ?? 0;
  const delivery = order.delivery_fee ?? Math.max(0, order.total - itemTotal);
  const gst = order.gst_amount ?? 0;
  const discount = order.discount_amount ?? 0;
  const tip = order.rider_tip ?? 0;
  const walletUsed = order.wallet_used ?? 0;
  const grandTotal = order.grand_total || (itemTotal + packaging + delivery + gst + tip - discount);

  function downloadReceipt() {
    if (!order) return;
    const lines = [
      `SWIGGY CAMPUS CONNECT · TAX INVOICE`,
      `Order ID: #${order.id}`,
      `Date: ${new Date(order.created_at).toLocaleString()}`,
      `Outlet: ${order.canteen}`,
      `Drop-off: ${order.destination}`,
      `Status: ${order.status}`,
      `----------------------------------------`,
      ...order.items.map((i) => {
        const custom = [i.variant_label, ...(i.addons ?? []).map((a) => a.name)].filter(Boolean).join(', ');
        return `${i.name}${custom ? ` (${custom})` : ''} x${i.quantity}  Rs.${i.unit_price * i.quantity}`;
      }),
      `----------------------------------------`,
      `Item Total:        Rs.${itemTotal}`,
      `Packaging Fee:     Rs.${packaging}`,
      `Delivery Fee:      Rs.${delivery}`,
      `Restaurant GST 5%: Rs.${gst}`,
      discount > 0 ? `Coupon (${order.coupon_code ?? 'PROMO'}): -Rs.${discount}` : '',
      tip > 0 ? `Rider Tip:         Rs.${tip}` : '',
      walletUsed > 0 ? `Wallet Applied:    -Rs.${walletUsed}` : '',
      `Grand Total:       Rs.${grandTotal}`,
      `Payment Status:    ${order.payment_status} (${order.payment_app ?? order.payment_channel ?? 'UPI'})`,
      order.payment_id ? `Payment Ref:       ${order.payment_id}` : '',
      order.payment_utr ? `UPI UTR:           ${order.payment_utr}` : '',
      order.refund_status === 'CREDITED_TO_WALLET' ? `Refund Credited:   Rs.${order.refund_amount} to Campus Wallet` : '',
    ].filter(Boolean);

    const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `SwiggyCampus-Invoice-${order.id}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div
      className="fixed inset-0 z-[70] grid place-items-center bg-swiggy-ink/65 p-4 backdrop-blur-sm"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <section role="dialog" aria-modal="true" aria-labelledby="invoice-title" className="w-full max-w-lg overflow-hidden rounded-3xl bg-white shadow-2xl">
        <header className="flex items-center justify-between border-b border-slate-100 bg-swiggy-ink px-6 py-4 text-white">
          <div>
            <div className="text-[10px] font-extrabold uppercase tracking-wider text-swiggy-orange">Itemized Tax Receipt</div>
            <h2 id="invoice-title" className="font-display text-lg font-extrabold">Invoice · Order #{order.id}</h2>
          </div>
          <button type="button" onClick={onClose} aria-label="Close invoice" className="grid h-8 w-8 place-items-center rounded-full bg-white/10 text-lg text-white hover:bg-white/20">
            ×
          </button>
        </header>

        <div className="max-h-[70vh] space-y-4 overflow-y-auto p-6 text-xs">
          <div className="grid grid-cols-2 gap-3 rounded-2xl bg-slate-50 p-3.5">
            <div>
              <div className="text-[10px] font-extrabold uppercase text-swiggy-slate">From Canteen</div>
              <div className="mt-0.5 font-extrabold text-swiggy-ink">{order.canteen}</div>
            </div>
            <div>
              <div className="text-[10px] font-extrabold uppercase text-swiggy-slate">Deliver To</div>
              <div className="mt-0.5 font-extrabold text-swiggy-ink">{order.destination}</div>
            </div>
            <div>
              <div className="text-[10px] font-extrabold uppercase text-swiggy-slate">Placed On</div>
              <div className="mt-0.5 font-semibold text-swiggy-charcoal">{new Date(order.created_at).toLocaleString()}</div>
            </div>
            <div>
              <div className="text-[10px] font-extrabold uppercase text-swiggy-slate">Payment Mode</div>
              <div className="mt-0.5 font-semibold text-swiggy-charcoal">{order.payment_app ?? order.payment_channel?.toUpperCase() ?? 'UPI'} · {order.payment_status}</div>
            </div>
          </div>

          <div className="divide-y divide-slate-100 rounded-2xl border border-slate-200 px-4">
            {order.items.map((item, idx) => (
              <div key={`${item.item_id}-${idx}`} className="flex items-start justify-between gap-2 py-3">
                <div>
                  <div className="font-extrabold text-swiggy-ink">{item.name} × {item.quantity}</div>
                  {(item.variant_label || (item.addons && item.addons.length > 0)) && (
                    <div className="mt-0.5 text-[11px] text-swiggy-slate">
                      {[item.variant_label, ...(item.addons ?? []).map((a) => a.name)].filter(Boolean).join(' · ')}
                    </div>
                  )}
                </div>
                <div className="font-extrabold text-swiggy-ink">₹{item.unit_price * item.quantity}</div>
              </div>
            ))}
          </div>

          <div className="space-y-1.5 rounded-2xl border border-dashed border-slate-200 p-4">
            <div className="flex justify-between"><span>Item Total</span><span>₹{itemTotal}</span></div>
            <div className="flex justify-between"><span>Packaging Charges</span><span>₹{packaging}</span></div>
            <div className="flex justify-between"><span>Delivery Fee</span><span>{delivery === 0 ? 'FREE' : `₹${delivery}`}</span></div>
            <div className="flex justify-between"><span>Taxes &amp; GST (5%)</span><span>₹{gst}</span></div>
            {discount > 0 && <div className="flex justify-between font-bold text-swiggy-green"><span>Coupon ({order.coupon_code})</span><span>−₹{discount}</span></div>}
            {tip > 0 && <div className="flex justify-between"><span>Rider Tip</span><span>₹{tip}</span></div>}
            {walletUsed > 0 && <div className="flex justify-between font-bold text-swiggy-green"><span>Campus Wallet</span><span>−₹{walletUsed}</span></div>}
            <div className="flex justify-between border-t border-slate-200 pt-2 text-sm font-extrabold text-swiggy-ink">
              <span>Grand Total</span>
              <span>₹{grandTotal}</span>
            </div>
          </div>

          {order.refund_status === 'CREDITED_TO_WALLET' && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 font-bold text-emerald-900">
              Refund of ₹{order.refund_amount} credited automatically to your Campus Wallet.
            </div>
          )}
        </div>

        <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 px-6 py-4">
          <button
            type="button"
            onClick={() => window.print()}
            className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-extrabold text-swiggy-charcoal hover:bg-slate-50"
          >
            Print Receipt
          </button>
          <button
            type="button"
            onClick={downloadReceipt}
            className="rounded-xl bg-swiggy-orange px-4 py-2 text-xs font-extrabold text-white hover:bg-[#e64800]"
          >
            Download Invoice (.txt)
          </button>
        </footer>
      </section>
    </div>
  );
}
