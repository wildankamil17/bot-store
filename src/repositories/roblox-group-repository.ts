import type { DatabaseSync } from 'node:sqlite';

export type RobloxGroupVerificationState =
  'VERIFIED_OFFICIAL' | 'UNVERIFIED_OFFICIAL' | 'VERIFIED_MANUAL' | 'UNVERIFIED_MANUAL' | 'UNKNOWN';

export type PayoutRuleVerificationTarget = 'STANDARD' | 'VERIFIED';

export type GroupMembershipState = 'MEMBER' | 'NOT_MEMBER' | 'UNKNOWN';

export type GroupPayoutStatus =
  | 'ELIGIBLE_CONFIRMED'
  | 'AGE_REQUIREMENT_MET'
  | 'WAITING'
  | 'NOT_MEMBER'
  | 'UNKNOWN'
  | 'NEEDS_MANUAL_REVIEW';

export type MembershipConfidence = 'AUTHORITATIVE' | 'INDICATIVE' | 'UNKNOWN';

export interface RobloxGroupRecord {
  id: number;
  guildId: string;
  robloxGroupId: string;
  nameSnapshot: string;
  verificationState: RobloxGroupVerificationState;
  verificationSource: string;
  active: boolean;
  configuredBy: string;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface PayoutRuleConfigRecord {
  id: number;
  guildId: string;
  appliesToGroupVerification: PayoutRuleVerificationTarget;
  minimumMembershipDays: number;
  source: string;
  verificationStatus: 'UNVERIFIED' | 'VERIFIED';
  lastVerifiedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface GroupMembershipCheckRecord {
  id: number;
  guildId: string;
  robloxUserId: string;
  robloxGroupId: string;
  membershipState: GroupMembershipState;
  joinedAtUtc: string | null;
  payoutStatus: GroupPayoutStatus;
  estimatedEligibleAtUtc: string | null;
  ruleId: number | null;
  source: string;
  confidence: MembershipConfidence;
  errorCode: string | null;
  checkedAt: string;
  expiresAt: string;
}

interface RobloxGroupRow {
  id: number;
  guild_id: string;
  roblox_group_id: string;
  name_snapshot: string;
  verification_state: RobloxGroupVerificationState;
  verification_source: string;
  active: number;
  configured_by: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

interface PayoutRuleConfigRow {
  id: number;
  guild_id: string;
  applies_to_group_verification: PayoutRuleVerificationTarget;
  minimum_membership_days: number;
  source: string;
  verification_status: 'UNVERIFIED' | 'VERIFIED';
  last_verified_at: string | null;
  created_at: string;
  updated_at: string;
}

interface GroupMembershipCheckRow {
  id: number;
  guild_id: string;
  roblox_user_id: string;
  roblox_group_id: string;
  membership_state: GroupMembershipState;
  joined_at_utc: string | null;
  payout_status: GroupPayoutStatus;
  estimated_eligible_at_utc: string | null;
  rule_id: number | null;
  source: string;
  confidence: MembershipConfidence;
  error_code: string | null;
  checked_at: string;
  expires_at: string;
}

function mapGroup(row: RobloxGroupRow): RobloxGroupRecord {
  return {
    id: row.id,
    guildId: row.guild_id,
    robloxGroupId: row.roblox_group_id,
    nameSnapshot: row.name_snapshot,
    verificationState: row.verification_state,
    verificationSource: row.verification_source,
    active: row.active === 1,
    configuredBy: row.configured_by,
    sortOrder: row.sort_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapRule(row: PayoutRuleConfigRow): PayoutRuleConfigRecord {
  return {
    id: row.id,
    guildId: row.guild_id,
    appliesToGroupVerification: row.applies_to_group_verification,
    minimumMembershipDays: row.minimum_membership_days,
    source: row.source,
    verificationStatus: row.verification_status,
    lastVerifiedAt: row.last_verified_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapCheck(row: GroupMembershipCheckRow): GroupMembershipCheckRecord {
  return {
    id: row.id,
    guildId: row.guild_id,
    robloxUserId: row.roblox_user_id,
    robloxGroupId: row.roblox_group_id,
    membershipState: row.membership_state,
    joinedAtUtc: row.joined_at_utc,
    payoutStatus: row.payout_status,
    estimatedEligibleAtUtc: row.estimated_eligible_at_utc,
    ruleId: row.rule_id,
    source: row.source,
    confidence: row.confidence,
    errorCode: row.error_code,
    checkedAt: row.checked_at,
    expiresAt: row.expires_at,
  };
}

export class RobloxGroupRepository {
  private readonly db: DatabaseSync;

  public constructor(db: DatabaseSync) {
    this.db = db;
  }

  public listGroups(guildId: string, options: { activeOnly?: boolean } = {}): RobloxGroupRecord[] {
    const activeOnly = options.activeOnly ?? true;
    const sql = activeOnly
      ? `SELECT * FROM roblox_groups WHERE guild_id = ? AND active = 1 ORDER BY sort_order ASC, id ASC`
      : `SELECT * FROM roblox_groups WHERE guild_id = ? ORDER BY active DESC, sort_order ASC, id ASC`;

    const rows = this.db.prepare(sql).all(guildId) as unknown as RobloxGroupRow[];
    return rows.map(mapGroup);
  }

  public findGroupByRobloxId(guildId: string, robloxGroupId: string): RobloxGroupRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM roblox_groups WHERE guild_id = ? AND roblox_group_id = ?`)
      .get(guildId, robloxGroupId) as unknown as RobloxGroupRow | undefined;
    return row ? mapGroup(row) : null;
  }

  public upsertGroup(params: {
    guildId: string;
    robloxGroupId: string;
    nameSnapshot: string;
    verificationState: RobloxGroupVerificationState;
    verificationSource: string;
    configuredBy: string;
    sortOrder?: number;
    active?: boolean;
  }): RobloxGroupRecord {
    const now = new Date().toISOString();
    const sortOrder = params.sortOrder ?? 0;
    const active = params.active === false ? 0 : 1;

    this.db
      .prepare(
        `INSERT INTO roblox_groups (
          guild_id, roblox_group_id, name_snapshot, verification_state,
          verification_source, active, configured_by, sort_order, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(guild_id, roblox_group_id) DO UPDATE SET
          name_snapshot = excluded.name_snapshot,
          verification_state = excluded.verification_state,
          verification_source = excluded.verification_source,
          active = excluded.active,
          configured_by = excluded.configured_by,
          sort_order = excluded.sort_order,
          updated_at = excluded.updated_at`,
      )
      .run(
        params.guildId,
        params.robloxGroupId,
        params.nameSnapshot,
        params.verificationState,
        params.verificationSource,
        active,
        params.configuredBy,
        sortOrder,
        now,
        now,
      );

    const record = this.findGroupByRobloxId(params.guildId, params.robloxGroupId);
    if (!record) {
      throw new Error(`Failed to read upserted roblox group ${params.robloxGroupId}`);
    }
    return record;
  }

  public removeGroup(guildId: string, robloxGroupId: string): boolean {
    const result = this.db
      .prepare(`DELETE FROM roblox_groups WHERE guild_id = ? AND roblox_group_id = ?`)
      .run(guildId, robloxGroupId);
    this.clearChecksForGroup(guildId, robloxGroupId);
    return Number(result.changes) > 0;
  }

  public getPayoutRule(
    guildId: string,
    target: PayoutRuleVerificationTarget = 'STANDARD',
  ): PayoutRuleConfigRecord | null {
    const row = this.db
      .prepare(
        `SELECT * FROM payout_rule_configs
         WHERE guild_id = ? AND applies_to_group_verification = ?`,
      )
      .get(guildId, target) as unknown as PayoutRuleConfigRow | undefined;
    return row ? mapRule(row) : null;
  }

  public upsertPayoutRule(params: {
    guildId: string;
    appliesToGroupVerification?: PayoutRuleVerificationTarget;
    minimumMembershipDays: number;
    source: string;
    verificationStatus?: 'UNVERIFIED' | 'VERIFIED';
  }): PayoutRuleConfigRecord {
    const now = new Date().toISOString();
    const target = params.appliesToGroupVerification ?? 'STANDARD';
    const verificationStatus = params.verificationStatus ?? 'VERIFIED';

    this.db
      .prepare(
        `INSERT INTO payout_rule_configs (
          guild_id, applies_to_group_verification, minimum_membership_days,
          source, verification_status, last_verified_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(guild_id, applies_to_group_verification) DO UPDATE SET
          minimum_membership_days = excluded.minimum_membership_days,
          source = excluded.source,
          verification_status = excluded.verification_status,
          last_verified_at = excluded.last_verified_at,
          updated_at = excluded.updated_at`,
      )
      .run(
        params.guildId,
        target,
        params.minimumMembershipDays,
        params.source,
        verificationStatus,
        now,
        now,
        now,
      );

    const record = this.getPayoutRule(params.guildId, target);
    if (!record) {
      throw new Error(`Failed to read upserted payout rule for guild ${params.guildId}`);
    }
    return record;
  }

  public findValidCachedCheck(
    guildId: string,
    robloxUserId: string,
    robloxGroupId: string,
    nowIso = new Date().toISOString(),
  ): GroupMembershipCheckRecord | null {
    const row = this.db
      .prepare(
        `SELECT * FROM group_membership_checks
         WHERE guild_id = ? AND roblox_user_id = ? AND roblox_group_id = ? AND expires_at > ?`,
      )
      .get(guildId, robloxUserId, robloxGroupId, nowIso) as unknown as
      GroupMembershipCheckRow | undefined;
    return row ? mapCheck(row) : null;
  }

  public upsertMembershipCheck(params: {
    guildId: string;
    robloxUserId: string;
    robloxGroupId: string;
    membershipState: GroupMembershipState;
    joinedAtUtc: string | null;
    payoutStatus: GroupPayoutStatus;
    estimatedEligibleAtUtc: string | null;
    ruleId: number | null;
    source: string;
    confidence: MembershipConfidence;
    errorCode: string | null;
    checkedAt: string;
    expiresAt: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO group_membership_checks (
          guild_id, roblox_user_id, roblox_group_id, membership_state,
          joined_at_utc, payout_status, estimated_eligible_at_utc,
          rule_id, source, confidence, error_code, checked_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(guild_id, roblox_user_id, roblox_group_id) DO UPDATE SET
          membership_state = excluded.membership_state,
          joined_at_utc = excluded.joined_at_utc,
          payout_status = excluded.payout_status,
          estimated_eligible_at_utc = excluded.estimated_eligible_at_utc,
          rule_id = excluded.rule_id,
          source = excluded.source,
          confidence = excluded.confidence,
          error_code = excluded.error_code,
          checked_at = excluded.checked_at,
          expires_at = excluded.expires_at`,
      )
      .run(
        params.guildId,
        params.robloxUserId,
        params.robloxGroupId,
        params.membershipState,
        params.joinedAtUtc,
        params.payoutStatus,
        params.estimatedEligibleAtUtc,
        params.ruleId,
        params.source,
        params.confidence,
        params.errorCode,
        params.checkedAt,
        params.expiresAt,
      );
  }

  public clearChecksForGroup(guildId: string, robloxGroupId: string): void {
    this.db
      .prepare(`DELETE FROM group_membership_checks WHERE guild_id = ? AND roblox_group_id = ?`)
      .run(guildId, robloxGroupId);
  }

  public clearChecksForGuild(guildId: string): void {
    this.db.prepare(`DELETE FROM group_membership_checks WHERE guild_id = ?`).run(guildId);
  }
}
