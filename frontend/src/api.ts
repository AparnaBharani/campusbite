import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { length, lineString, nearestPointOnLine, point } from '@turf/turf';
import { createCampusRouter } from './campusRouting';
import type {
  AdminStats, BillPreview, CalendarResponse, CallAction, CallSignal, CampusGeoJSON, CampusLocations, CampusMapData, CostMatrixRow,
  Coupon, DispatchState, FleetUtilization, LiveSnapshot, MenuItem, NextOrderPrediction, OffersResponse, Order, OrderMessage,
  OrderReview, OtpDeliveryTarget, PaymentConfigInfo, PaymentOrderSession, ProfileSummary, RecommendationsResponse,
  RiderLocationMessage, RiderStats, RouteEtaResponse, SavedAddress, SearchResponse, Session, SmtpStatus,
  SubmitUtrPayload, SupportTicket, UserAuthProfile, VerifyPaymentPayload,
} from './types';

const API_BASE = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') ?? '';

export async function api<T>(path: string, token?: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const response = await fetch(`${API_BASE}${path}`, { credentials: 'include', ...init, headers });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    const message = typeof body.detail === 'string' ? body.detail : `Request failed (${response.status})`;
    throw new Error(message);
  }
  return response.json() as Promise<T>;
}

export async function login(credential: string, password?: string): Promise<Session> {
  const result = await api<Omit<Session, 'token'> & { token: string }>('/api/auth/login', undefined, {
    method: 'POST',
    body: JSON.stringify({ credential, ...(password ? { password } : {}) }),
  });
  return result;
}

