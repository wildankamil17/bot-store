import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  ModalBuilder,
  SectionBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  StringSelectMenuBuilder,
  TextDisplayBuilder,
  TextInputBuilder,
  TextInputStyle,
  ThumbnailBuilder,
  type AttachmentBuilder,
} from 'discord.js';
import { buildCustomId } from '../../interactions/custom-id.js';
import { resolveVipTierForSpend, type VipTierConfig } from '../../modules/loyalty/vip-tiers.js';
import type { CategoryRecord } from '../../repositories/catalog-repository.js';
import type { GuildSettings } from '../../repositories/guild-settings-repository.js';
import type { PaymentMethodRecord } from '../../repositories/payment-repository.js';
import type { TopSpenderRecord } from '../../repositories/report-repository.js';
import type { VouchRecord } from '../../repositories/vouch-repository.js';
import type { ActiveCatalogView, ProductAvailabilityView } from '../../services/catalog-service.js';
import {
  resolveLogoAsset,
  resolveMainBannerAsset,
  resolveQrisAsset,
  resolveThinBannerAsset,
} from '../../utils/brand-assets.js';
import { STORE_BRAND, formatIdr, formatWib, hexColorToInt } from '../../utils/format.js';
import { GUILD_EMOJIS, resolvePaymentMethodEmoji } from '../../utils/guild-emojis.js';
import { formatPaymentTypeLabel } from '../embeds/payment-delivery-embeds.js';

export interface ComponentsV2Payload {
  flags: number;
  components: [ContainerBuilder];
  files: AttachmentBuilder[];
}

function createBrandFooterText(): TextDisplayBuilder {
  return new TextDisplayBuilder().setContent(`-# ${STORE_BRAND.footerText}`);
}

function createDivider(): SeparatorBuilder {
  return new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);
}

function buildSectionOrText(
  container: ContainerBuilder,
  markdownLines: readonly string[],
  thumbnailUrl?: string | null,
): void {
  const joined = markdownLines.filter((line) => line.length > 0).join('\n');
  if (thumbnailUrl) {
    const section = new SectionBuilder()
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(joined))
      .setThumbnailAccessory(new ThumbnailBuilder().setURL(thumbnailUrl));
    container.addSectionComponents(section);
  } else {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(joined));
  }
}

export function buildStoreStatusPanel(params: {
  settings: GuildSettings | null;
  isOpen: boolean;
  customNote?: string | null;
}): ComponentsV2Payload {
  const files: AttachmentBuilder[] = [];
  const banner = resolveMainBannerAsset(params.settings ?? undefined);
  if (banner?.file) {
    files.push(banner.file);
  }

  const accentColor = params.isOpen
    ? hexColorToInt(params.settings?.brandColorHex)
    : STORE_BRAND.errorColorInt;
  const container = new ContainerBuilder().setAccentColor(accentColor);

  if (banner) {
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(banner.url)),
    );
  }

  const statusHeadline = params.isOpen
    ? `## ${GUILD_EMOJIS.brand.tag} ${STORE_BRAND.name} OPEN!`
    : `## ${GUILD_EMOJIS.danger.tag} ${STORE_BRAND.name} CLOSED!`;

  const statusIntro = params.isOpen
    ? `${GUILD_EMOJIS.approved.tag} Toko sedang **BUKA** dan siap melayani pesanan Anda dengan proses cepat & terverifikasi.`
    : `${GUILD_EMOJIS.disapprove.tag} Toko sedang **TUTUP** sementara. Pesanan akan kembali diproses saat jam operasional dibuka.`;

  const hoursText =
    params.settings?.operationalHoursText?.trim() || 'Setiap hari • 08:00 – 23:00 WIB';

  const navLines: string[] = [];
  if (params.settings?.shopChannelId) {
    navLines.push(`${GUILD_EMOJIS.arrow.tag} Katalog & Order: <#${params.settings.shopChannelId}>`);
  }
  if (params.settings?.vouchChannelId) {
    navLines.push(
      `${GUILD_EMOJIS.arrow.tag} Testimoni / Vouch: <#${params.settings.vouchChannelId}>`,
    );
  }
  if (params.settings?.promoChannelId) {
    navLines.push(`${GUILD_EMOJIS.arrow.tag} Info Promo: <#${params.settings.promoChannelId}>`);
  }

  const bodyLines = [
    statusHeadline,
    statusIntro,
    '',
    `${GUILD_EMOJIS.timer.tag} **Jam Operasional:** ${hoursText}`,
    params.customNote?.trim() ? `**Catatan:** ${params.customNote.trim()}` : '',
    navLines.length > 0 ? `\n**Akses Cepat Channel**\n${navLines.join('\n')}` : '',
  ];

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(bodyLines.filter((l) => l !== '').join('\n')),
  );
  container.addSeparatorComponents(createDivider());

  const actionRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(buildCustomId({ domain: 'shop', action: 'refresh' }))
      .setLabel('Katalog & Order')
      .setEmoji(GUILD_EMOJIS.cart.button)
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(buildCustomId({ domain: 'support', action: 'open' }))
      .setLabel('Buka Support')
      .setEmoji(GUILD_EMOJIS.ticket.button)
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(buildCustomId({ domain: 'panel', action: 'top_spenders' }))
      .setLabel('Top Pembeli')
      .setEmoji(GUILD_EMOJIS.king.button)
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(buildCustomId({ domain: 'panel', action: 'payment_info' }))
      .setLabel('Metode Bayar')
      .setEmoji(GUILD_EMOJIS.creditCard.button)
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(buildCustomId({ domain: 'profile', action: 'open' }))
      .setLabel('Profil Saya')
      .setEmoji(GUILD_EMOJIS.user.button)
      .setStyle(ButtonStyle.Secondary),
  );

  container.addActionRowComponents(actionRow);
  container.addSeparatorComponents(createDivider());
  container.addTextDisplayComponents(createBrandFooterText());

  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    files,
  };
}

