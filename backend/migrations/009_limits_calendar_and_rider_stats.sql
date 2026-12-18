-- Migration 009: MBA Pure Veg Only, Order Calendar Scheduling, and Persistent Rider Stats

UPDATE menu_items
SET available = FALSE
WHERE canteen = 'MBA Canteen' AND vegetarian = FALSE;

DELETE FROM menu_items
WHERE canteen = 'MBA Canteen'
  AND vegetarian = FALSE
  AND NOT EXISTS (
    SELECT 1 FROM order_items WHERE order_items.item_id = menu_items.id
  );

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS scheduled_date DATE,
  ADD COLUMN IF NOT EXISTS scheduled_for TIMESTAMPTZ;

UPDATE orders
SET delivered_at = updated_at
WHERE status = 'DELIVERED' AND delivered_at IS NULL;

UPDATE orders
SET scheduled_date = (created_at AT TIME ZONE 'Asia/Kolkata')::date
WHERE scheduled_date IS NULL;

CREATE INDEX IF NOT EXISTS orders_rider_delivered_idx
  ON orders(rider_id, delivered_at DESC)
  WHERE status = 'DELIVERED';

CREATE INDEX IF NOT EXISTS orders_scheduled_date_idx
  ON orders(scheduled_date, canteen);
