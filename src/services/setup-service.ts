import type { DatabaseSync } from 'node:sqlite';
import type { BotEnv } from '../config/env.js';
import { withTransaction } from '../database/connection.js';
import type {
  GuildSettings,
  GuildSettingsRepository,
} from '../repositories/guild-settings-repository.js';
import { isUsableRemoteAssetUrl } from '../utils/brand-assets.js';
import { ValidationError } from '../utils/errors.js';
import { normalizeHexColor } from '../utils/format.js';
import type { AuditService } from './audit-service.js';
import type {
  ActorContext,
  ChannelPermissionCheck,
  PermissionService,
} from './permission-service.js';

const SNOWFLAKE_PATTERN = /^\d{17,20}$/;
const ROBLOX_GROUP_ID_PATTERN = /^\d{1,20}$/;

function assertOptionalHttpsUrl(
  value: string | null | undefined,
  fieldLabel: string,
): string | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') {
      throw new Error('non-https');
    }
    return trimmed;
  } catch {
    throw new ValidationError(
      `Invalid HTTPS URL for ${fieldLabel}`,
      `**${fieldLabel}** harus berupa URL \`https://\` yang valid.`,
    );
  }
}

export interface ConfigureGuildInput {
  shopChannelId: string;
  orderChannelId: string;
  logChannelId: string;
  ticketCategoryId: string;
  staffRoleId: string;
  adminRoleId: string;
  ownerRoleId?: string | null;
  paymentExpiryMinutes?: number;
  brandColorHex?: string | null;
  vouchChannelId?: string | null;
  statusChannelId?: string | null;
  promoChannelId?: string | null;
  supportCategoryId?: string | null;
  storeGroupId?: string | null;
  operationalHoursText?: string | null;
  logoUrl?: string | null;
  bannerUrl?: string | null;
  botPermissionChecks?: readonly ChannelPermissionCheck[];
}

export interface GuildConfigSummary {
  guildId: string;
  settings: GuildSettings | null;
  isConfigured: boolean;
  missingFields: readonly string[];
}

function assertSnowflake(value: string, fieldLabel: string): string {
  const trimmed = value.trim();
  if (!SNOWFLAKE_PATTERN.test(trimmed)) {
    throw new ValidationError(
      `Invalid Discord snowflake for ${fieldLabel}`,
      `Nilai **${fieldLabel}** bukan ID Discord yang valid. Pilih langsung channel/role dari daftar Discord.`,
    );
  }
  return trimmed;
}

export function evaluateSetupCompleteness(settings: GuildSettings | null): {
  isConfigured: boolean;
  missingFields: string[];
} {
  if (!settings) {
    return {
      isConfigured: false,
      missingFields: [
        'shop_channel',
        'order_channel',
        'log_channel',
        'ticket_category',
        'staff_role',
        'admin_role',
      ],
    };
  }

  const missingFields: string[] = [];
  if (!settings.shopChannelId) missingFields.push('shop_channel');
  if (!settings.orderChannelId) missingFields.push('order_channel');
  if (!settings.logChannelId) missingFields.push('log_channel');
  if (!settings.ticketCategoryId) missingFields.push('ticket_category');
  if (!settings.staffRoleId) missingFields.push('staff_role');
  if (!settings.adminRoleId) missingFields.push('admin_role');

  return {
    isConfigured: missingFields.length === 0,
    missingFields,
  };
}

export class SetupService {
  private readonly db: DatabaseSync;
  private readonly settingsRepo: GuildSettingsRepository;
  private readonly permissionService: PermissionService;
  private readonly auditService: AuditService;
  private readonly defaultPaymentExpiryMinutes: number;

  public constructor(params: {
    db: DatabaseSync;
    settingsRepo: GuildSettingsRepository;
    permissionService: PermissionService;
    auditService: AuditService;
    defaultPaymentExpiryMinutes: number;
  }) {
    this.db = params.db;
    this.settingsRepo = params.settingsRepo;
    this.permissionService = params.permissionService;
    this.auditService = params.auditService;
    this.defaultPaymentExpiryMinutes = params.defaultPaymentExpiryMinutes;
  }

