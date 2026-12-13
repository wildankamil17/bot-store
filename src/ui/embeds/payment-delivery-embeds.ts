import { AttachmentBuilder, type EmbedBuilder } from 'discord.js';
import { getOrderStatusLabel } from '../../modules/orders/order-state-machine.js';
import type { InventoryStockSummaryRow } from '../../repositories/inventory-repository.js';
import type { OrderRecord } from '../../repositories/order-repository.js';
import type {
  PaymentMethodRecord,
  PaymentMethodType,
  PaymentSubmissionRecord,
} from '../../repositories/payment-repository.js';
import type { TransactionReportSummary } from '../../repositories/report-repository.js';
import type { OrderAdminDetailView } from '../../services/delivery-service.js';
import { resolveQrisAsset } from '../../utils/brand-assets.js';
import { STORE_BRAND, formatIdr, formatWib } from '../../utils/format.js';
import { GUILD_EMOJIS, resolvePaymentMethodEmoji } from '../../utils/guild-emojis.js';
import {
  createStoreEmbed,
  createSuccessEmbed,
  decorateEmbedWithBrand,
  type BrandMediaSettings,
} from './base-embed.js';

export function formatPaymentTypeLabel(type: PaymentMethodType): string {
  switch (type) {
    case 'QRIS':
      return 'QRIS';
    case 'BANK_TRANSFER':
      return 'Transfer Bank';
    case 'EWALLET':
      return 'E-Wallet';
  }
}

export function buildPaymentMethodsListEmbed(
  methods: readonly PaymentMethodRecord[],
  isAdminView: boolean,
): EmbedBuilder {
  const embed = createStoreEmbed({
    title: `${STORE_BRAND.name} — Metode Pembayaran Manual`,
    description:
      methods.length > 0
        ? 'Pembayaran dilakukan secara manual lalu diverifikasi oleh staff TOKO ACIL.'
        : 'Belum ada metode pembayaran yang aktif. Admin dapat menambahkan melalui `/payment-method tambah`.',
  });

  if (methods.length > 0) {
    const lines = methods.map((m) => {
      const status = isAdminView ? ` • ${m.active ? 'Aktif' : 'Nonaktif'}` : '';
      return `• [${formatPaymentTypeLabel(m.type)}] **${m.label}** — ${m.destinationName} (\`${m.destinationValue}\`)${status}`;
    });

    embed.addFields({
      name: `Daftar Metode (${methods.length})`,
      value: lines.join('\n').slice(0, 1024),
      inline: false,
    });
  }

  return embed;
}

export function buildPaymentInstructionPayload(
  order: OrderRecord,
  method: PaymentMethodRecord,
  settings?: BrandMediaSettings | null,
): { embed: EmbedBuilder; files: AttachmentBuilder[] } {
  const files: AttachmentBuilder[] = [];
  const totalText =
    order.totalPrice > 0 ? `**${formatIdr(order.totalPrice)}**` : '**Sesuai Pricelist**';

  const methodIcon = resolvePaymentMethodEmoji(method).tag;

  const lines = [
    `${GUILD_EMOJIS.payments.tag} **Total:** ${totalText}`,
    `${methodIcon} **${method.label}** _(${formatPaymentTypeLabel(method.type)})_`,
    `${GUILD_EMOJIS.member.tag} **A/N:** ${method.destinationName}`,
    `${GUILD_EMOJIS.arrow.tag} **Tujuan:** \`${method.destinationValue}\``,
    method.instructions.length > 0 ? `${GUILD_EMOJIS.report.tag} ${method.instructions}` : null,
    `${GUILD_EMOJIS.timer.tag} **Batas:** ${formatWib(order.expiresAt)}`,
    '',
    `${GUILD_EMOJIS.arrowGreen.tag} **Sudah transfer?** Kirim foto bukti langsung di channel ticket ini.`,
  ].filter((line): line is string => line !== null);

  const embed = createStoreEmbed({
    title: `Pembayaran — ${order.orderCode}`,
    description: lines.join('\n'),
  });

  const qrisAsset =
    method.qrImageUrl || method.type === 'QRIS' ? resolveQrisAsset(method.qrImageUrl) : null;

  files.push(
    ...decorateEmbedWithBrand(embed, {
      settings,
      logo: true,
      banner: qrisAsset ? 'none' : 'thin',
    }),
  );

  if (qrisAsset) {
    embed.setImage(qrisAsset.url);
    if (qrisAsset.file) {
      files.push(qrisAsset.file);
    }
  }

  return { embed, files };
}