export async function registerStudent(payload: {
  name: string;
  email: string;
  college_email?: string;
  personal_email?: string;
  username?: string;
  phone?: string;
  password: string;
  code: string;
}): Promise<Session> {
  return api<Session>('/api/auth/register', undefined, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export const getOtpStatus = () => api<SmtpStatus>('/api/auth/otp-status');
export const requestEmailOtp = (email: string, purpose: 'login' | 'signup' | 'reset' = 'login') =>
  api<{ message: string }>('/api/auth/request-otp', undefined, {
    method: 'POST',
    body: JSON.stringify({ email, purpose }),
  });
export const forgotPasswordOtp = (identifier: string, target: OtpDeliveryTarget = 'college') =>
  api<{ message: string }>('/auth/forgot-password', undefined, {
    method: 'POST',
    body: JSON.stringify({ identifier, target }),
  });
export const resetPassword = (payload: { email?: string; identifier?: string; code: string; password: string }) =>
  api<Session>('/api/auth/reset-password', undefined, { method: 'POST', body: JSON.stringify(payload) });
export const resetPasswordByOtp = (payload: { identifier: string; code: string; password: string }) =>
  api<{ message: string }>('/auth/reset-password', undefined, { method: 'POST', body: JSON.stringify(payload) });
export const getAuthProfile = (token: string) => api<UserAuthProfile>('/api/auth/profile', token);
export const updateAuthProfile = (
  token: string,
  payload: { username?: string | null; college_email?: string | null; personal_email?: string | null; phone?: string | null },
) => api<UserAuthProfile>('/api/auth/profile', token, { method: 'PATCH', body: JSON.stringify(payload) });
export const verifyEmailOtpLogin = (email: string, code: string) =>
  api<Session>('/api/auth/verify-otp-login', undefined, {
    method: 'POST',
    body: JSON.stringify({ email, code }),
  });
export const logoutApi = (token?: string) =>
  api<{ message: string }>('/api/auth/logout', token, { method: 'POST', body: '{}' });
export const setAccountPassword = (token: string, password: string, currentPassword?: string) =>
  api<{ message: string }>('/api/auth/set-password', token, {
    method: 'POST',
    body: JSON.stringify({ password, current_password: currentPassword }),
  });
export const searchDishes = (q: string) =>
  api<SearchResponse>(`/api/search?q=${encodeURIComponent(q)}`);
export const getRecommendations = (token: string) =>
  api<RecommendationsResponse>('/api/recommendations', token);
export const getNextOrderPrediction = (token: string) =>
  api<NextOrderPrediction>('/api/predictions/next-order', token);
export const getIceServers = (token: string) =>
  api<{ ice_servers: RTCIceServer[] }>('/api/calls/ice-servers', token);
export const getOffers = (token: string) =>
  api<OffersResponse>('/api/offers', token);

export function useLive(token: string | null, campus: CampusGeoJSON | null) {
  const [snapshot, setSnapshot] = useState<LiveSnapshot | null>(null);
  const [connected, setConnected] = useState(false);
  const [liveError, setLiveError] = useState('');
  const socketRef = useRef<WebSocket | null>(null);
  const channelRef = useRef<BroadcastChannel | null>(null);
  const callSignalRef = useRef<((signal: CallSignal) => void) | null>(null);
  const overridesRef = useRef(new Map<string, { position: [number, number]; source: 'gps' | 'simulation'; updatedAt: number }>());
  const routeCacheRef = useRef(new Map<string, [number, number][] | null>());
  const campusRouter = useMemo(() => campus ? createCampusRouter(campus) : null, [campus]);

  const applyLocation = useCallback((current: LiveSnapshot, message: RiderLocationMessage): LiveSnapshot => {
    const rawPosition: [number, number] = [message.lon, message.lat];
    const activeOrder = current.orders.find((order) => order.id === message.order_id);
    const routeKey = activeOrder ? `${activeOrder.canteen}\u0000${activeOrder.destination}` : '';
    let routeCoordinates = routeKey ? routeCacheRef.current.get(routeKey) : undefined;
    if (routeKey && routeCoordinates === undefined) {
      routeCoordinates = activeOrder && campusRouter
        ? campusRouter(activeOrder.canteen, activeOrder.destination)?.coordinates ?? null
        : null;
      routeCacheRef.current.set(routeKey, routeCoordinates);
      if (routeCacheRef.current.size > 50) routeCacheRef.current.clear();
    }
    routeCoordinates ??= current.routes.find((item) => item.order_id === message.order_id)?.coordinates ?? null;
    const projected = routeCoordinates && routeCoordinates.length >= 2
      ? nearestPointOnLine(lineString(routeCoordinates), point(rawPosition))
      : null;
    const position = projected
      ? projected.geometry.coordinates as [number, number]
      : rawPosition;
    overridesRef.current.set(message.rider_id, { position, source: message.source, updatedAt: Date.now() });
    const remainingKm = routeCoordinates && projected
      ? Math.max(0, length(lineString(routeCoordinates), { units: 'kilometers' }) - projected.properties.location)
      : null;
    const riderSpeed = current.riders.find((r) => r.id === message.rider_id)?.speed_kmh || 18;
    const effectiveSpeed = Math.max(6, riderSpeed);
    return {
      ...current,
      riders: current.riders.map((rider) => rider.id === message.rider_id
        ? { ...rider, position, order_id: message.order_id, location_source: message.source }
        : rider),
      orders: remainingKm === null ? current.orders : current.orders.map((order) => order.id === message.order_id
        ? {
          ...order,
          remaining_meters: Math.round(remainingKm * 1000),
          travel_eta_sec: Math.round((remainingKm / effectiveSpeed) * 3600),
        }
        : order),
    };
  }, [campusRouter]);

  const mergeFreshLocations = useCallback((current: LiveSnapshot): LiveSnapshot => {
    const now = Date.now();
    const riders = current.riders.map((rider) => {
      const override = overridesRef.current.get(rider.id);
      if (!override) return rider;
      if (now - override.updatedAt > 12_000) {
        overridesRef.current.delete(rider.id);
        return rider;
      }
      return { ...rider, position: override.position, location_source: override.source };
    });
    return { ...current, riders };
  }, []);

  const sendLocation = useCallback((message: RiderLocationMessage) => {
    const socket = socketRef.current;
    const channel = channelRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify(message));
    channel?.postMessage(message);
    setSnapshot((current) => current ? applyLocation(current, message) : current);
    setLiveError('');
    return true;
  }, [applyLocation]);

  const sendCallSignal = useCallback((signal: { order_id: string; call_id: string; action: CallAction; payload?: unknown }) => {
    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify({ type: 'call_signal', ...signal }));
    return true;
  }, []);

  useEffect(() => {
    if (!token) {
      setSnapshot(null);
      setConnected(false);
      setLiveError('');
      socketRef.current = null;
      channelRef.current?.close();
      channelRef.current = null;
      overridesRef.current.clear();
      return;
    }
    let socket: WebSocket | null = null;
    let timer = 0;
    let stopped = false;
    const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('campusbite-rider-location-v1');
    channelRef.current = channel;
    if (channel) {
      channel.onmessage = (event: MessageEvent<unknown>) => {
        const message = event.data as Partial<RiderLocationMessage> | null;
        if (
          !message
          || message.type !== 'rider_location'
          || typeof message.rider_id !== 'string'
          || typeof message.order_id !== 'string'
          || typeof message.lat !== 'number'
          || !Number.isFinite(message.lat)
          || typeof message.lon !== 'number'
          || !Number.isFinite(message.lon)
          || (message.source !== 'gps' && message.source !== 'simulation')
        ) return;
        setSnapshot((current) => current ? applyLocation(current, message as RiderLocationMessage) : current);
      };
    }
    const base = API_BASE || window.location.origin;
    const wsBase = import.meta.env.DEV && !API_BASE
      ? `ws://${window.location.hostname}:8000`
      : base.replace(/^http/, 'ws');
    const connect = () => {
      if (stopped) return;
      socket = new WebSocket(`${wsBase}/ws/live?token=${encodeURIComponent(token)}`);
      socketRef.current = socket;
      socket.onopen = () => { setConnected(true); setLiveError(''); };
      socket.onmessage = (event) => {
        try {
          const message = JSON.parse(event.data) as LiveSnapshot | CallSignal | { type: 'location_error'; detail?: string };
          if (message.type === 'live') setSnapshot(mergeFreshLocations(message));
          else if (message.type === 'call_signal') callSignalRef.current?.(message);
          else if (message.type === 'location_error' && message.detail) setLiveError(message.detail);
        } catch { /* Ignore malformed telemetry frames. */ }
      };
      socket.onclose = () => {
        if (socketRef.current === socket) socketRef.current = null;
        setConnected(false);
        if (!stopped) timer = window.setTimeout(connect, 1800);
      };
      socket.onerror = () => socket?.close();
    };
    connect();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      socket?.close();
      channel?.close();
      if (socketRef.current === socket) socketRef.current = null;
      if (channelRef.current === channel) channelRef.current = null;
    };
  }, [token, applyLocation, mergeFreshLocations]);
  return { snapshot, connected, liveError, sendLocation, sendCallSignal, callSignalRef };
}

