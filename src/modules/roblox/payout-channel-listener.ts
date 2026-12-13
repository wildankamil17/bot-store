import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  type AttachmentBuilder,
  type Message,
} from 'discord.js';
import type { Logger } from 'pino';
import type { RobloxGroupRecord } from '../../repositories/roblox-group-repository.js';
import type {
  GroupEligibilityDetail,
  RobloxPayoutService,
  UserPayoutEligibilityReport,
} from '../../services/roblox-payout-service.js';
import {
  createErrorEmbed,
  createStoreEmbed,
  decorateEmbedWithBrand,
} from '../../ui/embeds/base-embed.js';
import { STORE_BRAND, formatWib } from '../../utils/format.js';
import { GUILD_EMOJIS } from '../../utils/guild-emojis.js';
import {
  buildRobloxGroupUrl,
  buildRobloxProfileUrl,
  extractRobloxLookupQuery,
} from './roblox-api-client.js';

export interface PayoutCheckMessageLike {
  id: string;
  guildId: string | null;
  channelId: string;
  content: string;
  author: { id: string; bot: boolean; username?: string };
  channel?: { sendTyping?: () => Promise<unknown> };
  reply: (options: Parameters<Message['reply']>[0]) => Promise<unknown>;
  react?: (emoji: string) => Promise<unknown>;
}

export type PayoutChannelHandleOutcome =
  | {
      handled: false;
      reason: 'IGNORED' | 'WRONG_CHANNEL' | 'STAFF_NOTE' | 'CHAT_MESSAGE' | 'COOLDOWN';
    }
  | {
      handled: true;
      outcome: 'REPORT_SENT' | 'FORMAT_HINT' | 'USER_NOT_FOUND' | 'NO_GROUPS' | 'API_ERROR';
    };

export function formatDurationIndonesian(ms: number): string {
  const totalMinutes = Math.max(0, Math.floor(ms / 60_000));
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;

  if (days > 0) {
    return hours > 0 ? `${days} hari ${hours} jam` : `${days} hari`;
  }
  if (hours > 0) {
    return minutes > 0 ? `${hours} jam ${minutes} menit` : `${hours} jam`;
  }
  return `${Math.max(1, minutes)} menit`;
}

function formatGroupStatusBlock(detail: GroupEligibilityDetail): string {
  const header = `${GUILD_EMOJIS.roblox.tag} **${detail.groupName}** (\`${detail.robloxGroupId}\`)`;
  const roleLine = detail.roleName ? `• Role: **${detail.roleName}**` : null;

  if (
    detail.payoutStatus === 'AGE_REQUIREMENT_MET' ||
    detail.payoutStatus === 'ELIGIBLE_CONFIRMED'
  ) {
    const joinedLine = detail.joinedAtUtc
      ? `• Join sejak: **${formatWib(detail.joinedAtUtc)}** (${formatDurationIndonesian(
          detail.elapsedMs ?? 0,
        )})`
      : null;
    return [
      header,
      `${GUILD_EMOJIS.approved.tag} **SIAP PAYOUT** — Sudah memenuhi syarat **≥ ${detail.minimumDays} hari** di grup!`,
      joinedLine,
      roleLine,
    ]
      .filter((line): line is string => line !== null)
      .join('\n');
  }

  if (detail.payoutStatus === 'WAITING') {
    const elapsedText =
      detail.elapsedMs !== null ? formatDurationIndonesian(detail.elapsedMs) : '0 menit';
    const remainingText =
      detail.remainingMs !== null
        ? formatDurationIndonesian(detail.remainingMs)
        : 'Belum diketahui';
    const eligibleLine = detail.estimatedEligibleAtUtc
      ? `• Estimasi siap payout: **${formatWib(detail.estimatedEligibleAtUtc)}**`
      : null;
    const joinedLine = detail.joinedAtUtc
      ? `• Join sejak: **${formatWib(detail.joinedAtUtc)}** (${elapsedText} / ${detail.minimumDays} hari)`
      : null;

    return [
      header,
      `${GUILD_EMOJIS.pending.tag} **MASIH MENUNGGU** — Sisa waktu **${remainingText}** lagi`,
      joinedLine,
      eligibleLine,
      roleLine,
    ]
      .filter((line): line is string => line !== null)
      .join('\n');
  }

  if (detail.payoutStatus === 'NOT_MEMBER') {
    return [
      header,
      `${GUILD_EMOJIS.disapprove.tag} **BELUM JOIN GRUP** — Silakan join grup ini dulu lalu tunggu **${detail.minimumDays} hari**.`,
      `${GUILD_EMOJIS.link.tag} [Klik di sini untuk Join Grup](${detail.groupUrl})`,
    ].join('\n');
  }

  if (detail.payoutStatus === 'NEEDS_MANUAL_REVIEW') {
    const reasonHint =
      detail.errorCode === 'NO_API_KEY'
        ? 'Tanggal join belum terbaca karena `ROBLOX_OPEN_CLOUD_API_KEY` belum diisi di `.env`.'
        : detail.errorCode === 'OPEN_CLOUD_FORBIDDEN'
          ? 'API Key Open Cloud belum memiliki izin `group:read` untuk grup ini.'
          : 'Tanggal join sedang tidak bisa dibaca dari Roblox.';
    return [
      header,
      `${GUILD_EMOJIS.warning.tag} **SUDAH JOIN GRUP** (Perlu cek manual umur 14 hari)`,
      roleLine,
      `• Info: ${reasonHint}`,
    ]
      .filter((line): line is string => line !== null)
      .join('\n');
  }

  return [
    header,
    `${GUILD_EMOJIS.warning.tag} **GAGAL DICEK** — Server Roblox sedang sibuk, silakan coba lagi sebentar.`,
  ].join('\n');
}

