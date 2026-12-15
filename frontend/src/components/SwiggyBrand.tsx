import type { Order, Rider } from '../types';

export function SwiggyPinLogo({ className = 'h-7 w-7' }: { className?: string }) {
  return (
    <svg viewBox="0 0 36 44" fill="none" aria-hidden="true" className={className}>
      <path
        d="M18 2C9.163 2 2 9.163 2 18c0 10.65 14.08 23.13 14.68 23.66a2 2 0 0 0 2.64 0C19.92 41.13 34 28.65 34 18 34 9.163 26.837 2 18 2Z"
        fill="currentColor"
      />
      <path
        d="M13 15.5c0-2.76 2.24-5 5-5s5 2.24 5 5c0 1.98-1.15 3.69-2.82 4.5l2.32 6.5h-9l2.32-6.5A4.99 4.99 0 0 1 13 15.5Z"
        fill="#FFFFFF"
      />
    </svg>
  );
}

export function VegBadge({ vegetarian }: { vegetarian: boolean }) {
  return (
    <span
      title={vegetarian ? 'Vegetarian' : 'Non-Vegetarian'}
      className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border-[1.5px] bg-white ${
        vegetarian ? 'border-[#1ba672]' : 'border-[#e43b4f]'
      }`}
    >
      {vegetarian ? (
        <span className="h-2 w-2 rounded-full bg-[#1ba672]" />
      ) : (
        <span
          aria-hidden="true"
          className="h-0 w-0 border-x-[4px] border-b-[7px] border-x-transparent border-b-[#e43b4f]"
        />
      )}
    </span>
  );
}

export function formatDurationSec(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s === 0) return 'Arriving now';
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem === 0 ? `${m} min` : `${m}m ${rem}s`;
}

export function formatPrepClock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

export function describeOrderTelemetry(order: Order, liveRider?: Rider | null): string {
  const speed = Math.round(liveRider?.speed_kmh ?? 0);
  const riderName = liveRider?.name ?? order.rider_name ?? 'Rider';

  if (order.status === 'DELIVERED') {
    return `Delivered to ${order.destination}`;
  }
  if (order.status === 'ARRIVED_AT_HOSTEL') {
    return `${riderName} arrived at ${order.destination} · 0 km/h · Share OTP ${order.otp ?? ''}`.trim();
  }
  if (order.status === 'OUT_FOR_DELIVERY') {
    return `${riderName} · ${speed} km/h · ${order.remaining_meters.toLocaleString()} m to ${order.destination} · ETA ${formatDurationSec(order.travel_eta_sec)}`;
  }
  if (order.status === 'FOOD_RECEIVED') {
    return `${riderName} picked up order at ${order.canteen} · Starting ride (${order.road_distance_m.toLocaleString()} m)`;
  }
  if (order.status === 'RIDER_AT_CANTEEN') {
    return `${riderName} at ${order.canteen} · 0 km/h · Kitchen prep ${formatPrepClock(order.prep_remaining_sec)}`;
  }
  if (order.status === 'PREPARING_AWAITING_RIDER') {
    if (order.rider_accepted) {
      return `${riderName} heading to ${order.canteen} · ${speed} km/h · ${order.pickup_remaining_meters.toLocaleString()} m to pickup (Drop leg: ${order.road_distance_m.toLocaleString()} m)`;
    }
    return `Awaiting ${riderName} acceptance · Kitchen prep ${formatPrepClock(order.prep_remaining_sec)}`;
  }
  if (order.status === 'PREPARING') {
    return `${order.jit_state ?? 'Kitchen preparing'} · Prep ${formatPrepClock(order.prep_remaining_sec)}`;
  }
  return `Order ${order.status.replaceAll('_', ' ').toLowerCase()}`;
}