export function buildPricelistPanel(params: {
  catalog: ActiveCatalogView;
  settings: GuildSettings | null;
  categoryFilter?: CategoryRecord | null;
}): ComponentsV2Payload {
  const files: AttachmentBuilder[] = [];
  const banner = resolveMainBannerAsset(params.settings ?? undefined);
  if (banner?.file) {
    files.push(banner.file);
  }

  const container = new ContainerBuilder().setAccentColor(
    hexColorToInt(params.settings?.brandColorHex ?? params.catalog.brandColorHex),
  );

  if (banner) {
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(banner.url)),
    );
  }

  const title = params.categoryFilter
    ? `## ${GUILD_EMOJIS.pricetag.tag} PRICELIST ${params.categoryFilter.name.toUpperCase()} — ${STORE_BRAND.name}`
    : `## ${GUILD_EMOJIS.pricetag.tag} DAFTAR HARGA RESMI — ${STORE_BRAND.name}`;

  const targetCategories = params.categoryFilter
    ? params.catalog.categories.filter((c) => c.id === params.categoryFilter?.id)
    : params.catalog.categories;

  const sections: string[] = [
    title,
    'Seluruh harga dalam **Rupiah (IDR)** dan dapat langsung diorder melalui tombol di bawah.',
  ];

  if (targetCategories.length === 0) {
    sections.push('\n_Belum ada kategori atau produk aktif saat ini._');
  } else {
    for (const category of targetCategories.slice(0, 8)) {
      const products = params.catalog.productsByCategory.get(category.id) ?? [];
      if (products.length === 0) {
        continue;
      }
      const lines = products.slice(0, 15).map((item) => {
        const modeTag = item.product.deliveryMode === 'AUTO' ? 'AUTO' : 'MANUAL';
        const stockCount = item.availableStock ?? 0;
        const hasStock =
          item.product.deliveryMode === 'AUTO'
            ? item.variants.length > 0
              ? item.isPurchasable
              : stockCount > 0
            : item.isPurchasable;
        const stockEmoji = hasStock ? GUILD_EMOJIS.approved.tag : GUILD_EMOJIS.disapprove.tag;
        const stockText =
          item.product.deliveryMode === 'AUTO'
            ? item.variants.length > 0
              ? hasStock
                ? `${item.variants.length} varian tersedia`
                : 'HABIS'
              : stockCount > 0
                ? `Stok: **${stockCount}**`
                : '**HABIS**'
            : hasStock
              ? 'Ready'
              : '**HABIS**';
        const variantSuffix = item.variants.length > 0 ? ` (${item.variants.length} varian)` : '';
        return `> ${stockEmoji} **${item.product.name}${variantSuffix}** — **${formatIdr(item.product.price)}** _(${modeTag} • ${stockText})_`;
      });

      sections.push(`\n**${category.name}**\n${lines.join('\n')}`);
    }
  }

  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(sections.join('\n')));
  container.addSeparatorComponents(createDivider());

  const hasOutOfStockAuto = targetCategories.some((category) => {
    const products = params.catalog.productsByCategory.get(category.id) ?? [];
    return products.some((item) => {
      if (item.product.deliveryMode !== 'AUTO') return false;
      if (item.variants.length > 0) {
        return item.variants.some((v) => !v.isPurchasable);
      }
      return (item.availableStock ?? 0) <= 0;
    });
  });

  const actionRowButtons = [
    new ButtonBuilder()
      .setCustomId(buildCustomId({ domain: 'shop', action: 'refresh' }))
      .setLabel('Order Sekarang')
      .setEmoji(GUILD_EMOJIS.cart.button)
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(buildCustomId({ domain: 'panel', action: 'payment_info' }))
      .setLabel('Metode Pembayaran')
      .setEmoji(GUILD_EMOJIS.creditCard.button)
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(buildCustomId({ domain: 'support', action: 'open' }))
      .setLabel('Tanya Admin / Support')
      .setEmoji(GUILD_EMOJIS.ticket.button)
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(buildCustomId({ domain: 'profile', action: 'open' }))
      .setLabel('Profil Saya')
      .setEmoji(GUILD_EMOJIS.user.button)
      .setStyle(ButtonStyle.Secondary),
  ];

  if (hasOutOfStockAuto) {
    actionRowButtons.push(
      new ButtonBuilder()
        .setCustomId(
          buildCustomId({
            domain: 'restock',
            action: 'open_menu',
            entityId: String(params.categoryFilter?.id ?? 0),
          }),
        )
        .setLabel('Kabari Saat Restock')
        .setEmoji(GUILD_EMOJIS.alert.button)
        .setStyle(ButtonStyle.Secondary),
    );
  }

  const actionRow = new ActionRowBuilder<ButtonBuilder>().addComponents(...actionRowButtons);

  container.addActionRowComponents(actionRow);
  container.addSeparatorComponents(createDivider());
  container.addTextDisplayComponents(createBrandFooterText());

  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    files,
  };
}

