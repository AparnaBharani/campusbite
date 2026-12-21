import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  api,
  createOrderPayment,
  deleteAddressApi,
  getCampusLocations,
  getCampusRouteEta,
  getCoupons,
  getDispatchUtilization,
  getMenu,
  getNextOrderPrediction,
  getOffers,
  getProfileSummary,
  getRecommendations,
  listReviewsApi,
  payOrderCod,
  previewCouponBill,
  saveAddressApi,
  searchDishes,
  submitOrderReview,
  submitOrderUtr,
  toggleCampusOne,
  topupWallet,
  verifyOrderPayment,
} from '../api';
import { createCampusRouter } from '../campusRouting';
import { notifyBrowser, playNotificationChime } from '../notifications';
import { openRazorpayCheckout } from '../razorpay';
import type {
  BillPreview,
  CampusGeoJSON,
  CartLine,
  Coupon,
  DishAddon,
  FleetUtilization,
  LiveSnapshot,
  MenuItem,
  NextOrderPrediction,
  Order,
  OrderReview,
  PaymentOrderSession,
  ProfileSummary,
  RecommendationItem,
  RouteEtaResponse,
  SearchDishResult,
  Session,
  SubmitUtrPayload,
  VerifyPaymentPayload,
} from '../types';
import AccountProfileCard from './AccountProfileCard';
import CartDrawer, { CartPanel, type PaymentChannelChoice } from './CartDrawer';
import CampusCalendarWidget from './CampusCalendarWidget';
import DishCustomizeModal from './DishCustomizeModal';
import { CanteenArtwork, FoodArtwork } from './FoodArtwork';
import InvoiceModal from './InvoiceModal';
import LazyCampus3DMap from './LazyCampus3DMap';
import LocationModal from './LocationModal';
import OrderTrackerModal from './OrderTrackerModal';
import SupportModal from './SupportModal';
import { describeOrderTelemetry, VegBadge } from './SwiggyBrand';
import SwiggyFiltersModal, { type SortOption, type SwiggyFilterState } from './SwiggyFiltersModal';
import ToastStack, { type ToastItem } from './ToastStack';
import UpiPaymentModal from './UpiPaymentModal';
import { useVoiceCall } from './VoiceCall';

interface Props {
  session: Session;
  orders: Order[];
  campus: CampusGeoJSON | null;
  live: LiveSnapshot | null;
  navSignal?: { id: number; target: 'location' | 'cart' | 'support' | 'offers' | 'search' } | null;
  onHeaderMeta?: (meta: { locationLabel: string; cartCount: number; walletBalance: number }) => void;
  onRefresh: () => Promise<void>;
}

const MAX_CONCURRENT_ORDERS = 3;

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

const CANTEEN_META: Record<string, { gradient: string; subtitle: string; offer: string; tag: string; costForTwo: number }> = {
  'Main Canteen': {
    gradient: 'from-[#ff5200] via-[#fc8019] to-[#ff9b42]',
    subtitle: 'North & South Indian · Sandwiches · Beverages',
    offer: 'CAMPUS FAVOURITE · ₹25 FLAT DELIVERY',
    tag: 'MC · Central Hub',
    costForTwo: 140,
  },
  'IT Canteen': {
    gradient: 'from-[#1ba672] via-[#13895d] to-[#0f6b48]',
    subtitle: 'Dosa · Chilli Parotta · Fried Rice · Tea',
    offer: 'FAST PREP · 2–7 MINS',
    tag: 'IT · Academic Zone',
    costForTwo: 130,
  },
  'MBA Canteen': {
    gradient: 'from-[#1f2937] via-[#3d4152] to-[#111827]',
    subtitle: 'Paneer Roll · Veg Biryani · Filter Coffee',
    offer: 'HIGH RATED · 4.7★ PICKS',
    tag: 'MBA · Business Block',
    costForTwo: 160,
  },
};

function lineKeyFor(itemId: number, variantLabel?: string, addons: DishAddon[] = []): string {
  const addonsKey = [...addons].map((a) => a.name).sort().join('|');
  return `${itemId}::${variantLabel ?? ''}::${addonsKey}`;
}

const DEFAULT_SWIGGY_FILTERS: SwiggyFilterState = {
  diet: 'all',
  sortBy: 'relevance',
  minRating: 0,
  maxPrep: 0,
  priceBucket: 'all',
  bestsellerOnly: false,
};

