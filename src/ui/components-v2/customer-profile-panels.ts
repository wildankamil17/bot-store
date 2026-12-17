import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  SectionBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  StringSelectMenuBuilder,
  TextDisplayBuilder,
  ThumbnailBuilder,
  type AttachmentBuilder,
} from 'discord.js';
import { buildCustomId } from '../../interactions/custom-id.js';
import { getOrderStatusLabel, type OrderStatus } from '../../modules/orders/order-state-machine.js';
import { formatInvoiceNumber } from '../../modules/orders/receipt-and-feed.js';
import type { OrderRecord } from '../../repositories/order-repository.js';
import type {
  CustomerOwnedOrderView,
  CustomerProfileView,
} from '../../services/customer-profile-service.js';
import { resolveLogoAsset } from '../../utils/brand-assets.js';
import { STORE_BRAND, formatIdr, formatWib, hexColorToInt } from '../../utils/format.js';
import { GUILD_EMOJIS } from '../../utils/guild-emojis.js';
import type { ComponentsV2Payload } from './storefront-panels.js';

function createDivider(): SeparatorBuilder {
  return new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);
}

function createBrandFooterText(): TextDisplayBuilder {
  return new TextDisplayBuilder().setContent(`-# ${STORE_BRAND.footerText}`);
}

function getStatusEmojiTag(status: OrderStatus): string {
  switch (status) {
    case 'DELIVERED':
    case 'COMPLETED':
      return GUILD_EMOJIS.approved.tag;
    case 'CANCELLED':
    case 'EXPIRED':
    case 'PAYMENT_REJECTED':
    case 'REFUNDED':
      return GUILD_EMOJIS.disapprove.tag;
    case 'PAID_NEEDS_STOCK':
    case 'REFUND_REQUESTED':
      return GUILD_EMOJIS.warning.tag;
    default:
      return GUILD_EMOJIS.pending.tag;
  }
}

export function buildVipProgressBar(
  totalSpentIdr: number,
  currentTierMinIdr: number,
  nextTierMinIdr: number,
  segments = 10,
): { bar: string; percent: number } {
  const span = Math.max(1, nextTierMinIdr - currentTierMinIdr);
  const progress = Math.max(0, totalSpentIdr - currentTierMinIdr);
  const ratio = Math.min(1, progress / span);
  const percent = Math.min(100, Math.max(0, Math.floor(ratio * 100)));
  const filled = Math.round(ratio * segments);
  const empty = Math.max(0, segments - filled);
  return {
    bar: `${'█'.repeat(filled)}${'░'.repeat(empty)}`,
    percent,
  };
}

function formatProductDisplay(order: OrderRecord): string {
  return order.variantSnapshot
    ? `${order.productSnapshot} (${order.variantSnapshot})`
    : order.productSnapshot;
}