export function buildQuickOrderPanel(params: {
  catalog: ActiveCatalogView;
  settings: GuildSettings | null;
  categoryFilter?: CategoryRecord | null;
}): ComponentsV2Payload {
  const files: AttachmentBuilder[] = [];
  const logo = resolveLogoAsset(params.settings ?? undefined);
  if (logo?.file) {
    files.push(logo.file);
  }

  const storeOpen = params.settings?.storeIsOpen ?? true;
  const container = new ContainerBuilder().setAccentColor(
    storeOpen
      ? hexColorToInt(params.settings?.brandColorHex ?? params.catalog.brandColorHex)
      : STORE_BRAND.errorColorInt,
  );

  const heading = params.categoryFilter
    ? `## ${GUILD_EMOJIS.cart.tag} PANEL KODE ${params.categoryFilter.name.toUpperCase()} — ${STORE_BRAND.name}`
    : `## ${GUILD_EMOJIS.cart.tag} PANEL KODE & LIVE STOCK — ${STORE_BRAND.name}`;

  const intro = storeOpen
    ? `${GUILD_EMOJIS.bot.tag} Stok diperbarui **otomatis secara live**. Pilih produk kode di dropdown bawah lalu isi form singkat untuk buka ticket & kirim otomatis ke DM setelah bayar.`
    : `${GUILD_EMOJIS.danger.tag} **TOKO SEDANG TUTUP SEMENTARA** — Order dinonaktifkan hingga toko kembali dibuka.`;

  buildSectionOrText(container, [heading, intro], logo?.url);
  container.addSeparatorComponents(createDivider());

  const targetCategories = params.categoryFilter
    ? params.catalog.categories.filter((c) => c.id === params.categoryFilter?.id)
    : params.catalog.categories;

  const purchasableOptions: Array<{
    productId: number;
    label: string;
    description: string;
  }> = [];

  const categoryBlocks: string[] = [];
  let hasOutOfStockAuto = false;

  for (const category of targetCategories) {
    const products = params.catalog.productsByCategory.get(category.id) ?? [];
    if (products.length === 0) {
      continue;
    }

    const lines: string[] = [];
    for (const item of products) {
      const stockCount = item.availableStock ?? 0;
      const isOutOfStock =
        item.product.deliveryMode === 'AUTO' && item.variants.length === 0 && stockCount <= 0;
      if (
        item.product.deliveryMode === 'AUTO' &&
        (isOutOfStock || item.variants.some((v) => !v.isPurchasable))
      ) {
        hasOutOfStockAuto = true;
      }
      const isClosed = !storeOpen || isOutOfStock || !item.isPurchasable;
      const stockEmoji = isClosed ? GUILD_EMOJIS.disapprove.tag : GUILD_EMOJIS.approved.tag;
      const statusText = !storeOpen
        ? '**CLOSED**'
        : item.product.deliveryMode === 'AUTO'
          ? item.variants.length > 0
            ? item.isPurchasable
              ? `${item.variants.length} varian`
              : '**HABIS**'
            : stockCount > 0
              ? `Stok: **${stockCount}**`
              : '**HABIS**'
          : item.variants.length > 0
            ? `${item.variants.length} varian`
            : 'Ready';

      lines.push(
        `${stockEmoji} **${item.product.name}** — **${formatIdr(item.product.price)}** • ${statusText}`,
      );

      if (!isClosed && purchasableOptions.length < 25) {
        const modeTag = item.product.deliveryMode === 'AUTO' ? 'AUTO' : 'MANUAL';
        const variantHint =
          item.variants.length > 0 ? ` • Pilih dari ${item.variants.length} varian` : '';
        purchasableOptions.push({
          productId: item.product.id,
          label: `${item.product.name} — ${formatIdr(item.product.price)}`.slice(0, 100),
          description: `${category.name} • ${modeTag}${variantHint}`.slice(0, 100),
        });
      }
    }

    categoryBlocks.push(`**${category.name}**\n${lines.join('\n')}`);
  }

  if (categoryBlocks.length === 0) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        '_Belum ada produk aktif. Admin dapat menambahkan produk lewat `/produk`._',
      ),
    );
  } else {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(categoryBlocks.join('\n\n').slice(0, 3500)),
    );
  }

  container.addSeparatorComponents(createDivider());

  if (purchasableOptions.length > 0 && storeOpen) {
    const select = new StringSelectMenuBuilder()
      .setCustomId(buildCustomId({ domain: 'panel', action: 'quick_order' }))
      .setPlaceholder('Pilih produk untuk langsung buka ticket order...')
      .addOptions(
        purchasableOptions.map((opt) => ({
          label: opt.label,
          value: String(opt.productId),
          description: opt.description,
          emoji: GUILD_EMOJIS.approved.button,
        })),
      );
    container.addActionRowComponents(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select),
    );
  } else {
    const disabledSelect = new StringSelectMenuBuilder()
      .setCustomId(buildCustomId({ domain: 'panel', action: 'quick_order' }))
      .setPlaceholder(
        storeOpen ? 'Belum ada produk tersedia saat ini' : 'Toko sedang tutup sementara (CLOSED)',
      )
      .setDisabled(true)
      .addOptions([{ label: 'Tidak tersedia', value: '0' }]);
    container.addActionRowComponents(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(disabledSelect),
    );
  }

  const quickOrderButtons = [
    new ButtonBuilder()
      .setCustomId(buildCustomId({ domain: 'panel', action: 'payment_info' }))
      .setLabel('Metode Pembayaran')
      .setEmoji(GUILD_EMOJIS.creditCard.button)
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(buildCustomId({ domain: 'support', action: 'open' }))
      .setLabel('Buka Support')
      .setEmoji(GUILD_EMOJIS.ticket.button)
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(buildCustomId({ domain: 'profile', action: 'open' }))
      .setLabel('Profil & Kode Saya')
      .setEmoji(GUILD_EMOJIS.user.button)
      .setStyle(ButtonStyle.Secondary),
  ];

  if (hasOutOfStockAuto) {
    quickOrderButtons.push(
      new ButtonBuilder()
        .setCustomId(
          buildCustomId({
            domain: 'restock',
            action: 'open_menu',
            entityId: String(params.categoryFilter?.id ?? 0),
          }),
        )
        .setLabel('Kabari Saat Restock')
        .setEmoji(GUILD_EMOJIS.alert.button)
        .setStyle(ButtonStyle.Primary),
    );
  }

  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(...quickOrderButtons),
  );

  container.addSeparatorComponents(createDivider());
  container.addTextDisplayComponents(createBrandFooterText());

  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    files,
  };
}

