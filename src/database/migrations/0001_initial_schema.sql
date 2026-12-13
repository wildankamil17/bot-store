-- TOKO ACIL — Initial SQLite Schema (PRD v1.0 Section 11)
-- All monetary amounts are stored as integer IDR.
-- All timestamps are stored as UTC ISO-8601 strings.

CREATE TABLE guild_settings (
  guild_id TEXT PRIMARY KEY,
  shop_channel_id TEXT,
  order_channel_id TEXT,
  log_channel_id TEXT,
  ticket_category_id TEXT,
  staff_role_id TEXT,
  admin_role_id TEXT,
  owner_role_id TEXT,
  payment_expiry_minutes INTEGER NOT NULL DEFAULT 30 CHECK (payment_expiry_minutes > 0),
  brand_color_hex TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  image_url TEXT,
  price INTEGER NOT NULL CHECK (price >= 0),
  currency TEXT NOT NULL DEFAULT 'IDR' CHECK (currency = 'IDR'),
  delivery_mode TEXT NOT NULL CHECK (delivery_mode IN ('AUTO', 'MANUAL')),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  stock_policy TEXT NOT NULL DEFAULT 'TRACKED' CHECK (stock_policy IN ('TRACKED', 'UNLIMITED')),
  allow_quantity INTEGER NOT NULL DEFAULT 0 CHECK (allow_quantity IN (0, 1)),
  requires_roblox_check INTEGER NOT NULL DEFAULT 0 CHECK (requires_roblox_check IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE TABLE product_variants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  price_override INTEGER CHECK (price_override IS NULL OR price_override >= 0),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (product_id, name)
);

CREATE TABLE payment_methods (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL CHECK (type IN ('QRIS', 'BANK_TRANSFER', 'EWALLET')),
  label TEXT NOT NULL,
  instructions TEXT NOT NULL DEFAULT '',
  destination_name TEXT NOT NULL,
  destination_value TEXT NOT NULL,
  qr_image_url TEXT,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_code TEXT NOT NULL UNIQUE,
  guild_id TEXT NOT NULL,
  customer_discord_id TEXT NOT NULL,
  roblox_user_id TEXT,
  product_id INTEGER REFERENCES products(id) ON DELETE RESTRICT,
  variant_id INTEGER REFERENCES product_variants(id) ON DELETE RESTRICT,
  product_snapshot TEXT NOT NULL,
  variant_snapshot TEXT,
  quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity >= 1),
  unit_price INTEGER NOT NULL CHECK (unit_price >= 0),
  total_price INTEGER NOT NULL CHECK (total_price >= 0),
  currency TEXT NOT NULL DEFAULT 'IDR' CHECK (currency = 'IDR'),
  delivery_mode TEXT NOT NULL CHECK (delivery_mode IN ('AUTO', 'MANUAL')),
  status TEXT NOT NULL CHECK (
    status IN (
      'PENDING_PAYMENT',
      'PAYMENT_SUBMITTED',
      'PAYMENT_REJECTED',
      'PAID',
      'PAID_NEEDS_STOCK',
      'PROCESSING',
      'DELIVERED',
      'COMPLETED',
      'CANCELLED',
      'EXPIRED',
      'REFUND_REQUESTED',
      'REFUNDED'
    )
  ),
  payment_method_id INTEGER REFERENCES payment_methods(id) ON DELETE RESTRICT,
  ticket_channel_id TEXT,
  ticket_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (
    ticket_status IN ('PENDING', 'OPEN', 'TICKET_CREATION_FAILED', 'CLOSED')
  ),
  idempotency_key TEXT UNIQUE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE inventory_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  variant_id INTEGER REFERENCES product_variants(id) ON DELETE RESTRICT,
  encrypted_payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'AVAILABLE' CHECK (
    status IN ('AVAILABLE', 'ALLOCATED', 'DELIVERED', 'VOID')
  ),
  allocated_order_id INTEGER REFERENCES orders(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  delivered_at TEXT,
  CHECK (
    (status = 'AVAILABLE' AND allocated_order_id IS NULL)
    OR (status IN ('ALLOCATED', 'DELIVERED') AND allocated_order_id IS NOT NULL)
    OR (status = 'VOID')
  )
);

CREATE TABLE payment_submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  submitted_by TEXT NOT NULL,
  message_id TEXT NOT NULL,
  attachment_url TEXT NOT NULL,
  amount_claimed INTEGER CHECK (amount_claimed IS NULL OR amount_claimed >= 0),
  note TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  reviewed_by TEXT,
  reviewed_at TEXT,
  rejection_reason TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE order_status_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  from_status TEXT,
  to_status TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  reason TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  delivery_mode TEXT NOT NULL CHECK (delivery_mode IN ('AUTO', 'MANUAL')),
  delivered_by TEXT NOT NULL,
  inventory_item_id INTEGER REFERENCES inventory_items(id) ON DELETE RESTRICT,
  delivery_reference TEXT,
  note TEXT,
  delivered_at TEXT NOT NULL
);