export function buildCustomerProfileCard(params: {
  profile: CustomerProfileView;
  displayName: string;
  avatarUrl?: string | null;
}): ComponentsV2Payload {
  const { profile } = params;
  const files: AttachmentBuilder[] = [];
  const logo = params.avatarUrl ? null : resolveLogoAsset(profile.settings ?? undefined);
  if (logo?.file) {
    files.push(logo.file);
  }
  const thumbnailUrl = params.avatarUrl ?? logo?.url ?? null;

  const container = new ContainerBuilder().setAccentColor(
    hexColorToInt(profile.settings?.brandColorHex),
  );

  const rankText =
    profile.stats.spenderRank !== null
      ? `• Peringkat **#${profile.stats.spenderRank}** dari ${profile.stats.totalSpendersCount} pembeli`
      : '• Belum ada transaksi terverifikasi';

  const vouchText =
    profile.vouchSummary.vouchCount > 0
      ? `**${profile.vouchSummary.vouchCount}** ulasan (rata-rata **${profile.vouchSummary.averageRating.toFixed(1)}/5**)`
      : 'Belum ada ulasan';

  const headerLines = [
    `## ${GUILD_EMOJIS.user.tag} PROFIL PEMBELI - ${STORE_BRAND.name}`,
    `${GUILD_EMOJIS.member.tag} **Member:** <@${profile.customerDiscordId}> ${rankText}`,
    `${GUILD_EMOJIS.payments.tag} **Total Belanja:** **${formatIdr(profile.stats.totalSpentIdr)}**`,
    `${GUILD_EMOJIS.cart.tag} **Pesanan:** **${profile.stats.paidOrdersCount}** terverifikasi dari **${profile.stats.totalOrdersCount}** total (${profile.stats.autoDeliverableOrdersCount} kode AUTO siap ambil ulang)`,
    `${GUILD_EMOJIS.thankYou.tag} **Vouch:** ${vouchText}`,
    profile.stats.lastOrderAt
      ? `${GUILD_EMOJIS.timer.tag} **Order Terakhir:** ${formatWib(profile.stats.lastOrderAt)}`
      : null,
  ].filter((line): line is string => line !== null);

  if (thumbnailUrl) {
    container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(headerLines.join('\n')))
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(thumbnailUrl)),
    );
  } else {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(headerLines.join('\n')));
  }

  // VIP Loyalty Tier section
  if (profile.vipTiersConfigured) {
    container.addSeparatorComponents(createDivider());
    const { currentTier, nextTier, remainingToNextIdr } = profile.vipProgress;
    const tierLines: string[] = [`### ${GUILD_EMOJIS.king.tag} Status Member VIP`];

    if (currentTier) {
      tierLines.push(
        `${GUILD_EMOJIS.verified.tag} **Tier Aktif:** <@&${currentTier.roleId}> (**${currentTier.name}**)`,
      );
    } else {
      tierLines.push(`${GUILD_EMOJIS.member.tag} **Tier Aktif:** Member Reguler`);
    }

    if (nextTier && remainingToNextIdr !== null) {
      const prevMin = currentTier?.minSpentIdr ?? 0;
      const { bar, percent } = buildVipProgressBar(
        profile.stats.totalSpentIdr,
        prevMin,
        nextTier.minSpentIdr,
      );
      tierLines.push(
        `${GUILD_EMOJIS.arrowGreen.tag} **Progress ke ${nextTier.name}:** \`[${bar}]\` **${percent}%**`,
      );
      tierLines.push(
        `-# Belanja **${formatIdr(remainingToNextIdr)}** lagi untuk membuka tier **${nextTier.name}**.`,
      );
    } else if (currentTier) {
      tierLines.push(
        `${GUILD_EMOJIS.approved.tag} **Tier Tertinggi Tercapai!** Terima kasih sudah menjadi pelanggan setia ${STORE_BRAND.name}.`,
      );
    }

    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(tierLines.join('\n')));
  }

  // Recent Orders Summary
  container.addSeparatorComponents(createDivider());
  const vouchedSet = new Set(profile.vouchSummary.vouchedOrderIds);
  const orderSectionLines: string[] = [`### ${GUILD_EMOJIS.report.tag} Riwayat Pesanan Terbaru`];

  if (profile.recentOrders.length === 0) {
    orderSectionLines.push(
      '_Kamu belum memiliki riwayat pesanan di server ini. Klik **Katalog & Order** di bawah untuk mulai belanja!_',
    );
  } else {
    const shown = profile.recentOrders.slice(0, 6);
    for (const order of shown) {
      const emoji = getStatusEmojiTag(order.status);
      const inv = formatInvoiceNumber(order.id);
      const productText = formatProductDisplay(order);
      const isDone = order.status === 'DELIVERED' || order.status === 'COMPLETED';
      const modeBadge =
        order.deliveryMode === 'AUTO' && isDone
          ? ' `[KODE READY]`'
          : isDone
            ? ' `[STRUK READY]`'
            : '';
      const vouchTag = isDone && vouchedSet.has(order.id) ? ' ⭐' : '';
      orderSectionLines.push(
        `${emoji} \`${inv}\` **${productText}** x${order.quantity} (${formatIdr(order.totalPrice)}) - ${getOrderStatusLabel(order.status)}${modeBadge}${vouchTag}`,
      );
    }
    if (profile.recentOrders.length > shown.length) {
      orderSectionLines.push(
        `-# Menampilkan ${shown.length} dari ${profile.recentOrders.length} pesanan terbaru. Pilih pesanan di menu bawah untuk lihat detail atau ambil ulang kode/struk.`,
      );
    } else {
      orderSectionLines.push(
        '-# Pilih pesanan di dropdown bawah untuk lihat detail, kirim ulang struk/kode ke DM, vouch, atau klaim garansi.',
      );
    }
  }

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(orderSectionLines.join('\n').slice(0, 3800)),
  );

  // Active Restock Subscriptions Summary (only shown when user has active subscriptions)
  if (profile.activeRestocks.length > 0) {
    container.addSeparatorComponents(createDivider());
    const restockLines = [
      `### ${GUILD_EMOJIS.alert.tag} Notifikasi Restock Aktif (${profile.activeRestocks.length})`,
      ...profile.activeRestocks.slice(0, 5).map((sub) => {
        const label = sub.variantName ? `${sub.productName} (${sub.variantName})` : sub.productName;
        return `${GUILD_EMOJIS.arrow.tag} **${label}** (${formatIdr(sub.effectivePrice)})`;
      }),
    ];
    if (profile.activeRestocks.length > 5) {
      restockLines.push(`-# ...dan ${profile.activeRestocks.length - 5} produk lainnya.`);
    }
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(restockLines.join('\n')),
    );
  }

  container.addSeparatorComponents(createDivider());

  // Order Selection Dropdown for Self-Service Code & Receipt Recovery
  if (profile.recentOrders.length > 0) {
    const select = new StringSelectMenuBuilder()
      .setCustomId(buildCustomId({ domain: 'profile', action: 'select_order' }))
      .setPlaceholder('Pilih pesanan untuk detail / ambil ulang kode & struk...')
      .addOptions(
        profile.recentOrders.slice(0, 15).map((order) => {
          const inv = formatInvoiceNumber(order.id);
          const modePrefix = order.deliveryMode === 'AUTO' ? '[AUTO]' : '[MANUAL]';
          const productText = formatProductDisplay(order);
          const isDone = order.status === 'DELIVERED' || order.status === 'COMPLETED';
          const recoveryHint =
            order.deliveryMode === 'AUTO' && isDone
              ? 'Ambil ulang kode'
              : isDone
                ? 'Ambil ulang struk'
                : getOrderStatusLabel(order.status);

          return {
            label: `${modePrefix} ${productText} (${inv})`.slice(0, 100),
            value: String(order.id),
            description:
              `${formatIdr(order.totalPrice)} • ${recoveryHint} • ${order.orderCode}`.slice(0, 100),
            emoji:
              order.deliveryMode === 'AUTO' && isDone
                ? GUILD_EMOJIS.bot.button
                : isDone
                  ? GUILD_EMOJIS.approved.button
                  : GUILD_EMOJIS.ticket.button,
          };
        }),
      );

    container.addActionRowComponents(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select),
    );
  }

  // Action Buttons
  const buttons: ButtonBuilder[] = [
    new ButtonBuilder()
      .setCustomId(buildCustomId({ domain: 'profile', action: 'refresh' }))
      .setLabel('Refresh Profil')
      .setEmoji(GUILD_EMOJIS.refresh.button)
      .setStyle(ButtonStyle.Secondary),
  ];

  if (profile.activeRestocks.length > 0) {
    buttons.push(
      new ButtonBuilder()
        .setCustomId(buildCustomId({ domain: 'profile', action: 'restock_manage' }))
        .setLabel(`Kelola Restock (${profile.activeRestocks.length})`)
        .setEmoji(GUILD_EMOJIS.alert.button)
        .setStyle(ButtonStyle.Secondary),
    );
  }

  buttons.push(
    new ButtonBuilder()
      .setCustomId(buildCustomId({ domain: 'shop', action: 'refresh' }))
      .setLabel('Katalog & Order')
      .setEmoji(GUILD_EMOJIS.cart.button)
      .setStyle(ButtonStyle.Primary),
  );

  container.addActionRowComponents(new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons));
  container.addSeparatorComponents(createDivider());
  container.addTextDisplayComponents(createBrandFooterText());

  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    files,
  };
}

