import { useEffect, useState } from 'react';
import { createSupportTicket, listSupportTickets } from '../api';
import type { Order, SupportTicket } from '../types';

interface Props {
  open: boolean;
  token: string;
  orders: Order[];
  initialOrderId?: string | null;
  onClose: () => void;
}

const CATEGORIES = [
  { id: 'MISSING_ITEM', label: 'Missing / Wrong Item' },
  { id: 'LATE_DELIVERY', label: 'Order Delayed' },
  { id: 'CANCEL_REFUND', label: 'Cancel / Refund Help' },
  { id: 'PAYMENT_ISSUE', label: 'UPI / Wallet / Payment Issue' },
  { id: 'QUALITY_ISSUE', label: 'Food Quality / Packaging' },
] as const;

export default function SupportModal({ open, token, orders, initialOrderId, onClose }: Props) {
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [orderId, setOrderId] = useState(initialOrderId ?? '');
  const [category, setCategory] = useState<string>('MISSING_ITEM');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    if (initialOrderId) setOrderId(initialOrderId);
    listSupportTickets(token).then(setTickets).catch(() => {});
  }, [open, token, initialOrderId]);

  if (!open) return null;

  async function submitTicket() {
    if (message.trim().length < 4) {
      setError('Describe the issue briefly (at least 4 characters).');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const created = await createSupportTicket(token, {
        order_id: orderId || null,
        category,
        message: message.trim(),
      });
      setTickets((prev) => [created, ...prev]);
      setMessage('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create support ticket');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-[70] grid place-items-center bg-swiggy-ink/65 p-4 backdrop-blur-sm"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <section role="dialog" aria-modal="true" aria-labelledby="support-title" className="flex max-h-[88vh] w-full max-w-xl flex-col overflow-hidden rounded-3xl bg-white shadow-2xl">
        <header className="flex items-center justify-between border-b border-slate-100 bg-swiggy-ink px-6 py-4 text-white">
          <div>
            <div className="text-[10px] font-extrabold uppercase tracking-wider text-swiggy-orange">Swiggy Campus Care</div>
            <h2 id="support-title" className="font-display text-lg font-extrabold">Help &amp; Support Center</h2>
          </div>
          <button type="button" onClick={onClose} aria-label="Close support" className="grid h-8 w-8 place-items-center rounded-full bg-white/10 text-lg text-white hover:bg-white/20">
            ×
          </button>
        </header>

        <div className="space-y-5 overflow-y-auto p-6 text-xs">
          <div className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50/80 p-4">
            <div className="font-extrabold text-swiggy-ink">Raise a Support Request</div>
            <div className="grid gap-2.5 sm:grid-cols-2">
              <label className="block text-[10px] font-extrabold uppercase tracking-wider text-swiggy-slate">
                Issue Category
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-swiggy-ink"
                >
                  {CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                </select>
              </label>
              <label className="block text-[10px] font-extrabold uppercase tracking-wider text-swiggy-slate">
                Related Order (Optional)
                <select
                  value={orderId}
                  onChange={(e) => setOrderId(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-swiggy-ink"
                >
                  <option value="">General campus query</option>
                  {orders.slice(0, 10).map((o) => (
                    <option key={o.id} value={o.id}>#{o.id} · {o.canteen} (₹{o.total})</option>
                  ))}
                </select>
              </label>
            </div>
            <textarea
              rows={3}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="Explain what went wrong (missing chutney, cold item, UTR pending, refund check)…"
              className="w-full rounded-xl border border-slate-200 bg-white p-3 text-xs text-swiggy-ink outline-none focus:border-swiggy-orange"
            />
            {error && <p className="font-bold text-red-600">{error}</p>}
            <button
              type="button"
              disabled={busy}
              onClick={() => void submitTicket()}
              className="rounded-xl bg-swiggy-orange px-5 py-2.5 text-xs font-extrabold text-white hover:bg-[#e64800] disabled:opacity-60"
            >
              {busy ? 'Submitting…' : 'Submit Support Ticket'}
            </button>
          </div>

          <div>
            <div className="mb-2 text-[10px] font-extrabold uppercase tracking-wider text-swiggy-slate">Your Support Tickets ({tickets.length})</div>
            <div className="space-y-2.5">
              {tickets.map((t) => (
                <div key={t.id} className="rounded-2xl border border-slate-200 p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-extrabold text-swiggy-ink">#{t.id} · {t.category.replaceAll('_', ' ')}{t.order_id ? ` (Order #${t.order_id})` : ''}</span>
                    <span className={`rounded-full px-2.5 py-0.5 text-[10px] font-extrabold ${
                      t.status === 'RESOLVED' ? 'bg-emerald-100 text-swiggy-green' : 'bg-amber-100 text-amber-900'
                    }`}>
                      {t.status}
                    </span>
                  </div>
                  <p className="mt-1 text-swiggy-charcoal">{t.message}</p>
                  {(t.resolution_note || t.refund_credited > 0) && (
                    <div className="mt-2 rounded-xl bg-emerald-50 px-3 py-2 text-[11px] font-bold text-emerald-900">
                      {t.resolution_note} {t.refund_credited > 0 ? `· +₹${t.refund_credited} credited to Wallet` : ''}
                    </div>
                  )}
                </div>
              ))}
              {!tickets.length && <p className="text-swiggy-slate">No support tickets raised yet.</p>}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
