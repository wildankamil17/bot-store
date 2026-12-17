import type { EmbedBuilder } from 'discord.js';
import type { VipTierProgress } from '../../modules/loyalty/vip-tiers.js';
import {
  getOrderStatusLabel,
  type DeliveryMode,
  type OrderStatus,
} from '../../modules/orders/order-state-machine.js';
import type { CategoryRecord } from '../../repositories/catalog-repository.js';
import type { OrderRecord } from '../../repositories/order-repository.js';
import type {
  ActiveCatalogView,
  ProductAvailabilityView,
  VariantAvailabilityView,
} from '../../services/catalog-service.js';
import type { CheckoutPreview } from '../../services/order-service.js';
import { STORE_BRAND, formatIdr, formatWib } from '../../utils/format.js';
import { GUILD_EMOJIS } from '../../utils/guild-emojis.js';
import { createStoreEmbed, createSuccessEmbed } from './base-embed.js';

export function formatDeliveryModeLabel(mode: DeliveryMode): string {
  return mode === 'AUTO' ? 'Otomatis (setelah verifikasi staff)' : 'Manual oleh Staff';
}

function formatStockLabel(stock: number | null): string {
  if (stock === null) {
    return `${GUILD_EMOJIS.approved.tag} Tersedia`;
  }
  return stock > 0
    ? `${GUILD_EMOJIS.approved.tag} ${stock} unit tersedia`
    : `${GUILD_EMOJIS.disapprove.tag} Stok habis`;
}

export function buildShopPanelEmbed(catalog: ActiveCatalogView): EmbedBuilder {
  const embed = createStoreEmbed({
    title: `${STORE_BRAND.name} — Katalog Resmi`,
    description:
      'Pilih kategori di bawah untuk melihat daftar produk aktif, rincian harga Rupiah (IDR), dan memulai pesanan. Pembayaran diproses secara manual oleh staff dalam ticket privat.',
    brandColorHex: catalog.brandColorHex,
  });

  if (catalog.categories.length === 0) {
    return embed.addFields({
      name: 'Katalog Belum Tersedia',
      value:
        'Saat ini belum ada kategori atau produk aktif. Admin dapat menambahkan produk melalui `/produk`.',
    });
  }

  for (const category of catalog.categories.slice(0, 10)) {
    const products = catalog.productsByCategory.get(category.id) ?? [];
    const lines =
      products.length === 0
        ? ['Belum ada produk aktif pada kategori ini.']
        : products.slice(0, 8).map((item) => {
            const stockTag = item.isPurchasable
              ? item.availableStock === null
                ? 'Tersedia'
                : `${item.availableStock} unit`
              : 'Habis';
            const modeTag = item.product.deliveryMode === 'AUTO' ? 'AUTO' : 'MANUAL';
            return `${item.isPurchasable ? GUILD_EMOJIS.approved.tag : GUILD_EMOJIS.disapprove.tag} **${item.product.name}** — **${formatIdr(item.product.price)}** (${modeTag} • ${stockTag})`;
          });

    embed.addFields({
      name: category.name,
      value: lines.join('\n').slice(0, 1024),
      inline: false,
    });
  }

  return embed;
}

export function buildCategoryProductsEmbed(
  category: CategoryRecord,
  products: readonly ProductAvailabilityView[],
  brandColorHex?: string | null,
): EmbedBuilder {
  const embed = createStoreEmbed({
    title: `${STORE_BRAND.name} — Kategori ${category.name}`,
    description:
      products.length > 0
        ? 'Pilih salah satu produk di bawah untuk melihat rincian lengkap sebelum checkout.'
        : 'Belum ada produk aktif di kategori ini. Silakan pilih kategori lainnya.',
    brandColorHex,
  });

  if (products.length > 0) {
    const lines = products.slice(0, 20).map((item) => {
      const status = item.isPurchasable
        ? formatStockLabel(item.availableStock)
        : `${GUILD_EMOJIS.disapprove.tag} Stok habis`;
      const variantNote = item.variants.length > 0 ? ` • ${item.variants.length} varian` : '';
      return `• **${item.product.name}** — **${formatIdr(item.product.price)}** (${status}${variantNote})`;
    });

    embed.addFields({
      name: 'Daftar Produk',
      value: lines.join('\n').slice(0, 1024),
      inline: false,
    });
  }

  return embed;
}

