import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  api,
  bulkMenuAvailability,
  confirmOrderUtr,
  createMenuItem,
  deleteMenuItem,
  getMenu,
  listReviewsApi,
  markOrderReady,
  updateMenuItem,
} from '../api';
import { notifyBrowser, playNotificationChime, requestNotificationPermission } from '../notifications';
import type { CancelReason, LiveSnapshot, MenuItem, Order, OrderReview, Session } from '../types';
import CampusCalendarWidget from './CampusCalendarWidget';
import { FoodArtwork } from './FoodArtwork';
import StaffPasswordBanner from './StaffPasswordBanner';
import ToastStack, { type ToastItem } from './ToastStack';

interface Props {
  session: Session;
  orders: Order[];
  live?: LiveSnapshot | null;
  onRefresh: () => Promise<void>;
}

const reasons: CancelReason[] = ['Food Over', 'Bad Weather - Cannot Deliver', 'Delivery Partner Unavailable'];
const canteenNames = ['Main Canteen', 'IT Canteen', 'MBA Canteen'];
const categories = ['Meals', 'Snacks', 'Rolls', 'Drinks', 'Combos'];
type TabKey = 'orders' | 'menu' | 'insights' | 'calendar';
type OrderFilter = 'all' | 'action' | 'kitchen' | 'completed';
type StockFilter = 'all' | 'in_stock' | 'sold_out';