export function buildQuickOrderVariantRows(
  detail: ProductAvailabilityView,
): Array<ActionRowBuilder<StringSelectMenuBuilder>> {
  const availableVariants = detail.variants.filter((v) => v.isPurchasable);
  if (availableVariants.length === 0) {
    return [];
  }

  const select = new StringSelectMenuBuilder()
    .setCustomId(
      buildCustomId({
        domain: 'panel',
        action: 'quick_order_variant',
        entityId: String(detail.product.id),
      }),
    )
    .setPlaceholder('Pilih varian untuk langsung buka ticket order...')
    .addOptions(
      availableVariants.slice(0, 25).map((item) => ({
        label: `${item.variant.name} — ${formatIdr(item.effectivePrice)}`.slice(0, 100),
        value: String(item.variant.id),
        description:
          item.availableStock !== null ? `Stok tersedia: ${item.availableStock}` : 'Ready',
      })),
    );

  return [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select)];
}

export interface OutOfStockRestockOption {
  productId: number;
  variantId: number | null;
  label: string;
  priceIdr: number;
  isSubscribed: boolean;
}

export function buildRestockSelectRows(
  options: readonly OutOfStockRestockOption[],
): Array<ActionRowBuilder<StringSelectMenuBuilder>> {
  if (options.length === 0) {
    return [];
  }

  const select = new StringSelectMenuBuilder()
    .setCustomId(buildCustomId({ domain: 'restock', action: 'select' }))
    .setPlaceholder('Pilih produk yang ingin dikabari saat restock...')
    .addOptions(
      options.slice(0, 25).map((opt) => ({
        label: opt.label.slice(0, 100),
        value: `${opt.productId}_${opt.variantId ?? 0}`,
        description: (opt.isSubscribed
          ? `${formatIdr(opt.priceIdr)} • ✅ Aktif (klik untuk batalkan)`
          : `${formatIdr(opt.priceIdr)} • 🔔 Klik untuk dikabari via DM`
        ).slice(0, 100),
      })),
    );

  return [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select)];
}

