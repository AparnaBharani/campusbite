import { useState, type FormEvent } from 'react';
import { setAccountPassword } from '../api';
import type { Session } from '../types';

interface Props {
  session: Session;
}

export default function StaffPasswordBanner({ session }: Props) {
  const [open, setOpen] = useState(false);
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');

  if (session.has_password || done) return null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pw.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await setAccountPassword(session.token, pw);
      setDone(true);
      setPw('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update password');
    } finally {
      setBusy(false);
    }
  }

  return (
    <aside
      role="region"
      aria-label="Account password security"
      className="mb-4 rounded-2xl border border-amber-200 bg-amber-50/90 px-4 py-3 text-xs text-amber-950"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-bold">
          Security notice: This {session.role.toLowerCase()} account does not have a password set yet.
        </p>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="rounded-lg bg-amber-900 px-3 py-1.5 text-[11px] font-extrabold text-white hover:bg-amber-800"
        >
          {open ? 'Hide' : 'Set Password'}
        </button>
      </div>
      {open && (
        <form onSubmit={(e) => void submit(e)} className="mt-3 flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor={`staff-pw-${session.credential}`}>New account password</label>
          <input
            id={`staff-pw-${session.credential}`}
            type="password"
            minLength={8}
            required
            value={pw}
            onChange={(e) => setPw(e.target.value)}
            placeholder="New password (min 8 chars)"
            className="min-w-[220px] flex-1 rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs outline-none focus:border-swiggy-orange"
          />
          <button
            type="submit"
            disabled={busy}
            className="rounded-lg bg-swiggy-green px-4 py-1.5 text-xs font-extrabold text-white disabled:opacity-50"
          >
            {busy ? 'Saving…' : 'Save Password'}
          </button>
          {error && <span role="alert" className="w-full text-[11px] font-bold text-red-700">{error}</span>}
        </form>
      )}
    </aside>
  );
}
