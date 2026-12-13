import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  ModalBuilder,
  PermissionFlagsBits,
  TextInputBuilder,
  TextInputStyle,
  type AttachmentBuilder,
  type Client,
  type EmbedBuilder,
  type OverwriteResolvable,
  type TextChannel,
} from 'discord.js';
import { buildCustomId } from '../../interactions/custom-id.js';
import type { GuildSettings } from '../../repositories/guild-settings-repository.js';
import type {
  RekberFeePayer,
  RekberStatus,
  RekberTicketRecord,
} from '../../repositories/rekber-repository.js';
import { computeRekberTotals, type RekberFeeTier } from '../../services/rekber-service.js';
import { createStoreEmbed, decorateEmbedWithBrand } from '../../ui/embeds/base-embed.js';
import { STORE_BRAND, formatIdr, formatWib } from '../../utils/format.js';
import { GUILD_EMOJIS } from '../../utils/guild-emojis.js';

function formatFeePayerLabel(feePayer: RekberFeePayer): string {
  if (feePayer === 'BUYER') return 'Ditanggung Pembeli';
  if (feePayer === 'SELLER') return 'Ditanggung Penjual';
  return 'Bagi Dua (50% / 50%)';
}

function formatRekberStatusLine(status: RekberStatus): string {
  if (status === 'OPEN') {
    return `${GUILD_EMOJIS.pending.tag} **MENUNGGU DANA MASUK**`;
  }
  if (status === 'FUNDS_HELD') {
    return `${GUILD_EMOJIS.shield.tag} **DANA DIPEGANG MIDDLEMAN** (Aman untuk serah terima barang)`;
  }
  if (status === 'COMPLETED') {
    return `${GUILD_EMOJIS.approved.tag} **SELESAI** (Dana telah dicairkan ke Penjual)`;
  }
  return `${GUILD_EMOJIS.disapprove.tag} **DIBATALKAN**`;
}

export function formatFeeTiersTable(tiers: readonly RekberFeeTier[]): string {
  const lines: string[] = [];
  let prev = 0;
  for (const tier of tiers) {
    const rangeLabel =
      prev === 0
        ? `s/d ${formatIdr(tier.maxAmountIdr)}`
        : `${formatIdr(prev + 1)} s/d ${formatIdr(tier.maxAmountIdr)}`;
    lines.push(`• ${rangeLabel}: **${formatIdr(tier.feeIdr)}**`);
    prev = tier.maxAmountIdr;
  }
  if (prev > 0) {
    lines.push(`• Di atas ${formatIdr(prev)}: **2%** (dibulatkan ke Rp1.000)`);
  }
  return lines.join('\n');
}

export function buildRekberPanelMessage(params: {
  settings: GuildSettings | null;
  tiers: readonly RekberFeeTier[];
}): {
  embed: EmbedBuilder;
  components: ActionRowBuilder<ButtonBuilder>[];
  files: AttachmentBuilder[];
} {
  const embed = createStoreEmbed({
    title: `Layanan Rekber & Middleman Resmi ${STORE_BRAND.name}`,
    description: [
      `${GUILD_EMOJIS.shield.tag} Mau transaksi item, jasa, atau akun antar member dengan aman? Gunakan **Middleman resmi ${STORE_BRAND.name}** agar terhindar dari penipuan.`,
      '',
      `${GUILD_EMOJIS.rules.tag} **Alur Transaksi Rekber:**`,
      `1. Klik tombol **Buka Tiket Rekber** lalu isi data lawan transaksi, barang, dan nominal.`,
      `2. Pembeli transfer dana + fee ke rekening/QRIS resmi Middleman di dalam tiket.`,
      `3. Setelah Middleman menandai **Dana Sudah Masuk**, Penjual menyerahkan barang/akun ke Pembeli.`,
      `4. Pembeli & Penjual klik tombol **Konfirmasi**, lalu Middleman langsung mencairkan dana ke Penjual.`,
      '',
      `${GUILD_EMOJIS.pricetag.tag} **Daftar Tarif Fee Rekber:**`,
      formatFeeTiersTable(params.tiers),
      '',
      `${GUILD_EMOJIS.warning.tag} **Penting:** Selalu pastikan transaksi berlangsung di dalam channel tiket resmi yang dibuat bot **${STORE_BRAND.name}**.`,
    ].join('\n'),
    brandColorHex: params.settings?.brandColorHex,
  });

  const files = decorateEmbedWithBrand(embed, {
    settings: params.settings,
    banner: 'thin',
    logo: true,
  });

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(buildCustomId({ domain: 'rekber', action: 'open' }))
      .setLabel('Buka Tiket Rekber')
      .setEmoji(GUILD_EMOJIS.shield.button)
      .setStyle(ButtonStyle.Primary),
  );

  return { embed, components: [row], files };
}

