import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  type AttachmentBuilder,
  type Client,
  type EmbedBuilder,
  type GuildMember,
} from 'discord.js';
import type { Logger } from 'pino';
import { buildCustomId } from '../../interactions/custom-id.js';
import type {
  GuildSettings,
  GuildSettingsRepository,
} from '../../repositories/guild-settings-repository.js';
import { createStoreEmbed } from '../../ui/embeds/base-embed.js';
import { resolveLogoAsset, resolveThinBannerAsset } from '../../utils/brand-assets.js';
import { STORE_BRAND } from '../../utils/format.js';
import { GUILD_EMOJIS } from '../../utils/guild-emojis.js';

export interface WelcomeMemberLike {
  id: string;
  user: {
    id: string;
    bot: boolean;
    username: string;
    displayAvatarURL: (options?: { size?: 128 | 256 | 512 }) => string;
    send?: (payload: {
      embeds: EmbedBuilder[];
      components: ActionRowBuilder<ButtonBuilder>[];
      files: AttachmentBuilder[];
    }) => Promise<unknown>;
  };
  guild: {
    id: string;
    name: string;
    memberCount: number;
  };
  roles: {
    cache?: { has: (roleId: string) => boolean };
    add: (roleId: string, reason?: string) => Promise<unknown>;
  };
}

export interface WelcomeHandleResult {
  handled: boolean;
  assignedRoles: string[];
  failedRoles: string[];
  welcomeCardSent: boolean;
  dmSent: boolean;
}

export function parseRoleIdList(raw: string | null | undefined): string[] {
  if (!raw) {
    return [];
  }
  const unique = new Set<string>();
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (/^\d{17,20}$/.test(trimmed)) {
      unique.add(trimmed);
    }
  }
  return Array.from(unique);
}

export function buildWelcomeCardPayload(params: {
  member: WelcomeMemberLike;
  settings: GuildSettings | null;
  payoutCheckChannelId?: string | null;
}): {
  content: string;
  embed: EmbedBuilder;
  components: ActionRowBuilder<ButtonBuilder>[];
  files: AttachmentBuilder[];
} {
  const { member, settings, payoutCheckChannelId } = params;
  const guildId = member.guild.id;
  const files: AttachmentBuilder[] = [];

  const shortcutLines: string[] = [];
  if (settings?.shopChannelId) {
    shortcutLines.push(
      `${GUILD_EMOJIS.shoppingCart.tag} **Order & Katalog:** <#${settings.shopChannelId}>`,
    );
  }
  if (settings?.vouchChannelId) {
    shortcutLines.push(
      `${GUILD_EMOJIS.verified.tag} **Testimoni / Vouch:** <#${settings.vouchChannelId}>`,
    );
  }
  if (payoutCheckChannelId) {
    shortcutLines.push(
      `${GUILD_EMOJIS.roblox.tag} **Cek Payout Grup Roblox:** <#${payoutCheckChannelId}>`,
    );
  }
  if (settings?.statusChannelId) {
    shortcutLines.push(
      `${GUILD_EMOJIS.announcement.tag} **Status & Info Toko:** <#${settings.statusChannelId}>`,
    );
  }

  const operationalHours = settings?.operationalHoursText ?? 'Setiap hari • 06:00 - 00:00 WIB';

  const embed = createStoreEmbed({
    title: `Selamat Datang di ${STORE_BRAND.name}!`,
    description: [
      `Halo <@${member.id}>! Terima kasih sudah bergabung di **${STORE_BRAND.name}** ${GUILD_EMOJIS.brand.tag}`,
      `${GUILD_EMOJIS.member.tag} Kamu adalah member ke-**${member.guild.memberCount.toLocaleString('id-ID')}** di server ini!`,
      '',
      shortcutLines.length > 0 ? `${GUILD_EMOJIS.pinned.tag} **Pintasan Cepat:**` : null,
      ...shortcutLines,
      `${GUILD_EMOJIS.timer.tag} **Jam Operasional:** ${operationalHours}`,
      '',
      `${GUILD_EMOJIS.shield.tag} **Keamanan:** Admin **${STORE_BRAND.name}** tidak pernah DM duluan untuk meminta password, kode OTP, atau cookie akun kamu.`,
    ]
      .filter((line): line is string => line !== null)
      .join('\n'),
    brandColorHex: settings?.brandColorHex,
  });

  const logoAsset = resolveLogoAsset(settings ?? undefined);
  if (logoAsset) {
    embed.setAuthor({
      name: `${STORE_BRAND.name} • ${STORE_BRAND.tagline}`,
      iconURL: logoAsset.url,
    });
    if (logoAsset.file) {
      files.push(logoAsset.file);
    }
  }

  const avatarUrl = member.user.displayAvatarURL({ size: 256 });
  if (avatarUrl) {
    embed.setThumbnail(avatarUrl);
  }

  const thinBanner = resolveThinBannerAsset();
  if (thinBanner) {
    embed.setImage(thinBanner.url);
    if (thinBanner.file) {
      files.push(thinBanner.file);
    }
  }

  const buttons: ButtonBuilder[] = [
    new ButtonBuilder()
      .setCustomId(buildCustomId({ domain: 'shop', action: 'refresh' }))
      .setLabel('Order Sekarang')
      .setEmoji(GUILD_EMOJIS.shoppingCart.button)
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(buildCustomId({ domain: 'support', action: 'open' }))
      .setLabel('Buka Support')
      .setEmoji(GUILD_EMOJIS.ticket.button)
      .setStyle(ButtonStyle.Secondary),
  ];

  if (settings?.vouchChannelId) {
    buttons.push(
      new ButtonBuilder()
        .setStyle(ButtonStyle.Link)
        .setLabel('Lihat Testimoni')
        .setEmoji(GUILD_EMOJIS.verified.button)
        .setURL(`https://discord.com/channels/${guildId}/${settings.vouchChannelId}`),
    );
  }

  if (payoutCheckChannelId) {
    buttons.push(
      new ButtonBuilder()
        .setStyle(ButtonStyle.Link)
        .setLabel('Cek Payout Grup')
        .setEmoji(GUILD_EMOJIS.roblox.button)
        .setURL(`https://discord.com/channels/${guildId}/${payoutCheckChannelId}`),
    );
  }

  const components = [new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons.slice(0, 5))];

  return {
    content: `Selamat datang <@${member.id}>!`,
    embed,
    components,
    files,
  };
}

