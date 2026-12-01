import { useEffect, useState } from 'react';
import type { AdminStats, CampusGeoJSON, LiveSnapshot, MenuItem, Order, PaymentConfigInfo, PaymentOrderSession, Session, SubmitUtrPayload, VerifyPaymentPayload } from './types';

const API_BASE = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') ?? '';

export async function api<T>(path: string, token?: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const response = await fetch(`${API_BASE}${path}`, { ...init, headers });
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
  credential: string;
  name: string;
  email: string;
  password: string;
}): Promise<Session> {
  return api<Session>('/api/auth/register', undefined, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function useLive(token: string | null) {
  const [snapshot, setSnapshot] = useState<LiveSnapshot | null>(null);
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    if (!token) { setSnapshot(null); setConnected(false); return; }
    let socket: WebSocket | null = null;
    let timer = 0;
    let stopped = false;
    const base = API_BASE || window.location.origin;
    const wsBase = base.replace(/^http/, 'ws');
    const connect = () => {
      if (stopped) return;
      socket = new WebSocket(`${wsBase}/ws/live?token=${encodeURIComponent(token)}`);
      socket.onopen = () => setConnected(true);
      socket.onmessage = (event) => {
        try { setSnapshot(JSON.parse(event.data) as LiveSnapshot); } catch { /* Ignore malformed telemetry frames. */ }
      };
      socket.onclose = () => { setConnected(false); if (!stopped) timer = window.setTimeout(connect, 1800); };
      socket.onerror = () => socket?.close();
    };
    connect();
    return () => { stopped = true; window.clearTimeout(timer); socket?.close(); };
  }, [token]);
  return { snapshot, connected };
}

export const getMenu = () => api<MenuItem[]>('/api/menu');
export const getOrders = (token: string) => api<Order[]>('/api/orders', token);
export const getCampusMap = (token: string) => api<CampusGeoJSON>('/api/campus/map', token);
export const getAdminStats = (token: string) => api<AdminStats>('/api/admin/stats', token);
export const scaleAdminUsers = (token: string, targetCount: number) =>
  api<AdminStats & { added: number }>('/api/admin/scale-users', token, {
    method: 'POST',
    body: JSON.stringify({ target_count: targetCount }),
  });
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
