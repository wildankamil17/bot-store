-- TOKO ACIL — PRD v2.1 Phase 4–6 Schema
-- Market intelligence index/snapshots/jobs and versioned response layout templates.
-- Strictly decoupled from TOKO ACIL store catalog and order tables.

CREATE TABLE market_categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  source_api TEXT NOT NULL DEFAULT 'ROBLOX_CATALOG_INDEX',
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  last_synced_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (guild_id, slug)
);

CREATE TABLE market_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  category_slug TEXT NOT NULL,
  item_id TEXT NOT NULL,
  item_type TEXT NOT NULL CHECK (item_type IN ('ASSET', 'GAME_PASS', 'BUNDLE')),
  name TEXT NOT NULL,
  creator_id TEXT NOT NULL,
  creator_name TEXT NOT NULL,
  creator_type TEXT NOT NULL CHECK (creator_type IN ('User', 'Group')),
  price_robux INTEGER CHECK (price_robux IS NULL OR price_robux >= 0),
  favorites_count INTEGER NOT NULL DEFAULT 0 CHECK (favorites_count >= 0),
  observed_rank INTEGER CHECK (observed_rank IS NULL OR observed_rank >= 1),
  thumbnail_url TEXT,
  source_api TEXT NOT NULL,
  item_created_at TEXT,
  observed_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (guild_id, category_slug, item_id)
);

CREATE INDEX idx_market_items_browse
  ON market_items(guild_id, category_slug, favorites_count DESC, price_robux ASC);
CREATE INDEX idx_market_items_creator
  ON market_items(guild_id, creator_type, creator_id, favorites_count DESC);

CREATE TABLE market_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  category_slug TEXT NOT NULL,
  item_id TEXT NOT NULL,
  metric_name TEXT NOT NULL,
  metric_value INTEGER NOT NULL,
  metric_unit TEXT NOT NULL,
  source_api TEXT NOT NULL,
  captured_at TEXT NOT NULL
);

CREATE INDEX idx_market_snapshots_lookup
  ON market_snapshots(guild_id, category_slug, captured_at DESC);

CREATE TABLE market_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  category_slug TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('IDLE', 'RUNNING', 'SUCCEEDED', 'FAILED', 'RATE_LIMITED')),
  cursor TEXT,
  items_synced INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT
);

CREATE INDEX idx_market_jobs_latest
  ON market_jobs(guild_id, category_slug, id DESC);

CREATE TABLE layout_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  layout_key TEXT NOT NULL,
  template_text TEXT NOT NULL,
  active_version INTEGER NOT NULL DEFAULT 1,
  updated_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (guild_id, layout_key)
);

CREATE TABLE layout_template_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  layout_key TEXT NOT NULL,
  version INTEGER NOT NULL,
  template_text TEXT NOT NULL,
  editor_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (guild_id, layout_key, version)
);
