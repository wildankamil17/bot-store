import { MessageFlags } from 'discord.js';
import { syncCustomerVipTier } from '../../modules/loyalty/vip-tiers.js';
import {
  buildOfficialReceiptCard,
  formatInvoiceNumber,
} from '../../modules/orders/receipt-and-feed.js';
import { getOrderStatusLabel } from '../../modules/orders/order-state-machine.js';
import {
  notifyManualDelivered,
  notifyPaymentApprovedOutcome,
  notifyPaymentRejected,
  sendAutoDeliveryToCustomerDm,
} from '../../modules/payments/channel-notifier.js';
import { sendAutoVouchDmPrompt } from '../../modules/vouch/vouch-notifier.js';
import type { GuildSettingsRepository } from '../../repositories/guild-settings-repository.js';
import { buildVouchPromptRows } from '../../ui/components-v2/storefront-panels.js';
import {
  buildManualDeliveryModal,
  buildPaymentMethodSelectRows,
  buildRejectPaymentModal,
  buildRevealCodeFallbackRows,
} from '../../ui/components/payment-delivery-components.js';
import { buildWarrantyClaimModal } from '../../ui/components/ticket-modals.js';
import { createStoreEmbed, createSuccessEmbed } from '../../ui/embeds/base-embed.js';
import {
  buildAutoDeliveredPayload,
  buildPaymentInstructionPayload,
} from '../../ui/embeds/payment-delivery-embeds.js';
import { ValidationError } from '../../utils/errors.js';
import { GUILD_EMOJIS } from '../../utils/guild-emojis.js';
import { getComponentRouteKey, type ParsedCustomId } from '../custom-id.js';
import { extractActorContext, safeReply } from '../reply.js';
import type { ComponentInteractionHandler, ModalInteractionHandler } from '../router.js';

function parseOrderId(raw: string | undefined): number {
  if (!raw || !/^\d+$/.test(raw)) {
    throw new ValidationError(
      `Invalid orderId in customId: ${raw ?? 'empty'}`,
      'Komponen interaksi tidak valid. Gunakan perintah terkait atau muat ulang ticket.',
    );
  }
  const value = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new ValidationError(`Out-of-range orderId: ${raw}`, 'Komponen interaksi tidak valid.');
  }
  return value;
}

