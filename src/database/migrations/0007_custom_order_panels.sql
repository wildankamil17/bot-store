-- Migration 0007: Custom copy-paste pricelist panels with buyer popup questions (e.g. Robux / Top-up)

CREATE TABLE IF NOT EXISTS custom_order_panels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  title TEXT NOT NULL,
  slug TEXT NOT NULL,
  pricelist_body TEXT NOT NULL,
  button_label TEXT NOT NULL DEFAULT 'Order Sekarang',
  questions_json TEXT NOT NULL,
  channel_id TEXT,
  message_id TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_custom_order_panels_guild
  ON custom_order_panels (guild_id, id DESC);