export function buildPaymentInstructionEmbed(
  order: OrderRecord,
  method: PaymentMethodRecord,
): EmbedBuilder {
  return buildPaymentInstructionPayload(order, method).embed;
}

export function buildStaffPaymentReviewEmbed(
  order: OrderRecord,
  submission: PaymentSubmissionRecord,
): EmbedBuilder {
  const embed = createStoreEmbed({
    title: `Verifikasi Pembayaran — ${order.orderCode}`,
    description: `Pelanggan <@${order.customerDiscordId}> telah mengirim bukti pembayaran. Periksa nominal, penerima, dan waktu transfer secara manual sebelum menyetujui.`,
  }).addFields(
    {
      name: 'Detail Pesanan',
      value: [
        `• Kode Order: \`${order.orderCode}\``,
        `• Produk: **${order.productSnapshot}${order.variantSnapshot ? ` (${order.variantSnapshot})` : ''}** x${order.quantity}`,
        `• Total Seharusnya: **${formatIdr(order.totalPrice)}**`,
        `• Mode Pengiriman: \`${order.deliveryMode}\``,
        `• Ticket: ${order.ticketChannelId ? `<#${order.ticketChannelId}>` : 'Belum ada'}`,
      ].join('\n'),
      inline: false,
    },
    {
      name: 'Detail Bukti Pengajuan',
      value: [
        `• ID Submission: **#${submission.id}**`,
        `• Nominal Diklaim: ${submission.amountClaimed !== null ? `**${formatIdr(submission.amountClaimed)}**` : 'Tidak dicantumkan'}`,
        `• Catatan: ${submission.note ?? '-'}`,
        `• Dikirim: ${formatWib(submission.createdAt)}`,
        `• Lampiran: [Buka Bukti Pembayaran](${submission.attachmentUrl})`,
      ].join('\n'),
      inline: false,
    },
  );

  if (!submission.attachmentUrl.toLowerCase().endsWith('.pdf')) {
    embed.setImage(submission.attachmentUrl);
  }

  return embed;
}

export function buildAutoDeliveredPayload(
  order: OrderRecord,
  payloads: readonly string[],
  settings?: BrandMediaSettings | null,
): { embed: EmbedBuilder; files: AttachmentBuilder[] } {
  const productLabel = order.variantSnapshot
    ? `${order.productSnapshot} (${order.variantSnapshot})`
    : order.productSnapshot;
  const qtySuffix = order.quantity > 1 ? ` ×${order.quantity}` : '';
  const rawLines = payloads.join('\n');
  const safeBlockText = rawLines.replace(/```/g, '`\u200b`\u200b`');
  const previewBlock =
    safeBlockText.length > 3200
      ? `${safeBlockText.slice(0, 3200)}\n... (lihat daftar kode lengkap di file .txt terlampir)`
      : safeBlockText;

  const copyHint =
    payloads.length > 1
      ? `${GUILD_EMOJIS.arrowGreen.tag} **Salin semua kode (${payloads.length} unit) atau unduh file \`.txt\` terlampir:**`
      : `${GUILD_EMOJIS.arrowGreen.tag} **Klik tombol salin di kotak kode atau unduh file \`.txt\` terlampir:**`;

  const embed = createSuccessEmbed(
    `Kode Pesanan — ${order.orderCode}`,
    [
      `${GUILD_EMOJIS.approved.tag} Pembayaran terverifikasi!`,
      `${GUILD_EMOJIS.cart.tag} **Produk:** **${productLabel}**${qtySuffix}`,
      '',
      copyHint,
      '```',
      previewBlock,
      '```',
      `${GUILD_EMOJIS.shield.tag} Simpan kode & file \`.txt\` ini baik-baik, jangan bagikan ke siapa pun.`,
    ].join('\n'),
  );

  const brandFiles = decorateEmbedWithBrand(embed, {
    settings,
    logo: true,
    banner: 'main',
  });

  const safeFileSlug = order.orderCode.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 64);
  const txtFile = new AttachmentBuilder(Buffer.from(`${rawLines}\n`, 'utf8'), {
    name: `kode-${safeFileSlug}.txt`,
  });

  return { embed, files: [...brandFiles, txtFile] };
}

