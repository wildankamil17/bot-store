import {
  MessageType,
  type AttachmentBuilder,
  type Client,
  type EmbedBuilder,
  type GuildMember,
  type Message,
  type PartialGuildMember,
} from 'discord.js';
import type { Logger } from 'pino';
import type {
  GuildSettings,
  GuildSettingsRepository,
} from '../../repositories/guild-settings-repository.js';
import { createStoreEmbed } from '../../ui/embeds/base-embed.js';
import { resolveLogoAsset, resolveThinBannerAsset } from '../../utils/brand-assets.js';
import { STORE_BRAND } from '../../utils/format.js';
import { GUILD_EMOJIS } from '../../utils/guild-emojis.js';

const BOOST_MESSAGE_TYPES: ReadonlySet<MessageType> = new Set([
  MessageType.GuildBoost,
  MessageType.GuildBoostTier1,
  MessageType.GuildBoostTier2,
  MessageType.GuildBoostTier3,
]);

const DEDUP_WINDOW_MS = 60_000;

export interface BoosterMemberLike {
  id: string;
  premiumSince?: Date | null;
  user: {
    id: string;
    bot?: boolean;
    username: string;
    displayAvatarURL: (options?: { size?: 128 | 256 | 512 }) => string;
  };
  guild: {
    id: string;
    name: string;
    premiumSubscriptionCount?: number | null;
    premiumTier?: number | null;
  };
  roles: {
    cache?: { has: (roleId: string) => boolean };
    add: (roleId: string, reason?: string) => Promise<unknown>;
    remove?: (roleId: string, reason?: string) => Promise<unknown>;
  };
}

export interface BoosterHandleResult {
  handled: boolean;
  deduplicated?: boolean;
  assignedRoles: string[];
  cardSent: boolean;
}

