import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import type { Order, PaymentOrderSession, SubmitUtrPayload, VerifyPaymentPayload } from '../types';

interface Props {
  order: Order;
  paymentSession: PaymentOrderSession;
  busy: boolean;
  initialApp?: string;
  initialTab?: 'apps' | 'qr' | 'vpa' | 'card' | 'netbanking';
  initialUpiId?: string;
  onConfirm: (payload: VerifyPaymentPayload) => Promise<void>;
  onSubmitUtr?: (payload: SubmitUtrPayload) => Promise<void>;
  onClose: () => void;
}

const upiApps = [
  { id: 'Google Pay', label: 'Google Pay', accent: 'bg-blue-50 text-blue-700 border-blue-200', badge: 'G', scheme: 'tez://upi/pay?' },
  { id: 'PhonePe', label: 'PhonePe', accent: 'bg-purple-50 text-purple-700 border-purple-200', badge: 'Pe', scheme: 'phonepe://pay?' },
  { id: 'Paytm', label: 'Paytm UPI', accent: 'bg-sky-50 text-sky-700 border-sky-200', badge: 'P', scheme: 'paytmmp://pay?' },
  { id: 'BHIM UPI', label: 'BHIM / Any UPI', accent: 'bg-emerald-50 text-emerald-700 border-emerald-200', badge: 'B', scheme: 'upi://pay?' },
] as const;

