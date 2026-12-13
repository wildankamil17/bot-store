import type { GuildSettings } from '../repositories/guild-settings-repository.js';
import { AuthorizationError, ValidationError } from '../utils/errors.js';

export type AccessLevel = 'CUSTOMER' | 'STAFF' | 'ADMIN' | 'OWNER';

export interface ActorContext {
  userId: string;
  username?: string | null;
  guildId: string | null;
  guildOwnerId: string | null;
  roleIds: readonly string[];
}

export interface ChannelPermissionCheck {
  label: string;
  channelId: string;
  missingPermissions: readonly string[];
}

const ACCESS_RANK: Record<AccessLevel, number> = {
  CUSTOMER: 0,
  STAFF: 1,
  ADMIN: 2,
  OWNER: 3,
};

const LEVEL_LABELS_ID: Record<AccessLevel, string> = {
  CUSTOMER: 'Pelanggan',
  STAFF: 'Staff TOKO ACIL',
  ADMIN: 'Admin TOKO ACIL',
  OWNER: 'Owner / Super Admin TOKO ACIL',
};

export class PermissionService {
  private readonly allowedGuildId: string;
  private readonly botOwnerIds: ReadonlySet<string>;

  public constructor(allowedGuildId: string, botOwnerIds: readonly string[] = []) {
    this.allowedGuildId = allowedGuildId;
    this.botOwnerIds = new Set(
      botOwnerIds.map((id) => id.trim()).filter((id) => /^\d{17,20}$/.test(id)),
    );
  }

  public isBotOwner(actor: ActorContext): boolean {
    if (!actor.guildId || actor.guildId !== this.allowedGuildId) {
      return false;
    }
    if (this.botOwnerIds.size > 0) {
      return this.botOwnerIds.has(actor.userId);
    }
    return actor.guildOwnerId !== null && actor.userId === actor.guildOwnerId;
  }

  public assertBotOwner(actor: ActorContext): void {
    this.assertAllowedGuild(actor.guildId);
    if (!this.isBotOwner(actor)) {
      throw new AuthorizationError(
        `Actor ${actor.userId} is not in BOT_OWNER_IDS / guild owner`,
        'Perintah ini khusus untuk **Bot Owner** TOKO ACIL yang terdaftar secara eksplisit.',
      );
    }
  }

  public assertAllowedGuild(guildId: string | null): void {
    if (!guildId || guildId !== this.allowedGuildId) {
      throw new AuthorizationError(
        `Guild ${guildId ?? 'DM'} is not authorized for this bot instance`,
        'Bot TOKO ACIL hanya aktif di server Discord resmi yang dikonfigurasi.',
      );
    }
  }

  public resolveAccessLevel(actor: ActorContext, settings: GuildSettings | null): AccessLevel {
    if (!actor.guildId || actor.guildId !== this.allowedGuildId) {
      return 'CUSTOMER';
    }

    if (actor.guildOwnerId !== null && actor.userId === actor.guildOwnerId) {
      return 'OWNER';
    }

    const roles = new Set(actor.roleIds);

    if (settings?.ownerRoleId && roles.has(settings.ownerRoleId)) {
      return 'OWNER';
    }
    if (settings?.adminRoleId && roles.has(settings.adminRoleId)) {
      return 'ADMIN';
    }
    if (settings?.staffRoleId && roles.has(settings.staffRoleId)) {
      return 'STAFF';
    }

    return 'CUSTOMER';
  }

  public hasAccess(
    actor: ActorContext,
    requiredLevel: AccessLevel,
    settings: GuildSettings | null,
  ): boolean {
    if (!actor.guildId || actor.guildId !== this.allowedGuildId) {
      return false;
    }
    const actualLevel = this.resolveAccessLevel(actor, settings);
    return ACCESS_RANK[actualLevel] >= ACCESS_RANK[requiredLevel];
  }

  public assertAccess(
    actor: ActorContext,
    requiredLevel: AccessLevel,
    settings: GuildSettings | null,
  ): AccessLevel {
    this.assertAllowedGuild(actor.guildId);
    const actualLevel = this.resolveAccessLevel(actor, settings);
    if (ACCESS_RANK[actualLevel] < ACCESS_RANK[requiredLevel]) {
      const requiredLabel = LEVEL_LABELS_ID[requiredLevel];
      throw new AuthorizationError(
        `Actor ${actor.userId} (${actualLevel}) lacks required access ${requiredLevel}`,
        `Aksi ini khusus untuk **${requiredLabel}**. Pastikan Anda menggunakan akun dan role yang sesuai atau hubungi Owner server.`,
      );
    }
    return actualLevel;
  }

  public validateBotChannelPermissions(checks: readonly ChannelPermissionCheck[]): void {
    const failures = checks.filter((check) => check.missingPermissions.length > 0);
    if (failures.length === 0) {
      return;
    }

    const lines = failures.map(
      (item) =>
        `• **${item.label}** (<#${item.channelId}>): kurang izin \`${item.missingPermissions.join(', ')}\``,
    );

    throw new ValidationError(
      `Bot lacks required permissions in ${failures.length} channel(s)`,
      `Bot belum memiliki izin yang cukup untuk menyimpan setup:\n${lines.join('\n')}\n\nTambahkan izin bot pada channel/kategori tersebut lalu jalankan \`/setup\` kembali.`,
    );
  }
}
