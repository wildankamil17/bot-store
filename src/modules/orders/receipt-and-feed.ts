import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  ContainerBuilder,
  FileBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  SectionBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
  ThumbnailBuilder,
  type Client,
  type TextChannel,
} from 'discord.js';
import type { Logger } from 'pino';
import { buildCustomId } from '../../interactions/custom-id.js';
import type { GuildSettings } from '../../repositories/guild-settings-repository.js';
import type { OrderRecord } from '../../repositories/order-repository.js';
import type { ComponentsV2Payload } from '../../ui/components-v2/storefront-panels.js';
import { resolveLogoAsset, resolveMainBannerAsset } from '../../utils/brand-assets.js';
import { STORE_BRAND, formatIdr, formatWib, hexColorToInt } from '../../utils/format.js';
import { GUILD_EMOJIS } from '../../utils/guild-emojis.js';

export interface SalesFeedConfig {
  channelId: string | null;
  anonymizeBuyer: boolean;
}

function createDivider(): SeparatorBuilder {
  return new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);
}

function createBrandFooter(): TextDisplayBuilder {
  return new TextDisplayBuilder().setContent(`-# ${STORE_BRAND.footerText}`);
}

export function formatInvoiceNumber(orderId: number): string {
  return `INV-${String(orderId).padStart(5, '0')}`;
}

export function formatProcessDurationText(createdAtIso: string, deliveredAtIso: string): string {
  const startMs = Date.parse(createdAtIso);
  const endMs = Date.parse(deliveredAtIso);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return 'Instan (< 1 menit)';
  }
  const totalSeconds = Math.floor((endMs - startMs) / 1000);
  if (totalSeconds < 60) {
    return `${Math.max(1, totalSeconds)} detik`;
  }
  const minutes = Math.floor(totalSeconds / 60);
  if (minutes < 60) {
    return `${minutes} menit`;
  }
  const hours = Math.floor(minutes / 60);
  const remMin = minutes % 60;
  return remMin > 0 ? `${hours} jam ${remMin} menit` : `${hours} jam`;
}

/**
 * Official Digital Receipt / Invoice card (Components v2).
 *
 * - Ticket/staff copy: receipt details only (no secret codes, no buyer buttons).
 * - Buyer DM copy (`buyerDm: true`): ONE combined message = banner + receipt + secret codes
 *   (copyable code block + .txt file) + thank-you note + Vouch & Warranty Claim buttons.
 */