export function buildProductDetailEmbed(
  detail: ProductAvailabilityView,
  selectedVariant: VariantAvailabilityView | null,
  brandColorHex?: string | null,
): EmbedBuilder {
  const effectivePrice = selectedVariant ? selectedVariant.effectivePrice : detail.product.price;
  const effectiveStock = selectedVariant ? selectedVariant.availableStock : detail.availableStock;
  const purchasable = selectedVariant ? selectedVariant.isPurchasable : detail.isPurchasable;

  const embed = createStoreEmbed({
    title: `${detail.product.name}${selectedVariant ? ` — ${selectedVariant.variant.name}` : ''}`,
    description:
      detail.product.description.length > 0
        ? detail.product.description
        : 'Produk resmi TOKO ACIL. Periksa detail pesanan sebelum melanjutkan checkout.',
    brandColorHex,
  }).addFields(
    {
      name: 'Harga',
      value: `**${formatIdr(effectivePrice)}**`,
      inline: true,
    },
    {
      name: 'Pengiriman',
      value: formatDeliveryModeLabel(detail.product.deliveryMode),
      inline: true,
    },
    {
      name: 'Ketersediaan',
      value: purchasable
        ? formatStockLabel(effectiveStock)
        : `${GUILD_EMOJIS.disapprove.tag} Tidak tersedia / Stok habis`,
      inline: true,
    },
    {
      name: 'Kategori & Aturan Order',
      value: [
        `• Kategori: **${detail.categoryName}**`,
        `• Tipe Checkout: Multi-kuantitas didukung (bisa beli lebih dari 1)`,
        detail.variants.length > 0 && !selectedVariant
          ? '• Pilih varian pada menu di bawah sebelum menekan **Beli Sekarang**.'
          : '• Klik **Beli Sekarang** untuk meninjau ringkasan pesanan.',
      ].join('\n'),
      inline: false,
    },
  );

  if (detail.product.imageUrl) {
    embed.setImage(detail.product.imageUrl);
  }

  return embed;
}

function getStatusEmojiTag(status: OrderStatus): string {
  switch (status) {
    case 'PAID':
    case 'DELIVERED':
    case 'COMPLETED':
      return GUILD_EMOJIS.approved.tag;
    case 'PAYMENT_REJECTED':
    case 'CANCELLED':
    case 'EXPIRED':
      return GUILD_EMOJIS.disapprove.tag;
    case 'PAID_NEEDS_STOCK':
    case 'REFUND_REQUESTED':
    case 'REFUNDED':
      return GUILD_EMOJIS.warning.tag;
    case 'PENDING_PAYMENT':
    case 'PAYMENT_SUBMITTED':
    case 'PROCESSING':
      return GUILD_EMOJIS.timer.tag;
  }
}

export function buildCheckoutPreviewEmbed(
  preview: CheckoutPreview,
  brandColorHex?: string | null,
): EmbedBuilder {
  const modeIcon =
    preview.deliveryMode === 'AUTO' ? GUILD_EMOJIS.bot.tag : GUILD_EMOJIS.verified.tag;

  return createStoreEmbed({
    title: `${STORE_BRAND.name} — Ringkasan Checkout`,
    description:
      'Periksa detail pesanan Anda di bawah ini. Setelah dikonfirmasi, Anda akan mengisi form singkat sebelum ticket privat dibuka.',
    brandColorHex,
  }).addFields(
    {
      name: 'Detail Pesanan',
      value: [
        `${GUILD_EMOJIS.cart.tag} **Produk:** **${preview.product.name}**`,
        preview.variant
          ? `${GUILD_EMOJIS.report.tag} **Varian:** **${preview.variant.name}**`
          : null,
        `${GUILD_EMOJIS.creditCard.tag} **Harga Satuan:** **${formatIdr(preview.unitPrice)}**`,
        `${GUILD_EMOJIS.payments.tag} **Estimasi Total (×${preview.quantity}):** **${formatIdr(preview.totalPrice)}**`,
        `${modeIcon} **Mode Pengiriman:** ${formatDeliveryModeLabel(preview.deliveryMode)}`,
      ]
        .filter((line): line is string => line !== null)
        .join('\n'),
      inline: false,
    },
    {
      name: 'Instruksi & Ketentuan',
      value: [
        `${GUILD_EMOJIS.timer.tag} Batas waktu pembayaran manual: **${preview.paymentExpiryMinutes} menit** setelah pesanan dibuat.`,
        `${GUILD_EMOJIS.verified.tag} Pembayaran diverifikasi secara manual oleh staff TOKO ACIL sebelum pesanan diproses.`,
        `${GUILD_EMOJIS.shield.tag} TOKO ACIL tidak pernah meminta password akun Roblox, cookie \`.ROBLOSECURITY\`, atau kode 2FA Anda.`,
      ].join('\n'),
      inline: false,
    },
  );
}

