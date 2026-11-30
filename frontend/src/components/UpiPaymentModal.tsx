import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import type { Order, PaymentOrderSession, VerifyPaymentPayload } from '../types';

interface Props {
  order: Order;
  paymentSession: PaymentOrderSession;
  busy: boolean;
  onConfirm: (payload: VerifyPaymentPayload) => Promise<void>;
  onClose: () => void;
}

const upiApps = [
  { id: 'Google Pay', label: 'Google Pay', short: 'GPay', accent: 'bg-blue-50 text-blue-700 border-blue-200', badge: 'G' },
  { id: 'PhonePe', label: 'PhonePe', short: 'PhonePe', accent: 'bg-purple-50 text-purple-700 border-purple-200', badge: 'Pe' },
  { id: 'Paytm', label: 'Paytm UPI', short: 'Paytm', accent: 'bg-sky-50 text-sky-700 border-sky-200', badge: 'P' },
  { id: 'BHIM UPI', label: 'BHIM / Any UPI', short: 'BHIM', accent: 'bg-emerald-50 text-emerald-700 border-emerald-200', badge: 'B' },
] as const;

export default function UpiPaymentModal({ order, paymentSession, busy, onConfirm, onClose }: Props) {
  const [selectedApp, setSelectedApp] = useState<string>('Google Pay');
  const [tab, setTab] = useState<'apps' | 'qr' | 'vpa'>('apps');
  const [upiId, setUpiId] = useState('student@okicici');
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [localError, setLocalError] = useState('');

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(paymentSession.upi_uri, { width: 196, margin: 1 })
      .then((url) => { if (active) setQrDataUrl(url); })
      .catch(() => { if (active) setQrDataUrl(''); });
    return () => { active = false; };
  }, [paymentSession.upi_uri]);

  async function submitSandboxPayment() {
    setLocalError('');
    if (!paymentSession.sandbox_payment_id || !paymentSession.sandbox_signature) {
      setLocalError('Missing sandbox payment token. Please retry.');
      return;
    }
    const cleanVpa = upiId.trim();
    if (tab === 'vpa' && (!cleanVpa.includes('@') || cleanVpa.includes(' ') || cleanVpa.length < 5)) {
      setLocalError('Enter a valid UPI ID (for example: name@okaxis)');
      return;
    }

    const appLabel = tab === 'qr' ? 'UPI QR' : tab === 'vpa' ? 'UPI ID' : selectedApp;
    await onConfirm({
      gateway_order_id: paymentSession.gateway_order_id,
      payment_id: paymentSession.sandbox_payment_id,
      signature: paymentSession.sandbox_signature,
      payment_app: appLabel,
      upi_id: tab === 'vpa' ? cleanVpa : undefined,
    });
  }

  return (
    <div
      className="fixed inset-0 z-[60] grid place-items-center bg-slate-950/65 p-4 backdrop-blur-sm"
      onMouseDown={(event) => event.target === event.currentTarget && !busy && onClose()}
    >
      <section role="dialog" aria-modal="true" aria-labelledby="upi-modal-title" className="w-full max-w-md overflow-hidden rounded-3xl bg-white shadow-2xl">
        <header className="bg-gradient-to-r from-[#1D263B] to-[#2B3A55] px-6 py-5 text-white">
          <div className="flex items-start justify-between gap-3">
            <div>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-400/20 px-2.5 py-0.5 text-[10px] font-extrabold uppercase tracking-wider text-amber-200">
                Razorpay UPI Sandbox
              </span>
              <h3 id="upi-modal-title" className="mt-2 text-lg font-extrabold">Pay ₹{order.total}</h3>
              <p className="mt-0.5 text-xs text-slate-300">{paymentSession.description} · VPA: {paymentSession.merchant_vpa}</p>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              aria-label="Close payment modal"
              className="grid h-8 w-8 place-items-center rounded-full bg-white/10 text-lg text-white hover:bg-white/20 disabled:opacity-40"
            >
              ×
            </button>
          </div>
        </header>

        <div className="space-y-4 p-6">
          <div className="grid grid-cols-3 gap-1 rounded-xl bg-slate-100 p-1 text-xs font-bold">
            <button
              type="button"
              onClick={() => setTab('apps')}
              className={`rounded-lg py-2 transition ${tab === 'apps' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
            >
              UPI Apps
            </button>
            <button
              type="button"
              onClick={() => setTab('qr')}
              className={`rounded-lg py-2 transition ${tab === 'qr' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
            >
              Scan QR
            </button>
            <button
              type="button"
              onClick={() => setTab('vpa')}
              className={`rounded-lg py-2 transition ${tab === 'vpa' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
            >
              UPI ID
            </button>
          </div>

          {tab === 'apps' && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2.5">
                {upiApps.map((app) => {
                  const active = selectedApp === app.id;
                  return (
                    <button
                      key={app.id}
                      type="button"
                      onClick={() => setSelectedApp(app.id)}
                      className={`flex items-center gap-3 rounded-2xl border p-3 text-left transition ${
                        active ? 'border-swiggy-orange bg-orange-50/70 ring-2 ring-orange-100' : 'border-slate-200 hover:border-slate-300'
                      }`}
                    >
                      <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl border text-xs font-extrabold ${app.accent}`}>
                        {app.badge}
                      </span>
                      <span>
                        <span className="block text-xs font-extrabold text-slate-800">{app.label}</span>
                        <span className="block text-[10px] text-slate-500">Instant UPI</span>
                      </span>
                    </button>
                  );
                })}
              </div>
              <a
                href={paymentSession.upi_uri}
                className="block rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-center text-[11px] font-bold text-slate-700 hover:bg-slate-100"
              >
                Open UPI app directly on mobile (`upi://pay`) ↗
              </a>
            </div>
          )}

          {tab === 'qr' && (
            <div className="flex flex-col items-center rounded-2xl border border-slate-100 bg-slate-50 p-4 text-center">
              {qrDataUrl ? (
                <img src={qrDataUrl} alt="UPI Payment QR Code" className="h-44 w-44 rounded-xl border border-slate-200 bg-white p-2" />
              ) : (
                <div className="grid h-44 w-44 place-items-center rounded-xl bg-white text-xs text-slate-400">Generating QR…</div>
              )}
              <p className="mt-3 text-xs font-bold text-slate-700">Scan with Google Pay, PhonePe, Paytm or BHIM</p>
              <p className="mt-1 text-[10px] text-slate-500">Payee: {paymentSession.merchant_vpa} · ₹{order.total}</p>
            </div>
          )}

          {tab === 'vpa' && (
            <div className="space-y-2">
              <label className="block text-xs font-bold text-slate-700">
                Enter your UPI ID / VPA
                <input
                  value={upiId}
                  onChange={(event) => setUpiId(event.target.value)}
                  placeholder="yourname@okaxis"
                  className="mt-1.5 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm outline-none focus:border-swiggy-orange focus:ring-4 focus:ring-orange-100"
                />
              </label>
              <p className="text-[11px] text-slate-500">Supports @okicici, @okaxis, @ybl, @paytm, @ibl, @upi</p>
            </div>
          )}

          {localError && <div role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">{localError}</div>}

          <button
            type="button"
            disabled={busy}
            onClick={() => void submitSandboxPayment()}
            className="w-full rounded-xl bg-swiggy-orange py-3.5 text-sm font-extrabold text-white shadow-sm transition hover:bg-orange-600 disabled:opacity-60"
          >
            {busy ? 'Verifying payment…' : `Authorize & Pay ₹${order.total} (${tab === 'apps' ? selectedApp : tab === 'qr' ? 'UPI QR' : 'UPI ID'})`}
          </button>

          <p className="text-center text-[10px] leading-relaxed text-slate-400">
            Sandbox test mode is active because <code className="rounded bg-slate-100 px-1 py-0.5 text-slate-600">RAZORPAY_KEY_ID</code> is not set in <code className="rounded bg-slate-100 px-1 py-0.5 text-slate-600">backend/.env</code>.
          </p>
        </div>
      </section>
    </div>
  );
}
