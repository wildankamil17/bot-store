import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { extractActorContext, safeReply } from '../interactions/reply.js';
import { syncCustomerVipTier } from '../modules/loyalty/vip-tiers.js';
import { getOrderStatusLabel, type OrderStatus } from '../modules/orders/order-state-machine.js';
import {
  notifyManualDelivered,
  notifyPaymentApprovedOutcome,
  notifyPaymentRejected,
} from '../modules/payments/channel-notifier.js';
import type { GuildSettingsRepository } from '../repositories/guild-settings-repository.js';
import { createSuccessEmbed } from '../ui/embeds/base-embed.js';
import {
  buildOrderAdminDetailEmbed,
  buildOrderAdminListEmbed,
  buildTransactionReportEmbed,
} from '../ui/embeds/payment-delivery-embeds.js';
import type { SlashCommand } from './types.js';

export function createOrderAdminCommand(settingsRepo: GuildSettingsRepository): SlashCommand {
  return {
    data: new SlashCommandBuilder()
      .setName('order-admin')
      .setDescription('Kelola order, verifikasi bayar, kirim manual & laporan omzet (Staff/Admin)')
      .addSubcommand((sub) =>
        sub
          .setName('daftar')
          .setDescription('Lihat daftar order terbaru dengan filter status opsional')
          .addStringOption((opt) =>
            opt
              .setName('status')
              .setDescription('Filter status order')
              .addChoices(
                { name: 'Menunggu Pembayaran', value: 'PENDING_PAYMENT' },
                { name: 'Bukti Dikirim (Perlu Verifikasi)', value: 'PAYMENT_SUBMITTED' },
                { name: 'Pembayaran Ditolak', value: 'PAYMENT_REJECTED' },
                { name: 'Dibayar — Menunggu Stok', value: 'PAID_NEEDS_STOCK' },
                { name: 'Diproses (Manual)', value: 'PROCESSING' },
                { name: 'Terkirim', value: 'DELIVERED' },
                { name: 'Selesai', value: 'COMPLETED' },
                { name: 'Dibatalkan', value: 'CANCELLED' },
              )
              .setRequired(false),
          ),
      )
      .addSubcommand((sub) =>
        sub
          .setName('detail')
          .setDescription('Lihat detail lengkap, riwayat status, bukti bayar, dan pengiriman order')
          .addStringOption((opt) =>
            opt
              .setName('kode_order')
              .setDescription('Kode order')
              .setMaxLength(80)
              .setRequired(true),
          ),
      )
      .addSubcommand((sub) =>
        sub
          .setName('approve')
          .setDescription('Setujui pembayaran manual dan lanjutkan pengiriman')
          .addStringOption((opt) =>
            opt
              .setName('kode_order')
              .setDescription('Kode order')
              .setMaxLength(80)
              .setRequired(true),
          ),
      )
      .addSubcommand((sub) =>
        sub
          .setName('reject')
          .setDescription('Tolak bukti pembayaran dengan alasan wajib')
          .addStringOption((opt) =>
            opt
              .setName('kode_order')
              .setDescription('Kode order')
              .setMaxLength(80)
              .setRequired(true),
          )
          .addStringOption((opt) =>
            opt
              .setName('alasan')
              .setDescription('Alasan penolakan (wajib jelas untuk pelanggan)')
              .setMaxLength(500)
              .setRequired(true),
          ),
      )
      .addSubcommand((sub) =>
        sub
          .setName('kirim-manual')
          .setDescription('Catat pengiriman manual untuk order yang sudah dibayar')
          .addStringOption((opt) =>
            opt
              .setName('kode_order')
              .setDescription('Kode order')
              .setMaxLength(80)
              .setRequired(true),
          )
          .addStringOption((opt) =>
            opt
              .setName('ringkasan')
              .setDescription('Ringkasan pengiriman (jangan masukkan password/cookie Roblox)')
              .setMaxLength(1000)
              .setRequired(true),
          )
          .addStringOption((opt) =>
            opt
              .setName('referensi')
              .setDescription('Referensi pengiriman opsional')
              .setMaxLength(200)
              .setRequired(false),
          ),
      )
      .addSubcommand((sub) =>
        sub
          .setName('laporan')
          .setDescription('Lihat ringkasan transaksi dan omzet TOKO ACIL (khusus Admin)')
          .addIntegerOption((opt) =>
            opt
              .setName('hari')
              .setDescription('Rentang hari terakhir (1-365; kosongkan untuk seluruh waktu)')
              .setMinValue(1)
              .setMaxValue(365)
              .setRequired(false),
          ),
      ),

    async execute(interaction, context) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const actor = extractActorContext(interaction);
      const subcommand = interaction.options.getSubcommand(true);

      if (subcommand === 'daftar') {
        const status = (interaction.options.getString('status', false) ?? undefined) as
          OrderStatus | undefined;
        const orders = context.reportService.listOrdersForStaff(actor, { status, limit: 15 });
        const filterLabel = status ? getOrderStatusLabel(status) : 'Semua Status';

        await safeReply(interaction, {
          embeds: [buildOrderAdminListEmbed(orders, filterLabel)],
          ephemeral: true,
        });
        return;
      }

      if (subcommand === 'detail') {
        const orderCode = interaction.options.getString('kode_order', true);
        const detail = context.deliveryService.getOrderAdminDetail(actor, orderCode);

        await safeReply(interaction, {
          embeds: [buildOrderAdminDetailEmbed(detail)],
          ephemeral: true,
        });
        return;
      }

      if (subcommand === 'approve') {
        const orderCode = interaction.options.getString('kode_order', true);
        const order = context.orderService.getOrderByCodeForActor(actor, orderCode);
        const result = context.paymentService.approvePayment(actor, { orderId: order.id });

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
          await context.panelRefresher.refresh(actor.guildId, [
            'ORDER',
            'PRICELIST',
            'TOP_SPENDERS',
          ]);
        }

        const outcomeText =
          result.delivery.kind === 'AUTO_DELIVERED'
            ? notifyOutcome.autoDeliveryDmSent
              ? 'Kode digital otomatis dialokasikan dan dikirim langsung ke **DM pembeli** (konfirmasi juga dikirim di ticket).'
              : 'Kode digital otomatis dialokasikan, tetapi **DM pembeli tertutup** — tombol **Kirim Ulang ke DM** & **Lihat Kode (Privat)** sudah dikirim di ticket.'
            : result.delivery.kind === 'AUTO_NEEDS_STOCK'
              ? 'Pembayaran disetujui, tetapi stok AUTO habis. Status diubah ke **Dibayar — Menunggu Stok**.'
              : 'Pembayaran disetujui. Status kini **Diproses** untuk pengiriman manual oleh staff.';

        await safeReply(interaction, {
          embeds: [
            createSuccessEmbed(
              `Pembayaran ${result.order.orderCode} Disetujui`,
              `${outcomeText}\n\nStatus saat ini: **${getOrderStatusLabel(result.order.status)}**.`,
            ),
          ],
          ephemeral: true,
        });
        return;
      }

      if (subcommand === 'reject') {
        const orderCode = interaction.options.getString('kode_order', true);
        const reason = interaction.options.getString('alasan', true);
        const order = context.orderService.getOrderByCodeForActor(actor, orderCode);
        const result = context.paymentService.rejectPayment(actor, {
          orderId: order.id,
          reason,
        });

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
              `Bukti Pembayaran ${result.order.orderCode} Ditolak`,
              `Alasan telah dikirim ke ticket pelanggan: ${reason}`,
            ),
          ],
          ephemeral: true,
        });
        return;
      }

      if (subcommand === 'laporan') {
        const days = interaction.options.getInteger('hari', false) ?? undefined;
        const { summary, periodLabel } = context.reportService.getTransactionReport(actor, days);

        await safeReply(interaction, {
          embeds: [buildTransactionReportEmbed(summary, periodLabel)],
          ephemeral: true,
        });
        return;
      }

      const orderCode = interaction.options.getString('kode_order', true);
      const summary = interaction.options.getString('ringkasan', true);
      const reference = interaction.options.getString('referensi', false);
      const order = context.orderService.getOrderByCodeForActor(actor, orderCode);

      const delivered = context.deliveryService.submitManualDelivery(actor, {
        orderId: order.id,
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
            `Pengiriman Manual Tercatat — ${delivered.order.orderCode}`,
            'Status pesanan telah diperbarui menjadi **Terkirim** dan pelanggan sudah diberitahu di ticket.',
          ),
        ],
        ephemeral: true,
      });
    },
  };
}
