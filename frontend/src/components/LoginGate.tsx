import { useEffect, useState, type FormEvent } from 'react';
import { getOtpStatus, login, registerStudent, requestEmailOtp, resetPassword, verifyEmailOtpLogin } from '../api';
import type { Role, Session, SmtpStatus } from '../types';
import { SwiggyPinLogo } from './SwiggyBrand';

export type PortalKey = 'student' | 'canteen' | 'rider' | 'admin';

interface Props {
  portal: PortalKey;
  onSelectPortal: (portal: PortalKey) => void;
  onLogin: (session: Session) => void;
}

const PORTALS: { key: PortalKey; role: Role; label: string; path: string; headline: string; sub: string; badge: string }[] = [
  {
    key: 'student',
    role: 'STUDENT',
    label: 'Student',
    path: '/login/student',
    headline: 'Order food from campus canteens. Swiggy it!',
    sub: 'Skip the counter queue at Main, IT & MBA Canteens and follow your rider live across 40 Ettimadai landmarks.',
    badge: 'Student Storefront · /student',
  },
  {
    key: 'canteen',
    role: 'CANTEEN',
    label: 'Canteen',
    path: '/login/canteen',
    headline: 'Kitchen & counter partner desk.',
    sub: 'Confirm incoming student orders, verify UPI UTR payments, toggle dish stock, and dispatch riders on time.',
    badge: 'Partner Console · /canteen',
  },
  {
    key: 'rider',
    role: 'RIDER',
    label: 'Delivery',
    path: '/login/rider',
    headline: 'Campus delivery partner fleet.',
    sub: 'Accept assignments, stream live GPS or road-snapped route telemetry, and complete hostel handoffs via OTP.',
    badge: 'Delivery Partner · /rider',
  },
  {
    key: 'admin',
    role: 'ADMIN',
    label: 'Admin',
    path: '/login/admin',
    headline: 'Campus operations & dispatch hub.',
    sub: 'Monitor fleet utilization, bipartite matching cost matrices, peak-hour load shedding, and SAGA recovery.',
    badge: 'Admin Ops · /admin',
  },
];

const QUICK_ACCOUNTS: Record<PortalKey, { label: string; credential: string; note: string }[]> = {
  student: [
    { label: 'Student (AIE24220)', credential: 'CB.SC.U4AIE24220', note: 'Fills the roll number; password still required' },
  ],
  canteen: [
    { label: 'Main Canteen (MC)', credential: 'MC', note: 'Main Canteen counter & menu' },
    { label: 'IT Canteen (IT)', credential: 'IT', note: 'IT Canteen counter & menu' },
    { label: 'MBA Canteen (MBA)', credential: 'MBA', note: 'MBA Canteen counter & menu' },
  ],
  rider: [
    { label: 'Ravi (RIDER-01)', credential: 'Ravi', note: 'Central Campus / AB1' },
    { label: 'Arjun (RIDER-02)', credential: 'Arjun', note: 'IT Canteen / AB3' },
    { label: 'Karthik (RIDER-03)', credential: 'Karthik', note: 'MBA Canteen zone' },
    { label: 'Deepak (RIDER-04)', credential: 'Deepak', note: 'Hostel North zone' },
    { label: 'Vikram (RIDER-05)', credential: 'Vikram', note: 'Campus patrol loop' },
  ],
  admin: [
    { label: 'Admin Ops (Admin1)', credential: 'Admin1', note: 'Fleet, bipartite dispatch & DB' },
  ],
};

type Mode = 'signin' | 'otp' | 'register' | 'forgot';
const CODE_PURPOSE = { otp: 'login', register: 'signup', forgot: 'reset' } as const;
const MIN_PASSWORD = 8;

