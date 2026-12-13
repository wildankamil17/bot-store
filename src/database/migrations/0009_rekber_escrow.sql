-- TOKO ACIL — Rekber / Middleman Two-Party Escrow Tickets Schema

CREATE TABLE rekber_tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rekber_code TEXT NOT NULL UNIQUE,
  guild_id TEXT NOT NULL,
  creator_discord_id TEXT NOT NULL,
  buyer_discord_id TEXT NOT NULL,
  seller_discord_id TEXT NOT NULL,
  middleman_discord_id TEXT,
  item_summary TEXT NOT NULL,
  amount_idr INTEGER NOT NULL CHECK (amount_idr > 0),
  fee_idr INTEGER NOT NULL CHECK (fee_idr >= 0),
  fee_payer TEXT NOT NULL CHECK (fee_payer IN ('BUYER', 'SELLER', 'SPLIT')),
  buyer_confirmed INTEGER NOT NULL DEFAULT 0 CHECK (buyer_confirmed IN (0, 1)),
  seller_confirmed INTEGER NOT NULL DEFAULT 0 CHECK (seller_confirmed IN (0, 1)),
  status TEXT NOT NULL CHECK (status IN ('OPEN', 'FUNDS_HELD', 'COMPLETED', 'CANCELLED')),
  ticket_channel_id TEXT,
  panel_message_id TEXT,
  close_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  closed_at TEXT
);

CREATE INDEX idx_rekber_tickets_guild_status
  ON rekber_tickets(guild_id, status, created_at DESC);

CREATE INDEX idx_rekber_tickets_channel
  ON rekber_tickets(ticket_channel_id);
