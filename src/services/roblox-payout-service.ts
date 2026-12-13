import type { Logger } from 'pino';
import {
  buildRobloxGroupUrl,
  parseRobloxGroupId,
  type RobloxApiClient,
  type RobloxUserProfile,
} from '../modules/roblox/roblox-api-client.js';
import type { GuildSettingsRepository } from '../repositories/guild-settings-repository.js';
import type {
  GroupMembershipState,
  GroupPayoutStatus,
  MembershipConfidence,
  RobloxGroupRecord,
  RobloxGroupRepository,
  RobloxGroupVerificationState,
} from '../repositories/roblox-group-repository.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import type { AuditService } from './audit-service.js';
import type { ActorContext, PermissionService } from './permission-service.js';

const MS_PER_DAY = 86_400_000;

export interface GroupEligibilityDetail {
  robloxGroupId: string;
  groupName: string;
  groupUrl: string;
  membershipState: GroupMembershipState;
  payoutStatus: GroupPayoutStatus;
  roleName: string | null;
  joinedAtUtc: string | null;
  estimatedEligibleAtUtc: string | null;
  elapsedMs: number | null;
  remainingMs: number | null;
  minimumDays: number;
  confidence: MembershipConfidence;
  source: string;
  errorCode: string | null;
  fromCache: boolean;
}

export interface UserPayoutEligibilityReport {
  user: RobloxUserProfile;
  minimumDays: number;
  hasOpenCloudApiKey: boolean;
  groups: GroupEligibilityDetail[];
  checkedAtUtc: string;
}

export interface RegisterRobloxGroupInput {
  groupIdOrUrl: string;
  customName?: string | null;
  sortOrder?: number;
}

export class RobloxPayoutService {
  private readonly groupRepo: RobloxGroupRepository;
  private readonly settingsRepo: GuildSettingsRepository;
  private readonly permissionService: PermissionService;
  private readonly auditService: AuditService;
  private readonly apiClient: RobloxApiClient;
  private readonly logger: Logger;
  private readonly defaultMinimumDays: number;
  private readonly cacheTtlMinutes: number;

  public constructor(params: {
    groupRepo: RobloxGroupRepository;
    settingsRepo: GuildSettingsRepository;
    permissionService: PermissionService;
    auditService: AuditService;
    apiClient: RobloxApiClient;
    logger: Logger;
    defaultMinimumDays?: number;
    cacheTtlMinutes?: number;
  }) {
    this.groupRepo = params.groupRepo;
    this.settingsRepo = params.settingsRepo;
    this.permissionService = params.permissionService;
    this.auditService = params.auditService;
    this.apiClient = params.apiClient;
    this.logger = params.logger;
    this.defaultMinimumDays = params.defaultMinimumDays ?? 14;
    this.cacheTtlMinutes = params.cacheTtlMinutes ?? 15;
  }

  public get hasOpenCloudApiKey(): boolean {
    return this.apiClient.hasOpenCloudApiKey;
  }

  public assertAdmin(actor: ActorContext): void {
    const settings = actor.guildId ? this.settingsRepo.findByGuildId(actor.guildId) : null;
    this.permissionService.assertAccess(actor, 'ADMIN', settings);
  }

  public getMinimumDays(guildId: string): { ruleId: number | null; days: number } {
    const rule = this.groupRepo.getPayoutRule(guildId, 'STANDARD');
    if (rule) {
      return { ruleId: rule.id, days: rule.minimumMembershipDays };
    }
    return { ruleId: null, days: this.defaultMinimumDays };
  }

  public listGroups(guildId: string, options: { activeOnly?: boolean } = {}): RobloxGroupRecord[] {
    return this.groupRepo.listGroups(guildId, options);
  }