export function buildOfficialReceiptCard(params: {
  order: OrderRecord;
  settings: GuildSettings | null;
  deliveredAtIso?: string;
  deliveryReference?: string | null;
  deliveredPayloads?: readonly string[];
  buyerDm?: boolean;
}): ComponentsV2Payload {
  const deliveredAt = params.deliveredAtIso ?? params.order.updatedAt ?? new Date().toISOString();
  const files: AttachmentBuilder[] = [];
  const logo = resolveLogoAsset(params.settings ?? undefined);
  if (logo?.file) {
    files.push(logo.file);
  }

  const container = new ContainerBuilder().setAccentColor(STORE_BRAND.successColorInt);

  if (params.buyerDm) {
    const banner = resolveMainBannerAsset(params.settings ?? undefined);
    if (banner) {
      if (banner.file) {
        files.push(banner.file);
      }
      container.addMediaGalleryComponents(
        new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(banner.url)),
      );
    }
  }

  const invoiceNo = formatInvoiceNumber(params.order.id);
  const productDisplay = params.order.variantSnapshot
    ? `${params.order.productSnapshot} (${params.order.variantSnapshot})`
    : params.order.productSnapshot;
  const deliveryEmoji =
    params.order.deliveryMode === 'AUTO' ? GUILD_EMOJIS.bot.tag : GUILD_EMOJIS.verified.tag;
  const deliveryLabel =
    params.order.deliveryMode === 'AUTO' ? 'Pengiriman Otomatis' : 'Diproses Staff';

  const headerLines = [
    `## ${GUILD_EMOJIS.report.tag} STRUK RESMI — ${STORE_BRAND.name}`,
    `${GUILD_EMOJIS.approved.tag} **Status:** **LUNAS & TERKIRIM**`,
    `${GUILD_EMOJIS.ticketAlt.tag} **No. Invoice:** \`${invoiceNo}\``,
    `${GUILD_EMOJIS.timer.tag} **Tanggal:** ${formatWib(deliveredAt)}`,
  ];

  if (logo?.url) {
    container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(headerLines.join('\n')))
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(logo.url)),
    );
  } else {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(headerLines.join('\n')));
  }

  container.addSeparatorComponents(createDivider());

  const detailLines = [
    `${GUILD_EMOJIS.ticket.tag} **Kode Order:** \`${params.order.orderCode}\``,
    `${GUILD_EMOJIS.member.tag} **Pembeli:** <@${params.order.customerDiscordId}>`,
    `${GUILD_EMOJIS.cart.tag} **Produk:** **${productDisplay}** × **${params.order.quantity}**`,
    `${GUILD_EMOJIS.pricetag.tag} **Harga Satuan:** ${formatIdr(params.order.unitPrice)}`,
    `${GUILD_EMOJIS.payments.tag} **Total Bayar:** **${formatIdr(params.order.totalPrice)}**`,
    `${deliveryEmoji} **Metode Kirim:** ${deliveryLabel}`,
    params.deliveryReference
      ? `${GUILD_EMOJIS.link.tag} **Referensi:** \`${params.deliveryReference}\``
      : null,
    '',
    params.buyerDm
      ? `${GUILD_EMOJIS.shield.tag} _Pesan ini adalah **bukti resmi transaksi & syarat klaim garansi**. Jangan dihapus ya._`
      : `${GUILD_EMOJIS.shield.tag} _Simpan struk ini sebagai bukti transaksi resmi & syarat klaim garansi di TOKO ACIL._`,
  ].filter((line): line is string => line !== null);

  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(detailLines.join('\n')));

  // Secret digital codes: ONLY in the buyer's private DM copy.
  if (params.buyerDm && params.deliveredPayloads && params.deliveredPayloads.length > 0) {
    const rawLines = params.deliveredPayloads.join('\n');
    const safeBlockText = rawLines.replace(/```/g, '`\u200b`\u200b`');
    const previewBlock =
      safeBlockText.length > 1500
        ? `${safeBlockText.slice(0, 1500)}\n... (daftar lengkap ada di file .txt)`
        : safeBlockText;
    const unitLabel =
      params.deliveredPayloads.length > 1 ? ` (${params.deliveredPayloads.length} unit)` : '';

    container.addSeparatorComponents(createDivider());
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        [
          `### ${GUILD_EMOJIS.bot.tag} KODE PESANAN KAMU${unitLabel}`,
          '```',
          previewBlock,
          '```',
          `${GUILD_EMOJIS.shield.tag} Klik tombol salin di kotak kode, atau unduh file \`.txt\` di bawah. Jangan bagikan kode ke siapa pun.`,
        ].join('\n'),
      ),
    );

    const safeFileSlug = params.order.orderCode.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 64);
    const txtName = `kode-${safeFileSlug}.txt`;
    files.push(new AttachmentBuilder(Buffer.from(`${rawLines}\n`, 'utf8'), { name: txtName }));
    container.addFileComponents(new FileBuilder().setURL(`attachment://${txtName}`));
  }

  if (params.buyerDm) {
    container.addSeparatorComponents(createDivider());
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        [
          `${GUILD_EMOJIS.thankYou.tag} **Terima kasih sudah belanja di ${STORE_BRAND.name}!**`,
          `${GUILD_EMOJIS.heart.tag} Puas dengan layanan kami? Bantu kasih **Vouch / Rating** ya.`,
          `${GUILD_EMOJIS.shield.tag} Ada kendala? Klik **Klaim Garansi** — struk ini otomatis jadi bukti.`,
        ].join('\n'),
      ),
    );
    container.addActionRowComponents(buildBuyerReceiptActionRow(params.order.id));
  }

  container.addSeparatorComponents(createDivider());
  container.addTextDisplayComponents(createBrandFooter());

  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    files,
  };
}