export function buildAutoDeliveredEmbed(
  order: OrderRecord,
  payloads: readonly string[],
): EmbedBuilder {
  return buildAutoDeliveredPayload(order, payloads).embed;
}

export function buildAutoDeliveredTicketNoticePayload(
  order: OrderRecord,
  options: { dmSent: boolean; settings?: BrandMediaSettings | null },
): { embed: EmbedBuilder; files: AttachmentBuilder[] } {
  const embed = buildAutoDeliveredTicketNoticeEmbed(order, { dmSent: options.dmSent });
  const files = decorateEmbedWithBrand(embed, {
    settings: options.settings,
    logo: true,
    banner: 'main',
  });
  return { embed, files };
}

export function buildAutoDeliveredTicketNoticeEmbed(
  order: OrderRecord,
  options: { dmSent: boolean },
): EmbedBuilder {
  const productLabel = order.variantSnapshot
    ? `${order.productSnapshot} (${order.variantSnapshot})`
    : order.productSnapshot;
  const qtySuffix = order.quantity > 1 ? ` ×${order.quantity}` : '';

  if (options.dmSent) {
    return createSuccessEmbed(
      `Kode Terkirim ke DM — ${order.orderCode}`,
      [
        `${GUILD_EMOJIS.approved.tag} Pembayaran terverifikasi!`,
        `${GUILD_EMOJIS.bot.tag} Kode & struk resmi untuk **${productLabel}**${qtySuffix} sudah dikirim privat ke **DM kamu** agar tetap aman walau ticket dihapus.`,
        '',
        `${GUILD_EMOJIS.paymentMobile.tag} Belum masuk atau terhapus? Klik **Kirim Ulang ke DM** di bawah.`,
        `${GUILD_EMOJIS.thankYou.tag} Klik **Konfirmasi Diterima** & beri **Vouch** kalau sudah aman ya!`,
      ].join('\n'),
    );
  }

  return createStoreEmbed({
    title: `DM Tertutup — Ambil Kode ${order.orderCode}`,
    description: [
      `${GUILD_EMOJIS.warning.tag} Pembayaran terverifikasi, tapi **DM kamu sedang tertutup** sehingga bot gagal mengirim kode ke DM.`,
      '',
      `${GUILD_EMOJIS.shield.tag} **Jangan khawatir, kode kamu tetap aman!** Pilih salah satu cara di bawah:`,
      `${GUILD_EMOJIS.paymentMobile.tag} **1.** Buka izin DM dari server ini lalu klik **Kirim Ulang ke DM** _(disarankan agar tersimpan permanen)_`,
      `${GUILD_EMOJIS.bot.tag} **2.** Klik **Lihat Kode (Privat)** — hanya tampil di layarmu & langsung salin sebelum ticket dihapus.`,
    ].join('\n'),
  });
}

export function buildManualProcessingPayload(
  order: OrderRecord,
  settings?: BrandMediaSettings | null,
): { embed: EmbedBuilder; files: AttachmentBuilder[] } {
  const embed = buildManualProcessingEmbed(order);
  const files = decorateEmbedWithBrand(embed, { settings, logo: true, banner: 'main' });
  return { embed, files };
}

export function buildManualProcessingEmbed(order: OrderRecord): EmbedBuilder {
  return createSuccessEmbed(
    `Pembayaran Disetujui — ${order.orderCode}`,
    `${GUILD_EMOJIS.approved.tag} Pembayaran untuk **${order.productSnapshot}** sudah diverifikasi!\n${GUILD_EMOJIS.timer.tag} Staff lagi proses pesananmu sekarang, tunggu sebentar ya.`,
  );
}

export function buildNeedsStockAlertEmbed(order: OrderRecord): EmbedBuilder {
  return createStoreEmbed({
    title: `Perlu Restok — ${order.orderCode}`,
    description: `Pembayaran pesanan \`${order.orderCode}\` sudah **diverifikasi**, tetapi stok digital untuk pengiriman otomatis sedang habis.\n\nStatus diubah menjadi **${getOrderStatusLabel('PAID_NEEDS_STOCK')}**. Admin dapat menambah stok dengan \`/stok tambah\` lalu mengirim via \`/stok kirim-pending kode_order:${order.orderCode}\`.`,
  });
}