export default function CanteenDashboard({ session, orders, live, onRefresh }: Props) {
  const managedCanteens = session.canteens.length ? session.canteens : canteenNames;
  const [filter, setFilter] = useState(managedCanteens[0] ?? canteenNames[0]);
  const isMbaPureVeg = filter === 'MBA Canteen';
  const [tab, setTab] = useState<TabKey>('orders');
  const [orderFilter, setOrderFilter] = useState<OrderFilter>('all');
  const [reason, setReason] = useState<CancelReason>(reasons[0]);
  const [prepMinutes, setPrepMinutes] = useState(6);
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [reviews, setReviews] = useState<OrderReview[]>([]);
  const seenOrderIdsRef = useRef<Set<string> | null>(null);
  const seenUtrIdsRef = useRef<Set<string>>(new Set());

  // Editable menu state
  const [menu, setMenu] = useState<MenuItem[]>([]);
  const [menuSearch, setMenuSearch] = useState('');
  const [menuCategory, setMenuCategory] = useState('All');
  const [stockFilter, setStockFilter] = useState<StockFilter>('all');

  // New dish form
  const [newName, setNewName] = useState('');
  const [newPrice, setNewPrice] = useState('50');
  const [newCategory, setNewCategory] = useState('Snacks');
  const [newPrepMinutes, setNewPrepMinutes] = useState('5');
  const [newVeg, setNewVeg] = useState(true);
  const [newAvailable, setNewAvailable] = useState(true);

  // Inline editing state
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editName, setEditName] = useState('');
  const [editPrice, setEditPrice] = useState('');
  const [editCategory, setEditCategory] = useState('Snacks');
  const [editPrep, setEditPrep] = useState('5');
  const [editVeg, setEditVeg] = useState(true);

  async function refreshMenu() {
    const items = await getMenu();
    setMenu(items);
  }

  useEffect(() => {
    void refreshMenu().catch((err) => setError(err instanceof Error ? err.message : 'Could not load menu'));
  }, []);

  useEffect(() => {
    if (live?.menu) setMenu(live.menu);
  }, [live?.menu]);

  useEffect(() => {
    listReviewsApi(session.token, { canteen: filter }).then(setReviews).catch(() => {});
  }, [session.token, filter, tab, orders.length]);

  const canteenOrders = useMemo(() => orders.filter((order) => order.canteen === filter), [orders, filter]);

  useEffect(() => {
    if (seenOrderIdsRef.current === null) {
      seenOrderIdsRef.current = new Set(canteenOrders.map((o) => o.id));
      for (const o of canteenOrders) {
        if (o.payment_status === 'PENDING_VERIFICATION') seenUtrIdsRef.current.add(o.id);
      }
      return;
    }
    for (const o of canteenOrders) {
      if (!seenOrderIdsRef.current.has(o.id) && !['DELIVERED', 'CANCELLED'].includes(o.status)) {
        seenOrderIdsRef.current.add(o.id);
        if (soundEnabled) playNotificationChime('order');
        notifyBrowser(`New Order #${o.id} · ${o.canteen}`, `${o.items.map((i) => `${i.name} × ${i.quantity}`).join(', ')} → ${o.destination}`);
        setToasts((prev) => [
          { id: `${o.id}-${Date.now()}`, title: `New Order #${o.id}`, message: `₹${o.total} · ${o.destination}`, tone: 'warning' },
          ...prev.slice(0, 3),
        ]);
      } else if (o.payment_status === 'PENDING_VERIFICATION' && !seenUtrIdsRef.current.has(o.id)) {
        seenUtrIdsRef.current.add(o.id);
        if (soundEnabled) playNotificationChime('alert');
        notifyBrowser(`Verify UPI UTR · #${o.id}`, `UTR ${o.payment_utr ?? ''} submitted for ₹${o.total}`);
        setToasts((prev) => [
          { id: `utr-${o.id}-${Date.now()}`, title: `Verify UTR #${o.id}`, message: `UTR ${o.payment_utr ?? ''} · ₹${o.total}`, tone: 'info' },
          ...prev.slice(0, 3),
        ]);
      }
    }
  }, [canteenOrders, soundEnabled]);

  const filteredOrders = useMemo(() => {
    if (orderFilter === 'action') {
      return canteenOrders.filter(
        (o) =>
          o.status === 'PLACED' ||
          o.status === 'AVAILABLE_PENDING_PAYMENT' ||
          (o.payment_status === 'PAID' && !o.canteen_confirmed) ||
          o.payment_status === 'PENDING_VERIFICATION',
      );
    }
    if (orderFilter === 'kitchen') {
      return canteenOrders.filter(
        (o) => ['PREPARING', 'PREPARING_AWAITING_RIDER', 'RIDER_AT_CANTEEN', 'FOOD_RECEIVED'].includes(o.status),
      );
    }
    if (orderFilter === 'completed') {
      return canteenOrders.filter((o) =>
        ['OUT_FOR_DELIVERY', 'ARRIVED_AT_HOSTEL', 'DELIVERED', 'CANCELLED'].includes(o.status),
      );
    }
    return canteenOrders;
  }, [canteenOrders, orderFilter]);

  const canteenMenu = useMemo(() => menu.filter((item) => item.canteen === filter), [menu, filter]);

  const filteredMenu = useMemo(() => {
    const q = menuSearch.trim().toLowerCase();
    return canteenMenu.filter((item) => {
      if (q && !item.name.toLowerCase().includes(q) && !item.category.toLowerCase().includes(q)) return false;
      if (menuCategory !== 'All' && item.category !== menuCategory) return false;
      if (stockFilter === 'in_stock' && !item.available) return false;
      if (stockFilter === 'sold_out' && item.available) return false;
      return true;
    });
  }, [canteenMenu, menuSearch, menuCategory, stockFilter]);

  const stats = useMemo(() => {
    const actionCount = canteenOrders.filter(
      (o) => o.status === 'PLACED' || o.status === 'AVAILABLE_PENDING_PAYMENT' || (o.payment_status === 'PAID' && !o.canteen_confirmed) || o.payment_status === 'PENDING_VERIFICATION',
    ).length;
    const kitchenCount = canteenOrders.filter(
      (o) => ['PREPARING', 'PREPARING_AWAITING_RIDER', 'RIDER_AT_CANTEEN', 'FOOD_RECEIVED'].includes(o.status),
    ).length;
    const deliveredOrders = canteenOrders.filter((o) => o.status === 'DELIVERED');
    const paidOrders = canteenOrders.filter((o) => o.payment_status === 'PAID' && o.status !== 'CANCELLED');
    const paidRevenue = paidOrders.reduce((sum, o) => sum + o.total, 0);
    const inStockCount = canteenMenu.filter((item) => item.available).length;
    const avgPrep = canteenMenu.length
      ? (canteenMenu.reduce((sum, item) => sum + (item.prep_minutes ?? 5), 0) / canteenMenu.length).toFixed(1)
      : '0';

    const dishTotals = new Map<string, { qty: number; revenue: number }>();
    const gateTotals = new Map<string, number>();
    for (const order of canteenOrders) {
      if (order.status === 'CANCELLED') continue;
      gateTotals.set(order.destination, (gateTotals.get(order.destination) ?? 0) + 1);
      for (const item of order.items) {
        const current = dishTotals.get(item.name) ?? { qty: 0, revenue: 0 };
        current.qty += item.quantity;
        current.revenue += item.quantity * item.unit_price;
        dishTotals.set(item.name, current);
      }
    }
    const topDishes = [...dishTotals.entries()].sort((a, b) => b[1].qty - a[1].qty).slice(0, 6);
    const topGates = [...gateTotals.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
    return {
      actionCount,
      kitchenCount,
      deliveredCount: deliveredOrders.length,
      paidCount: paidOrders.length,
      paidRevenue,
      avgOrderValue: paidOrders.length ? Math.round(paidRevenue / paidOrders.length) : 0,
      inStockCount,
      totalMenuCount: canteenMenu.length,
      avgPrep,
      topDishes,
      topGates,
    };
  }, [canteenOrders, canteenMenu]);

  async function action(orderId: string, actionName: 'accept' | 'handover' | 'cancel') {
    setBusyId(orderId);
    setError('');
    setNotice('');
    try {
      await api(`/api/orders/${orderId}/${actionName}`, session.token, {
        method: 'POST',
        ...(actionName === 'cancel'
          ? { body: JSON.stringify({ reason }) }
          : actionName === 'accept'
            ? { body: JSON.stringify({ prep_minutes: prepMinutes }) }
            : {}),
      });
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update order');
    } finally {
      setBusyId('');
    }
  }

  async function reviewUtr(orderId: string, approved: boolean) {
    setBusyId(orderId);
    setError('');
    setNotice('');
    try {
      await confirmOrderUtr(orderId, session.token, { approved, prep_minutes: prepMinutes });
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update UPI verification');
    } finally {
      setBusyId('');
    }
  }

  async function markReady(orderId: string) {
    setBusyId(orderId);
    setError('');
    setNotice('');
    try {
      await markOrderReady(session.token, orderId);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not mark order ready');
    } finally {
      setBusyId('');
    }
  }

  async function handleAddDish(event: FormEvent) {
    event.preventDefault();
    const parsedPrice = Number(newPrice);
    const parsedPrep = Number(newPrepMinutes);
    if (!newName.trim() || !Number.isFinite(parsedPrice) || parsedPrice < 1) {
      setError('Enter a valid dish name and positive price.');
      return;
    }
    setBusyId('add-dish');
    setError('');
    setNotice('');
    try {
      const created = await createMenuItem(session.token, {
        canteen: filter,
        name: newName.trim(),
        price: Math.round(parsedPrice),
        category: newCategory,
        vegetarian: isMbaPureVeg ? true : newVeg,
        prep_minutes: Math.min(30, Math.max(1, Math.round(parsedPrep || 5))),
        available: newAvailable,
      });
      setMenu((prev) => [...prev, created]);
      setNewName('');
      setNewPrice('50');
      setNotice(`Added "${created.name}" (₹${created.price}) to ${filter}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add menu item');
    } finally {
      setBusyId('');
    }
  }

  function startEdit(item: MenuItem) {
    setEditingId(item.id);
    setEditName(item.name);
    setEditPrice(String(item.price));
    setEditCategory(item.category);
    setEditPrep(String(item.prep_minutes ?? 5));
    setEditVeg(item.vegetarian);
    setError('');
    setNotice('');
  }

  async function handleSaveEdit(itemId: number) {
    const parsedPrice = Number(editPrice);
    const parsedPrep = Number(editPrep);
    if (!editName.trim() || !Number.isFinite(parsedPrice) || parsedPrice < 1) {
      setError('Dish name and positive price are required.');
      return;
    }
    setBusyId(`menu-${itemId}`);
    setError('');
    setNotice('');
    try {
      const updated = await updateMenuItem(session.token, itemId, {
        name: editName.trim(),
        price: Math.round(parsedPrice),
        category: editCategory,
        prep_minutes: Math.min(30, Math.max(1, Math.round(parsedPrep || 5))),
        vegetarian: isMbaPureVeg ? true : editVeg,
      });
      setMenu((prev) => prev.map((entry) => (entry.id === itemId ? updated : entry)));
      setEditingId(null);
      setNotice(`Updated "${updated.name}" (₹${updated.price}, ~${updated.prep_minutes ?? 5}m prep).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save dish edits');
    } finally {
      setBusyId('');
    }
  }

  async function handleToggleStock(item: MenuItem) {
    setBusyId(`menu-${item.id}`);
    setError('');
    setNotice('');
    try {
      const updated = await updateMenuItem(session.token, item.id, { available: !item.available });
      setMenu((prev) => prev.map((entry) => (entry.id === item.id ? updated : entry)));
      setNotice(`${updated.name} is now ${updated.available ? 'In Stock' : 'Sold Out'}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update stock status');
    } finally {
      setBusyId('');
    }
  }

  async function handleDeleteDish(item: MenuItem) {
    setBusyId(`menu-${item.id}`);
    setError('');
    setNotice('');
    try {
      await deleteMenuItem(session.token, item.id);
      setMenu((prev) => prev.filter((entry) => entry.id !== item.id));
      if (editingId === item.id) setEditingId(null);
      setNotice(`Removed "${item.name}" from ${item.canteen}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete menu item');
    } finally {
      setBusyId('');
    }
  }

  async function handleBulkStock(available: boolean) {
    setBusyId('bulk-stock');
    setError('');
    setNotice('');
    try {
      const res = await bulkMenuAvailability(session.token, filter, available);
      setMenu((prev) => prev.map((item) => (item.canteen === filter ? { ...item, available } : item)));
      setNotice(
        available
          ? `Resumed all ${res.updated_count} items at ${filter}.`
          : `Paused entire ${filter} menu (${res.updated_count} items marked Sold Out).`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update kitchen status');
    } finally {
      setBusyId('');
    }
  }

  const allPaused = canteenMenu.length > 0 && stats.inStockCount === 0;

  return (
    <div className="mx-auto max-w-[1280px] space-y-6 px-4 py-7 sm:px-6">
      {/* Header & Canteen Switcher */}
      <div className="flex flex-wrap items-end justify-between gap-4 rounded-2xl bg-swiggy-ink p-6 text-white shadow-card">
        <div>
          <div className="text-[10px] font-extrabold uppercase tracking-[.16em] text-swiggy-orange">
            Swiggy Partner Console · {filter}
          </div>
          <h1 className="mt-1 font-display text-2xl font-extrabold">{filter} Partner Hub</h1>
          <p className="mt-1 text-sm text-slate-300">
            Manage live student orders, verify UPI UTRs, edit dishes/prices/prep times, and track kitchen demand.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {managedCanteens.length > 1 ? (
            <div className="flex rounded-xl border border-white/15 bg-white/10 p-1">
              {managedCanteens.map((name) => (
                <button
                  key={name}
                  type="button"
                  onClick={() => {
                    setFilter(name);
                    setEditingId(null);
                    setError('');
                    setNotice('');
                  }}
                  className={`rounded-lg px-3 py-1.5 text-xs font-extrabold transition ${
                    filter === name ? 'bg-swiggy-orange text-white shadow-sm' : 'text-slate-200 hover:text-white'
                  }`}
                >
                  {name}
                </button>
              ))}
            </div>
          ) : (
            <span className="rounded-xl bg-swiggy-orange px-3.5 py-2 text-xs font-extrabold text-white">
              {filter}
            </span>
          )}

          <button
            type="button"
            disabled={busyId === 'bulk-stock' || !canteenMenu.length}
            onClick={() => void handleBulkStock(allPaused)}
            className={`rounded-xl px-3.5 py-2 text-xs font-extrabold transition disabled:opacity-50 ${
              allPaused
                ? 'bg-swiggy-green text-white hover:bg-[#158a5e]'
                : 'bg-amber-400 text-swiggy-ink hover:bg-amber-300'
            }`}
          >
            {allPaused ? 'Resume Kitchen Menu' : 'Pause Kitchen Menu'}
          </button>

          <button
            type="button"
            onClick={() => {
              setSoundEnabled((v) => !v);
              void requestNotificationPermission();
            }}
            className="rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-xs font-extrabold text-white hover:bg-white/20"
          >
            {soundEnabled ? '🔔 Alerts On' : '🔕 Muted'}
          </button>

          <button
            type="button"
            onClick={() => {
              void Promise.all([onRefresh(), refreshMenu()]);
            }}
            className="rounded-xl border border-white/20 bg-white/10 px-3.5 py-2 text-xs font-extrabold text-white hover:bg-white/20"
          >
            Refresh
          </button>
        </div>
      </div>

      {/* Live KPI Cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-2xl border border-slate-100 bg-white p-4 shadow-card">
          <div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">Needs Action</div>
          <div className="mt-1 text-2xl font-extrabold text-swiggy-orange">{stats.actionCount}</div>
          <div className="mt-1 text-[11px] font-semibold text-slate-500">New &amp; pending UPI UTR</div>
        </div>
        <div className="rounded-2xl border border-slate-100 bg-white p-4 shadow-card">
          <div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">In Kitchen</div>
          <div className="mt-1 text-2xl font-extrabold text-slate-900">{stats.kitchenCount}</div>
          <div className="mt-1 text-[11px] font-semibold text-slate-500">Cooking &amp; awaiting rider</div>
        </div>
        <div className="rounded-2xl border border-slate-100 bg-white p-4 shadow-card">
          <div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">Paid Revenue</div>
          <div className="mt-1 text-2xl font-extrabold text-emerald-700">₹{stats.paidRevenue.toLocaleString()}</div>
          <div className="mt-1 text-[11px] font-semibold text-slate-500">
            {stats.paidCount} paid · {stats.deliveredCount} delivered
          </div>
        </div>
        <div className="rounded-2xl border border-slate-100 bg-white p-4 shadow-card">
          <div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">Live Menu</div>
          <div className="mt-1 text-2xl font-extrabold text-slate-900">
            {stats.inStockCount}/{stats.totalMenuCount}
          </div>
          <div className="mt-1 text-[11px] font-semibold text-slate-500">In stock · ~{stats.avgPrep}m avg prep</div>
        </div>
      </div>

      {notice && (
        <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-bold text-emerald-900">
          {notice}
        </div>
      )}
      {error && (
        <div role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-xs font-semibold text-red-700">
          {error}
        </div>
      )}
      <StaffPasswordBanner session={session} />

      {/* Primary Section Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setTab('orders')}
            className={`rounded-xl px-4 py-2 text-xs font-extrabold transition ${
              tab === 'orders' ? 'bg-slate-900 text-white' : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            Live Orders ({canteenOrders.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('menu')}
            className={`rounded-xl px-4 py-2 text-xs font-extrabold transition ${
              tab === 'menu' ? 'bg-slate-900 text-white' : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            Editable Menu ({canteenMenu.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('insights')}
            className={`rounded-xl px-4 py-2 text-xs font-extrabold transition ${
              tab === 'insights' ? 'bg-slate-900 text-white' : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            Sales &amp; Prep Insights
          </button>
          <button
            type="button"
            onClick={() => setTab('calendar')}
            className={`rounded-xl px-4 py-2 text-xs font-extrabold transition ${
              tab === 'calendar' ? 'bg-slate-900 text-white' : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            Order Calendar
          </button>
        </div>
        {isMbaPureVeg && (
          <span className="rounded-full bg-emerald-50 px-3 py-1 text-[11px] font-extrabold text-emerald-700 border border-emerald-200">
            🌿 100% Pure Veg Canteen
          </span>
        )}
      </div>

      {/* TAB 1: LIVE ORDERS */}
      {tab === 'orders' && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                ['all', `All (${canteenOrders.length})`],
                ['action', `Needs Action (${stats.actionCount})`],
                ['kitchen', `Kitchen Queue (${stats.kitchenCount})`],
                ['completed', 'Out / Completed'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setOrderFilter(key)}
                className={`rounded-full px-3.5 py-1.5 text-[11px] font-extrabold transition ${
                  orderFilter === key
                    ? 'bg-orange-100 text-swiggy-orange'
                    : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="grid gap-4">
            {filteredOrders.map((order) => (
              <article key={order.id} className="rounded-2xl border border-slate-100 bg-white p-5 shadow-card">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-extrabold">Order #{order.id}</span>
                      {(order.batch_size ?? 1) > 1 && (
                        <span className="rounded-full bg-purple-100 px-2.5 py-0.5 text-[10px] font-extrabold text-purple-800">
                          BATCHED ({order.batch_size} orders)
                        </span>
                      )}
                      {order.is_preorder && order.preorder_slot && (
                        <span className="rounded-full bg-indigo-100 px-2.5 py-0.5 text-[10px] font-extrabold text-indigo-800">
                          PREORDER · {order.preorder_slot}
                        </span>
                      )}
                      {order.coupon_code && (
                        <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[10px] font-extrabold text-emerald-800">
                          {order.coupon_code} (−₹{order.discount_amount ?? 0})
                        </span>
                      )}
                      {order.jit_state && (
                        <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[10px] font-bold text-slate-600">
                          {order.jit_state}
                        </span>
                      )}
                    </div>
                    <div className="mt-1 text-xs text-slate-500">
                      Student {order.student} · {order.destination} ·{' '}
                      {new Date(order.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </div>
                    <div className="mt-3 text-xs font-semibold text-slate-700">
                      {order.items.map((item) => {
                        const custom = [item.variant_label, ...(item.addons ?? []).map((a) => a.name)].filter(Boolean).join(', ');
                        return `${item.name}${custom ? ` (${custom})` : ''} × ${item.quantity}`;
                      }).join(' · ')}
                    </div>
                    {order.cooking_instructions && (
                      <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] font-bold text-amber-950">
                        Kitchen Note: {order.cooking_instructions}
                      </div>
                    )}
                  </div>
                  <div className="text-right">
                    <span
                      className={`rounded-full px-2.5 py-1 text-[10px] font-extrabold ${
                        order.status === 'CANCELLED' ? 'bg-red-100 text-red-700' : 'bg-orange-100 text-orange-700'
                      }`}
                    >
                      {order.status.replaceAll('_', ' ')}
                    </span>
                    <div className="mt-2 text-sm font-extrabold">₹{order.total}</div>
                    {order.payment_mode === 'cod' && order.payment_status !== 'PAID' && (
                      <div className="mt-1 text-[10px] font-extrabold text-amber-700">
                        💵 CASH ON DELIVERY (₹{order.total})
                      </div>
                    )}
                    {order.payment_status === 'PAID' && (
                      <div className="mt-1 text-[10px] font-extrabold text-emerald-700">
                        ✓ PAID TO {order.paid_to?.toUpperCase()}
                        {order.payment_app ? ` · ${order.payment_app.toUpperCase()}` : ''}
                      </div>
                    )}
                    {order.payment_status === 'PENDING_VERIFICATION' && (
                      <div className="mt-1 text-[10px] font-extrabold text-amber-700">
                        ⏳ VERIFY UTR {order.payment_utr}
                      </div>
                    )}
                  </div>
                </div>

                {order.payment_status === 'PENDING_VERIFICATION' &&
                  (order.status === 'PLACED' || order.status === 'AVAILABLE_PENDING_PAYMENT') && (
                    <div className="mt-4 space-y-2.5 rounded-xl border border-amber-200 bg-amber-50 p-4">
                      <div className="text-xs font-extrabold text-amber-950">
                        Verify ₹{order.total} UPI Payment in your bank/GPay app before confirming
                      </div>
                      <div className="text-xs text-amber-900">
                        App: <strong>{order.payment_app ?? 'UPI'}</strong> · 12-digit UTR:{' '}
                        <span className="rounded bg-white px-2 py-0.5 font-mono font-extrabold">
                          {order.payment_utr}
                        </span>
                        {order.upi_id ? ` · From: ${order.upi_id}` : ''}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {order.status === 'PLACED' && (
                          <select
                            aria-label="Estimated kitchen preparation time"
                            value={prepMinutes}
                            onChange={(event) => setPrepMinutes(Number(event.target.value))}
                            className="rounded-lg border border-amber-300 bg-white px-3 py-2 text-xs font-bold"
                          >
                            {[5, 6, 8, 12].map((minutes) => (
                              <option key={minutes} value={minutes}>
                                {minutes} min
                              </option>
                            ))}
                          </select>
                        )}
                        <button
                          disabled={busyId === order.id}
                          onClick={() => void reviewUtr(order.id, true)}
                          className="rounded-lg bg-swiggy-green px-4 py-2 text-xs font-extrabold text-white disabled:opacity-60"
                        >
                          ✓ Confirm UPI Received &amp; Dispatch Rider
                        </button>
                        <button
                          disabled={busyId === order.id}
                          onClick={() => void reviewUtr(order.id, false)}
                          className="rounded-lg border border-red-200 bg-white px-3 py-2 text-xs font-extrabold text-red-700 disabled:opacity-60"
                        >
                          ✕ Not Received (Reject UTR)
                        </button>
                      </div>
                    </div>
                  )}

                {order.status === 'PLACED' && order.payment_status !== 'PENDING_VERIFICATION' && (
                  <div className="mt-4 space-y-2 border-t border-slate-100 pt-4">
                    {order.payment_status === 'PAID' && (
                      <div className="text-xs font-bold text-emerald-700">
                        Student already paid via {order.payment_app ?? 'UPI'}. Confirming availability starts prep and
                        dispatches the rider immediately.
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-bold text-slate-600">Prep time</span>
                      <select
                        aria-label="Estimated kitchen preparation time"
                        value={prepMinutes}
                        onChange={(event) => setPrepMinutes(Number(event.target.value))}
                        className="rounded-lg border border-slate-200 px-3 py-2.5 text-xs font-bold"
                      >
                        {[5, 6, 8, 12].map((minutes) => (
                          <option key={minutes} value={minutes}>
                            {minutes} min
                          </option>
                        ))}
                      </select>
                      <button
                        disabled={busyId === order.id}
                        onClick={() => void action(order.id, 'accept')}
                        className="rounded-lg bg-swiggy-green px-4 py-2.5 text-xs font-extrabold text-white disabled:opacity-60"
                      >
                        Confirm Food Available
                      </button>
                    </div>
                  </div>
                )}

                {order.status === 'AVAILABLE_PENDING_PAYMENT' && (
                  <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-4">
                    <span className="text-xs font-bold text-slate-600">
                      Prep estimate: {order.prep_minutes} min ·{' '}
                      {order.payment_status === 'PENDING_VERIFICATION'
                        ? 'waiting for UTR confirmation'
                        : 'waiting for student payment'}
                    </span>
                    <select
                      aria-label="Cancellation reason"
                      value={reason}
                      onChange={(event) => setReason(event.target.value as CancelReason)}
                      className="rounded-lg border border-slate-200 px-3 py-2.5 text-xs"
                    >
                      {reasons.map((value) => (
                        <option key={value}>{value}</option>
                      ))}
                    </select>
                    <button
                      disabled={busyId === order.id}
                      onClick={() => void action(order.id, 'cancel')}
                      className="rounded-lg border border-red-200 px-4 py-2.5 text-xs font-extrabold text-red-700"
                    >
                      Cancel Order
                    </button>
                  </div>
                )}

                {order.status === 'PREPARING' && (
                  <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
                    <span className="text-xs font-semibold text-slate-600">
                      {order.jit_state ?? 'Kitchen cooking'} · {Math.floor(order.prep_remaining_sec / 60)}:
                      {String(order.prep_remaining_sec % 60).padStart(2, '0')} remaining
                    </span>
                    {!order.ready_for_pickup ? (
                      <button
                        disabled={busyId === order.id}
                        onClick={() => void markReady(order.id)}
                        className="rounded-lg bg-swiggy-orange px-4 py-2 text-xs font-extrabold text-white disabled:opacity-60"
                      >
                        Mark Ready for Pickup
                      </button>
                    ) : (
                      <span className="rounded-lg bg-emerald-50 px-4 py-2 text-xs font-extrabold text-emerald-700">
                        Ready for Pickup
                      </span>
                    )}
                  </div>
                )}

                {order.payment_status === 'PAID' && !order.canteen_confirmed && !['DELIVERED', 'CANCELLED'].includes(order.status) && (
                  <div className="mt-4 flex flex-wrap items-center gap-2 rounded-xl border border-blue-100 bg-blue-50 p-3">
                    <span className="text-xs font-semibold text-blue-900">Paid-first order: acknowledge food availability and the current prep estimate. Dispatch may already be underway.</span>
                    <button
                      disabled={busyId === order.id}
                      onClick={() => void action(order.id, 'accept')}
                      className="rounded-lg bg-blue-800 px-3 py-2 text-[11px] font-extrabold text-white disabled:opacity-60"
                    >
                      Confirm Food &amp; Prep Estimate
                    </button>
                  </div>
                )}

                {(order.status === 'PREPARING_AWAITING_RIDER' || order.status === 'RIDER_AT_CANTEEN') && (
                  <div className="mt-4 space-y-3 border-t border-slate-100 pt-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-2 text-sm font-extrabold">
                          <span>
                            {order.status === 'RIDER_AT_CANTEEN' ? 'Rider at canteen · kitchen prep' : 'Kitchen prep'} · {Math.floor(order.prep_remaining_sec / 60)}:
                            {String(order.prep_remaining_sec % 60).padStart(2, '0')} remaining
                          </span>
                          {!order.ready_for_pickup && order.prep_remaining_sec === 0 && (
                            <span className="animate-pulse rounded-full bg-red-100 px-2.5 py-0.5 text-[10px] font-extrabold text-red-700">
                              ⚠ Prep SLA Due
                            </span>
                          )}
                          {!order.ready_for_pickup && order.prep_remaining_sec > 0 && order.prep_remaining_sec <= 60 && (
                            <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-[10px] font-extrabold text-amber-800">
                              ⚡ Due &lt; 1m
                            </span>
                          )}
                        </div>
                        <div className="mt-1 text-xs font-semibold text-slate-500">
                          {order.rider_name ?? 'Rider'}: {order.rider_status?.replaceAll('_', ' ') ?? 'RIDER_REQUESTED'}{' '}
                          · {order.rider_accepted ? 'accepted request' : 'awaiting acceptance'}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        {!order.ready_for_pickup && order.prep_remaining_sec > 0 && (
                          <button
                            disabled={busyId === order.id}
                            onClick={() => void markReady(order.id)}
                            className="rounded-lg border border-orange-200 px-3 py-1.5 text-[11px] font-extrabold text-swiggy-orange hover:bg-orange-50"
                          >
                            Mark Ready
                          </button>
                        )}
                        <span className="rounded-full bg-orange-50 px-3 py-1 text-[10px] font-extrabold text-swiggy-orange">
                          Prep {order.prep_minutes}m
                        </span>
                      </div>
                    </div>
                    {order.prep_remaining_sec === 0 && order.rider_status === 'AT_CANTEEN' ? (
                      <button
                        disabled={busyId === order.id}
                        onClick={() => void action(order.id, 'handover')}
                        className="rounded-lg bg-swiggy-orange px-4 py-2.5 text-xs font-extrabold text-white disabled:opacity-60"
                      >
                        Handover Food to Rider ({order.rider_name ?? 'Rider'})
                      </button>
                    ) : (
                      <div className="text-xs font-semibold text-slate-500">
                        Handover unlocks when prep is complete and {order.rider_name ?? 'Rider'} reaches the canteen.
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        aria-label="Cancellation reason"
                        value={reason}
                        onChange={(event) => setReason(event.target.value as CancelReason)}
                        className="rounded-lg border border-slate-200 px-3 py-2 text-xs"
                      >
                        {reasons.map((value) => (
                          <option key={value}>{value}</option>
                        ))}
                      </select>
                      <button
                        disabled={busyId === order.id}
                        onClick={() => void action(order.id, 'cancel')}
                        className="rounded-lg border border-red-200 px-3 py-2 text-xs font-extrabold text-red-700"
                      >
                        Cancel before handover
                      </button>
                    </div>
                  </div>
                )}
                {order.status === 'FOOD_RECEIVED' && (
                  <div className="mt-4 rounded-xl bg-emerald-50 p-3 text-xs font-extrabold text-emerald-900">
                    Food handed to {order.rider_name ?? 'the rider'} · en route to {order.destination}
                  </div>
                )}

                {order.status === 'OUT_FOR_DELIVERY' && (
                  <div className="mt-4 rounded-xl bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-800">
                    {order.rider_name ?? 'Rider'} has received the food. The hostel ride is underway.
                  </div>
                )}
                {order.status === 'CANCELLED' && (
                  <div className="mt-3 text-xs font-bold text-red-700">Cancelled: {order.cancel_reason}</div>
                )}
              </article>
            ))}

            {!filteredOrders.length && (
              <div className="rounded-2xl border border-dashed border-slate-200 bg-white p-8 text-center">
                <div className="text-3xl">🥡</div>
                <p className="mt-2 text-sm font-extrabold">
                  No {orderFilter === 'all' ? '' : `${orderFilter} `}orders for {filter}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  New student orders arrive here live. Meanwhile, manage dishes, prices, and stock below.
                </p>
                <button
                  type="button"
                  onClick={() => setTab('menu')}
                  className="mt-4 rounded-xl bg-swiggy-orange px-4 py-2 text-xs font-extrabold text-white hover:bg-orange-600"
                >
                  Open Editable Menu ({canteenMenu.length} dishes)
                </button>
              </div>
            )}
          </div>

          {/* Quick Stock Switcher right on the Live Orders view */}
          <section className="rounded-2xl border border-slate-100 bg-white p-5 shadow-card">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-extrabold">Quick Stock Control · {filter}</h2>
                <p className="text-[11px] text-slate-500">
                  Tap any dish to toggle In Stock / Sold Out on the student storefront immediately.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTab('menu')}
                className="text-xs font-extrabold text-swiggy-orange hover:underline"
              >
                Edit Prices &amp; Add Dishes →
              </button>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              {canteenMenu.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  disabled={busyId === `menu-${item.id}`}
                  onClick={() => void handleToggleStock(item)}
                  className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-bold transition disabled:opacity-50 ${
                    item.available
                      ? 'border-emerald-200 bg-emerald-50/70 text-emerald-900 hover:bg-emerald-100'
                      : 'border-slate-200 bg-slate-100 text-slate-500 line-through hover:bg-slate-200'
                  }`}
                >
                  <span className={`h-2 w-2 rounded-full ${item.available ? 'bg-emerald-500' : 'bg-slate-400'}`} />
                  <span>{item.name}</span>
                  <span className="font-extrabold">₹{item.price}</span>
                  <span className="text-[10px] uppercase">{item.available ? 'In Stock' : 'Sold Out'}</span>
                </button>
              ))}
            </div>
          </section>
        </div>
      )}

      {/* TAB 2: EDITABLE MENU MANAGER */}
      {tab === 'menu' && (
        <div className="space-y-6">
          {/* Add New Dish Form */}
          <section className="rounded-2xl border border-slate-100 bg-white p-5 shadow-card">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-extrabold">Add New Dish to {filter}</h2>
                <p className="text-xs text-slate-500">
                  Changes sync straight to students, pricing validation, and JIT prep estimates.
                </p>
              </div>
              <span className="rounded-full bg-orange-50 px-3 py-1 text-[10px] font-extrabold text-swiggy-orange">
                LIVE SYNC
              </span>
            </div>

            <form onSubmit={handleAddDish} className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
              <label className="text-[11px] font-bold text-slate-600 lg:col-span-2">
                Dish Name
                <input
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  required
                  minLength={2}
                  maxLength={80}
                  placeholder="e.g. Gobi Manchurian"
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold outline-none focus:border-swiggy-orange"
                />
              </label>

              <label className="text-[11px] font-bold text-slate-600">
                Price (₹)
                <input
                  type="number"
                  min={1}
                  max={5000}
                  value={newPrice}
                  onChange={(e) => setNewPrice(e.target.value)}
                  required
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold outline-none focus:border-swiggy-orange"
                />
              </label>

              <label className="text-[11px] font-bold text-slate-600">
                Category
                <select
                  value={newCategory}
                  onChange={(e) => setNewCategory(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold outline-none focus:border-swiggy-orange"
                >
                  {categories.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
              </label>

              <label className="text-[11px] font-bold text-slate-600">
                Prep Time (min)
                <input
                  type="number"
                  min={1}
                  max={30}
                  value={newPrepMinutes}
                  onChange={(e) => setNewPrepMinutes(e.target.value)}
                  required
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold outline-none focus:border-swiggy-orange"
                />
              </label>

              <div className="flex flex-col justify-end gap-2">
                <div className="flex items-center gap-3 text-[11px] font-bold text-slate-700">
                  <label className="flex items-center gap-1">
                    <input
                      type="checkbox"
                      checked={isMbaPureVeg ? true : newVeg}
                      disabled={isMbaPureVeg}
                      onChange={(e) => setNewVeg(e.target.checked)}
                    />
                    {isMbaPureVeg ? 'Pure Veg Only' : 'Veg'}
                  </label>
                  <label className="flex items-center gap-1">
                    <input type="checkbox" checked={newAvailable} onChange={(e) => setNewAvailable(e.target.checked)} />
                    In Stock
                  </label>
                </div>
                <button
                  disabled={busyId === 'add-dish'}
                  className="w-full rounded-xl bg-swiggy-orange px-4 py-2 text-xs font-extrabold text-white hover:bg-orange-600 disabled:opacity-60"
                >
                  {busyId === 'add-dish' ? 'Adding…' : '+ Add Dish'}
                </button>
              </div>
            </form>
          </section>

          {/* Menu Filter + Bulk Actions */}
          <section className="rounded-2xl border border-slate-100 bg-white p-5 shadow-card">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  value={menuSearch}
                  onChange={(e) => setMenuSearch(e.target.value)}
                  placeholder={`Search ${filter} dishes…`}
                  className="rounded-xl border border-slate-200 px-3 py-2 text-xs outline-none focus:border-swiggy-orange"
                />
                <select
                  aria-label="Filter menu by category"
                  value={menuCategory}
                  onChange={(e) => setMenuCategory(e.target.value)}
                  className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold"
                >
                  <option value="All">All Categories</option>
                  {categories.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Filter menu by stock status"
                  value={stockFilter}
                  onChange={(e) => setStockFilter(e.target.value as StockFilter)}
                  className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold"
                >
                  <option value="all">All Stock ({canteenMenu.length})</option>
                  <option value="in_stock">In Stock ({stats.inStockCount})</option>
                  <option value="sold_out">Sold Out ({canteenMenu.length - stats.inStockCount})</option>
                </select>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busyId === 'bulk-stock'}
                  onClick={() => void handleBulkStock(true)}
                  className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-extrabold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
                >
                  Mark All In Stock
                </button>
                <button
                  type="button"
                  disabled={busyId === 'bulk-stock'}
                  onClick={() => void handleBulkStock(false)}
                  className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-extrabold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                >
                  Mark All Sold Out
                </button>
              </div>
            </div>

            <div className="mt-4 grid gap-3">
              {filteredMenu.map((item) => {
                const isEditing = editingId === item.id;
                const isBusy = busyId === `menu-${item.id}`;
                return (
                  <div
                    key={item.id}
                    className={`rounded-2xl border p-4 transition ${
                      item.available ? 'border-slate-200 bg-white' : 'border-slate-200 bg-slate-50/80'
                    }`}
                  >
                    {isEditing ? (
                      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
                        <label className="text-[11px] font-bold text-slate-600 lg:col-span-2">
                          Dish Name
                          <input
                            value={editName}
                            onChange={(e) => setEditName(e.target.value)}
                            className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold outline-none focus:border-swiggy-orange"
                          />
                        </label>
                        <label className="text-[11px] font-bold text-slate-600">
                          Price (₹)
                          <input
                            type="number"
                            min={1}
                            max={5000}
                            value={editPrice}
                            onChange={(e) => setEditPrice(e.target.value)}
                            className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold outline-none focus:border-swiggy-orange"
                          />
                        </label>
                        <label className="text-[11px] font-bold text-slate-600">
                          Category
                          <select
                            value={editCategory}
                            onChange={(e) => setEditCategory(e.target.value)}
                            className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold outline-none focus:border-swiggy-orange"
                          >
                            {categories.map((cat) => (
                              <option key={cat} value={cat}>
                                {cat}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="text-[11px] font-bold text-slate-600">
                          Prep (min)
                          <input
                            type="number"
                            min={1}
                            max={30}
                            value={editPrep}
                            onChange={(e) => setEditPrep(e.target.value)}
                            className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold outline-none focus:border-swiggy-orange"
                          />
                        </label>
                        <div className="flex flex-col justify-end gap-2">
                          <label className="flex items-center gap-1.5 text-[11px] font-bold text-slate-700">
                            <input
                              type="checkbox"
                              checked={isMbaPureVeg ? true : editVeg}
                              disabled={isMbaPureVeg}
                              onChange={(e) => setEditVeg(e.target.checked)}
                            />
                            {isMbaPureVeg ? 'Pure Veg Only' : 'Vegetarian'}
                          </label>
                          <div className="flex gap-2">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleSaveEdit(item.id)}
                              className="flex-1 rounded-xl bg-swiggy-green px-3 py-2 text-xs font-extrabold text-white disabled:opacity-60"
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingId(null)}
                              className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold text-slate-600"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-3">
                          <FoodArtwork name={item.name} category={item.category} className="h-12 w-14 shrink-0" />
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-extrabold text-slate-900">{item.name}</span>
                              <span
                                className={`rounded-md px-2 py-0.5 text-[10px] font-extrabold ${
                                  item.vegetarian ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'
                                }`}
                              >
                                {item.vegetarian ? 'VEG' : 'NON-VEG'}
                              </span>
                              <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-600">
                                {item.category}
                              </span>
                            </div>
                            <div className="mt-1 text-xs font-semibold text-slate-500">
                              ₹{item.price} · ~{item.prep_minutes ?? 5} min prep · ★ {item.rating}
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleToggleStock(item)}
                            className={`rounded-xl px-3.5 py-2 text-xs font-extrabold transition disabled:opacity-50 ${
                              item.available
                                ? 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200'
                                : 'bg-slate-200 text-slate-700 hover:bg-slate-300'
                            }`}
                          >
                            {item.available ? '✓ In Stock' : 'Sold Out'}
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => startEdit(item)}
                            className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-extrabold text-slate-700 hover:bg-slate-50"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleDeleteDish(item)}
                            className="rounded-xl border border-red-200 px-3 py-2 text-xs font-extrabold text-red-700 hover:bg-red-50"
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}

              {!filteredMenu.length && (
                <div className="rounded-xl bg-slate-50 p-6 text-center text-xs text-slate-500">
                  No menu items match the selected filter for {filter}. Use the form above to add a dish.
                </div>
              )}
            </div>
          </section>
        </div>
      )}

      {/* TAB 3: SALES & PREP INSIGHTS */}
      {tab === 'insights' && (
        <div className="grid gap-5 lg:grid-cols-2">
          <section className="rounded-2xl border border-slate-100 bg-white p-5 shadow-card">
            <h2 className="text-base font-extrabold">Revenue &amp; Kitchen Speed · {filter}</h2>
            <div className="mt-4 grid grid-cols-2 gap-3">
              <div className="rounded-xl bg-slate-50 p-3.5">
                <div className="text-[10px] font-extrabold uppercase text-slate-400">Paid Order Value</div>
                <div className="mt-1 text-xl font-extrabold text-emerald-700">
                  ₹{stats.paidRevenue.toLocaleString()}
                </div>
              </div>
              <div className="rounded-xl bg-slate-50 p-3.5">
                <div className="text-[10px] font-extrabold uppercase text-slate-400">Avg Ticket Size</div>
                <div className="mt-1 text-xl font-extrabold text-slate-900">₹{stats.avgOrderValue}</div>
              </div>
              <div className="rounded-xl bg-slate-50 p-3.5">
                <div className="text-[10px] font-extrabold uppercase text-slate-400">Avg Menu Prep Time</div>
                <div className="mt-1 text-xl font-extrabold text-swiggy-orange">{stats.avgPrep} min</div>
              </div>
              <div className="rounded-xl bg-slate-50 p-3.5">
                <div className="text-[10px] font-extrabold uppercase text-slate-400">Active Kitchen Items</div>
                <div className="mt-1 text-xl font-extrabold text-slate-900">
                  {stats.inStockCount} / {stats.totalMenuCount}
                </div>
              </div>
            </div>

            <h3 className="mt-5 text-xs font-extrabold uppercase tracking-wider text-slate-500">
              Menu Prep Time Tiers
            </h3>
            <div className="mt-2 space-y-2 text-xs">
              {[
                ['Quick Counter (≤ 3 min)', canteenMenu.filter((i) => (i.prep_minutes ?? 5) <= 3).length],
                [
                  'Standard Prep (4–6 min)',
                  canteenMenu.filter((i) => (i.prep_minutes ?? 5) >= 4 && (i.prep_minutes ?? 5) <= 6).length,
                ],
                ['Fresh Cook (7+ min)', canteenMenu.filter((i) => (i.prep_minutes ?? 5) >= 7).length],
              ].map(([label, qty]) => (
                <div key={String(label)} className="flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2">
                  <span className="font-semibold text-slate-700">{label}</span>
                  <span className="font-extrabold text-slate-900">{qty} dishes</span>
                </div>
              ))}
            </div>
          </section>

          <section className="rounded-2xl border border-slate-100 bg-white p-5 shadow-card">
            <h2 className="text-base font-extrabold">Top Ordered Dishes &amp; Hostel Gates</h2>
            {stats.topDishes.length ? (
              <div className="mt-4 space-y-2.5">
                {stats.topDishes.map(([dishName, metric]) => (
                  <div key={dishName} className="rounded-xl bg-slate-50 px-3.5 py-2.5 text-xs">
                    <div className="flex justify-between font-bold">
                      <span>{dishName}</span>
                      <span>
                        {metric.qty} sold · ₹{metric.revenue}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="mt-4 rounded-xl bg-slate-50 p-4 text-xs text-slate-500">
                Order volume analytics will populate as students place orders from {filter}.
              </p>
            )}

            <h3 className="mt-5 text-xs font-extrabold uppercase tracking-wider text-slate-500">
              Top Delivery Gates from {filter}
            </h3>
            {stats.topGates.length ? (
              <div className="mt-2 flex flex-wrap gap-2">
                {stats.topGates.map(([gate, qty]) => (
                  <span key={gate} className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-bold">
                    {gate}: <strong className="text-swiggy-orange">{qty}</strong>
                  </span>
                ))}
              </div>
            ) : (
              <p className="mt-2 text-xs text-slate-500">No active destination distribution yet.</p>
            )}
          </section>

          <section className="rounded-2xl border border-slate-100 bg-white p-5 shadow-card lg:col-span-2">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-extrabold">Customer Feedback &amp; Ratings · {filter}</h2>
              <span className="rounded-full bg-emerald-50 px-3 py-1 text-xs font-extrabold text-swiggy-green">
                {reviews.length
                  ? `★ ${(reviews.reduce((s, r) => s + r.food_rating, 0) / reviews.length).toFixed(1)} (${reviews.length} reviews)`
                  : 'No reviews yet'}
              </span>
            </div>
            {reviews.length > 0 ? (
              <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {reviews.slice(0, 9).map((rev) => (
                  <div key={rev.order_id} className="rounded-xl border border-slate-100 bg-slate-50/70 p-3.5 text-xs">
                    <div className="flex items-center justify-between font-extrabold">
                      <span>Order #{rev.order_id}</span>
                      <span className="text-swiggy-green">{rev.food_rating}★ Food</span>
                    </div>
                    {rev.tags.length > 0 && (
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        {rev.tags.map((tag) => (
                          <span key={tag} className="rounded bg-white px-2 py-0.5 text-[10px] font-bold text-slate-600">{tag}</span>
                        ))}
                      </div>
                    )}
                    {rev.comment && <p className="mt-1.5 text-slate-700">&ldquo;{rev.comment}&rdquo;</p>}
                  </div>
                ))}
              </div>
            ) : (
              <p className="mt-3 text-xs text-slate-500">Post-delivery food ratings and comments from students will appear here.</p>
            )}
          </section>
        </div>
      )}
      {tab === 'calendar' && (
        <CampusCalendarWidget
          token={session.token}
          title={`${filter} Order Calendar & Schedule`}
          ordersSignal={orders.length}
        />
      )}
      <ToastStack items={toasts} onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))} />
    </div>
  );
}