  public async registerGroup(
    actor: ActorContext,
    input: RegisterRobloxGroupInput,
  ): Promise<{ group: RobloxGroupRecord; memberCount: number | null; fetchedFromRoblox: boolean }> {
    const settings = actor.guildId ? this.settingsRepo.findByGuildId(actor.guildId) : null;
    this.permissionService.assertAccess(actor, 'ADMIN', settings);
    const guildId = actor.guildId as string;

    const robloxGroupId = parseRobloxGroupId(input.groupIdOrUrl);
    if (!robloxGroupId) {
      throw new ValidationError(
        `Invalid Roblox group ID or URL: ${input.groupIdOrUrl}`,
        'Format Group ID atau link grup Roblox tidak valid. Contoh: `12345678` atau `https://www.roblox.com/communities/12345678/...`.',
      );
    }

    let fetchedInfo = null;
    try {
      fetchedInfo = await this.apiClient.fetchGroupInfo(robloxGroupId);
    } catch (error) {
      this.logger.warn(
        { err: error, robloxGroupId },
        'Failed to fetch Roblox group metadata during registration',
      );
    }

    const customName = input.customName?.trim();
    if (!fetchedInfo && !customName) {
      throw new NotFoundError(
        `Roblox group ${robloxGroupId} was not found`,
        `Grup Roblox dengan ID \`${robloxGroupId}\` tidak ditemukan di Roblox. Pastikan ID grup benar atau isi opsi **nama_tampilan** manual.`,
      );
    }

    const resolvedName =
      (customName && customName.length > 0 ? customName : fetchedInfo?.name) ??
      `Grup Roblox #${robloxGroupId}`;
    let verificationState: RobloxGroupVerificationState = 'UNKNOWN';
    let verificationSource = 'MANUAL';

    if (fetchedInfo) {
      verificationSource = fetchedInfo.source;
      if (fetchedInfo.verified === true) {
        verificationState = 'VERIFIED_OFFICIAL';
      } else if (fetchedInfo.verified === false) {
        verificationState = 'UNVERIFIED_OFFICIAL';
      }
    }

    const group = this.groupRepo.upsertGroup({
      guildId,
      robloxGroupId,
      nameSnapshot: resolvedName.slice(0, 100),
      verificationState,
      verificationSource,
      configuredBy: actor.userId,
      sortOrder: input.sortOrder ?? 0,
      active: true,
    });

    this.groupRepo.clearChecksForGroup(guildId, robloxGroupId);

    this.auditService.record({
      actorId: actor.userId,
      action: 'ROBLOX_GROUP_REGISTER',
      entityType: 'ROBLOX_GROUP',
      entityId: robloxGroupId,
      metadata: {
        guildId,
        robloxGroupId,
        name: group.nameSnapshot,
        verificationState,
        fetchedFromRoblox: Boolean(fetchedInfo),
      },
    });

    return {
      group,
      memberCount: fetchedInfo?.memberCount ?? null,
      fetchedFromRoblox: Boolean(fetchedInfo),
    };
  }

  public removeGroup(actor: ActorContext, groupIdOrUrl: string): RobloxGroupRecord {
    const settings = actor.guildId ? this.settingsRepo.findByGuildId(actor.guildId) : null;
    this.permissionService.assertAccess(actor, 'ADMIN', settings);
    const guildId = actor.guildId as string;

    const robloxGroupId = parseRobloxGroupId(groupIdOrUrl);
    if (!robloxGroupId) {
      throw new ValidationError(
        `Invalid Roblox group ID: ${groupIdOrUrl}`,
        'ID grup Roblox tidak valid.',
      );
    }

    const existing = this.groupRepo.findGroupByRobloxId(guildId, robloxGroupId);
    if (!existing) {
      throw new NotFoundError(
        `Roblox group ${robloxGroupId} is not registered`,
        `Grup Roblox \`${robloxGroupId}\` tidak ditemukan di daftar grup terdaftar.`,
      );
    }

    this.groupRepo.removeGroup(guildId, robloxGroupId);

    this.auditService.record({
      actorId: actor.userId,
      action: 'ROBLOX_GROUP_REMOVE',
      entityType: 'ROBLOX_GROUP',
      entityId: robloxGroupId,
      metadata: { guildId, robloxGroupId, name: existing.nameSnapshot },
    });

    return existing;
  }

  public setMinimumDays(actor: ActorContext, minimumDays: number): number {
    const settings = actor.guildId ? this.settingsRepo.findByGuildId(actor.guildId) : null;
    this.permissionService.assertAccess(actor, 'ADMIN', settings);
    const guildId = actor.guildId as string;

    if (!Number.isInteger(minimumDays) || minimumDays < 0 || minimumDays > 90) {
      throw new ValidationError(
        `Invalid minimum payout days: ${minimumDays}`,
        'Minimal hari join grup harus berupa angka bulat antara **0** sampai **90** hari.',
      );
    }

    this.groupRepo.upsertPayoutRule({
      guildId,
      appliesToGroupVerification: 'STANDARD',
      minimumMembershipDays: minimumDays,
      source: 'ADMIN_COMMAND',
      verificationStatus: 'VERIFIED',
    });
    this.groupRepo.clearChecksForGuild(guildId);

    this.auditService.record({
      actorId: actor.userId,
      action: 'ROBLOX_PAYOUT_RULE_UPDATE',
      entityType: 'PAYOUT_RULE',
      entityId: guildId,
      metadata: { guildId, minimumDays },
    });

    return minimumDays;
  }

