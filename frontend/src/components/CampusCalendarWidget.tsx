import { useCallback, useEffect, useMemo, useState } from 'react';
import { getOrderCalendar } from '../api';
import type { CalendarResponse, Order } from '../types';

interface Props {
  token: string;
  title?: string;
  ordersSignal?: number;
  onSelectOrder?: (order: Order) => void;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function toYmd(year: number, monthIndex: number, day: number): string {
  return `${year}-${pad2(monthIndex + 1)}-${pad2(day)}`;
}

function getTodayIstStr(): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

export default function CampusCalendarWidget({
  token,
  title = 'Order Calendar & Schedule',
  ordersSignal = 0,
  onSelectOrder,
}: Props) {
  const initialToday = useMemo(() => getTodayIstStr(), []);
  const [selectedDate, setSelectedDate] = useState<string>(initialToday);
  const [viewMonth, setViewMonth] = useState<{ year: number; month: number }>(() => {
    const [y, m] = initialToday.split('-').map(Number);
    return { year: y || 2026, month: (m || 1) - 1 };
  });
  const [calendarData, setCalendarData] = useState<CalendarResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const loadCalendar = useCallback(async (dateStr: string) => {
    setLoading(true);
    setError('');
    try {
      const res = await getOrderCalendar(token, dateStr);
      setCalendarData(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to load calendar orders');
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadCalendar(selectedDate);
  }, [loadCalendar, selectedDate, ordersSignal]);

  const { year, month } = viewMonth;
  const firstDay = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const monthLabel = new Date(year, month, 1).toLocaleDateString('en-IN', {
    month: 'long',
    year: 'numeric',
  });
  const todayStr = calendarData?.today_date ?? initialToday;
  const countsByDate = calendarData?.counts_by_date ?? {};
  const dayOrders = calendarData?.orders ?? [];

  const cells: (number | null)[] = [];
  for (let i = 0; i < firstDay; i += 1) cells.push(null);
  for (let d = 1; d <= daysInMonth; d += 1) cells.push(d);

  const shiftMonth = (delta: number) => {
    const dt = new Date(year, month + delta, 1);
    setViewMonth({ year: dt.getFullYear(), month: dt.getMonth() });
  };

  const jumpToToday = () => {
    const [y, m] = todayStr.split('-').map(Number);
    setViewMonth({ year: y, month: m - 1 });
    setSelectedDate(todayStr);
  };

  return (
    <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-card">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-[11px] font-extrabold uppercase tracking-[.16em] text-swiggy-orange">
            Persistent Campus Schedule
          </div>
          <h3 className="font-display text-lg font-extrabold text-swiggy-ink">{title}</h3>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => shiftMonth(-1)}
            className="rounded-xl border border-slate-200 px-2.5 py-1.5 text-xs font-extrabold text-swiggy-ink hover:border-swiggy-orange"
            aria-label="Previous month"
          >
            ←
          </button>
          <span className="min-w-[125px] text-center text-xs font-extrabold text-swiggy-ink">
            {monthLabel}
          </span>
          <button
            type="button"
            onClick={() => shiftMonth(1)}
            className="rounded-xl border border-slate-200 px-2.5 py-1.5 text-xs font-extrabold text-swiggy-ink hover:border-swiggy-orange"
            aria-label="Next month"
          >
            →
          </button>
          <button
            type="button"
            onClick={jumpToToday}
            className="rounded-xl bg-orange-50 px-3 py-1.5 text-xs font-extrabold text-swiggy-orange hover:bg-orange-100"
          >
            Today
          </button>
        </div>
      </div>

      <div className="mt-4 grid gap-5 lg:grid-cols-[1.05fr_1fr]">
        <div>
          <div className="grid grid-cols-7 gap-1 text-center text-[10px] font-extrabold uppercase tracking-wider text-swiggy-slate">
            {WEEKDAYS.map((day) => (
              <div key={day} className="py-1">{day}</div>
            ))}
          </div>
          <div className="mt-1 grid grid-cols-7 gap-1">
            {cells.map((dayNum, idx) => {
              if (dayNum === null) {
                return <div key={`empty-${idx}`} className="h-12 rounded-xl bg-slate-50/40" />;
              }
              const ymd = toYmd(year, month, dayNum);
              const bucket = countsByDate[ymd];
              const isSelected = ymd === selectedDate;
              const isToday = ymd === todayStr;
              return (
                <button
                  key={ymd}
                  type="button"
                  onClick={() => setSelectedDate(ymd)}
                  className={`flex h-12 flex-col items-center justify-between rounded-xl border p-1.5 text-xs transition ${
                    isSelected
                      ? 'border-swiggy-orange bg-swiggy-orange text-white shadow-sm'
                      : isToday
                        ? 'border-emerald-400 bg-emerald-50/70 text-swiggy-ink'
                        : 'border-slate-100 bg-slate-50/70 text-swiggy-ink hover:border-orange-300 hover:bg-orange-50/40'
                  }`}
                >
                  <span className="font-extrabold leading-none">{dayNum}</span>
                  {bucket && bucket.total > 0 ? (
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[9px] font-extrabold leading-none ${
                        isSelected
                          ? 'bg-white text-swiggy-orange'
                          : bucket.active > 0
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-emerald-100 text-emerald-800'
                      }`}
                    >
                      {bucket.total}
                    </span>
                  ) : (
                    <span className="h-3" />
                  )}
                </button>
              );
            })}
          </div>
          <div className="mt-2.5 flex flex-wrap items-center gap-3 text-[11px] font-semibold text-swiggy-slate">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-emerald-400" /> Today
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-amber-400" /> Active / Preorder
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-swiggy-orange" /> Selected
            </span>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-100 bg-slate-50/80 p-4">
          <div className="flex items-center justify-between gap-2 border-b border-slate-200 pb-2.5">
            <div>
              <div className="text-[10px] font-extrabold uppercase tracking-wider text-swiggy-slate">
                Orders on {selectedDate}
              </div>
              <div className="text-sm font-extrabold text-swiggy-ink">
                {dayOrders.length} {dayOrders.length === 1 ? 'order' : 'orders'}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void loadCalendar(selectedDate)}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-bold text-swiggy-ink hover:border-swiggy-orange"
            >
              Refresh
            </button>
          </div>

          {loading ? (
            <div className="py-8 text-center text-xs font-semibold text-swiggy-slate">Loading schedule…</div>
          ) : error ? (
            <div className="py-6 text-center text-xs font-bold text-red-600">{error}</div>
          ) : dayOrders.length === 0 ? (
            <div className="py-8 text-center text-xs font-semibold text-swiggy-slate">
              No orders recorded or scheduled for {selectedDate}.
            </div>
          ) : (
            <div className="mt-3 max-h-64 space-y-2 overflow-y-auto pr-1">
              {dayOrders.map((order) => (
                <div
                  key={order.id}
                  onClick={() => onSelectOrder?.(order)}
                  className={`rounded-xl border border-slate-200 bg-white p-3 text-xs ${
                    onSelectOrder ? 'cursor-pointer hover:border-swiggy-orange' : ''
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-extrabold text-swiggy-ink">
                      #{order.id} · {order.canteen}
                    </span>
                    <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-extrabold text-swiggy-charcoal">
                      {order.status.replace(/_/g, ' ')}
                    </span>
                  </div>
                  <div className="mt-1 text-[11px] font-semibold text-swiggy-slate">
                    To: {order.destination} · ₹{order.grand_total ?? order.total}
                    {order.is_preorder && order.preorder_slot ? ` · ${order.preorder_slot}` : ''}
                    {order.rider_name ? ` · Rider: ${order.rider_name}` : ''}
                  </div>
                  <div className="mt-1 text-[10px] text-swiggy-slate">
                    {order.items.map((i) => `${i.quantity}x ${i.name}`).join(', ')}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