export const getMenu = (canteen?: string) =>
  api<MenuItem[]>(canteen ? `/api/menu?canteen=${encodeURIComponent(canteen)}` : '/api/menu');
export const createMenuItem = (
  token: string,
  payload: { canteen: string; name: string; price: number; category: string; vegetarian: boolean; prep_minutes: number; available: boolean },
) => api<MenuItem>('/api/menu', token, { method: 'POST', body: JSON.stringify(payload) });
export const updateMenuItem = (
  token: string,
  itemId: number,
  payload: Partial<{ name: string; price: number; category: string; vegetarian: boolean; prep_minutes: number; available: boolean }>,
) => api<MenuItem>(`/api/menu/${itemId}`, token, { method: 'PATCH', body: JSON.stringify(payload) });
export const deleteMenuItem = (token: string, itemId: number) =>
  api<{ deleted: boolean; item: MenuItem }>(`/api/menu/${itemId}`, token, { method: 'DELETE' });
export const bulkMenuAvailability = (token: string, canteen: string, available: boolean) =>
  api<{ canteen: string; available: boolean; updated_count: number }>('/api/menu/bulk-availability', token, {
    method: 'POST',
    body: JSON.stringify({ canteen, available }),
  });
export const getOrders = (token: string) => api<Order[]>('/api/orders', token);
export const getCampusMap = (token: string) => api<CampusMapData>('/api/campus/map', token);
export const getCampusLocations = () => api<CampusLocations>('/api/campus/locations');
export async function getAmritaCampusMap(): Promise<CampusGeoJSON> {
  const response = await fetch('/amrita_campus.geojson');
  if (!response.ok) throw new Error(`Could not load Amrita campus GeoJSON (${response.status})`);
  return response.json() as Promise<CampusGeoJSON>;
}
export const getAdminStats = (token: string) => api<AdminStats>('/api/admin/stats', token);
export const scaleAdminUsers = (token: string, targetCount: number) =>
  api<AdminStats & { added: number }>('/api/admin/scale-users', token, {
    method: 'POST',
    body: JSON.stringify({ target_count: targetCount }),
  });
