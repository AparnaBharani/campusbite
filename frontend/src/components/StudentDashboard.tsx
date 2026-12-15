import { useEffect, useMemo, useRef, useState } from 'react';
import {
  api,
  createOrderPayment,
  getCampusLocations,
  getDispatchUtilization,
  getMenu,
  getOffers,
  getPaymentConfig,
  getRecommendations,
  searchDishes,
  submitOrderUtr,
  verifyOrderPayment,
} from '../api';
import { notifyBrowser, playNotificationChime } from '../notifications';
import { openRazorpayCheckout } from '../razorpay';
import type {
  CampusGeoJSON,
  FleetUtilization,
  LiveSnapshot,
  MenuItem,
  OfferItem,
  Order,
  PaymentConfigInfo,
  PaymentOrderSession,
  RecommendationItem,
  SearchDishResult,
  Session,
  SubmitUtrPayload,
  VerifyPaymentPayload,
} from '../types';
import { CanteenArtwork, FoodArtwork } from './FoodArtwork';
import LazyCampus3DMap from './LazyCampus3DMap';
import LocationModal, { groupDestinations } from './LocationModal';
import OrderTrackerModal from './OrderTrackerModal';
import { describeOrderTelemetry, VegBadge } from './SwiggyBrand';
import SwiggyFiltersModal, { type SortOption, type SwiggyFilterState } from './SwiggyFiltersModal';
import ToastStack, { type ToastItem } from './ToastStack';
import UpiPaymentModal from './UpiPaymentModal';

interface Props { session: Session; orders: Order[]; campus: CampusGeoJSON | null; live: LiveSnapshot | null; onRefresh: () => Promise<void> }

const fallbackDestinations = [
  'Amritam Gate', 'Main gate', 'Vasishta Gate', 'Ganga Gate', 'Yagnavalkya Gate',
  'Academic Block 1 (AB1)', 'Academic Block 2', 'Academic Block 3 (AB3)', 'Academic Block 4',
  'Adithi Bhavanam', 'Agasthya Bhavanam', 'Agastya/Gautama Bhavanam Mess',
  'Amrita Automative Research & Testing Centre', 'Amrita Boys Gym', 'Amrita Guest House',
  'Amrita School of Business', 'Amriteshwari Hall', 'Aroyga Sadhanam - Boys Gym',
  'Auditorium', 'Brigu Bhavanam', 'Central Kitchen', 'Central Library',
  'Corporate and Industry Relations', 'Cyber Lab', 'Dhanlaxmi Bank',
  'Fabrication workshop', 'Gargi Bhavanam', 'Gauthama Bhavanam', 'Kapila Hostel',
  'Maitheyi Bhavanam', 'Mythreyi Bhavanam', 'Nachiketas Bhavanam', 'Natarajar statue',
  'Shrine', 'Temple', 'University Clinic', 'Vasishta Bhavanam',
  'Vyasa Maharishi Bhavanam', 'Yagnavalkya Bhavanam', 'Yagnavalkya Bhavanam Annexe',
];
const fallbackCanteens = ['Main Canteen', 'IT Canteen', 'MBA Canteen'];

const MIND_CATEGORIES = [
  { id: 'All', label: 'All Picks', emoji: '🍽️', bg: 'from-orange-100 to-amber-50' },
  { id: 'Meals', label: 'Meals & Rice', emoji: '🍛', bg: 'from-emerald-100 to-teal-50' },
  { id: 'Rolls', label: 'Rolls & Wraps', emoji: '🌯', bg: 'from-amber-100 to-yellow-50' },
  { id: 'Snacks', label: 'Snacks', emoji: '🥪', bg: 'from-rose-100 to-orange-50' },
  { id: 'Drinks', label: 'Beverages', emoji: '🧋', bg: 'from-sky-100 to-cyan-50' },
  { id: 'Quick', label: 'Express ≤3m', emoji: '⚡', bg: 'from-purple-100 to-indigo-50' },
];

const CANTEEN_META: Record<string, { gradient: string; subtitle: string; offer: string; tag: string }> = {
  'Main Canteen': {
    gradient: 'from-[#ff5200] via-[#fc8019] to-[#ff9b42]',
    subtitle: 'North & South Indian · Sandwiches · Beverages',
    offer: 'CAMPUS FAVOURITE · ₹25 FLAT DELIVERY',
    tag: 'MC · Central Hub',
  },
  'IT Canteen': {
    gradient: 'from-[#1ba672] via-[#13895d] to-[#0f6b48]',
    subtitle: 'Dosa · Chilli Parotta · Fried Rice · Tea',
    offer: 'FAST PREP · 2–7 MINS',
    tag: 'IT · Academic Zone',
  },
  'MBA Canteen': {
    gradient: 'from-[#1f2937] via-[#3d4152] to-[#111827]',
    subtitle: 'Paneer Roll · Veg Biryani · Filter Coffee',
    offer: 'HIGH RATED · 4.7★ PICKS',
    tag: 'MBA · Business Block',
  },
};

const paymentOptions = [
  { id: 'Google Pay', label: 'Google Pay', tab: 'apps' as const },
  { id: 'PhonePe', label: 'PhonePe', tab: 'apps' as const },
  { id: 'Paytm', label: 'Paytm', tab: 'apps' as const },
  { id: 'UPI ID', label: 'UPI ID', tab: 'vpa' as const },
];

const DEFAULT_SWIGGY_FILTERS: SwiggyFilterState = {
  diet: 'all',
  sortBy: 'relevance',
  minRating: 0,
  maxPrep: 0,
  priceBucket: 'all',
  bestsellerOnly: false,
};