export function buildSupportAreaPanel(settings: GuildSettings | null): ComponentsV2Payload {
  const files: AttachmentBuilder[] = [];
  const logo = resolveLogoAsset(settings ?? undefined);
  if (logo?.file) {
    files.push(logo.file);
  }
  const thinBanner = resolveThinBannerAsset();
  if (thinBanner?.file) {
    files.push(thinBanner.file);
  }

  const container = new ContainerBuilder().setAccentColor(hexColorToInt(settings?.brandColorHex));

  buildSectionOrText(
    container,
    [
      `## ${GUILD_EMOJIS.ticket.tag} SUPPORTING AREA — ${STORE_BRAND.name}`,
      'Butuh bantuan terkait pesanan, pembayaran, atau pertanyaan sebelum membeli? Klik tombol di bawah untuk membuat **ticket support privat** bersama staff kami.',
      '',
      '**Layanan Support:**',
      `${GUILD_EMOJIS.payments.tag} Kendala transaksi / verifikasi pembayaran`,
      `${GUILD_EMOJIS.cart.tag} Pertanyaan seputar produk & stok`,
      `${GUILD_EMOJIS.timer.tag} Bantuan status pesanan & estimasi proses`,
    ],
    logo?.url,
  );

  if (thinBanner) {
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(thinBanner.url)),
    );
  }

  container.addSeparatorComponents(createDivider());
  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(buildCustomId({ domain: 'support', action: 'open' }))
        .setLabel('Buka Support')
        .setEmoji(GUILD_EMOJIS.ticket.button)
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

