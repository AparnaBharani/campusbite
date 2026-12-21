-- Migration 010: Align PostgreSQL riders table with active 5-rider campus dispatch fleet

DELETE FROM riders
WHERE id NOT IN ('RIDER-01', 'RIDER-02', 'RIDER-03', 'RIDER-04', 'RIDER-05')
  AND NOT EXISTS (SELECT 1 FROM orders WHERE orders.rider_id = riders.id)
  AND NOT EXISTS (SELECT 1 FROM users WHERE users.rider_id = riders.id);

