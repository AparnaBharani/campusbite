export type Role = 'STUDENT' | 'CANTEEN' | 'RIDER' | 'ADMIN';
export type OrderStatus = 'PLACED' | 'CANCELLED' | 'AVAILABLE_PENDING_PAYMENT' | 'PREPARING_AWAITING_RIDER' | 'PREPARING' | 'RIDER_AT_CANTEEN' | 'FOOD_RECEIVED' | 'OUT_FOR_DELIVERY' | 'ARRIVED_AT_HOSTEL' | 'DELIVERED';
export type CancelReason = 'Food Over' | 'Bad Weather - Cannot Deliver' | 'Delivery Partner Unavailable';

export interface Session { token: string; role: Role; name: string; credential: string; canteens: string[]; rider_id: string | null }
export interface MenuItem { id: number; name: string; canteen: string; price: number; category: string; vegetarian: boolean; rating: number; available: boolean }
export interface OrderItem { item_id: number; name: string; quantity: number; unit_price: number; vegetarian: boolean }
export interface Order {
  id: string; student: string; canteen: string; destination: string; items: OrderItem[]; total: number;
  status: OrderStatus; cancel_reason: CancelReason | null; payment_status: 'UNPAID' | 'PENDING_VERIFICATION' | 'PAID'; paid_to: string | null;
  payment_gateway?: string | null; payment_method?: string | null; payment_app?: string | null;
  payment_id?: string | null; payment_utr?: string | null; payment_note?: string | null;
  gateway_order_id?: string | null; upi_id?: string | null;
  payment_mode?: 'razorpay' | 'direct_upi' | 'sandbox' | null;
  otp?: string; rider_id: string | null; rider_name: string | null; created_at: string; updated_at: string;
  rider_status: string | null; rider_accepted: boolean; rider_requested_at: number | null;
  prep_minutes: number; prep_duration_sec: number; prep_remaining_sec: number; prep_started_at: number | null;
  travel_eta_sec: number; total_eta_min: number; remaining_meters: number; pickup_remaining_meters: number; road_distance_m: number;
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
export interface VerifyPaymentPayload {
  gateway_order_id: string;
  payment_id: string;
  signature: string;
  payment_app?: string;
  upi_id?: string;
}
export interface Rider { id: string; name: string; status: string; position: [number, number]; bearing: number; speed_kmh: number; order_id: string | null; route: [number, number][] }
export interface LiveRoute { order_id: string; rider_id: string; coordinates: [number, number][] }
export interface LiveSnapshot { type: 'live'; timestamp: number; riders: Rider[]; routes: LiveRoute[]; orders: Order[] }
export interface CampusGeoJSON { center: [number, number]; roads: GeoJSON.FeatureCollection; buildings: GeoJSON.FeatureCollection; canteens: Record<string, [number, number]>; destinations: Record<string, [number, number]> }