export function buildPaymentInfoPanel(params: {
  methods: readonly PaymentMethodRecord[];
  settings: GuildSettings | null;
}): ComponentsV2Payload {
  const files: AttachmentBuilder[] = [];
  const logo = resolveLogoAsset(params.settings ?? undefined);
  if (logo?.file) {
    files.push(logo.file);
  }

  const qrisMethod =
    params.methods.find((m) => m.type === 'QRIS' && m.qrImageUrl) ??
    params.methods.find((m) => m.type === 'QRIS');
  const qrisAsset = qrisMethod ? resolveQrisAsset(qrisMethod.qrImageUrl) : null;
  if (qrisAsset?.file) {
    files.push(qrisAsset.file);
  }
  const thinBanner = qrisAsset ? null : resolveThinBannerAsset();
  if (thinBanner?.file) {
    files.push(thinBanner.file);
  }

  const container = new ContainerBuilder().setAccentColor(
    hexColorToInt(params.settings?.brandColorHex),
  );

  buildSectionOrText(
    container,
    [
      `## ${GUILD_EMOJIS.payments.tag} OFFICIAL PAYMENT — ${STORE_BRAND.name}`,
      'Pembayaran hanya diproses melalui metode resmi di bawah ini (verifikasi manual oleh staff).',
      `${GUILD_EMOJIS.warning.tag} **Waspada penipuan!** Pastikan nama penerima sesuai dan jangan pernah mengirim password akun atau cookie Roblox.`,
    ],
    logo?.url,
  );

  container.addSeparatorComponents(createDivider());

  if (params.methods.length === 0) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        '_Belum ada metode pembayaran aktif. Admin dapat menambahkan melalui `/payment-method tambah`._',
      ),
    );
  } else {
    const lines = params.methods.slice(0, 12).map((method) => {
      const methodEmoji = resolvePaymentMethodEmoji(method).tag;
      const parts = [
        `${methodEmoji} **${method.label}** _(${formatPaymentTypeLabel(method.type)})_`,
        `${GUILD_EMOJIS.arrow.tag} Tujuan: \`${method.destinationValue}\` • a.n. **${method.destinationName}**`,
      ];
      if (method.instructions) {
        parts.push(`${GUILD_EMOJIS.report.tag} Catatan: ${method.instructions}`);
      }
      return parts.join('\n');
    });

    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(lines.join('\n\n')));
  }

  const galleryUrl = qrisAsset?.url ?? thinBanner?.url ?? null;
  if (galleryUrl) {
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(galleryUrl)),
    );
  }

  container.addSeparatorComponents(createDivider());
  container.addTextDisplayComponents(createBrandFooterText());

  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    files,
  };
}

export function buildVouchCard(params: {
  vouch: VouchRecord;
  buyerAvatarUrl?: string | null;
  settings: GuildSettings | null;
}): ComponentsV2Payload {
  const files: AttachmentBuilder[] = [];
  const logo = params.buyerAvatarUrl ? null : resolveLogoAsset(params.settings ?? undefined);
  if (logo?.file) {
    files.push(logo.file);
  }
  const banner = resolveMainBannerAsset(params.settings ?? undefined);
  if (banner?.file) {
    files.push(banner.file);
  }

  const container = new ContainerBuilder().setAccentColor(
    hexColorToInt(params.settings?.brandColorHex),
  );

  const reviewTag = `#${String(params.vouch.reviewNumber).padStart(4, '0')}`;
  const stars = '⭐'.repeat(Math.max(1, Math.min(5, params.vouch.rating)));
  const staffEmoji = params.vouch.staffDiscordId ? GUILD_EMOJIS.shield.tag : GUILD_EMOJIS.bot.tag;
  const staffLine = params.vouch.staffDiscordId
    ? `<@${params.vouch.staffDiscordId}>`
    : 'Auto Delivery TOKO ACIL';

  buildSectionOrText(
    container,
    [
      `## ${GUILD_EMOJIS.verified.tag} VOUCH & TESTIMONI — ${STORE_BRAND.name}`,
      `${GUILD_EMOJIS.report.tag} **Review ${reviewTag}** • ${formatWib(params.vouch.createdAt)}`,
      `${GUILD_EMOJIS.member.tag} **Buyer:** <@${params.vouch.customerDiscordId}>`,
      `${staffEmoji} **Staff:** ${staffLine}`,
      `${GUILD_EMOJIS.cart.tag} **Produk:** ${params.vouch.productSnapshot}`,
      `${GUILD_EMOJIS.payments.tag} **Nominal:** ${formatIdr(params.vouch.amountIdr)}`,
      `${GUILD_EMOJIS.heart.tag} **Rating:** ${stars} (${params.vouch.rating}/5)`,
    ],
    params.buyerAvatarUrl ?? logo?.url,
  );

  const quotedFeedback = params.vouch.comment
    .trim()
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join('\n');

  container.addSeparatorComponents(createDivider());
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `${GUILD_EMOJIS.thankYou.tag} **Pesan / Feedback Pembeli:**\n${quotedFeedback}`,
    ),
  );

  if (banner) {
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(banner.url)),
    );
  }

  container.addSeparatorComponents(createDivider());
  container.addTextDisplayComponents(createBrandFooterText());

  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    files,
  };
}