export function buildBuyerReceiptActionRow(orderId: number): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(
        buildCustomId({ domain: 'vouch', action: 'open_modal', entityId: String(orderId) }),
      )
      .setLabel('Beri Vouch / Rating')
      .setEmoji(GUILD_EMOJIS.thankYou.button)
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(
        buildCustomId({ domain: 'warranty', action: 'claim', entityId: String(orderId) }),
      )
      .setLabel('Klaim Garansi')
      .setEmoji(GUILD_EMOJIS.shield.button)
      .setStyle(ButtonStyle.Secondary),
  );
}

/**
 * Sends the ONE combined buyer DM (receipt + codes + thanks + vouch/warranty buttons).
 * On success, claims the auto-vouch prompt slot so no separate vouch DM is sent later.
 */
export async function sendBuyerReceiptDm(params: {
  client: Client;
  logger: Logger;
  settings: GuildSettings | null;
  order: OrderRecord;
  deliveredPayloads?: readonly string[];
  deliveryReference?: string | null;
  claimVouchPrompt?: (orderId: number) => boolean;
}): Promise<boolean> {
  try {
    const user = await params.client.users.fetch(params.order.customerDiscordId);
    const payload = buildOfficialReceiptCard({
      order: params.order,
      settings: params.settings,
      deliveryReference: params.deliveryReference,
      deliveredPayloads: params.deliveredPayloads,
      buyerDm: true,
    });
    await user.send({
      flags: payload.flags,
      components: payload.components,
      files: payload.files,
    });
    params.claimVouchPrompt?.(params.order.id);
    params.logger.info(
      { orderId: params.order.id, orderCode: params.order.orderCode },
      'Sent combined receipt DM (receipt + codes + vouch/warranty actions) to buyer',
    );
    return true;
  } catch (error) {
    params.logger.warn(
      { err: error, orderCode: params.order.orderCode, userId: params.order.customerDiscordId },
      'Failed to send combined receipt DM (buyer may have DMs disabled)',
    );
    return false;
  }
}

/**
 * Public Live Sales Feed card ("Baru Saja Terjual!") for social proof.
 * Never exposes secret delivery items or sensitive customer data.
 */
export function buildLiveSalesFeedCard(params: {
  order: OrderRecord;
  settings: GuildSettings | null;
  anonymizeBuyer: boolean;
  deliveredAtIso?: string;
}): ComponentsV2Payload {
  const deliveredAt = params.deliveredAtIso ?? params.order.updatedAt ?? new Date().toISOString();
  const files: AttachmentBuilder[] = [];
  const logo = resolveLogoAsset(params.settings ?? undefined);
  if (logo?.file) {
    files.push(logo.file);
  }

  const container = new ContainerBuilder().setAccentColor(
    hexColorToInt(params.settings?.brandColorHex),
  );
  const productDisplay = params.order.variantSnapshot
    ? `${params.order.productSnapshot} (${params.order.variantSnapshot})`
    : params.order.productSnapshot;
  const buyerDisplay = params.anonymizeBuyer
    ? 'Pembeli TOKO ACIL'
    : `<@${params.order.customerDiscordId}>`;
  const speedEmoji =
    params.order.deliveryMode === 'AUTO' ? GUILD_EMOJIS.bot.tag : GUILD_EMOJIS.approved.tag;
  const speedText =
    params.order.deliveryMode === 'AUTO'
      ? 'Instan (Auto Delivery)'
      : `Selesai dalam ${formatProcessDurationText(params.order.createdAt, deliveredAt)}`;
  const orderChannelHint = params.settings?.shopChannelId
    ? `${GUILD_EMOJIS.arrowGreen.tag} **Mau order juga?** Langsung ke <#${params.settings.shopChannelId}>`
    : null;

  const lines = [
    `### ${GUILD_EMOJIS.brand.tag} BARU SAJA TERJUAL! — ${STORE_BRAND.name}`,
    `${GUILD_EMOJIS.member.tag} **Pembeli:** ${buyerDisplay}`,
    `${GUILD_EMOJIS.cart.tag} **Produk:** **${productDisplay}** × **${params.order.quantity}**`,
    `${GUILD_EMOJIS.payments.tag} **Nominal:** **${formatIdr(params.order.totalPrice)}**`,
    `${speedEmoji} **Proses:** ${speedText}`,
    `${GUILD_EMOJIS.timer.tag} **Waktu:** ${formatWib(deliveredAt)}`,
    orderChannelHint,
  ].filter((line): line is string => line !== null);

  if (logo?.url) {
    container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(lines.join('\n')))
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(logo.url)),
    );
  } else {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(lines.join('\n')));
  }

  container.addSeparatorComponents(createDivider());
  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(buildCustomId({ domain: 'shop', action: 'refresh' }))
        .setLabel('Order Sekarang')
        .setEmoji(GUILD_EMOJIS.cart.button)
        .setStyle(ButtonStyle.Primary),
    ),
  );
  container.addSeparatorComponents(createDivider());
  container.addTextDisplayComponents(createBrandFooter());

  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    files,
  };
}

