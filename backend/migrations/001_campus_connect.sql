-- Campus Connect PostgreSQL Schema (compatible with PostgreSQL 15-18, Neon, Supabase)
-- Designed for 1,000 -> 9,000+ concurrent campus users with ACID guarantees.

CREATE TABLE IF NOT EXISTS users (
  credential TEXT PRIMARY KEY,
  email TEXT UNIQUE,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('STUDENT', 'CANTEEN', 'RIDER', 'ADMIN')),
  canteens TEXT[] NOT NULL DEFAULT '{}',
  rider_id TEXT,
  password_hash TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS users_role_idx ON users(role);
CREATE INDEX IF NOT EXISTS users_created_idx ON users(created_at DESC);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_credential TEXT NOT NULL REFERENCES users(credential) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_credential);
CREATE INDEX IF NOT EXISTS sessions_expiry_idx ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS menu_items (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  canteen TEXT NOT NULL,
  price INTEGER NOT NULL CHECK (price > 0),
  category TEXT NOT NULL,
  vegetarian BOOLEAN NOT NULL DEFAULT TRUE,
  rating NUMERIC(2,1) NOT NULL DEFAULT 4.5,
  available BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE INDEX IF NOT EXISTS menu_items_canteen_idx ON menu_items(canteen, available);

CREATE TABLE IF NOT EXISTS riders (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'AVAILABLE'
    CHECK (status IN ('AVAILABLE', 'RIDER_REQUESTED', 'HEADING_TO_CANTEEN', 'AT_CANTEEN', 'FOOD_RECEIVED', 'OUT_FOR_DELIVERY', 'ARRIVED_AT_HOSTEL')),
  order_id TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS riders_status_idx ON riders(status);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  student TEXT NOT NULL REFERENCES users(credential),
  canteen TEXT NOT NULL,
  destination TEXT NOT NULL,
  total INTEGER NOT NULL CHECK (total > 0),
  status TEXT NOT NULL DEFAULT 'PLACED'
    CHECK (status IN (
      'PLACED', 'CANCELLED', 'AVAILABLE_PENDING_PAYMENT',
      'PREPARING_AWAITING_RIDER', 'PREPARING', 'RIDER_AT_CANTEEN',
      'FOOD_RECEIVED', 'OUT_FOR_DELIVERY', 'ARRIVED_AT_HOSTEL', 'DELIVERED'
    )),
  cancel_reason TEXT,
  payment_status TEXT NOT NULL DEFAULT 'UNPAID'
    CHECK (payment_status IN ('UNPAID', 'PENDING_VERIFICATION', 'PAID')),
  paid_to TEXT,
  payment_gateway TEXT,
  payment_method TEXT,
  payment_app TEXT,
  payment_id TEXT,
  payment_utr TEXT,
  payment_note TEXT,
  gateway_order_id TEXT,
  upi_id TEXT,
  payment_mode TEXT CHECK (payment_mode IS NULL OR payment_mode IN ('razorpay', 'direct_upi', 'sandbox')),
  otp TEXT,
  rider_id TEXT REFERENCES riders(id),
  rider_name TEXT,
  rider_status TEXT,
  rider_accepted BOOLEAN NOT NULL DEFAULT FALSE,
  rider_requested_at DOUBLE PRECISION,
  prep_minutes INTEGER NOT NULL DEFAULT 6,
  prep_duration_sec INTEGER NOT NULL DEFAULT 360,
  prep_started_at DOUBLE PRECISION,
  road_distance_m INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Fast active-order lookup per student (concurrent cap enforced in API layer)
CREATE INDEX IF NOT EXISTS orders_active_per_student_idx
  ON orders(student)
  WHERE status NOT IN ('DELIVERED', 'CANCELLED');

-- Prevent UPI UTR replay across orders
CREATE UNIQUE INDEX IF NOT EXISTS orders_unique_utr_idx
  ON orders(payment_utr)
  WHERE payment_utr IS NOT NULL;

-- Ensure active delivery OTPs stay unique
CREATE UNIQUE INDEX IF NOT EXISTS orders_active_otp_idx
  ON orders(otp)
  WHERE otp IS NOT NULL AND status NOT IN ('DELIVERED', 'CANCELLED');

CREATE INDEX IF NOT EXISTS orders_student_created_idx ON orders(student, created_at DESC);
CREATE INDEX IF NOT EXISTS orders_canteen_created_idx ON orders(canteen, created_at DESC);
CREATE INDEX IF NOT EXISTS orders_rider_active_idx ON orders(rider_id, status);
CREATE INDEX IF NOT EXISTS orders_status_idx ON orders(status, created_at DESC);

CREATE TABLE IF NOT EXISTS order_items (
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES menu_items(id),
  name TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 20),
  unit_price INTEGER NOT NULL CHECK (unit_price > 0),
  vegetarian BOOLEAN NOT NULL DEFAULT TRUE,
  PRIMARY KEY (order_id, item_id)
);

CREATE TABLE IF NOT EXISTS payment_events (
  id BIGSERIAL PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  gateway TEXT NOT NULL,
  event_type TEXT NOT NULL,
  gateway_order_id TEXT,
  payment_id TEXT,
  utr TEXT,
  amount_paise INTEGER NOT NULL,
  status TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS payment_events_order_idx ON payment_events(order_id, created_at DESC);