export function buildTopSpendersPanel(params: {
  spenders: readonly TopSpenderRecord[];
  settings: GuildSettings | null;
  vouchSummary?: { totalCount: number; averageRating: number } | null;
  vipTiers?: readonly VipTierConfig[];
}): ComponentsV2Payload {
  const files: AttachmentBuilder[] = [];
  const logo = resolveLogoAsset(params.settings ?? undefined);
  if (logo?.file) {
    files.push(logo.file);
  }
  const thinBanner = resolveThinBannerAsset();
  if (thinBanner?.file) {
    files.push(thinBanner.file);
  }

  const container = new ContainerBuilder().setAccentColor(
    hexColorToInt(params.settings?.brandColorHex),
  );

  const medals = ['🥇', '🥈', '🥉'];
  const tiers = params.vipTiers ?? [];
  const rankingLines =
    params.spenders.length === 0
      ? ['_Belum ada transaksi terverifikasi yang tercatat di server ini._']
      : params.spenders.slice(0, 10).map((entry, idx) => {
          const rankLabel = medals[idx] ?? `**#${idx + 1}**`;
          const tier =
            tiers.length > 0
              ? resolveVipTierForSpend(tiers, entry.totalSpentIdr).currentTier
              : null;
          const tierBadge = tier ? ` \`[${tier.name}]\`` : '';
          return `${rankLabel} <@${entry.customerDiscordId}>${tierBadge} — **${formatIdr(entry.totalSpentIdr)}** _(${entry.orderCount} order)_`;
        });

  const statsLine =
    params.vouchSummary && params.vouchSummary.totalCount > 0
      ? `\n${GUILD_EMOJIS.verified.tag} Total Vouch: **${params.vouchSummary.totalCount}** • Rata-rata Rating: **${params.vouchSummary.averageRating.toFixed(2)}/5**`
      : '';

  buildSectionOrText(
    container,
    [
      `## ${GUILD_EMOJIS.king.tag} TOP PEMBELI — ${STORE_BRAND.name}`,
      'Daftar pelanggan dengan total belanja terverifikasi tertinggi di TOKO ACIL.',
      '',
      ...rankingLines,
      statsLine,
    ],
    logo?.url,
  );

  if (thinBanner) {
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(thinBanner.url)),
    );
  }

  container.addSeparatorComponents(createDivider());
  container.addTextDisplayComponents(createBrandFooterText());

  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    files,
  };
}

export function buildVouchPromptButton(orderId: number): ButtonBuilder {
  return new ButtonBuilder()
    .setCustomId(
      buildCustomId({
        domain: 'vouch',
        action: 'open_modal',
        entityId: String(orderId),
      }),
    )
    .setLabel('Beri Vouch / Rating')
    .setEmoji(GUILD_EMOJIS.thankYou.button)
    .setStyle(ButtonStyle.Primary);
}

export function buildVouchPromptRows(orderId: number): Array<ActionRowBuilder<ButtonBuilder>> {
  return [new ActionRowBuilder<ButtonBuilder>().addComponents(buildVouchPromptButton(orderId))];
}

export function buildSupportTicketCloseRows(
  supportTicketId: number,
  options: { claimedByDiscordId?: string | null } = {},
): Array<ActionRowBuilder<ButtonBuilder>> {
  const closeBtn = new ButtonBuilder()
    .setCustomId(
      buildCustomId({
        domain: 'support',
        action: 'close',
        entityId: String(supportTicketId),
      }),
    )
    .setLabel('Tutup Ticket Support')
    .setStyle(ButtonStyle.Danger);

  if (options.claimedByDiscordId) {
    const unclaimBtn = new ButtonBuilder()
      .setCustomId(
        buildCustomId({
          domain: 'support',
          action: 'unclaim',
          entityId: String(supportTicketId),
        }),
      )
      .setLabel('Lepas Klaim')
      .setEmoji(GUILD_EMOJIS.refresh.button)
      .setStyle(ButtonStyle.Secondary);

    const takeoverBtn = new ButtonBuilder()
      .setCustomId(
        buildCustomId({
          domain: 'support',
          action: 'claim',
          entityId: String(supportTicketId),
        }),
      )
      .setLabel('Ambil Alih (Admin)')
      .setEmoji(GUILD_EMOJIS.shield.button)
      .setStyle(ButtonStyle.Primary);

    return [new ActionRowBuilder<ButtonBuilder>().addComponents(unclaimBtn, takeoverBtn, closeBtn)];
  }

  const claimBtn = new ButtonBuilder()
    .setCustomId(
      buildCustomId({
        domain: 'support',
        action: 'claim',
        entityId: String(supportTicketId),
      }),
    )
    .setLabel('Claim Ticket')
    .setEmoji(GUILD_EMOJIS.shield.button)
    .setStyle(ButtonStyle.Success);

  return [new ActionRowBuilder<ButtonBuilder>().addComponents(claimBtn, closeBtn)];
}

