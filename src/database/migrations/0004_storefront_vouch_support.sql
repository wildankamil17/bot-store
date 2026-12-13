-- Migration 0004: Storefront panels, Support Tickets, Vouches, and Auto DM Vouch tracking

ALTER TABLE guild_settings ADD COLUMN vouch_channel_id TEXT;
ALTER TABLE guild_settings ADD COLUMN status_channel_id TEXT;
ALTER TABLE guild_settings ADD COLUMN promo_channel_id TEXT;
ALTER TABLE guild_settings ADD COLUMN support_category_id TEXT;
ALTER TABLE guild_settings ADD COLUMN store_group_id TEXT;
ALTER TABLE guild_settings ADD COLUMN operational_hours_text TEXT;
ALTER TABLE guild_settings ADD COLUMN logo_url TEXT;
ALTER TABLE guild_settings ADD COLUMN banner_url TEXT;
ALTER TABLE guild_settings ADD COLUMN store_is_open INTEGER NOT NULL DEFAULT 1 CHECK (store_is_open IN (0, 1));

ALTER TABLE orders ADD COLUMN vouch_prompt_sent_at TEXT;

CREATE TABLE IF NOT EXISTS support_tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_code TEXT NOT NULL UNIQUE,
  guild_id TEXT NOT NULL,
  customer_discord_id TEXT NOT NULL,
  channel_id TEXT NOT NULL UNIQUE,
  topic TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED')),
  opened_at TEXT NOT NULL,
  closed_at TEXT,
  closed_by TEXT
);

CREATE INDEX IF NOT EXISTS idx_support_tickets_guild_status
  ON support_tickets (guild_id, status, opened_at DESC);

CREATE INDEX IF NOT EXISTS idx_support_tickets_customer_status
  ON support_tickets (guild_id, customer_discord_id, status);

CREATE TABLE IF NOT EXISTS vouches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  review_number INTEGER NOT NULL,
  guild_id TEXT NOT NULL,
  order_id INTEGER NOT NULL UNIQUE REFERENCES orders(id) ON DELETE RESTRICT,
  customer_discord_id TEXT NOT NULL,
  staff_discord_id TEXT,
  product_snapshot TEXT NOT NULL,
  amount_idr INTEGER NOT NULL CHECK (amount_idr >= 0),
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment TEXT NOT NULL,
  message_id TEXT,
  channel_id TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (guild_id, review_number)
);

CREATE INDEX IF NOT EXISTS idx_vouches_guild_created
  ON vouches (guild_id, created_at DESC, id DESC);