export function buildPayoutEligibilityEmbed(report: UserPayoutEligibilityReport): {
  embed: EmbedBuilder;
  components: ActionRowBuilder<ButtonBuilder>[];
} {
  const readyCount = report.groups.filter(
    (g) => g.payoutStatus === 'AGE_REQUIREMENT_MET' || g.payoutStatus === 'ELIGIBLE_CONFIRMED',
  ).length;
  const waitingCount = report.groups.filter((g) => g.payoutStatus === 'WAITING').length;
  const memberOnlyCount = report.groups.filter(
    (g) => g.payoutStatus === 'NEEDS_MANUAL_REVIEW',
  ).length;

  let color: number;
  let summaryLine: string;

  if (readyCount > 0) {
    color = STORE_BRAND.successColorInt;
    summaryLine = `${GUILD_EMOJIS.approved.tag} **SIAP PAYOUT** di **${readyCount} dari ${report.groups.length}** grup terdaftar!`;
  } else if (waitingCount > 0) {
    color = STORE_BRAND.warningColorInt;
    summaryLine = `${GUILD_EMOJIS.pending.tag} **MASIH MENUNGGU** syarat **${report.minimumDays} hari** join grup.`;
  } else if (memberOnlyCount > 0) {
    color = STORE_BRAND.warningColorInt;
    summaryLine = `${GUILD_EMOJIS.warning.tag} **SUDAH JOIN GRUP** (tanggal join belum tersedia via API).`;
  } else {
    color = STORE_BRAND.errorColorInt;
    summaryLine = `${GUILD_EMOJIS.disapprove.tag} **BELUM JOIN GRUP** — silakan join grup toko terlebih dahulu.`;
  }

  const profileUrl = buildRobloxProfileUrl(report.user.id);
  const displayNamePart =
    report.user.displayName && report.user.displayName !== report.user.username
      ? ` (${report.user.displayName})`
      : '';
  const bannedWarning = report.user.isBanned
    ? `\n${GUILD_EMOJIS.warning.tag} **Perhatian:** Akun Roblox ini terdeteksi sedang terbanned.`
    : '';

  const groupBlocks = report.groups.map(formatGroupStatusBlock).join('\n\n');

  const embed = new EmbedBuilder()
    .setColor(color)
    .setTitle('Hasil Cek Eligible Payout Grup Roblox')
    .setDescription(
      [
        `${GUILD_EMOJIS.user.tag} **Akun:** [\`@${report.user.username}\`](${profileUrl})${displayNamePart} • ID \`${report.user.id}\``,
        `${GUILD_EMOJIS.robux.tag} **Ringkasan:** ${summaryLine}${bannedWarning}`,
        '',
        groupBlocks,
        '',
        `_Catatan: Syarat umur grup standar Roblox adalah **${report.minimumDays} hari** sejak tanggal join. Kelayakan akhir tetap mengikuti kebijakan sistem payout Roblox._`,
      ].join('\n'),
    )
    .setFooter({ text: STORE_BRAND.footerText })
    .setTimestamp(new Date(report.checkedAtUtc));

  if (report.user.avatarUrl) {
    embed.setThumbnail(report.user.avatarUrl);
  }

  // Link buttons to groups (prioritize groups not joined yet, up to 5 per Discord row)
  const prioritizedGroups = [...report.groups].sort((a, b) => {
    const aNotMember = a.payoutStatus === 'NOT_MEMBER' ? 0 : 1;
    const bNotMember = b.payoutStatus === 'NOT_MEMBER' ? 0 : 1;
    return aNotMember - bNotMember;
  });

  const linkButtons = prioritizedGroups.slice(0, 5).map((g) => {
    const prefix = g.payoutStatus === 'NOT_MEMBER' ? 'Join ' : 'Buka ';
    return new ButtonBuilder()
      .setStyle(ButtonStyle.Link)
      .setLabel(`${prefix}${g.groupName}`.slice(0, 80))
      .setURL(g.groupUrl);
  });

  const components =
    linkButtons.length > 0
      ? [new ActionRowBuilder<ButtonBuilder>().addComponents(...linkButtons)]
      : [];

  return { embed, components };
}

