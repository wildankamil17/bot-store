-- Migration 0005: Track published storefront panels for automatic live refresh

CREATE TABLE IF NOT EXISTS storefront_panels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  panel_type TEXT NOT NULL CHECK (
    panel_type IN ('ORDER', 'PRICELIST', 'STATUS', 'PAYMENT', 'TOP_SPENDERS', 'SUPPORT')
  ),
  category_id INTEGER,
  channel_id TEXT NOT NULL,
  message_id TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_storefront_panels_guild_type
  ON storefront_panels (guild_id, panel_type, id DESC);