CREATE TABLE refunds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  requested_by TEXT NOT NULL,
  reviewed_by TEXT,
  status TEXT NOT NULL DEFAULT 'REQUESTED' CHECK (
    status IN ('REQUESTED', 'APPROVED', 'REJECTED', 'REFUNDED')
  ),
  amount INTEGER NOT NULL CHECK (amount >= 0),
  method TEXT,
  external_reference TEXT,
  reason TEXT NOT NULL,
  processed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL UNIQUE REFERENCES orders(id) ON DELETE RESTRICT,
  channel_id TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (
    status IN ('OPEN', 'CREATION_FAILED', 'LOCKED', 'CLOSED')
  ),
  opened_at TEXT NOT NULL,
  closed_at TEXT,
  closed_by TEXT
);

CREATE TABLE audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE roblox_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  discord_user_id TEXT NOT NULL,
  roblox_user_id TEXT NOT NULL,
  roblox_username_snapshot TEXT NOT NULL,
  created_at_roblox TEXT,
  last_checked_at TEXT NOT NULL,
  verification_source TEXT NOT NULL,
  UNIQUE (discord_user_id, roblox_user_id)
);

-- Indexes for frequent queries and data integrity guards
CREATE INDEX idx_categories_active_sort ON categories(active, sort_order);

CREATE INDEX idx_products_category_active ON products(category_id, active, deleted_at);
CREATE INDEX idx_products_delivery_mode ON products(delivery_mode);

CREATE INDEX idx_product_variants_product_active ON product_variants(product_id, active);

CREATE INDEX idx_payment_methods_active_sort ON payment_methods(active, sort_order);

CREATE INDEX idx_orders_customer_created ON orders(customer_discord_id, created_at DESC);
CREATE INDEX idx_orders_status_created ON orders(status, created_at DESC);
CREATE INDEX idx_orders_guild_status ON orders(guild_id, status);
CREATE INDEX idx_orders_product_id ON orders(product_id);
CREATE INDEX idx_orders_created_at ON orders(created_at DESC);

CREATE INDEX idx_inventory_available_lookup
  ON inventory_items(product_id, variant_id, status, id);
CREATE INDEX idx_inventory_allocated_order ON inventory_items(allocated_order_id);

CREATE INDEX idx_payment_submissions_order_created
  ON payment_submissions(order_id, created_at DESC);
CREATE UNIQUE INDEX idx_payment_submissions_single_approved
  ON payment_submissions(order_id)
  WHERE status = 'APPROVED';

CREATE INDEX idx_order_status_history_order_created
  ON order_status_history(order_id, created_at ASC);

CREATE INDEX idx_deliveries_order_id ON deliveries(order_id);
CREATE UNIQUE INDEX idx_deliveries_unique_inventory_item
  ON deliveries(inventory_item_id)
  WHERE inventory_item_id IS NOT NULL;

CREATE INDEX idx_refunds_order_id ON refunds(order_id);
CREATE UNIQUE INDEX idx_refunds_single_completed
  ON refunds(order_id)
  WHERE status = 'REFUNDED';

CREATE INDEX idx_tickets_status ON tickets(status);

CREATE INDEX idx_audit_logs_entity ON audit_logs(entity_type, entity_id, created_at DESC);
CREATE INDEX idx_audit_logs_actor_created ON audit_logs(actor_id, created_at DESC);

CREATE INDEX idx_roblox_accounts_discord ON roblox_accounts(discord_user_id);
CREATE INDEX idx_roblox_accounts_roblox_id ON roblox_accounts(roblox_user_id);