export function buildAnnouncementPanel(params: {
  title: string;
  body: string;
  settings: GuildSettings | null;
  pingText?: string | null;
  includeBanner?: boolean;
  customImageFile?: AttachmentBuilder | null;
  customImageUrl?: string | null;
  includeOrderButtons?: boolean;
}): ComponentsV2Payload {
  const files: AttachmentBuilder[] = [];
  const logo = resolveLogoAsset(params.settings ?? undefined);
  if (logo?.file) {
    files.push(logo.file);
  }

  let mediaUrl: string | null = null;
  if (params.customImageFile && params.customImageUrl) {
    files.push(params.customImageFile);
    mediaUrl = params.customImageUrl;
  } else if (params.customImageUrl) {
    mediaUrl = params.customImageUrl;
  } else if (params.includeBanner !== false) {
    const banner = resolveMainBannerAsset(params.settings ?? undefined);
    if (banner) {
      if (banner.file) {
        files.push(banner.file);
      }
      mediaUrl = banner.url;
    }
  }

  const container = new ContainerBuilder().setAccentColor(
    hexColorToInt(params.settings?.brandColorHex),
  );

  if (params.pingText) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(params.pingText));
  }

  buildSectionOrText(
    container,
    [`## ${GUILD_EMOJIS.announcement.tag} ${params.title.trim()}`, params.body.trim()],
    logo?.url,
  );

  if (mediaUrl) {
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(mediaUrl)),
    );
  }

  if (params.includeOrderButtons !== false) {
    container.addSeparatorComponents(createDivider());
    container.addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(buildCustomId({ domain: 'shop', action: 'refresh' }))
          .setLabel('Order Sekarang')
          .setEmoji(GUILD_EMOJIS.cart.button)
          .setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
          .setCustomId(buildCustomId({ domain: 'support', action: 'open' }))
          .setLabel('Tanya Admin / Support')
          .setEmoji(GUILD_EMOJIS.ticket.button)
          .setStyle(ButtonStyle.Secondary),
      ),
    );
  }

  container.addSeparatorComponents(createDivider());
  container.addTextDisplayComponents(createBrandFooterText());

  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    files,
  };
}

export function buildAnnouncementModal(draftId: string): ModalBuilder {
  const titleInput = new TextInputBuilder()
    .setCustomId('announce_title')
    .setLabel('Judul Pengumuman')
    .setPlaceholder('Contoh: 🔥 PROMO SPESIAL TOKO ACIL!')
    .setStyle(TextInputStyle.Short)
    .setMinLength(2)
    .setMaxLength(120)
    .setRequired(true);

  const bodyInput = new TextInputBuilder()
    .setCustomId('announce_body')
    .setLabel('Isi Pengumuman (Bisa multi-baris & markdown)')
    .setPlaceholder('Tulis detail promo, restok, atau info penting di sini...')
    .setStyle(TextInputStyle.Paragraph)
    .setMinLength(3)
    .setMaxLength(3000)
    .setRequired(true);

  return new ModalBuilder()
    .setCustomId(
      buildCustomId({
        domain: 'announce',
        action: 'submit',
        entityId: draftId,
      }),
    )
    .setTitle('Buat Pengumuman TOKO ACIL')
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(titleInput),
      new ActionRowBuilder<TextInputBuilder>().addComponents(bodyInput),
    );
}

export function buildVouchModal(orderId: number, orderCode: string): ModalBuilder {
  const ratingInput = new TextInputBuilder()
    .setCustomId('vouch_rating')
    .setLabel('Rating Pengalaman Belanja (Angka 1 sampai 5)')
    .setPlaceholder('5')
    .setValue('5')
    .setStyle(TextInputStyle.Short)
    .setMinLength(1)
    .setMaxLength(1)
    .setRequired(true);

  const commentInput = new TextInputBuilder()
    .setCustomId('vouch_comment')
    .setLabel('Ulasan / Testimoni Anda')
    .setPlaceholder('Contoh: Proses super cepat, ramah, amanah banget!')
    .setStyle(TextInputStyle.Paragraph)
    .setMinLength(3)
    .setMaxLength(500)
    .setRequired(true);

  return new ModalBuilder()
    .setCustomId(
      buildCustomId({
        domain: 'vouch',
        action: 'submit_modal',
        entityId: String(orderId),
      }),
    )
    .setTitle(`Vouch Order ${orderCode}`.slice(0, 45))
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(ratingInput),
      new ActionRowBuilder<TextInputBuilder>().addComponents(commentInput),
    );
}