export default function LoginGate({ portal, onSelectPortal, onLogin }: Props) {
  const activePortal = PORTALS.find((p) => p.key === portal) ?? PORTALS[0];
  const [mode, setMode] = useState<Mode>('signin');
  const [credential, setCredential] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [otpRequested, setOtpRequested] = useState(false);
  const [otpNotice, setOtpNotice] = useState('');
  const [smtpStatus, setSmtpStatus] = useState<SmtpStatus | null>(null);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  function switchMode(next: Mode) {
    setMode(next);
    setError('');
    setOtpNotice('');
    setOtpRequested(false);
    setOtpCode('');
    setPassword('');
  }

  useEffect(() => {
    switchMode(portal !== 'student' && mode === 'register' ? 'signin' : mode);
  }, [portal]);

  useEffect(() => {
    getOtpStatus().then(setSmtpStatus).catch(() => {});
  }, []);

  async function sendCode() {
    if (mode === 'signin') return;
    const res = await requestEmailOtp(email, CODE_PURPOSE[mode]);
    setOtpRequested(true);
    setOtpCode('');
    setOtpNotice(res.message);
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    setOtpNotice('');
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in');
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      if (mode === 'signin') onLogin(await login(credential, password || undefined));
      else if (!otpRequested) await sendCode();
      else if (mode === 'register') onLogin(await registerStudent({ name, email, password, code: otpCode }));
      else if (mode === 'forgot') onLogin(await resetPassword({ email, password, code: otpCode }));
      else onLogin(await verifyEmailOtpLogin(email, otpCode));
    });
  }

  const passwordRequired = portal === 'student' || Boolean(smtpStatus?.enforce_staff_passwords);
  const choosesPassword = mode === 'register' || (mode === 'forgot' && otpRequested);
  const studentDomains = (smtpStatus?.allowed_student_domains ?? ['cb.students.amrita.edu']).map((d) => `@${d}`).join(' or ');
  const portalAccounts = QUICK_ACCOUNTS[portal] ?? QUICK_ACCOUNTS.student;

  return (
    <div className="flex min-h-screen flex-col bg-swiggy-orange">
      {/* Swiggy.com Signature Orange Top Nav */}
      <header className="mx-auto flex w-full max-w-[1280px] flex-wrap items-center justify-between gap-4 px-5 py-6 sm:px-8">
        <div className="flex items-center gap-3 text-white">
          <span className="grid h-11 w-11 place-items-center rounded-xl bg-white text-swiggy-orange shadow-sm">
            <SwiggyPinLogo className="h-6 w-6" />
          </span>
          <div>
            <div className="font-display text-xl font-extrabold tracking-tight">Swiggy Campus</div>
            <div className="text-[10px] font-bold uppercase tracking-[.16em] text-white/85">Amrita Ettimadai · Campus Connect</div>
          </div>
        </div>

        <nav aria-label="Role login portals" className="flex flex-wrap items-center gap-1.5 rounded-2xl bg-black/15 p-1.5 backdrop-blur-sm">
          {PORTALS.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => onSelectPortal(item.key)}
              className={`rounded-xl px-4 py-2 text-xs font-extrabold transition ${
                portal === item.key
                  ? 'bg-swiggy-ink text-white shadow-sm'
                  : 'text-white/90 hover:bg-white/15'
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>
      </header>

      {/* Swiggy.com Split Hero + Sign-In Card */}
      <main className="mx-auto grid w-full max-w-[1280px] flex-1 items-center gap-8 px-5 pb-12 pt-2 sm:px-8 lg:grid-cols-[minmax(0,1fr)_470px]">
        <section className="text-white">
          <span className="inline-flex items-center gap-2 rounded-full bg-white/15 px-3.5 py-1.5 text-[11px] font-extrabold uppercase tracking-wider">
            {activePortal.badge}
          </span>
          <h1 className="mt-5 font-display text-4xl font-extrabold leading-[1.1] tracking-tight sm:text-5xl">
            {activePortal.headline}
          </h1>
          <p className="mt-4 max-w-xl text-base leading-relaxed text-white/90">
            {activePortal.sub}
          </p>

          <div className="mt-8 grid max-w-xl gap-3 sm:grid-cols-3">
            {[
              { tag: 'FOOD DELIVERY', title: '3 Canteens', desc: 'Main · IT · MBA live menus' },
              { tag: '40 LANDMARKS', title: 'Hostels & ABs', desc: 'Road-snapped 3D drop points' },
              { tag: 'LIVE GPS', title: '5 Scooty Riders', desc: 'Real-time speed & ETA stream' },
            ].map((card) => (
              <div key={card.tag} className="rounded-2xl bg-white p-4 text-swiggy-ink shadow-lift">
                <div className="text-[10px] font-extrabold uppercase tracking-wider text-swiggy-orange">{card.tag}</div>
                <div className="mt-1 font-display text-lg font-extrabold">{card.title}</div>
                <div className="mt-0.5 text-[11px] font-medium text-swiggy-slate">{card.desc}</div>
              </div>
            ))}
          </div>
        </section>

        <section className="w-full overflow-hidden rounded-3xl bg-white shadow-2xl">
          <div className="border-b border-slate-100 px-7 py-5">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="font-display text-xl font-extrabold text-swiggy-ink">{mode === 'forgot' ? 'Reset Password' : mode === 'register' ? 'Create Student Account' : `${activePortal.label} Sign In`}</h2>
                <p className="mt-0.5 text-xs text-swiggy-slate">Direct URL: <code>{activePortal.path}</code></p>
              </div>
              <span className="rounded-full bg-orange-50 px-3 py-1 text-[10px] font-extrabold uppercase tracking-wider text-swiggy-orange">
                {activePortal.role}
              </span>
            </div>

            <div className={`mt-4 grid gap-1 rounded-xl bg-swiggy-surface p-1 text-xs font-extrabold ${portal === 'student' ? 'grid-cols-3' : 'grid-cols-2'}`}>
              <button
                type="button"
                onClick={() => switchMode('signin')}
                className={`rounded-lg py-2 transition ${mode === 'signin' ? 'bg-white text-swiggy-ink shadow-sm' : 'text-swiggy-slate hover:text-swiggy-ink'}`}
              >
                Password
              </button>
              <button
                type="button"
                onClick={() => switchMode('otp')}
                className={`rounded-lg py-2 transition ${mode === 'otp' ? 'bg-white text-swiggy-ink shadow-sm' : 'text-swiggy-slate hover:text-swiggy-ink'}`}
              >
                Email OTP
              </button>
              {portal === 'student' && (
                <button
                  type="button"
                  onClick={() => switchMode('register')}
                  className={`rounded-lg py-2 transition ${mode === 'register' ? 'bg-white text-swiggy-ink shadow-sm' : 'text-swiggy-slate hover:text-swiggy-ink'}`}
                >
                  Sign Up
                </button>
              )}
            </div>
          </div>

          <form onSubmit={submit} className="space-y-3.5 px-7 py-5">
            {mode === 'signin' ? (
              <label className="block text-xs font-bold text-swiggy-charcoal">
                {portal === 'student' ? 'Roll Number or Campus Email' : `${activePortal.label} Credential or Email`}
                <input
                  value={credential}
                  onChange={(event) => setCredential(event.target.value)}
                  autoComplete="username"
                  required
                  placeholder={portal === 'student' ? 'e.g. CB.EN.P2AID24007' : `Enter ${activePortal.label.toLowerCase()} credential`}
                  className="mt-1.5 w-full rounded-xl border border-slate-200 px-4 py-2.5 text-sm outline-none transition focus:border-swiggy-orange focus:ring-4 focus:ring-orange-100"
                />
              </label>
            ) : (
              <>
                {smtpStatus && !smtpStatus.configured && (
                  <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] font-semibold text-amber-950">
                    Email delivery is not set up on this server yet, so codes cannot be sent. Add SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD and SMTP_FROM to backend/.env.
                  </div>
                )}
                {mode === 'forgot' && (
                  <p className="text-xs font-semibold text-swiggy-slate">We&apos;ll email a reset code to your Outlook inbox.</p>
                )}
                {mode === 'register' && (
                  <label className="block text-xs font-bold text-swiggy-charcoal">
                    Full Name
                    <input
                      value={name}
                      onChange={(event) => setName(event.target.value)}
                      autoComplete="name"
                      required
                      minLength={2}
                      maxLength={80}
                      placeholder="Your name"
                      className="mt-1.5 w-full rounded-xl border border-slate-200 px-4 py-2.5 text-sm outline-none transition focus:border-swiggy-orange focus:ring-4 focus:ring-orange-100"
                    />
                  </label>
                )}
                <label className="block text-xs font-bold text-swiggy-charcoal">
                  {portal === 'student' ? 'Campus Email' : 'Staff Email'}
                  <input
                    type="email"
                    value={email}
                    onChange={(event) => { setEmail(event.target.value); setOtpRequested(false); setOtpCode(''); setOtpNotice(''); }}
                    autoComplete="email"
                    required
                    placeholder={portal === 'student' ? `rollnumber${studentDomains.split(' or ')[0]}` : 'name@amrita.edu'}
                    className="mt-1.5 w-full rounded-xl border border-slate-200 px-4 py-2.5 text-sm outline-none transition focus:border-swiggy-orange focus:ring-4 focus:ring-orange-100"
                  />
                  {mode === 'register' && (
                    <span className="mt-1 block text-[11px] font-medium text-swiggy-slate">
                      B.Tech, M.Tech and research scholars: use your {studentDomains} mail. Your roll number is read from it.
                    </span>
                  )}
                </label>
              </>
            )}

            {(mode === 'signin' || choosesPassword) && (
              <label className="block text-xs font-bold text-swiggy-charcoal">
                {mode === 'forgot' ? `New password (min ${MIN_PASSWORD} characters)` : mode === 'register' ? `Password (min ${MIN_PASSWORD} characters)` : passwordRequired ? 'Password' : 'Password (if one is set)'}
                <input
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  required={choosesPassword || passwordRequired}
                  minLength={choosesPassword ? MIN_PASSWORD : undefined}
                  maxLength={128}
                  autoComplete={choosesPassword ? 'new-password' : 'current-password'}
                  placeholder={choosesPassword ? 'Choose a password' : 'Enter your password'}
                  className="mt-1.5 w-full rounded-xl border border-slate-200 px-4 py-2.5 text-sm outline-none transition focus:border-swiggy-orange focus:ring-4 focus:ring-orange-100"
                />
              </label>
            )}

            {mode !== 'signin' && otpRequested && (
              <label className="block text-xs font-bold text-swiggy-charcoal">
                6-Digit Email Code
                <input
                  value={otpCode}
                  onChange={(event) => setOtpCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  required
                  placeholder="000000"
                  className="mt-1.5 w-full rounded-xl border border-slate-200 px-4 py-3 font-mono text-lg tracking-[.28em] outline-none transition focus:border-swiggy-orange focus:ring-4 focus:ring-orange-100"
                />
              </label>
            )}
            {otpNotice && (
              <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-900">{otpNotice}</div>
            )}

            {error && <div role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">{error}</div>}
            <button disabled={busy} className="w-full rounded-xl bg-swiggy-orange py-3.5 text-sm font-extrabold uppercase tracking-wide text-white shadow-sm transition hover:bg-[#e64800] disabled:opacity-60">
              {busy
                ? 'Please wait…'
                : mode === 'signin'
                  ? `Continue to ${activePortal.label}`
                  : !otpRequested
                    ? 'Email Me a Code'
                    : mode === 'register'
                      ? 'Create Account & Continue'
                      : mode === 'forgot'
                        ? 'Reset Password & Sign In'
                        : 'Verify Code & Sign In'}
            </button>
            <div className="flex items-center justify-between text-xs font-bold text-swiggy-orange">
              {mode === 'signin' && <button type="button" onClick={() => switchMode('forgot')} className="hover:underline">Forgot password?</button>}
              {mode === 'forgot' && <button type="button" onClick={() => switchMode('signin')} className="hover:underline">Back to sign in</button>}
              {mode !== 'signin' && otpRequested && <button type="button" disabled={busy} onClick={() => void run(sendCode)} className="ml-auto hover:underline disabled:opacity-50">Resend code</button>}
            </div>
          </form>

          <div className="border-t border-slate-100 bg-slate-50/70 px-7 py-5">
            <div className="mb-3 flex items-center gap-3 text-[10px] font-bold uppercase tracking-wider text-swiggy-slate">
              <span className="h-px flex-1 bg-slate-200" />Quick Fill {activePortal.label} Account<span className="h-px flex-1 bg-slate-200" />
            </div>
            <div className={`grid gap-2 ${portalAccounts.length > 1 ? 'grid-cols-2' : 'grid-cols-1'}`}>
              {portalAccounts.map((account) => (
                <button
                  key={account.credential}
                  type="button"
                  onClick={() => { switchMode('signin'); setCredential(account.credential); }}
                  className="rounded-xl border border-slate-200 bg-white p-2.5 text-left transition hover:border-swiggy-orange hover:bg-orange-50/40"
                >
                  <span className="block text-xs font-extrabold text-swiggy-ink">{account.label}</span>
                  <span className="mt-0.5 block text-[10px] leading-snug text-swiggy-slate">{account.note}</span>
                </button>
              ))}
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