export default function StudentDashboard({ session, orders, campus, live, navSignal, onHeaderMeta, onRefresh }: Props) {
  const [canteens, setCanteens] = useState<string[]>(fallbackCanteens);
  const [destinations, setDestinations] = useState<string[]>(fallbackDestinations);
  const [destinationCoords, setDestinationCoords] = useState<Record<string, [number, number]>>({});
  const [locationModalOpen, setLocationModalOpen] = useState(false);
  const [cartDrawerOpen, setCartDrawerOpen] = useState(false);
  const [supportModalOpen, setSupportModalOpen] = useState(false);
  const [supportOrderId, setSupportOrderId] = useState<string | null>(null);
  const [invoiceOrder, setInvoiceOrder] = useState<Order | null>(null);
  const [customizingItem, setCustomizingItem] = useState<MenuItem | null>(null);
  const [menuJumpOpen, setMenuJumpOpen] = useState(false);

  const [filtersModalOpen, setFiltersModalOpen] = useState(false);
  const { startCall, inCall } = useVoiceCall();
  const [menu, setMenu] = useState<MenuItem[]>([]);
  const [menuLoading, setMenuLoading] = useState(true);
  const [recommendations, setRecommendations] = useState<RecommendationItem[]>([]);
  const [recsLoading, setRecsLoading] = useState(true);
  const [nextOrder, setNextOrder] = useState<NextOrderPrediction | null>(null);
  const [coupons, setCoupons] = useState<Coupon[]>([]);
  const [profile, setProfile] = useState<ProfileSummary | null>(null);
  const [reviewsByOrderId, setReviewsByOrderId] = useState<Record<string, OrderReview>>({});
  const [quickFoodRating, setQuickFoodRating] = useState(5);
  const [quickRiderRating, setQuickRiderRating] = useState(5);
  const [quickComment, setQuickComment] = useState('');
  const [quickSubmitting, setQuickSubmitting] = useState(false);

  const [canteen, setCanteen] = useState(fallbackCanteens[0]);
  const [destination, setDestination] = useState(fallbackDestinations[0]);
  const [activeLocationLabel, setActiveLocationLabel] = useState(fallbackDestinations[0]);

  const [searchQuery, setSearchQuery] = useState('');
  const [remoteSearch, setRemoteSearch] = useState<SearchDishResult[] | null>(null);
  const [searchingRemote, setSearchingRemote] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState('All');
  const [collapsedSections, setCollapsedSections] = useState<Record<string, boolean>>({});

  const [cartLines, setCartLines] = useState<Record<string, CartLine>>({});
  const [couponInput, setCouponInput] = useState('');
  const [appliedCouponCode, setAppliedCouponCode] = useState<string | null>(null);
  const [couponError, setCouponError] = useState('');
  const [cookingInstructions, setCookingInstructions] = useState('');
  const [deliveryInstructions, setDeliveryInstructions] = useState('');
  const [noContact, setNoContact] = useState(false);
  const [riderTip, setRiderTip] = useState(0);
  const [useWallet, setUseWallet] = useState(false);
  const [paymentChannel, setPaymentChannel] = useState<PaymentChannelChoice>('upi');
  const [selectedUpiOption, setSelectedUpiOption] = useState<string>('Google Pay');
  const [customUpiId, setCustomUpiId] = useState('');
  const [serverBill, setServerBill] = useState<BillPreview | null>(null);

  const [filters, setFilters] = useState<SwiggyFilterState>(DEFAULT_SWIGGY_FILTERS);
  const [preorderMinSubtotal, setPreorderMinSubtotal] = useState(200);
  const [preorderSlots, setPreorderSlots] = useState<string[]>([
    '12:30 PM – 1:00 PM (Lunch Break)',
    '4:15 PM – 4:45 PM (Evening Tea)',
    '7:30 PM – 8:00 PM (Hostel Dinner)',
    '9:00 PM – 9:30 PM (Night Canteen)',
  ]);
  const [isPreorder, setIsPreorder] = useState(false);
  const [preorderSlot, setPreorderSlot] = useState('12:30 PM – 1:00 PM (Lunch Break)');
  const [trackerId, setTrackerId] = useState<string | null>(null);
  const [focusedActiveId, setFocusedActiveId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [pendingCheckout, setPendingCheckout] = useState<{ order: Order; paymentSession: PaymentOrderSession } | null>(null);
  const [utilization, setUtilization] = useState<FleetUtilization | null>(null);
  const [deliverySlot, setDeliverySlot] = useState<string>('SLOT_NOW');
  const [routeEta, setRouteEta] = useState<RouteEtaResponse | null>(null);
  const [scheduledDate, setScheduledDate] = useState<string>(() => {
    try {
      return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    } catch {
      return new Date().toISOString().slice(0, 10);
    }
  });
  const [scheduledTime, setScheduledTime] = useState('');
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const mindScrollRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const offersSectionRef = useRef<HTMLDivElement>(null);
  const prevOrderStatusRef = useRef<Record<string, string>>({});

  const refreshProfile = useCallback(async () => {
    try {
      const summary = await getProfileSummary(session.token);
      setProfile(summary);
    } catch {
      // Ignore profile fetch errors on fallback startup.
    }
  }, [session.token]);

  const refreshRecommendations = useCallback(async () => {
    setRecsLoading(true);
    try {
      const res = await getRecommendations(session.token);
      setRecommendations(res.items ?? []);
    } catch {
      // Keep previous recommendations on transient errors.
    } finally {
      setRecsLoading(false);
    }
  }, [session.token]);

  const refreshReviews = useCallback(async () => {
    try {
      const list = await listReviewsApi(session.token);
      const map: Record<string, OrderReview> = {};
      for (const r of list) map[r.order_id] = r;
      setReviewsByOrderId(map);
    } catch {
      // Ignore transient review fetch failures.
    }
  }, [session.token]);

  const deliveredCount = useMemo(
    () => orders.filter((o) => o.status === 'DELIVERED').length,
    [orders],
  );

  useEffect(() => {
    setMenuLoading(true);
    getMenu()
      .then((data) => setMenu(data))
      .catch((err) => setError(err.message))
      .finally(() => setMenuLoading(false));
  }, []);

  useEffect(() => {
    if (canteen === 'MBA Canteen' && filters.diet === 'nonveg') {
      setFilters((prev) => ({ ...prev, diet: 'all' }));
    }
  }, [canteen, filters.diet]);

  useEffect(() => {
    let cancelled = false;
    getCampusRouteEta(canteen, destination)
      .then((res) => { if (!cancelled) setRouteEta(res); })
      .catch(() => { if (!cancelled) setRouteEta(null); });
    return () => { cancelled = true; };
  }, [canteen, destination, orders.length]);

  useEffect(() => {
    void refreshRecommendations();
    void refreshReviews();
    getNextOrderPrediction(session.token).then(setNextOrder).catch(() => {});
    getCoupons(session.token).then(setCoupons).catch(() => {});
    void refreshProfile();
  }, [session.token, deliveredCount, refreshProfile, refreshRecommendations, refreshReviews]);

  useEffect(() => {
    getCampusLocations()
      .then((loc) => {
        if (loc.canteens?.length) setCanteens(loc.canteens);
        if (loc.destinations?.length) setDestinations(loc.destinations);
        if (loc.destination_coords) setDestinationCoords(loc.destination_coords);
      })
      .catch(() => {});
  }, []);

  useEffect(() => { if (live?.menu) setMenu(live.menu); }, [live?.menu]);
  useEffect(() => {
    getOffers(session.token)
      .then((res) => {
        if (typeof res.preorder_min_subtotal === 'number') setPreorderMinSubtotal(res.preorder_min_subtotal);
        if (res.preorder_slots?.length) {
          setPreorderSlots(res.preorder_slots);
          setPreorderSlot((curr) => (res.preorder_slots.includes(curr) ? curr : res.preorder_slots[0]));
        }
      })
      .catch(() => {});
  }, [session.token]);
  useEffect(() => { getDispatchUtilization(session.token).then(setUtilization).catch(() => {}); }, [session.token, orders.length, live?.timestamp]);

  // Handle navbar clicks from App.tsx
  useEffect(() => {
    if (!navSignal) return;
    if (navSignal.target === 'location') setLocationModalOpen(true);
    else if (navSignal.target === 'cart') setCartDrawerOpen(true);
    else if (navSignal.target === 'support') {
      setSupportOrderId(null);
      setSupportModalOpen(true);
    } else if (navSignal.target === 'search') {
      searchInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      window.setTimeout(() => searchInputRef.current?.focus(), 200);
    } else if (navSignal.target === 'offers') {
      offersSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [navSignal]);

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
        } else if (o.status === 'CANCELLED' && o.refund_status === 'CREDITED_TO_WALLET') {
          void refreshProfile();
          setToasts((t) => [{ id: `${o.id}-ref`, title: `₹${o.refund_amount} Refunded`, message: `Credited to Campus Wallet for #${o.id}`, tone: 'info' }, ...t.slice(0, 3)]);
        }
      }
      prev[o.id] = o.status;
    }
  }, [orders, refreshProfile]);

  const activeOrders = useMemo(
    () => orders.filter((order) => order.status !== 'DELIVERED' && order.status !== 'CANCELLED'),
    [orders],
  );
  const activeOrder = useMemo(
    () => activeOrders.find((o) => o.id === focusedActiveId) ?? activeOrders[0] ?? null,
    [activeOrders, focusedActiveId],
  );

  const lines = useMemo(
    () => Object.values(cartLines).filter((line) => line.item.canteen === canteen && line.quantity > 0),
    [cartLines, canteen],
  );
  const count = lines.reduce((sum, line) => sum + line.quantity, 0);
  const subtotal = lines.reduce((sum, line) => sum + line.unit_price * line.quantity, 0);

  // Sync top navbar metadata
  useEffect(() => {
    onHeaderMeta?.({
      locationLabel: activeLocationLabel,
      cartCount: count,
      walletBalance: profile?.wallet_balance ?? 150,
    });
  }, [activeLocationLabel, count, profile?.wallet_balance, onHeaderMeta]);

  // Server-authoritative bill preview
  useEffect(() => {
    if (!lines.length) {
      setServerBill(null);
      setCouponError('');
      return;
    }
    let cancelled = false;
    previewCouponBill(session.token, {
      canteen,
      items: lines.map((l) => ({
        item_id: l.item.id,
        quantity: l.quantity,
        variant_label: l.variant_label,
        addons: l.addons,
      })),
      coupon_code: appliedCouponCode,
      rider_tip: riderTip,
      use_wallet: useWallet || paymentChannel === 'wallet',
    })
      .then((res) => {
        if (cancelled) return;
        setServerBill(res);
        setCouponError(res.coupon_error ?? '');
        if (res.coupon_error && appliedCouponCode) {
          setAppliedCouponCode(null);
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [canteen, lines, appliedCouponCode, riderTip, useWallet, paymentChannel, profile?.campus_one_member, session.token]);

  const effectiveBill: BillPreview = useMemo(() => {
    if (serverBill && serverBill.subtotal === subtotal) return serverBill;
    const packaging = subtotal > 0 ? 5 : 0;
    const gst = subtotal > 0 ? Math.round(subtotal * 0.05) : 0;
    const freeDel = Boolean(profile?.campus_one_member && subtotal >= 99);
    const delFee = subtotal > 0 ? (freeDel ? 0 : 25) : 0;
    const grand = subtotal > 0 ? Math.max(1, subtotal + packaging + delFee + gst + riderTip) : 0;
    const wBal = profile?.wallet_balance ?? 150;
    const wUsed = (useWallet || paymentChannel === 'wallet') ? Math.min(wBal, grand) : 0;
    return {
      subtotal,
      packaging_fee: packaging,
      delivery_fee: delFee,
      gst_amount: gst,
      rider_tip: riderTip,
      discount_amount: 0,
      grand_total: grand,
      wallet_used: wUsed,
      to_pay: Math.max(0, grand - wUsed),
      applied_coupon: null,
      free_delivery_applied: freeDel,
      coupon_error: null,
    };
  }, [serverBill, subtotal, riderTip, useWallet, paymentChannel, profile?.campus_one_member, profile?.wallet_balance]);

  const canteenSummary = useMemo(() => {
    const map: Record<string, { count: number; totalRatings: number; avgRating: string; minPrep: number; maxPrep: number }> = {};
    for (const c of canteens) {
      const cItems = menu.filter((m) => m.canteen === c && m.available);
      const avg = cItems.length ? (cItems.reduce((s, i) => s + i.rating, 0) / cItems.length).toFixed(1) : '4.5';
      const totalRatings = cItems.reduce((s, i) => s + (i.rating_count ?? 24), 0);
      const preps = cItems.map((i) => i.prep_minutes ?? 5);
      map[c] = {
        count: cItems.length,
        totalRatings,
        avgRating: avg,
        minPrep: preps.length ? Math.min(...preps) : 3,
        maxPrep: preps.length ? Math.max(...preps) : 8,
      };
    }
    return map;
  }, [canteens, menu]);

  const outletRoute = useMemo(
    () => (campus ? createCampusRouter(campus)(canteen, destination) : null),
    [campus, canteen, destination],
  );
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

  const unreviewedDeliveredOrders = useMemo(
    () =>
      orders.filter(
        (o) => o.status === 'DELIVERED' && !o.review && !reviewsByOrderId[o.id],
      ),
    [orders, reviewsByOrderId],
  );
  const pendingReviewOrder = unreviewedDeliveredOrders[0] ?? null;
  const hasPersonalizedRecs = useMemo(
    () => recommendations.some((r) => Boolean(r.personalized)),
    [recommendations],
  );

  async function submitQuickReview(order: Order) {
    setQuickSubmitting(true);
    try {
      const saved = await submitOrderReview(order.id, session.token, {
        food_rating: quickFoodRating,
        rider_rating: quickRiderRating,
        tags: [quickFoodRating >= 4 ? 'Hot & Fresh' : 'Needs Improvement'],
        comment: quickComment.trim(),
      });
      setReviewsByOrderId((prev) => ({ ...prev, [order.id]: saved }));
      setQuickComment('');
      setToasts((t) => [
        {
          id: `rev-${order.id}-${Date.now()}`,
          title: `Thanks for rating #${order.id}!`,
          message: 'Your main-page recommendations have been updated.',
          tone: 'success',
        },
        ...t.slice(0, 3),
      ]);
      await Promise.all([refreshRecommendations(), onRefresh()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not submit review');
    } finally {
      setQuickSubmitting(false);
    }
  }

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

  const isMbaOutlet = canteen === 'MBA Canteen';
  const nonVegSlidebar = (
    <button
      type="button"
      role="switch"
      aria-checked={!isMbaOutlet && filters.diet === 'nonveg'}
      disabled={isMbaOutlet}
      title={isMbaOutlet ? 'MBA Canteen serves Pure Veg only' : 'Show non-vegetarian dishes only'}
      onClick={toggleNonVegSlide}
      className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-extrabold transition ${
        isMbaOutlet
          ? 'cursor-not-allowed border-slate-200 bg-slate-100 text-slate-400 opacity-60'
          : filters.diet === 'nonveg'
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

  const categorizedSections = useMemo(() => {
    const groups: { title: string; items: MenuItem[] }[] = [];
    const bestsellers = items.filter((i) => i.rating >= 4.6);
    if (bestsellers.length > 0 && categoryFilter === 'All') {
      groups.push({ title: 'Recommended & Bestsellers', items: bestsellers });
    }
    const orderedCats = ['Meals', 'Rolls', 'Snacks', 'Drinks', 'Combos'];
    const remainingCats = Array.from(new Set(items.map((i) => i.category))).filter((c) => !orderedCats.includes(c));
    for (const cat of [...orderedCats, ...remainingCats]) {
      const catItems = items.filter((i) => i.category === cat);
      if (catItems.length > 0) groups.push({ title: cat, items: catItems });
    }
    return groups;
  }, [items, categoryFilter]);

  function quantityForItem(itemId: number): number {
    return Object.values(cartLines)
      .filter((l) => l.item.id === itemId && l.item.canteen === canteen)
      .reduce((sum, l) => sum + l.quantity, 0);
  }

  function addLineToCart(targetItem: MenuItem, variantLabel?: string, addons: DishAddon[] = [], qty = 1) {
    const unitPrice = targetItem.price
      + ((targetItem.variants ?? []).find((v) => v.label === variantLabel)?.price_delta ?? 0)
      + addons.reduce((s, a) => s + a.price, 0);
    const key = lineKeyFor(targetItem.id, variantLabel, addons);

    if (targetItem.canteen !== canteen) {
      setCanteen(targetItem.canteen);
      setCartLines({ [key]: { key, item: targetItem, quantity: qty, variant_label: variantLabel, addons, unit_price: unitPrice } });
      setAppliedCouponCode(null);
      setToasts((t) => [
        { id: `sw-${targetItem.id}-${Date.now()}`, title: `Switched to ${targetItem.canteen}`, message: `Added ${targetItem.name} to your cart.`, tone: 'info' },
        ...t.slice(0, 3),
      ]);
      return;
    }

    setCartLines((prev) => {
      const existing = prev[key];
      return {
        ...prev,
        [key]: existing
          ? { ...existing, quantity: existing.quantity + qty }
          : { key, item: targetItem, quantity: qty, variant_label: variantLabel, addons, unit_price: unitPrice },
      };
    });
  }

  function handleItemAddClick(item: MenuItem) {
    if ((item.variants?.length ?? 0) > 0 || (item.addons?.length ?? 0) > 0) {
      setCustomizingItem(item);
      return;
    }
    addLineToCart(item);
  }

  function decrementLastMatchingItem(itemId: number) {
    setCartLines((prev) => {
      const matchingKey = Object.keys(prev).reverse().find((k) => prev[k].item.id === itemId && prev[k].quantity > 0);
      if (!matchingKey) return prev;
      const nextQty = prev[matchingKey].quantity - 1;
      const copy = { ...prev };
      if (nextQty <= 0) delete copy[matchingKey];
      else copy[matchingKey] = { ...copy[matchingKey], quantity: nextQty };
      return copy;
    });
  }

  function updateLineQty(key: string, delta: number) {
    setCartLines((prev) => {
      const line = prev[key];
      if (!line) return prev;
      const next = line.quantity + delta;
      const copy = { ...prev };
      if (next <= 0) delete copy[key];
      else copy[key] = { ...line, quantity: next };
      return copy;
    });
  }

  function reorderPastOrder(pastOrder: Order) {
    const byId = new Map(menu.filter((m) => m.available).map((m) => [m.id, m]));
    const nextLines: Record<string, CartLine> = {};
    let added = 0;
    for (const oldItem of pastOrder.items) {
      const fresh = byId.get(oldItem.item_id);
      if (!fresh) continue;
      const addons = oldItem.addons ?? [];
      const variantLabel = oldItem.variant_label ?? undefined;
      const unitPrice = fresh.price
        + ((fresh.variants ?? []).find((v) => v.label === variantLabel)?.price_delta ?? 0)
        + addons.reduce((s, a) => s + a.price, 0);
      const key = lineKeyFor(fresh.id, variantLabel, addons);
      nextLines[key] = { key, item: fresh, quantity: oldItem.quantity, variant_label: variantLabel, addons, unit_price: unitPrice };
      added += oldItem.quantity;
    }
    if (!added) {
      setToasts((t) => [{ id: `reord-${Date.now()}`, title: 'Items unavailable', message: `Could not reload items from #${pastOrder.id}`, tone: 'warning' }, ...t.slice(0, 3)]);
      return;
    }
    setCanteen(pastOrder.canteen);
    setDestination(pastOrder.destination);
    setActiveLocationLabel(pastOrder.destination);
    setCartLines(nextLines);
    setCartDrawerOpen(true);
    setToasts((t) => [{ id: `reord-${Date.now()}`, title: `Reloaded Order #${pastOrder.id}`, message: `${added} item(s) added from ${pastOrder.canteen}`, tone: 'success' }, ...t.slice(0, 3)]);
  }

  async function submitCartOrder(): Promise<Order> {
    const order = await api<Order>('/api/orders', session.token, {
      method: 'POST',
      body: JSON.stringify({
        canteen,
        destination,
        delivery_slot: utilization?.peak_surge_active ? deliverySlot : null,
        is_preorder: subtotal > preorderMinSubtotal && isPreorder,
        preorder_slot: subtotal > preorderMinSubtotal && isPreorder ? preorderSlot : null,
        scheduled_date: scheduledDate || null,
        scheduled_for: scheduledTime ? `${scheduledDate}T${scheduledTime}:00+05:30` : null,
        cooking_instructions: cookingInstructions.trim() || null,
        delivery_instructions: deliveryInstructions.trim() || null,
        no_contact_delivery: noContact,
        coupon_code: appliedCouponCode,
        rider_tip: riderTip,
        use_wallet: useWallet || paymentChannel === 'wallet',
        payment_channel: paymentChannel,
        items: lines.map((l) => ({
          item_id: l.item.id,
          quantity: l.quantity,
          variant_label: l.variant_label ?? null,
          addons: l.addons,
        })),
      }),
    });
    setCartLines({});
    setAppliedCouponCode(null);
    setCouponInput('');
    setCookingInstructions('');
    setRiderTip(0);
    setIsPreorder(false);
    setScheduledTime('');
    setCartDrawerOpen(false);
    setFocusedActiveId(order.id);
    await Promise.all([onRefresh(), refreshProfile()]);
    return order;
  }

  async function placeOrder(payNow: boolean) {
    if (!count || activeOrders.length >= MAX_CONCURRENT_ORDERS) return;
    if (payNow && paymentChannel === 'upi' && selectedUpiOption === 'UPI ID') {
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
      if (order.payment_status === 'PAID' || !payNow) {
        setTrackerId(order.id);
        return;
      }
      if (paymentChannel === 'cod') {
        await payOrderCod(order.id, session.token);
        await onRefresh();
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
  const currentOutletMeta = CANTEEN_META[canteen] ?? {
    gradient: 'from-slate-700 to-slate-900',
    subtitle: 'Fresh campus kitchen',
    offer: 'CAMPUS DELIVERY',
    tag: canteen,
    costForTwo: 140,
  };
  const currentOutletStats = canteenSummary[canteen] ?? { count: 0, totalRatings: 100, avgRating: '4.5', minPrep: 3, maxPrep: 8 };

  const sharedCartProps = {
    canteen,
    destination,
    destinations,
    lines,
    bill: effectiveBill,
    coupons,
    couponInput,
    couponError,
    profile,
    cookingInstructions,
    deliveryInstructions,
    noContact,
    riderTip,
    useWallet,
    paymentChannel,
    selectedUpiOption,
    customUpiId,
    utilization,
    deliverySlot,
    preorderMinSubtotal,
    preorderSlots,
    isPreorder,
    preorderSlot,
    activeOrdersCount: activeOrders.length,
    maxConcurrentOrders: MAX_CONCURRENT_ORDERS,
    ordersTodayCount: profile?.orders_today_count ?? 0,
    dailyOrderLimit: profile?.daily_order_limit ?? 2,
    scheduledDate,
    scheduledTime,
    routeEta,
    busy,
    onChangeDestination: (dest: string) => {
      setDestination(dest);
      setActiveLocationLabel(dest);
    },
    onOpenLocationModal: () => setLocationModalOpen(true),
    onChangeDeliverySlot: setDeliverySlot,
    onChangeIsPreorder: setIsPreorder,
    onChangePreorderSlot: setPreorderSlot,
    onChangeScheduledDate: setScheduledDate,
    onChangeScheduledTime: setScheduledTime,
    onUpdateLineQty: updateLineQty,
    onChangeCouponInput: setCouponInput,
    onApplyCoupon: (code: string | null) => {
      setAppliedCouponCode(code);
      if (code) setCouponInput(code);
      else {
        setCouponInput('');
        setCouponError('');
      }
    },
    onToggleCampusOne: async (active: boolean) => {
      const updated = await toggleCampusOne(session.token, active);
      setProfile((prev) => prev ? { ...prev, ...updated } : updated);
      setToasts((t) => [{ id: `c1-${Date.now()}`, title: active ? 'Campus One Activated' : 'Campus One Paused', message: active ? 'Free delivery unlocked on ₹99+ orders!' : 'Standard ₹25 delivery fee applies.', tone: 'success' }, ...t.slice(0, 3)]);
    },
    onChangeCookingInstructions: setCookingInstructions,
    onChangeDeliveryInstructions: setDeliveryInstructions,
    onChangeNoContact: setNoContact,
    onChangeRiderTip: setRiderTip,
    onChangeUseWallet: setUseWallet,
    onChangePaymentChannel: setPaymentChannel,
    onChangeSelectedUpiOption: setSelectedUpiOption,
    onChangeCustomUpiId: setCustomUpiId,
    onTopupWallet: async () => {
      const res = await topupWallet(session.token, 100);
      await refreshProfile();
      setToasts((t) => [{ id: `topup-${Date.now()}`, title: '+₹100 Added to Wallet', message: `Balance is now ₹${res.wallet_balance}`, tone: 'success' }, ...t.slice(0, 3)]);
    },
    onPlaceOrder: (payNow: boolean) => void placeOrder(payNow),
  };

  return (
    <div className="pb-24 lg:pb-12">
      {/* Swiggy Bold Signature #ff5200 Hero + Cross-Canteen Semantic Search */}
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
                  <span>📍 Drop-off: {activeLocationLabel}</span>
                  <span className="underline">GPS / Saved ({destinations.length})</span>
                </button>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-white/20 px-3 py-1 text-[11px] font-extrabold text-white">
                  Daily Quota: {profile?.orders_today_count ?? 0}/{profile?.daily_order_limit ?? 2} orders today
                </span>
                <AccountProfileCard token={session.token} />
                {activeOrders.length > 0 && (
                  <button
                    type="button"
                    onClick={() => activeOrder && setTrackerId(activeOrder.id)}
                    className="inline-flex items-center gap-1.5 rounded-full bg-swiggy-ink px-3 py-1 text-[11px] font-extrabold text-white hover:bg-slate-800"
                  >
                    <span>🛵 {activeOrders.length} Active {activeOrders.length === 1 ? 'Order' : 'Orders'}</span>
                    <span className="text-swiggy-orange">Track →</span>
                  </button>
                )}
              </div>
              <h1 className="mt-3 font-display text-3xl font-extrabold leading-tight tracking-tight sm:text-4xl">
                Order food from campus canteens. Discover best dishes.
              </h1>
              <p className="mt-2 text-sm text-white/90">
                Smart intent search, customisable portions, coupons &amp; Campus One, Wallet/COD/UPI checkout, and live 3D scooty tracking.
              </p>
            </div>

            <div className="w-full lg:max-w-md">
              <div className="flex items-center gap-3 rounded-2xl bg-white px-4 py-3 text-swiggy-ink shadow-lift">
                <span className="text-swiggy-orange">🔍</span>
                <input
                  ref={searchInputRef}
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
                High campus demand ({utilization.active_orders}/{utilization.total_capacity} rider slots active). Pick a delivery slot in your cart.
              </p>
            </div>
          </div>
        )}

        {/* Concurrent Multi-Order Switcher Strip */}
        {activeOrders.length > 0 && (
          <div className="mt-5 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-orange-200 bg-orange-50/70 px-4 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[10px] font-extrabold uppercase tracking-wider text-swiggy-orange">
                Active Orders ({activeOrders.length}/{MAX_CONCURRENT_ORDERS})
              </span>
              {activeOrders.map((ao) => {
                const selected = ao.id === activeOrder?.id;
                return (
                  <button
                    key={ao.id}
                    type="button"
                    onClick={() => setFocusedActiveId(ao.id)}
                    className={`rounded-xl px-3 py-1.5 text-xs font-extrabold transition ${
                      selected ? 'bg-swiggy-orange text-white shadow-sm' : 'bg-white text-swiggy-ink border border-orange-200 hover:bg-orange-100/50'
                    }`}
                  >
                    #{ao.id} · {ao.canteen} ({ao.status.replaceAll('_', ' ')})
                  </button>
                );
              })}
            </div>
            {activeOrder && (
              <button
                type="button"
                onClick={() => setTrackerId(activeOrder.id)}
                className="rounded-xl bg-swiggy-ink px-3.5 py-1.5 text-xs font-extrabold text-white hover:bg-slate-800"
              >
                Open Live Tracker &amp; Chat →
              </button>
            )}
          </div>
        )}

        {/* Cross-Canteen Semantic Search Results */}
        {searchQuery.trim().length >= 2 && (
          <section className="mt-6 rounded-2xl border border-orange-200 bg-white p-5 shadow-card">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-[10px] font-extrabold uppercase tracking-wider text-swiggy-orange">
                  Smart Campus Search · All Canteens
                </div>
                <h2 className="font-display text-lg font-extrabold text-swiggy-ink">
                  {searchingRemote ? `Searching for “${searchQuery.trim()}”…` : `${remoteSearch?.length ?? 0} matching dishes across campus`}
                  {searchingRemote
                    ? `Searching for “${searchQuery.trim()}”…`
                    : `${filteredSearchResults?.length ?? 0} matching dishes across campus`}
                </h2>
              </div>
              <button type="button" onClick={() => setSearchQuery('')} className="text-xs font-extrabold text-swiggy-orange hover:underline">
                Close search
              </button>
            </div>
            {searchingRemote ? (
              <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {[1, 2, 3].map((idx) => <div key={idx} className="h-24 animate-pulse rounded-2xl bg-slate-100" />)}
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
                            · {item.intent_match ? `${item.intent_match} pick` : item.matched_by === 'exact-name' ? 'Exact' : 'Semantic'}
                          </span>
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleItemAddClick(item)}
                      className="shrink-0 rounded-xl border border-emerald-200 bg-white px-3 py-1.5 text-xs font-extrabold text-swiggy-green shadow-sm hover:bg-emerald-50"
                    >
                      ADD
                    </button>
                  </article>
                ))}
              </div>
            ) : (
              <p className="mt-3 text-xs text-swiggy-slate">No dishes matched &ldquo;{searchQuery.trim()}&rdquo;.</p>
            )}
          </section>
        )}

        {/* Swiggy Post-Delivery Review Prompt */}
        {pendingReviewOrder && (
          <section className="mt-6 rounded-2xl border border-emerald-200 bg-gradient-to-r from-emerald-50 via-white to-orange-50/60 p-5 shadow-card">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <div className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 px-2.5 py-0.5 text-[10px] font-extrabold uppercase tracking-wider text-swiggy-green">
                  ★ Rate Your Recent Delivery · #{pendingReviewOrder.id}
                </div>
                <h2 className="mt-2 font-display text-lg font-extrabold text-swiggy-ink">
                  How was {pendingReviewOrder.items.map((i) => i.name).slice(0, 2).join(', ')} from {pendingReviewOrder.canteen}?
                </h2>
                <p className="mt-0.5 text-xs text-swiggy-slate">
                  Delivered to {pendingReviewOrder.destination} by {pendingReviewOrder.rider_name ?? 'Campus Rider'}. Your rating tunes &ldquo;Recommended for you&rdquo; below.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTrackerId(pendingReviewOrder.id)}
                className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-extrabold text-swiggy-ink hover:border-swiggy-orange"
              >
                Full Order Details →
              </button>
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-4">
              <div>
                <div className="text-[10px] font-extrabold uppercase tracking-wider text-swiggy-slate">Food Rating</div>
                <div className="mt-1 flex gap-1">
                  {[1, 2, 3, 4, 5].map((star) => (
                    <button
                      key={`f-${star}`}
                      type="button"
                      onClick={() => setQuickFoodRating(star)}
                      className={`rounded-lg px-2.5 py-1 text-xs font-extrabold transition ${
                        star <= quickFoodRating ? 'bg-swiggy-orange text-white shadow-sm' : 'border border-slate-200 bg-white text-slate-400'
                      }`}
                    >
                      {star}★
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <div className="text-[10px] font-extrabold uppercase tracking-wider text-swiggy-slate">Delivery Partner</div>
                <div className="mt-1 flex gap-1">
                  {[1, 2, 3, 4, 5].map((star) => (
                    <button
                      key={`r-${star}`}
                      type="button"
                      onClick={() => setQuickRiderRating(star)}
                      className={`rounded-lg px-2.5 py-1 text-xs font-extrabold transition ${
                        star <= quickRiderRating ? 'bg-swiggy-green text-white shadow-sm' : 'border border-slate-200 bg-white text-slate-400'
                      }`}
                    >
                      {star}★
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex min-w-[240px] flex-1 gap-2 self-end">
                <input
                  value={quickComment}
                  onChange={(e) => setQuickComment(e.target.value)}
                  placeholder="Quick feedback on food or delivery…"
                  className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-swiggy-ink outline-none focus:border-swiggy-orange"
                />
                <button
                  type="button"
                  disabled={quickSubmitting}
                  onClick={() => void submitQuickReview(pendingReviewOrder)}
                  className="shrink-0 rounded-xl bg-swiggy-green px-4 py-2 text-xs font-extrabold text-white shadow-sm hover:bg-[#158a5e] disabled:opacity-50"
                >
                  {quickSubmitting ? 'Saving…' : 'Submit Review'}
                </button>
              </div>
            </div>
          </section>
        )}

        {/* Next-order model: teaser from 0 orders, unlocks on the second delivered order */}
        {nextOrder && (
          nextOrder.ready ? nextOrder.items.length > 0 && (
            <section aria-labelledby="next-order-title" className="mt-7 rounded-2xl border border-orange-200 bg-orange-50/60 p-4 sm:p-5">
              <h2 id="next-order-title" className="font-display text-xl font-extrabold tracking-tight text-swiggy-ink">Your likely next order</h2>
              <p className="mt-0.5 text-xs font-semibold text-swiggy-slate">
                Predicted from your last {nextOrder.orders_seen} orders and the time of day
              </p>
              <div className="mt-4 grid gap-3 sm:grid-cols-3">
                {nextOrder.items.map((item) => (
                  <div key={item.id} className="flex flex-col justify-between rounded-xl border border-slate-200/80 bg-white p-3.5 shadow-card">
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="truncate text-sm font-extrabold text-swiggy-ink">{item.name}</h3>
                        <VegBadge vegetarian={item.vegetarian} />
                      </div>
                      <p className="text-[11px] font-semibold text-swiggy-slate">{item.canteen} · ₹{item.price}</p>
                      <p className="mt-1.5 text-[11px] font-bold text-swiggy-charcoal">{item.reason}</p>
                    </div>
                    <div className="mt-3 flex items-center justify-between">
                      <span className="text-xs font-extrabold text-swiggy-orange">{Math.round(item.probability * 100)}% likely</span>
                      <button
                        type="button"
                        onClick={() => handleItemAddClick(item)}
                        className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-1 text-xs font-extrabold text-swiggy-green hover:bg-emerald-100"
                      >
                        ADD
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ) : (
            <p className="mt-7 rounded-xl border border-dashed border-orange-200 bg-orange-50/60 px-4 py-3 text-xs font-semibold text-swiggy-charcoal">
              {nextOrder.orders_needed} more delivered order{nextOrder.orders_needed === 1 ? '' : 's'} and we&apos;ll start predicting what you&apos;ll want next.
            </p>
          )
        )}

        {/* Picked for This Hour / Personalized from Past Deliveries & Reviews */}
        <section className="mt-7 border-b border-slate-200/80 pb-7">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <div className="text-[10px] font-extrabold uppercase tracking-[.16em] text-swiggy-orange">
                {hasPersonalizedRecs ? 'Personalized from your deliveries & reviews' : '28-day IST mealtime forecast'}
              </div>
              <h2 className="font-display text-xl font-extrabold tracking-tight text-swiggy-ink sm:text-2xl">
                {hasPersonalizedRecs ? 'Recommended for you' : 'Picked for this hour'}
              </h2>
            </div>
            <span className="text-xs font-semibold text-swiggy-slate">
              {hasPersonalizedRecs ? 'Based on your past ★ ratings & deliveries' : 'Cached per hour · personalizes as you order & rate'}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {vegSlidebar}
              {nonVegSlidebar}
            </div>
          </div>
          {recsLoading ? (
            <div className="mt-4 grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
              {[1, 2, 3, 4, 5, 6].map((idx) => <div key={idx} className="h-36 animate-pulse rounded-2xl bg-slate-200/70" />)}
            </div>
          ) : visibleRecommendations.length > 0 ? (
            <div className="no-scrollbar mt-4 flex gap-3.5 overflow-x-auto pb-1">
              {visibleRecommendations.map((rec) => (
                <div
                  key={rec.id}
                  className={`flex w-52 shrink-0 flex-col justify-between rounded-2xl border bg-white p-3.5 shadow-card transition hover:-translate-y-0.5 hover:shadow-lift ${
                    rec.personalized ? 'border-orange-200 ring-1 ring-orange-100' : 'border-slate-200/80'
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-1">
                      <span className={`truncate rounded-full px-2 py-0.5 text-[9px] font-extrabold ${
                        rec.personalized ? 'bg-emerald-50 text-swiggy-green' : 'bg-orange-50 uppercase text-swiggy-orange'
                      }`} title={rec.reason ?? ''}>
                        {rec.personalized ? `★ ${rec.reason}` : `↗ ${rec.confidence} · ${rec.predicted_demand}`}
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
                      onClick={() => handleItemAddClick(rec)}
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

        {/* What's on your mind? */}
        <section className="mt-7 border-b border-slate-200/80 pb-7">
          <div className="flex items-center justify-between gap-3">
            <h2 className="font-display text-xl font-extrabold tracking-tight text-swiggy-ink sm:text-2xl">What&apos;s on your mind?</h2>
            <div className="flex items-center gap-2">
              <button type="button" aria-label="Scroll categories left" onClick={() => mindScrollRef.current?.scrollBy({ left: -240, behavior: 'smooth' })} className="grid h-8 w-8 place-items-center rounded-full bg-swiggy-surface text-sm font-extrabold text-swiggy-ink hover:bg-slate-200">←</button>
              <button type="button" aria-label="Scroll categories right" onClick={() => mindScrollRef.current?.scrollBy({ left: 240, behavior: 'smooth' })} className="grid h-8 w-8 place-items-center rounded-full bg-swiggy-surface text-sm font-extrabold text-swiggy-ink hover:bg-slate-200">→</button>
            </div>
          </div>
          <div ref={mindScrollRef} className="no-scrollbar mt-5 flex gap-4 overflow-x-auto pb-1">
            {MIND_CATEGORIES.map((cat) => {
              const selected = categoryFilter === cat.id;
              return (
                <button key={cat.id} type="button" onClick={() => setCategoryFilter(cat.id)} className="group flex shrink-0 flex-col items-center gap-2.5 text-center">
                  <span className={`grid h-24 w-24 place-items-center rounded-full bg-gradient-to-br ${cat.bg} text-4xl shadow-sm transition group-hover:scale-105 ${selected ? 'ring-4 ring-swiggy-orange ring-offset-2' : 'ring-1 ring-black/5'}`}>
                    {cat.emoji}
                  </span>
                  <span className={`text-xs font-extrabold ${selected ? 'text-swiggy-orange' : 'text-swiggy-charcoal'}`}>{cat.label}</span>
                </button>
              );
            })}
          </div>
        </section>

        {/* Swiggy Deals & Campus Coupons */}
        {coupons.length > 0 && (
          <section ref={offersSectionRef} className="mt-7 border-b border-slate-200/80 pb-7">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div>
                <div className="text-[10px] font-extrabold uppercase tracking-[.16em] text-swiggy-orange">
                  Deals &amp; Campus Coupons
                </div>
                <h2 className="font-display text-xl font-extrabold tracking-tight text-swiggy-ink sm:text-2xl">
                  Offers for you
                </h2>
              </div>
              <span className="text-xs font-semibold text-swiggy-slate">
                Tap an offer to apply in your cart · Preorder unlocks strictly above ₹{preorderMinSubtotal}
              </span>
            </div>
            <div className="no-scrollbar mt-4 flex gap-3.5 overflow-x-auto pb-1">
              {coupons.map((offer) => {
                const applied = appliedCouponCode === offer.code;
                const badge = offer.code === 'FEAST50' ? `PREORDER >₹${preorderMinSubtotal}` : offer.free_delivery ? 'FREE DELIVERY' : offer.discount_type === 'PERCENT' ? `${offer.value}% OFF` : `FLAT ₹${offer.value}`;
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
                          {badge}
                        </span>
                        <span className="font-mono text-xs font-extrabold text-swiggy-ink">{offer.code}</span>
                      </div>
                      <h3 className="mt-2.5 text-sm font-extrabold text-swiggy-ink">{offer.title}</h3>
                      <p className="mt-1 text-[11px] text-swiggy-slate">{offer.description}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const next = applied ? null : offer.code;
                        setAppliedCouponCode(next);
                        setCouponInput(next ?? '');
                        setToasts((t) => [
                          {
                            id: `off-${offer.code}-${Date.now()}`,
                            title: applied ? `Removed ${offer.code}` : `Selected ${offer.code}`,
                            message: applied ? 'Coupon removed from cart.' : offer.description,
                            tone: applied ? 'info' : 'success',
                          },
                          ...t.slice(0, 3),
                        ]);
                      }}
                      className={`mt-3 w-full rounded-xl py-2 text-xs font-extrabold transition ${
                        applied
                          ? 'bg-swiggy-green text-white'
                          : 'border border-orange-200 bg-orange-50 text-swiggy-orange hover:bg-orange-100'
                      }`}
                    >
                      {applied ? '✓ Applied' : `Apply ${offer.code}`}
                    </button>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* Top canteen chains on campus */}
        <section className="mt-7 border-b border-slate-200/80 pb-8">
          <h2 className="font-display text-xl font-extrabold tracking-tight text-swiggy-ink sm:text-2xl">Top canteen chains on campus</h2>
          <p className="mt-1 text-xs font-medium text-swiggy-slate">Switch between campus outlets or place concurrent orders across canteens.</p>
          <div className="mt-5 grid gap-5 sm:grid-cols-3">
            {canteens.map((name) => {
              const meta = CANTEEN_META[name] ?? { gradient: 'from-slate-700 to-slate-900', subtitle: 'Fresh specials', offer: 'CAMPUS DELIVERY', tag: name, costForTwo: 140 };
              const info = canteenSummary[name] ?? { count: 0, totalRatings: 100, avgRating: '4.5', minPrep: 3, maxPrep: 8 };
              const active = canteen === name;
              return (
                <button
                  key={name}
                  type="button"
                  onClick={() => {
                    if (canteen !== name) {
                      setCanteen(name);
                      setCartLines({});
                      setAppliedCouponCode(null);
                    }
                  }}
                  className={`group overflow-hidden rounded-2xl bg-white text-left transition duration-200 hover:-translate-y-0.5 ${active ? 'ring-2 ring-swiggy-orange shadow-lift' : 'border border-slate-200/80 shadow-card'}`}
                >
                  <div className={`relative h-32 bg-gradient-to-br ${meta.gradient} p-4 text-white`}>
                    <div className="pointer-events-none absolute inset-0"><CanteenArtwork canteen={name} /></div>
                    <div className="relative flex items-center justify-between">
                      <span className="rounded-lg bg-white/20 px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wider backdrop-blur-sm">{meta.tag}</span>
                      {active && <span className="rounded-full bg-white px-2.5 py-1 text-[10px] font-extrabold text-swiggy-orange">SELECTED</span>}
                    </div>
                    <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/40 to-transparent px-4 pb-3 pt-6">
                      <div className="text-[11px] font-extrabold uppercase tracking-wider text-white">{meta.offer}</div>
                    </div>
                  </div>
                  <div className="p-4">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="font-display text-base font-extrabold text-swiggy-ink">{name}</h3>
                      <span className="inline-flex items-center gap-1 rounded-lg bg-swiggy-green px-2 py-0.5 text-[11px] font-extrabold text-white">★ {info.avgRating}</span>
                    </div>
                    {name === 'MBA Canteen' && (
                      <div className="mt-1 inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-extrabold text-emerald-700 border border-emerald-200">
                        🌿 100% Pure Veg
                      </div>
                    )}
                    <div className="mt-1 text-xs font-bold text-swiggy-charcoal">{info.minPrep}–{info.maxPrep} mins prep · ₹{meta.costForTwo} for two</div>
                    <p className="mt-1 truncate text-xs text-swiggy-slate">{meta.subtitle}</p>
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* Dedicated Canteen Outlet Header + Offers Carousel + Collapsible Category Accordions + Sticky Desktop Cart */}
        <div className="mt-8 grid gap-7 lg:grid-cols-[minmax(0,1fr)_390px]">
          <section>
            {/* Swiggy Dedicated Outlet Header Card */}
            <div className="rounded-3xl border border-slate-200/80 bg-white p-5 shadow-card">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[10px] font-extrabold uppercase tracking-wider text-swiggy-orange">{currentOutletMeta.tag}</span>
                    {isMbaOutlet && (
                      <span className="rounded-full bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 text-[10px] font-extrabold text-emerald-700">
                        🌿 100% Pure Veg Outlet
                      </span>
                    )}
                  </div>
                  <h2 className="font-display text-2xl font-extrabold text-swiggy-ink">{canteen}</h2>
                  <p className="mt-0.5 text-xs font-medium text-swiggy-slate">{currentOutletMeta.subtitle}</p>
                  <div className="mt-2.5 flex flex-wrap items-center gap-3 text-xs font-bold text-swiggy-charcoal">
                    <span>📍 {routeEta ? `${Math.round(routeEta.distance_m)} m (${routeEta.avg_speed_kmh} km/h route)` : outletRoute ? `${Math.round(outletRoute.distance_m)} m away` : 'On campus'}</span>
                    <span>·</span>
                    <span>⏱️ {currentOutletStats.minPrep + Math.ceil(routeEta?.travel_min ?? outletRoute?.eta_min ?? 2) + (routeEta?.canteen_queue_delay_min ?? 0)}–{currentOutletStats.maxPrep + Math.ceil(routeEta?.travel_min ?? outletRoute?.eta_min ?? 4) + (routeEta?.canteen_queue_delay_min ?? 0)} mins Google-Maps ETA</span>
                    <span>·</span>
                    <span>₹{currentOutletMeta.costForTwo} for two</span>
                  </div>
                </div>
                <div className="rounded-2xl border border-slate-200 bg-slate-50 px-4 py-2.5 text-center">
                  <div className="text-sm font-extrabold text-swiggy-green">★ {currentOutletStats.avgRating}</div>
                  <div className="border-t border-slate-200 pt-1 mt-1 text-[10px] font-bold text-swiggy-slate">{currentOutletStats.totalRatings}+ ratings</div>
                </div>
              </div>

              {/* Outlet Offers & Coupons Carousel */}
              {coupons.length > 0 && (
                <div ref={offersSectionRef} className="mt-4 border-t border-slate-100 pt-4">
                  <div className="text-[10px] font-extrabold uppercase tracking-wider text-swiggy-slate">Deals &amp; Coupons (click to apply)</div>
                  <div className="no-scrollbar mt-2 flex gap-2.5 overflow-x-auto pb-1">
                    {coupons.map((c) => {
                      const active = appliedCouponCode === c.code;
                      return (
                        <button
                          key={c.code}
                          type="button"
                          onClick={() => {
                            const next = active ? null : c.code;
                            setAppliedCouponCode(next);
                            setCouponInput(next ?? '');
                            setToasts((t) => [{ id: `cp-${c.code}-${Date.now()}`, title: next ? `Coupon ${c.code} Selected` : 'Coupon Removed', message: c.description, tone: 'info' }, ...t.slice(0, 2)]);
                          }}
                          className={`shrink-0 rounded-2xl border px-3.5 py-2.5 text-left transition ${
                            active ? 'border-swiggy-green bg-emerald-50/70' : 'border-slate-200 bg-slate-50/60 hover:border-orange-200 hover:bg-orange-50/40'
                          }`}
                        >
                          <div className="flex items-center gap-1.5 text-xs font-extrabold text-swiggy-ink">
                            <span className="text-swiggy-orange">🏷️</span>
                            <span>{c.title}</span>
                          </div>
                          <div className="mt-0.5 text-[10px] font-bold uppercase tracking-wider text-swiggy-slate">
                            USE {c.code} {c.min_order > 0 ? `· ABOVE ₹${c.min_order}` : ''}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Outlet Selector Header + Swiggy Veg / Non-Veg Slidebars + Complete Filter Bar */}
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Select campus canteen"
                  value={canteen}
                  onChange={(event) => {
                    setCanteen(event.target.value);
                    setCartLines({});
                    setAppliedCouponCode(null);
                  }}
                  className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-extrabold text-swiggy-ink outline-none focus:border-swiggy-orange"
                >
                  {canteens.map((name) => <option key={name}>{name}</option>)}
                </select>
              </div>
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

            {/* Collapsible Category Accordions with Dish Descriptions & Allergens */}
            {menuLoading && !menu.length ? (
              <div className="mt-5 space-y-3">
                {[1, 2, 3, 4].map((idx) => <div key={idx} className="h-28 animate-pulse rounded-2xl bg-slate-200/70" />)}
              </div>
            ) : (
              <div className="mt-5 space-y-4">
                {categorizedSections.map((sec) => {
                  const collapsed = Boolean(collapsedSections[sec.title]);
                  const secId = `menu-sec-${sec.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
                  return (
                    <section key={sec.title} id={secId} className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-card">
                      <button
                        type="button"
                        onClick={() => setCollapsedSections((prev) => ({ ...prev, [sec.title]: !collapsed }))}
                        className="flex w-full items-center justify-between bg-slate-50/70 px-5 py-3.5 text-left transition hover:bg-slate-100/70"
                      >
                        <h3 className="font-display text-base font-extrabold text-swiggy-ink">
                          {sec.title} ({sec.items.length})
                        </h3>
                        <span className="text-sm font-extrabold text-swiggy-slate">{collapsed ? '▾' : '▴'}</span>
                      </button>

                      {!collapsed && (
                        <div className="divide-y divide-slate-200/80">
                          {sec.items.map((item) => {
                            const qty = quantityForItem(item.id);
                            const hasCustom = (item.variants?.length ?? 0) > 0 || (item.addons?.length ?? 0) > 0;
                            return (
                              <article key={`${sec.title}-${item.id}`} className="flex items-center justify-between gap-4 p-5 transition hover:bg-slate-50/70">
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-2">
                                    <VegBadge vegetarian={item.vegetarian} />
                                    {item.rating >= 4.6 && <span className="text-[11px] font-extrabold text-[#ee9c00]">★ Bestseller</span>}
                                  </div>
                                  <h4 className="mt-1 font-display text-base font-extrabold text-swiggy-ink">{item.name}</h4>
                                  <div className="mt-0.5 text-sm font-extrabold text-swiggy-ink">₹{item.price}</div>
                                  <div className="mt-1 flex flex-wrap items-center gap-2 text-xs font-semibold text-swiggy-slate">
                                    <span className="inline-flex items-center gap-1 font-bold text-swiggy-green">★ {item.rating} ({item.rating_count ?? 24})</span>
                                    <span>·</span>
                                    <span>~{item.prep_minutes ?? 4} mins prep</span>
                                  </div>
                                  {item.description && (
                                    <p className="mt-1.5 line-clamp-2 text-xs text-swiggy-slate">{item.description}</p>
                                  )}
                                  {item.allergens && item.allergens.length > 0 && (
                                    <div className="mt-1.5 flex flex-wrap gap-1">
                                      {item.allergens.map((al) => (
                                        <span key={al} className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-swiggy-slate">
                                          {al}
                                        </span>
                                      ))}
                                    </div>
                                  )}
                                </div>

                                <div className="relative shrink-0 pb-4 text-center">
                                  <FoodArtwork name={item.name} category={item.category} className="h-24 w-28" />
                                  <div className="absolute inset-x-2 bottom-1 flex justify-center">
                                    {qty > 0 ? (
                                      <div className="flex w-24 items-center justify-between rounded-xl border border-emerald-200 bg-white px-2.5 py-1.5 text-sm font-extrabold text-swiggy-green shadow-card">
                                        <button type="button" aria-label={`Remove one ${item.name}`} onClick={() => decrementLastMatchingItem(item.id)} className="px-1 hover:text-emerald-800">−</button>
                                        <span>{qty}</span>
                                        <button type="button" aria-label={`Add one ${item.name}`} onClick={() => handleItemAddClick(item)} className="px-1 hover:text-emerald-800">+</button>
                                      </div>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() => handleItemAddClick(item)}
                                        className="w-24 rounded-xl border border-slate-200 bg-white py-1.5 text-xs font-extrabold uppercase tracking-wider text-swiggy-green shadow-card transition hover:bg-emerald-50"
                                      >
                                        ADD
                                      </button>
                                    )}
                                  </div>
                                  {hasCustom && (
                                    <div className="mt-1 text-[10px] font-semibold text-swiggy-slate">Customisable</div>
                                  )}
                                </div>
                              </article>
                            );
                          })}
                        </div>
                      )}
                    </section>
                  );
                })}
                {!items.length && (
                  <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-xs font-medium text-swiggy-slate">
                    No matching dishes available at {canteen}. Try resetting filters or switching canteen.
                  </div>
                )}
              </div>
            )}
          </section>

          {/* Desktop Right Sticky Cart + Past & Live Orders */}
          <aside className="space-y-5">
            <section className="hidden rounded-2xl border border-slate-200/80 bg-white p-5 shadow-card lg:block">
              <CartPanel {...sharedCartProps} />
            </section>

            {/* Recent Orders Card with Reorder & Invoice Buttons */}
            <section className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-card">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-sm font-extrabold text-swiggy-ink">Past &amp; Live Orders</h2>
                <button type="button" onClick={() => void onRefresh()} className="text-xs font-extrabold text-swiggy-orange hover:underline">
                  Refresh
                </button>
              </div>
              <div className="mt-3 space-y-2.5">
                {orders.map((order) => (
                  <div key={order.id} className="rounded-xl border border-slate-100 bg-slate-50/80 p-3">
                    <button type="button" onClick={() => setTrackerId(order.id)} className="flex w-full items-center justify-between gap-2 text-left">
                      <span className="min-w-0">
                        <span className="block truncate text-xs font-extrabold text-swiggy-ink">#{order.id} · {order.canteen}</span>
                        <span className="mt-0.5 block truncate text-[11px] text-swiggy-slate">
                          {order.destination} · ₹{order.grand_total || order.total}
                          {order.is_preorder && order.preorder_slot ? ` · Preorder (${order.preorder_slot.split(' (')[0]})` : ''}
                        </span>
                      </span>
                      <span className={`shrink-0 rounded-full px-2.5 py-1 text-[9px] font-extrabold ${
                        order.status === 'CANCELLED' ? 'bg-red-100 text-red-700' : order.status === 'DELIVERED' ? 'bg-emerald-100 text-swiggy-green' : 'bg-orange-100 text-swiggy-orange'
                      }`}>
                        {order.status.replaceAll('_', ' ')}
                      </span>
                    </button>
                    <div className="mt-2 flex flex-wrap gap-1.5 border-t border-slate-200/60 pt-2">
                      <button type="button" onClick={() => setTrackerId(order.id)} className="rounded-lg bg-white px-2.5 py-1 text-[10px] font-extrabold text-swiggy-ink border border-slate-200 hover:border-swiggy-orange">
                        Track / Chat
                      </button>
                      <button type="button" onClick={() => setInvoiceOrder(order)} className="rounded-lg bg-white px-2.5 py-1 text-[10px] font-extrabold text-swiggy-charcoal border border-slate-200 hover:bg-slate-100">
                        🧾 Invoice
                      </button>
                      {(order.status === 'DELIVERED' || order.status === 'CANCELLED') && (
                        <button type="button" onClick={() => reorderPastOrder(order)} className="rounded-lg bg-emerald-50 px-2.5 py-1 text-[10px] font-extrabold text-swiggy-green border border-emerald-200 hover:bg-emerald-100">
                          ↻ Reorder
                        </button>
                      )}
                      {order.status === 'DELIVERED' && (
                        (order.review || reviewsByOrderId[order.id]) ? (
                          <span className="rounded-lg bg-amber-50 px-2.5 py-1 text-[10px] font-extrabold text-amber-800 border border-amber-200">
                            ★ {(order.review ?? reviewsByOrderId[order.id]).food_rating} Rated
                          </span>
                        ) : (
                          <button type="button" onClick={() => setTrackerId(order.id)} className="rounded-lg bg-orange-50 px-2.5 py-1 text-[10px] font-extrabold text-swiggy-orange border border-orange-200 hover:bg-orange-100">
                            ★ Rate Delivery
                          </button>
                        )
                      )}
                    </div>
                  </div>
                ))}
                {!orders.length && <p className="py-3 text-xs text-swiggy-slate">Your placed orders will appear here.</p>}
              </div>
            </section>
          </aside>
        </div>

        {/* Live 3D Campus Map & GPS Tracking */}
        <section className="mt-8 rounded-2xl border border-slate-200/80 bg-white p-5 shadow-card">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-[10px] font-extrabold uppercase tracking-[.16em] text-swiggy-orange">Live campus map &amp; GPS tracking</div>
              <h2 className="mt-0.5 font-display text-lg font-extrabold text-swiggy-ink">
                {activeOrder ? `Order #${activeOrder.id}: ${activeOrder.canteen} → ${activeOrder.destination}` : `Route Preview: ${canteen} → ${destination}`}
              </h2>
              <p className="mt-0.5 text-xs font-semibold text-swiggy-slate">
                {activeOrder ? describeOrderTelemetry(activeOrder, activeRider) : 'Only your designated delivery partner is shown once assigned to your order.'}
              </p>
            </div>
            {activeOrder && (
              <div className="flex flex-wrap items-center gap-2">
                {activeOrder.rider_id && (
                  <button
                    type="button"
                    disabled={inCall}
                    onClick={() => startCall(activeOrder.id, activeOrder.rider_name ?? activeOrder.rider_id ?? 'Rider')}
                    className="rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs font-extrabold text-swiggy-ink hover:border-swiggy-orange disabled:opacity-50"
                  >
                    📞 Call Rider
                  </button>
                )}
                <button type="button" onClick={() => setTrackerId(activeOrder.id)} className="rounded-xl bg-swiggy-orange px-4 py-2.5 text-xs font-extrabold text-white shadow-sm hover:bg-[#e64800]">
                  Open Full Order Tracker
                </button>
              </div>
            )}
          </div>
          <LazyCampus3DMap
            token={session.token}
            campus={campus}
            live={live}
            orders={orders}
            focusOrderId={activeOrder?.id}
            onlyRiderId={activeOrder?.rider_id ?? null}
            hideUnassignedRiders={true}
            previewCanteen={activeOrder ? undefined : canteen}
            previewDestination={activeOrder ? undefined : destination}
          />
        </section>

        <div className="mt-8">
          <CampusCalendarWidget
            token={session.token}
            title="Your Order Calendar & Schedule"
            ordersSignal={orders.length}
            onSelectOrder={(ord) => setTrackerId(ord.id)}
          />
        </div>
      </div>

      {/* Floating MENU Quick-Jump Button */}
      {categorizedSections.length > 0 && (
        <div className="fixed bottom-20 right-4 z-30 lg:bottom-6 lg:right-6">
          {menuJumpOpen && (
            <div className="mb-2 w-56 rounded-2xl border border-slate-200 bg-swiggy-ink p-3 text-white shadow-2xl">
              <div className="mb-2 text-[10px] font-extrabold uppercase tracking-wider text-swiggy-orange">Jump to Section</div>
              <div className="space-y-1">
                {categorizedSections.map((sec) => {
                  const secId = `menu-sec-${sec.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
                  return (
                    <button
                      key={sec.title}
                      type="button"
                      onClick={() => {
                        setCollapsedSections((prev) => ({ ...prev, [sec.title]: false }));
                        setMenuJumpOpen(false);
                        document.getElementById(secId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                      }}
                      className="flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-xs font-bold hover:bg-white/10"
                    >
                      <span className="truncate">{sec.title}</span>
                      <span className="text-swiggy-orange">{sec.items.length}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          <button
            type="button"
            onClick={() => setMenuJumpOpen((v) => !v)}
            className="rounded-full bg-swiggy-ink px-5 py-3 text-xs font-extrabold tracking-wider text-white shadow-2xl ring-2 ring-white hover:bg-slate-800"
          >
            🍴 MENU
          </button>
        </div>
      )}

      {/* Swiggy Sticky Bottom Green Cart Bar on Mobile/Tablet */}
      {count > 0 && !cartDrawerOpen && !trackerOrder && !pendingCheckout && (
        <div className="fixed inset-x-0 bottom-0 z-40 border-t border-emerald-600/20 bg-swiggy-green px-4 py-3 text-white shadow-2xl lg:hidden">
          <div className="mx-auto flex max-w-[1280px] items-center justify-between gap-3">
            <div className="text-xs">
              <div className="font-extrabold">
                {count} {count === 1 ? 'Item' : 'Items'} | ₹{effectiveBill.to_pay}
              </div>
              <div className="text-[10px] text-white/90">From {canteen} · Extra charges/savings inside</div>
            </div>
            <button
              type="button"
              onClick={() => setCartDrawerOpen(true)}
              className="rounded-xl bg-white px-4 py-2 text-xs font-extrabold uppercase tracking-wider text-swiggy-green shadow-sm"
            >
              VIEW CART →
            </button>
          </div>
        </div>
      )}

      <LocationModal
        open={locationModalOpen}
        places={destinations}
        destinationCoords={destinationCoords}
        selected={destination}
        savedAddresses={profile?.saved_addresses}
        onSaveAddress={async (payload) => {
          await saveAddressApi(session.token, payload);
          await refreshProfile();
        }}
        onDeleteAddress={async (addrId) => {
          await deleteAddressApi(session.token, addrId);
          await refreshProfile();
        }}
        onSelect={(place, note) => {
          setDestination(place);
          setActiveLocationLabel(place);
          if (note) setDeliveryInstructions(note);
        }}
        onClose={() => setLocationModalOpen(false)}
      />

      {customizingItem && (
        <DishCustomizeModal
          key={customizingItem.id}
          item={customizingItem}
          onAdd={(item, variantLabel, addons) => addLineToCart(item, variantLabel, addons, 1)}
          onClose={() => setCustomizingItem(null)}
        />
      )}

      <CartDrawer open={cartDrawerOpen} onClose={() => setCartDrawerOpen(false)} {...sharedCartProps} />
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
          onOpenInvoice={(ord) => setInvoiceOrder(ord)}
          onOpenSupport={(oid) => {
            setSupportOrderId(oid);
            setSupportModalOpen(true);
          }}
          onReorder={reorderPastOrder}
          onReviewSubmitted={() => {
            void Promise.all([refreshRecommendations(), refreshReviews()]);
          }}
        />
      )}

      <InvoiceModal order={invoiceOrder} onClose={() => setInvoiceOrder(null)} />

      <SupportModal
        open={supportModalOpen}
        token={session.token}
        orders={orders}
        initialOrderId={supportOrderId}
        onClose={() => setSupportModalOpen(false)}
      />

      {pendingCheckout && (
        <UpiPaymentModal
          order={pendingCheckout.order}
          paymentSession={pendingCheckout.paymentSession}
          busy={busy}
          initialApp={selectedUpiOption === 'UPI ID' ? 'Google Pay' : selectedUpiOption}
          initialTab={
            paymentChannel === 'card'
              ? 'card'
              : paymentChannel === 'netbanking'
                ? 'netbanking'
                : selectedUpiOption === 'UPI ID'
                  ? 'vpa'
                  : 'apps'
          }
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
