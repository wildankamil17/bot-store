import { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder } from 'discord.js';
import { buildCustomId } from '../../interactions/custom-id.js';
import type { CategoryRecord } from '../../repositories/catalog-repository.js';
import type {
  ProductAvailabilityView,
  VariantAvailabilityView,
} from '../../services/catalog-service.js';
import { formatIdr } from '../../utils/format.js';
import { GUILD_EMOJIS } from '../../utils/guild-emojis.js';

export function buildShopCategoryRows(
  categories: readonly CategoryRecord[],
): Array<ActionRowBuilder<StringSelectMenuBuilder> | ActionRowBuilder<ButtonBuilder>> {
  const rows: Array<ActionRowBuilder<StringSelectMenuBuilder> | ActionRowBuilder<ButtonBuilder>> =
    [];

  if (categories.length > 0) {
    const select = new StringSelectMenuBuilder()
      .setCustomId(buildCustomId({ domain: 'shop', action: 'select_category' }))
      .setPlaceholder('Pilih kategori produk TOKO ACIL')
      .addOptions(
        categories.slice(0, 25).map((cat) => ({
          label: cat.name.slice(0, 100),
          value: String(cat.id),
          description: `Lihat produk aktif pada kategori ${cat.name}`.slice(0, 100),
        })),
      );

    rows.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select));
  }

  const refreshBtn = new ButtonBuilder()
    .setCustomId(buildCustomId({ domain: 'shop', action: 'refresh' }))
    .setLabel('Muat Ulang Katalog')
    .setStyle(ButtonStyle.Secondary);

  rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(refreshBtn));

  return rows;
}

export function buildCategoryProductRows(
  products: readonly ProductAvailabilityView[],
): Array<ActionRowBuilder<StringSelectMenuBuilder>> {
  if (products.length === 0) {
    return [];
  }

  const select = new StringSelectMenuBuilder()
    .setCustomId(buildCustomId({ domain: 'shop', action: 'select_product' }))
    .setPlaceholder('Pilih produk untuk melihat detail')
    .addOptions(
      products.slice(0, 25).map((item) => ({
        label: item.product.name.slice(0, 100),
        value: String(item.product.id),
        description:
          `${formatIdr(item.product.price)} • ${item.product.deliveryMode} • ${item.isPurchasable ? 'Tersedia' : 'Habis'}`.slice(
            0,
            100,
          ),
      })),
    );

  return [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select)];
}

export function buildProductDetailRows(
  detail: ProductAvailabilityView,
  selectedVariant: VariantAvailabilityView | null,
): Array<ActionRowBuilder<StringSelectMenuBuilder> | ActionRowBuilder<ButtonBuilder>> {
  const rows: Array<ActionRowBuilder<StringSelectMenuBuilder> | ActionRowBuilder<ButtonBuilder>> =
    [];

  if (detail.variants.length > 0) {
    const variantSelect = new StringSelectMenuBuilder()
      .setCustomId(
        buildCustomId({
          domain: 'shop',
          action: 'select_variant',
          entityId: String(detail.product.id),
        }),
      )
      .setPlaceholder(
        selectedVariant ? `Varian dipilih: ${selectedVariant.variant.name}` : 'Pilih varian produk',
      )
      .addOptions(
        detail.variants.slice(0, 25).map((item) => ({
          label: item.variant.name.slice(0, 100),
          value: String(item.variant.id),
          description:
            `${formatIdr(item.effectivePrice)} • ${item.isPurchasable ? 'Tersedia' : 'Habis'}`.slice(
              0,
              100,
            ),
          default: selectedVariant?.variant.id === item.variant.id,
        })),
      );

    rows.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(variantSelect));
  }

  const variantIdToken = selectedVariant ? String(selectedVariant.variant.id) : '0';
  const canBuyNow =
    detail.variants.length > 0
      ? selectedVariant !== null && selectedVariant.isPurchasable
      : detail.isPurchasable;

  const buyButton = new ButtonBuilder()
    .setCustomId(
      buildCustomId({
        domain: 'checkout',
        action: 'review',
        entityId: `${detail.product.id}_${variantIdToken}`,
      }),
    )
    .setLabel('Beli Sekarang')
    .setEmoji(GUILD_EMOJIS.cart.button)
    .setStyle(ButtonStyle.Primary)
    .setDisabled(!canBuyNow);

  const actionButtons: ButtonBuilder[] = [buyButton];

  const canSubscribeRestock =
    detail.product.deliveryMode === 'AUTO' &&
    (detail.variants.length > 0
      ? selectedVariant !== null && !selectedVariant.isPurchasable
      : !detail.isPurchasable);

  if (canSubscribeRestock) {
    actionButtons.push(
      new ButtonBuilder()
        .setCustomId(
          buildCustomId({
            domain: 'restock',
            action: 'toggle',
            entityId: `${detail.product.id}_${variantIdToken}`,
          }),
        )
        .setLabel('Kabari Saat Restock')
        .setEmoji(GUILD_EMOJIS.alert.button)
        .setStyle(ButtonStyle.Secondary),
    );
  }

  rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(...actionButtons));
  return rows;
}

