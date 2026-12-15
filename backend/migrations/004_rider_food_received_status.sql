ALTER TABLE riders
  DROP CONSTRAINT IF EXISTS riders_status_check;

ALTER TABLE riders
  ADD CONSTRAINT riders_status_check
  CHECK (status IN (
    'AVAILABLE',
    'RIDER_REQUESTED',
    'HEADING_TO_CANTEEN',
    'AT_CANTEEN',
    'FOOD_RECEIVED',
    'OUT_FOR_DELIVERY',
    'ARRIVED_AT_HOSTEL'
  ));