export function buildRekberPreTicketModal(): ModalBuilder {
  const modal = new ModalBuilder()
    .setCustomId(buildCustomId({ domain: 'rekber', action: 'create_submit' }))
    .setTitle('Formulir Buka Tiket Rekber');

  const counterpartyInput = new TextInputBuilder()
    .setCustomId('rekber_counterparty')
    .setLabel('Lawan Transaksi (Discord ID / Username)')
    .setPlaceholder('Contoh: 424625877792456715 atau nama_discord')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(64);

  const roleInput = new TextInputBuilder()
    .setCustomId('rekber_my_role')
    .setLabel('Peran Kamu (ketik: Pembeli atau Penjual)')
    .setPlaceholder('Pembeli')
    .setValue('Pembeli')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(20);

  const itemInput = new TextInputBuilder()
    .setCustomId('rekber_item')
    .setLabel('Barang / Jasa yang Ditransaksikan')
    .setPlaceholder('Contoh: Akun Blox Fruits Max + CDK')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(200);

  const amountInput = new TextInputBuilder()
    .setCustomId('rekber_amount')
    .setLabel('Nominal Transaksi (Rupiah)')
    .setPlaceholder('Contoh: 250000')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(15);

  const feePayerInput = new TextInputBuilder()
    .setCustomId('rekber_fee_payer')
    .setLabel('Penanggung Fee (Pembeli / Penjual / Bagi 2)')
    .setPlaceholder('Pembeli')
    .setValue('Pembeli')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(20);

  return modal.addComponents(
    new ActionRowBuilder<TextInputBuilder>().addComponents(counterpartyInput),
    new ActionRowBuilder<TextInputBuilder>().addComponents(roleInput),
    new ActionRowBuilder<TextInputBuilder>().addComponents(itemInput),
    new ActionRowBuilder<TextInputBuilder>().addComponents(amountInput),
    new ActionRowBuilder<TextInputBuilder>().addComponents(feePayerInput),
  );
}

export function buildRekberTicketCard(
  ticket: RekberTicketRecord,
  settings: GuildSettings | null,
): EmbedBuilder {
  const totals = computeRekberTotals(ticket.amountIdr, ticket.feeIdr, ticket.feePayer);

  const buyerConfirmTag = ticket.buyerConfirmed
    ? `${GUILD_EMOJIS.approved.tag} Sudah Konfirmasi`
    : `${GUILD_EMOJIS.pending.tag} Belum Konfirmasi`;
  const sellerConfirmTag = ticket.sellerConfirmed
    ? `${GUILD_EMOJIS.approved.tag} Sudah Konfirmasi`
    : `${GUILD_EMOJIS.pending.tag} Belum Konfirmasi`;

  const middlemanLine = ticket.middlemanDiscordId
    ? `<@${ticket.middlemanDiscordId}>`
    : '_Belum diambil staff (klik Claim Middleman)_';

  return createStoreEmbed({
    title: `Tiket Rekber ${ticket.rekberCode}`,
    description: [
      `${formatRekberStatusLine(ticket.status)}`,
      '',
      `${GUILD_EMOJIS.user.tag} **Pembeli:** <@${ticket.buyerDiscordId}>`,
      `${GUILD_EMOJIS.member.tag} **Penjual:** <@${ticket.sellerDiscordId}>`,
      `${GUILD_EMOJIS.shield.tag} **Middleman:** ${middlemanLine}`,
      '',
      `${GUILD_EMOJIS.cart.tag} **Barang / Jasa:** ${ticket.itemSummary}`,
      `${GUILD_EMOJIS.payments.tag} **Nominal Transaksi:** **${formatIdr(ticket.amountIdr)}**`,
      `${GUILD_EMOJIS.pricetag.tag} **Fee Rekber:** **${formatIdr(ticket.feeIdr)}** (${formatFeePayerLabel(ticket.feePayer)})`,
      `${GUILD_EMOJIS.arrow.tag} **Total Transfer Pembeli:** **${formatIdr(totals.buyerTransfersIdr)}**`,
      `${GUILD_EMOJIS.arrow.tag} **Dana Diterima Penjual:** **${formatIdr(totals.sellerReceivesIdr)}**`,
      '',
      `${GUILD_EMOJIS.pinned.tag} **Konfirmasi Dua Pihak:**`,
      `• Pembeli: ${buyerConfirmTag}`,
      `• Penjual: ${sellerConfirmTag}`,
      ticket.closeReason ? `\n• Catatan Penutupan: ${ticket.closeReason}` : null,
      `\n_Dibuat pada ${formatWib(ticket.createdAt)}_`,
    ]
      .filter((line): line is string => line !== null)
      .join('\n'),
    brandColorHex: settings?.brandColorHex,
  });
}