export default function StudentDashboard({ session, orders, campus, live, onRefresh }: Props) {
  const [canteens, setCanteens] = useState<string[]>(fallbackCanteens);
  const [destinations, setDestinations] = useState<string[]>(fallbackDestinations);
  const [locationModalOpen, setLocationModalOpen] = useState(false);
  const [filtersModalOpen, setFiltersModalOpen] = useState(false);
  const [menu, setMenu] = useState<MenuItem[]>([]);
  const [menuLoading, setMenuLoading] = useState(true);
  const [recommendations, setRecommendations] = useState<RecommendationItem[]>([]);
  const [recsLoading, setRecsLoading] = useState(true);
  const [canteen, setCanteen] = useState(fallbackCanteens[0]);
  const [destination, setDestination] = useState(fallbackDestinations[0]);
  const [searchQuery, setSearchQuery] = useState('');
  const [remoteSearch, setRemoteSearch] = useState<SearchDishResult[] | null>(null);
  const [searchingRemote, setSearchingRemote] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState('All');
  const [filters, setFilters] = useState<SwiggyFilterState>(DEFAULT_SWIGGY_FILTERS);
  const [cart, setCart] = useState<Record<number, number>>({});
  const [trackerId, setTrackerId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [pendingCheckout, setPendingCheckout] = useState<{ order: Order; paymentSession: PaymentOrderSession } | null>(null);
  const [paymentConfig, setPaymentConfig] = useState<PaymentConfigInfo | null>(null);
  const [utilization, setUtilization] = useState<FleetUtilization | null>(null);
  const [deliverySlot, setDeliverySlot] = useState<string>('SLOT_NOW');
  const [selectedUpiOption, setSelectedUpiOption] = useState<string>('Google Pay');
  const [customUpiId, setCustomUpiId] = useState('');
  const [offers, setOffers] = useState<OfferItem[]>([]);
  const [preorderMinSubtotal, setPreorderMinSubtotal] = useState(200);
  const [preorderSlots, setPreorderSlots] = useState<string[]>([
    '12:30 PM – 1:00 PM (Lunch Break)',
    '4:15 PM – 4:45 PM (Evening Tea)',
    '7:30 PM – 8:00 PM (Hostel Dinner)',
    '9:00 PM – 9:30 PM (Night Canteen)',
  ]);
  const [firstOrderEligible, setFirstOrderEligible] = useState(true);
  const [selectedCoupon, setSelectedCoupon] = useState('');
  const [isPreorder, setIsPreorder] = useState(false);
  const [preorderSlot, setPreorderSlot] = useState('12:30 PM – 1:00 PM (Lunch Break)');
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const mindScrollRef = useRef<HTMLDivElement>(null);
  const prevOrderStatusRef = useRef<Record<string, string>>({});

  useEffect(() => {
    setMenuLoading(true);
    getMenu()
      .then((data) => setMenu(data))
      .catch((err) => setError(err.message))
      .finally(() => setMenuLoading(false));
  }, []);

  useEffect(() => {
    setRecsLoading(true);
    getRecommendations(session.token)
      .then((res) => setRecommendations(res.items ?? []))
      .catch(() => {})
      .finally(() => setRecsLoading(false));
  }, [session.token]);

  useEffect(() => {
    getCampusLocations()
      .then((loc) => {
        if (loc.canteens?.length) setCanteens(loc.canteens);
        if (loc.destinations?.length) setDestinations(loc.destinations);
      })
      .catch(() => {});
  }, []);
  useEffect(() => { if (live?.menu) setMenu(live.menu); }, [live?.menu]);
  useEffect(() => {
    getOffers(session.token)
      .then((res) => {
        setOffers(res.offers ?? []);
        setPreorderMinSubtotal(res.preorder_min_subtotal ?? 200);
        if (res.preorder_slots?.length) {
          setPreorderSlots(res.preorder_slots);
          setPreorderSlot((curr) => (res.preorder_slots.includes(curr) ? curr : res.preorder_slots[0]));
        }
        setFirstOrderEligible(res.first_order_eligible);
      })
      .catch(() => {});
  }, [session.token, orders.length]);

  useEffect(() => { getPaymentConfig(session.token).then(setPaymentConfig).catch(() => {}); }, [session.token]);
  useEffect(() => { getDispatchUtilization(session.token).then(setUtilization).catch(() => {}); }, [session.token, orders.length, live?.timestamp]);

  // Debounced cross-canteen semantic hybrid search
  useEffect(() => {
    const q = searchQuery.trim();
    if (q.length < 2) {
      setRemoteSearch(null);
      setSearchingRemote(false);
      return;
    }
    let cancelled = false;
    setSearchingRemote(true);
    const timer = window.setTimeout(() => {
      searchDishes(q)
        .then((res) => { if (!cancelled) setRemoteSearch(res.items); })
        .catch(() => { if (!cancelled) setRemoteSearch(null); })
        .finally(() => { if (!cancelled) setSearchingRemote(false); });
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [searchQuery]);

  // Student live order milestone notifications
  useEffect(() => {
    const prev = prevOrderStatusRef.current;
    for (const o of orders) {
      const oldStatus = prev[o.id];
      if (oldStatus && oldStatus !== o.status) {
        if (o.status === 'OUT_FOR_DELIVERY') {
          playNotificationChime('order');
          notifyBrowser(`Order #${o.id} Out for Delivery`, `${o.rider_name ?? 'Rider'} is on the way to ${o.destination}`);
          setToasts((t) => [{ id: `${o.id}-ofd`, title: `#${o.id} Out for Delivery`, message: `${o.rider_name ?? 'Rider'} is heading to ${o.destination}`, tone: 'info' }, ...t.slice(0, 3)]);
        } else if (o.status === 'ARRIVED_AT_HOSTEL') {
          playNotificationChime('alert');
          notifyBrowser(`Rider Arrived at ${o.destination}`, `Share OTP ${o.otp ?? ''} with ${o.rider_name ?? 'your rider'}`);
          setToasts((t) => [{ id: `${o.id}-arr`, title: `Rider arrived at ${o.destination}`, message: `Share delivery OTP ${o.otp ?? ''}`, tone: 'success' }, ...t.slice(0, 3)]);
        } else if (o.status === 'DELIVERED') {
          playNotificationChime('success');
          setToasts((t) => [{ id: `${o.id}-del`, title: `Order #${o.id} Delivered`, message: `Enjoy your meal from ${o.canteen}!`, tone: 'success' }, ...t.slice(0, 3)]);
        }
      }
      prev[o.id] = o.status;
    }
  }, [orders]);

  const canteenSummary = useMemo(() => {
    const map: Record<string, { count: number; avgRating: string; minPrep: number; maxPrep: number }> = {};
    for (const c of canteens) {
      const cItems = menu.filter((m) => m.canteen === c && m.available);
      const avg = cItems.length ? (cItems.reduce((s, i) => s + i.rating, 0) / cItems.length).toFixed(1) : '4.5';
      const preps = cItems.map((i) => i.prep_minutes ?? 5);
      map[c] = {
        count: cItems.length,
        avgRating: avg,
        minPrep: preps.length ? Math.min(...preps) : 3,
        maxPrep: preps.length ? Math.max(...preps) : 8,
      };
    }
    return map;
  }, [canteens, menu]);

  function matchesSwiggyFilters(item: MenuItem): boolean {
    if (filters.diet === 'veg' && !item.vegetarian) return false;
    if (filters.diet === 'nonveg' && item.vegetarian) return false;
    if (filters.minRating > 0 && item.rating < filters.minRating) return false;
    if (filters.maxPrep > 0 && (item.prep_minutes ?? 5) > filters.maxPrep) return false;
    if (filters.priceBucket === 'under_60' && item.price >= 60) return false;
    if (filters.priceBucket === '60_100' && (item.price < 60 || item.price > 100)) return false;
    if (filters.priceBucket === 'above_90' && item.price <= 90) return false;
    if (filters.bestsellerOnly && item.rating < 4.6) return false;
    return true;
  }

  const activeFilterCount = useMemo(() => {
    let n = 0;
    if (filters.diet !== 'all') n += 1;
    if (filters.sortBy !== 'relevance') n += 1;
    if (filters.minRating > 0) n += 1;
    if (filters.maxPrep > 0) n += 1;
    if (filters.priceBucket !== 'all') n += 1;
    if (filters.bestsellerOnly) n += 1;
    if (categoryFilter !== 'All') n += 1;
    return n;
  }, [filters, categoryFilter]);

  const clearAllFilters = () => {
    setCategoryFilter('All');
    setFilters(DEFAULT_SWIGGY_FILTERS);
    setSearchQuery('');
  };

  const items = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = menu.filter((item) => {
      if (item.canteen !== canteen || !item.available) return false;
      if (q && !item.name.toLowerCase().includes(q) && !item.category.toLowerCase().includes(q)) return false;
      if (categoryFilter === 'Quick' && (item.prep_minutes ?? 5) > 3) return false;
      if (categoryFilter !== 'All' && categoryFilter !== 'Quick' && item.category !== categoryFilter) return false;
      return matchesSwiggyFilters(item);
    });
    const sorted = [...list];
    if (filters.sortBy === 'price_asc') sorted.sort((a, b) => a.price - b.price);
    else if (filters.sortBy === 'price_desc') sorted.sort((a, b) => b.price - a.price);
    else if (filters.sortBy === 'rating_desc') sorted.sort((a, b) => b.rating - a.rating);
    else if (filters.sortBy === 'prep_asc') sorted.sort((a, b) => (a.prep_minutes ?? 5) - (b.prep_minutes ?? 5));
    return sorted;
  }, [menu, canteen, searchQuery, categoryFilter, filters]);

  const filteredSearchResults = useMemo(
    () => (remoteSearch ? remoteSearch.filter((item) => matchesSwiggyFilters(item)) : null),
    [remoteSearch, filters],
  );

  const visibleRecommendations = useMemo(() => {
    if (filters.diet === 'veg') return recommendations.filter((item) => item.vegetarian);
    if (filters.diet === 'nonveg') return recommendations.filter((item) => !item.vegetarian);
    return recommendations;
  }, [recommendations, filters.diet]);

  const toggleVegSlide = () =>
    setFilters((prev) => ({ ...prev, diet: prev.diet === 'veg' ? 'all' : 'veg' }));
  const toggleNonVegSlide = () =>
    setFilters((prev) => ({ ...prev, diet: prev.diet === 'nonveg' ? 'all' : 'nonveg' }));

  const vegSlidebar = (
    <button
      type="button"
      role="switch"
      aria-checked={filters.diet === 'veg'}
      onClick={toggleVegSlide}
      className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-extrabold transition ${
        filters.diet === 'veg'
          ? 'border-[#1ba672] bg-emerald-50 text-[#1ba672] shadow-sm'
          : 'border-slate-200 bg-white text-swiggy-charcoal hover:bg-slate-50'
      }`}
    >
      <VegBadge vegetarian={true} />
      <span>Veg</span>
      <span
        aria-hidden="true"
        className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${
          filters.diet === 'veg' ? 'bg-[#1ba672]' : 'bg-slate-200'
        }`}
      >
        <span
          className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
            filters.diet === 'veg' ? 'translate-x-4' : 'translate-x-1'
          }`}
        />
      </span>
    </button>
  );

  const nonVegSlidebar = (
    <button
      type="button"
      role="switch"
      aria-checked={filters.diet === 'nonveg'}
      onClick={toggleNonVegSlide}
      className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-extrabold transition ${
        filters.diet === 'nonveg'
          ? 'border-[#e43b4f] bg-rose-50 text-[#e43b4f] shadow-sm'
          : 'border-slate-200 bg-white text-swiggy-charcoal hover:bg-slate-50'
      }`}
    >
      <VegBadge vegetarian={false} />
      <span>Non-Veg</span>
      <span
        aria-hidden="true"
        className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${
          filters.diet === 'nonveg' ? 'bg-[#e43b4f]' : 'bg-slate-200'
        }`}
      >
        <span
          className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
            filters.diet === 'nonveg' ? 'translate-x-4' : 'translate-x-1'
          }`}
        />
      </span>
    </button>
  );

  const groupedDestinations = useMemo(() => groupDestinations(destinations), [destinations]);
  const activeOrder = useMemo(() => orders.find((order) => order.status !== 'DELIVERED' && order.status !== 'CANCELLED') ?? null, [orders]);
  const canteenAvailableItems = useMemo(() => menu.filter((item) => item.canteen === canteen && item.available), [menu, canteen]);
  const count = Object.values(cart).reduce((sum, quantity) => sum + quantity, 0);
  const subtotal = canteenAvailableItems.reduce((sum, item) => sum + item.price * (cart[item.id] ?? 0), 0);
  const preorderUnlocked = subtotal > preorderMinSubtotal;

  const couponStatus = useMemo(() => {
    if (!selectedCoupon) return { valid: true, discount: 0, note: '' };
    const offer = offers.find((o) => o.code === selectedCoupon);
    if (!offer) return { valid: false, discount: 0, note: 'Invalid coupon' };
    if (offer.first_order_only && !firstOrderEligible) {
      return { valid: false, discount: 0, note: 'Valid only on your first order' };
    }
    if (subtotal < offer.min_subtotal) {
      return { valid: false, discount: 0, note: `Add ₹${offer.min_subtotal - subtotal} more to unlock ${offer.code}` };
    }
    const deliveryFee = count ? 25 : 0;
    const raw =
      offer.discount_type === 'flat_delivery'
        ? Math.min(deliveryFee, offer.discount_value)
        : offer.discount_type === 'percent'
          ? Math.min(offer.max_discount, Math.round((subtotal * offer.discount_value) / 100))
          : Math.min(subtotal, offer.discount_value);
    const discount = Math.max(0, Math.min(raw, subtotal + deliveryFee - 1));
    return { valid: true, discount, note: `Saved ₹${discount} with ${offer.code}` };
  }, [selectedCoupon, offers, firstOrderEligible, subtotal, count]);

  const discountAmount = count && couponStatus.valid ? couponStatus.discount : 0;
  const total = count ? Math.max(1, subtotal + 25 - discountAmount) : 0;

  function addItemAcrossCanteens(targetItem: MenuItem) {
    if (targetItem.canteen !== canteen) {
      setCanteen(targetItem.canteen);
      setCart({ [targetItem.id]: 1 });
      setToasts((t) => [
        { id: `sw-${targetItem.id}-${Date.now()}`, title: `Switched to ${targetItem.canteen}`, message: `Added ${targetItem.name} to your cart.`, tone: 'info' },
        ...t.slice(0, 3),
      ]);
      return;
    }
    setCart((value) => ({ ...value, [targetItem.id]: (value[targetItem.id] ?? 0) + 1 }));
  }

  async function submitCartOrder(): Promise<Order> {
    const order = await api<Order>('/api/orders', session.token, {
      method: 'POST',
      body: JSON.stringify({
        canteen,
        destination,
        delivery_slot: utilization?.peak_surge_active ? deliverySlot : null,
        coupon_code: couponStatus.valid && selectedCoupon ? selectedCoupon : null,
        is_preorder: preorderUnlocked && isPreorder,
        preorder_slot: preorderUnlocked && isPreorder ? preorderSlot : null,
        items: Object.entries(cart).filter(([, quantity]) => quantity > 0).map(([item_id, quantity]) => ({ item_id: Number(item_id), quantity })),
      }),
    });
    setCart({});
    setSelectedCoupon('');
    setIsPreorder(false);
    await onRefresh();
    return order;
  }

  async function placeOrder(payNow: boolean) {
    if (!count || activeOrder) return;
    if (payNow && selectedUpiOption === 'UPI ID') {
      const cleaned = customUpiId.trim();
      if (!cleaned.includes('@') || cleaned.includes(' ') || cleaned.length < 5) {
        setError('Enter a valid UPI ID (for example: yourname@okicici) before paying.');
        return;
      }
    }
    setBusy(true); setError('');
    let createdOrderId: string | null = null;
    try {
      const order = await submitCartOrder();
      createdOrderId = order.id;
      if (!payNow) {
        setTrackerId(order.id);
        return;
      }
      const paymentSession = await createOrderPayment(order.id, session.token);
      if (paymentSession.mode === 'sandbox' || paymentSession.mode === 'direct_upi') {
        setPendingCheckout({ order, paymentSession });
        return;
      }
      const verification = await openRazorpayCheckout(paymentSession, order.student);
      await verifyOrderPayment(order.id, session.token, verification);
      await onRefresh();
      setTrackerId(order.id);
    } catch (err) {
      if (createdOrderId) setTrackerId(createdOrderId);
      setError(err instanceof Error ? err.message : 'Could not place order');
    } finally {
      setBusy(false);
    }
  }

  async function confirmSandboxPayment(payload: VerifyPaymentPayload) {
    if (!pendingCheckout) return;
    setBusy(true); setError('');
    try {
      await verifyOrderPayment(pendingCheckout.order.id, session.token, payload);
      const paidOrderId = pendingCheckout.order.id;
      setPendingCheckout(null);
      await onRefresh();
      setTrackerId(paidOrderId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Payment verification failed');
    } finally {
      setBusy(false);
    }
  }

  async function submitDirectUtr(payload: SubmitUtrPayload) {
    if (!pendingCheckout) return;
    setBusy(true); setError('');
    try {
      await submitOrderUtr(pendingCheckout.order.id, session.token, payload);
      const orderId = pendingCheckout.order.id;
      setPendingCheckout(null);
      await onRefresh();
      setTrackerId(orderId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not submit UTR');
    } finally {
      setBusy(false);
    }
  }

  const trackerOrder = orders.find((order) => order.id === trackerId) ?? null;
  const activeRider = activeOrder?.rider_id ? live?.riders.find((r) => r.id === activeOrder.rider_id) : null;

  return (
    <div className="pb-12">
      {/* Swiggy.com Bold Signature #ff5200 Hero + Cross-Canteen Semantic Search */}
      <section className="bg-swiggy-orange text-white">
        <div className="mx-auto max-w-[1280px] px-4 py-8 sm:px-6 sm:py-10">
          <div className="flex flex-col justify-between gap-6 lg:flex-row lg:items-end">
            <div className="max-w-2xl">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setLocationModalOpen(true)}
                  className="inline-flex items-center gap-2 rounded-full bg-white/15 px-3.5 py-1 text-[11px] font-extrabold tracking-wide transition hover:bg-white/25"
                >
                  <span>📍 Drop-off: {destination}</span>
                  <span className="underline">Change ({destinations.length})</span>
                </button>
              </div>
              <h1 className="mt-3 font-display text-3xl font-extrabold leading-tight tracking-tight sm:text-4xl">
                Order food from campus canteens. Discover best dishes.
              </h1>
              <p className="mt-2 text-sm text-white/90">
                Smart intent search across Main, IT &amp; MBA Canteens, hourly campus picks, and live 3D scooty tracking.
              </p>
            </div>

            {/* Swiggy Cross-Canteen Semantic Search Bar */}
            <div className="w-full lg:max-w-md">
              <div className="flex items-center gap-3 rounded-2xl bg-white px-4 py-3 text-swiggy-ink shadow-lift">
                <span className="text-swiggy-orange">🔍</span>
                <input
                  aria-label="Search for dishes or intent across all canteens"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Try “something for breakfast”, “thirsty”, “Dosa”…"
                  className="w-full bg-transparent text-sm font-semibold text-swiggy-ink placeholder:text-swiggy-slate focus:outline-none"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="rounded-lg bg-slate-100 px-2 py-1 text-[10px] font-extrabold text-swiggy-charcoal"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </section>

      <div className="mx-auto max-w-[1280px] px-4 sm:px-6">
        {utilization?.peak_surge_active && (
          <div role="status" className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50 px-5 py-3.5 text-xs text-amber-950 shadow-sm">
            <div>
              <span className="inline-flex rounded-full bg-amber-200 px-2.5 py-0.5 text-[10px] font-extrabold uppercase tracking-wider text-amber-950">
                Peak-Hour Surge · {utilization.utilization_pct}% Fleet Utilization
              </span>
              <p className="mt-1 font-semibold">
                High campus lunch demand ({utilization.active_orders}/{utilization.total_capacity} rider slots active). Choose a time-boxed delivery slot in your cart to avoid queue delays.
              </p>
            </div>
          </div>
        )}

        {/* Cross-Canteen Semantic Search Results Drawer */}
        {searchQuery.trim().length >= 2 && (
          <section className="mt-6 rounded-2xl border border-orange-200 bg-white p-5 shadow-card">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-[10px] font-extrabold uppercase tracking-wider text-swiggy-orange">
                  Smart Campus Search · All Canteens
                </div>
                <h2 className="font-display text-lg font-extrabold text-swiggy-ink">
                  {searchingRemote
                    ? `Searching for “${searchQuery.trim()}”…`
                    : `${filteredSearchResults?.length ?? 0} matching dishes across campus`}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="text-xs font-extrabold text-swiggy-orange hover:underline"
              >
                Close search
              </button>
            </div>

            {searchingRemote ? (
              <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {[1, 2, 3].map((idx) => (
                  <div key={idx} className="h-24 animate-pulse rounded-2xl bg-slate-100" />
                ))}
              </div>
            ) : filteredSearchResults && filteredSearchResults.length > 0 ? (
              <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {filteredSearchResults.slice(0, 6).map((item) => (
                  <article key={item.id} className="flex items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-slate-50/50 p-3.5">
                    <div className="flex min-w-0 items-center gap-3">
                      <FoodArtwork name={item.name} category={item.category} className="h-16 w-16 shrink-0" />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <VegBadge vegetarian={item.vegetarian} />
                          <span className="truncate text-[10px] font-extrabold uppercase text-swiggy-orange">{item.canteen}</span>
                        </div>
                        <h3 className="mt-0.5 truncate text-sm font-extrabold text-swiggy-ink">{item.name}</h3>
                        <div className="mt-0.5 flex items-center gap-2 text-xs font-bold text-swiggy-charcoal">
                          <span>₹{item.price}</span>
                          <span className="text-[10px] text-swiggy-slate">
                            · {item.intent_match ? `${item.intent_match} pick` : item.matched_by === 'exact-name' ? 'Exact match' : 'Semantic'}
                          </span>
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => addItemAcrossCanteens(item)}
                      className="shrink-0 rounded-xl border border-emerald-200 bg-white px-3 py-1.5 text-xs font-extrabold text-swiggy-green shadow-sm hover:bg-emerald-50"
                    >
                      {item.canteen === canteen && (cart[item.id] ?? 0) > 0 ? `+1 (${cart[item.id]})` : 'ADD'}
                    </button>
                  </article>
                ))}
              </div>
            ) : (
              <p className="mt-3 text-xs text-swiggy-slate">No dishes matched &ldquo;{searchQuery.trim()}&rdquo; across canteens.</p>
            )}
          </section>
        )}

        {/* Section 1: Picked for This Hour (28-Day Seasonal Demand Forecast) */}
        <section className="mt-7 border-b border-slate-200/80 pb-7">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <div className="text-[10px] font-extrabold uppercase tracking-[.16em] text-swiggy-orange">
                28-day IST mealtime forecast
              </div>
              <h2 className="font-display text-xl font-extrabold tracking-tight text-swiggy-ink sm:text-2xl">
                Picked for this hour
              </h2>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {vegSlidebar}
              {nonVegSlidebar}
            </div>
          </div>

          {recsLoading ? (
            <div className="mt-4 grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
              {[1, 2, 3, 4, 5, 6].map((idx) => (
                <div key={idx} className="h-36 animate-pulse rounded-2xl bg-slate-200/70" />
              ))}
            </div>
          ) : visibleRecommendations.length > 0 ? (
            <div className="no-scrollbar mt-4 flex gap-3.5 overflow-x-auto pb-1">
              {visibleRecommendations.map((rec) => (
                <div
                  key={rec.id}
                  className="flex w-52 shrink-0 flex-col justify-between rounded-2xl border border-slate-200/80 bg-white p-3.5 shadow-card transition hover:-translate-y-0.5 hover:shadow-lift"
                >
                  <div>
                    <div className="flex items-center justify-between gap-1">
                      <span className="rounded-full bg-orange-50 px-2 py-0.5 text-[9px] font-extrabold uppercase text-swiggy-orange">
                        ↗ {rec.confidence} · {rec.predicted_demand}
                      </span>
                      <VegBadge vegetarian={rec.vegetarian} />
                    </div>
                    <FoodArtwork name={rec.name} category={rec.category} className="mt-2.5 h-20 w-full" />
                    <h3 className="mt-2.5 truncate text-sm font-extrabold text-swiggy-ink">{rec.name}</h3>
                    <p className="text-[11px] font-semibold text-swiggy-slate">{rec.canteen} · ~{rec.prep_minutes ?? 5}m</p>
                  </div>
                  <div className="mt-3 flex items-center justify-between">
                    <span className="text-sm font-extrabold text-swiggy-ink">₹{rec.price}</span>
                    <button
                      type="button"
                      onClick={() => addItemAcrossCanteens(rec)}
                      className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-1 text-xs font-extrabold text-swiggy-green hover:bg-emerald-100"
                    >
                      ADD
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="mt-4 rounded-2xl border border-dashed border-slate-200 bg-white p-5 text-xs font-semibold text-swiggy-slate">
              No {filters.diet === 'nonveg' ? 'Non-Veg' : 'Veg'} forecast picks matched right now — browse all dishes below.
            </div>
          )}
        </section>

        {/* Section 2: Swiggy "What's on your mind?" Category Carousel */}
        <section className="mt-7 border-b border-slate-200/80 pb-7">
          <div className="flex items-center justify-between gap-3">
            <h2 className="font-display text-xl font-extrabold tracking-tight text-swiggy-ink sm:text-2xl">
              What&apos;s on your mind?
            </h2>
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-label="Scroll categories left"
                onClick={() => mindScrollRef.current?.scrollBy({ left: -240, behavior: 'smooth' })}
                className="grid h-8 w-8 place-items-center rounded-full bg-swiggy-surface text-sm font-extrabold text-swiggy-ink hover:bg-slate-200"
              >
                ←
              </button>
              <button
                type="button"
                aria-label="Scroll categories right"
                onClick={() => mindScrollRef.current?.scrollBy({ left: 240, behavior: 'smooth' })}
                className="grid h-8 w-8 place-items-center rounded-full bg-swiggy-surface text-sm font-extrabold text-swiggy-ink hover:bg-slate-200"
              >
                →
              </button>
            </div>
          </div>

          <div ref={mindScrollRef} className="no-scrollbar mt-5 flex gap-4 overflow-x-auto pb-1">
            {MIND_CATEGORIES.map((cat) => {
              const selected = categoryFilter === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setCategoryFilter(cat.id)}
                  className="group flex shrink-0 flex-col items-center gap-2.5 text-center"
                >
                  <span
                    className={`grid h-24 w-24 place-items-center rounded-full bg-gradient-to-br ${cat.bg} text-4xl shadow-sm transition group-hover:scale-105 ${
                      selected ? 'ring-4 ring-swiggy-orange ring-offset-2' : 'ring-1 ring-black/5'
                    }`}
                  >
                    {cat.emoji}
                  </span>
                  <span className={`text-xs font-extrabold ${selected ? 'text-swiggy-orange' : 'text-swiggy-charcoal'}`}>
                    {cat.label}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        {/* Section 3: Swiggy Deals & Campus Offers */}
        {offers.length > 0 && (
          <section className="mt-7 border-b border-slate-200/80 pb-7">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div>
                <div className="text-[10px] font-extrabold uppercase tracking-[.16em] text-swiggy-orange">
                  Deals &amp; Campus Coupons
                </div>
                <h2 className="font-display text-xl font-extrabold tracking-tight text-swiggy-ink sm:text-2xl">
                  Offers for you
                </h2>
              </div>
              <span className="text-xs font-semibold text-swiggy-slate">Tap an offer to apply in your cart · Preorder unlocks above ₹{preorderMinSubtotal}</span>
            </div>
            <div className="no-scrollbar mt-4 flex gap-3.5 overflow-x-auto pb-1">
              {offers.map((offer) => {
                const applied = selectedCoupon === offer.code;
                const ineligibleFirst = offer.first_order_only && !firstOrderEligible;
                return (
                  <div
                    key={offer.code}
                    className={`flex w-64 shrink-0 flex-col justify-between rounded-2xl border p-4 shadow-card transition ${
                      applied
                        ? 'border-swiggy-green bg-emerald-50/70'
                        : 'border-slate-200/80 bg-white hover:border-orange-200'
                    }`}
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="rounded-md bg-orange-100 px-2 py-0.5 text-[10px] font-extrabold text-swiggy-orange">
                          {offer.badge}
                        </span>
                        <span className="font-mono text-xs font-extrabold text-swiggy-ink">{offer.code}</span>
                      </div>
                      <h3 className="mt-2.5 text-sm font-extrabold text-swiggy-ink">{offer.title}</h3>
                      <p className="mt-1 text-[11px] text-swiggy-slate">{offer.subtitle}</p>
                    </div>
                    <button
                      type="button"
                      disabled={ineligibleFirst}
                      onClick={() => {
                        setSelectedCoupon((curr) => (curr === offer.code ? '' : offer.code));
                        setToasts((t) => [
                          {
                            id: `off-${offer.code}-${Date.now()}`,
                            title: applied ? `Removed ${offer.code}` : `Selected ${offer.code}`,
                            message: applied ? 'Coupon removed from cart.' : offer.subtitle,
                            tone: applied ? 'info' : 'success',
                          },
                          ...t.slice(0, 3),
                        ]);
                      }}
                      className={`mt-3 w-full rounded-xl py-2 text-xs font-extrabold transition disabled:cursor-not-allowed disabled:opacity-45 ${
                        applied
                          ? 'bg-swiggy-green text-white'
                          : 'border border-orange-200 bg-orange-50 text-swiggy-orange hover:bg-orange-100'
                      }`}
                    >
                      {ineligibleFirst ? 'Already used 1st order' : applied ? '✓ Applied' : `Apply ${offer.code}`}
                    </button>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* Section 3B: Swiggy "Top canteen chains on campus" Cards */}
        <section className="mt-7 border-b border-slate-200/80 pb-8">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <h2 className="font-display text-xl font-extrabold tracking-tight text-swiggy-ink sm:text-2xl">
                Top canteen chains on campus
              </h2>
              <p className="mt-1 text-xs font-medium text-swiggy-slate">
                Select a canteen to browse its live menu (one canteen per order keeps delivery fast).
              </p>
            </div>
          </div>

          <div className="mt-5 grid gap-5 sm:grid-cols-3">
            {canteens.map((name) => {
              const meta = CANTEEN_META[name] ?? {
                gradient: 'from-slate-700 to-slate-900',
                subtitle: 'Fresh campus specials',
                offer: 'CAMPUS DELIVERY',
                tag: name,
              };
              const info = canteenSummary[name] ?? { count: 0, avgRating: '4.5', minPrep: 3, maxPrep: 8 };
              const active = canteen === name;
              return (
                <button
                  key={name}
                  type="button"
                  onClick={() => {
                    if (canteen !== name) {
                      setCanteen(name);
                      setCart({});
                    }
                  }}
                  className={`group overflow-hidden rounded-2xl bg-white text-left transition duration-200 hover:-translate-y-0.5 ${
                    active ? 'ring-2 ring-swiggy-orange shadow-lift' : 'border border-slate-200/80 shadow-card'
                  }`}
                >
                  <div className={`relative h-32 bg-gradient-to-br ${meta.gradient} p-4 text-white`}>
                    <div className="pointer-events-none absolute inset-0">
                      <CanteenArtwork canteen={name} />
                    </div>
                    <div className="relative flex items-center justify-between">
                      <span className="rounded-lg bg-white/20 px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wider backdrop-blur-sm">
                        {meta.tag}
                      </span>
                      {active && (
                        <span className="rounded-full bg-white px-2.5 py-1 text-[10px] font-extrabold text-swiggy-orange">
                          SELECTED
                        </span>
                      )}
                    </div>
                    <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/40 to-transparent px-4 pb-3 pt-6">
                      <div className="text-[11px] font-extrabold uppercase tracking-wider text-white">
                        {meta.offer}
                      </div>
                    </div>
                  </div>
                  <div className="p-4">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="font-display text-base font-extrabold text-swiggy-ink">{name}</h3>
                      <span className="inline-flex items-center gap-1 rounded-lg bg-swiggy-green px-2 py-0.5 text-[11px] font-extrabold text-white">
                        ★ {info.avgRating}
                      </span>
                    </div>
                    <div className="mt-1 text-xs font-bold text-swiggy-charcoal">
                      {info.minPrep}–{info.maxPrep} mins prep · {info.count} dishes live
                    </div>
                    <p className="mt-1 truncate text-xs text-swiggy-slate">{meta.subtitle}</p>
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* Section 4: Swiggy Dish Grid + Right Sticky Cart Sidebar */}
        <div className="mt-8 grid gap-7 lg:grid-cols-[minmax(0,1fr)_370px]">
          <section>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-xl font-extrabold text-swiggy-ink sm:text-2xl">
                  {canteen} Menu
                </h2>
                <p className="mt-0.5 text-xs text-swiggy-slate">
                  Showing {items.length} available dishes · freshly prepared on order
                </p>
              </div>
              <select
                aria-label="Select campus canteen"
                value={canteen}
                onChange={(event) => { setCanteen(event.target.value); setCart({}); }}
                className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-extrabold text-swiggy-ink outline-none focus:border-swiggy-orange"
              >
                {canteens.map((name) => <option key={name}>{name}</option>)}
              </select>
            </div>

            {/* Swiggy Veg / Non-Veg Slidebars + Complete Filter Bar */}
            <div className="mt-4 flex flex-wrap items-center gap-2">
              {vegSlidebar}
              {nonVegSlidebar}

              <button
                type="button"
                onClick={() => setFiltersModalOpen(true)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs font-extrabold transition ${
                  activeFilterCount > 0
                    ? 'border-swiggy-orange bg-orange-50 text-swiggy-orange'
                    : 'border-slate-200 bg-white text-swiggy-charcoal hover:bg-slate-50'
                }`}
              >
                <span>Filters</span>
                {activeFilterCount > 0 && (
                  <span className="grid h-4 w-4 place-items-center rounded-full bg-swiggy-orange text-[10px] text-white">
                    {activeFilterCount}
                  </span>
                )}
              </button>

              <select
                aria-label="Sort dishes"
                value={filters.sortBy}
                onChange={(e) => setFilters((prev) => ({ ...prev, sortBy: e.target.value as SortOption }))}
                className="rounded-full border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-bold text-swiggy-charcoal outline-none focus:border-swiggy-orange"
              >
                <option value="relevance">Sort By: Relevance</option>
                <option value="rating_desc">Rating: High to Low</option>
                <option value="prep_asc">Delivery Speed: Fastest</option>
                <option value="price_asc">Cost: Low to High</option>
                <option value="price_desc">Cost: High to Low</option>
              </select>

              <button
                type="button"
                onClick={() => setFilters((prev) => ({ ...prev, maxPrep: prev.maxPrep === 5 ? 0 : 5 }))}
                className={`rounded-full border px-3.5 py-1.5 text-xs font-bold transition ${
                  filters.maxPrep === 5 ? 'border-swiggy-orange bg-orange-50 text-swiggy-orange' : 'border-slate-200 bg-white text-swiggy-charcoal hover:bg-slate-50'
                }`}
              >
                Fast Prep (≤ 5m)
              </button>

              <button
                type="button"
                onClick={() => setFilters((prev) => ({ ...prev, minRating: prev.minRating === 4.5 ? 0 : 4.5 }))}
                className={`rounded-full border px-3.5 py-1.5 text-xs font-bold transition ${
                  filters.minRating === 4.5 ? 'border-swiggy-orange bg-orange-50 text-swiggy-orange' : 'border-slate-200 bg-white text-swiggy-charcoal hover:bg-slate-50'
                }`}
              >
                Ratings 4.5+
              </button>

              <button
                type="button"
                onClick={() =>
                  setFilters((prev) => ({ ...prev, priceBucket: prev.priceBucket === 'under_60' ? 'all' : 'under_60' }))
                }
                className={`rounded-full border px-3.5 py-1.5 text-xs font-bold transition ${
                  filters.priceBucket === 'under_60'
                    ? 'border-swiggy-orange bg-orange-50 text-swiggy-orange'
                    : 'border-slate-200 bg-white text-swiggy-charcoal hover:bg-slate-50'
                }`}
              >
                Less than ₹60
              </button>

              <button
                type="button"
                onClick={() => setFilters((prev) => ({ ...prev, bestsellerOnly: !prev.bestsellerOnly }))}
                className={`rounded-full border px-3.5 py-1.5 text-xs font-bold transition ${
                  filters.bestsellerOnly
                    ? 'border-swiggy-orange bg-orange-50 text-swiggy-orange'
                    : 'border-slate-200 bg-white text-swiggy-charcoal hover:bg-slate-50'
                }`}
              >
                ★ Bestsellers
              </button>

              {(activeFilterCount > 0 || searchQuery) && (
                <button
                  type="button"
                  onClick={clearAllFilters}
                  className="rounded-full px-3 py-1.5 text-xs font-extrabold text-swiggy-orange hover:underline"
                >
                  Clear Filters
                </button>
              )}
            </div>

            {error && <div role="alert" className="mt-4 rounded-xl bg-red-50 p-3 text-xs font-semibold text-red-700">{error}</div>}

            {/* Swiggy Dish List with Skeleton Loaders */}
            {menuLoading && !menu.length ? (
              <div className="mt-5 space-y-3">
                {[1, 2, 3, 4].map((idx) => (
                  <div key={idx} className="h-28 animate-pulse rounded-2xl bg-slate-200/70" />
                ))}
              </div>
            ) : (
              <div className="mt-5 divide-y divide-slate-200/80 overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-card">
                {items.map((item) => {
                  const qty = cart[item.id] ?? 0;
                  return (
                    <article key={item.id} className="flex items-center justify-between gap-4 p-5 transition hover:bg-slate-50/70">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <VegBadge vegetarian={item.vegetarian} />
                          {item.rating >= 4.6 && (
                            <span className="text-[11px] font-extrabold text-[#ee9c00]">★ Bestseller</span>
                          )}
                        </div>
                        <h3 className="mt-1.5 font-display text-base font-extrabold text-swiggy-ink">{item.name}</h3>
                        <div className="mt-1 text-sm font-extrabold text-swiggy-ink">₹{item.price}</div>
                        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs font-semibold text-swiggy-slate">
                          <span className="inline-flex items-center gap-1 font-bold text-swiggy-green">
                            ★ {item.rating}
                          </span>
                          <span>·</span>
                          <span>{item.category}</span>
                          <span>·</span>
                          <span>~{item.prep_minutes ?? 4} mins prep</span>
                        </div>
                      </div>

                      {/* Swiggy Right-Side Food Artwork Tile + Overlapping ADD / Stepper */}
                      <div className="relative shrink-0 pb-3">
                        <FoodArtwork name={item.name} category={item.category} className="h-24 w-28" />
                        <div className="absolute inset-x-2 bottom-0 flex justify-center">
                          {qty > 0 ? (
                            <div className="flex w-24 items-center justify-between rounded-xl border border-emerald-200 bg-white px-2.5 py-1.5 text-sm font-extrabold text-swiggy-green shadow-card">
                              <button
                                type="button"
                                aria-label={`Remove one ${item.name}`}
                                onClick={() => setCart((value) => ({ ...value, [item.id]: Math.max(0, (value[item.id] ?? 0) - 1) }))}
                                className="px-1 hover:text-emerald-800"
                              >
                                −
                              </button>
                              <span>{qty}</span>
                              <button
                                type="button"
                                aria-label={`Add one ${item.name}`}
                                onClick={() => setCart((value) => ({ ...value, [item.id]: (value[item.id] ?? 0) + 1 }))}
                                className="px-1 hover:text-emerald-800"
                              >
                                +
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setCart((value) => ({ ...value, [item.id]: 1 }))}
                              className="w-24 rounded-xl border border-slate-200 bg-white py-1.5 text-xs font-extrabold uppercase tracking-wider text-swiggy-green shadow-card transition hover:bg-emerald-50"
                            >
                              ADD
                            </button>
                          )}
                        </div>
                      </div>
                    </article>
                  );
                })}

                {!items.length && (
                  <div className="p-8 text-center text-xs font-medium text-swiggy-slate">
                    No matching dishes available at {canteen} right now. Try clearing filters or switching canteen.
                  </div>
                )}
              </div>
            )}
          </section>

          {/* Swiggy Sticky Cart & Bill Details Sidebar */}
          <aside className="space-y-5">
            <section className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-card">
              <div className="flex items-center justify-between border-b border-slate-100 pb-3.5">
                <div>
                  <h2 className="font-display text-base font-extrabold text-swiggy-ink">Your Cart</h2>
                  <p className="text-[11px] font-semibold text-swiggy-slate">{canteen}</p>
                </div>
                <span className="rounded-full bg-orange-50 px-3 py-1 text-[11px] font-extrabold text-swiggy-orange">
                  {count} {count === 1 ? 'item' : 'items'}
                </span>
              </div>

              {/* Grouped Optgroup Dropdown + Clickable Swiggy Location Modal */}
              <div className="mt-4">
                <div className="flex items-center justify-between text-[10px] font-extrabold uppercase tracking-wider text-swiggy-slate">
                  <span>Drop-off point ({destinations.length} places)</span>
                  <button
                    type="button"
                    onClick={() => setLocationModalOpen(true)}
                    className="text-swiggy-orange hover:underline"
                  >
                    Browse All →
                  </button>
                </div>
                <select
                  aria-label="Drop-off point"
                  value={destination}
                  onChange={(event) => setDestination(event.target.value)}
                  className="mt-2 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs font-bold text-swiggy-ink outline-none focus:border-swiggy-orange"
                >
                  {groupedDestinations.map((group) => (
                    <optgroup key={group.label} label={group.label}>
                      {group.places.map((place) => (
                        <option key={place} value={place}>{place}</option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </div>

              {utilization?.peak_surge_active && (
                <label className="mt-3 block text-[10px] font-extrabold uppercase tracking-wider text-amber-800">
                  Peak-hour delivery slot
                  <select
                    value={deliverySlot}
                    onChange={(event) => setDeliverySlot(event.target.value)}
                    className="mt-1.5 w-full rounded-xl border border-amber-300 bg-amber-50 px-3 py-2.5 text-xs font-bold normal-case tracking-normal text-amber-950 outline-none"
                  >
                    {utilization.delivery_slots.map((slot) => (
                      <option key={slot.id} value={slot.id}>{slot.label} ({slot.note})</option>
                    ))}
                  </select>
                </label>
              )}

              {count > 0 && (
                <div className="mt-4 space-y-2 border-t border-slate-100 pt-3">
                  {canteenAvailableItems
                    .filter((item) => (cart[item.id] ?? 0) > 0)
                    .map((item) => (
                      <div key={item.id} className="flex items-center justify-between gap-2 text-xs">
                        <div className="flex min-w-0 items-center gap-2">
                          <VegBadge vegetarian={item.vegetarian} />
                          <span className="truncate font-semibold text-swiggy-charcoal">{item.name}</span>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <span className="font-bold text-swiggy-slate">×{cart[item.id]}</span>
                          <span className="font-extrabold text-swiggy-ink">₹{item.price * (cart[item.id] ?? 0)}</span>
                        </div>
                      </div>
                    ))}
                </div>
              )}

              {/* Offers Picker inside Cart */}
              {offers.length > 0 && (
                <div className="mt-4 rounded-xl border border-orange-100 bg-orange-50/50 p-3">
                  <div className="flex items-center justify-between text-[10px] font-extrabold uppercase tracking-wider text-swiggy-orange">
                    <span>Apply Offer / Coupon</span>
                    {selectedCoupon && (
                      <button
                        type="button"
                        onClick={() => setSelectedCoupon('')}
                        className="text-swiggy-charcoal underline"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                  <select
                    aria-label="Select offer coupon"
                    value={selectedCoupon}
                    onChange={(e) => setSelectedCoupon(e.target.value)}
                    className="mt-1.5 w-full rounded-xl border border-orange-200 bg-white px-3 py-2 text-xs font-bold text-swiggy-ink outline-none focus:border-swiggy-orange"
                  >
                    <option value="">No coupon selected</option>
                    {offers.map((offer) => (
                      <option
                        key={offer.code}
                        value={offer.code}
                        disabled={offer.first_order_only && !firstOrderEligible}
                      >
                        {offer.code} — {offer.title} (min ₹{offer.min_subtotal})
                      </option>
                    ))}
                  </select>
                  {selectedCoupon && couponStatus.note && (
                    <div className={`mt-1.5 text-[11px] font-bold ${couponStatus.valid ? 'text-swiggy-green' : 'text-amber-800'}`}>
                      {couponStatus.valid ? '✓ ' : '⚠ '}{couponStatus.note}
                    </div>
                  )}
                </div>
              )}

              {/* Preorder Option (> ₹200) */}
              <div className={`mt-3 rounded-xl border p-3 ${preorderUnlocked ? 'border-indigo-200 bg-indigo-50/60' : 'border-slate-200 bg-slate-50/80'}`}>
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-[11px] font-extrabold text-swiggy-ink">
                      Preorder Schedule {preorderUnlocked ? '✓ Unlocked' : `(Orders > ₹${preorderMinSubtotal})`}
                    </div>
                    <p className="text-[10px] text-swiggy-slate">
                      {preorderUnlocked
                        ? 'Reserve a campus break window for your bulk order.'
                        : `Add ₹${Math.max(1, preorderMinSubtotal + 1 - subtotal)} more to unlock scheduled preorder.`}
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    aria-label="Enable preorder for orders above 200 rupees"
                    disabled={!preorderUnlocked}
                    checked={preorderUnlocked && isPreorder}
                    onChange={(e) => setIsPreorder(e.target.checked)}
                    className="h-4 w-4 accent-indigo-600 disabled:opacity-40"
                  />
                </div>
                {!preorderUnlocked && (
                  <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                    <div
                      className="h-full bg-swiggy-orange transition-all"
                      style={{ width: `${Math.min(100, Math.round((subtotal / (preorderMinSubtotal + 1)) * 100))}%` }}
                    />
                  </div>
                )}
                {preorderUnlocked && isPreorder && (
                  <select
                    aria-label="Preorder delivery slot"
                    value={preorderSlot}
                    onChange={(e) => setPreorderSlot(e.target.value)}
                    className="mt-2 w-full rounded-xl border border-indigo-200 bg-white px-3 py-2 text-xs font-bold text-indigo-950 outline-none"
                  >
                    {preorderSlots.map((slot) => (
                      <option key={slot} value={slot}>{slot}</option>
                    ))}
                  </select>
                )}
              </div>

              <div className="mt-4 space-y-2 border-t border-dashed border-slate-200 pt-3 text-xs">
                <div className="text-[10px] font-extrabold uppercase tracking-wider text-swiggy-slate">Bill Details</div>
                <div className="flex justify-between text-swiggy-charcoal">
                  <span>Item Total</span>
                  <span>₹{subtotal}</span>
                </div>
                <div className="flex justify-between text-swiggy-charcoal">
                  <span>Campus Delivery Fee</span>
                  <span>₹{count ? 25 : 0}</span>
                </div>
                {discountAmount > 0 && (
                  <div className="flex justify-between font-bold text-swiggy-green">
                    <span>Offer Discount ({selectedCoupon})</span>
                    <span>−₹{discountAmount}</span>
                  </div>
                )}
                <div className="flex justify-between border-t border-slate-200 pt-2 text-sm font-extrabold text-swiggy-ink">
                  <span>To Pay</span>
                  <span>₹{total}</span>
                </div>
              </div>

              {activeOrder ? (
                <div className="mt-4 rounded-2xl border border-orange-200 bg-orange-50/70 p-4 text-xs">
                  <div className="font-extrabold text-swiggy-ink">Active order #{activeOrder.id} in progress</div>
                  <p className="mt-1 text-[11px] text-swiggy-charcoal">One person can place only one active order at a time.</p>
                  <button
                    type="button"
                    onClick={() => setTrackerId(activeOrder.id)}
                    className="mt-3 w-full rounded-xl bg-swiggy-orange px-3 py-2.5 text-xs font-extrabold text-white shadow-sm hover:bg-[#e64800]"
                  >
                    {activeOrder.payment_status === 'UNPAID' && (activeOrder.status === 'PLACED' || activeOrder.status === 'AVAILABLE_PENDING_PAYMENT')
                      ? `Pay ₹${activeOrder.total} / Manage #${activeOrder.id}`
                      : `Track Order #${activeOrder.id}`}
                  </button>
                </div>
              ) : (
                <div className="mt-4 space-y-2.5">
                  <div>
                    <div className="text-[10px] font-extrabold uppercase tracking-wider text-swiggy-slate">Pay via UPI</div>
                    <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                      {paymentOptions.map((opt) => {
                        const active = selectedUpiOption === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setSelectedUpiOption(opt.id)}
                            className={`rounded-xl border px-2.5 py-2 text-left text-[11px] font-extrabold transition ${
                              active ? 'border-swiggy-orange bg-orange-50 text-swiggy-orange' : 'border-slate-200 bg-white text-swiggy-charcoal hover:bg-slate-50'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                    {selectedUpiOption === 'UPI ID' && (
                      <input
                        value={customUpiId}
                        onChange={(event) => setCustomUpiId(event.target.value)}
                        placeholder="yourname@okicici / @ybl"
                        className="mt-2 w-full rounded-xl border border-slate-200 px-3 py-2 text-xs outline-none focus:border-swiggy-orange"
                      />
                    )}
                  </div>
                  <button
                    disabled={!count || busy}
                    onClick={() => void placeOrder(true)}
                    className="w-full rounded-xl bg-swiggy-green py-3.5 text-xs font-extrabold uppercase tracking-wider text-white shadow-sm transition hover:bg-[#158a5e] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {busy ? 'Opening UPI checkout…' : count ? `PAY ₹${total} WITH ${selectedUpiOption.toUpperCase()}` : `PAY WITH ${selectedUpiOption.toUpperCase()}`}
                  </button>
                  <button
                    disabled={!count || busy}
                    onClick={() => void placeOrder(false)}
                    className="w-full rounded-xl border border-slate-200 bg-white py-2.5 text-[11px] font-bold text-swiggy-charcoal transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Place order first (pay later)
                  </button>
                  <p className="text-center text-[10px] text-swiggy-slate">
                    {paymentConfig?.mode === 'razorpay'
                      ? <span className="font-bold text-swiggy-green">Razorpay {paymentConfig.key_mode === 'live' ? 'Live' : 'Test'} Connected</span>
                      : paymentConfig?.mode === 'direct_upi'
                        ? <span className="font-bold text-teal-700">Direct UPI ({paymentConfig.merchant_vpa})</span>
                        : <span className="font-bold text-amber-700">In-App UPI Checkout · Add MERCHANT_UPI_VPA in backend/.env for real QR</span>}
                  </p>
                </div>
              )}
            </section>

            {/* Recent Orders Card */}
            <section className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-card">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-sm font-extrabold text-swiggy-ink">Past &amp; Live Orders</h2>
                <button type="button" onClick={() => void onRefresh()} className="text-xs font-extrabold text-swiggy-orange hover:underline">
                  Refresh
                </button>
              </div>
              <div className="mt-3 space-y-2.5">
                {orders.map((order) => (
                  <button
                    key={order.id}
                    type="button"
                    onClick={() => setTrackerId(order.id)}
                    className="flex w-full items-center justify-between gap-3 rounded-xl border border-slate-100 bg-slate-50/80 p-3 text-left transition hover:border-orange-200 hover:bg-orange-50/50"
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-xs font-extrabold text-swiggy-ink">#{order.id} · {order.canteen}</span>
                      <span className="mt-1 block truncate text-[11px] text-swiggy-slate">
                        {order.destination} · {order.payment_status === 'PAID' ? `Paid (${order.payment_app ?? 'UPI'})` : order.payment_status === 'PENDING_VERIFICATION' ? `Verifying UTR ${order.payment_utr ?? ''}` : 'Unpaid'}
                      </span>
                    </span>
                    <span className={`shrink-0 rounded-full px-2.5 py-1 text-[9px] font-extrabold ${
                      order.status === 'CANCELLED'
                        ? 'bg-red-100 text-red-700'
                        : order.status === 'DELIVERED'
                          ? 'bg-emerald-100 text-swiggy-green'
                          : 'bg-orange-100 text-swiggy-orange'
                    }`}>
                      {order.status.replaceAll('_', ' ')}
                    </span>
                  </button>
                ))}
                {!orders.length && <p className="py-3 text-xs text-swiggy-slate">Your placed orders will appear here.</p>}
              </div>
            </section>
          </aside>
        </div>

        {/* Section 5: Lazy-loaded Live Campus 3D Map & GPS Tracking */}
        <section className="mt-8 rounded-2xl border border-slate-200/80 bg-white p-5 shadow-card">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-[10px] font-extrabold uppercase tracking-[.16em] text-swiggy-orange">
                Live campus map &amp; GPS tracking
              </div>
              <h2 className="mt-0.5 font-display text-lg font-extrabold text-swiggy-ink">
                {activeOrder
                  ? `Order #${activeOrder.id}: ${activeOrder.canteen} → ${activeOrder.destination}`
                  : `Route Preview: ${canteen} → ${destination}`}
              </h2>
              <p className="mt-0.5 text-xs font-semibold text-swiggy-slate">
                {activeOrder
                  ? describeOrderTelemetry(activeOrder, activeRider)
                  : 'All 5 campus riders and road-snapped delivery routes stream live via WebSocket.'}
              </p>
            </div>
            {activeOrder && (
              <button
                type="button"
                onClick={() => setTrackerId(activeOrder.id)}
                className="rounded-xl bg-swiggy-orange px-4 py-2.5 text-xs font-extrabold text-white shadow-sm hover:bg-[#e64800]"
              >
                Open Full Order Tracker
              </button>
            )}
          </div>
          <LazyCampus3DMap
            token={session.token}
            campus={campus}
            live={live}
            orders={orders}
            focusOrderId={activeOrder?.id}
            previewCanteen={activeOrder ? undefined : canteen}
            previewDestination={activeOrder ? undefined : destination}
          />
        </section>
      </div>

      <LocationModal
        open={locationModalOpen}
        places={destinations}
        selected={destination}
        onSelect={setDestination}
        onClose={() => setLocationModalOpen(false)}
      />

      <SwiggyFiltersModal
        open={filtersModalOpen}
        value={filters}
        onChange={setFilters}
        onClearAll={clearAllFilters}
        onClose={() => setFiltersModalOpen(false)}
        resultCount={items.length}
      />

      {trackerOrder && (
        <OrderTrackerModal
          token={session.token}
          order={trackerOrder}
          orders={orders}
          campus={campus}
          live={live}
          onClose={() => setTrackerId(null)}
          onRefresh={onRefresh}
        />
      )}
      {pendingCheckout && (
        <UpiPaymentModal
          order={pendingCheckout.order}
          paymentSession={pendingCheckout.paymentSession}
          busy={busy}
          initialApp={selectedUpiOption === 'UPI ID' ? 'Google Pay' : selectedUpiOption}
          initialTab={selectedUpiOption === 'UPI ID' ? 'vpa' : 'apps'}
          initialUpiId={customUpiId}
          onConfirm={confirmSandboxPayment}
          onSubmitUtr={submitDirectUtr}
          onClose={() => {
            if (!busy) {
              const orderId = pendingCheckout.order.id;
              setPendingCheckout(null);
              setTrackerId(orderId);
            }
          }}
        />
      )}
      <ToastStack items={toasts} onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))} />
    </div>
  );
}
