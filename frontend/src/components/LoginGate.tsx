import { useState, type FormEvent } from 'react';
import { login } from '../api';
import type { Session } from '../types';

interface Props { onLogin: (session: Session) => void }
const accounts = [
  { label: 'Student', credential: 'CB.SC.U4AIE24220', note: 'Campus food storefront' },
  { label: 'Canteen Partner', credential: 'MC', note: 'Accept orders & manage prep' },
  { label: 'Campus Rider', credential: 'Ravi', note: 'Rider-01 delivery queue' },
  { label: 'Admin Ops', credential: 'Admin1', note: 'Campus fleet overview' },
];

export default function LoginGate({ onLogin }: Props) {
  const [credential, setCredential] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError('');
    try { onLogin(await login(credential)); } catch (err) { setError(err instanceof Error ? err.message : 'Unable to sign in'); }
    finally { setBusy(false); }
  }
  return <main className="min-h-screen bg-[#faf9f7] px-4 py-10 sm:grid sm:place-items-center">
    <section className="mx-auto w-full max-w-md overflow-hidden rounded-3xl bg-white shadow-lift">
      <div className="bg-gradient-to-r from-[#FC8019] to-[#F56B13] px-7 py-7 text-white">
        <div className="flex items-center gap-3">
          <div className="grid h-11 w-11 place-items-center rounded-2xl bg-white/20 text-2xl">⌁</div>
          <div><div className="text-lg font-extrabold leading-tight">Campus Connect</div><div className="text-[10px] font-bold uppercase tracking-[.18em] text-white/80">Swiggy Prototype · Ettimadai</div></div>
        </div>
        <h1 className="mt-7 text-2xl font-extrabold">Food that finds you.</h1>
        <p className="mt-1 text-sm text-white/85">Sign in to your campus workspace.</p>
      </div>
      <form onSubmit={submit} className="space-y-4 px-7 py-7">
        <label className="block text-xs font-bold text-slate-700">Campus access credential
          <input value={credential} onChange={(event) => setCredential(event.target.value)} autoComplete="username" required placeholder="Enter your credential" className="mt-2 w-full rounded-xl border border-slate-200 px-4 py-3 text-sm outline-none transition focus:border-swiggy-orange focus:ring-4 focus:ring-orange-100" />
        </label>
        {error && <div role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">{error}</div>}
        <button disabled={busy} className="w-full rounded-xl bg-swiggy-orange py-3 text-sm font-extrabold text-white shadow-sm transition hover:bg-orange-600 disabled:opacity-60">{busy ? 'Signing in…' : 'Continue'}</button>
      </form>
      <div className="px-7 pb-7">
        <div className="mb-3 flex items-center gap-3 text-[10px] font-bold uppercase tracking-wider text-slate-400"><span className="h-px flex-1 bg-slate-100" />Quick Fill Test Account<span className="h-px flex-1 bg-slate-100" /></div>
        <div className="grid grid-cols-2 gap-2">
          {accounts.map((account) => <button key={account.credential} onClick={() => setCredential(account.credential)} className="rounded-xl border border-slate-100 p-3 text-left transition hover:border-orange-200 hover:bg-orange-50/60">
            <span className="block text-xs font-extrabold text-slate-800">{account.label}</span><span className="mt-1 block text-[10px] leading-relaxed text-slate-500">{account.note}</span>
          </button>)}
        </div>
        <p className="mt-4 text-center text-[10px] text-slate-400">Test workspace · Amrita Vishwa Vidyapeetham, Ettimadai</p>
      </div>
    </section>
  </main>;
}
