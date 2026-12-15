-- Add 28-day demand history table for Swiggy-style hourly campus recommendations.
CREATE TABLE IF NOT EXISTS demand_history (
  id BIGSERIAL PRIMARY KEY,
  menu_item_id INTEGER NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  occurred_at TIMESTAMPTZ NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  source TEXT NOT NULL DEFAULT 'seed'
);
CREATE INDEX IF NOT EXISTS demand_history_time_idx ON demand_history(occurred_at, menu_item_id);

-- Seed 28-day campus mealtime demand history once so recommendations work out of the box.
INSERT INTO demand_history (menu_item_id, occurred_at, quantity, source)
SELECT
  item.id,
  day.hour_bucket,
  (1 + ((item.id * 7 + EXTRACT(DOW FROM day.hour_bucket AT TIME ZONE 'Asia/Kolkata')::int) % 4)),
  'seed'
FROM menu_items AS item
CROSS JOIN LATERAL generate_series(
  date_trunc('hour', now()) - INTERVAL '28 days',
  date_trunc('hour', now()) - INTERVAL '1 hour',
  INTERVAL '1 hour'
) AS day(hour_bucket)
WHERE EXTRACT(HOUR FROM day.hour_bucket AT TIME ZONE 'Asia/Kolkata')::int BETWEEN
  CASE WHEN item.category IN ('Drinks', 'Snacks') THEN 14 ELSE 11 END
  AND CASE WHEN item.category IN ('Drinks', 'Snacks') THEN 20 ELSE 14 END
  AND NOT EXISTS (SELECT 1 FROM demand_history WHERE source = 'seed' LIMIT 1);