export function buildCustomerOrderDetailCard(params: {
  view: CustomerOwnedOrderView;
}): ComponentsV2Payload {
  const { view } = params;
  const { order } = view;
  const files: AttachmentBuilder[] = [];
  const logo = resolveLogoAsset(view.settings ?? undefined);
  if (logo?.file) {
    files.push(logo.file);
  }

  const isDone = order.status === 'DELIVERED' || order.status === 'COMPLETED';
  const isNegative =
    order.status === 'CANCELLED' ||
    order.status === 'EXPIRED' ||
    order.status === 'PAYMENT_REJECTED' ||
    order.status === 'REFUNDED';
  const accentColor = isDone
    ? STORE_BRAND.successColorInt
    : isNegative
      ? STORE_BRAND.errorColorInt
      : hexColorToInt(view.settings?.brandColorHex);

  const container = new ContainerBuilder().setAccentColor(accentColor);
  const invoiceNo = formatInvoiceNumber(order.id);
  const productDisplay = formatProductDisplay(order);
  const deliveryLabel =
    order.deliveryMode === 'AUTO'
      ? 'Pengiriman Otomatis (Kode Digital)'
      : 'Diproses Staff (Manual)';

  const headerLines = [
    `## ${GUILD_EMOJIS.ticketAlt.tag} DETAIL PESANAN - ${invoiceNo}`,
    `${getStatusEmojiTag(order.status)} **Status:** **${getOrderStatusLabel(order.status)}**`,
    `${GUILD_EMOJIS.ticket.tag} **Kode Order:** \`${order.orderCode}\``,
    `${GUILD_EMOJIS.timer.tag} **Dibuat:** ${formatWib(order.createdAt)}`,
    view.deliveredAtIso
      ? `${GUILD_EMOJIS.approved.tag} **Terkirim:** ${formatWib(view.deliveredAtIso)}`
      : null,
  ].filter((line): line is string => line !== null);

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
    `${GUILD_EMOJIS.cart.tag} **Produk:** **${productDisplay}** x **${order.quantity}**`,
    `${GUILD_EMOJIS.pricetag.tag} **Harga Satuan:** ${formatIdr(order.unitPrice)}`,
    `${GUILD_EMOJIS.payments.tag} **Total Bayar:** **${formatIdr(order.totalPrice)}**`,
    `${order.deliveryMode === 'AUTO' ? GUILD_EMOJIS.bot.tag : GUILD_EMOJIS.verified.tag} **Metode Kirim:** ${deliveryLabel}`,
    view.deliveryReference
      ? `${GUILD_EMOJIS.link.tag} **Referensi:** \`${view.deliveryReference}\``
      : null,
    order.ticketStatus === 'OPEN' && order.ticketChannelId
      ? `${GUILD_EMOJIS.arrow.tag} **Channel Ticket:** <#${order.ticketChannelId}>`
      : null,
    '',
    view.canRecoverAutoCode
      ? `${GUILD_EMOJIS.shield.tag} DM ketimbun atau terhapus? Gunakan tombol di bawah untuk **kirim ulang kode + file .txt ke DM** atau **lihat langsung secara privat** di sini.`
      : view.canViewReceipt
        ? `${GUILD_EMOJIS.shield.tag} Kamu bisa **kirim ulang struk resmi ke DM** atau **tampilkan struk secara privat** di sini kapan saja.`
        : `${GUILD_EMOJIS.pending.tag} Struk resmi dan fitur ambil ulang kode akan aktif otomatis setelah pesanan berstatus **Terkirim**.`,
  ].filter((line): line is string => line !== null);

  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(detailLines.join('\n')));
  container.addSeparatorComponents(createDivider());

  // Row 1: Primary self-service recovery actions
  const primaryRowButtons: ButtonBuilder[] = [];
  if (view.canRecoverAutoCode) {
    primaryRowButtons.push(
      new ButtonBuilder()
        .setCustomId(
          buildCustomId({ domain: 'delivery', action: 'resend_dm', entityId: String(order.id) }),
        )
        .setLabel('Kirim Ulang Kode ke DM')
        .setEmoji(GUILD_EMOJIS.paymentMobile.button)
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId(
          buildCustomId({ domain: 'delivery', action: 'reveal_code', entityId: String(order.id) }),
        )
        .setLabel('Lihat Kode (Privat)')
        .setEmoji(GUILD_EMOJIS.shield.button)
        .setStyle(ButtonStyle.Secondary),
    );
  } else if (view.canViewReceipt) {
    primaryRowButtons.push(
      new ButtonBuilder()
        .setCustomId(
          buildCustomId({
            domain: 'profile',
            action: 'resend_receipt',
            entityId: String(order.id),
          }),
        )
        .setLabel('Kirim Ulang Struk ke DM')
        .setEmoji(GUILD_EMOJIS.paymentMobile.button)
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId(
          buildCustomId({ domain: 'profile', action: 'view_receipt', entityId: String(order.id) }),
        )
        .setLabel('Lihat Struk (Privat)')
        .setEmoji(GUILD_EMOJIS.report.button)
        .setStyle(ButtonStyle.Secondary),
    );
  }

  if (view.canConfirmReceived) {
    primaryRowButtons.push(
      new ButtonBuilder()
        .setCustomId(
          buildCustomId({
            domain: 'order',
            action: 'confirm_received',
            entityId: String(order.id),
          }),
        )
        .setLabel('Konfirmasi Diterima')
        .setEmoji(GUILD_EMOJIS.approved.button)
        .setStyle(ButtonStyle.Success),
    );
  }

  if (primaryRowButtons.length > 0) {
    container.addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(...primaryRowButtons),
    );
  }

  // Row 2: Vouch, Warranty, Back to Profile
  const secondaryRowButtons: ButtonBuilder[] = [];
  if (view.canVouch) {
    secondaryRowButtons.push(
      new ButtonBuilder()
        .setCustomId(
          buildCustomId({ domain: 'vouch', action: 'open_modal', entityId: String(order.id) }),
        )
        .setLabel('Beri Vouch / Rating')
        .setEmoji(GUILD_EMOJIS.thankYou.button)
        .setStyle(ButtonStyle.Success),
    );
  }
  if (view.canClaimWarranty) {
    secondaryRowButtons.push(
      new ButtonBuilder()
        .setCustomId(
          buildCustomId({ domain: 'warranty', action: 'claim', entityId: String(order.id) }),
        )
        .setLabel('Klaim Garansi')
        .setEmoji(GUILD_EMOJIS.shield.button)
        .setStyle(ButtonStyle.Secondary),
    );
  }
  secondaryRowButtons.push(
    new ButtonBuilder()
      .setCustomId(buildCustomId({ domain: 'profile', action: 'refresh' }))
      .setLabel('Kembali ke Profil')
      .setEmoji(GUILD_EMOJIS.user.button)
      .setStyle(ButtonStyle.Secondary),
  );

  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(...secondaryRowButtons),
  );

  container.addSeparatorComponents(createDivider());
  container.addTextDisplayComponents(createBrandFooterText());

  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    files,
  };
}

