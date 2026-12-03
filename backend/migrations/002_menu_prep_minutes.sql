-- Add editable prep_minutes and soft-archive flag to menu_items for canteen partner menu management.
ALTER TABLE menu_items
  ADD COLUMN IF NOT EXISTS prep_minutes INTEGER NOT NULL DEFAULT 5;

ALTER TABLE menu_items
  ADD COLUMN IF NOT EXISTS archived BOOLEAN NOT NULL DEFAULT FALSE;
