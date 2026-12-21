import { useEffect, useState, type FormEvent } from 'react';
import { getOtpStatus, login } from '../api';
import type { Role, Session, SmtpStatus } from '../types';
import { SwiggyPinLogo } from './SwiggyBrand';

export type PortalKey = 'student' | 'canteen' | 'rider' | 'admin';
export type Mode = 'signin' | 'otp' | 'register' | 'forgot' | 'reset';

interface Props {
  portal: PortalKey;
  initialMode?: Mode;
  onNavigate?: (path: string) => void;
  onSelectPortal: (portal: PortalKey) => void;
  onLogin: (session: Session) => void;
}

const SHARED_STUDENT_PASSWORD = 'Campus@2026';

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

interface QuickAccount {
  label: string;
  username?: string;
  credential: string;
  note: string;
  autoLoginPassword?: string;
}

const QUICK_ACCOUNTS: Record<PortalKey, QuickAccount[]> = {
  student: [
    {
      label: 'Ishu',
      username: 'Ishu',
      credential: 'CB.SC.U4AIE24220',
      note: 'CB.SC.U4AIE24220 · Click to open student page',
      autoLoginPassword: SHARED_STUDENT_PASSWORD,
    },
    {
      label: 'Aparna',
      username: 'Aparna',
      credential: 'CB.SC.U4CSE24107',
      note: 'CB.SC.U4CSE24107 · Click to open student page',
      autoLoginPassword: SHARED_STUDENT_PASSWORD,
    },
    {
      label: 'Thanur',
      username: 'Thanur',
      credential: 'CB.ME.U4MEE23090',
      note: 'CB.ME.U4MEE23090 · Click to open student page',
      autoLoginPassword: SHARED_STUDENT_PASSWORD,
    },
    {
      label: 'Valli',
      username: 'Valli',
      credential: 'CB.AI.U4AID26004',
      note: 'CB.AI.U4AID26004 · Click to open student page',
      autoLoginPassword: SHARED_STUDENT_PASSWORD,
    },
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

export default function LoginGate({ portal, onSelectPortal, onLogin }: Props) {
  const activePortal = PORTALS.find((p) => p.key === portal) ?? PORTALS[0];
  const [credential, setCredential] = useState('');
  const [password, setPassword] = useState('');
  const [smtpStatus, setSmtpStatus] = useState<SmtpStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setError('');
    setCredential('');
    setPassword('');
  }, [portal]);

  useEffect(() => {
    getOtpStatus().then(setSmtpStatus).catch(() => {});
  }, []);

  async function runLogin(cred: string, pw?: string) {
    setBusy(true);
    setError('');
    try {
      const session = await login(cred, pw || undefined);
      onLogin(session);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in');
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void runLogin(credential, password);
  }

  function handleQuickAccountClick(account: QuickAccount) {
    if (portal === 'student' && account.autoLoginPassword) {
      const loginId = account.username ?? account.credential;
      setCredential(loginId);
      setPassword(account.autoLoginPassword);
      void runLogin(loginId, account.autoLoginPassword);
      return;
    }
    setCredential(account.credential);
    setError('');
  }

  const passwordRequired = portal === 'student' || Boolean(smtpStatus?.enforce_staff_passwords);
  const portalAccounts = QUICK_ACCOUNTS[portal] ?? QUICK_ACCOUNTS.student;

  return (
    <div className="login-hero-surface flex min-h-screen flex-col bg-swiggy-orange">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[100] focus:rounded-lg focus:bg-swiggy-ink focus:px-4 focus:py-2 focus:text-xs focus:font-extrabold focus:text-white"
      >
        Skip to main content
      </a>

      {/* Swiggy.com Signature Orange Top Nav */}
      <header className="mx-auto flex w-full max-w-[1280px] flex-wrap items-center justify-between gap-4 px-5 py-6 sm:px-8">
        <div className="flex items-center gap-3 text-white">
          <span className="grid h-11 w-11 place-items-center rounded-xl bg-white text-[#b83700] shadow-sm">
            <SwiggyPinLogo className="h-6 w-6" />
          </span>
          <div>
            <div className="font-display text-xl font-extrabold tracking-tight">Swiggy Campus</div>
            <div className="rounded bg-black/30 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-[.16em] text-white">
              Amrita Ettimadai · Campus Connect
            </div>
          </div>
        </div>

        <nav aria-label="Role login portals" className="flex flex-wrap items-center gap-1.5 rounded-2xl bg-black/35 p-1.5 backdrop-blur-sm">
          {PORTALS.map((item) => (
            <button
              key={item.key}
              type="button"
              aria-pressed={portal === item.key}
              onClick={() => onSelectPortal(item.key)}
              className={`rounded-xl px-4 py-2 text-xs font-extrabold transition ${
                portal === item.key
                  ? 'bg-swiggy-ink text-white shadow-sm'
                  : 'text-white hover:bg-white/15'
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>
      </header>

      {/* Swiggy.com Split Hero + Sign-In Card */}
      <main id="main-content" className="mx-auto grid w-full max-w-[1280px] flex-1 items-center gap-8 px-5 pb-12 pt-2 sm:px-8 lg:grid-cols-[minmax(0,1fr)_470px]">
        <section className="text-white">
          <span className="inline-flex items-center gap-2 rounded-full bg-black/30 px-3.5 py-1.5 text-[11px] font-extrabold uppercase tracking-wider text-white">
            {activePortal.badge}
          </span>
          <h1 className="mt-5 font-display text-4xl font-extrabold leading-[1.1] tracking-tight sm:text-5xl">
            {activePortal.headline}
          </h1>
          <p className="mt-4 max-w-xl rounded-xl bg-black/20 px-3 py-2 text-base leading-relaxed text-white">
            {activePortal.sub}
          </p>

          <div className="mt-8 grid max-w-xl gap-3 sm:grid-cols-3">
            {[
              { tag: 'FOOD DELIVERY', title: '3 Canteens', desc: 'Main · IT · MBA live menus' },
              { tag: '40 LANDMARKS', title: 'Hostels & ABs', desc: 'Road-snapped 3D drop points' },
              { tag: 'LIVE GPS', title: '5 Scooty Riders', desc: 'Real-time speed & ETA stream' },
            ].map((card) => (
              <div key={card.tag} className="rounded-2xl bg-white p-4 text-swiggy-ink shadow-lift">
                <div className="text-[10px] font-extrabold uppercase tracking-wider text-[#b83700]">{card.tag}</div>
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
                <h2 className="font-display text-xl font-extrabold text-swiggy-ink">{activePortal.label} Sign In</h2>
                <p className="mt-0.5 text-xs text-swiggy-slate">Direct URL: <code>{activePortal.path}</code></p>
              </div>
              <span className="rounded-full bg-orange-50 px-3 py-1 text-[10px] font-extrabold uppercase tracking-wider text-[#b83700]">
                {activePortal.role}
              </span>
            </div>
          </div>

          <form onSubmit={submit} className="space-y-3.5 px-7 py-5">
            <label htmlFor="login-credential" className="block text-xs font-bold text-swiggy-charcoal">
              {portal === 'student' ? 'Student Username or Roll Number' : `${activePortal.label} Credential or Email`}
              <input
                id="login-credential"
                name="credential"
                value={credential}
                onChange={(event) => setCredential(event.target.value)}
                autoComplete="username"
                required
                placeholder={portal === 'student' ? 'Ishu, Aparna, Thanur, Valli or Roll Number' : `Enter ${activePortal.label.toLowerCase()} credential`}
                className="mt-1.5 w-full rounded-xl border border-slate-200 px-4 py-2.5 text-sm outline-none transition focus:border-swiggy-orange focus:ring-4 focus:ring-orange-100"
              />
            </label>

            <label htmlFor="login-password" className="block text-xs font-bold text-swiggy-charcoal">
              {passwordRequired ? 'Password' : 'Password (if one is set)'}
              <input
                id="login-password"
                name="password"
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required={passwordRequired}
                maxLength={128}
                autoComplete="current-password"
                placeholder={portal === 'student' ? `Shared password: ${SHARED_STUDENT_PASSWORD}` : 'Enter your password'}
                className="mt-1.5 w-full rounded-xl border border-slate-200 px-4 py-2.5 text-sm outline-none transition focus:border-swiggy-orange focus:ring-4 focus:ring-orange-100"
              />
            </label>

            {error && <div role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">{error}</div>}
            <button
              disabled={busy}
              className="w-full rounded-xl bg-[#b83700] py-3.5 text-sm font-extrabold uppercase tracking-wide text-white shadow-sm transition hover:bg-[#962c00] disabled:opacity-60"
            >
              {busy ? 'Signing in…' : `Continue to ${activePortal.label}`}
            </button>
          </form>

          <div className="border-t border-slate-100 bg-slate-50/70 px-7 py-5">
            <div className="mb-3 flex items-center gap-3 text-[10px] font-bold uppercase tracking-wider text-swiggy-slate">
              <span className="h-px flex-1 bg-slate-200" />
              {portal === 'student' ? 'Select Student (One-Click Sign In)' : `Quick Fill ${activePortal.label} Account`}
              <span className="h-px flex-1 bg-slate-200" />
            </div>
            {portal === 'student' && (
              <p className="mb-3 text-center text-[11px] font-semibold text-swiggy-slate">
                Shared password for all 4 students: <code className="rounded bg-white px-1.5 py-0.5 font-extrabold text-swiggy-ink">{SHARED_STUDENT_PASSWORD}</code>
              </p>
            )}
            <div className={`grid gap-2 ${portalAccounts.length > 1 ? 'grid-cols-2' : 'grid-cols-1'}`}>
              {portalAccounts.map((account) => (
                <button
                  key={account.credential}
                  type="button"
                  disabled={busy}
                  onClick={() => handleQuickAccountClick(account)}
                  className="rounded-xl border border-slate-200 bg-white p-2.5 text-left transition hover:border-swiggy-orange hover:bg-orange-50/40 disabled:opacity-60"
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