export function buildPayoutChannelGuideMessage(params: {
  groups: readonly RobloxGroupRecord[];
  minimumDays: number;
  hasOpenCloudApiKey: boolean;
  brandColorHex?: string | null;
  logoUrl?: string | null;
  bannerUrl?: string | null;
}): {
  embed: EmbedBuilder;
  components: ActionRowBuilder<ButtonBuilder>[];
  files: AttachmentBuilder[];
} {
  const groupList =
    params.groups.length > 0
      ? params.groups
          .map(
            (g, index) =>
              `${index + 1}. ${GUILD_EMOJIS.roblox.tag} **${g.nameSnapshot}** (\`${g.robloxGroupId}\`) — [Join Grup](${buildRobloxGroupUrl(g.robloxGroupId)})`,
          )
          .join('\n')
      : '_Belum ada grup Roblox terdaftar. Admin silakan gunakan `/grup-roblox tambah`._';

  const modeNote = params.hasOpenCloudApiKey
    ? `${GUILD_EMOJIS.approved.tag} Mode Akurat Aktif — Menampilkan tanggal join & hitung mundur **${params.minimumDays} hari**.`
    : `${GUILD_EMOJIS.warning.tag} Mode Dasar — Cek status join grup (isi \`ROBLOX_OPEN_CLOUD_API_KEY\` di \`.env\` agar tanggal join & hitung mundur ${params.minimumDays} hari tampil otomatis).`;

  const embed = createStoreEmbed({
    title: 'Cek Eligible Payout Grup Roblox',
    description: [
      `${GUILD_EMOJIS.robux.tag} **Mau beli Robux Via Grup / Payout?** Cek dulu apakah akun Roblox kamu sudah memenuhi syarat **${params.minimumDays} hari** di grup kami!`,
      '',
      `${GUILD_EMOJIS.arrow.tag} **Cara Cek (Tanpa Slash Command):**`,
      `Cukup **ketik langsung username Roblox** kamu di channel ini, contoh:`,
      '```',
      'willnotshine',
      '```',
      `Bot akan otomatis membalas status keanggotaan & estimasi tanggal siap payout kamu.`,
      '',
      `${GUILD_EMOJIS.pinned.tag} **Daftar Grup Roblox Resmi ${STORE_BRAND.name}:**`,
      groupList,
      '',
      modeNote,
      `${GUILD_EMOJIS.shield.tag} **Keamanan:** Bot hanya membaca data publik/Open Cloud resmi — kami **TIDAK PERNAH** meminta password atau cookie akun Roblox kamu.`,
    ].join('\n'),
    brandColorHex: params.brandColorHex,
  });

  const files = decorateEmbedWithBrand(embed, {
    settings: { logoUrl: params.logoUrl, bannerUrl: params.bannerUrl },
    banner: 'thin',
    logo: true,
  });

  const linkButtons = params.groups
    .slice(0, 5)
    .map((g) =>
      new ButtonBuilder()
        .setStyle(ButtonStyle.Link)
        .setLabel(`Join ${g.nameSnapshot}`.slice(0, 80))
        .setURL(buildRobloxGroupUrl(g.robloxGroupId)),
    );

  const components =
    linkButtons.length > 0
      ? [new ActionRowBuilder<ButtonBuilder>().addComponents(...linkButtons)]
      : [];

  return { embed, components, files };
}

