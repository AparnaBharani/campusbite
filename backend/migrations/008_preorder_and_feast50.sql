ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS subtotal INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS is_preorder BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS preorder_slot TEXT;

INSERT INTO coupons (code, title, description, canteen, discount_type, value, min_order, max_discount, free_delivery, active)
VALUES
    ('FEAST50', 'Preorder Feast · Flat ₹50 OFF', 'Unlocked on bulk & scheduled preorder baskets strictly above ₹200', NULL, 'FLAT', 50, 201, 50, FALSE, TRUE)
ON CONFLICT (code) DO UPDATE SET
    title = EXCLUDED.title,
    description = EXCLUDED.description,
    discount_type = EXCLUDED.discount_type,
    value = EXCLUDED.value,
    min_order = EXCLUDED.min_order,
    max_discount = EXCLUDED.max_discount,
    free_delivery = EXCLUDED.free_delivery,
    active = EXCLUDED.active;
