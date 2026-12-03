import { useState, type FormEvent } from 'react';
import { login, registerStudent } from '../api';
import type { Session } from '../types';

interface Props { onLogin: (session: Session) => void }
const accounts = [
  { label: 'Student', credential: 'CB.SC.U4AIE24220', note: 'Campus food storefront' },
  { label: 'Main Canteen (MC)', credential: 'MC', note: 'Main & IT menus + orders' },
  { label: 'IT Canteen (IT)', credential: 'IT', note: 'IT Canteen partner hub' },
  { label: 'MBA Canteen (MBA)', credential: 'MBA', note: 'MBA Canteen partner hub' },
  { label: 'Campus Rider', credential: 'Ravi', note: 'Rider-01 delivery queue' },
  { label: 'Admin Ops', credential: 'Admin1', note: 'Fleet, load balance & DB' },
];

export default function LoginGate({ onLogin }: Props) {
  const [mode, setMode] = useState<'signin' | 'register'>('signin');
  const [credential, setCredential] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (mode === 'register') {
        onLogin(await registerStudent({ credential, name, email, password }));
      } else {
        onLogin(await login(credential, password || undefined));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="min-h-screen bg-[#faf9f7] px-4 py-10 sm:grid sm:place-items-center">
      <section className="mx-auto w-full max-w-md overflow-hidden rounded-3xl bg-white shadow-lift">
        <div className="bg-gradient-to-r from-[#FC8019] to-[#F56B13] px-7 py-7 text-white">
          <div className="flex items-center gap-3">
            <div className="grid h-11 w-11 place-items-center rounded-2xl bg-white/20 text-2xl">⌁</div>
            <div>
              <div className="text-lg font-extrabold leading-tight">Campus Connect</div>
              <div className="text-[10px] font-bold uppercase tracking-[.18em] text-white/80">Swiggy Prototype · Ettimadai</div>
            </div>
          </div>
          <h1 className="mt-7 text-2xl font-extrabold">Food that finds you.</h1>
          <p className="mt-1 text-sm text-white/85">Sign in with your roll number or create a student account.</p>
        </div>

        <div className="px-7 pt-5">
          <div className="grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1 text-xs font-extrabold">
            <button
              type="button"
              onClick={() => { setMode('signin'); setError(''); }}
              className={`rounded-lg py-2 transition ${mode === 'signin' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => { setMode('register'); setError(''); }}
              className={`rounded-lg py-2 transition ${mode === 'register' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
            >
              Student Sign Up
            </button>
          </div>
        </div>

        <form onSubmit={submit} className="space-y-3.5 px-7 py-5">
          <label className="block text-xs font-bold text-slate-700">
            {mode === 'register' ? 'Roll Number / Student ID' : 'Roll Number, Email, or Credential'}
            <input
              value={credential}
              onChange={(event) => setCredential(event.target.value)}
              autoComplete="username"
              required
              placeholder={mode === 'register' ? 'e.g. CB.SC.U4CSE25101' : 'Enter roll number or credential'}
              className="mt-1.5 w-full rounded-xl border border-slate-200 px-4 py-3 text-sm outline-none transition focus:border-swiggy-orange focus:ring-4 focus:ring-orange-100"
            />
          </label>

          {mode === 'register' && (
            <>
              <label className="block text-xs font-bold text-slate-700">
                Full Name
                <input
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  required
                  minLength={2}
                  placeholder="Your name"
                  className="mt-1.5 w-full rounded-xl border border-slate-200 px-4 py-2.5 text-sm outline-none transition focus:border-swiggy-orange focus:ring-4 focus:ring-orange-100"
                />
              </label>
              <label className="block text-xs font-bold text-slate-700">
                Campus Email
                <input
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  required
                  placeholder="rollno@cb.students.amrita.edu"
                  className="mt-1.5 w-full rounded-xl border border-slate-200 px-4 py-2.5 text-sm outline-none transition focus:border-swiggy-orange focus:ring-4 focus:ring-orange-100"
                />
              </label>
            </>
          )}

          <label className="block text-xs font-bold text-slate-700">
            {mode === 'register' ? 'Password (min 6 characters)' : 'Password (optional for seeded test accounts)'}
            <input
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required={mode === 'register'}
              minLength={mode === 'register' ? 6 : undefined}
              autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
              placeholder={mode === 'register' ? 'Choose a password' : 'Leave blank for seeded accounts'}
              className="mt-1.5 w-full rounded-xl border border-slate-200 px-4 py-2.5 text-sm outline-none transition focus:border-swiggy-orange focus:ring-4 focus:ring-orange-100"
            />
          </label>

          {error && <div role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">{error}</div>}
          <button disabled={busy} className="w-full rounded-xl bg-swiggy-orange py-3 text-sm font-extrabold text-white shadow-sm transition hover:bg-orange-600 disabled:opacity-60">
            {busy ? (mode === 'register' ? 'Creating account…' : 'Signing in…') : (mode === 'register' ? 'Create Account & Continue' : 'Continue')}
          </button>
        </form>

        <div className="px-7 pb-7">
          <div className="mb-3 flex items-center gap-3 text-[10px] font-bold uppercase tracking-wider text-slate-400">
            <span className="h-px flex-1 bg-slate-100" />Quick Fill Test Account<span className="h-px flex-1 bg-slate-100" />
          </div>
          <div className="grid grid-cols-2 gap-2">
            {accounts.map((account) => (
              <button
                key={account.credential}
                type="button"
                onClick={() => { setMode('signin'); setCredential(account.credential); setPassword(''); setError(''); }}
                className="rounded-xl border border-slate-100 p-3 text-left transition hover:border-orange-200 hover:bg-orange-50/60"
              >
                <span className="block text-xs font-extrabold text-slate-800">{account.label}</span>
                <span className="mt-1 block text-[10px] leading-relaxed text-slate-500">{account.note}</span>
              </button>
            ))}
          </div>
          <p className="mt-4 text-center text-[10px] text-slate-400">PostgreSQL-backed auth · Amrita Vishwa Vidyapeetham, Ettimadai</p>
        </div>
      </section>
    </main>
  );
}