export const getDispatchUtilization = (token: string) => api<FleetUtilization>('/api/dispatch/utilization', token);
export const getDispatchState = (token: string) => api<DispatchState>('/api/dispatch/state', token);
export const autoAssignDispatch = (token: string, forceJit = false) =>
  api<{ assigned_count: number; assigned_order_ids: string[]; cost_matrix: CostMatrixRow[]; utilization: FleetUtilization }>(
    '/api/dispatch/auto-assign',
    token,
    { method: 'POST', body: JSON.stringify({ force_jit: forceJit }) },
  );
export const manualAssignDispatch = (token: string, orderId: string, riderId: string) =>
  api<Order>('/api/dispatch/manual-assign', token, {
    method: 'POST',
    body: JSON.stringify({ order_id: orderId, rider_id: riderId }),
  });
export const restoreDispatchRider = (token: string, riderId: string) =>
  api<{ status: string; rider_id: string }>(`/api/dispatch/riders/${riderId}/restore`, token, { method: 'POST' });
export const simulateRiderDrop = (token: string, orderId: string, reason = 'Rider breakdown / cancellation') =>
  api<{ dropped_rider_id: string; released_order_ids: string[]; reassigned_order_ids: string[]; cost_matrix: CostMatrixRow[]; order: Order }>(
    `/api/orders/${orderId}/simulate-drop`,
    token,
    { method: 'POST', body: JSON.stringify({ reason }) },
  );
export const simulatePeakBurst = (token: string) =>
  api<{ created_order_ids: string[]; utilization: FleetUtilization }>('/api/dispatch/simulate-burst', token, { method: 'POST' });
export const markOrderReady = (token: string, orderId: string) =>
  api<Order>(`/api/orders/${orderId}/ready`, token, { method: 'POST' });
export const getPaymentConfig = (token: string) => api<PaymentConfigInfo>('/api/payments/config', token);
export const createOrderPayment = (orderId: string, token: string) =>
  api<PaymentOrderSession>(`/api/orders/${orderId}/payment/create`, token, { method: 'POST' });
export const verifyOrderPayment = (orderId: string, token: string, payload: VerifyPaymentPayload) =>
  api<Order>(`/api/orders/${orderId}/payment/verify`, token, { method: 'POST', body: JSON.stringify(payload) });
export const submitOrderUtr = (orderId: string, token: string, payload: SubmitUtrPayload) =>
  api<Order>(`/api/orders/${orderId}/payment/submit-utr`, token, { method: 'POST', body: JSON.stringify(payload) });
export const confirmOrderUtr = (
  orderId: string,
  token: string,
  body: { approved: boolean; prep_minutes?: number; rejection_reason?: string },
) => api<Order>(`/api/orders/${orderId}/payment/confirm-utr`, token, { method: 'POST', body: JSON.stringify(body) });

export const getCoupons = (token: string) => api<Coupon[]>('/api/coupons', token);
export const previewCouponBill = (
  token: string,
  body: {
    canteen: string;
    items: { item_id: number; quantity: number; variant_label?: string; addons?: { name: string; price: number }[] }[];
    coupon_code?: string | null;
    rider_tip?: number;
    use_wallet?: boolean;
  },
) => api<BillPreview>('/api/coupons/preview', token, { method: 'POST', body: JSON.stringify(body) });

export const getProfileSummary = (token: string) => api<ProfileSummary>('/api/profile/summary', token);
export const toggleCampusOne = (token: string, active: boolean) =>
  api<ProfileSummary>('/api/profile/campus-one', token, { method: 'POST', body: JSON.stringify({ active }) });