export function buildOrderDetailEmbed(
  order: OrderRecord,
  brandColorHex?: string | null,
  options: { insideTicket?: boolean; claimedByDiscordId?: string | null } = {},
): EmbedBuilder {
  const totalDisplay =
    order.totalPrice > 0 ? formatIdr(order.totalPrice) : 'Sesuai Pricelist (Konfirmasi Staff)';
  const modeDisplay =
    order.deliveryMode === 'AUTO'
      ? `${GUILD_EMOJIS.bot.tag} **Pengiriman:** Otomatis ke DM`
      : `${GUILD_EMOJIS.verified.tag} **Pengiriman:** Manual Staff`;
  const qtySuffix = order.quantity > 1 ? ` ×${order.quantity}` : '';

  const infoLines = [
    `${getStatusEmojiTag(order.status)} **Status:** **${getOrderStatusLabel(order.status)}**`,
    '',
    `${GUILD_EMOJIS.cart.tag} **Produk:** **${order.productSnapshot}**${qtySuffix}`,
    order.variantSnapshot
      ? `${GUILD_EMOJIS.report.tag} **${order.productId === null ? 'Detail' : 'Varian'}:** ${order.variantSnapshot}`
      : null,
    `${GUILD_EMOJIS.payments.tag} **Total:** **${totalDisplay}**`,
    modeDisplay,
    `${GUILD_EMOJIS.member.tag} **Buyer:** <@${order.customerDiscordId}>`,
    options.insideTicket
      ? `${GUILD_EMOJIS.shield.tag} **Ditangani Oleh:** ${
          options.claimedByDiscordId ? `<@${options.claimedByDiscordId}>` : '_Belum di-claim staff_'
        }`
      : null,
    !options.insideTicket && order.ticketChannelId
      ? `${GUILD_EMOJIS.ticket.tag} **Ticket:** <#${order.ticketChannelId}>`
      : null,
    `${GUILD_EMOJIS.timer.tag} **Batas Bayar:** ${formatWib(order.expiresAt)}`,
  ].filter((line): line is string => line !== null);

  return createStoreEmbed({
    title: `Order ${order.orderCode}`,
    description: infoLines.join('\n'),
    brandColorHex,
  });
}

export function buildTicketWelcomeEmbed(
  order: OrderRecord,
  brandColorHex?: string | null,
  options: { claimedByDiscordId?: string | null } = {},
): EmbedBuilder {
  const finishLine =
    order.deliveryMode === 'AUTO'
      ? `${GUILD_EMOJIS.bot.tag} Kode & struk resmi langsung dikirim otomatis ke **DM** setelah di-approve`
      : `${GUILD_EMOJIS.verified.tag} Staff langsung proses pesananmu setelah di-approve`;

  return buildOrderDetailEmbed(order, brandColorHex, {
    insideTicket: true,
    claimedByDiscordId: options.claimedByDiscordId,
  }).addFields({
    name: 'Cara Bayar Cepat',
    value: [
      `${GUILD_EMOJIS.creditCard.tag} Klik **Pilih Metode Bayar** di bawah`,
      `${GUILD_EMOJIS.payments.tag} Transfer & kirim **foto bukti** langsung di sini`,
      finishLine,
    ].join('\n'),
    inline: false,
  });
}

