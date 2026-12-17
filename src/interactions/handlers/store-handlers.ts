import { MessageFlags, type MessageComponentInteraction } from 'discord.js';
import { getOrderStatusLabel } from '../../modules/orders/order-state-machine.js';
import { archiveAndDeleteTicketChannel } from '../../modules/tickets/ticket-channel-cleanup.js';
import { syncOrderTicketClaimUi } from '../../modules/tickets/ticket-claim-sync.js';
import type { GuildSettingsRepository } from '../../repositories/guild-settings-repository.js';
import { formatIdr } from '../../utils/format.js';
import { GUILD_EMOJIS } from '../../utils/guild-emojis.js';
import { getComponentRouteKey, type ParsedCustomId } from '../custom-id.js';
import { extractActorContext, safeReply, safeReplyComponentsV2 } from '../reply.js';
import type { ComponentInteractionHandler } from '../router.js';
import {
  buildCategoryProductRows,
  buildCheckoutConfirmRows,
  buildProductDetailRows,
} from '../../ui/components/store-components.js';
import { buildOrderPreTicketModal } from '../../ui/components/ticket-modals.js';
import { buildQuickOrderPanel } from '../../ui/components-v2/storefront-panels.js';
import { createStoreEmbed, createSuccessEmbed } from '../../ui/embeds/base-embed.js';
import {
  buildCategoryProductsEmbed,
  buildCheckoutPreviewEmbed,
  buildProductDetailEmbed,
} from '../../ui/embeds/store-embeds.js';
import { ValidationError } from '../../utils/errors.js';

function parsePositiveInt(raw: string | undefined, label: string): number {
  if (!raw || !/^\d+$/.test(raw)) {
    throw new ValidationError(
      `Invalid integer entity segment for ${label}: ${raw ?? 'empty'}`,
      'Komponen interaksi tidak valid. Silakan buka ulang katalog dari `/shop`.',
    );
  }
  const value = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new ValidationError(
      `Out-of-range integer for ${label}: ${raw}`,
      'Komponen interaksi tidak valid. Silakan buka ulang katalog dari `/shop`.',
    );
  }
  return value;
}

function parseNonNegativeInt(raw: string | undefined, label: string): number {
  if (!raw || !/^\d+$/.test(raw)) {
    throw new ValidationError(
      `Invalid integer segment for ${label}: ${raw ?? 'empty'}`,
      'Komponen interaksi tidak valid. Silakan ulangi proses dari `/shop`.',
    );
  }
  const value = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new ValidationError(
      `Out-of-range integer for ${label}: ${raw}`,
      'Komponen interaksi tidak valid. Silakan ulangi proses dari `/shop`.',
    );
  }
  return value;
}

function getSelectedStringValue(interaction: MessageComponentInteraction): string {
  if (!interaction.isStringSelectMenu()) {
    throw new ValidationError(
      'Expected StringSelectMenuInteraction',
      'Komponen ini membutuhkan pilihan menu. Silakan muat ulang panel `/shop`.',
    );
  }
  const value = interaction.values[0];
  if (!value) {
    throw new ValidationError(
      'Select menu submitted without value',
      'Tidak ada opsi yang dipilih. Silakan pilih salah satu opsi yang tersedia.',
    );
  }
  return value;
}