export function buildBoosterAppreciationCard(params: {
  member: BoosterMemberLike;
  settings: GuildSettings | null;
  assignedRoleIds: readonly string[];
}): {
  content: string;
  embed: EmbedBuilder;
  files: AttachmentBuilder[];
} {
  const { member, settings, assignedRoleIds } = params;
  const files: AttachmentBuilder[] = [];
  const boostCount = member.guild.premiumSubscriptionCount ?? 0;
  const boostTier = member.guild.premiumTier ?? 0;

  const roleLine =
    assignedRoleIds.length > 0
      ? `${GUILD_EMOJIS.king.tag} **Reward Role Booster:** ${assignedRoleIds
          .map((id) => `<@&${id}>`)
          .join(', ')}`
      : null;

  const embed = createStoreEmbed({
    title: `Terima Kasih Telah Boost ${STORE_BRAND.name}!`,
    description: [
      `${GUILD_EMOJIS.thankYou.tag} Terima kasih banyak <@${member.id}> sudah melakukan **Nitro Boost** untuk server **${STORE_BRAND.name}** ${GUILD_EMOJIS.brand.tag}`,
      '',
      `${GUILD_EMOJIS.pinned.tag} **Status Boost Server Saat Ini:**`,
      `• Total Boost: **${boostCount} Boost**`,
      `• Level Server: **Level ${boostTier}**`,
      roleLine,
      '',
      `Dukungan kamu membantu server **${STORE_BRAND.name}** terus berkembang dan memberikan pelayanan terbaik.`,
    ]
      .filter((line): line is string => line !== null)
      .join('\n'),
    brandColorHex: settings?.brandColorHex,
  });

  const logoAsset = resolveLogoAsset(settings ?? undefined);
  if (logoAsset) {
    embed.setAuthor({
      name: `${STORE_BRAND.name} • Server Booster Appreciation`,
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

  return {
    content: `${GUILD_EMOJIS.thankYou.tag} Terima kasih <@${member.id}> telah boost **${STORE_BRAND.name}**!`,
    embed,
    files,
  };
}

export class ServerBoosterHandler {
  private readonly client: Client;
  private readonly settingsRepo: GuildSettingsRepository;
  private readonly logger: Logger;
  private readonly targetGuildId: string;
  private readonly boosterChannelId: string | null;
  private readonly rewardRoleIds: readonly string[];
  private readonly recentBoostByUser = new Map<string, number>();

  public constructor(params: {
    client: Client;
    settingsRepo: GuildSettingsRepository;
    logger: Logger;
    targetGuildId: string;
    boosterChannelId?: string | null;
    rewardRoleIds?: readonly string[];
  }) {
    this.client = params.client;
    this.settingsRepo = params.settingsRepo;
    this.logger = params.logger;
    this.targetGuildId = params.targetGuildId;
    this.boosterChannelId = params.boosterChannelId ?? null;
    this.rewardRoleIds = params.rewardRoleIds ?? [];
  }

  public get isEnabled(): boolean {
    return this.boosterChannelId !== null || this.rewardRoleIds.length > 0;
  }

  public async handleMemberUpdate(
    oldMember:
      GuildMember | PartialGuildMember | Pick<BoosterMemberLike, 'id' | 'premiumSince' | 'guild'>,
    newMember: GuildMember | BoosterMemberLike,
  ): Promise<BoosterHandleResult> {
    if (!this.isEnabled || newMember.guild.id !== this.targetGuildId) {
      return { handled: false, assignedRoles: [], cardSent: false };
    }

    const wasBoosting = Boolean(oldMember.premiumSince);
    const isBoostingNow = Boolean(newMember.premiumSince);

    if (!wasBoosting && isBoostingNow) {
      return this.processNewBoost(newMember);
    }

    // If boost expired and reward roles were configured, remove them cleanly
    if (wasBoosting && !isBoostingNow && this.rewardRoleIds.length > 0) {
      for (const roleId of this.rewardRoleIds) {
        if (newMember.roles.cache && !newMember.roles.cache.has(roleId)) {
          continue;
        }
        try {
          await newMember.roles.remove?.(roleId, 'TOKO ACIL Server Boost berakhir');
        } catch (error) {
          this.logger.warn(
            { err: error, memberId: newMember.id, roleId },
            'Failed to remove expired booster reward role',
          );
        }
      }
      return { handled: true, assignedRoles: [], cardSent: false };
    }

    return { handled: false, assignedRoles: [], cardSent: false };
  }

  public async handleBoostSystemMessage(message: Message): Promise<BoosterHandleResult> {
    if (!this.isEnabled || !message.guildId || message.guildId !== this.targetGuildId) {
      return { handled: false, assignedRoles: [], cardSent: false };
    }
    if (!BOOST_MESSAGE_TYPES.has(message.type)) {
      return { handled: false, assignedRoles: [], cardSent: false };
    }

    const member =
      message.member ??
      (await message.guild?.members.fetch(message.author.id).catch(() => null)) ??
      null;
    if (!member) {
      return { handled: false, assignedRoles: [], cardSent: false };
    }

    return this.processNewBoost(member);
  }

  public async processNewBoost(
    member: GuildMember | BoosterMemberLike,
    nowMs = Date.now(),
  ): Promise<BoosterHandleResult> {
    if (!this.isEnabled || member.user.bot || member.guild.id !== this.targetGuildId) {
      return { handled: false, assignedRoles: [], cardSent: false };
    }

    const lastBoostMs = this.recentBoostByUser.get(member.id) ?? 0;
    if (nowMs - lastBoostMs < DEDUP_WINDOW_MS) {
      return { handled: false, deduplicated: true, assignedRoles: [], cardSent: false };
    }
    this.recentBoostByUser.set(member.id, nowMs);

    const assignedRoles: string[] = [];
    for (const roleId of this.rewardRoleIds) {
      if (member.roles.cache?.has(roleId)) {
        assignedRoles.push(roleId);
        continue;
      }
      try {
        await member.roles.add(roleId, 'TOKO ACIL Reward Role untuk Server Booster');
        assignedRoles.push(roleId);
      } catch (error) {
        this.logger.warn(
          { err: error, memberId: member.id, roleId },
          'Failed to assign booster reward role (check Manage Roles permission and role hierarchy)',
        );
      }
    }

    let cardSent = false;
    if (this.boosterChannelId) {
      try {
        const channel = await this.client.channels.fetch(this.boosterChannelId);
        if (channel && 'send' in channel && typeof channel.send === 'function') {
          const settings = this.settingsRepo.findByGuildId(member.guild.id);
          const payload = buildBoosterAppreciationCard({
            member,
            settings,
            assignedRoleIds: assignedRoles,
          });
          await channel.send({
            content: payload.content,
            embeds: [payload.embed],
            files: payload.files,
          });
          cardSent = true;
        }
      } catch (error) {
        this.logger.warn(
          { err: error, memberId: member.id, boosterChannelId: this.boosterChannelId },
          'Failed to send server booster appreciation card',
        );
      }
    }

    this.logger.info(
      {
        guildId: member.guild.id,
        memberId: member.id,
        assignedRoles,
        cardSent,
      },
      'Processed server boost appreciation & reward',
    );

    return { handled: true, assignedRoles, cardSent };
  }
}