export class RobloxPayoutChannelListener {
  private readonly payoutService: RobloxPayoutService;
  private readonly logger: Logger;
  private readonly targetGuildId: string;
  private readonly payoutChannelId: string | null;
  private readonly cooldownMs: number;
  private readonly lastCheckByUser = new Map<string, number>();

  public constructor(params: {
    payoutService: RobloxPayoutService;
    logger: Logger;
    targetGuildId: string;
    payoutChannelId?: string | null;
    cooldownSeconds?: number;
  }) {
    this.payoutService = params.payoutService;
    this.logger = params.logger;
    this.targetGuildId = params.targetGuildId;
    this.payoutChannelId = params.payoutChannelId ?? null;
    this.cooldownMs = Math.max(1, params.cooldownSeconds ?? 5) * 1000;
  }

  public get channelId(): string | null {
    return this.payoutChannelId;
  }

  public async handleMessage(message: PayoutCheckMessageLike): Promise<PayoutChannelHandleOutcome> {
    if (!this.payoutChannelId) {
      return { handled: false, reason: 'WRONG_CHANNEL' };
    }
    if (message.author.bot || !message.guildId || message.guildId !== this.targetGuildId) {
      return { handled: false, reason: 'IGNORED' };
    }
    if (message.channelId !== this.payoutChannelId) {
      return { handled: false, reason: 'WRONG_CHANNEL' };
    }

    const content = message.content.trim();
    if (!content) {
      return { handled: false, reason: 'IGNORED' };
    }

    // Allow staff/admin to write notes/announcements starting with // or !
    if (content.startsWith('//') || content.startsWith('!')) {
      return { handled: false, reason: 'STAFF_NOTE' };
    }

    const parsed = extractRobloxLookupQuery(content);
    if (!parsed) {
      // Only reply with format hint if user sent a single-token input (likely a mistyped username)
      if (!/\s/.test(content)) {
        await message.reply({
          embeds: [
            createErrorEmbed(
              'Format Username Tidak Valid',
              `${GUILD_EMOJIS.warning.tag} Ketik **username Roblox** (3–20 huruf, angka, atau underscore \`_\`) atau **User ID** angka saja.\nContoh: \`willnotshine\``,
            ),
          ],
          allowedMentions: { repliedUser: false },
        });
        return { handled: true, outcome: 'FORMAT_HINT' };
      }
      return { handled: false, reason: 'CHAT_MESSAGE' };
    }

    const nowMs = Date.now();
    const lastMs = this.lastCheckByUser.get(message.author.id) ?? 0;
    if (nowMs - lastMs < this.cooldownMs) {
      await message.react?.('⏳').catch(() => undefined);
      return { handled: false, reason: 'COOLDOWN' };
    }
    this.lastCheckByUser.set(message.author.id, nowMs);

    await message.channel?.sendTyping?.().catch(() => undefined);

    const result = await this.payoutService.checkUserEligibility(message.guildId, content);
    if (!result.ok) {
      const title =
        result.reason === 'USER_NOT_FOUND'
          ? 'Akun Roblox Tidak Ditemukan'
          : result.reason === 'NO_GROUPS_REGISTERED'
            ? 'Grup Roblox Belum Didaftarkan'
            : 'Gagal Menghubungi Server Roblox';
      await message.reply({
        embeds: [createErrorEmbed(title, `${GUILD_EMOJIS.disapprove.tag} ${result.message}`)],
        allowedMentions: { repliedUser: false },
      });

      return {
        handled: true,
        outcome:
          result.reason === 'USER_NOT_FOUND'
            ? 'USER_NOT_FOUND'
            : result.reason === 'NO_GROUPS_REGISTERED'
              ? 'NO_GROUPS'
              : 'API_ERROR',
      };
    }

    const { embed, components } = buildPayoutEligibilityEmbed(result.report);

    await message.reply({
      embeds: [embed],
      components,
      allowedMentions: { repliedUser: false },
    });

    this.logger.info(
      {
        guildId: message.guildId,
        channelId: message.channelId,
        requesterId: message.author.id,
        robloxUserId: result.report.user.id,
        robloxUsername: result.report.user.username,
        groupsChecked: result.report.groups.length,
      },
      'Replied with Roblox group payout eligibility report',
    );

    return { handled: true, outcome: 'REPORT_SENT' };
  }
}