export function buildCheckoutConfirmRows(params: {
  productId: number;
  variantId: number | null;
  quantity: number;
}): Array<ActionRowBuilder<ButtonBuilder>> {
  const variantToken = params.variantId !== null ? String(params.variantId) : '0';

  const confirmBtn = new ButtonBuilder()
    .setCustomId(
      buildCustomId({
        domain: 'checkout',
        action: 'confirm',
        entityId: `${params.productId}_${variantToken}_${params.quantity}`,
      }),
    )
    .setLabel('Konfirmasi & Isi Form')
    .setEmoji(GUILD_EMOJIS.approved.button)
    .setStyle(ButtonStyle.Success);

  const cancelBtn = new ButtonBuilder()
    .setCustomId(buildCustomId({ domain: 'checkout', action: 'cancel_preview' }))
    .setLabel('Batal')
    .setEmoji(GUILD_EMOJIS.disapprove.button)
    .setStyle(ButtonStyle.Secondary);

  return [new ActionRowBuilder<ButtonBuilder>().addComponents(confirmBtn, cancelBtn)];
}

export function buildTicketActionRows(
  orderId: number,
  options: { claimedByDiscordId?: string | null } = {},
): Array<ActionRowBuilder<ButtonBuilder>> {
  const choosePaymentBtn = new ButtonBuilder()
    .setCustomId(
      buildCustomId({
        domain: 'payment',
        action: 'choose',
        entityId: String(orderId),
      }),
    )
    .setLabel('Pilih Metode Bayar')
    .setEmoji(GUILD_EMOJIS.creditCard.button)
    .setStyle(ButtonStyle.Primary);

  const cancelOrderBtn = new ButtonBuilder()
    .setCustomId(
      buildCustomId({
        domain: 'order',
        action: 'cancel',
        entityId: String(orderId),
      }),
    )
    .setLabel('Batalkan Pesanan')
    .setEmoji(GUILD_EMOJIS.disapprove.button)
    .setStyle(ButtonStyle.Danger);

  const closeTicketBtn = new ButtonBuilder()
    .setCustomId(
      buildCustomId({
        domain: 'ticket',
        action: 'close',
        entityId: String(orderId),
      }),
    )
    .setLabel('Tutup Ticket (Staff)')
    .setEmoji(GUILD_EMOJIS.ticket.button)
    .setStyle(ButtonStyle.Secondary);

  if (options.claimedByDiscordId) {
    const unclaimBtn = new ButtonBuilder()
      .setCustomId(
        buildCustomId({
          domain: 'ticket',
          action: 'unclaim',
          entityId: String(orderId),
        }),
      )
      .setLabel('Lepas Klaim')
      .setEmoji(GUILD_EMOJIS.refresh.button)
      .setStyle(ButtonStyle.Secondary);

    const takeoverBtn = new ButtonBuilder()
      .setCustomId(
        buildCustomId({
          domain: 'ticket',
          action: 'claim',
          entityId: String(orderId),
        }),
      )
      .setLabel('Ambil Alih')
      .setEmoji(GUILD_EMOJIS.shield.button)
      .setStyle(ButtonStyle.Primary);

    return [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        choosePaymentBtn,
        cancelOrderBtn,
        unclaimBtn,
        takeoverBtn,
        closeTicketBtn,
      ),
    ];
  }

  const claimTicketBtn = new ButtonBuilder()
    .setCustomId(
      buildCustomId({
        domain: 'ticket',
        action: 'claim',
        entityId: String(orderId),
      }),
    )
    .setLabel('Claim Ticket')
    .setEmoji(GUILD_EMOJIS.shield.button)
    .setStyle(ButtonStyle.Success);

  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      choosePaymentBtn,
      cancelOrderBtn,
      claimTicketBtn,
      closeTicketBtn,
    ),
  ];
}

export function buildTicketRetryRows(orderId: number): Array<ActionRowBuilder<ButtonBuilder>> {
  const retryBtn = new ButtonBuilder()
    .setCustomId(
      buildCustomId({
        domain: 'ticket',
        action: 'retry',
        entityId: String(orderId),
      }),
    )
    .setLabel('Coba Buat Ticket Lagi')
    .setEmoji(GUILD_EMOJIS.ticket.button)
    .setStyle(ButtonStyle.Primary);

  return [new ActionRowBuilder<ButtonBuilder>().addComponents(retryBtn)];
}
