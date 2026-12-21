import { useEffect, useMemo } from 'react';
import type { BillPreview, CartLine, Coupon, FleetUtilization, ProfileSummary, RouteEtaResponse } from '../types';
import { groupDestinations } from './LocationModal';
import { VegBadge } from './SwiggyBrand';

export type PaymentChannelChoice = 'upi' | 'card' | 'netbanking' | 'wallet' | 'cod';

interface CartPanelProps {
  canteen: string;
  destination: string;
  destinations: string[];
  lines: CartLine[];
  bill: BillPreview;
  coupons: Coupon[];
  couponInput: string;
  couponError: string;
  profile: ProfileSummary | null;
  cookingInstructions: string;
  deliveryInstructions: string;
  noContact: boolean;
  riderTip: number;
  useWallet: boolean;
  paymentChannel: PaymentChannelChoice;
  selectedUpiOption: string;
  customUpiId: string;
  utilization: FleetUtilization | null;
  deliverySlot: string;
  preorderMinSubtotal: number;
  preorderSlots: string[];
  isPreorder: boolean;
  preorderSlot: string;
  activeOrdersCount: number;
  maxConcurrentOrders: number;
  ordersTodayCount?: number;
  dailyOrderLimit?: number;
  scheduledDate: string;
  scheduledTime: string;
  routeEta?: RouteEtaResponse | null;
  busy: boolean;
  onChangeDestination: (dest: string) => void;
  onOpenLocationModal: () => void;
  onChangeDeliverySlot: (slot: string) => void;
  onChangeIsPreorder: (val: boolean) => void;
  onChangePreorderSlot: (slot: string) => void;
  onChangeScheduledDate: (dateStr: string) => void;
  onChangeScheduledTime: (timeStr: string) => void;
  onUpdateLineQty: (key: string, delta: number) => void;
  onChangeCouponInput: (val: string) => void;
  onApplyCoupon: (code: string | null) => void;
  onToggleCampusOne: (active: boolean) => Promise<void>;
  onChangeCookingInstructions: (val: string) => void;
  onChangeDeliveryInstructions: (val: string) => void;
  onChangeNoContact: (val: boolean) => void;
  onChangeRiderTip: (tip: number) => void;
  onChangeUseWallet: (val: boolean) => void;
  onChangePaymentChannel: (ch: PaymentChannelChoice) => void;
  onChangeSelectedUpiOption: (opt: string) => void;
  onChangeCustomUpiId: (val: string) => void;
  onTopupWallet: () => Promise<void>;
  onPlaceOrder: (payNow: boolean) => void;
}

const upiOptions = ['Google Pay', 'PhonePe', 'Paytm', 'UPI ID'];

