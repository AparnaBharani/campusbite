-- Offers, >200 INR Preorder scheduling, and post-delivery food & rider reviews.

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS subtotal INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS discount_amount INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS coupon_code TEXT,
  ADD COLUMN IF NOT EXISTS is_preorder BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS preorder_slot TEXT;

CREATE TABLE IF NOT EXISTS delivery_reviews (
  order_id TEXT PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
  student TEXT NOT NULL REFERENCES users(credential),
  canteen TEXT NOT NULL,
  rider_id TEXT,
  food_rating INTEGER NOT NULL CHECK (food_rating BETWEEN 1 AND 5),
  delivery_rating INTEGER NOT NULL CHECK (delivery_rating BETWEEN 1 AND 5),
  tags TEXT[] NOT NULL DEFAULT '{}',
  comment TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS delivery_reviews_student_idx
  ON delivery_reviews(student, created_at DESC);

CREATE INDEX IF NOT EXISTS delivery_reviews_canteen_idx
  ON delivery_reviews(canteen, created_at DESC);