/**
 * Dispatches:
 * 1) Official Digital Receipt to the customer's ticket channel (and optionally DM), and
 * 2) Public Live Sales Feed notification to SALES_FEED_CHANNEL_ID (if configured in .env).
 * Set `sendDmReceipt: false` when the combined buyer DM is sent separately via `sendBuyerReceiptDm`.
 */
export async function dispatchOfficialReceiptAndSalesFeed(params: {
  client: Client;
  logger: Logger;
  settings: GuildSettings | null;
  order: OrderRecord;
  salesFeed?: SalesFeedConfig;
  deliveryReference?: string | null;
  sendDmReceipt?: boolean;
}): Promise<{
  receiptSentToTicket: boolean;
  receiptSentToDm: boolean;
  salesFeedPublished: boolean;
}> {
  const deliveredAtIso = new Date().toISOString();
  let receiptSentToTicket = false;
  let receiptSentToDm = false;
  let salesFeedPublished = false;

  // 1a. Post Official Receipt in the private ticket channel
  if (params.order.ticketChannelId) {
    try {
      const ch = await params.client.channels.fetch(params.order.ticketChannelId);
      if (ch && ch.type === ChannelType.GuildText) {
        const ticketReceipt = buildOfficialReceiptCard({
          order: params.order,
          settings: params.settings,
          deliveredAtIso,
          deliveryReference: params.deliveryReference,
        });
        await (ch as TextChannel).send({
          flags: ticketReceipt.flags,
          components: ticketReceipt.components,
          files: ticketReceipt.files,
        });
        receiptSentToTicket = true;
      }
    } catch (error) {
      params.logger.warn(
        { err: error, orderCode: params.order.orderCode },
        'Failed to post official receipt to ticket channel',
      );
    }
  }

  // 1b. Optional legacy DM copy (skipped when the combined buyer DM is used)
  if (params.sendDmReceipt !== false) {
    receiptSentToDm = await sendBuyerReceiptDm({
      client: params.client,
      logger: params.logger,
      settings: params.settings,
      order: params.order,
      deliveryReference: params.deliveryReference,
    });
  }

  // 2. Publish public Live Sales Feed card if SALES_FEED_CHANNEL_ID is configured
  const feedChannelId = params.salesFeed?.channelId ?? null;
  if (feedChannelId) {
    try {
      const feedChannel = await params.client.channels.fetch(feedChannelId);
      if (feedChannel && feedChannel.type === ChannelType.GuildText) {
        const feedPayload = buildLiveSalesFeedCard({
          order: params.order,
          settings: params.settings,
          anonymizeBuyer: params.salesFeed?.anonymizeBuyer ?? true,
          deliveredAtIso,
        });
        await (feedChannel as TextChannel).send({
          flags: feedPayload.flags,
          components: feedPayload.components,
          files: feedPayload.files,
          allowedMentions: { parse: [] },
        });
        salesFeedPublished = true;
      }
    } catch (error) {
      params.logger.warn(
        { err: error, feedChannelId, orderCode: params.order.orderCode },
        'Failed to publish live sales feed card',
      );
    }
  }

  return {
    receiptSentToTicket,
    receiptSentToDm,
    salesFeedPublished,
  };
}