export class WelcomeMemberHandler {
  private readonly client: Client;
  private readonly settingsRepo: GuildSettingsRepository;
  private readonly logger: Logger;
  private readonly targetGuildId: string;
  private readonly welcomeChannelId: string | null;
  private readonly autoRoleIds: readonly string[];
  private readonly payoutCheckChannelId: string | null;
  private readonly dmEnabled: boolean;

  public constructor(params: {
    client: Client;
    settingsRepo: GuildSettingsRepository;
    logger: Logger;
    targetGuildId: string;
    welcomeChannelId?: string | null;
    autoRoleIds?: readonly string[];
    payoutCheckChannelId?: string | null;
    dmEnabled?: boolean;
  }) {
    this.client = params.client;
    this.settingsRepo = params.settingsRepo;
    this.logger = params.logger;
    this.targetGuildId = params.targetGuildId;
    this.welcomeChannelId = params.welcomeChannelId ?? null;
    this.autoRoleIds = params.autoRoleIds ?? [];
    this.payoutCheckChannelId = params.payoutCheckChannelId ?? null;
    this.dmEnabled = params.dmEnabled ?? false;
  }

  public get isEnabled(): boolean {
    return this.welcomeChannelId !== null || this.autoRoleIds.length > 0;
  }

  public async handleMemberJoin(
    member: GuildMember | WelcomeMemberLike,
  ): Promise<WelcomeHandleResult> {
    if (!this.isEnabled || member.user.bot || member.guild.id !== this.targetGuildId) {
      return {
        handled: false,
        assignedRoles: [],
        failedRoles: [],
        welcomeCardSent: false,
        dmSent: false,
      };
    }

    const assignedRoles: string[] = [];
    const failedRoles: string[] = [];

    for (const roleId of this.autoRoleIds) {
      if (member.roles.cache?.has(roleId)) {
        continue;
      }
      try {
        await member.roles.add(roleId, 'TOKO ACIL Auto-Role untuk member baru');
        assignedRoles.push(roleId);
      } catch (error) {
        failedRoles.push(roleId);
        this.logger.warn(
          { err: error, memberId: member.id, roleId },
          'Failed to assign welcome auto-role (check Manage Roles permission and role hierarchy)',
        );
      }
    }

    const settings = this.settingsRepo.findByGuildId(member.guild.id);
    let welcomeCardSent = false;

    if (this.welcomeChannelId) {
      try {
        const channel = await this.client.channels.fetch(this.welcomeChannelId);
        if (channel && 'send' in channel && typeof channel.send === 'function') {
          const payload = buildWelcomeCardPayload({
            member,
            settings,
            payoutCheckChannelId: this.payoutCheckChannelId,
          });
          await channel.send({
            content: payload.content,
            embeds: [payload.embed],
            components: payload.components,
            files: payload.files,
          });
          welcomeCardSent = true;
        }
      } catch (error) {
        this.logger.warn(
          { err: error, memberId: member.id, welcomeChannelId: this.welcomeChannelId },
          'Failed to send welcome card message',
        );
      }
    }

    let dmSent = false;
    if (this.dmEnabled && typeof member.user.send === 'function') {
      try {
        const dmPayload = buildWelcomeCardPayload({
          member,
          settings,
          payoutCheckChannelId: this.payoutCheckChannelId,
        });
        await member.user.send({
          embeds: [dmPayload.embed],
          components: dmPayload.components,
          files: dmPayload.files,
        });
        dmSent = true;
      } catch {
        // Ignore closed DMs silently
      }
    }

    this.logger.info(
      {
        guildId: member.guild.id,
        memberId: member.id,
        assignedRoles,
        failedRoles,
        welcomeCardSent,
        dmSent,
      },
      'Processed new guild member welcome & auto-role',
    );

    return {
      handled: true,
      assignedRoles,
      failedRoles,
      welcomeCardSent,
      dmSent,
    };
  }
}
