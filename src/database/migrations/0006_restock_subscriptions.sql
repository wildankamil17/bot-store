-- Migration 0006: Restock alert subscriptions for out-of-stock products & variants

CREATE TABLE IF NOT EXISTS restock_subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  user_discord_id TEXT NOT NULL,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  variant_id INTEGER REFERENCES product_variants(id) ON DELETE CASCADE,
  variant_key INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  notified_at TEXT,
  UNIQUE (guild_id, user_discord_id, product_id, variant_key)
);

CREATE INDEX IF NOT EXISTS idx_restock_subs_pending
  ON restock_subscriptions (guild_id, product_id, variant_key, notified_at);
