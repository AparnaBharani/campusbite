import { useEffect, useState, type FormEvent } from 'react';
import { getAuthProfile, updateAuthProfile } from '../api';
import type { UserAuthProfile } from '../types';

interface Props {
  token: string;
}

export default function AccountProfileCard({ token }: Props) {
  const [open, setOpen] = useState(false);
  const [profile, setProfile] = useState<UserAuthProfile | null>(null);
  const [username, setUsername] = useState('');
  const [collegeEmail, setCollegeEmail] = useState('');
  const [personalEmail, setPersonalEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  useEffect(() => {
    if (!open) return;
    getAuthProfile(token)
      .then((p) => {
        setProfile(p);
        setUsername(p.username ?? '');
        setCollegeEmail(p.college_email ?? '');
        setPersonalEmail(p.personal_email ?? '');
        setPhone(p.phone ?? '');
      })
      .catch((e) => setErr(e instanceof Error ? e.message : 'Could not load profile'));
  }, [open, token]);

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMsg('');
    setErr('');
    try {
      const updated = await updateAuthProfile(token, {
        username: username.trim() || null,
        college_email: collegeEmail.trim() || null,
        personal_email: personalEmail.trim() || null,
        phone: phone.trim() || null,
      });
      setProfile(updated);
      setMsg('Profile & recovery emails saved.');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to save profile');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 text-[11px] font-extrabold text-white transition hover:bg-white/25"
      >
        <span>📧 Profile &amp; Recovery</span>
      </button>

      {open && (
        <div
          className="fixed inset-0 z-50 grid place-items-center bg-swiggy-ink/60 p-4 text-swiggy-ink backdrop-blur-sm"
          onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="profile-recovery-title"
            className="w-full max-w-md overflow-hidden rounded-3xl bg-white shadow-2xl"
          >
            <header className="flex items-center justify-between border-b border-slate-100 bg-swiggy-ink px-6 py-4 text-white">
              <div>
                <h2 id="profile-recovery-title" className="font-display text-lg font-extrabold">
                  Account &amp; Recovery Emails
                </h2>
                <p className="text-xs text-slate-300">
                  {profile?.name ?? 'Student'} · {profile?.credential ?? ''}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close profile dialog"
                onClick={() => setOpen(false)}
                className="grid h-8 w-8 place-items-center rounded-full bg-white/10 text-lg text-white hover:bg-white/20"
              >
                ×
              </button>
            </header>

            <form onSubmit={save} className="space-y-3.5 p-6 text-xs">
              <label htmlFor="prof-username" className="block font-bold text-swiggy-charcoal">
                Username
                <input
                  id="prof-username"
                  name="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  minLength={3}
                  maxLength={40}
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-swiggy-orange"
                />
              </label>

              <label htmlFor="prof-college-email" className="block font-bold text-swiggy-charcoal">
                College Email
                <input
                  id="prof-college-email"
                  name="college_email"
                  type="email"
                  value={collegeEmail}
                  onChange={(e) => setCollegeEmail(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-swiggy-orange"
                />
              </label>

              <label htmlFor="prof-personal-email" className="block font-bold text-swiggy-charcoal">
                Personal Email (for Password Reset OTP)
                <input
                  id="prof-personal-email"
                  name="personal_email"
                  type="email"
                  value={personalEmail}
                  onChange={(e) => setPersonalEmail(e.target.value)}
                  placeholder="you@gmail.com"
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-swiggy-orange"
                />
              </label>

              <label htmlFor="prof-phone" className="block font-bold text-swiggy-charcoal">
                Phone (E.164 format)
                <input
                  id="prof-phone"
                  name="phone"
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+919876543210"
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-swiggy-orange"
                />
              </label>

              {msg && <div role="status" className="rounded-xl bg-emerald-50 px-3 py-2 font-semibold text-emerald-900">{msg}</div>}
              {err && <div role="alert" className="rounded-xl bg-red-50 px-3 py-2 font-semibold text-red-700">{err}</div>}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="rounded-xl border border-slate-200 px-4 py-2 font-bold text-swiggy-charcoal"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="rounded-xl bg-[#b83700] px-5 py-2 font-extrabold text-white hover:bg-[#962c00] disabled:opacity-60"
                >
                  {busy ? 'Saving…' : 'Save Profile'}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
    </>
  );
}