export function createStoreComponentHandlers(
  settingsRepo?: GuildSettingsRepository,
): Map<string, ComponentInteractionHandler> {
  const handlers = new Map<string, ComponentInteractionHandler>();

  // ac:v1:shop:refresh -> opens the All-in-One Quick Order panel ephemerally
  handlers.set(getComponentRouteKey('shop', 'refresh'), async (interaction, _parsed, context) => {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const actor = extractActorContext(interaction);
    const catalog = context.catalogService.getActiveCatalog(actor);
    const settings =
      actor.guildId && settingsRepo ? settingsRepo.findByGuildId(actor.guildId) : null;

    await safeReplyComponentsV2(interaction, buildQuickOrderPanel({ catalog, settings }), {
      ephemeral: true,
    });
  });

  // ac:v1:shop:select_category
  handlers.set(
    getComponentRouteKey('shop', 'select_category'),
    async (interaction, _parsed, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const categoryId = parsePositiveInt(getSelectedStringValue(interaction), 'categoryId');

      const catalog = context.catalogService.getActiveCatalog(actor);
      const category = catalog.categories.find((item) => item.id === categoryId);
      if (!category) {
        throw new ValidationError(
          `Category ${categoryId} not active`,
          'Kategori tersebut sudah tidak aktif. Silakan klik **Muat Ulang Katalog**.',
        );
      }

      const products = catalog.productsByCategory.get(category.id) ?? [];
      await safeReply(interaction, {
        embeds: [buildCategoryProductsEmbed(category, products, catalog.brandColorHex)],
        components: buildCategoryProductRows(products),
        ephemeral: true,
      });
    },
  );

  // ac:v1:shop:select_product
  handlers.set(
    getComponentRouteKey('shop', 'select_product'),
    async (interaction, _parsed, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const productId = parsePositiveInt(getSelectedStringValue(interaction), 'productId');

      const detail = context.catalogService.getProductDetail(actor, productId);
      const defaultVariant = detail.variants.length === 1 ? (detail.variants[0] ?? null) : null;

      await safeReply(interaction, {
        embeds: [buildProductDetailEmbed(detail, defaultVariant)],
        components: buildProductDetailRows(detail, defaultVariant),
        ephemeral: true,
      });
    },
  );

  // ac:v1:shop:select_variant:<productId>
  handlers.set(
    getComponentRouteKey('shop', 'select_variant'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const productId = parsePositiveInt(parsed.entityId, 'productId');
      const variantId = parsePositiveInt(getSelectedStringValue(interaction), 'variantId');

      const detail = context.catalogService.getProductDetail(actor, productId);
      const selectedVariant = detail.variants.find((item) => item.variant.id === variantId) ?? null;

      if (!selectedVariant) {
        throw new ValidationError(
          `Variant ${variantId} not found on product ${productId}`,
          'Varian yang dipilih sudah tidak tersedia. Silakan pilih ulang produk dari `/shop`.',
        );
      }

      await safeReply(interaction, {
        embeds: [buildProductDetailEmbed(detail, selectedVariant)],
        components: buildProductDetailRows(detail, selectedVariant),
        ephemeral: true,
      });
    },
  );

  // ac:v1:checkout:review:<productId>_<variantIdOr0>
  handlers.set(
    getComponentRouteKey('checkout', 'review'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const [productRaw, variantRaw] = (parsed.entityId ?? '').split('_');
      const productId = parsePositiveInt(productRaw, 'productId');
      const variantNum = parseNonNegativeInt(variantRaw, 'variantId');
      const variantId = variantNum === 0 ? null : variantNum;

      const preview = context.orderService.previewCheckout(actor, {
        productId,
        variantId,
        quantity: 1,
      });

      await safeReply(interaction, {
        embeds: [buildCheckoutPreviewEmbed(preview)],
        components: buildCheckoutConfirmRows({
          productId: preview.product.id,
          variantId: preview.variant?.id ?? null,
          quantity: preview.quantity,
        }),
        ephemeral: true,
      });
    },
  );

  // ac:v1:checkout:confirm:<productId>_<variantIdOr0>_<qty> -> opens pre-ticket form modal
  handlers.set(
    getComponentRouteKey('checkout', 'confirm'),
    async (interaction, parsed: ParsedCustomId, context) => {
      const actor = extractActorContext(interaction);
      const settings =
        actor.guildId && settingsRepo ? settingsRepo.findByGuildId(actor.guildId) : null;
      if (settings && !settings.storeIsOpen) {
        throw new ValidationError(
          'Store is currently closed',
          'Maaf, **TOKO ACIL** sedang tutup sementara. Silakan coba lagi saat toko sudah dibuka.',
        );
      }

      const [productRaw, variantRaw, qtyRaw] = (parsed.entityId ?? '').split('_');
      const productId = parsePositiveInt(productRaw, 'productId');
      const variantNum = parseNonNegativeInt(variantRaw, 'variantId');
      const quantity = parsePositiveInt(qtyRaw, 'quantity');
      const variantId = variantNum === 0 ? null : variantNum;

      // Validate product/variant/stock before showing the pre-ticket question popup.
      const preview = context.orderService.previewCheckout(actor, {
        productId,
        variantId,
        quantity,
      });

      await interaction.showModal(
        buildOrderPreTicketModal({
          product: preview.product,
          variant: preview.variant,
          defaultQuantity: preview.quantity,
        }),
      );
    },
  );

  // ac:v1:checkout:cancel_preview
  handlers.set(getComponentRouteKey('checkout', 'cancel_preview'), async (interaction) => {
    await safeReply(interaction, {
      embeds: [
        createStoreEmbed({
          title: 'Checkout Dibatalkan',
          description:
            'Tidak ada pesanan yang dibuat. Anda dapat membuka katalog kapan saja dengan `/shop`.',
        }),
      ],
      ephemeral: true,
    });
  });

  // ac:v1:order:cancel:<orderId>
  handlers.set(
    getComponentRouteKey('order', 'cancel'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const orderId = parsePositiveInt(parsed.entityId, 'orderId');

      const cancelled = context.orderService.cancelOrder(actor, orderId);
      if (actor.guildId) {
        await context.panelRefresher.refresh(actor.guildId, ['ORDER', 'PRICELIST']);
      }
      await safeReply(interaction, {
        embeds: [
          createSuccessEmbed(
            `Pesanan ${cancelled.orderCode} Dibatalkan`,
            'Status pesanan telah diperbarui menjadi **Dibatalkan** dan tercatat dalam riwayat transaksi.',
          ),
        ],
        ephemeral: true,
      });
    },
  );

  // ac:v1:ticket:claim:<orderId>
  handlers.set(
    getComponentRouteKey('ticket', 'claim'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const orderId = parsePositiveInt(parsed.entityId, 'orderId');
      const settings =
        actor.guildId && settingsRepo ? settingsRepo.findByGuildId(actor.guildId) : null;

      const result = context.ticketService.claimOrderTicket(actor, orderId);
      await syncOrderTicketClaimUi({
        client: context.client,
        logger: context.logger,
        order: result.order,
        claimedByDiscordId: result.ticket.claimedBy,
        actorDiscordId: actor.userId,
        actorUsername: actor.username,
        action: result.takenOver ? 'TAKEOVER' : 'CLAIM',
        previousClaimedBy: result.previousClaimedBy,
        brandColorHex: settings?.brandColorHex ?? null,
        controlMessage: interaction.message,
      });

      await safeReply(interaction, {
        embeds: [
          createSuccessEmbed(
            result.takenOver ? 'Ticket Diambil Alih' : 'Ticket Berhasil Di-claim',
            `${GUILD_EMOJIS.shield.tag} Kamu sekarang menjadi penanggung jawab ticket order \`${result.order.orderCode}\`.`,
          ),
        ],
        ephemeral: true,
      });
    },
  );

  // ac:v1:ticket:unclaim:<orderId>
  handlers.set(
    getComponentRouteKey('ticket', 'unclaim'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const orderId = parsePositiveInt(parsed.entityId, 'orderId');
      const settings =
        actor.guildId && settingsRepo ? settingsRepo.findByGuildId(actor.guildId) : null;

      const result = context.ticketService.unclaimOrderTicket(actor, orderId);
      await syncOrderTicketClaimUi({
        client: context.client,
        logger: context.logger,
        order: result.order,
        claimedByDiscordId: null,
        actorDiscordId: actor.userId,
        actorUsername: actor.username,
        action: 'UNCLAIM',
        previousClaimedBy: result.previousClaimedBy,
        brandColorHex: settings?.brandColorHex ?? null,
        controlMessage: interaction.message,
      });

      await safeReply(interaction, {
        embeds: [
          createSuccessEmbed(
            'Klaim Ticket Dilepas',
            `${GUILD_EMOJIS.refresh.tag} Klaim ticket order \`${result.order.orderCode}\` sudah dilepas dan terbuka untuk staff lain.`,
          ),
        ],
        ephemeral: true,
      });
    },
  );

  // ac:v1:ticket:close:<orderId>
  handlers.set(
    getComponentRouteKey('ticket', 'close'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const orderId = parsePositiveInt(parsed.entityId, 'orderId');

      const result = await context.ticketService.closeTicket(actor, orderId, context.ticketAdapter);
      await safeReply(interaction, {
        embeds: [
          createSuccessEmbed(
            `Ticket ${result.order.orderCode} Ditutup`,
            'Ticket telah dikunci dan ditandai selesai. Catatan pesanan tetap tersimpan di database.',
          ),
        ],
        ephemeral: true,
      });
    },
  );

  // ac:v1:ticket:delete:<orderId>
  handlers.set(
    getComponentRouteKey('ticket', 'delete'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const orderId = parsePositiveInt(parsed.entityId, 'orderId');

      const { order, ticket, logChannelId } =
        context.ticketService.authorizeAndAuditTicketChannelDelete(actor, orderId);

      await safeReply(interaction, {
        embeds: [
          createSuccessEmbed(
            `Menghapus Ticket ${order.orderCode}...`,
            'Ringkasan ticket sedang disimpan ke channel log sebelum channel ini dihapus.',
          ),
        ],
        ephemeral: true,
      });

      if (ticket.channelId) {
        await archiveAndDeleteTicketChannel({
          client: context.client,
          logger: context.logger,
          logChannelId,
          ticketChannelId: ticket.channelId,
          title: `Order ${order.orderCode}`,
          summaryLines: [
            `• **Kode Order:** \`${order.orderCode}\``,
            `• **Pelanggan:** <@${order.customerDiscordId}>`,
            `• **Produk:** ${order.productSnapshot}${order.variantSnapshot ? ` — ${order.variantSnapshot}` : ''}`,
            `• **Total:** ${formatIdr(order.totalPrice)}`,
            `• **Status Terakhir:** **${getOrderStatusLabel(order.status)}**`,
            ticket.claimedBy ? `• **Ditangani Oleh:** <@${ticket.claimedBy}>` : null,
          ].filter((line): line is string => line !== null),
          deletedByDiscordId: actor.userId,
          reason: `Order ticket ${order.orderCode} dihapus oleh staff ${actor.userId}`,
        });
      }
    },
  );

  // ac:v1:ticket:retry:<orderId>
  handlers.set(
    getComponentRouteKey('ticket', 'retry'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const orderId = parsePositiveInt(parsed.entityId, 'orderId');

      const result = await context.ticketService.ensureTicketForOrder(
        actor,
        orderId,
        context.ticketAdapter,
      );

      await safeReply(interaction, {
        embeds: [
          createSuccessEmbed(
            result.created ? 'Ticket Privat Berhasil Dibuat' : 'Ticket Sudah Tersedia',
            `Silakan lanjutkan ke <#${result.ticket.channelId}> untuk pesanan \`${result.order.orderCode}\`.`,
          ),
        ],
        ephemeral: true,
      });
    },
  );

  return handlers;
}
