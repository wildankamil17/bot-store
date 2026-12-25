import { EmbedBuilder, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { extractActorContext, safeReply } from '../interactions/reply.js';
import { resolveVipTierForSpend } from '../modules/loyalty/vip-tiers.js';
import { notifyPaymentSubmitted } from '../modules/payments/channel-notifier.js';
import type { GuildSettingsRepository } from '../repositories/guild-settings-repository.js';
import { buildBuyerOrderCodeRecoveryRows } from '../ui/components/payment-delivery-components.js';
import { createErrorEmbed, createSuccessEmbed } from '../ui/embeds/base-embed.js';
import { buildCustomerOrdersEmbed, buildOrderDetailEmbed } from '../ui/embeds/store-embeds.js';
import { ValidationError } from '../utils/errors.js';
import { formatIdr, formatWib, STORE_BRAND } from '../utils/format.js';
import type { SlashCommand } from './types.js';

export function createOrderCommand(settingsRepo?: GuildSettingsRepository): SlashCommand {
  return {
    data: new SlashCommandBuilder()
      .setName('order')
      .setDescription('Lihat pesanan Anda, kirim bukti bayar, atau pulihkan ticket TOKO ACIL')
      .addSubcommand((sub) =>
        sub.setName('saya').setDescription('Lihat daftar 10 pesanan terbaru milik Anda'),
      )
      .addSubcommand((sub) =>
        sub
          .setName('lihat')
          .setDescription('Lihat detail pesanan berdasarkan kode order')
          .addStringOption((opt) =>
            opt
              .setName('kode_order')
              .setDescription('Kode order, contoh: robux-via-username-budi-001')
              .setMaxLength(80)
              .setRequired(true),
          ),
      )
      .addSubcommand((sub) =>
        sub
          .setName('kirim-bukti')
          .setDescription('Kirim bukti pembayaran manual (PNG/JPG/WEBP/PDF) untuk verifikasi staff')
          .addAttachmentOption((opt) =>
            opt
              .setName('bukti')
              .setDescription('Lampiran gambar/PDF bukti transfer (maks. 8 MB)')
              .setRequired(true),
          )
          .addStringOption((opt) =>
            opt
              .setName('kode_order')
              .setDescription(
                'Kode order (opsional jika dijalankan langsung di dalam channel ticket order)',
              )
              .setMaxLength(80)
              .setRequired(false),
          )
          .addIntegerOption((opt) =>
            opt
              .setName('nominal')
              .setDescription('Nominal transfer yang Anda kirim dalam IDR (opsional)')
              .setMinValue(0)
              .setRequired(false),
          )
          .addStringOption((opt) =>
            opt
              .setName('catatan')
              .setDescription('Catatan tambahan untuk staff (opsional, maks. 500 karakter)')
              .setMaxLength(500)
              .setRequired(false),
          ),
      )
      .addSubcommand((sub) =>
        sub
          .setName('retry-ticket')
          .setDescription('Coba buat ulang ticket privat jika sebelumnya gagal dibuat')
          .addStringOption((opt) =>
            opt
              .setName('kode_order')
              .setDescription('Kode order yang ticket-nya gagal dibuat')
              .setMaxLength(80)
              .setRequired(true),
          ),
      ),

    async execute(interaction, context) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const actor = extractActorContext(interaction);
      const subcommand = interaction.options.getSubcommand(true);

      if (subcommand === 'saya') {
        const orders = context.orderService.listOrdersForCustomer(actor, 10);
        let memberTierInfo: {
          totalSpentIdr: number;
          progress: ReturnType<typeof resolveVipTierForSpend>;
        } | null = null;
        if (actor.guildId && context.vipTiers.length > 0) {
          const totalSpentIdr = context.reportService.getCustomerTotalSpentIdr(
            actor.guildId,
            actor.userId,
          );
          memberTierInfo = {
            totalSpentIdr,
            progress: resolveVipTierForSpend(context.vipTiers, totalSpentIdr),
          };
        }

        await safeReply(interaction, {
          embeds: [buildCustomerOrdersEmbed(orders, null, memberTierInfo)],
          ephemeral: true,
        });
        return;
      }

      if (subcommand === 'lihat') {
        const orderCode = interaction.options.getString('kode_order', true).trim();

        // Support live Website order lookup (ACIL-YYYYMMDD-XXXXXX) directly from Discord!
        if (/^ACIL-\d{8}-[A-Z0-9]{6}$/i.test(orderCode) && context.websiteBridge.isEnabled()) {
          const webOrder = await context.websiteBridge.lookupWebsiteOrder(orderCode);
          if (!webOrder) {
            await safeReply(interaction, {
              embeds: [
                createErrorEmbed(
                  'Pesanan Website Tidak Ditemukan',
                  `Order ID \`${orderCode.toUpperCase()}\` tidak ditemukan di database \`tokoacil.web.id\`.`,
                ),
              ],
              ephemeral: true,
            });
            return;
          }

          const latestTimeline = webOrder.timeline
            .slice(0, 3)
            .map((t) => `- **[${t.status}]** ${t.note} (${formatWib(t.createdAt)})`)
            .join('\n');

          const webEmbed = new EmbedBuilder()
            .setColor(webOrder.status === 'Completed' ? 0x15803d : 0xa5e34a)
            .setTitle(`Status Pesanan Website - ${webOrder.orderId}`)
            .setDescription(
              `Status Saat Ini: **${webOrder.status}**\nCek & ambil kode digital Anda secara aman di: **https://tokoacil.web.id/cek-pesanan**`,
            )
            .addFields(
              {
                name: 'Produk',
                value: `${webOrder.productName}\n${webOrder.variantLabel} (x${webOrder.quantity})`,
                inline: true,
              },
              { name: 'Total', value: formatIdr(webOrder.totalIdr), inline: true },
              { name: 'Pembayaran', value: webOrder.paymentMethodLabel, inline: true },
              {
                name: 'Kode Digital',
                value: webOrder.hasRedeemCode
                  ? 'Sudah siap! Buka halaman Cek Pesanan di website dengan email order Anda.'
                  : webOrder.isAutoCode
                    ? 'Akan terbuka otomatis setelah pembayaran diverifikasi.'
                    : 'Pengiriman manual/in-game (tanpa kode redeem).',
                inline: false,
              },
              ...(latestTimeline
                ? [{ name: 'Riwayat Terbaru', value: latestTimeline.slice(0, 1000), inline: false }]
                : []),
            )
            .setFooter({ text: `${STORE_BRAND.name} Website Bridge` })
            .setTimestamp(new Date(webOrder.updatedAt));

          await safeReply(interaction, {
            embeds: [webEmbed],
            ephemeral: true,
          });
          return;
        }

        const order = context.orderService.getOrderByCodeForActor(actor, orderCode);
        const canRecoverAutoCode =
          order.customerDiscordId === actor.userId &&
          order.deliveryMode === 'AUTO' &&
          (order.status === 'DELIVERED' || order.status === 'COMPLETED');

        await safeReply(interaction, {
          embeds: [buildOrderDetailEmbed(order)],
          components: canRecoverAutoCode ? buildBuyerOrderCodeRecoveryRows(order.id) : [],
          ephemeral: true,
        });
        return;
      }

      if (subcommand === 'kirim-bukti') {
        const orderCodeRaw = interaction.options.getString('kode_order', false);
        const attachment = interaction.options.getAttachment('bukti', true);
        const amountClaimed = interaction.options.getInteger('nominal', false);
        const note = interaction.options.getString('catatan', false);

        const order = orderCodeRaw
          ? context.orderService.getOrderByCodeForActor(actor, orderCodeRaw)
          : context.orderService.findOrderByTicketChannelId(actor, interaction.channelId);

        if (!order) {
          throw new ValidationError(
            'No orderCode provided and channel is not an order ticket',
            'Channel ini bukan ticket order. Jalankan perintah ini di dalam ticket order Anda atau isi opsi `kode_order`.',
          );
        }

        const result = context.paymentService.submitPaymentProof(actor, {
          orderId: order.id,
          messageId: interaction.id,
          attachment: {
            url: attachment.url,
            filename: attachment.name,
            contentType: attachment.contentType,
            sizeBytes: attachment.size,
          },
          amountClaimed,
          note,
        });

        if (settingsRepo) {
          const selectedMethod = result.order.paymentMethodId
            ? context.paymentRepo.findMethodById(result.order.paymentMethodId)
            : null;
          await notifyPaymentSubmitted({
            client: context.client,
            logger: context.logger,
            settingsRepo,
            order: result.order,
            submission: result.submission,
            paymentProofLogChannelId: context.paymentProofLogChannelId,
            paymentMethodLabel: selectedMethod
              ? `${selectedMethod.label} (${selectedMethod.destinationName})`
              : null,
          });
        }

        await safeReply(interaction, {
          embeds: [
            createSuccessEmbed(
              `Bukti Pembayaran Dikirim — ${result.order.orderCode}`,
              'Bukti pembayaran Anda telah diterima dan otomatis diteruskan ke channel konfirmasi pembayaran admin/staff **TOKO ACIL**.\n\nMohon tunggu konfirmasi staff di ticket privat Anda.',
            ),
          ],
          ephemeral: true,
        });
        return;
      }

      if (subcommand === 'retry-ticket') {
        const orderCode = interaction.options.getString('kode_order', true);
        const order = context.orderService.getOrderByCodeForActor(actor, orderCode);
        const result = await context.ticketService.ensureTicketForOrder(
          actor,
          order.id,
          context.ticketAdapter,
        );

        await safeReply(interaction, {
          embeds: [
            createSuccessEmbed(
              result.created ? 'Ticket Privat Berhasil Dibuat' : 'Ticket Sudah Aktif',
              `Ticket untuk pesanan \`${result.order.orderCode}\` tersedia di <#${result.ticket.channelId}>.`,
            ),
          ],
          ephemeral: true,
        });
      }
    },
  };
}
