-- Migration 0010: Ticket claim ownership tracking for Order & Support tickets

ALTER TABLE tickets ADD COLUMN claimed_by TEXT;
ALTER TABLE tickets ADD COLUMN claimed_at TEXT;

ALTER TABLE support_tickets ADD COLUMN claimed_by TEXT;
ALTER TABLE support_tickets ADD COLUMN claimed_at TEXT;

CREATE INDEX IF NOT EXISTS idx_tickets_claimed_by
  ON tickets (claimed_by, status);

CREATE INDEX IF NOT EXISTS idx_support_tickets_claimed_by
  ON support_tickets (claimed_by, status);
