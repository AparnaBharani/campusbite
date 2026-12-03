import { useCallback, useEffect, useState } from 'react';
import { api, getAmritaCampusMap, getOrders, useLive } from './api';
import type { CampusGeoJSON, Order, Role, Session } from './types';
import LoginGate from './components/LoginGate';
import StudentDashboard from './components/StudentDashboard';
import CanteenDashboard from './components/CanteenDashboard';
import RiderDashboard from './components/RiderDashboard';
import AdminDashboard from './components/AdminDashboard';

const SESSION_KEY = 'campus-connect-session-v1';
function readSession(): Session | null {
  try { return JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? 'null') as Session | null; } catch { return null; }
}
const roleLabel: Record<Role, string> = { STUDENT: 'Student', CANTEEN: 'Canteen Partner', RIDER: 'Campus Rider', ADMIN: 'Admin Ops' };

export default function App() {
  const [session, setSession] = useState<Session | null>(() => readSession());
  const [orders, setOrders] = useState<Order[]>([]); const [campus, setCampus] = useState<CampusGeoJSON | null>(null);
  const [pageError, setPageError] = useState('');
  const { snapshot, connected, liveError, sendLocation } = useLive(session?.token ?? null, campus);
  const saveSession = useCallback((next: Session) => { sessionStorage.setItem(SESSION_KEY, JSON.stringify(next)); setSession(next); }, []);
  const logout = useCallback(() => { sessionStorage.removeItem(SESSION_KEY); setSession(null); setOrders([]); setCampus(null); }, []);
  const refreshOrders = useCallback(async () => {
    if (!session) return;
    const next = await getOrders(session.token);
    setOrders(next);
  }, [session]);

  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    Promise.all([api(`/api/auth/me`, session.token), getAmritaCampusMap(), getOrders(session.token)])
      .then(([, mapData, nextOrders]) => { if (!cancelled) { setCampus(mapData); setOrders(nextOrders); setPageError(''); } })
      .catch((error: unknown) => { if (!cancelled) { logout(); setPageError(error instanceof Error ? error.message : 'Session could not be restored'); } });
    return () => { cancelled = true; };
  }, [session?.token, logout]);

  useEffect(() => { if (snapshot?.orders) setOrders(snapshot.orders); }, [snapshot]);

  useEffect(() => {
    if (!session || connected) return;
    const timer = window.setInterval(() => {
      void getOrders(session.token).then((next) => setOrders(next)).catch(() => { /* Keep UI responsive if transient network error occurs. */ });
    }, 5000);
    return () => window.clearInterval(timer);
  }, [session, connected]);

  if (!session) return <><LoginGate onLogin={saveSession} />{pageError && <div className="fixed bottom-4 left-1/2 -translate-x-1/2 rounded-xl bg-red-700 px-4 py-2 text-xs font-bold text-white">{pageError}</div>}</>;
  return <div className="min-h-screen bg-[#fafafa]">
    <header className="sticky top-0 z-30 border-b border-slate-100 bg-white/95 shadow-[0_5px_24px_rgba(32,33,36,.05)] backdrop-blur">
      <div className="mx-auto flex h-[72px] max-w-7xl items-center justify-between gap-4 px-4 sm:px-6">
        <div className="flex items-center gap-3"><div className="grid h-10 w-10 place-items-center rounded-xl bg-swiggy-orange text-2xl font-extrabold text-white">⌁</div><div><div className="text-sm font-extrabold leading-tight">Campus Connect</div><div className="text-[9px] font-extrabold uppercase tracking-[.14em] text-swiggy-orange">Swiggy Prototype</div></div><span className="hidden h-7 w-px bg-slate-200 sm:block" /><span className="hidden text-xs font-bold text-slate-500 sm:block">Amrita Ettimadai</span></div>
        <div className="flex items-center gap-3"><div className="hidden text-right sm:block"><div className="text-xs font-extrabold">{session.name}</div><div className="text-[9px] font-bold uppercase tracking-wider text-slate-400">{roleLabel[session.role]} · <span className={connected ? 'text-emerald-600' : 'text-amber-600'}>{connected ? 'LIVE' : 'CONNECTING'}</span></div></div><button onClick={logout} className="rounded-lg border border-slate-200 px-3 py-2 text-[10px] font-extrabold text-slate-600 hover:bg-slate-50">Sign out</button></div>
      </div>
    </header>
    {session.role === 'STUDENT' && <StudentDashboard session={session} orders={orders} campus={campus} live={snapshot} onRefresh={refreshOrders} />}
    {session.role === 'CANTEEN' && <CanteenDashboard session={session} orders={orders} live={snapshot} onRefresh={refreshOrders} />}
    {session.role === 'RIDER' && <RiderDashboard session={session} orders={orders} campus={campus} live={snapshot} liveError={liveError} sendLocation={sendLocation} onRefresh={refreshOrders} />}
    {session.role === 'ADMIN' && <AdminDashboard session={session} orders={orders} campus={campus} live={snapshot} onRefresh={refreshOrders} />}
    <footer className="border-t border-slate-100 bg-white px-4 py-5 text-center text-[10px] text-slate-400">Campus Connect · Amrita Vishwa Vidyapeetham, Ettimadai · Razorpay UPI (GPay, PhonePe, Paytm) &amp; Sandbox Checkout</footer>
  </div>;
}
