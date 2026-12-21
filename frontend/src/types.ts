export type Role = 'STUDENT' | 'CANTEEN' | 'RIDER' | 'ADMIN';
export type OrderStatus = 'PLACED' | 'CANCELLED' | 'AVAILABLE_PENDING_PAYMENT' | 'PREPARING_AWAITING_RIDER' | 'PREPARING' | 'RIDER_AT_CANTEEN' | 'FOOD_RECEIVED' | 'OUT_FOR_DELIVERY' | 'ARRIVED_AT_HOSTEL' | 'DELIVERED';
export type CancelReason = 'Food Over' | 'Bad Weather - Cannot Deliver' | 'Delivery Partner Unavailable';

export interface Session { token: string; role: Role; name: string; credential: string; canteens: string[]; rider_id: string | null; has_password?: boolean }
export interface DishVariant { label: string; price_delta: number }
export interface DishAddon { name: string; price: number }
export interface MenuItem {
  id: number; name: string; canteen: string; price: number; category: string; vegetarian: boolean;
  rating: number; available: boolean; prep_minutes?: number;
  description?: string; allergens?: string[]; variants?: DishVariant[]; addons?: DishAddon[]; rating_count?: number;
}
export interface OrderItem {
  item_id: number; name: string; quantity: number; unit_price: number; vegetarian: boolean;
  variant_label?: string | null; addons?: DishAddon[];
}
export interface OffersResponse {
  offers: Coupon[];
  delivery_fee: number;
  preorder_min_subtotal: number;
  preorder_slots: string[];
}
export interface Order {
  id: string; student: string; canteen: string; destination: string; items: OrderItem[];
  subtotal?: number; is_preorder?: boolean; preorder_slot?: string | null;
  total: number;
  grand_total?: number; packaging_fee?: number; gst_amount?: number; delivery_fee?: number;
  discount_amount?: number; rider_tip?: number; wallet_used?: number; coupon_code?: string | null;
  cooking_instructions?: string | null; delivery_instructions?: string | null; no_contact_delivery?: boolean;
  payment_channel?: 'upi' | 'cod' | 'wallet' | 'card' | 'netbanking';
  refund_status?: string; refund_amount?: number;
  status: OrderStatus; cancel_reason: CancelReason | null; payment_status: 'UNPAID' | 'PENDING_VERIFICATION' | 'PAID'; paid_to: string | null;
  canteen_confirmed?: boolean;
  payment_gateway?: string | null; payment_method?: string | null; payment_app?: string | null;
  payment_id?: string | null; payment_utr?: string | null; payment_note?: string | null;
  gateway_order_id?: string | null; upi_id?: string | null;
  payment_mode?: 'razorpay' | 'direct_upi' | 'sandbox' | 'cod' | 'wallet' | null;
  otp?: string; rider_id: string | null; rider_name: string | null; created_at: string; updated_at: string;
  rider_status: string | null; rider_accepted: boolean; rider_requested_at: number | null;
  prep_minutes: number; prep_duration_sec: number; prep_remaining_sec: number; prep_started_at: number | null;
  ready_for_pickup?: boolean; batch_id?: string | null; batch_size?: number; batched_with?: string[];
  delivery_slot?: string | null; jit_state?: string | null; jit_hold_min?: number; estimated_delivery_min?: number;
  travel_eta_sec: number; total_eta_min: number; remaining_meters: number; pickup_remaining_meters: number; road_distance_m: number;
  review?: OrderReview | null;
  delivered_at?: string | null;
  scheduled_date?: string | null;
  scheduled_for?: string | null;
}
export interface PaymentOrderSession {
  mode: 'razorpay' | 'direct_upi' | 'sandbox';
  order_id: string;
  gateway_order_id: string;
  amount: number;
  amount_inr: number;
  currency: string;
  key_id: string | null;
  merchant_name: string;
  description: string;
  upi_uri: string;
  merchant_vpa: string;
  sandbox_payment_id: string | null;
  sandbox_signature: string | null;
}
export interface PaymentConfigInfo {
  mode: 'razorpay' | 'direct_upi' | 'sandbox';
  key_mode: 'test' | 'live' | 'direct_upi' | 'sandbox';
  key_id_configured: boolean;
  merchant_name: string;
  merchant_vpa: string;
  supported_apps: string[];
}
export interface SubmitUtrPayload {
  gateway_order_id: string;
  session_token: string;
  utr: string;
  payment_app: string;
  upi_id?: string;
}
export interface AdminStats {
  backend: string;
  connected: boolean;
  error: string | null;
  total_users: number;
  students: number;
  riders: number;
  total_orders: number;
  active_orders: number;
  paid_orders: number;
  capacity_target: string;
}
export interface DispatchRiderRuntime {
  id: string;
  name: string;
  coord: [number, number];
  active_orders: string[];
  completed_deliveries_today: number;
  daily_cap?: number;
  week_count?: number;
  month_count?: number;
  badges?: RiderBadge[];
  available: boolean;
  unavailable_reason: string | null;
}
export interface CostMatrixRow {
  rider_id: string;
  rider_name: string;
  order_ids: string[];
  canteen: string;
  destinations: string[];
  first_mile_min: number;
  active_order_load: number;
  completed_deliveries_today: number;
  order_wait_min: number;
  batch_bonus: number;
  total_cost: number;
  eligible: boolean;
  chosen: boolean;
  reason: string;
}
export interface DeliverySlot {
  id: string;
  label: string;
  recommended: boolean;
  note: string;
}
export interface FleetUtilization {
  active_orders: number;
  total_riders: number;
  available_riders: number;
  max_batch_capacity: number;
  total_capacity: number;
  utilization_pct: number;
  surge_threshold_pct: number;
  peak_surge_active: boolean;
  delivery_slots: DeliverySlot[];
}
export interface DispatchEvent {
  id: string;
  timestamp: string;
  ts_epoch: number;
  type: string;
  order_id: string | null;
  rider_id: string | null;
  message: string;
  metadata: Record<string, unknown>;
}
export interface JitInfo {
  order_id: string;
  remaining_prep_min: number;
  min_first_mile_min: number;
  last_mile_min: number;
  jit_hold_min: number;
  ready_for_dispatch: boolean;
  jit_badge: string;
  estimated_delivery_min: number;
}
export interface DispatchState {
  riders: DispatchRiderRuntime[];
  daily_cap?: number;
  weights: {
    w1_first_mile: number;
    w2_active_load: number;
    w3_fatigue: number;
    w4_wait_time: number;
  };
  orders_jit: Record<string, JitInfo>;
  cost_matrix: CostMatrixRow[];
  utilization: FleetUtilization;
  event_log: DispatchEvent[];
}
export interface VerifyPaymentPayload {
  gateway_order_id: string;
  payment_id: string;
  signature: string;
  payment_app?: string;
  upi_id?: string;
}
export interface Rider {
  id: string;
  name: string;
  status: string;
  position: [number, number];
  bearing: number;
  speed_kmh: number;
  order_id: string | null;
  route: [number, number][];
  location_source?: 'simulator' | 'gps' | 'simulation';
  purpose?: string;
  remaining_meters?: number;
  eta_sec?: number;
}
export interface LiveRoute { order_id: string; rider_id: string; coordinates: [number, number][] }
export interface LiveSnapshot { type: 'live'; timestamp: number; riders: Rider[]; routes: LiveRoute[]; orders: Order[]; menu?: MenuItem[] }
export interface SmtpStatus {
  configured: boolean;
  host: string | null;
  port: number | null;
  from_address: string | null;
  is_local_catcher: boolean;
  allow_local_catcher: boolean;
  has_placeholder?: boolean;
  demo_student_enabled?: boolean;
  allowed_student_domains: string[];
  enforce_staff_passwords?: boolean;
}
export interface CampusLocations {
  canteens: string[]; destinations: string[];
  canteen_coords?: Record<string, [number, number]>;
  destination_coords?: Record<string, [number, number]>;
}
export interface Coupon {
  code: string; title: string; description: string; canteen: string | null;
  discount_type: 'PERCENT' | 'FLAT' | 'FREE_DELIVERY'; value: number; min_order: number;
  max_discount: number; free_delivery: boolean; active: boolean;
}
export interface BillPreview {
  subtotal: number; packaging_fee: number; delivery_fee: number; gst_amount: number;
  rider_tip: number; discount_amount: number; grand_total: number; wallet_used: number;
  to_pay: number; applied_coupon: string | null; free_delivery_applied: boolean;
  coupon_error: string | null; wallet_balance?: number; campus_one_member?: boolean;
}
export interface SavedAddress {
  id: string; student: string; label: string; landmark: string; note: string;
  lat: number | null; lon: number | null; created_at: string;
}
export interface WalletLedgerEntry { id: number; order_id: string | null; delta: number; reason: string; created_at: string }
export interface ProfileSummary {
  wallet_balance: number;
  campus_one_member: boolean;
  wallet_ledger: WalletLedgerEntry[];
  saved_addresses: SavedAddress[];
  orders_today_count?: number;
  daily_order_limit?: number;
  orders_remaining_today?: number;
  rider_stats?: RiderStats;
}
export interface RouteEtaResponse {
  origin: string;
  destination: string;
  distance_m: number;
  travel_sec: number;
  travel_min: number;
  avg_speed_kmh: number;
  canteen_queue_count: number;
  canteen_queue_delay_min: number;
}
export interface RiderBadge {
  id: string;
  title: string;
  description: string;
  target: number;
  current: number;
  unlocked: boolean;
  motivation: string;
}
export interface RiderDeliveryHistoryItem {
  order_id: string;
  canteen: string;
  destination: string;
  student: string;
  grand_total: number;
  rider_tip: number;
  items_summary: string;
  delivered_at: string;
  created_at: string;
  delivered_date: string;
  scheduled_date?: string | null;
}
export interface RiderStats {
  rider_id: string;
  rider_name: string;
  today_date: string;
  selected_date: string;
  today_count: number;
  selected_date_count: number;
  daily_cap: number;
  remaining_today: number;
  active_count: number;
  week_count: number;
  month_count: number;
  lifetime_count: number;
  badges: RiderBadge[];
  history: RiderDeliveryHistoryItem[];
}
export interface CalendarDayBucket {
  total: number;
  preorder: number;
  delivered: number;
  cancelled: number;
  active: number;
}
export interface CalendarResponse {
  selected_date: string;
  today_date: string;
  counts_by_date: Record<string, CalendarDayBucket>;
  orders: Order[];
}
export type OtpDeliveryTarget = 'college' | 'personal' | 'both';
export interface UserAuthProfile {
  credential: string;
  username: string;
  name: string;
  role: Role;
  college_email: string | null;
  personal_email: string | null;
  phone: string | null;
}

