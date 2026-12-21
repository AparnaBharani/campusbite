import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { api, getAmritaCampusMap, getOrders, logoutApi, useLive } from './api';
import type { CampusGeoJSON, Order, Role, Session } from './types';
import LoginGate, { type PortalKey } from './components/LoginGate';
import { SwiggyPinLogo } from './components/SwiggyBrand';
import VoiceCallProvider from './components/VoiceCall';

const StudentDashboard = lazy(() => import('./components/StudentDashboard'));
const CanteenDashboard = lazy(() => import('./components/CanteenDashboard'));
const RiderDashboard = lazy(() => import('./components/RiderDashboard'));
const AdminDashboard = lazy(() => import('./components/AdminDashboard'));

const SESSION_KEY = 'campus-connect-session-v1';
function readSession(): Session | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY) ?? sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    localStorage.setItem(SESSION_KEY, raw);
    return JSON.parse(raw) as Session | null;
  } catch {
    return null;
  }
}
const roleLabel: Record<Role, string> = { STUDENT: 'Student', CANTEEN: 'Canteen Partner', RIDER: 'Campus Rider', ADMIN: 'Admin Ops' };
const rolePath: Record<Role, string> = { STUDENT: '/student', CANTEEN: '/canteen', RIDER: '/rider', ADMIN: '/admin' };
const portalLoginPath: Record<PortalKey, string> = {
  student: '/login/student',
  canteen: '/login/canteen',
  rider: '/login/rider',
  admin: '/login/admin',
};

function parseRoute(pathname: string): { portal: PortalKey; dashboardRole: Role | null; resetMode: boolean } {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean === '/reset-password') return { portal: 'student', dashboardRole: null, resetMode: true };
  if (clean === '/canteen' || clean === '/login/canteen') return { portal: 'canteen', dashboardRole: clean === '/canteen' ? 'CANTEEN' : null, resetMode: false };
  if (clean === '/rider' || clean === '/login/rider') return { portal: 'rider', dashboardRole: clean === '/rider' ? 'RIDER' : null, resetMode: false };
  if (clean === '/admin' || clean === '/login/admin') return { portal: 'admin', dashboardRole: clean === '/admin' ? 'ADMIN' : null, resetMode: false };
  if (clean === '/student') return { portal: 'student', dashboardRole: 'STUDENT', resetMode: false };
  return { portal: 'student', dashboardRole: null, resetMode: false };
}

