-- Migration 0008: Add live ON/OFF toggle, stock/sold counters, and custom image tracking to custom order panels

ALTER TABLE custom_order_panels ADD COLUMN is_open INTEGER NOT NULL DEFAULT 1 CHECK (is_open IN (0, 1));
ALTER TABLE custom_order_panels ADD COLUMN stock_text TEXT;
ALTER TABLE custom_order_panels ADD COLUMN sold_text TEXT;
ALTER TABLE custom_order_panels ADD COLUMN custom_image_url TEXT;