export function CartPanel(props: CartPanelProps) {
  const {
    canteen, destination, destinations, lines, bill, coupons, couponInput, couponError,
    profile, cookingInstructions, deliveryInstructions, noContact, riderTip, useWallet,
    paymentChannel, selectedUpiOption, customUpiId, utilization, deliverySlot,
    preorderMinSubtotal, preorderSlots, isPreorder, preorderSlot,
    activeOrdersCount, maxConcurrentOrders, ordersTodayCount = 0, dailyOrderLimit = 2,
    scheduledDate, scheduledTime, routeEta, busy,
    onChangeDestination, onOpenLocationModal, onChangeDeliverySlot,
    onChangeIsPreorder, onChangePreorderSlot, onChangeScheduledDate, onChangeScheduledTime, onUpdateLineQty,
    onChangeCouponInput, onApplyCoupon, onToggleCampusOne, onChangeCookingInstructions,
    onChangeDeliveryInstructions, onChangeNoContact, onChangeRiderTip, onChangeUseWallet,
    onChangePaymentChannel, onChangeSelectedUpiOption, onChangeCustomUpiId,
    onTopupWallet, onPlaceOrder,
  } = props;

  const groupedDestinations = useMemo(() => groupDestinations(destinations), [destinations]);
  const totalCount = lines.reduce((sum, l) => sum + l.quantity, 0);
  const preorderUnlocked = bill.subtotal > preorderMinSubtotal;
  const atMaxConcurrent = activeOrdersCount >= maxConcurrentOrders;
  const atDailyLimit = ordersTodayCount >= dailyOrderLimit;
  const walletBalance = profile?.wallet_balance ?? 150;
  const isCampusOne = Boolean(profile?.campus_one_member);
  const todayIst = useMemo(() => {
    try {
      return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    } catch {
      return new Date().toISOString().slice(0, 10);
    }
  }, []);

  const primaryCtaLabel = () => {
    if (busy) return 'Processing order…';
    if (!totalCount) return 'ADD ITEMS TO CHECKOUT';
    if (paymentChannel === 'cod') return `PLACE COD ORDER · ₹${bill.grand_total}`;
    if (paymentChannel === 'wallet' || bill.to_pay === 0) return `PAY ₹${bill.grand_total} VIA WALLET`;
    if (paymentChannel === 'card') return `PAY ₹${bill.to_pay} WITH CARD`;
    if (paymentChannel === 'netbanking') return `PAY ₹${bill.to_pay} VIA NETBANKING`;
    return `PAY ₹${bill.to_pay} WITH ${selectedUpiOption.toUpperCase()}`;
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between border-b border-slate-100 pb-3">
        <div>
          <h2 className="font-display text-base font-extrabold text-swiggy-ink">Your Cart</h2>
          <p className="text-[11px] font-semibold text-swiggy-slate">{canteen}</p>
        </div>
        <div className="flex items-center gap-1.5">
          <span className={`rounded-full px-2.5 py-1 text-[10px] font-extrabold ${
            atDailyLimit ? 'bg-red-100 text-red-700' : 'bg-slate-100 text-swiggy-charcoal'
          }`}>
            {ordersTodayCount}/{dailyOrderLimit} today
          </span>
          <span className="rounded-full bg-orange-50 px-3 py-1 text-[11px] font-extrabold text-swiggy-orange">
            {totalCount} {totalCount === 1 ? 'item' : 'items'}
          </span>
        </div>
      </div>

      {routeEta && (
        <div className="flex items-center justify-between rounded-xl border border-slate-200/80 bg-slate-50 px-3 py-2 text-[11px] font-bold text-swiggy-charcoal">
          <span>🛵 Route: {Math.round(routeEta.distance_m)} m · ~{Math.max(1, Math.round(routeEta.travel_min))}m ride</span>
          {routeEta.canteen_queue_delay_min > 0 && (
            <span className="text-amber-700">+{routeEta.canteen_queue_delay_min}m queue</span>
          )}
        </div>
      )}

      {/* Campus One Membership Card */}
      <div className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-xs ${
        isCampusOne ? 'border-emerald-200 bg-emerald-50/70 text-emerald-950' : 'border-orange-200 bg-orange-50/70 text-swiggy-ink'
      }`}>
        <div className="min-w-0">
          <div className="font-extrabold">
            {isCampusOne ? '✓ Campus One Active' : '★ Campus One Pass'}
          </div>
          <div className="text-[10px] font-medium text-swiggy-slate">
            {isCampusOne ? '₹0 delivery on orders ₹99+' : 'Unlock free delivery above ₹99'}
          </div>
        </div>
        <button
          type="button"
          onClick={() => void onToggleCampusOne(!isCampusOne)}
          className={`shrink-0 rounded-lg px-2.5 py-1 text-[10px] font-extrabold ${
            isCampusOne ? 'bg-white text-emerald-700 border border-emerald-200' : 'bg-swiggy-orange text-white'
          }`}
        >
          {isCampusOne ? 'Active' : 'Activate Free'}
        </button>
      </div>

      {/* Drop-off Selector */}
      <div>
        <div className="flex items-center justify-between text-[10px] font-extrabold uppercase tracking-wider text-swiggy-slate">
          <span>Drop-off ({destinations.length} places)</span>
          <button type="button" onClick={onOpenLocationModal} className="text-swiggy-orange hover:underline">
            GPS / Saved →
          </button>
        </div>
        <select
          aria-label="Drop-off point"
          value={destination}
          onChange={(e) => onChangeDestination(e.target.value)}
          className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-swiggy-ink outline-none focus:border-swiggy-orange"
        >
          {groupedDestinations.map((group) => (
            <optgroup key={group.label} label={group.label}>
              {group.places.map((place) => <option key={place} value={place}>{place}</option>)}
            </optgroup>
          ))}
        </select>
      </div>

      {utilization?.peak_surge_active && (
        <label className="block text-[10px] font-extrabold uppercase tracking-wider text-amber-800">
          Peak-hour delivery slot
          <select
            value={deliverySlot}
            onChange={(e) => onChangeDeliverySlot(e.target.value)}
            className="mt-1 w-full rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-bold normal-case tracking-normal text-amber-950 outline-none"
          >
            {utilization.delivery_slots.map((slot) => (
              <option key={slot.id} value={slot.id}>{slot.label} ({slot.note})</option>
            ))}
          </select>
        </label>
      )}

      {/* Customized Item Lines */}
      {lines.length > 0 && (
        <div className="space-y-2.5 border-t border-slate-100 pt-3">
          {lines.map((line) => (
            <div key={line.key} className="flex items-start justify-between gap-2 text-xs">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <VegBadge vegetarian={line.item.vegetarian} />
                  <span className="truncate font-bold text-swiggy-ink">{line.item.name}</span>
                </div>
                {(line.variant_label || line.addons.length > 0) && (
                  <p className="mt-0.5 pl-4 text-[10px] font-medium text-swiggy-slate">
                    {[line.variant_label, ...line.addons.map((a) => a.name)].filter(Boolean).join(', ')}
                  </p>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <div className="flex items-center rounded-lg border border-emerald-200 bg-white px-1.5 py-0.5 text-[11px] font-extrabold text-swiggy-green">
                  <button type="button" aria-label={`Decrease quantity of ${line.item.name}`} onClick={() => onUpdateLineQty(line.key, -1)} className="px-1">−</button>
                  <span className="px-1">{line.quantity}</span>
                  <button type="button" aria-label={`Increase quantity of ${line.item.name}`} onClick={() => onUpdateLineQty(line.key, 1)} className="px-1">+</button>
                </div>
                <span className="w-11 text-right font-extrabold text-swiggy-ink">₹{line.unit_price * line.quantity}</span>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Coupons & Promos */}
      {lines.length > 0 && (
        <div className="space-y-2 border-t border-slate-100 pt-3">
          <div className="text-[10px] font-extrabold uppercase tracking-wider text-swiggy-slate">Apply Coupon</div>
          <div className="flex gap-1.5">
            <input
              aria-label="Coupon code"
              value={couponInput}
              onChange={(e) => onChangeCouponInput(e.target.value.toUpperCase())}
              placeholder="WELCOME50 / CAMPUSFREE"
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-bold uppercase text-swiggy-ink outline-none focus:border-swiggy-orange focus:bg-white"
            />
            {bill.applied_coupon ? (
              <button
                type="button"
                onClick={() => onApplyCoupon(null)}
                className="shrink-0 rounded-xl border border-red-200 bg-red-50 px-3 text-[11px] font-extrabold text-red-700"
              >
                Remove
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onApplyCoupon(couponInput.trim() || null)}
                className="shrink-0 rounded-xl bg-swiggy-ink px-3.5 text-[11px] font-extrabold text-white hover:bg-slate-800"
              >
                Apply
              </button>
            )}
          </div>
          {coupons.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {coupons.map((c) => {
                const applied = bill.applied_coupon === c.code;
                return (
                  <button
                    key={c.code}
                    type="button"
                    onClick={() => onApplyCoupon(applied ? null : c.code)}
                    className={`rounded-lg border px-2 py-1 text-[10px] font-extrabold transition ${
                      applied ? 'border-swiggy-green bg-emerald-50 text-swiggy-green' : 'border-dashed border-orange-300 bg-orange-50/50 text-swiggy-orange hover:bg-orange-50'
                    }`}
                    title={c.description}
                  >
                    {applied ? `✓ ${c.code}` : c.code}
                  </button>
                );
              })}
            </div>
          )}
          {couponError && <p className="text-[11px] font-bold text-red-600">{couponError}</p>}
        </div>
      )}

      {/* Cooking & Delivery Instructions + Rider Tip */}
      {lines.length > 0 && (
        <div className="space-y-2.5 border-t border-slate-100 pt-3">
          <input
            aria-label="Cooking instructions"
            value={cookingInstructions}
            onChange={(e) => onChangeCookingInstructions(e.target.value)}
            placeholder="Any restaurant request? (e.g. less spicy, no onions)"
            className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-swiggy-ink outline-none focus:border-swiggy-orange focus:bg-white"
          />
          <div>
            <div className="flex flex-wrap gap-1.5 mb-1.5">
              {['Leave at hostel gate', 'Call on arrival', 'Hostel security desk'].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => onChangeDeliveryInstructions(deliveryInstructions === preset ? '' : preset)}
                  className={`rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${
                    deliveryInstructions === preset ? 'border-swiggy-orange bg-orange-50 text-swiggy-orange' : 'border-slate-200 bg-white text-swiggy-charcoal'
                  }`}
                >
                  {preset}
                </button>
              ))}
            </div>
            <label className="flex cursor-pointer items-center gap-2 text-[11px] font-semibold text-swiggy-charcoal">
              <input
                type="checkbox"
                checked={noContact}
                onChange={(e) => onChangeNoContact(e.target.checked)}
                className="accent-swiggy-green"
              />
              <span>No-contact delivery (leave at drop-off)</span>
            </label>
          </div>

          <div>
            <div className="flex items-center justify-between text-[10px] font-extrabold uppercase tracking-wider text-swiggy-slate">
              <span>Tip your rider</span>
              {riderTip > 0 && (
                <button type="button" onClick={() => onChangeRiderTip(0)} className="text-swiggy-orange hover:underline">
                  Clear
                </button>
              )}
            </div>
            <div className="mt-1.5 grid grid-cols-3 gap-1.5">
              {[10, 20, 30].map((amt) => {
                const active = riderTip === amt;
                return (
                  <button
                    key={amt}
                    type="button"
                    onClick={() => onChangeRiderTip(active ? 0 : amt)}
                    className={`rounded-xl border py-1.5 text-xs font-extrabold transition ${
                      active ? 'border-swiggy-orange bg-orange-50 text-swiggy-orange' : 'border-slate-200 bg-white text-swiggy-charcoal hover:bg-slate-50'
                    }`}
                  >
                    ₹{amt} {amt === 20 ? '♥' : ''}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Preorder Schedule (> ₹200) */}
      <div className={`rounded-xl border p-3 ${preorderUnlocked ? 'border-indigo-200 bg-indigo-50/70' : 'border-slate-200 bg-slate-50/80'}`}>
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="text-[11px] font-extrabold text-swiggy-ink">
              Preorder Schedule {preorderUnlocked ? '✓ Unlocked' : `(Orders > ₹${preorderMinSubtotal})`}
            </div>
            <p className="text-[10px] text-swiggy-slate">
              {preorderUnlocked
                ? 'Schedule a campus break window for your bulk order.'
                : `Add ₹${Math.max(1, preorderMinSubtotal + 1 - bill.subtotal)} more in items to unlock preorder.`}
            </p>
          </div>
          <input
            type="checkbox"
            aria-label="Enable preorder for orders above 200 rupees"
            disabled={!preorderUnlocked}
            checked={preorderUnlocked && isPreorder}
            onChange={(e) => onChangeIsPreorder(e.target.checked)}
            className="h-4 w-4 accent-indigo-600 disabled:opacity-40"
          />
        </div>
        {!preorderUnlocked && (
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
            <div
              className="h-full bg-swiggy-orange transition-all"
              style={{ width: `${Math.min(100, Math.round((bill.subtotal / (preorderMinSubtotal + 1)) * 100))}%` }}
            />
          </div>
        )}
        {preorderUnlocked && isPreorder && (
          <select
            aria-label="Preorder delivery slot"
            value={preorderSlot}
            onChange={(e) => onChangePreorderSlot(e.target.value)}
            className="mt-2 w-full rounded-xl border border-indigo-200 bg-white px-3 py-2 text-xs font-bold text-indigo-950 outline-none"
          >
            {preorderSlots.map((slot) => (
              <option key={slot} value={slot}>{slot}</option>
            ))}
          </select>
        )}
        <div className="mt-2.5 grid grid-cols-2 gap-2 border-t border-slate-200/70 pt-2.5">
          <label className="text-[10px] font-bold text-swiggy-slate">
            Calendar Date
            <input
              type="date"
              min={todayIst}
              value={scheduledDate}
              onChange={(e) => onChangeScheduledDate(e.target.value || todayIst)}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-bold text-swiggy-ink outline-none focus:border-swiggy-orange"
            />
          </label>
          <label className="text-[10px] font-bold text-swiggy-slate">
            Preferred Time (optional)
            <input
              type="time"
              value={scheduledTime}
              onChange={(e) => onChangeScheduledTime(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-bold text-swiggy-ink outline-none focus:border-swiggy-orange"
            />
          </label>
        </div>
      </div>

      {/* Swiggy Bill Details */}
      <div className="space-y-1.5 border-t border-dashed border-slate-200 pt-3 text-xs">
        <div className="text-[10px] font-extrabold uppercase tracking-wider text-swiggy-slate">Bill Details</div>
        <div className="flex justify-between text-swiggy-charcoal">
          <span>Item Total</span>
          <span>₹{bill.subtotal}</span>
        </div>
        <div className="flex justify-between text-swiggy-charcoal">
          <span>Packaging Fee</span>
          <span>₹{bill.packaging_fee}</span>
        </div>
        <div className="flex justify-between text-swiggy-charcoal">
          <span>Campus Delivery Fee</span>
          <span>
            {bill.free_delivery_applied ? (
              <><s className="mr-1 text-slate-400">₹25</s><strong className="text-swiggy-green">FREE</strong></>
            ) : `₹${bill.delivery_fee}`}
          </span>
        </div>
        <div className="flex justify-between text-swiggy-charcoal">
          <span>Restaurant GST (5%)</span>
          <span>₹{bill.gst_amount}</span>
        </div>
        {bill.discount_amount > 0 && (
          <div className="flex justify-between font-bold text-swiggy-green">
            <span>Coupon ({bill.applied_coupon})</span>
            <span>−₹{bill.discount_amount}</span>
          </div>
        )}
        {bill.rider_tip > 0 && (
          <div className="flex justify-between text-swiggy-charcoal">
            <span>Delivery Partner Tip</span>
            <span>₹{bill.rider_tip}</span>
          </div>
        )}
        {bill.wallet_used > 0 && (
          <div className="flex justify-between font-bold text-swiggy-green">
            <span>Campus Wallet Used</span>
            <span>−₹{bill.wallet_used}</span>
          </div>
        )}
        <div className="flex justify-between border-t border-slate-200 pt-2 text-sm font-extrabold text-swiggy-ink">
          <span>To Pay</span>
          <span>₹{bill.wallet_used > 0 && bill.to_pay === 0 ? 0 : bill.to_pay}</span>
        </div>
      </div>

      {/* Campus Wallet Toggle */}
      <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
        <label className="flex cursor-pointer items-center gap-2 font-bold text-swiggy-ink">
          <input
            type="checkbox"
            checked={useWallet || paymentChannel === 'wallet'}
            disabled={walletBalance <= 0}
            onChange={(e) => onChangeUseWallet(e.target.checked)}
            className="accent-swiggy-orange"
          />
          <span>Use Campus Wallet (₹{walletBalance})</span>
        </label>
        <button
          type="button"
          onClick={() => void onTopupWallet()}
          className="text-[11px] font-extrabold text-swiggy-orange hover:underline"
        >
          +₹100 Top-up
        </button>
      </div>

      {atDailyLimit ? (
        <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs font-bold text-red-800">
          Daily limit reached: students can place up to {dailyOrderLimit} orders per day ({ordersTodayCount}/{dailyOrderLimit} placed today).
        </div>
      ) : atMaxConcurrent ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-bold text-amber-950">
          Max {maxConcurrentOrders} concurrent active orders reached ({activeOrdersCount} active). Complete or cancel an active order before placing another.
        </div>
      ) : (
        <div className="space-y-2.5">
          <div>
            <div className="text-[10px] font-extrabold uppercase tracking-wider text-swiggy-slate">Payment Method</div>
            <div className="mt-1.5 grid grid-cols-2 gap-1.5">
              {([
                { id: 'upi', label: 'UPI (GPay / PhonePe)' },
                { id: 'card', label: 'Card (Credit / Debit)' },
                { id: 'netbanking', label: 'NetBanking' },
                { id: 'cod', label: 'Cash on Delivery' },
              ] as const).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onChangePaymentChannel(opt.id)}
                  className={`rounded-xl border px-2.5 py-2 text-left text-[11px] font-extrabold transition ${
                    paymentChannel === opt.id ? 'border-swiggy-orange bg-orange-50 text-swiggy-orange' : 'border-slate-200 bg-white text-swiggy-charcoal hover:bg-slate-50'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {paymentChannel === 'upi' && (
              <div className="mt-2 space-y-1.5">
                <div className="grid grid-cols-4 gap-1">
                  {upiOptions.map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      onClick={() => onChangeSelectedUpiOption(opt)}
                      className={`rounded-lg border px-1.5 py-1.5 text-[10px] font-extrabold ${
                        selectedUpiOption === opt ? 'border-swiggy-orange bg-orange-50 text-swiggy-orange' : 'border-slate-200 bg-white text-swiggy-charcoal'
                      }`}
                    >
                      {opt}
                    </button>
                  ))}
                </div>
                {selectedUpiOption === 'UPI ID' && (
                  <input
                    aria-label="Custom UPI ID"
                    value={customUpiId}
                    onChange={(e) => onChangeCustomUpiId(e.target.value)}
                    placeholder="yourname@okicici / @ybl"
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs outline-none focus:border-swiggy-orange"
                  />
                )}
              </div>
            )}
          </div>

          <button
            disabled={!totalCount || busy}
            onClick={() => onPlaceOrder(true)}
            className="w-full rounded-xl bg-swiggy-green py-3.5 text-xs font-extrabold uppercase tracking-wider text-white shadow-sm transition hover:bg-[#158a5e] disabled:cursor-not-allowed disabled:opacity-40"
          >
            {primaryCtaLabel()}
          </button>
          {paymentChannel !== 'cod' && bill.to_pay > 0 && (
            <button
              disabled={!totalCount || busy}
              onClick={() => onPlaceOrder(false)}
              className="w-full rounded-xl border border-slate-200 bg-white py-2 text-[11px] font-bold text-swiggy-charcoal transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Place order first (pay later)
            </button>
          )}
        </div>
      )}
    </div>
  );
}

interface DrawerProps extends CartPanelProps {
  open: boolean;
  onClose: () => void;
}

export default function CartDrawer({ open, onClose, ...panelProps }: DrawerProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-swiggy-ink/55 backdrop-blur-sm"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <section role="dialog" aria-modal="true" aria-label="Cart drawer" className="flex h-full w-full max-w-md flex-col bg-white shadow-2xl">
        <header className="flex items-center justify-between border-b border-slate-100 bg-swiggy-ink px-5 py-4 text-white">
          <div>
            <div className="text-[10px] font-extrabold uppercase tracking-wider text-swiggy-orange">Swiggy Campus Checkout</div>
            <div className="font-display text-base font-extrabold">{panelProps.canteen}</div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close cart drawer"
            className="grid h-8 w-8 place-items-center rounded-full bg-white/10 text-lg text-white hover:bg-white/20"
          >
            ×
          </button>
        </header>
        <div className="flex-1 overflow-y-auto p-5">
          <CartPanel {...panelProps} />
        </div>
      </section>
    </div>
  );
}