export default function App() {
  const [session, setSession] = useState<Session | null>(() => readSession());
  const [pathname, setPathname] = useState<string>(() => window.location.pathname);
  const [orders, setOrders] = useState<Order[]>([]);
  const [campus, setCampus] = useState<CampusGeoJSON | null>(null);
  const [pageError, setPageError] = useState('');
  const [navSignal, setNavSignal] = useState<{ id: number; target: 'location' | 'cart' | 'support' | 'offers' | 'search' } | null>(null);
  const [studentMeta, setStudentMeta] = useState<{ locationLabel: string; cartCount: number; walletBalance: number }>({
    locationLabel: 'Amritam Gate',
    cartCount: 0,
    walletBalance: 150,
  });
  const { snapshot, connected, liveError, sendLocation, sendCallSignal, callSignalRef } = useLive(session?.token ?? null, campus);

  const navigate = useCallback((nextPath: string, replace = false) => {
    if (window.location.pathname !== nextPath) {
      if (replace) window.history.replaceState({}, '', nextPath);
      else window.history.pushState({}, '', nextPath);
    }
    setPathname(nextPath);
  }, []);

  useEffect(() => {
    const onPopState = () => setPathname(window.location.pathname);
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const saveSession = useCallback((next: Session) => {
    const serialized = JSON.stringify(next);
    localStorage.setItem(SESSION_KEY, serialized);
    sessionStorage.setItem(SESSION_KEY, serialized);
    setSession(next);
    navigate(rolePath[next.role]);
  }, [navigate]);

  const logout = useCallback(() => {
    const currentRole = session?.role;
    const tok = session?.token;
    localStorage.removeItem(SESSION_KEY);
    sessionStorage.removeItem(SESSION_KEY);
    setSession(null);
    setOrders([]);
    setCampus(null);
    void logoutApi(tok).catch(() => {});
    const nextPortal: PortalKey = currentRole === 'CANTEEN' ? 'canteen' : currentRole === 'RIDER' ? 'rider' : currentRole === 'ADMIN' ? 'admin' : 'student';
    navigate(portalLoginPath[nextPortal]);
  }, [navigate, session?.role, session?.token]);

  const refreshOrders = useCallback(async () => {
    if (!session) return;
    const next = await getOrders(session.token);
    setOrders(next);
  }, [session]);

  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    Promise.all([api(`/api/auth/me`, session.token), getAmritaCampusMap(), getOrders(session.token)])
      .then(([, mapData, nextOrders]) => {
        if (!cancelled) {
          setCampus(mapData);
          setOrders(nextOrders);
          setPageError('');
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          localStorage.removeItem(SESSION_KEY);
          sessionStorage.removeItem(SESSION_KEY);
          setSession(null);
          setOrders([]);
          setCampus(null);
          setPageError(error instanceof Error ? error.message : 'Session could not be restored');
        }
      });
    return () => { cancelled = true; };
  }, [session?.token]);

  useEffect(() => {
    if (!session) return;
    const expected = rolePath[session.role];
    const clean = pathname.replace(/\/+$/, '') || '/';
    if (clean === '/' || clean.startsWith('/login')) {
      navigate(expected, true);
    }
  }, [session, pathname, navigate]);

  useEffect(() => {
    if (!snapshot?.orders) return;
    setOrders((prev) => {
      const merged = new Map<string, Order>();
      for (const existing of prev) merged.set(existing.id, existing);
      for (const liveOrder of snapshot.orders) merged.set(liveOrder.id, liveOrder);
      return Array.from(merged.values()).sort((a, b) => b.created_at.localeCompare(a.created_at));
    });
  }, [snapshot]);

  useEffect(() => {
    if (!session || connected) return;
    const timer = window.setInterval(() => {
      void getOrders(session.token).then((next) => setOrders(next)).catch(() => { /* Keep UI responsive if transient network error occurs. */ });
    }, 5000);
    return () => window.clearInterval(timer);
  }, [session, connected]);

  const routeInfo = parseRoute(pathname);

  if (!session) {
    return (
      <>
        <LoginGate
          portal={routeInfo.portal}
          initialMode={routeInfo.resetMode ? 'reset' : undefined}
          onNavigate={navigate}
          onSelectPortal={(portal) => navigate(portalLoginPath[portal])}
          onLogin={saveSession}
        />
        {pageError && (
          <div className="fixed bottom-4 left-1/2 z-50 -translate-x-1/2 rounded-xl bg-red-700 px-4 py-2 text-xs font-bold text-white shadow-lift">
            {pageError}
          </div>
        )}
      </>
    );
  }

  const wrongPortal = routeInfo.dashboardRole && routeInfo.dashboardRole !== session.role;
  const activeOrdersCount = orders.filter((o) => !['DELIVERED', 'CANCELLED'].includes(o.status)).length;

  return (
    <VoiceCallProvider token={session.token} sendSignal={sendCallSignal} signalHandlerRef={callSignalRef}>
    <div className="flex min-h-screen flex-col bg-white">
      {/* Swiggy-inspired Sticky White Top Navbar */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[90] focus:rounded-xl focus:bg-swiggy-ink focus:px-4 focus:py-2 focus:text-xs focus:font-extrabold focus:text-white focus:shadow-lg"
      >
        Skip to main content
      </a>
      <header className="sticky top-0 z-30 border-b border-slate-100 bg-white shadow-nav">
        <div className="mx-auto flex h-20 max-w-[1280px] items-center justify-between gap-4 px-4 sm:px-6">
          <div className="flex items-center gap-4 sm:gap-7">
            <button
              type="button"
              onClick={() => navigate(rolePath[session.role])}
              className="group flex items-center gap-2.5 text-left"
            >
              <span className="grid h-11 w-11 place-items-center rounded-xl bg-swiggy-orange text-white shadow-sm transition group-hover:scale-105">
                <SwiggyPinLogo className="h-6 w-6" />
              </span>
              <span className="hidden sm:block">
                <span className="block font-display text-base font-extrabold tracking-tight text-swiggy-ink">
                  Swiggy <span className="text-swiggy-orange">Campus</span>
                </span>
                <span className="block text-[10px] font-bold uppercase tracking-wider text-swiggy-slate">
                  {roleLabel[session.role]} Portal
                </span>
              </span>
            </button>

            {session.role === 'STUDENT' ? (
              <button
                type="button"
                onClick={() => setNavSignal({ id: Date.now(), target: 'location' })}
                className="hidden items-center gap-2 rounded-xl border-l border-slate-200 pl-5 pr-2 py-1.5 text-left transition hover:bg-orange-50/70 md:flex"
              >
                <span className="max-w-[170px] truncate text-xs font-extrabold text-swiggy-ink underline decoration-2 underline-offset-4">
                  {studentMeta.locationLabel}
                </span>
                <span className="text-xs font-medium text-swiggy-slate">Amrita Ettimadai</span>
                <span className="text-xs font-extrabold text-swiggy-orange">▾</span>
              </button>
            ) : (
              <div className="hidden items-center gap-2 border-l border-slate-200 pl-5 md:flex">
                <span className="text-xs font-extrabold text-swiggy-ink underline decoration-2 underline-offset-4">
                  Amrita Vishwa Vidyapeetham
                </span>
                <span className="text-xs font-medium text-swiggy-slate">Ettimadai Campus, Coimbatore</span>
                <span className="text-xs font-extrabold text-swiggy-orange">▾</span>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 sm:gap-4">
            {session.role === 'STUDENT' && (
              <nav aria-label="Student quick links" className="hidden items-center gap-1 lg:flex">
                <button
                  type="button"
                  onClick={() => setNavSignal({ id: Date.now(), target: 'search' })}
                  className="rounded-lg px-2.5 py-1.5 text-xs font-bold text-swiggy-ink hover:text-swiggy-orange"
                >
                  🔍 Search
                </button>
                <button
                  type="button"
                  onClick={() => setNavSignal({ id: Date.now(), target: 'offers' })}
                  className="rounded-lg px-2.5 py-1.5 text-xs font-bold text-swiggy-ink hover:text-swiggy-orange"
                >
                  🏷️ Offers
                </button>
                <button
                  type="button"
                  onClick={() => setNavSignal({ id: Date.now(), target: 'support' })}
                  className="rounded-lg px-2.5 py-1.5 text-xs font-bold text-swiggy-ink hover:text-swiggy-orange"
                >
                  🛟 Help
                </button>
                <button
                  type="button"
                  onClick={() => setNavSignal({ id: Date.now(), target: 'cart' })}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-50 px-3 py-1.5 text-xs font-extrabold text-swiggy-green hover:bg-emerald-100"
                >
                  <span>🛒 Cart</span>
                  {studentMeta.cartCount > 0 && (
                    <span className="rounded-full bg-swiggy-green px-1.5 py-0.5 text-[10px] text-white">
                      {studentMeta.cartCount}
                    </span>
                  )}
                </button>
              </nav>
            )}

            <div className="hidden items-center gap-2 rounded-full border border-slate-200 bg-slate-50 px-3 py-1.5 text-[11px] font-bold text-swiggy-charcoal sm:flex">
              <span className={`h-2 w-2 rounded-full ${connected ? 'animate-pulse bg-swiggy-green' : 'bg-amber-500'}`} />
              <span>{connected ? 'Live GPS' : 'Reconnecting…'}</span>
            </div>

            {session.role === 'STUDENT' && (
              <span className="hidden rounded-full bg-orange-50 px-2.5 py-1 text-[11px] font-extrabold text-swiggy-orange sm:inline-flex">
                ₹{studentMeta.walletBalance} Wallet
              </span>
            )}

            {activeOrdersCount > 0 && (
              <span className="hidden rounded-full bg-orange-50 px-3 py-1.5 text-[11px] font-extrabold text-swiggy-orange xl:inline-flex">
                {activeOrdersCount} Active
              </span>
            )}

            <div className="flex items-center gap-2.5">
              <div className="hidden text-right sm:block">
                <div className="text-xs font-extrabold text-swiggy-ink">{session.name}</div>
                <div className="text-[10px] font-semibold text-swiggy-slate">
                  {rolePath[session.role]} · {session.credential}
                </div>
              </div>
              <button
                type="button"
                onClick={logout}
                className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-extrabold text-swiggy-charcoal transition hover:border-swiggy-orange hover:text-swiggy-orange"
              >
                Sign out
              </button>
            </div>
          </div>
        </div>
      </header>

      <main id="main-content" className="flex-1 bg-[#f8f8fb]">
        {wrongPortal ? (
          <div className="mx-auto max-w-xl px-4 py-16 text-center">
            <div className="rounded-3xl border border-orange-200 bg-white p-8 shadow-card">
              <div className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-orange-50 text-2xl">🔒</div>
              <h1 className="mt-4 font-display text-xl font-extrabold text-swiggy-ink">Portal Access Restricted</h1>
              <p className="mt-2 text-sm text-swiggy-slate">
                You are signed in as <strong className="text-swiggy-ink">{session.name}</strong> ({roleLabel[session.role]}), which does not have access to{' '}
                <code className="rounded bg-slate-100 px-1.5 py-0.5 text-xs">{pathname}</code>.
              </p>
              <div className="mt-6 flex flex-wrap justify-center gap-3">
                <button
                  type="button"
                  onClick={() => navigate(rolePath[session.role])}
                  className="rounded-xl bg-swiggy-orange px-5 py-2.5 text-xs font-extrabold text-white shadow-sm hover:bg-[#e64800]"
                >
                  Open {roleLabel[session.role]} Portal ({rolePath[session.role]})
                </button>
                <button
                  type="button"
                  onClick={logout}
                  className="rounded-xl border border-slate-200 bg-white px-5 py-2.5 text-xs font-extrabold text-swiggy-charcoal hover:bg-slate-50"
                >
                  Sign out &amp; Switch Account
                </button>
              </div>
            </div>
          </div>
        ) : (
          <Suspense fallback={<div className="mx-auto max-w-[1280px] px-4 py-12 text-center text-sm font-bold text-swiggy-slate">Loading portal workspace…</div>}>
            {session.role === 'STUDENT' && (
              <StudentDashboard
                session={session}
                orders={orders}
                campus={campus}
                live={snapshot}
                navSignal={navSignal}
                onHeaderMeta={setStudentMeta}
                onRefresh={refreshOrders}
              />
            )}
            {session.role === 'CANTEEN' && <CanteenDashboard session={session} orders={orders} live={snapshot} onRefresh={refreshOrders} />}
            {session.role === 'RIDER' && <RiderDashboard session={session} orders={orders} campus={campus} live={snapshot} liveError={liveError} sendLocation={sendLocation} onRefresh={refreshOrders} />}
            {session.role === 'ADMIN' && <AdminDashboard session={session} orders={orders} campus={campus} live={snapshot} onRefresh={refreshOrders} />}
          </Suspense>
        )}
      </main>

      {/* Authentic Swiggy Dark Footer */}
      <footer className="bg-swiggy-ink text-white">
        <div className="mx-auto grid max-w-[1280px] gap-8 px-4 py-12 sm:grid-cols-2 sm:px-6 lg:grid-cols-4">
          <div>
            <div className="flex items-center gap-2.5">
              <span className="grid h-9 w-9 place-items-center rounded-xl bg-swiggy-orange text-white">
                <SwiggyPinLogo className="h-5 w-5" />
              </span>
              <span className="font-display text-lg font-extrabold">Swiggy Campus</span>
            </div>
            <p className="mt-3 text-xs leading-relaxed text-slate-400">
              Campus Connect · Amrita Vishwa Vidyapeetham, Ettimadai. Hyperlocal canteen ordering, live 3D telemetry &amp; bipartite dispatch.
            </p>
          </div>
          <div>
            <div className="text-xs font-extrabold uppercase tracking-wider text-white">Campus Canteens</div>
            <ul className="mt-3 space-y-2 text-xs text-slate-400">
              <li>Main Canteen (MC)</li>
              <li>IT Canteen (IT)</li>
              <li>MBA Canteen (MBA)</li>
            </ul>
          </div>
          <div>
            <div className="text-xs font-extrabold uppercase tracking-wider text-white">Portals</div>
            <ul className="mt-3 space-y-2 text-xs text-slate-400">
              <li><button type="button" onClick={() => navigate('/student')} className="hover:text-white">Student Storefront (/student)</button></li>
              <li><button type="button" onClick={() => navigate('/canteen')} className="hover:text-white">Canteen Partner (/canteen)</button></li>
              <li><button type="button" onClick={() => navigate('/rider')} className="hover:text-white">Delivery Fleet (/rider)</button></li>
              <li><button type="button" onClick={() => navigate('/admin')} className="hover:text-white">Admin Ops (/admin)</button></li>
            </ul>
          </div>
          <div>
            <div className="text-xs font-extrabold uppercase tracking-wider text-white">Payments &amp; Routing</div>
            <p className="mt-3 text-xs leading-relaxed text-slate-400">
              Razorpay UPI (GPay, PhonePe, Paytm), Direct UPI QR/UTR &amp; OpenStreetMap 3D campus routing across 40 landmarks.
            </p>
          </div>
        </div>
      </footer>
    </div>
    </VoiceCallProvider>
  );
}