export function buildRekberTicketButtons(
  ticket: RekberTicketRecord,
): ActionRowBuilder<ButtonBuilder>[] {
  const isClosed = ticket.status === 'COMPLETED' || ticket.status === 'CANCELLED';
  const canConfirm = ticket.status === 'FUNDS_HELD';
  const canComplete =
    ticket.status === 'FUNDS_HELD' && ticket.buyerConfirmed && ticket.sellerConfirmed;

  const partyRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(
        buildCustomId({ domain: 'rekber', action: 'confirm_buyer', entityId: String(ticket.id) }),
      )
      .setLabel(ticket.buyerConfirmed ? 'Pembeli Sudah Konfirmasi' : 'Konfirmasi Pembeli')
      .setEmoji(GUILD_EMOJIS.approved.button)
      .setStyle(ButtonStyle.Success)
      .setDisabled(!canConfirm || ticket.buyerConfirmed),
    new ButtonBuilder()
      .setCustomId(
        buildCustomId({ domain: 'rekber', action: 'confirm_seller', entityId: String(ticket.id) }),
      )
      .setLabel(ticket.sellerConfirmed ? 'Penjual Sudah Konfirmasi' : 'Konfirmasi Penjual')
      .setEmoji(GUILD_EMOJIS.approved.button)
      .setStyle(ButtonStyle.Success)
      .setDisabled(!canConfirm || ticket.sellerConfirmed),
  );

  const staffRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(
        buildCustomId({ domain: 'rekber', action: 'claim', entityId: String(ticket.id) }),
      )
      .setLabel(ticket.middlemanDiscordId ? 'Ganti Middleman' : 'Claim Middleman')
      .setEmoji(GUILD_EMOJIS.shield.button)
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(isClosed),
    new ButtonBuilder()
      .setCustomId(buildCustomId({ domain: 'rekber', action: 'hold', entityId: String(ticket.id) }))
      .setLabel('Dana Sudah Masuk')
      .setEmoji(GUILD_EMOJIS.payments.button)
      .setStyle(ButtonStyle.Primary)
      .setDisabled(ticket.status !== 'OPEN'),
    new ButtonBuilder()
      .setCustomId(
        buildCustomId({ domain: 'rekber', action: 'complete', entityId: String(ticket.id) }),
      )
      .setLabel('Selesaikan Rekber')
      .setEmoji(GUILD_EMOJIS.ticks.button)
      .setStyle(ButtonStyle.Success)
      .setDisabled(!canComplete),
    new ButtonBuilder()
      .setCustomId(
        buildCustomId({ domain: 'rekber', action: 'cancel', entityId: String(ticket.id) }),
      )
      .setLabel('Batalkan & Tutup')
      .setEmoji(GUILD_EMOJIS.disapprove.button)
      .setStyle(ButtonStyle.Danger)
      .setDisabled(isClosed),
  );

  return [partyRow, staffRow];
}

export async function createRekberTicketChannel(params: {
  client: Client;
  guildId: string;
  categoryId: string | null;
  ticket: RekberTicketRecord;
  settings: GuildSettings | null;
}): Promise<TextChannel> {
  const guild = await params.client.guilds.fetch(params.guildId);
  const botId = params.client.user?.id;

  const overwrites: OverwriteResolvable[] = [
    {
      id: guild.roles.everyone.id,
      deny: [PermissionFlagsBits.ViewChannel],
    },
    {
      id: params.ticket.buyerDiscordId,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.ReadMessageHistory,
      ],
    },
    {
      id: params.ticket.sellerDiscordId,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.ReadMessageHistory,
      ],
    },
  ];

  if (botId) {
    overwrites.push({
      id: botId,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ManageChannels,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.EmbedLinks,
        PermissionFlagsBits.ReadMessageHistory,
      ],
    });
  }

  for (const roleId of [
    params.settings?.staffRoleId,
    params.settings?.adminRoleId,
    params.settings?.ownerRoleId,
  ]) {
    if (roleId) {
      overwrites.push({
        id: roleId,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.AttachFiles,
          PermissionFlagsBits.EmbedLinks,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.ManageMessages,
        ],
      });
    }
  }

  const channel = await guild.channels.create({
    name: params.ticket.rekberCode,
    type: ChannelType.GuildText,
    parent: params.categoryId ?? undefined,
    topic: `Rekber ${params.ticket.rekberCode} | Pembeli: ${params.ticket.buyerDiscordId} | Penjual: ${params.ticket.sellerDiscordId}`,
    permissionOverwrites: overwrites,
    reason: `Tiket Rekber TOKO ACIL ${params.ticket.rekberCode}`,
  });

  return channel;
}