export function buildManualDeliveredPayload(
  order: OrderRecord,
  summary: string,
  reference: string | null,
  settings?: BrandMediaSettings | null,
): { embed: EmbedBuilder; files: AttachmentBuilder[] } {
  const embed = buildManualDeliveredEmbed(order, summary, reference);
  const files = decorateEmbedWithBrand(embed, { settings, logo: true, banner: 'main' });
  return { embed, files };
}

export function buildManualDeliveredEmbed(
  order: OrderRecord,
  summary: string,
  reference: string | null,
): EmbedBuilder {
  const lines = [
    `${GUILD_EMOJIS.approved.tag} Pesanan **${order.productSnapshot}** sudah selesai dikirim!`,
    '',
    `${GUILD_EMOJIS.report.tag} **Info:** ${summary}`,
    reference ? `${GUILD_EMOJIS.link.tag} **Ref:** \`${reference}\`` : null,
    '',
    `${GUILD_EMOJIS.thankYou.tag} Klik **Konfirmasi Diterima** & kasih **Vouch** ya!`,
  ].filter((line): line is string => line !== null);

  return createSuccessEmbed(`Pesanan Terkirim — ${order.orderCode}`, lines.join('\n'));
}

export function buildStockOverviewEmbed(
  rows: readonly InventoryStockSummaryRow[],
  restockWaitingCounts?: ReadonlyMap<string, number>,
): EmbedBuilder {
  const embed = createStoreEmbed({
    title: `${STORE_BRAND.name} — Ringkasan Stok Inventori`,
    description:
      rows.length > 0
        ? 'Jumlah unit stok per produk/varian. Isi payload digital tidak pernah ditampilkan di ringkasan.'
        : 'Belum ada produk di katalog.',
  });

  if (rows.length > 0) {
    const lines = rows.slice(0, 20).map((row) => {
      const variant = row.variantName ? ` (${row.variantName})` : '';
      const hasStock = row.stockPolicy === 'UNLIMITED' || row.availableCount > 0;
      const stockEmoji = hasStock ? GUILD_EMOJIS.approved.tag : GUILD_EMOJIS.disapprove.tag;
      const policy =
        row.stockPolicy === 'UNLIMITED'
          ? 'UNLIMITED'
          : `Tersedia: **${row.availableCount}** | Dialokasikan: ${row.allocatedCount} | Terkirim: ${row.deliveredCount}${row.voidCount > 0 ? ` | Manual: ${row.voidCount}` : ''}`;
      const waitingKey = `${row.productId}_${row.variantId ?? 0}`;
      const waitingCount = restockWaitingCounts?.get(waitingKey) ?? 0;
      const waitingBadge =
        waitingCount > 0 ? ` • ${GUILD_EMOJIS.alert.tag} ${waitingCount} menunggu` : '';
      return `${stockEmoji} **${row.productName}${variant}** [${row.deliveryMode}] — ${policy}${waitingBadge}`;
    });

    embed.addFields({
      name: `Daftar Stok (${rows.length})`,
      value: lines.join('\n').slice(0, 1024),
      inline: false,
    });
  }

  return embed;
}

export function buildOrderAdminListEmbed(
  orders: readonly OrderRecord[],
  filterLabel: string,
): EmbedBuilder {
  const embed = createStoreEmbed({
    title: `${STORE_BRAND.name} — Manajemen Order (${filterLabel})`,
    description:
      orders.length > 0
        ? 'Gunakan `/order-admin detail kode_order:<kode>` untuk riwayat status dan bukti pembayaran lengkap.'
        : 'Tidak ada pesanan yang cocok dengan filter tersebut.',
  });

  if (orders.length > 0) {
    const lines = orders.map((order) => {
      const ticket = order.ticketChannelId ? ` <#${order.ticketChannelId}>` : '';
      return `• \`${order.orderCode}\` — <@${order.customerDiscordId}> • **${order.productSnapshot}** • **${formatIdr(order.totalPrice)}** • ${getOrderStatusLabel(order.status)}${ticket}`;
    });

    embed.addFields({
      name: `Order (${orders.length})`,
      value: lines.join('\n').slice(0, 1024),
      inline: false,
    });
  }

  return embed;
}

