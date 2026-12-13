import { ChannelType, type Client, type TextChannel } from 'discord.js';
import type { Logger } from 'pino';
import { createSuccessEmbed } from '../../ui/embeds/base-embed.js';
import { STORE_BRAND, formatIdr } from '../../utils/format.js';

export interface VipTierConfig {
  name: string;
  minSpentIdr: number;
  roleId: string;
}

export interface VipTierProgress {
  currentTier: VipTierConfig | null;
  nextTier: VipTierConfig | null;
  remainingToNextIdr: number | null;
}

export interface VipTierSyncOutcome {
  upgraded: boolean;
  currentTier: VipTierConfig | null;
  removedRoleIds: string[];
}

const SNOWFLAKE_PATTERN = /^\d{17,20}$/;

/**
 * Parses VIP_TIERS env value in format:
 *   "Silver:100000:111111111111111111,Gold:500000:222222222222222222"
 * Returns tiers sorted ascending by minSpentIdr.
 */
export function parseVipTiersConfig(raw: string | undefined | null):
  | {
      ok: true;
      tiers: VipTierConfig[];
    }
  | {
      ok: false;
      error: string;
    } {
  if (!raw || raw.trim() === '') {
    return { ok: true, tiers: [] };
  }

  const entries = raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  const tiers: VipTierConfig[] = [];
  const seenRoleIds = new Set<string>();
  const seenNames = new Set<string>();

  for (let idx = 0; idx < entries.length; idx += 1) {
    const entry = entries[idx]!;
    const parts = entry.split(':').map((p) => p.trim());
    if (parts.length !== 3) {
      return {
        ok: false,
        error: `entry #${idx + 1} must use format Name:MinIdr:RoleId`,
      };
    }

    const [name, minRaw, roleId] = parts as [string, string, string];
    if (name.length === 0 || name.length > 40) {
      return {
        ok: false,
        error: `entry #${idx + 1} tier name must be 1-40 characters`,
      };
    }
    const cleanDigits = minRaw.replace(/[._\s]/g, '');
    if (!/^\d+$/.test(cleanDigits)) {
      return {
        ok: false,
        error: `entry #${idx + 1} minimum spend must be a positive integer IDR`,
      };
    }
    const minSpentIdr = Number.parseInt(cleanDigits, 10);
    if (!Number.isSafeInteger(minSpentIdr) || minSpentIdr < 1) {
      return {
        ok: false,
        error: `entry #${idx + 1} minimum spend must be >= 1 IDR`,
      };
    }
    if (!SNOWFLAKE_PATTERN.test(roleId)) {
      return {
        ok: false,
        error: `entry #${idx + 1} roleId must be a valid Discord snowflake (17-20 digits)`,
      };
    }

    const nameKey = name.toLowerCase();
    if (seenNames.has(nameKey)) {
      return {
        ok: false,
        error: `duplicate tier name "${name}"`,
      };
    }
    if (seenRoleIds.has(roleId)) {
      return {
        ok: false,
        error: `duplicate tier roleId "${roleId}"`,
      };
    }

    seenNames.add(nameKey);
    seenRoleIds.add(roleId);
    tiers.push({ name, minSpentIdr, roleId });
  }

  tiers.sort((a, b) => a.minSpentIdr - b.minSpentIdr);
  return { ok: true, tiers };
}

export function resolveVipTierForSpend(
  tiers: readonly VipTierConfig[],
  totalSpentIdr: number,
): VipTierProgress {
  if (tiers.length === 0) {
    return { currentTier: null, nextTier: null, remainingToNextIdr: null };
  }

  const sorted = [...tiers].sort((a, b) => a.minSpentIdr - b.minSpentIdr);
  let currentTier: VipTierConfig | null = null;
  let nextTier: VipTierConfig | null = null;

  for (const tier of sorted) {
    if (totalSpentIdr >= tier.minSpentIdr) {
      currentTier = tier;
    } else if (!nextTier) {
      nextTier = tier;
    }
  }

  const remainingToNextIdr = nextTier ? Math.max(0, nextTier.minSpentIdr - totalSpentIdr) : null;
  return { currentTier, nextTier, remainingToNextIdr };
}

export async function syncCustomerVipTier(params: {
  client: Client;
  logger: Logger;
  tiers: readonly VipTierConfig[];
  replaceLowerRoles: boolean;
  guildId: string;
  customerDiscordId: string;
  totalSpentIdr: number;
  ticketChannelId?: string | null;
}): Promise<VipTierSyncOutcome> {
  if (params.tiers.length === 0) {
    return { upgraded: false, currentTier: null, removedRoleIds: [] };
  }

  const progress = resolveVipTierForSpend(params.tiers, params.totalSpentIdr);
  const { currentTier, nextTier, remainingToNextIdr } = progress;
  if (!currentTier) {
    return { upgraded: false, currentTier: null, removedRoleIds: [] };
  }

  try {
    const guild = await params.client.guilds.fetch(params.guildId);
    const member = await guild.members.fetch(params.customerDiscordId);

    const alreadyHasTierRole = member.roles.cache.has(currentTier.roleId);
    let upgraded = false;
    if (!alreadyHasTierRole) {
      await member.roles.add(
        currentTier.roleId,
        `TOKO ACIL VIP Tier: ${currentTier.name} (${formatIdr(params.totalSpentIdr)})`,
      );
      upgraded = true;
    }

    const removedRoleIds: string[] = [];
    if (params.replaceLowerRoles) {
      for (const tier of params.tiers) {
        if (tier.roleId !== currentTier.roleId && member.roles.cache.has(tier.roleId)) {
          await member.roles.remove(
            tier.roleId,
            `TOKO ACIL replaced lower VIP tier with ${currentTier.name}`,
          );
          removedRoleIds.push(tier.roleId);
        }
      }
    }

    if (upgraded && params.ticketChannelId) {
      try {
        const fetched = await params.client.channels.fetch(params.ticketChannelId);
        if (fetched && fetched.type === ChannelType.GuildText) {
          const nextLine =
            nextTier && remainingToNextIdr !== null
              ? `\n• Belanja **${formatIdr(remainingToNextIdr)}** lagi untuk naik ke tier **${nextTier.name}**!`
              : '\n• Anda sudah mencapai **Tier Tertinggi** di TOKO ACIL! 👑';

          await (fetched as TextChannel).send({
            content: `<@${params.customerDiscordId}>`,
            embeds: [
              createSuccessEmbed(
                `🎉 Selamat Naik Tier Member — ${currentTier.name}!`,
                [
                  `Terima kasih telah menjadi pelanggan setia **${STORE_BRAND.name}**!`,
                  '',
                  `• **Tier Baru:** <@&${currentTier.roleId}> (**${currentTier.name}**)`,
                  `• **Total Belanja Terverifikasi:** **${formatIdr(params.totalSpentIdr)}**`,
                  nextLine,
                ].join('\n'),
              ),
            ],
          });
        }
      } catch (notifyErr) {
        params.logger.warn(
          { err: notifyErr, ticketChannelId: params.ticketChannelId },
          'Failed to post VIP tier upgrade congratulations in ticket channel',
        );
      }
    }

    return { upgraded, currentTier, removedRoleIds };
  } catch (error) {
    params.logger.warn(
      {
        err: error,
        guildId: params.guildId,
        customerDiscordId: params.customerDiscordId,
        tierName: currentTier.name,
        roleId: currentTier.roleId,
      },
      'Failed to sync VIP tier role (verify bot has ManageRoles and sits above VIP roles in hierarchy)',
    );
    return { upgraded: false, currentTier, removedRoleIds: [] };
  }
}