export function buildCustomerRestockManageCard(params: {
  profile: CustomerProfileView;
  noticeText?: string | null;
}): ComponentsV2Payload {
  const { profile } = params;
  const files: AttachmentBuilder[] = [];
  const logo = resolveLogoAsset(profile.settings ?? undefined);
  if (logo?.file) {
    files.push(logo.file);
  }

  const container = new ContainerBuilder().setAccentColor(
    hexColorToInt(profile.settings?.brandColorHex),
  );

  const lines = [
    `## ${GUILD_EMOJIS.alert.tag} KELOLA NOTIFIKASI RESTOCK - ${STORE_BRAND.name}`,
    params.noticeText ? `${GUILD_EMOJIS.approved.tag} ${params.noticeText}\n` : null,
    profile.activeRestocks.length > 0
      ? 'Daftar produk yang sedang kamu tunggu notifikasi restock-nya via DM:'
      : '_Tidak ada langganan notifikasi restock yang aktif saat ini._',
  ].filter((line): line is string => line !== null);

  if (profile.activeRestocks.length > 0) {
    lines.push('');
    for (const sub of profile.activeRestocks) {
      const label = sub.variantName ? `${sub.productName} (${sub.variantName})` : sub.productName;
      lines.push(
        `${GUILD_EMOJIS.arrow.tag} **${label}** (${formatIdr(sub.effectivePrice)}) - aktif sejak ${formatWib(sub.createdAt)}`,
      );
    }
  }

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

  if (profile.activeRestocks.length > 0) {
    const select = new StringSelectMenuBuilder()
      .setCustomId(buildCustomId({ domain: 'profile', action: 'restock_cancel' }))
      .setPlaceholder('Pilih notifikasi restock yang ingin dibatalkan...')
      .addOptions(
        profile.activeRestocks.slice(0, 25).map((sub) => {
          const label = sub.variantName
            ? `${sub.productName} (${sub.variantName})`
            : sub.productName;
          return {
            label: `Batalkan: ${label}`.slice(0, 100),
            value: String(sub.id),
            description: `${formatIdr(sub.effectivePrice)} • Klik untuk hentikan notif DM`.slice(
              0,
              100,
            ),
            emoji: GUILD_EMOJIS.disapprove.button,
          };
        }),
      );

    container.addActionRowComponents(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select),
    );
  }

  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(buildCustomId({ domain: 'profile', action: 'refresh' }))
        .setLabel('Kembali ke Profil')
        .setEmoji(GUILD_EMOJIS.user.button)
        .setStyle(ButtonStyle.Primary),
    ),
  );

  container.addSeparatorComponents(createDivider());
  container.addTextDisplayComponents(createBrandFooterText());

  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    files,
  };
}
