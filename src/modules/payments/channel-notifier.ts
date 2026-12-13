import { ChannelType, type Client, type MessageCreateOptions, type TextChannel } from 'discord.js';
import type { Logger } from 'pino';
import type {
  GuildSettings,
  GuildSettingsRepository,
} from '../../repositories/guild-settings-repository.js';
import type { InventoryRepository } from '../../repositories/inventory-repository.js';
import type { OrderRecord } from '../../repositories/order-repository.js';
import type { PaymentSubmissionRecord } from '../../repositories/payment-repository.js';
import type { ApprovePaymentResult } from '../../services/payment-service.js';
import type { VouchService } from '../../services/vouch-service.js';
import {
  buildAutoDeliveryTicketRows,
  buildCustomerConfirmReceivedRows,
  buildManualDeliveryActionRows,
  buildStaffPaymentReviewRows,
} from '../../ui/components/payment-delivery-components.js';
import { createErrorEmbed, createStoreEmbed } from '../../ui/embeds/base-embed.js';
import {
  buildAutoDeliveredTicketNoticePayload,
  buildManualDeliveredPayload,
  buildManualProcessingPayload,
  buildNeedsStockAlertEmbed,
  buildStaffPaymentReviewEmbed,
} from '../../ui/embeds/payment-delivery-embeds.js';
import {
  dispatchOfficialReceiptAndSalesFeed,
  sendBuyerReceiptDm,
  type SalesFeedConfig,
} from '../orders/receipt-and-feed.js';
import { logPaymentProofArchive, updatePaymentProofLogStatus } from './payment-proof-logger.js';

export const LOW_STOCK_ALERT_THRESHOLD = 2;

async function sendToTextChannel(
  client: Client,
  channelId: string | null | undefined,
  payload: MessageCreateOptions,
  logger: Logger,
): Promise<boolean> {
  if (!channelId) {
    return false;
  }
  try {
    const channel = await client.channels.fetch(channelId);
    if (!channel || channel.type !== ChannelType.GuildText) {
      return false;
    }
    await (channel as TextChannel).send(payload);
    return true;
  } catch (error) {
    logger.warn({ err: error, channelId }, 'Failed to post notification to text channel');
    return false;
  }
}