  public async checkUserEligibility(
    guildId: string,
    rawQuery: string,
    options: { bypassCache?: boolean; now?: Date } = {},
  ): Promise<
    | { ok: true; report: UserPayoutEligibilityReport }
    | {
        ok: false;
        reason: 'NO_GROUPS_REGISTERED' | 'USER_NOT_FOUND' | 'ROBLOX_API_ERROR';
        message: string;
      }
  > {
    const groups = this.groupRepo.listGroups(guildId, { activeOnly: true });
    if (groups.length === 0) {
      return {
        ok: false,
        reason: 'NO_GROUPS_REGISTERED',
        message:
          'Belum ada grup Roblox toko yang didaftarkan. Admin silakan daftarkan dulu dengan `/grup-roblox tambah`.',
      };
    }

    let user: RobloxUserProfile | null;
    try {
      user = await this.apiClient.resolveUser(rawQuery);
    } catch (error) {
      this.logger.warn({ err: error, rawQuery }, 'Roblox user lookup error');
      return {
        ok: false,
        reason: 'ROBLOX_API_ERROR',
        message:
          'Server API Roblox sedang sibuk / tidak merespons. Silakan coba lagi beberapa detik lagi.',
      };
    }

    if (!user) {
      return {
        ok: false,
        reason: 'USER_NOT_FOUND',
        message: `Akun Roblox \`${rawQuery.trim()}\` tidak ditemukan. Pastikan ejaan **username** (bukan Display Name) sudah benar.`,
      };
    }

    const now = options.now ?? new Date();
    const nowIso = now.toISOString();
    const nowMs = now.getTime();
    const { ruleId, days: minimumDays } = this.getMinimumDays(guildId);
    const requiredMs = minimumDays * MS_PER_DAY;
    const expiresAtIso = new Date(nowMs + this.cacheTtlMinutes * 60_000).toISOString();

    const publicGroups = await this.apiClient.fetchUserPublicGroups(user.id);
    const publicGroupMap = new Map(
      (publicGroups ?? []).map((entry) => [entry.groupId, entry] as const),
    );

    const details: GroupEligibilityDetail[] = [];

    for (const group of groups) {
      const publicEntry = publicGroupMap.get(group.robloxGroupId) ?? null;
      const groupUrl = buildRobloxGroupUrl(group.robloxGroupId);

      const cached = options.bypassCache
        ? null
        : this.groupRepo.findValidCachedCheck(guildId, user.id, group.robloxGroupId, nowIso);

      if (cached) {
        const computed = evaluateDurationFromJoinDate(cached.joinedAtUtc, nowMs, requiredMs);
        // Re-evaluate WAITING -> AGE_REQUIREMENT_MET in case timer passed during cache window
        let resolvedStatus = cached.payoutStatus;
        if (
          cached.membershipState === 'MEMBER' &&
          cached.joinedAtUtc &&
          computed.elapsedMs !== null
        ) {
          resolvedStatus = computed.elapsedMs >= requiredMs ? 'AGE_REQUIREMENT_MET' : 'WAITING';
        }

        details.push({
          robloxGroupId: group.robloxGroupId,
          groupName: group.nameSnapshot,
          groupUrl,
          membershipState: cached.membershipState,
          payoutStatus: resolvedStatus,
          roleName: publicEntry?.roleName ?? null,
          joinedAtUtc: cached.joinedAtUtc,
          estimatedEligibleAtUtc: computed.estimatedEligibleAtUtc ?? cached.estimatedEligibleAtUtc,
          elapsedMs: computed.elapsedMs,
          remainingMs: computed.remainingMs,
          minimumDays,
          confidence: cached.confidence,
          source: cached.source,
          errorCode: cached.errorCode,
          fromCache: true,
        });
        continue;
      }

      let membershipState: GroupMembershipState;
      let payoutStatus: GroupPayoutStatus;
      let joinedAtUtc: string | null = null;
      let estimatedEligibleAtUtc: string | null = null;
      let elapsedMs: number | null = null;
      let remainingMs: number | null = null;
      let confidence: MembershipConfidence;
      let source: string;
      let errorCode: string | null = null;
      let shouldCache = true;

      if (this.apiClient.hasOpenCloudApiKey) {
        const ocResult = await this.apiClient.checkGroupMembershipViaOpenCloud(
          group.robloxGroupId,
          user.id,
        );

        if (ocResult.ok) {
          source = 'OPEN_CLOUD_V2';
          if (!ocResult.isMember) {
            membershipState = 'NOT_MEMBER';
            payoutStatus = 'NOT_MEMBER';
            confidence = 'AUTHORITATIVE';
          } else {
            membershipState = 'MEMBER';
            joinedAtUtc = ocResult.joinedAtUtc;
            const computed = evaluateDurationFromJoinDate(joinedAtUtc, nowMs, requiredMs);
            elapsedMs = computed.elapsedMs;
            remainingMs = computed.remainingMs;
            estimatedEligibleAtUtc = computed.estimatedEligibleAtUtc;

            if (elapsedMs !== null) {
              payoutStatus = elapsedMs >= requiredMs ? 'AGE_REQUIREMENT_MET' : 'WAITING';
              confidence = 'INDICATIVE';
            } else {
              payoutStatus = 'NEEDS_MANUAL_REVIEW';
              confidence = 'UNKNOWN';
              errorCode = 'MISSING_CREATE_TIME';
            }
          }
        } else {
          // Fallback to public groups API when Open Cloud key lacks permission or fails
          errorCode = ocResult.errorCode;
          source = 'PUBLIC_GROUPS_V1_FALLBACK';
          if (ocResult.errorCode === 'RATE_LIMITED' || ocResult.errorCode === 'API_ERROR') {
            shouldCache = false;
          }
          if (publicEntry) {
            membershipState = 'MEMBER';
            payoutStatus = 'NEEDS_MANUAL_REVIEW';
            confidence = 'UNKNOWN';
          } else if (publicGroups !== null) {
            membershipState = 'NOT_MEMBER';
            payoutStatus = 'NOT_MEMBER';
            confidence = 'INDICATIVE';
          } else {
            membershipState = 'UNKNOWN';
            payoutStatus = 'UNKNOWN';
            confidence = 'UNKNOWN';
            shouldCache = false;
          }
        }
      } else {
        // No Open Cloud API key configured — use public groups API
        source = 'PUBLIC_GROUPS_V1';
        errorCode = 'NO_API_KEY';
        if (publicEntry) {
          membershipState = 'MEMBER';
          payoutStatus = 'NEEDS_MANUAL_REVIEW';
          confidence = 'UNKNOWN';
        } else if (publicGroups !== null) {
          membershipState = 'NOT_MEMBER';
          payoutStatus = 'NOT_MEMBER';
          confidence = 'INDICATIVE';
        } else {
          membershipState = 'UNKNOWN';
          payoutStatus = 'UNKNOWN';
          confidence = 'UNKNOWN';
          shouldCache = false;
        }
      }

      if (shouldCache) {
        this.groupRepo.upsertMembershipCheck({
          guildId,
          robloxUserId: user.id,
          robloxGroupId: group.robloxGroupId,
          membershipState,
          joinedAtUtc,
          payoutStatus,
          estimatedEligibleAtUtc,
          ruleId,
          source,
          confidence,
          errorCode,
          checkedAt: nowIso,
          expiresAt: expiresAtIso,
        });
      }

      details.push({
        robloxGroupId: group.robloxGroupId,
        groupName: group.nameSnapshot,
        groupUrl,
        membershipState,
        payoutStatus,
        roleName: publicEntry?.roleName ?? null,
        joinedAtUtc,
        estimatedEligibleAtUtc,
        elapsedMs,
        remainingMs,
        minimumDays,
        confidence,
        source,
        errorCode,
        fromCache: false,
      });
    }

    return {
      ok: true,
      report: {
        user,
        minimumDays,
        hasOpenCloudApiKey: this.apiClient.hasOpenCloudApiKey,
        groups: details,
        checkedAtUtc: nowIso,
      },
    };
  }
}

function evaluateDurationFromJoinDate(
  joinedAtUtc: string | null,
  nowMs: number,
  requiredMs: number,
): {
  elapsedMs: number | null;
  remainingMs: number | null;
  estimatedEligibleAtUtc: string | null;
} {
  if (!joinedAtUtc) {
    return { elapsedMs: null, remainingMs: null, estimatedEligibleAtUtc: null };
  }
  const joinedMs = Date.parse(joinedAtUtc);
  if (Number.isNaN(joinedMs)) {
    return { elapsedMs: null, remainingMs: null, estimatedEligibleAtUtc: null };
  }
  const elapsedMs = Math.max(0, nowMs - joinedMs);
  const remainingMs = Math.max(0, requiredMs - elapsedMs);
  const estimatedEligibleAtUtc = new Date(joinedMs + requiredMs).toISOString();
  return { elapsedMs, remainingMs, estimatedEligibleAtUtc };
}