export function buildOrderAdminDetailEmbed(detail: OrderAdminDetailView): EmbedBuilder {
  const { order, history, submissions, deliveries } = detail;

  const historyLines =
    history.length > 0
      ? history
          .slice(-8)
          .map(
            (h) =>
              `• ${h.fromStatus ?? 'INIT'} → **${h.toStatus}** oleh \`${h.actorId}\` (${formatWib(h.createdAt)})${h.reason ? ` — ${h.reason}` : ''}`,
          )
          .join('\n')
      : '-';

  const submissionLines =
    submissions.length > 0
      ? submissions
          .slice(0, 5)
          .map(
            (s) =>
              `• **#${s.id}** [${s.status}] ${formatWib(s.createdAt)} — [Lampiran](${s.attachmentUrl})${s.rejectionReason ? ` (Ditolak: ${s.rejectionReason})` : ''}`,
          )
          .join('\n')
      : 'Belum ada bukti pembayaran.';

  const deliveryLines =
    deliveries.length > 0
      ? deliveries
          .slice(0, 5)
          .map(
            (d) =>
              `• **#${d.id}** [${d.deliveryMode}] oleh <@${d.deliveredBy}> (${formatWib(d.deliveredAt)})${d.inventoryItemId ? ` • Unit #${d.inventoryItemId}` : ''}${d.note ? ` — ${d.note}` : ''}`,
          )
          .join('\n')
      : 'Belum dikirim.';

  return createStoreEmbed({
    title: `Admin Detail — ${order.orderCode}`,
    description: `Status: **${getOrderStatusLabel(order.status)}** • Total: **${formatIdr(order.totalPrice)}**`,
  }).addFields(
    {
      name: 'Informasi Utama',
      value: [
        `• Pelanggan: <@${order.customerDiscordId}>`,
        `• Produk: **${order.productSnapshot}${order.variantSnapshot ? ` (${order.variantSnapshot})` : ''}** x${order.quantity}`,
        `• Pengiriman: \`${order.deliveryMode}\``,
        `• Ticket: ${order.ticketChannelId ? `<#${order.ticketChannelId}>` : order.ticketStatus}`,
        `• Dibuat: ${formatWib(order.createdAt)} | Expired: ${formatWib(order.expiresAt)}`,
      ].join('\n'),
      inline: false,
    },
    {
      name: 'Bukti Pembayaran',
      value: submissionLines.slice(0, 1024),
      inline: false,
    },
    {
      name: 'Pengiriman',
      value: deliveryLines.slice(0, 1024),
      inline: false,
    },
    {
      name: 'Riwayat Status',
      value: historyLines.slice(0, 1024),
      inline: false,
    },
  );
}

export function buildTransactionReportEmbed(
  summary: TransactionReportSummary,
  periodLabel: string,
): EmbedBuilder {
  return createStoreEmbed({
    title: `${STORE_BRAND.name} — Laporan Transaksi (${periodLabel})`,
    description: 'Ringkasan transaksi berdasarkan data persisten SQLite.',
  }).addFields(
    {
      name: 'Ringkasan Volume',
      value: [
        `• Total Order: **${summary.totalOrders}**`,
        `• Order Terbayar (Paid+): **${summary.paidOrdersCount}**`,
        `• Order Selesai (Completed): **${summary.completedOrdersCount}**`,
        `• Menunggu Verifikasi Staff: **${summary.pendingReviewCount}**`,
        `• Diproses Manual: **${summary.processingCount}**`,
        `• Menunggu Restok (AUTO): **${summary.needsStockCount}**`,
      ].join('\n'),
      inline: false,
    },
    {
      name: 'Ringkasan Nominal (IDR)',
      value: [
        `• Total Omzet Terverifikasi: **${formatIdr(summary.grossPaidRevenueIdr)}**`,
        `• Total Dana Refund: **${formatIdr(summary.refundedTotalIdr)}**`,
      ].join('\n'),
      inline: false,
    },
  );
}