export async function notifyPaymentSubmitted(params: {
  client: Client;
  logger: Logger;
  settingsRepo: GuildSettingsRepository;
  order: OrderRecord;
  submission: PaymentSubmissionRecord;
  paymentProofLogChannelId?: string | null;
  paymentMethodLabel?: string | null;
}): Promise<void> {
  const settings = params.settingsRepo.findByGuildId(params.order.guildId);
  const reviewEmbed = buildStaffPaymentReviewEmbed(params.order, params.submission);
  const reviewRows = buildStaffPaymentReviewRows(params.order.id);
  const staffMention =
    params.order.deliveryMode === 'AUTO'
      ? settings?.adminRoleId
        ? `<@&${settings.adminRoleId}>`
        : 'Admin TOKO ACIL'
      : settings?.staffRoleId
        ? `<@&${settings.staffRoleId}>`
        : 'Staff TOKO ACIL';

  // Forward staff payment review card EXCLUSIVELY to the admin/staff-only payment log channel.
  await sendToTextChannel(
    params.client,
    settings?.orderChannelId,
    {
      content: `${staffMention} — Bukti pembayaran baru untuk \`${params.order.orderCode}\` dari <@${params.order.customerDiscordId}>${params.order.ticketChannelId ? ` (<#${params.order.ticketChannelId}>)` : ''}.`,
      embeds: [reviewEmbed],
      components: reviewRows,
    },
    params.logger,
  );

  // Archive permanent transfer proof photo/PDF to dedicated PAYMENT_PROOF_LOG_CHANNEL_ID (.env) if configured.
  if (params.paymentProofLogChannelId) {
    await logPaymentProofArchive({
      client: params.client,
      logger: params.logger,
      channelId: params.paymentProofLogChannelId,
      order: params.order,
      submission: params.submission,
      paymentMethodLabel: params.paymentMethodLabel,
    });
  }
}

export async function notifyLowAutoStockIfNeeded(params: {
  client: Client;
  logger: Logger;
  settingsRepo: GuildSettingsRepository;
  inventoryRepo?: InventoryRepository;
  order: OrderRecord;
}): Promise<{ alerted: boolean; remainingStock: number | null }> {
  if (!params.inventoryRepo || params.order.deliveryMode !== 'AUTO' || !params.order.productId) {
    return { alerted: false, remainingStock: null };
  }

  const remaining = params.inventoryRepo.countAvailable(
    params.order.productId,
    params.order.variantId,
  );
  if (remaining > LOW_STOCK_ALERT_THRESHOLD) {
    return { alerted: false, remainingStock: remaining };
  }

  const settings = params.settingsRepo.findByGuildId(params.order.guildId);
  const staffMention = settings?.adminRoleId ? `<@&${settings.adminRoleId}>` : 'Admin TOKO ACIL';

  const variantNote = params.order.variantSnapshot ? ` (${params.order.variantSnapshot})` : '';
  const isEmpty = remaining === 0;

  const embed = isEmpty
    ? createErrorEmbed(
        `🚨 Stok AUTO Habis — ${params.order.productSnapshot}${variantNote}`,
        [
          `Stok produk **${params.order.productSnapshot}${variantNote}** kini **0 unit (HABIS)** setelah pengiriman order \`${params.order.orderCode}\`.`,
          '',
          `Segera restok lewat \`/stok tambah-txt\` atau \`/stok tambah-banyak\` lalu pilih **${params.order.productSnapshot}**.`,
        ].join('\n'),
      )
    : createStoreEmbed({
        title: `⚠️ Stok AUTO Menipis (Sisa ${remaining}) — ${params.order.productSnapshot}${variantNote}`,
        description: [
          `Stok produk **${params.order.productSnapshot}${variantNote}** tinggal **${remaining} unit**.`,
          '',
          `Tambahkan stok lewat \`/stok tambah-txt\` atau \`/stok tambah-banyak\` lalu pilih **${params.order.productSnapshot}**.`,
        ].join('\n'),
      });

  const sent = await sendToTextChannel(
    params.client,
    settings?.orderChannelId,
    {
      content: `${staffMention} — ${isEmpty ? 'Stok AUTO habis!' : `Stok AUTO menipis (sisa ${remaining})!`}`,
      embeds: [embed],
    },
    params.logger,
  );

  return { alerted: sent, remainingStock: remaining };
}

/**
 * Sends the ONE combined buyer DM for AUTO orders:
 * official receipt + secret codes (code block + .txt) + thank-you + Vouch & Klaim Garansi buttons.
 */
export async function sendAutoDeliveryToCustomerDm(params: {
  client: Client;
  logger: Logger;
  order: OrderRecord;
  payloads: readonly string[];
  settings?: GuildSettings | null;
  vouchService?: VouchService;
}): Promise<boolean> {
  const vouchService = params.vouchService;
  return sendBuyerReceiptDm({
    client: params.client,
    logger: params.logger,
    settings: params.settings ?? null,
    order: params.order,
    deliveredPayloads: params.payloads,
    claimVouchPrompt: vouchService
      ? (orderId) => vouchService.tryClaimAutoVouchPrompt(orderId)
      : undefined,
  });
}

export async function notifyPaymentApprovedOutcome(params: {
  client: Client;
  logger: Logger;
  settingsRepo: GuildSettingsRepository;
  inventoryRepo?: InventoryRepository;
  vouchService?: VouchService;
  salesFeed?: SalesFeedConfig;
  paymentProofLogChannelId?: string | null;
  staffDiscordId?: string;
  result: ApprovePaymentResult;
}): Promise<{ autoDeliveryDmSent?: boolean }> {
  const { order, delivery } = params.result;
  const settings = params.settingsRepo.findByGuildId(order.guildId);

  if (params.paymentProofLogChannelId && params.staffDiscordId) {
    await updatePaymentProofLogStatus({
      client: params.client,
      logger: params.logger,
      channelId: params.paymentProofLogChannelId,
      order,
      decision: 'APPROVED',
      staffDiscordId: params.staffDiscordId,
    });
  }

  if (delivery.kind === 'AUTO_DELIVERED') {
    // Primary delivery: send secret digital payloads directly to the customer's DM so codes stay safe even if the ticket is deleted.
    const dmSent = await sendAutoDeliveryToCustomerDm({
      client: params.client,
      logger: params.logger,
      order,
      payloads: delivery.deliveredPayloads,
      settings,
      vouchService: params.vouchService,
    });

    // Post clean status + recovery buttons inside the ticket channel (without exposing plaintext codes in the ticket).
    const ticketNotice = buildAutoDeliveredTicketNoticePayload(order, { dmSent, settings });
    await sendToTextChannel(
      params.client,
      order.ticketChannelId,
      {
        content: `<@${order.customerDiscordId}>`,
        embeds: [ticketNotice.embed],
        files: ticketNotice.files,
        components: buildAutoDeliveryTicketRows(order.id, { dmSent }),
      },
      params.logger,
    );
    await dispatchOfficialReceiptAndSalesFeed({
      client: params.client,
      logger: params.logger,
      settings,
      order,
      salesFeed: params.salesFeed,
      sendDmReceipt: false,
    });
    await notifyLowAutoStockIfNeeded({
      client: params.client,
      logger: params.logger,
      settingsRepo: params.settingsRepo,
      inventoryRepo: params.inventoryRepo,
      order,
    });
    return { autoDeliveryDmSent: dmSent };
  }

  if (delivery.kind === 'AUTO_NEEDS_STOCK') {
    const alertEmbed = buildNeedsStockAlertEmbed(order);
    const adminMention = settings?.adminRoleId ? `<@&${settings.adminRoleId}>` : 'Admin TOKO ACIL';

    await sendToTextChannel(
      params.client,
      order.ticketChannelId,
      {
        content: `<@${order.customerDiscordId}> ${adminMention}`,
        embeds: [alertEmbed],
      },
      params.logger,
    );
    await sendToTextChannel(
      params.client,
      settings?.orderChannelId,
      {
        content: `${adminMention} — Stok AUTO habis untuk \`${order.orderCode}\` (sudah dibayar)!`,
        embeds: [alertEmbed],
      },
      params.logger,
    );
    return {};
  }

  // MANUAL_PROCESSING
  const manualProcessing = buildManualProcessingPayload(order, settings);
  await sendToTextChannel(
    params.client,
    order.ticketChannelId,
    {
      content: `<@${order.customerDiscordId}>`,
      embeds: [manualProcessing.embed],
      files: manualProcessing.files,
      components: buildManualDeliveryActionRows(order.id),
    },
    params.logger,
  );
  return {};
}

export async function notifyPaymentRejected(params: {
  client: Client;
  logger: Logger;
  order: OrderRecord;
  reason: string;
  paymentProofLogChannelId?: string | null;
  staffDiscordId?: string;
}): Promise<void> {
  await sendToTextChannel(
    params.client,
    params.order.ticketChannelId,
    {
      content: `<@${params.order.customerDiscordId}>`,
      embeds: [
        createErrorEmbed(
          `Bukti Pembayaran Ditolak — ${params.order.orderCode}`,
          `Staff menolak bukti pembayaran Anda dengan alasan:\n> ${params.reason}\n\nAnda dapat langsung mengirim ulang foto/PDF bukti pembayaran yang valid di channel ticket ini selama batas waktu pesanan belum habis.`,
        ),
      ],
    },
    params.logger,
  );

  if (params.paymentProofLogChannelId && params.staffDiscordId) {
    await updatePaymentProofLogStatus({
      client: params.client,
      logger: params.logger,
      channelId: params.paymentProofLogChannelId,
      order: params.order,
      decision: 'REJECTED',
      staffDiscordId: params.staffDiscordId,
      reason: params.reason,
    });
  }
}

export async function notifyManualDelivered(params: {
  client: Client;
  logger: Logger;
  vouchService?: VouchService;
  settings?: GuildSettingsRepository extends never
    ? never
    : ReturnType<GuildSettingsRepository['findByGuildId']>;
  brandColorHex?: string | null;
  salesFeed?: SalesFeedConfig;
  order: OrderRecord;
  summary: string;
  reference: string | null;
}): Promise<void> {
  const manualDelivered = buildManualDeliveredPayload(
    params.order,
    params.summary,
    params.reference,
    params.settings,
  );
  await sendToTextChannel(
    params.client,
    params.order.ticketChannelId,
    {
      content: `<@${params.order.customerDiscordId}>`,
      embeds: [manualDelivered.embed],
      files: manualDelivered.files,
      components: buildCustomerConfirmReceivedRows(params.order.id),
    },
    params.logger,
  );
  await dispatchOfficialReceiptAndSalesFeed({
    client: params.client,
    logger: params.logger,
    settings: params.settings ?? null,
    order: params.order,
    salesFeed: params.salesFeed,
    deliveryReference: params.reference,
    sendDmReceipt: false,
  });
  const vouchService = params.vouchService;
  await sendBuyerReceiptDm({
    client: params.client,
    logger: params.logger,
    settings: params.settings ?? null,
    order: params.order,
    deliveryReference: params.reference,
    claimVouchPrompt: vouchService
      ? (orderId) => vouchService.tryClaimAutoVouchPrompt(orderId)
      : undefined,
  });
}

export async function notifyRestockedAutoDelivery(params: {
  client: Client;
  logger: Logger;
  vouchService?: VouchService;
  settings?: ReturnType<GuildSettingsRepository['findByGuildId']>;
  brandColorHex?: string | null;
  salesFeed?: SalesFeedConfig;
  order: OrderRecord;
  payloads: readonly string[];
}): Promise<{ autoDeliveryDmSent: boolean }> {
  const dmSent = await sendAutoDeliveryToCustomerDm({
    client: params.client,
    logger: params.logger,
    order: params.order,
    payloads: params.payloads,
    settings: params.settings,
    vouchService: params.vouchService,
  });

  const ticketNotice = buildAutoDeliveredTicketNoticePayload(params.order, {
    dmSent,
    settings: params.settings,
  });
  await sendToTextChannel(
    params.client,
    params.order.ticketChannelId,
    {
      content: `<@${params.order.customerDiscordId}>`,
      embeds: [ticketNotice.embed],
      files: ticketNotice.files,
      components: buildAutoDeliveryTicketRows(params.order.id, { dmSent }),
    },
    params.logger,
  );
  await dispatchOfficialReceiptAndSalesFeed({
    client: params.client,
    logger: params.logger,
    settings: params.settings ?? null,
    order: params.order,
    salesFeed: params.salesFeed,
    sendDmReceipt: false,
  });
  return { autoDeliveryDmSent: dmSent };
}