export function createPaymentDeliveryHandlers(settingsRepo: GuildSettingsRepository): {
  componentHandlers: Map<string, ComponentInteractionHandler>;
  modalHandlers: Map<string, ModalInteractionHandler>;
} {
  const componentHandlers = new Map<string, ComponentInteractionHandler>();
  const modalHandlers = new Map<string, ModalInteractionHandler>();

  // ac:v1:payment:choose:<orderId>
  componentHandlers.set(
    getComponentRouteKey('payment', 'choose'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const orderId = parseOrderId(parsed.entityId);

      // Re-check actor access to order in service layer.
      const order = context.orderService.getOrderByIdForActor(actor, orderId);
      const methods = context.paymentService.listPaymentMethods(actor, { activeOnly: true });

      if (methods.length === 0) {
        await safeReply(interaction, {
          embeds: [
            createStoreEmbed({
              title: 'Metode Pembayaran Belum Tersedia',
              description:
                'Admin belum menambahkan metode pembayaran aktif. Silakan hubungi staff TOKO ACIL di ticket ini.',
            }),
          ],
          ephemeral: true,
        });
        return;
      }

      await safeReply(interaction, {
        embeds: [
          createStoreEmbed({
            title: `Pilih Metode Bayar — ${order.orderCode}`,
            description: `${GUILD_EMOJIS.payments.tag} Pilih metode di bawah untuk lihat **QRIS / Rekening** resmi TOKO ACIL.`,
          }),
        ],
        components: buildPaymentMethodSelectRows(order.id, methods),
        ephemeral: true,
      });
    },
  );

  // ac:v1:payment:select_method:<orderId>
  componentHandlers.set(
    getComponentRouteKey('payment', 'select_method'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const orderId = parseOrderId(parsed.entityId);

      if (!interaction.isStringSelectMenu() || !interaction.values[0]) {
        throw new ValidationError(
          'Expected StringSelectMenu for payment method selection',
          'Silakan pilih metode pembayaran dari menu dropdown.',
        );
      }

      const methodId = parseOrderId(interaction.values[0]);
      const { order, method } = context.paymentService.selectPaymentMethodForOrder(
        actor,
        orderId,
        methodId,
      );

      const settings = settingsRepo.findByGuildId(order.guildId);
      const instruction = buildPaymentInstructionPayload(order, method, settings);
      await safeReply(interaction, {
        embeds: [instruction.embed],
        files: instruction.files,
        ephemeral: true,
      });
    },
  );

  // ac:v1:payment:approve:<orderId>
  componentHandlers.set(
    getComponentRouteKey('payment', 'approve'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const orderId = parseOrderId(parsed.entityId);

      const result = context.paymentService.approvePayment(actor, { orderId });
      const notifyOutcome = await notifyPaymentApprovedOutcome({
        client: context.client,
        logger: context.logger,
        settingsRepo,
        inventoryRepo: context.inventoryRepo,
        vouchService: context.vouchService,
        salesFeed: context.salesFeed,
        paymentProofLogChannelId: context.paymentProofLogChannelId,
        staffDiscordId: actor.userId,
        result,
      });
      if (context.vipTiers.length > 0) {
        const totalSpentIdr = context.reportService.getCustomerTotalSpentIdr(
          result.order.guildId,
          result.order.customerDiscordId,
        );
        await syncCustomerVipTier({
          client: context.client,
          logger: context.logger,
          tiers: context.vipTiers,
          replaceLowerRoles: context.vipReplaceLowerRoles,
          guildId: result.order.guildId,
          customerDiscordId: result.order.customerDiscordId,
          totalSpentIdr,
          ticketChannelId: result.order.ticketChannelId,
        });
      }
      if (actor.guildId) {
        await context.panelRefresher.refresh(actor.guildId, ['ORDER', 'PRICELIST', 'TOP_SPENDERS']);
      }

      const detailLine =
        result.delivery.kind === 'AUTO_DELIVERED'
          ? notifyOutcome.autoDeliveryDmSent
            ? 'Kode digital otomatis dialokasikan dan dikirim langsung ke **DM pembeli** (konfirmasi juga dikirim di ticket).'
            : 'Kode digital otomatis dialokasikan, tetapi **DM pembeli tertutup** — tombol **Kirim Ulang ke DM** & **Lihat Kode (Privat)** sudah dikirim di ticket.'
          : result.delivery.kind === 'AUTO_NEEDS_STOCK'
            ? 'Stok AUTO sedang kosong — status diubah ke **Dibayar — Menunggu Stok** dan staff telah diberi peringatan.'
            : 'Status berubah ke **Diproses** — silakan lanjutkan pengiriman manual di ticket.';

      await safeReply(interaction, {
        embeds: [
          createSuccessEmbed(
            `Pembayaran ${result.order.orderCode} Disetujui`,
            `${detailLine}\nStatus: **${getOrderStatusLabel(result.order.status)}**.`,
          ),
        ],
        ephemeral: true,
      });
    },
  );

  // ac:v1:payment:reject_modal:<orderId>
  componentHandlers.set(
    getComponentRouteKey('payment', 'reject_modal'),
    async (interaction, parsed: ParsedCustomId) => {
      const orderId = parseOrderId(parsed.entityId);
      await interaction.showModal(buildRejectPaymentModal(orderId));
    },
  );

  // Modal submit: ac:v1:payment:reject_submit:<orderId>
  modalHandlers.set(
    getComponentRouteKey('payment', 'reject_submit'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const orderId = parseOrderId(parsed.entityId);
      const reason = interaction.fields.getTextInputValue('rejection_reason');

      const result = context.paymentService.rejectPayment(actor, { orderId, reason });
      await notifyPaymentRejected({
        client: context.client,
        logger: context.logger,
        order: result.order,
        reason,
        paymentProofLogChannelId: context.paymentProofLogChannelId,
        staffDiscordId: actor.userId,
      });

      await safeReply(interaction, {
        embeds: [
          createSuccessEmbed(
            `Pembayaran ${result.order.orderCode} Ditolak`,
            'Pelanggan telah menerima alasan penolakan di ticket dan dapat mengirim ulang bukti pembayaran.',
          ),
        ],
        ephemeral: true,
      });
    },
  );

  // ac:v1:delivery:complete_modal:<orderId>
  componentHandlers.set(
    getComponentRouteKey('delivery', 'complete_modal'),
    async (interaction, parsed: ParsedCustomId) => {
      const orderId = parseOrderId(parsed.entityId);
      await interaction.showModal(buildManualDeliveryModal(orderId));
    },
  );

  // Modal submit: ac:v1:delivery:complete_submit:<orderId>
  modalHandlers.set(
    getComponentRouteKey('delivery', 'complete_submit'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const orderId = parseOrderId(parsed.entityId);
      const summary = interaction.fields.getTextInputValue('delivery_summary');
      const reference = interaction.fields.getTextInputValue('delivery_reference') || null;

      const delivered = context.deliveryService.submitManualDelivery(actor, {
        orderId,
        summary,
        deliveryReference: reference,
      });

      const settings = settingsRepo.findByGuildId(delivered.order.guildId);
      await notifyManualDelivered({
        client: context.client,
        logger: context.logger,
        vouchService: context.vouchService,
        settings,
        brandColorHex: settings?.brandColorHex,
        salesFeed: context.salesFeed,
        order: delivered.order,
        summary,
        reference: delivered.delivery.deliveryReference,
      });

      await safeReply(interaction, {
        embeds: [
          createSuccessEmbed(
            `Pengiriman Manual Selesai — ${delivered.order.orderCode}`,
            'Ringkasan pengiriman tercatat di database dan dikirim ke pelanggan di ticket.',
          ),
        ],
        ephemeral: true,
      });
    },
  );

  // ac:v1:delivery:resend_dm:<orderId>
  componentHandlers.set(
    getComponentRouteKey('delivery', 'resend_dm'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const orderId = parseOrderId(parsed.entityId);

      const { order, payloads } = context.inventoryService.getDeliveredPayloadsForBuyer(
        actor,
        orderId,
      );

      const settings = settingsRepo.findByGuildId(order.guildId);
      const dmSent = await sendAutoDeliveryToCustomerDm({
        client: context.client,
        logger: context.logger,
        order,
        payloads,
        settings,
        vouchService: context.vouchService,
      });

      if (dmSent) {
        await safeReply(interaction, {
          embeds: [
            createSuccessEmbed(
              `Kode Terkirim ke DM — ${order.orderCode}`,
              `${GUILD_EMOJIS.approved.tag} Kode pesanan kamu sudah dikirim ulang ke **DM**. Cek pesan dari bot **TOKO ACIL** ya!`,
            ),
          ],
          ephemeral: true,
        });
        return;
      }

      await safeReply(interaction, {
        embeds: [
          createStoreEmbed({
            title: `DM Masih Tertutup — ${order.orderCode}`,
            description: [
              `${GUILD_EMOJIS.warning.tag} Bot masih tidak bisa mengirim DM ke akunmu (izin DM dari server tertutup).`,
              '',
              `${GUILD_EMOJIS.arrowGreen.tag} Aktifkan **Direct Messages** di *Privacy Settings* server ini lalu klik ulang **Kirim Ulang ke DM**, atau klik **Lihat Kode (Privat)** di bawah untuk melihat kodenya sekarang.`,
            ].join('\n'),
          }),
        ],
        components: buildRevealCodeFallbackRows(order.id),
        ephemeral: true,
      });
    },
  );

  // ac:v1:delivery:reveal_code:<orderId>
  componentHandlers.set(
    getComponentRouteKey('delivery', 'reveal_code'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const orderId = parseOrderId(parsed.entityId);

      const { order, payloads } = context.inventoryService.getDeliveredPayloadsForBuyer(
        actor,
        orderId,
      );

      const settings = settingsRepo.findByGuildId(order.guildId);
      const deliveryPayload = buildAutoDeliveredPayload(order, payloads, settings);
      await safeReply(interaction, {
        embeds: [deliveryPayload.embed],
        files: deliveryPayload.files,
        ephemeral: true,
      });
    },
  );

  // ac:v1:warranty:claim:<orderId> (works from buyer's DM receipt AND in guild -> opens pre-ticket modal)
  componentHandlers.set(
    getComponentRouteKey('warranty', 'claim'),
    async (interaction, parsed: ParsedCustomId, context) => {
      const actor = extractActorContext(interaction);
      const orderId = parseOrderId(parsed.entityId);

      const order = context.deliveryService.validateWarrantyClaimEligibility(actor, orderId);
      await interaction.showModal(buildWarrantyClaimModal(order));
    },
  );

  // Modal submit: ac:v1:warranty:claim_submit:<orderId>
  modalHandlers.set(
    getComponentRouteKey('warranty', 'claim_submit'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const orderId = parseOrderId(parsed.entityId);

      const issue = interaction.fields.getTextInputValue('warranty_issue').trim();
      const chronology = interaction.fields.getTextInputValue('warranty_chronology').trim();
      const extra = interaction.fields.getTextInputValue('warranty_extra').trim();

      const forbiddenCookiePattern = /(_\|WARNING:-DO-NOT-SHARE-THIS\|\.|\.?ROBLOSECURITY)/i;
      if (
        forbiddenCookiePattern.test(issue) ||
        forbiddenCookiePattern.test(chronology) ||
        forbiddenCookiePattern.test(extra)
      ) {
        throw new ValidationError(
          'Forbidden Roblox cookie pasted in warranty claim form',
          'Jangan pernah mengirim cookie `.ROBLOSECURITY` atau password akun Roblox. TOKO ACIL tidak pernah memintanya.',
        );
      }

      const order = context.deliveryService.getOrderForWarrantyClaim(actor, orderId);
      const invoiceNo = formatInvoiceNumber(order.id);
      const topic = `Klaim Garansi — ${order.orderCode} (${invoiceNo})`;

      // Open (or reuse) a private support ticket in the store guild on behalf of the buyer.
      const { ticket, created } = await context.supportTicketService.openSupportTicket(
        { ...actor, guildId: order.guildId },
        topic,
        context.supportTicketAdapter,
      );

      // Attach the official receipt (WITHOUT secret codes) + buyer's claim details inside the support ticket.
      try {
        const settings = settingsRepo.findByGuildId(order.guildId);
        const deliveryReference = context.deliveryService.getLatestDeliveryReference(order.id);
        const channel = await context.client.channels.fetch(ticket.channelId);
        if (channel && channel.isSendable()) {
          await channel.send({
            content: `${GUILD_EMOJIS.shield.tag} **Pengajuan Klaim Garansi** dari <@${order.customerDiscordId}> untuk \`${order.orderCode}\` (${invoiceNo}). Struk resmi & detail kendala terlampir:`,
            allowedMentions: { users: [order.customerDiscordId] },
          });

          const claimLines = [
            `${GUILD_EMOJIS.warning.tag} **Kendala:** ${issue}`,
            `${GUILD_EMOJIS.report.tag} **Kronologi:**\n> ${chronology.split(/\r?\n/).join('\n> ')}`,
            extra ? `${GUILD_EMOJIS.link.tag} **Catatan Tambahan:** ${extra}` : null,
          ].filter((l): l is string => l !== null);

          await channel.send({
            embeds: [
              createStoreEmbed({
                title: `Detail Klaim Garansi — ${order.orderCode}`,
                description: claimLines.join('\n'),
                brandColorHex: settings?.brandColorHex,
              }),
            ],
          });

          const proof = buildOfficialReceiptCard({
            order,
            settings,
            deliveredAtIso: order.updatedAt,
            deliveryReference,
          });
          await channel.send({
            flags: proof.flags,
            components: proof.components,
            files: proof.files,
          });
        }
      } catch (error) {
        context.logger.warn(
          { err: error, orderCode: order.orderCode, supportChannelId: ticket.channelId },
          'Failed to attach receipt proof to warranty support ticket',
        );
      }

      await safeReply(interaction, {
        embeds: [
          createSuccessEmbed(
            created ? 'Klaim Garansi Diajukan' : 'Klaim Garansi Diteruskan ke Ticket Aktif',
            [
              `${GUILD_EMOJIS.approved.tag} Struk \`${invoiceNo}\` & laporan kendala untuk pesanan \`${order.orderCode}\` sudah dikirim ke ticket <#${ticket.channelId}>.`,
              `${GUILD_EMOJIS.arrowGreen.tag} Kamu bisa tambahkan screenshot bukti di sana, staff akan segera membantu.`,
            ].join('\n'),
          ),
        ],
        ephemeral: true,
      });
    },
  );

  // ac:v1:order:confirm_received:<orderId>
  componentHandlers.set(
    getComponentRouteKey('order', 'confirm_received'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const orderId = parseOrderId(parsed.entityId);

      const completed = context.deliveryService.confirmOrderReceived(actor, orderId);
      const settings = settingsRepo.findByGuildId(completed.guildId);
      await sendAutoVouchDmPrompt({
        client: context.client,
        logger: context.logger,
        vouchService: context.vouchService,
        order: completed,
        brandColorHex: settings?.brandColorHex,
      });

      await safeReply(interaction, {
        embeds: [
          createSuccessEmbed(
            `Pesanan ${completed.orderCode} Selesai`,
            'Terima kasih telah berbelanja di **TOKO ACIL**! Status pesanan kini **Selesai**. Yuk berikan vouch/rating Anda melalui tombol di bawah atau DM dari bot.',
          ),
        ],
        components: buildVouchPromptRows(completed.id),
        ephemeral: true,
      });
    },
  );

  return { componentHandlers, modalHandlers };
}