export const topupWallet = (token: string, amount: number) =>
  api<{ wallet_balance: number }>('/api/profile/wallet/topup', token, { method: 'POST', body: JSON.stringify({ amount }) });

export const saveAddressApi = (
  token: string,
  body: { label: string; landmark: string; note?: string; lat?: number; lon?: number },
) => api<SavedAddress>('/api/addresses', token, { method: 'POST', body: JSON.stringify(body) });
export const deleteAddressApi = (token: string, addrId: string) =>
  api<{ deleted: boolean }>(`/api/addresses/${addrId}`, token, { method: 'DELETE' });

export const payOrderCod = (orderId: string, token: string) =>
  api<Order>(`/api/orders/${orderId}/payment/cod`, token, { method: 'POST' });

export const submitOrderReview = (
  orderId: string,
  token: string,
  body: { food_rating: number; rider_rating: number; tags: string[]; comment: string },
) => api<OrderReview>(`/api/orders/${orderId}/review`, token, { method: 'POST', body: JSON.stringify(body) });
export const listReviewsApi = (token: string, params?: { canteen?: string; rider_id?: string }) => {
  const sp = new URLSearchParams();
  if (params?.canteen) sp.set('canteen', params.canteen);
  if (params?.rider_id) sp.set('rider_id', params.rider_id);
  const qs = sp.toString();
  return api<OrderReview[]>(`/api/reviews${qs ? `?${qs}` : ''}`, token);
};

export const listOrderMessages = (orderId: string, token: string) =>
  api<OrderMessage[]>(`/api/orders/${orderId}/messages`, token);
export const sendOrderMessage = (orderId: string, token: string, body: string) =>
  api<OrderMessage>(`/api/orders/${orderId}/messages`, token, { method: 'POST', body: JSON.stringify({ body }) });

export const listSupportTickets = (token: string) => api<SupportTicket[]>('/api/support/tickets', token);
export const createSupportTicket = (
  token: string,
  body: { order_id?: string | null; category: string; message: string },
) => api<SupportTicket>('/api/support/tickets', token, { method: 'POST', body: JSON.stringify(body) });
export const resolveSupportTicket = (
  token: string,
  ticketId: string,
  body: { status: 'IN_REVIEW' | 'RESOLVED'; resolution_note: string; refund_amount: number },
) => api<SupportTicket>(`/api/support/tickets/${ticketId}/resolve`, token, { method: 'POST', body: JSON.stringify(body) });

export const getCampusRouteEta = (origin: string, destination: string) =>
  api<RouteEtaResponse>(
    `/api/campus/route-eta?origin=${encodeURIComponent(origin)}&destination=${encodeURIComponent(destination)}`,
  );

export const getOrderCalendar = (token: string, date?: string) =>
  api<CalendarResponse>(
    date ? `/api/orders/calendar?date=${encodeURIComponent(date)}` : '/api/orders/calendar',
    token,
  );

export const getMyRiderStats = (token: string, date?: string) =>
  api<RiderStats>(
    date ? `/api/riders/me/stats?date=${encodeURIComponent(date)}` : '/api/riders/me/stats',
    token,
  );

export const getRiderStats = (token: string, riderId: string, date?: string) =>
  api<RiderStats>(
    date
      ? `/api/riders/${encodeURIComponent(riderId)}/stats?date=${encodeURIComponent(date)}`
      : `/api/riders/${encodeURIComponent(riderId)}/stats`,
    token,
  );

export const setupLocalSmtp = (payload: {
  mode: 'gmail' | 'outlook' | 'brevo' | 'mailpit';
  smtp_user?: string;
  smtp_password?: string;
  smtp_from?: string;
  test_recipient?: string;
}) =>
  api<{ message: string; smtp: SmtpStatus }>('/api/auth/setup-smtp', undefined, {
    method: 'POST',
    body: JSON.stringify(payload),
  });

export const markRiderArrivedCanteen = (token: string, orderId: string) =>
  api<Order>(`/api/orders/${orderId}/rider-arrived-canteen`, token, { method: 'POST' });

export const markRiderArrivedDestination = (token: string, orderId: string) =>
  api<Order>(`/api/orders/${orderId}/rider-arrived-destination`, token, { method: 'POST' });