  public configureGuild(actor: ActorContext, input: ConfigureGuildInput): GuildSettings {
    this.permissionService.assertAllowedGuild(actor.guildId);
    const guildId = actor.guildId as string;
    const existing = this.settingsRepo.findByGuildId(guildId);

    this.permissionService.assertAccess(actor, 'OWNER', existing);

    const shopChannelId = assertSnowflake(input.shopChannelId, 'Shop Channel');
    const orderChannelId = assertSnowflake(input.orderChannelId, 'Order Channel');
    const logChannelId = assertSnowflake(input.logChannelId, 'Log Channel');
    const ticketCategoryId = assertSnowflake(input.ticketCategoryId, 'Kategori Ticket');
    const staffRoleId = assertSnowflake(input.staffRoleId, 'Role Staff');
    const adminRoleId = assertSnowflake(input.adminRoleId, 'Role Admin');
    const ownerRoleId = input.ownerRoleId
      ? assertSnowflake(input.ownerRoleId, 'Role Owner')
      : (existing?.ownerRoleId ?? null);

    const expiryMinutes =
      input.paymentExpiryMinutes ??
      existing?.paymentExpiryMinutes ??
      this.defaultPaymentExpiryMinutes;

    if (!Number.isInteger(expiryMinutes) || expiryMinutes < 1 || expiryMinutes > 10080) {
      throw new ValidationError(
        `Invalid paymentExpiryMinutes: ${expiryMinutes}`,
        'Batas waktu pembayaran harus berupa bilangan bulat antara **1** hingga **10080** menit (7 hari).',
      );
    }

    let brandColorHex: string | null = existing?.brandColorHex ?? null;
    if (input.brandColorHex !== undefined && input.brandColorHex !== null) {
      const normalized = normalizeHexColor(input.brandColorHex);
      if (!normalized) {
        throw new ValidationError(
          'Invalid brandColorHex format',
          'Warna brand harus berupa kode hex 6 digit yang valid, contoh `#1E293B`.',
        );
      }
      brandColorHex = normalized;
    }

    const vouchChannelId =
      input.vouchChannelId !== undefined
        ? input.vouchChannelId
          ? assertSnowflake(input.vouchChannelId, 'Vouch Channel')
          : null
        : existing?.vouchChannelId;
    const statusChannelId =
      input.statusChannelId !== undefined
        ? input.statusChannelId
          ? assertSnowflake(input.statusChannelId, 'Status Channel')
          : null
        : existing?.statusChannelId;
    const promoChannelId =
      input.promoChannelId !== undefined
        ? input.promoChannelId
          ? assertSnowflake(input.promoChannelId, 'Promo Channel')
          : null
        : existing?.promoChannelId;
    const supportCategoryId =
      input.supportCategoryId !== undefined
        ? input.supportCategoryId
          ? assertSnowflake(input.supportCategoryId, 'Kategori Support')
          : null
        : existing?.supportCategoryId;

    let storeGroupId: string | null | undefined = existing?.storeGroupId;
    if (input.storeGroupId !== undefined) {
      const trimmedGroup = input.storeGroupId?.trim() ?? '';
      if (!trimmedGroup) {
        storeGroupId = null;
      } else if (!ROBLOX_GROUP_ID_PATTERN.test(trimmedGroup)) {
        throw new ValidationError(
          `Invalid storeGroupId: ${trimmedGroup}`,
          '**Store Group ID** harus berupa angka Roblox Group ID yang valid.',
        );
      } else {
        storeGroupId = trimmedGroup;
      }
    }

    const operationalHoursText =
      input.operationalHoursText !== undefined
        ? input.operationalHoursText?.trim().slice(0, 120) || null
        : existing?.operationalHoursText;
    const logoUrl =
      input.logoUrl !== undefined
        ? (assertOptionalHttpsUrl(input.logoUrl, 'Logo URL') ?? null)
        : existing?.logoUrl;
    const bannerUrl =
      input.bannerUrl !== undefined
        ? (assertOptionalHttpsUrl(input.bannerUrl, 'Banner URL') ?? null)
        : existing?.bannerUrl;

    if (input.botPermissionChecks && input.botPermissionChecks.length > 0) {
      this.permissionService.validateBotChannelPermissions(input.botPermissionChecks);
    }

    return withTransaction(this.db, () => {
      const saved = this.settingsRepo.upsert({
        guildId,
        shopChannelId,
        orderChannelId,
        logChannelId,
        ticketCategoryId,
        staffRoleId,
        adminRoleId,
        ownerRoleId,
        paymentExpiryMinutes: expiryMinutes,
        brandColorHex,
        vouchChannelId,
        statusChannelId,
        promoChannelId,
        supportCategoryId,
        storeGroupId,
        operationalHoursText,
        logoUrl,
        bannerUrl,
      });

      this.auditService.record({
        actorId: actor.userId,
        action: existing ? 'GUILD_SETTINGS_UPDATED' : 'GUILD_SETTINGS_INITIALIZED',
        entityType: 'guild_settings',
        entityId: guildId,
        metadata: {
          shopChannelId: saved.shopChannelId,
          orderChannelId: saved.orderChannelId,
          logChannelId: saved.logChannelId,
          ticketCategoryId: saved.ticketCategoryId,
          staffRoleId: saved.staffRoleId,
          adminRoleId: saved.adminRoleId,
          ownerRoleId: saved.ownerRoleId,
          paymentExpiryMinutes: saved.paymentExpiryMinutes,
          brandColorHex: saved.brandColorHex,
          vouchChannelId: saved.vouchChannelId,
          statusChannelId: saved.statusChannelId,
          promoChannelId: saved.promoChannelId,
          supportCategoryId: saved.supportCategoryId,
          storeGroupId: saved.storeGroupId,
        },
      });

      return saved;
    });
  }