export function buildCustomerOrdersEmbed(
  orders: readonly OrderRecord[],
  brandColorHex?: string | null,
  memberTierInfo?: { totalSpentIdr: number; progress: VipTierProgress } | null,
): EmbedBuilder {
  const embed = createStoreEmbed({
    title: `${STORE_BRAND.name} — Daftar Pesanan Anda`,
    description:
      orders.length > 0
        ? 'Berikut ringkasan pesanan terbaru milik Anda. Gunakan `/order lihat kode_order:<kode>` untuk detail lengkap.'
        : 'Anda belum memiliki pesanan di TOKO ACIL. Pilih produk dari panel Order untuk mulai berbelanja.',
    brandColorHex,
  });

  if (memberTierInfo && (memberTierInfo.progress.currentTier || memberTierInfo.progress.nextTier)) {
    const { currentTier, nextTier, remainingToNextIdr } = memberTierInfo.progress;
    const tierLines = [
      `${GUILD_EMOJIS.payments.tag} **Total Belanja Terverifikasi:** **${formatIdr(memberTierInfo.totalSpentIdr)}**`,
      `${GUILD_EMOJIS.king.tag} **Tier Saat Ini:** ${currentTier ? `<@&${currentTier.roleId}> (**${currentTier.name}**)` : 'Belum mencapai tier pertama'}`,
      nextTier && remainingToNextIdr !== null
        ? `${GUILD_EMOJIS.arrowGreen.tag} **Target Berikutnya:** **${nextTier.name}** (kurang **${formatIdr(remainingToNextIdr)}** lagi)`
        : `${GUILD_EMOJIS.king.tag} **Status:** **Tier Tertinggi**`,
    ];
    embed.addFields({
      name: 'Status Member / VIP',
      value: tierLines.join('\n'),
      inline: false,
    });
  }

  if (orders.length > 0) {
    const lines = orders.map((order) => {
      const variant = order.variantSnapshot ? ` (${order.variantSnapshot})` : '';
      const ticket = order.ticketChannelId ? ` • <#${order.ticketChannelId}>` : '';
      return `• \`${order.orderCode}\` — **${order.productSnapshot}${variant}** • **${formatIdr(order.totalPrice)}** • ${getOrderStatusLabel(order.status)}${ticket}`;
    });

    embed.addFields({
      name: `Pesanan Terbaru (${orders.length})`,
      value: lines.join('\n').slice(0, 1024),
      inline: false,
    });
  }

  return embed;
}

export function buildAdminProductListEmbed(
  products: readonly ProductAvailabilityView[],
): EmbedBuilder {
  const embed = createStoreEmbed({
    title: `${STORE_BRAND.name} — Daftar Produk (Admin)`,
    description:
      products.length > 0
        ? 'Daftar seluruh produk non-deleted pada katalog TOKO ACIL.'
        : 'Belum ada produk. Tambahkan kategori lalu produk menggunakan `/produk`.',
  });

  if (products.length > 0) {
    const lines = products.slice(0, 20).map((item) => {
      const activeText = item.product.active ? 'Aktif' : 'Nonaktif';
      const stockText =
        item.product.stockPolicy === 'UNLIMITED'
          ? 'UNLIMITED'
          : `Stok: ${item.availableStock ?? 0}`;
      return `• [${item.categoryName}] **${item.product.name}** — ${formatIdr(item.product.price)} • ${item.product.deliveryMode} • ${stockText} • ${activeText}`;
    });

    embed.addFields({
      name: `Total Produk: ${products.length}`,
      value: lines.join('\n').slice(0, 1024),
      inline: false,
    });
  }

  return embed;
}

export function buildOrderCreatedConfirmationEmbed(order: OrderRecord): EmbedBuilder {
  const totalDisplay = order.totalPrice > 0 ? formatIdr(order.totalPrice) : 'Sesuai Pricelist';
  const ticketLine = order.ticketChannelId
    ? `${GUILD_EMOJIS.ticket.tag} Langsung ke ticket kamu: <#${order.ticketChannelId}>`
    : `${GUILD_EMOJIS.warning.tag} Ticket sedang dipulihkan. Gunakan \`/order retry-ticket\`.`;

  return createSuccessEmbed(
    `Order Dibuat — ${order.orderCode}`,
    [
      `${GUILD_EMOJIS.cart.tag} **${order.productSnapshot}**`,
      `${GUILD_EMOJIS.payments.tag} **${totalDisplay}**`,
      '',
      ticketLine,
    ].join('\n'),
  );
}
