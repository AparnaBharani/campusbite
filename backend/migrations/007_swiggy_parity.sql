-- Swiggy-parity schema extensions: customisations, coupons, saved addresses, wallet/refunds,
-- concurrent multi-order support, post-delivery reviews, live chat, and support tickets.

ALTER TABLE menu_items
  ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS allergens TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS variants_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS addons_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS rating_count INTEGER NOT NULL DEFAULT 24;

ALTER TABLE order_items
  ADD COLUMN IF NOT EXISTS variant_label TEXT,
  ADD COLUMN IF NOT EXISTS addons_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS item_config_key TEXT NOT NULL DEFAULT '';

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.table_constraints tc
    JOIN information_schema.constraint_column_usage ccu
      ON tc.constraint_name = ccu.constraint_name
    WHERE tc.table_name = 'order_items'
      AND tc.constraint_type = 'PRIMARY KEY'
  ) THEN
    IF (
      SELECT count(*)
      FROM information_schema.key_column_usage kcu
      WHERE kcu.table_name = 'order_items'
        AND kcu.constraint_name = (
          SELECT constraint_name FROM information_schema.table_constraints
          WHERE table_name = 'order_items' AND constraint_type = 'PRIMARY KEY' LIMIT 1
        )
    ) = 2 THEN
      ALTER TABLE order_items DROP CONSTRAINT order_items_pkey;
      ALTER TABLE order_items ADD PRIMARY KEY (order_id, item_id, item_config_key);
    END IF;
  END IF;
END $$;

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS cooking_instructions TEXT,
  ADD COLUMN IF NOT EXISTS delivery_instructions TEXT,
  ADD COLUMN IF NOT EXISTS no_contact_delivery BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS coupon_code TEXT,
  ADD COLUMN IF NOT EXISTS discount_amount INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS packaging_fee INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS gst_amount INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS delivery_fee INTEGER NOT NULL DEFAULT 25,
  ADD COLUMN IF NOT EXISTS rider_tip INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS wallet_used INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS grand_total INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS payment_channel TEXT DEFAULT 'upi',
  ADD COLUMN IF NOT EXISTS refund_status TEXT NOT NULL DEFAULT 'NONE',
  ADD COLUMN IF NOT EXISTS refund_amount INTEGER NOT NULL DEFAULT 0;

-- Replace strict 1-active-order unique index with concurrent multi-order policy (enforced at max 3 in API).
DROP INDEX IF EXISTS orders_one_active_per_student_idx;

-- Allow COD and Wallet payment_mode values alongside Razorpay, Direct UPI, and Sandbox.
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_payment_mode_check;
ALTER TABLE orders ADD CONSTRAINT orders_payment_mode_check
  CHECK (payment_mode IS NULL OR payment_mode IN ('razorpay', 'direct_upi', 'sandbox', 'cod', 'wallet'));

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS wallet_balance INTEGER NOT NULL DEFAULT 150,
  ADD COLUMN IF NOT EXISTS campus_one_member BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS saved_addresses (
  id TEXT PRIMARY KEY,
  student TEXT NOT NULL REFERENCES users(credential) ON DELETE CASCADE,
  label TEXT NOT NULL,
  landmark TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  lat DOUBLE PRECISION,
  lon DOUBLE PRECISION,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS saved_addresses_student_idx ON saved_addresses(student, created_at DESC);

CREATE TABLE IF NOT EXISTS coupons (
  code TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  canteen TEXT,
  discount_type TEXT NOT NULL CHECK (discount_type IN ('PERCENT', 'FLAT', 'FREE_DELIVERY')),
  value INTEGER NOT NULL DEFAULT 0,
  min_order INTEGER NOT NULL DEFAULT 0,
  max_discount INTEGER NOT NULL DEFAULT 0,
  free_delivery BOOLEAN NOT NULL DEFAULT FALSE,
  active BOOLEAN NOT NULL DEFAULT TRUE
);

INSERT INTO coupons (code, title, description, canteen, discount_type, value, min_order, max_discount, free_delivery, active)
VALUES
  ('WELCOME50', '50% OFF up to ₹40', 'Save 50% (max ₹40) on orders above ₹60 across all campus canteens', NULL, 'PERCENT', 50, 60, 40, FALSE, TRUE),
  ('CAMPUSFREE', 'Free Campus Delivery', 'Zero ₹25 delivery fee on orders above ₹45', NULL, 'FREE_DELIVERY', 0, 45, 25, TRUE, TRUE),
  ('AMRITA20', 'Flat ₹20 OFF', 'Instant ₹20 off on orders ₹80 and above', NULL, 'FLAT', 20, 80, 20, FALSE, TRUE),
  ('LATEEXAM15', '15% OFF Evening Study', 'Save 15% up to ₹35 on orders above ₹50', NULL, 'PERCENT', 15, 50, 35, FALSE, TRUE)
ON CONFLICT (code) DO UPDATE SET
  title = EXCLUDED.title,
  description = EXCLUDED.description,
  discount_type = EXCLUDED.discount_type,
  value = EXCLUDED.value,
  min_order = EXCLUDED.min_order,
  max_discount = EXCLUDED.max_discount,
  free_delivery = EXCLUDED.free_delivery,
  active = EXCLUDED.active;

CREATE TABLE IF NOT EXISTS wallet_ledger (
  id BIGSERIAL PRIMARY KEY,
  student TEXT NOT NULL REFERENCES users(credential) ON DELETE CASCADE,
  order_id TEXT REFERENCES orders(id) ON DELETE SET NULL,
  delta INTEGER NOT NULL,
  reason TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS wallet_ledger_student_idx ON wallet_ledger(student, created_at DESC);

CREATE TABLE IF NOT EXISTS order_reviews (
  order_id TEXT PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
  student TEXT NOT NULL REFERENCES users(credential) ON DELETE CASCADE,
  canteen TEXT NOT NULL,
  rider_id TEXT REFERENCES riders(id),
  food_rating INTEGER NOT NULL CHECK (food_rating BETWEEN 1 AND 5),
  rider_rating INTEGER NOT NULL CHECK (rider_rating BETWEEN 1 AND 5),
  tags TEXT[] NOT NULL DEFAULT '{}',
  comment TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS order_reviews_canteen_idx ON order_reviews(canteen, created_at DESC);
CREATE INDEX IF NOT EXISTS order_reviews_rider_idx ON order_reviews(rider_id, created_at DESC);

CREATE TABLE IF NOT EXISTS order_messages (
  id BIGSERIAL PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  sender_role TEXT NOT NULL,
  sender_name TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS order_messages_order_idx ON order_messages(order_id, created_at ASC);

CREATE TABLE IF NOT EXISTS support_tickets (
  id TEXT PRIMARY KEY,
  student TEXT NOT NULL REFERENCES users(credential) ON DELETE CASCADE,
  order_id TEXT REFERENCES orders(id) ON DELETE SET NULL,
  category TEXT NOT NULL,
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'IN_REVIEW', 'RESOLVED')),
  resolution_note TEXT NOT NULL DEFAULT '',
  refund_credited INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS support_tickets_student_idx ON support_tickets(student, created_at DESC);