export default function UpiPaymentModal({ order, paymentSession, busy, initialApp, initialTab, initialUpiId, onConfirm, onSubmitUtr, onClose }: Props) {
  const isDirectUpi = paymentSession.mode === 'direct_upi';
  const [selectedApp, setSelectedApp] = useState<string>(initialApp || 'Google Pay');
  const [tab, setTab] = useState<'apps' | 'qr' | 'vpa' | 'card' | 'netbanking'>(isDirectUpi ? 'qr' : (initialTab || 'apps'));
  const [cardLast4, setCardLast4] = useState('4242');
  const [selectedBank, setSelectedBank] = useState('SBI NetBanking');
  const [upiId, setUpiId] = useState(initialUpiId || '');
  const [utr, setUtr] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [localError, setLocalError] = useState('');

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(paymentSession.upi_uri, { width: 208, margin: 1 })
      .then((url) => { if (active) setQrDataUrl(url); })
      .catch(() => { if (active) setQrDataUrl(''); });
    return () => { active = false; };
  }, [paymentSession.upi_uri]);

  const upiQuery = paymentSession.upi_uri.replace(/^upi:\/\/pay\?/, '');
  const selectedAppObj = upiApps.find((app) => app.id === selectedApp) ?? upiApps[0];
  const deepLink = `${selectedAppObj.scheme}${upiQuery}`;

  async function submitDirectUtr() {
    setLocalError('');
    if (!onSubmitUtr) {
      setLocalError('Direct UPI submission handler is missing.');
      return;
    }
    if (!paymentSession.sandbox_signature) {
      setLocalError('Payment session token expired. Reopen checkout.');
      return;
    }
    const cleanUtr = utr.trim();
    if (!/^\d{12}$/.test(cleanUtr) || new Set(cleanUtr).size <= 1 || cleanUtr === '123456789012') {
      setLocalError('Enter the genuine 12-digit UPI UTR / Reference number from your GPay/PhonePe receipt.');
      return;
    }
    const cleanVpa = upiId.trim();
    if (cleanVpa && (!cleanVpa.includes('@') || cleanVpa.includes(' ') || cleanVpa.length < 5)) {
      setLocalError('Enter a valid payer UPI ID (or leave blank).');
      return;
    }
    await onSubmitUtr({
      gateway_order_id: paymentSession.gateway_order_id,
      session_token: paymentSession.sandbox_signature,
      utr: cleanUtr,
      payment_app: selectedApp,
      upi_id: cleanVpa || undefined,
    });
  }

  async function submitSandboxPayment() {
    setLocalError('');
    if (!paymentSession.sandbox_payment_id || !paymentSession.sandbox_signature) {
      setLocalError('Missing sandbox payment token. Please retry.');
      return;
    }
    const cleanVpa = (upiId.trim() || 'student@okicici');
    if (tab === 'vpa' && (!cleanVpa.includes('@') || cleanVpa.includes(' ') || cleanVpa.length < 5)) {
      setLocalError('Enter a valid UPI ID (for example: name@okaxis)');
      return;
    }

    const appLabel = tab === 'qr'
      ? 'UPI QR'
      : tab === 'vpa'
        ? 'UPI ID'
        : tab === 'card'
          ? `Card ••${cardLast4 || '4242'}`
          : tab === 'netbanking'
            ? selectedBank
            : selectedApp;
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
      <section role="dialog" aria-modal="true" aria-labelledby="upi-modal-title" className="max-h-[94vh] w-full max-w-md overflow-y-auto rounded-3xl bg-white shadow-2xl">
        <header className={`px-6 py-5 text-white ${isDirectUpi ? 'bg-gradient-to-r from-[#0F766E] to-[#115E59]' : 'bg-gradient-to-r from-[#1D263B] to-[#2B3A55]'}`}>
          <div className="flex items-start justify-between gap-3">
            <div>
              <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[10px] font-extrabold uppercase tracking-wider ${isDirectUpi ? 'bg-emerald-300/20 text-emerald-100' : 'bg-amber-400/20 text-amber-200'}`}>
                {isDirectUpi ? 'Verified Merchant UPI QR' : 'Razorpay UPI Sandbox'}
              </span>
              <h3 id="upi-modal-title" className="mt-2 text-lg font-extrabold">Pay ₹{order.total}</h3>
              <p className="mt-0.5 text-xs text-white/80">{paymentSession.description} · Pay to: <strong>{paymentSession.merchant_vpa}</strong></p>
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

        {isDirectUpi ? (
          <div className="space-y-4 p-6">
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50/70 p-3 text-xs text-emerald-950">
              <div className="font-extrabold">Pay only to verified UPI ID: <span className="font-mono">{paymentSession.merchant_vpa}</span></div>
              <p className="mt-1 text-[11px] text-emerald-800">Amount ₹{order.total} is locked in the QR &amp; app link. The canteen verifies your 12-digit UTR before dispatching the rider.</p>
            </div>

            <div className="flex flex-col items-center rounded-2xl border border-slate-100 bg-slate-50 p-4 text-center">
              {qrDataUrl ? (
                <img src={qrDataUrl} alt="Real UPI Payment QR Code" className="h-44 w-44 rounded-xl border border-slate-200 bg-white p-2" />
              ) : (
                <div className="grid h-44 w-44 place-items-center rounded-xl bg-white text-xs text-slate-400">Generating QR…</div>
              )}
              <p className="mt-2.5 text-xs font-bold text-slate-800">Scan with Google Pay, PhonePe, Paytm or BHIM</p>
              <div className="mt-3 grid w-full grid-cols-2 gap-2">
                {upiApps.map((app) => (
                  <a
                    key={app.id}
                    href={`${app.scheme}${upiQuery}`}
                    onClick={() => setSelectedApp(app.id)}
                    className={`flex items-center justify-center gap-2 rounded-xl border px-3 py-2 text-xs font-extrabold transition ${
                      selectedApp === app.id ? 'border-swiggy-orange bg-orange-50 text-slate-900' : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <span className={`grid h-6 w-6 place-items-center rounded-lg border text-[10px] ${app.accent}`}>{app.badge}</span>
                    <span>{app.label} ↗</span>
                  </a>
                ))}
              </div>
              <a href={deepLink} className="mt-2 text-[11px] font-bold text-teal-700 underline">
                Open {selectedApp} directly on mobile
              </a>
            </div>

            <div className="space-y-3 rounded-2xl border border-slate-200 p-4">
              <label className="block text-xs font-extrabold text-slate-800">
                12-digit UPI UTR / Reference No. (after paying)
                <input
                  value={utr}
                  onChange={(event) => setUtr(event.target.value.replace(/\D/g, '').slice(0, 12))}
                  inputMode="numeric"
                  maxLength={12}
                  placeholder="e.g. 433512345678"
                  className="mt-1.5 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 font-mono text-sm tracking-wider outline-none focus:border-swiggy-orange focus:ring-4 focus:ring-orange-100"
                />
              </label>
              <label className="block text-[11px] font-bold text-slate-600">
                Your UPI ID (optional, helps canteen match faster)
                <input
                  value={upiId}
                  onChange={(event) => setUpiId(event.target.value)}
                  placeholder="yourname@okicici"
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-xs outline-none focus:border-swiggy-orange"
                />
              </label>
            </div>

            {localError && <div role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">{localError}</div>}

            <button
              type="button"
              disabled={busy || utr.trim().length !== 12}
              onClick={() => void submitDirectUtr()}
              className="w-full rounded-xl bg-swiggy-orange py-3.5 text-sm font-extrabold text-white shadow-sm transition hover:bg-orange-600 disabled:opacity-50"
            >
              {busy ? 'Submitting UTR…' : `Submit UTR & Request Verification (₹${order.total})`}
            </button>
          </div>
        ) : (
          <div className="space-y-4 p-6">
            <div className="grid grid-cols-5 gap-1 rounded-xl bg-slate-100 p-1 text-[11px] font-bold">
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
              <button
                type="button"
                onClick={() => setTab('card')}
                className={`rounded-lg py-2 transition ${tab === 'card' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
              >
                Card
              </button>
              <button
                type="button"
                onClick={() => setTab('netbanking')}
                className={`rounded-lg py-2 transition ${tab === 'netbanking' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
              >
                NetBank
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
              </div>
            )}

            {tab === 'qr' && (
              <div className="flex flex-col items-center rounded-2xl border border-amber-200 bg-amber-50 p-4 text-center">
                <div className="rounded-xl bg-white px-3 py-2 text-xs font-extrabold text-amber-900">Sandbox Mode — Real Phone Scan Disabled</div>
                <p className="mt-2 text-xs text-amber-900">
                  To scan a real Google Pay QR code on your phone, set <code className="rounded bg-white px-1.5 py-0.5 font-mono text-[11px]">MERCHANT_UPI_VPA=your-gpay-id@okicici</code> in <code className="rounded bg-white px-1.5 py-0.5 font-mono text-[11px]">backend/.env</code> and refresh.
                </p>
                <p className="mt-2 text-[11px] text-amber-800">Or click the button below to complete a Sandbox demo payment.</p>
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

            {tab === 'card' && (
              <div className="space-y-2.5 rounded-2xl border border-slate-200 bg-slate-50 p-4">
                <div className="text-xs font-extrabold text-slate-800">Sandbox Debit / Credit Card</div>
                <label className="block text-[11px] font-bold text-slate-600">
                  Test Card Last 4 Digits (Visa / Mastercard / RuPay)
                  <input
                    value={cardLast4}
                    onChange={(e) => setCardLast4(e.target.value.replace(/\D/g, '').slice(0, 4))}
                    maxLength={4}
                    placeholder="4242"
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-mono text-sm outline-none focus:border-swiggy-orange"
                  />
                </label>
                <p className="text-[10px] text-slate-500">Set RAZORPAY_KEY_ID in backend/.env to launch live Razorpay Card checkout.</p>
              </div>
            )}

            {tab === 'netbanking' && (
              <div className="space-y-2 rounded-2xl border border-slate-200 bg-slate-50 p-4">
                <div className="text-xs font-extrabold text-slate-800">Select Bank (Sandbox NetBanking)</div>
                <div className="grid grid-cols-2 gap-2">
                  {['SBI NetBanking', 'HDFC Bank', 'ICICI Bank', 'Axis Bank'].map((bank) => (
                    <button
                      key={bank}
                      type="button"
                      onClick={() => setSelectedBank(bank)}
                      className={`rounded-xl border px-3 py-2 text-xs font-bold ${
                        selectedBank === bank ? 'border-swiggy-orange bg-orange-50 text-swiggy-orange' : 'border-slate-200 bg-white text-slate-700'
                      }`}
                    >
                      {bank}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {localError && <div role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">{localError}</div>}

            <button
              type="button"
              disabled={busy}
              onClick={() => void submitSandboxPayment()}
              className="w-full rounded-xl bg-swiggy-orange py-3.5 text-sm font-extrabold text-white shadow-sm transition hover:bg-orange-600 disabled:opacity-60"
            >
              {busy ? 'Verifying payment…' : `Authorize & Pay ₹${order.total} (${tab === 'apps' ? selectedApp : tab === 'qr' ? 'UPI QR' : tab === 'card' ? `Card ••${cardLast4 || '4242'}` : tab === 'netbanking' ? selectedBank : 'UPI ID'})`}
            </button>

            <p className="text-center text-[10px] leading-relaxed text-slate-400">
              Sandbox mode active — set <code className="rounded bg-slate-100 px-1 py-0.5 text-slate-600">MERCHANT_UPI_VPA</code> (for Direct GPay QR) or Razorpay keys in <code className="rounded bg-slate-100 px-1 py-0.5 text-slate-600">backend/.env</code>.
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
