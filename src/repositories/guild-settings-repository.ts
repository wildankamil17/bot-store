import type { DatabaseSync } from 'node:sqlite';

export interface GuildSettings {
  guildId: string;
  shopChannelId: string | null;
  orderChannelId: string | null;
  logChannelId: string | null;
  ticketCategoryId: string | null;
  staffRoleId: string | null;
  adminRoleId: string | null;
  ownerRoleId: string | null;
  paymentExpiryMinutes: number;
  brandColorHex: string | null;
  vouchChannelId: string | null;
  statusChannelId: string | null;
  promoChannelId: string | null;
  supportCategoryId: string | null;
  storeGroupId: string | null;
  operationalHoursText: string | null;
  logoUrl: string | null;
  bannerUrl: string | null;
  storeIsOpen: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface UpsertGuildSettingsInput {
  guildId: string;
  shopChannelId: string | null;
  orderChannelId: string | null;
  logChannelId: string | null;
  ticketCategoryId: string | null;
  staffRoleId: string | null;
  adminRoleId: string | null;
  ownerRoleId: string | null;
  paymentExpiryMinutes: number;
  brandColorHex: string | null;
  vouchChannelId?: string | null;
  statusChannelId?: string | null;
  promoChannelId?: string | null;
  supportCategoryId?: string | null;
  storeGroupId?: string | null;
  operationalHoursText?: string | null;
  logoUrl?: string | null;
  bannerUrl?: string | null;
  storeIsOpen?: boolean;
  nowUtc?: string;
}

interface GuildSettingsRow {
  guild_id: string;
  shop_channel_id: string | null;
  order_channel_id: string | null;
  log_channel_id: string | null;
  ticket_category_id: string | null;
  staff_role_id: string | null;
  admin_role_id: string | null;
  owner_role_id: string | null;
  payment_expiry_minutes: number;
  brand_color_hex: string | null;
  vouch_channel_id: string | null;
  status_channel_id: string | null;
  promo_channel_id: string | null;
  support_category_id: string | null;
  store_group_id: string | null;
  operational_hours_text: string | null;
  logo_url: string | null;
  banner_url: string | null;
  store_is_open: number;
  created_at: string;
  updated_at: string;
}

function mapRow(row: GuildSettingsRow): GuildSettings {
  return {
    guildId: row.guild_id,
    shopChannelId: row.shop_channel_id,
    orderChannelId: row.order_channel_id,
    logChannelId: row.log_channel_id,
    ticketCategoryId: row.ticket_category_id,
    staffRoleId: row.staff_role_id,
    adminRoleId: row.admin_role_id,
    ownerRoleId: row.owner_role_id,
    paymentExpiryMinutes: row.payment_expiry_minutes,
    brandColorHex: row.brand_color_hex,
    vouchChannelId: row.vouch_channel_id,
    statusChannelId: row.status_channel_id,
    promoChannelId: row.promo_channel_id,
    supportCategoryId: row.support_category_id,
    storeGroupId: row.store_group_id,
    operationalHoursText: row.operational_hours_text,
    logoUrl: row.logo_url,
    bannerUrl: row.banner_url,
    storeIsOpen: row.store_is_open === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class GuildSettingsRepository {
  private readonly db: DatabaseSync;

  public constructor(db: DatabaseSync) {
    this.db = db;
  }

  public findByGuildId(guildId: string): GuildSettings | null {
    const row = this.db
      .prepare(
        `
        SELECT
          guild_id,
          shop_channel_id,
          order_channel_id,
          log_channel_id,
          ticket_category_id,
          staff_role_id,
          admin_role_id,
          owner_role_id,
          payment_expiry_minutes,
          brand_color_hex,
          vouch_channel_id,
          status_channel_id,
          promo_channel_id,
          support_category_id,
          store_group_id,
          operational_hours_text,
          logo_url,
          banner_url,
          store_is_open,
          created_at,
          updated_at
        FROM guild_settings
        WHERE guild_id = ?
        `,
      )
      .get(guildId) as GuildSettingsRow | undefined;

    return row ? mapRow(row) : null;
  }

  public upsert(input: UpsertGuildSettingsInput): GuildSettings {
    const existing = this.findByGuildId(input.guildId);
    const now = input.nowUtc ?? new Date().toISOString();

    const vouchChannelId =
      input.vouchChannelId !== undefined
        ? input.vouchChannelId
        : (existing?.vouchChannelId ?? null);
    const statusChannelId =
      input.statusChannelId !== undefined
        ? input.statusChannelId
        : (existing?.statusChannelId ?? null);
    const promoChannelId =
      input.promoChannelId !== undefined
        ? input.promoChannelId
        : (existing?.promoChannelId ?? null);
    const supportCategoryId =
      input.supportCategoryId !== undefined
        ? input.supportCategoryId
        : (existing?.supportCategoryId ?? null);
    const storeGroupId =
      input.storeGroupId !== undefined ? input.storeGroupId : (existing?.storeGroupId ?? null);
    const operationalHoursText =
      input.operationalHoursText !== undefined
        ? input.operationalHoursText
        : (existing?.operationalHoursText ?? null);
    const logoUrl = input.logoUrl !== undefined ? input.logoUrl : (existing?.logoUrl ?? null);
    const bannerUrl =
      input.bannerUrl !== undefined ? input.bannerUrl : (existing?.bannerUrl ?? null);
    const storeIsOpen =
      input.storeIsOpen !== undefined ? input.storeIsOpen : (existing?.storeIsOpen ?? true);

    this.db
      .prepare(
        `
        INSERT INTO guild_settings (
          guild_id,
          shop_channel_id,
          order_channel_id,
          log_channel_id,
          ticket_category_id,
          staff_role_id,
          admin_role_id,
          owner_role_id,
          payment_expiry_minutes,
          brand_color_hex,
          vouch_channel_id,
          status_channel_id,
          promo_channel_id,
          support_category_id,
          store_group_id,
          operational_hours_text,
          logo_url,
          banner_url,
          store_is_open,
          created_at,
          updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(guild_id) DO UPDATE SET
          shop_channel_id = excluded.shop_channel_id,
          order_channel_id = excluded.order_channel_id,
          log_channel_id = excluded.log_channel_id,
          ticket_category_id = excluded.ticket_category_id,
          staff_role_id = excluded.staff_role_id,
          admin_role_id = excluded.admin_role_id,
          owner_role_id = excluded.owner_role_id,
          payment_expiry_minutes = excluded.payment_expiry_minutes,
          brand_color_hex = excluded.brand_color_hex,
          vouch_channel_id = excluded.vouch_channel_id,
          status_channel_id = excluded.status_channel_id,
          promo_channel_id = excluded.promo_channel_id,
          support_category_id = excluded.support_category_id,
          store_group_id = excluded.store_group_id,
          operational_hours_text = excluded.operational_hours_text,
          logo_url = excluded.logo_url,
          banner_url = excluded.banner_url,
          store_is_open = excluded.store_is_open,
          updated_at = excluded.updated_at
        `,
      )
      .run(
        input.guildId,
        input.shopChannelId,
        input.orderChannelId,
        input.logChannelId,
        input.ticketCategoryId,
        input.staffRoleId,
        input.adminRoleId,
        input.ownerRoleId,
        input.paymentExpiryMinutes,
        input.brandColorHex,
        vouchChannelId,
        statusChannelId,
        promoChannelId,
        supportCategoryId,
        storeGroupId,
        operationalHoursText,
        logoUrl,
        bannerUrl,
        storeIsOpen ? 1 : 0,
        now,
        now,
      );

    const saved = this.findByGuildId(input.guildId);
    if (!saved) {
      throw new Error(`Failed to reload guild_settings after upsert for guild ${input.guildId}`);
    }
    return saved;
  }

  public setStoreOpenStatus(
    guildId: string,
    isOpen: boolean,
    nowUtc?: string,
  ): GuildSettings | null {
    const now = nowUtc ?? new Date().toISOString();
    const res = this.db
      .prepare(
        `
        UPDATE guild_settings
        SET store_is_open = ?, updated_at = ?
        WHERE guild_id = ?
        `,
      )
      .run(isOpen ? 1 : 0, now, guildId);

    if (res.changes === 0) {
      return null;
    }
    return this.findByGuildId(guildId);
  }
}