  public setStoreOpenStatus(actor: ActorContext, isOpen: boolean): GuildSettings {
    this.permissionService.assertAllowedGuild(actor.guildId);
    const guildId = actor.guildId as string;
    const existing = this.settingsRepo.findByGuildId(guildId);
    this.permissionService.assertAccess(actor, 'ADMIN', existing);

    if (!existing) {
      throw new ValidationError(
        'Cannot update store open status before setup',
        'Server belum dikonfigurasi. Lengkapi pengaturan di file `.env` lalu restart bot.',
      );
    }

    return withTransaction(this.db, () => {
      const updated = this.settingsRepo.setStoreOpenStatus(guildId, isOpen);
      if (!updated) {
        throw new ValidationError('Guild settings not found', 'Pengaturan server tidak ditemukan.');
      }

      this.auditService.record({
        actorId: actor.userId,
        action: isOpen ? 'STORE_OPENED' : 'STORE_CLOSED',
        entityType: 'guild_settings',
        entityId: guildId,
        metadata: { storeIsOpen: isOpen },
      });

      return updated;
    });
  }

  public syncFromEnv(env: BotEnv): GuildSettings | null {
    const resolvedShopChannelId = env.ORDER_PANEL_CHANNEL_ID ?? env.SHOP_CHANNEL_ID;
    const resolvedOrderChannelId = env.PAYMENT_APPROVAL_CHANNEL_ID ?? env.ORDER_CHANNEL_ID;
    const resolvedLogChannelId = env.ORDER_LOG_CHANNEL_ID ?? env.LOG_CHANNEL_ID;

    const hasAnyStoreEnv = Boolean(
      resolvedShopChannelId ||
      resolvedOrderChannelId ||
      resolvedLogChannelId ||
      env.TICKET_CATEGORY_ID ||
      env.STAFF_ROLE_ID ||
      env.ADMIN_ROLE_ID ||
      env.OWNER_ROLE_ID ||
      env.VOUCH_CHANNEL_ID ||
      env.STATUS_CHANNEL_ID ||
      env.PROMO_CHANNEL_ID ||
      env.SUPPORT_CATEGORY_ID ||
      env.OPERATIONAL_HOURS ||
      env.BRAND_COLOR_HEX ||
      env.LOGO_URL ||
      env.BANNER_URL,
    );

    const existing = this.settingsRepo.findByGuildId(env.DISCORD_GUILD_ID);
    if (!hasAnyStoreEnv) {
      return existing;
    }

    const normalizedBrandColor =
      env.BRAND_COLOR_HEX !== undefined
        ? normalizeHexColor(env.BRAND_COLOR_HEX)
        : (existing?.brandColorHex ?? null);

    return withTransaction(this.db, () => {
      const saved = this.settingsRepo.upsert({
        guildId: env.DISCORD_GUILD_ID,
        shopChannelId: resolvedShopChannelId ?? existing?.shopChannelId ?? null,
        orderChannelId: resolvedOrderChannelId ?? existing?.orderChannelId ?? null,
        logChannelId: resolvedLogChannelId ?? existing?.logChannelId ?? null,
        ticketCategoryId: env.TICKET_CATEGORY_ID ?? existing?.ticketCategoryId ?? null,
        staffRoleId: env.STAFF_ROLE_ID ?? existing?.staffRoleId ?? null,
        adminRoleId: env.ADMIN_ROLE_ID ?? existing?.adminRoleId ?? null,
        ownerRoleId: env.OWNER_ROLE_ID ?? existing?.ownerRoleId ?? null,
        paymentExpiryMinutes: env.PAYMENT_EXPIRY_MINUTES,
        brandColorHex: normalizedBrandColor,
        vouchChannelId: env.VOUCH_CHANNEL_ID ?? existing?.vouchChannelId ?? null,
        statusChannelId: env.STATUS_CHANNEL_ID ?? existing?.statusChannelId ?? null,
        promoChannelId: env.PROMO_CHANNEL_ID ?? existing?.promoChannelId ?? null,
        supportCategoryId: env.SUPPORT_CATEGORY_ID ?? existing?.supportCategoryId ?? null,
        operationalHoursText:
          env.OPERATIONAL_HOURS?.trim().slice(0, 120) ?? existing?.operationalHoursText ?? null,
        logoUrl:
          env.LOGO_URL !== undefined
            ? isUsableRemoteAssetUrl(env.LOGO_URL)
              ? env.LOGO_URL
              : null
            : isUsableRemoteAssetUrl(existing?.logoUrl)
              ? existing.logoUrl
              : null,
        bannerUrl:
          env.BANNER_URL !== undefined
            ? isUsableRemoteAssetUrl(env.BANNER_URL)
              ? env.BANNER_URL
              : null
            : isUsableRemoteAssetUrl(existing?.bannerUrl)
              ? existing.bannerUrl
              : null,
      });

      this.auditService.record({
        actorId: 'SYSTEM_ENV',
        action: 'GUILD_SETTINGS_SYNCED_FROM_ENV',
        entityType: 'guild_settings',
        entityId: env.DISCORD_GUILD_ID,
        metadata: {
          shopChannelId: saved.shopChannelId,
          orderChannelId: saved.orderChannelId,
          logChannelId: saved.logChannelId,
          ticketCategoryId: saved.ticketCategoryId,
          staffRoleId: saved.staffRoleId,
          adminRoleId: saved.adminRoleId,
          vouchChannelId: saved.vouchChannelId,
          statusChannelId: saved.statusChannelId,
          promoChannelId: saved.promoChannelId,
          supportCategoryId: saved.supportCategoryId,
        },
      });

      return saved;
    });
  }

  public getConfigSummary(actor: ActorContext): GuildConfigSummary {
    this.permissionService.assertAllowedGuild(actor.guildId);
    const guildId = actor.guildId as string;
    const settings = this.settingsRepo.findByGuildId(guildId);

    this.permissionService.assertAccess(actor, 'ADMIN', settings);

    const completeness = evaluateSetupCompleteness(settings);
    return {
      guildId,
      settings,
      isConfigured: completeness.isConfigured,
      missingFields: completeness.missingFields,
    };
  }
}