export interface OrderReview {
  order_id: string; student: string; canteen: string; rider_id: string | null;
  food_rating: number; rider_rating: number; tags: string[]; comment: string; created_at: string;
}
export interface OrderMessage {
  id: number; order_id: string; sender_role: string; sender_name: string; body: string; created_at: string;
}
export interface SupportTicket {
  id: string; student: string; order_id: string | null; category: string; message: string;
  status: 'OPEN' | 'IN_REVIEW' | 'RESOLVED'; resolution_note: string; refund_credited: number;
  created_at: string; updated_at: string;
}
export interface CartLine {
  key: string; item: MenuItem; quantity: number;
  variant_label?: string; addons: DishAddon[]; unit_price: number;
}
export interface SearchDishResult extends MenuItem { search_score: number; matched_by: 'exact-name' | 'semantic-hybrid'; intent_match?: string }
export interface SearchResponse { query: string; mode: string; items: SearchDishResult[] }
export interface RecommendationItem extends MenuItem {
  predicted_demand: number;
  confidence: 'high' | 'medium' | 'early';
  personalized?: boolean;
  reason?: string;
  past_rating?: number | null;
  past_orders_count?: number;
}
export interface RecommendationsResponse {
  generated_at: string;
  model: string;
  signals_used?: { delivered_orders: number; reviews: number };
  items: RecommendationItem[];
}
export interface NextOrderPrediction {
  ready: boolean;
  orders_seen: number;
  orders_needed: number;
  trained_on: number;
  items: (MenuItem & { probability: number; reason: string })[];
}
export type CallAction = 'invite' | 'accept' | 'reject' | 'busy' | 'end' | 'offer' | 'answer' | 'ice';
export interface CallSignal {
  type: 'call_signal';
  order_id: string;
  call_id: string;
  action: CallAction | 'unavailable' | 'handled';
  from_name?: string;
  detail?: string;
  payload?: unknown;
}
export type CampusGeoJSON = GeoJSON.FeatureCollection<GeoJSON.Geometry, Record<string, unknown>>;
export interface CampusMapData { center: [number, number]; roads: GeoJSON.FeatureCollection; buildings: GeoJSON.FeatureCollection; canteens: Record<string, [number, number]>; destinations: Record<string, [number, number]> }
export interface CampusRoute { coordinates: [number, number][]; distance_m: number; eta_min: number }
export interface RiderLocationMessage { type: 'rider_location'; rider_id: string; order_id: string; lat: number; lon: number; source: 'gps' | 'simulation' }
