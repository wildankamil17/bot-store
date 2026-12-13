-- TOKO ACIL — PRD v2.1 Roblox Creator Tools Schema
-- Adds OAuth linked accounts, encrypted OAuth tokens/states, Roblox groups,
-- group categories (with immutable default Uncategorized), payout rule configs,
-- and cached read-only group membership readiness checks.

CREATE TABLE roblox_linked_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  discord_user_id TEXT NOT NULL,
  roblox_user_id TEXT NOT NULL,
  username_snapshot TEXT NOT NULL,
  display_name_snapshot TEXT NOT NULL,
  avatar_url TEXT,
  created_at_roblox TEXT,
  link_method TEXT NOT NULL CHECK (link_method IN ('OAUTH_OIDC', 'ADMIN_VERIFIED')),
  verified_at TEXT NOT NULL,
  unlinked_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX idx_roblox_linked_active_per_discord
  ON roblox_linked_accounts(guild_id, discord_user_id, roblox_user_id)
  WHERE unlinked_at IS NULL;

CREATE UNIQUE INDEX idx_roblox_linked_active_unique_roblox
  ON roblox_linked_accounts(guild_id, roblox_user_id)
  WHERE unlinked_at IS NULL;

CREATE INDEX idx_roblox_linked_discord_active
  ON roblox_linked_accounts(guild_id, discord_user_id, unlinked_at);

CREATE TABLE oauth_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  linked_account_id INTEGER NOT NULL UNIQUE REFERENCES roblox_linked_accounts(id) ON DELETE CASCADE,
  encrypted_access_token TEXT NOT NULL,
  encrypted_refresh_token TEXT,
  scopes TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE oauth_states (
  state TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL,
  discord_user_id TEXT NOT NULL,
  expected_roblox_username TEXT,
  code_verifier_encrypted TEXT NOT NULL,
  scopes TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_oauth_states_user ON oauth_states(guild_id, discord_user_id, expires_at);

CREATE TABLE group_categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (guild_id, name)
);

CREATE INDEX idx_group_categories_guild_order
  ON group_categories(guild_id, sort_order ASC, id ASC);

CREATE TABLE roblox_groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  roblox_group_id TEXT NOT NULL,
  name_snapshot TEXT NOT NULL,
  verification_state TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (
    verification_state IN (
      'VERIFIED_OFFICIAL',
      'UNVERIFIED_OFFICIAL',
      'VERIFIED_MANUAL',
      'UNVERIFIED_MANUAL',
      'UNKNOWN'
    )
  ),
  verification_source TEXT NOT NULL DEFAULT 'UNKNOWN',
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  configured_by TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (guild_id, roblox_group_id)
);

CREATE INDEX idx_roblox_groups_guild_active
  ON roblox_groups(guild_id, active, sort_order ASC, id ASC);

CREATE TABLE category_group_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  group_id INTEGER NOT NULL UNIQUE REFERENCES roblox_groups(id) ON DELETE CASCADE,
  category_id INTEGER NOT NULL REFERENCES group_categories(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_category_group_links_category
  ON category_group_links(guild_id, category_id);

CREATE TABLE payout_rule_configs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  applies_to_group_verification TEXT NOT NULL CHECK (
    applies_to_group_verification IN ('STANDARD', 'VERIFIED')
  ),
  minimum_membership_days INTEGER NOT NULL CHECK (minimum_membership_days >= 0),
  source TEXT NOT NULL,
  verification_status TEXT NOT NULL DEFAULT 'UNVERIFIED' CHECK (
    verification_status IN ('UNVERIFIED', 'VERIFIED')
  ),
  last_verified_at TEXT,
  effective_from TEXT,
  effective_to TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (guild_id, applies_to_group_verification)
);

CREATE TABLE group_membership_checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  roblox_user_id TEXT NOT NULL,
  roblox_group_id TEXT NOT NULL,
  membership_state TEXT NOT NULL CHECK (membership_state IN ('MEMBER', 'NOT_MEMBER', 'UNKNOWN')),
  joined_at_utc TEXT,
  payout_status TEXT NOT NULL CHECK (
    payout_status IN (
      'ELIGIBLE_CONFIRMED',
      'AGE_REQUIREMENT_MET',
      'WAITING',
      'NOT_MEMBER',
      'UNKNOWN',
      'NEEDS_MANUAL_REVIEW'
    )
  ),
  estimated_eligible_at_utc TEXT,
  rule_id INTEGER REFERENCES payout_rule_configs(id) ON DELETE SET NULL,
  source TEXT NOT NULL,
  confidence TEXT NOT NULL CHECK (confidence IN ('AUTHORITATIVE', 'INDICATIVE', 'UNKNOWN')),
  error_code TEXT,
  checked_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  UNIQUE (guild_id, roblox_user_id, roblox_group_id)
);

CREATE INDEX idx_group_membership_checks_lookup
  ON group_membership_checks(guild_id, roblox_user_id, expires_at);
