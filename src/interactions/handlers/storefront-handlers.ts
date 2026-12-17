import { AttachmentBuilder, ChannelType, MessageFlags, type TextChannel } from 'discord.js';
import { consumeAnnouncementDraft } from '../../commands/announce.js';
import { formatRestockNotifySummary } from '../../modules/inventory/restock-notifier.js';
import { parseStockPayloadsText } from '../../modules/inventory/stock-import.js';
import {
  DEFAULT_CUSTOM_ORDER_QUESTIONS,
  buildCustomOrderBuyerModal,
  buildCustomOrderEditModal,
  buildCustomOrderPanel,
  buildCustomPanelAdminControlRows,
  consumeCustomPanelDraft,
  parseOnOffToggle,
  parseOptionalIdrInput,
  parseStockAndSoldLine,
  refreshCustomOrderPanelMessage,
} from '../../modules/orders/custom-order-panel.js';
import { archiveAndDeleteTicketChannel } from '../../modules/tickets/ticket-channel-cleanup.js';
import { syncSupportTicketClaimUi } from '../../modules/tickets/ticket-claim-sync.js';
import { publishVouchCardToChannel } from '../../modules/vouch/vouch-notifier.js';
import type { GuildSettingsRepository } from '../../repositories/guild-settings-repository.js';
import {
  buildProductDetailRows,
  buildTicketRetryRows,
} from '../../ui/components/store-components.js';
import {
  buildOrderPreTicketModal,
  buildSupportPreTicketModal,
} from '../../ui/components/ticket-modals.js';
import {
  buildAnnouncementPanel,
  buildPaymentInfoPanel,
  buildQuickOrderVariantRows,
  buildRestockSelectRows,
  buildTopSpendersPanel,
  buildVouchModal,
  type OutOfStockRestockOption,
} from '../../ui/components-v2/storefront-panels.js';
import {
  createErrorEmbed,
  createStoreEmbed,
  createSuccessEmbed,
} from '../../ui/embeds/base-embed.js';
import {
  buildOrderCreatedConfirmationEmbed,
  buildProductDetailEmbed,
} from '../../ui/embeds/store-embeds.js';
import { AppError, ValidationError } from '../../utils/errors.js';
import { formatIdr } from '../../utils/format.js';
import { GUILD_EMOJIS } from '../../utils/guild-emojis.js';
import { getComponentRouteKey, type ParsedCustomId } from '../custom-id.js';
import { extractActorContext, safeReply, safeReplyComponentsV2 } from '../reply.js';
import type { ComponentInteractionHandler, ModalInteractionHandler } from '../router.js';

function parsePositiveId(raw: string | undefined, label: string): number {
  if (!raw || !/^\d+$/.test(raw)) {
    throw new ValidationError(
      `Invalid integer entity segment for ${label}: ${raw ?? 'empty'}`,
      'Komponen interaksi tidak valid. Silakan muat ulang panel toko.',
    );
  }
  const value = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new ValidationError(
      `Out-of-range integer for ${label}: ${raw}`,
      'Komponen interaksi tidak valid.',
    );
  }
  return value;
}

const FORBIDDEN_CREDENTIAL_PATTERN = /(_\|WARNING:-DO-NOT-SHARE-THIS\|\.|\.?ROBLOSECURITY)/i;

function parseNonNegativeId(raw: string | undefined, label: string): number {
  if (!raw || !/^\d+$/.test(raw)) {
    throw new ValidationError(
      `Invalid integer entity segment for ${label}: ${raw ?? 'empty'}`,
      'Komponen interaksi tidak valid. Silakan muat ulang panel toko.',
    );
  }
  const value = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new ValidationError(
      `Out-of-range integer for ${label}: ${raw}`,
      'Komponen interaksi tidak valid.',
    );
  }
  return value;
}

export function createStorefrontHandlers(settingsRepo: GuildSettingsRepository): {
  componentHandlers: Map<string, ComponentInteractionHandler>;
  modalHandlers: Map<string, ModalInteractionHandler>;
} {
  const componentHandlers = new Map<string, ComponentInteractionHandler>();
  const modalHandlers = new Map<string, ModalInteractionHandler>();

  // ac:v1:panel:quick_order (All-in-One dropdown -> pre-ticket question modal before opening ticket)
  componentHandlers.set(
    getComponentRouteKey('panel', 'quick_order'),
    async (interaction, _parsed, context) => {
      if (!interaction.isStringSelectMenu() || !interaction.values[0]) {
        throw new ValidationError(
          'Expected StringSelectMenu for quick_order',
          'Silakan pilih produk dari menu dropdown.',
        );
      }

      const actor = extractActorContext(interaction);
      const settings = actor.guildId ? settingsRepo.findByGuildId(actor.guildId) : null;
      if (settings && !settings.storeIsOpen) {
        throw new ValidationError(
          'Store is currently closed',
          'Maaf, **TOKO ACIL** sedang tutup sementara. Silakan coba lagi saat toko sudah dibuka.',
        );
      }

      const productId = parsePositiveId(interaction.values[0], 'productId');
      const detail = context.catalogService.getProductDetail(actor, productId);

      if (detail.variants.length > 0) {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const variantRows = buildQuickOrderVariantRows(detail);
        if (variantRows.length === 0) {
          if (detail.product.deliveryMode === 'AUTO' && actor.guildId) {
            const activeKeys = context.restockNotifier.listActiveKeysForUser(
              actor.guildId,
              actor.userId,
            );
            const restockOptions: OutOfStockRestockOption[] = detail.variants.map((v) => ({
              productId: detail.product.id,
              variantId: v.variant.id,
              label: `${detail.product.name} — ${v.variant.name}`,
              priceIdr: v.effectivePrice,
              isSubscribed: activeKeys.has(`${detail.product.id}_${v.variant.id}`),
            }));

            await safeReply(interaction, {
              embeds: [
                createStoreEmbed({
                  title: `Stok Habis — ${detail.product.name}`,
                  description: `${GUILD_EMOJIS.alert.tag} Semua varian produk ini sedang habis. Pilih varian di bawah kalau mau dikabari otomatis via DM begitu stok masuk lagi!`,
                }),
              ],
              components: buildRestockSelectRows(restockOptions),
              ephemeral: true,
            });
            return;
          }

          throw new ValidationError(
            `No purchasable variants for product ${productId}`,
            `Stok untuk semua varian **${detail.product.name}** sedang habis saat ini.`,
          );
        }

        await safeReply(interaction, {
          embeds: [
            createStoreEmbed({
              title: `Pilih Varian — ${detail.product.name}`,
              description: `${GUILD_EMOJIS.arrowGreen.tag} Pilih varian di bawah ini lalu isi form singkat sebelum ticket privat dibuka.`,
            }),
          ],
          components: variantRows,
          ephemeral: true,
        });
        return;
      }

      if (!detail.isPurchasable) {
        if (detail.product.deliveryMode === 'AUTO' && actor.guildId) {
          await interaction.deferReply({ flags: MessageFlags.Ephemeral });
          const activeKeys = context.restockNotifier.listActiveKeysForUser(
            actor.guildId,
            actor.userId,
          );
          await safeReply(interaction, {
            embeds: [
              createStoreEmbed({
                title: `Stok Habis — ${detail.product.name}`,
                description: `${GUILD_EMOJIS.alert.tag} Stok **${detail.product.name}** sedang kosong. Aktifkan notifikasi di bawah supaya langsung dikabari via DM saat restok!`,
              }),
            ],
            components: buildRestockSelectRows([
              {
                productId: detail.product.id,
                variantId: null,
                label: detail.product.name,
                priceIdr: detail.product.price,
                isSubscribed: activeKeys.has(`${detail.product.id}_0`),
              },
            ]),
            ephemeral: true,
          });
          return;
        }

        throw new ValidationError(
          `Product ${productId} is out of stock`,
          `Maaf, stok **${detail.product.name}** sedang habis saat ini.`,
        );
      }

      await interaction.showModal(
        buildOrderPreTicketModal({
          product: detail.product,
          variant: null,
          defaultQuantity: 1,
        }),
      );
    },
  );

  // ac:v1:panel:quick_order_variant:<productId> -> pre-ticket question modal before opening ticket
  componentHandlers.set(
    getComponentRouteKey('panel', 'quick_order_variant'),
    async (interaction, parsed: ParsedCustomId, context) => {
      if (!interaction.isStringSelectMenu() || !interaction.values[0]) {
        throw new ValidationError(
          'Expected StringSelectMenu for quick_order_variant',
          'Silakan pilih varian dari menu dropdown.',
        );
      }

      const actor = extractActorContext(interaction);
      const settings = actor.guildId ? settingsRepo.findByGuildId(actor.guildId) : null;
      if (settings && !settings.storeIsOpen) {
        throw new ValidationError(
          'Store is currently closed',
          'Maaf, **TOKO ACIL** sedang tutup sementara. Silakan coba lagi saat toko sudah dibuka.',
        );
      }

      const productId = parsePositiveId(parsed.entityId, 'productId');
      const variantId = parsePositiveId(interaction.values[0], 'variantId');
      const preview = context.orderService.previewCheckout(actor, {
        productId,
        variantId,
        quantity: 1,
      });

      await interaction.showModal(
        buildOrderPreTicketModal({
          product: preview.product,
          variant: preview.variant,
          defaultQuantity: 1,
        }),
      );
    },
  );

  // Modal submit: ac:v1:order:ticket_submit:<productId>_<variantIdOr0>
  modalHandlers.set(
    getComponentRouteKey('order', 'ticket_submit'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const settings = actor.guildId ? settingsRepo.findByGuildId(actor.guildId) : null;
      if (settings && !settings.storeIsOpen) {
        throw new ValidationError(
          'Store is currently closed',
          'Maaf, **TOKO ACIL** sedang tutup sementara. Silakan coba lagi saat toko sudah dibuka.',
        );
      }

      const [productRaw, variantRaw] = (parsed.entityId ?? '').split('_');
      const productId = parsePositiveId(productRaw, 'productId');
      const variantNum = parseNonNegativeId(variantRaw, 'variantId');
      const variantId = variantNum === 0 ? null : variantNum;

      const qtyRaw = interaction.fields.getTextInputValue('order_quantity').trim();
      const qtyDigits = qtyRaw.replace(/[.,\s]/g, '');
      if (!/^\d+$/.test(qtyDigits)) {
        throw new ValidationError(
          `Non-numeric quantity submitted: ${qtyRaw}`,
          'Jumlah beli harus berupa angka bulat positif (contoh: `1`, `5`, atau `1000`).',
        );
      }
      const quantity = Number.parseInt(qtyDigits, 10);
      if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 1_000_000) {
        throw new ValidationError(
          `Out-of-range quantity submitted: ${qtyRaw}`,
          'Jumlah beli harus antara **1** sampai **1.000.000** per pesanan.',
        );
      }

      const getOptionalField = (customId: string): string => {
        try {
          return interaction.fields.getTextInputValue(customId).trim();
        } catch {
          return '';
        }
      };

      const robloxUsername = getOptionalField('roblox_username');
      const buyerNote = getOptionalField('buyer_note');

      if (
        FORBIDDEN_CREDENTIAL_PATTERN.test(robloxUsername) ||
        FORBIDDEN_CREDENTIAL_PATTERN.test(buyerNote)
      ) {
        throw new ValidationError(
          'Forbidden Roblox cookie pasted in order pre-ticket form',
          'Jangan pernah mengirim cookie `.ROBLOSECURITY` atau password akun Roblox. TOKO ACIL tidak pernah memintanya.',
        );
      }

      const idempotencyKey = `order_modal:${interaction.id}:${actor.userId}`;
      const { order } = context.orderService.createOrder(actor, {
        productId,
        variantId,
        quantity,
        idempotencyKey,
      });

      try {
        const ticketResult = await context.ticketService.ensureTicketForOrder(
          actor,
          order.id,
          context.ticketAdapter,
        );

        // Post buyer's pre-ticket answers inside the ticket channel if username or note was filled
        if (ticketResult.order.ticketChannelId && (robloxUsername || buyerNote)) {
          const ch = await context.client.channels
            .fetch(ticketResult.order.ticketChannelId)
            .catch(() => null);
          if (ch && ch.type === ChannelType.GuildText) {
            const answerLines = [
              `${GUILD_EMOJIS.cart.tag} **Jumlah Beli:** **${ticketResult.order.quantity} unit**`,
              robloxUsername
                ? `${GUILD_EMOJIS.roblox.tag} **Username Roblox:** \`${robloxUsername}\``
                : null,
              buyerNote ? `${GUILD_EMOJIS.report.tag} **Catatan Pembeli:** ${buyerNote}` : null,
            ].filter((l): l is string => l !== null);

            await (ch as TextChannel).send({
              embeds: [
                createStoreEmbed({
                  title: `Data Form Pembeli — ${ticketResult.order.orderCode}`,
                  description: answerLines.join('\n'),
                  brandColorHex: settings?.brandColorHex,
                }),
              ],
            });
          }
        }

        if (actor.guildId) {
          await context.panelRefresher.refresh(actor.guildId, ['ORDER', 'PRICELIST']);
        }

        await safeReply(interaction, {
          embeds: [buildOrderCreatedConfirmationEmbed(ticketResult.order)],
          ephemeral: true,
        });
      } catch (error) {
        if (error instanceof AppError && error.code === 'TICKET_CREATION_FAILED') {
          await safeReply(interaction, {
            embeds: [createErrorEmbed('Ticket Gagal Dibuat Sementara', error.userMessage)],
            components: buildTicketRetryRows(order.id),
            ephemeral: true,
          });
          return;
        }
        throw error;
      }
    },
  );

  // ac:v1:panel:price:<productId>
  componentHandlers.set(
    getComponentRouteKey('panel', 'price'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const productId = parsePositiveId(parsed.entityId, 'productId');

      const detail = context.catalogService.getProductDetail(actor, productId);
      const defaultVariant = detail.variants.length === 1 ? (detail.variants[0] ?? null) : null;

      await safeReply(interaction, {
        embeds: [buildProductDetailEmbed(detail, defaultVariant)],
        components: buildProductDetailRows(detail, defaultVariant),
        ephemeral: true,
      });
    },
  );

  // ac:v1:panel:order_product:<productId>
  componentHandlers.set(
    getComponentRouteKey('panel', 'order_product'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const productId = parsePositiveId(parsed.entityId, 'productId');

      const detail = context.catalogService.getProductDetail(actor, productId);
      const defaultVariant = detail.variants.length === 1 ? (detail.variants[0] ?? null) : null;

      await safeReply(interaction, {
        embeds: [buildProductDetailEmbed(detail, defaultVariant)],
        components: buildProductDetailRows(detail, defaultVariant),
        ephemeral: true,
      });
    },
  );

  // ac:v1:panel:top_spenders
  componentHandlers.set(
    getComponentRouteKey('panel', 'top_spenders'),
    async (interaction, _parsed, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const spenders = context.reportService.getTopSpenders(actor, 10);
      const settings = actor.guildId ? settingsRepo.findByGuildId(actor.guildId) : null;
      const vouchSummary = actor.guildId ? context.vouchService.getGuildStats(actor.guildId) : null;

      const payload = buildTopSpendersPanel({
        spenders,
        settings,
        vouchSummary,
        vipTiers: context.vipTiers,
      });
      await safeReplyComponentsV2(interaction, payload, { ephemeral: true });
    },
  );

  // ac:v1:panel:payment_info
  componentHandlers.set(
    getComponentRouteKey('panel', 'payment_info'),
    async (interaction, _parsed, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const methods = context.paymentService.listPaymentMethods(actor, { activeOnly: true });
      const settings = actor.guildId ? settingsRepo.findByGuildId(actor.guildId) : null;

      const payload = buildPaymentInfoPanel({ methods, settings });
      await safeReplyComponentsV2(interaction, payload, { ephemeral: true });
    },
  );

  // ac:v1:restock:open_menu:<categoryIdOr0>
  componentHandlers.set(
    getComponentRouteKey('restock', 'open_menu'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const categoryIdFilter =
        parsed.entityId && /^\d+$/.test(parsed.entityId) ? Number.parseInt(parsed.entityId, 10) : 0;

      const catalog = context.catalogService.getActiveCatalog(actor);
      const activeKeys = actor.guildId
        ? context.restockNotifier.listActiveKeysForUser(actor.guildId, actor.userId)
        : new Set<string>();

      const targetCategories =
        categoryIdFilter > 0
          ? catalog.categories.filter((c) => c.id === categoryIdFilter)
          : catalog.categories;

      const options: OutOfStockRestockOption[] = [];
      for (const category of targetCategories) {
        const products = catalog.productsByCategory.get(category.id) ?? [];
        for (const item of products) {
          if (item.product.deliveryMode !== 'AUTO') {
            continue;
          }
          if (item.variants.length > 0) {
            for (const v of item.variants) {
              if (!v.isPurchasable) {
                options.push({
                  productId: item.product.id,
                  variantId: v.variant.id,
                  label: `${item.product.name} — ${v.variant.name}`,
                  priceIdr: v.effectivePrice,
                  isSubscribed: activeKeys.has(`${item.product.id}_${v.variant.id}`),
                });
              }
            }
          } else if ((item.availableStock ?? 0) <= 0) {
            options.push({
              productId: item.product.id,
              variantId: null,
              label: item.product.name,
              priceIdr: item.product.price,
              isSubscribed: activeKeys.has(`${item.product.id}_0`),
            });
          }
        }
      }

      if (options.length === 0) {
        await safeReply(interaction, {
          embeds: [
            createSuccessEmbed(
              'Semua Produk Ready Stok!',
              'Saat ini tidak ada produk AUTO yang kosong. Kamu bisa langsung checkout di panel Order sekarang.',
            ),
          ],
          ephemeral: true,
        });
        return;
      }

      await safeReply(interaction, {
        embeds: [
          createStoreEmbed({
            title: '🔔 Notifikasi Restock Otomatis',
            description:
              'Pilih produk yang lagi kosong di bawah ini. Begitu admin isi stok baru, bot langsung kirim DM ke kamu!\n\n_Klik produk yang sudah bertanda ✅ untuk membatalkan notifikasi._',
          }),
        ],
        components: buildRestockSelectRows(options),
        ephemeral: true,
      });
    },
  );

  // ac:v1:restock:select
  componentHandlers.set(
    getComponentRouteKey('restock', 'select'),
    async (interaction, _parsed, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      if (!interaction.isStringSelectMenu() || !interaction.values[0]) {
        throw new ValidationError(
          'Expected StringSelectMenu for restock select',
          'Silakan pilih produk dari menu dropdown.',
        );
      }

      const actor = extractActorContext(interaction);
      const [productRaw, variantRaw] = interaction.values[0].split('_');
      const productId = parsePositiveId(productRaw, 'productId');
      const variantNum =
        variantRaw && /^\d+$/.test(variantRaw) ? Number.parseInt(variantRaw, 10) : 0;
      const variantId = variantNum > 0 ? variantNum : null;

      const toggled = context.restockNotifier.toggleSubscription(actor, { productId, variantId });
      const displayName = toggled.variantName
        ? `${toggled.productName} (${toggled.variantName})`
        : toggled.productName;

      await safeReply(interaction, {
        embeds: [
          createSuccessEmbed(
            toggled.subscribed ? '🔔 Notifikasi Restock Aktif!' : '🔕 Notifikasi Restock Dimatikan',
            toggled.subscribed
              ? `Siap! Kamu akan otomatis dikabari lewat DM begitu stok **${displayName}** ready lagi.\n\n_Pastikan DM server kamu tidak dikunci biar notifnya masuk ya._`
              : `Notifikasi restock untuk **${displayName}** sudah dibatalkan.`,
          ),
        ],
        ephemeral: true,
      });
    },
  );

  // ac:v1:restock:toggle:<productId>_<variantIdOr0>
  componentHandlers.set(
    getComponentRouteKey('restock', 'toggle'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const [productRaw, variantRaw] = (parsed.entityId ?? '').split('_');
      const productId = parsePositiveId(productRaw, 'productId');
      const variantNum =
        variantRaw && /^\d+$/.test(variantRaw) ? Number.parseInt(variantRaw, 10) : 0;
      const variantId = variantNum > 0 ? variantNum : null;

      const toggled = context.restockNotifier.toggleSubscription(actor, { productId, variantId });
      const displayName = toggled.variantName
        ? `${toggled.productName} (${toggled.variantName})`
        : toggled.productName;

      await safeReply(interaction, {
        embeds: [
          createSuccessEmbed(
            toggled.subscribed ? '🔔 Notifikasi Restock Aktif!' : '🔕 Notifikasi Restock Dimatikan',
            toggled.subscribed
              ? `Siap! Kamu akan otomatis dikabari lewat DM begitu stok **${displayName}** ready lagi.\n\n_Pastikan DM server kamu tidak dikunci biar notifnya masuk ya._`
              : `Notifikasi restock untuk **${displayName}** sudah dibatalkan.`,
          ),
        ],
        ephemeral: true,
      });
    },
  );

  // ac:v1:support:open -> checks existing ticket, otherwise opens pre-ticket question modal
  componentHandlers.set(
    getComponentRouteKey('support', 'open'),
    async (interaction, _parsed, context) => {
      const actor = extractActorContext(interaction);
      const existing = context.supportTicketService.findOpenSupportTicketForCustomer(actor);
      if (existing) {
        await safeReply(interaction, {
          embeds: [
            createStoreEmbed({
              title: `Ticket Support ${existing.ticketCode} Sudah Aktif`,
              description: `${GUILD_EMOJIS.ticket.tag} Anda sudah memiliki ticket support aktif di <#${existing.channelId}>. Silakan lanjutkan percakapan di channel tersebut.`,
            }),
          ],
          ephemeral: true,
        });
        return;
      }

      await interaction.showModal(buildSupportPreTicketModal());
    },
  );

  // Modal submit: ac:v1:support:open_submit
  modalHandlers.set(
    getComponentRouteKey('support', 'open_submit'),
    async (interaction, _parsed, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const settings = actor.guildId ? settingsRepo.findByGuildId(actor.guildId) : null;

      const rawTopic = interaction.fields.getTextInputValue('support_topic').trim();
      const orderCode = interaction.fields.getTextInputValue('support_order_code').trim();
      const details = interaction.fields.getTextInputValue('support_details').trim();

      if (
        FORBIDDEN_CREDENTIAL_PATTERN.test(rawTopic) ||
        FORBIDDEN_CREDENTIAL_PATTERN.test(orderCode) ||
        FORBIDDEN_CREDENTIAL_PATTERN.test(details)
      ) {
        throw new ValidationError(
          'Forbidden Roblox cookie pasted in support form',
          'Jangan pernah mengirim cookie `.ROBLOSECURITY` atau password akun Roblox. TOKO ACIL tidak pernah memintanya.',
        );
      }

      const topicWithOrder = orderCode ? `${rawTopic} (${orderCode})` : rawTopic;
      const { ticket, created } = await context.supportTicketService.openSupportTicket(
        actor,
        topicWithOrder,
        context.supportTicketAdapter,
      );

      // Post the buyer's submitted question details right inside the support ticket channel
      try {
        const ch = await context.client.channels.fetch(ticket.channelId);
        if (ch && ch.type === ChannelType.GuildText) {
          const detailLines = [
            `${GUILD_EMOJIS.report.tag} **Topik:** ${rawTopic}`,
            orderCode ? `${GUILD_EMOJIS.ticket.tag} **Kode Order:** \`${orderCode}\`` : null,
            `${GUILD_EMOJIS.arrow.tag} **Detail Kendala:**\n> ${details.split(/\r?\n/).join('\n> ')}`,
          ].filter((l): l is string => l !== null);

          await (ch as TextChannel).send({
            embeds: [
              createStoreEmbed({
                title: `Pertanyaan Pembeli — ${ticket.ticketCode}`,
                description: detailLines.join('\n'),
                brandColorHex: settings?.brandColorHex,
              }),
            ],
          });
        }
      } catch (error) {
        context.logger.warn(
          { err: error, supportChannelId: ticket.channelId },
          'Failed to post pre-ticket support question summary',
        );
      }

      await safeReply(interaction, {
        embeds: [
          createSuccessEmbed(
            created
              ? `Ticket Support ${ticket.ticketCode} Dibuat`
              : `Ticket Support ${ticket.ticketCode} Sudah Aktif`,
            created
              ? `${GUILD_EMOJIS.ticket.tag} Ticket support privat kamu sudah siap di <#${ticket.channelId}> beserta detail pertanyaanmu.`
              : `${GUILD_EMOJIS.ticket.tag} Kamu sudah punya ticket support aktif di <#${ticket.channelId}> — detail pertanyaanmu sudah diteruskan ke sana.`,
          ),
        ],
        ephemeral: true,
      });
    },
  );

  // ac:v1:support:claim:<supportTicketId>
  componentHandlers.set(
    getComponentRouteKey('support', 'claim'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const supportTicketId = parsePositiveId(parsed.entityId, 'supportTicketId');
      const settings = actor.guildId ? settingsRepo.findByGuildId(actor.guildId) : null;

      const result = context.supportTicketService.claimSupportTicket(actor, supportTicketId);
      await syncSupportTicketClaimUi({
        client: context.client,
        logger: context.logger,
        ticket: result.ticket,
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
            result.takenOver ? 'Ticket Support Diambil Alih' : 'Ticket Support Di-claim',
            `${GUILD_EMOJIS.shield.tag} Kamu sekarang menjadi penanggung jawab ticket support \`${result.ticket.ticketCode}\`.`,
          ),
        ],
        ephemeral: true,
      });
    },
  );

  // ac:v1:support:unclaim:<supportTicketId>
  componentHandlers.set(
    getComponentRouteKey('support', 'unclaim'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const supportTicketId = parsePositiveId(parsed.entityId, 'supportTicketId');
      const settings = actor.guildId ? settingsRepo.findByGuildId(actor.guildId) : null;

      const result = context.supportTicketService.unclaimSupportTicket(actor, supportTicketId);
      await syncSupportTicketClaimUi({
        client: context.client,
        logger: context.logger,
        ticket: result.ticket,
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
            'Klaim Ticket Support Dilepas',
            `${GUILD_EMOJIS.refresh.tag} Klaim ticket support \`${result.ticket.ticketCode}\` sudah dilepas dan terbuka untuk staff lain.`,
          ),
        ],
        ephemeral: true,
      });
    },
  );

  // ac:v1:support:close:<supportTicketId>
  componentHandlers.set(
    getComponentRouteKey('support', 'close'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const supportTicketId = parsePositiveId(parsed.entityId, 'supportTicketId');

      const closed = await context.supportTicketService.closeSupportTicket(
        actor,
        supportTicketId,
        context.supportTicketAdapter,
      );

      await safeReply(interaction, {
        embeds: [
          createSuccessEmbed(
            `Ticket Support ${closed.ticketCode} Ditutup`,
            'Ticket support telah dikunci dan ditandai selesai.',
          ),
        ],
        ephemeral: true,
      });
    },
  );

  // ac:v1:support:delete:<supportTicketId>
  componentHandlers.set(
    getComponentRouteKey('support', 'delete'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const supportTicketId = parsePositiveId(parsed.entityId, 'supportTicketId');

      const { ticket, logChannelId } =
        context.supportTicketService.authorizeAndAuditSupportChannelDelete(actor, supportTicketId);

      await safeReply(interaction, {
        embeds: [
          createSuccessEmbed(
            `Menghapus Ticket Support ${ticket.ticketCode}...`,
            'Ringkasan ticket support sedang disimpan ke channel log sebelum channel ini dihapus.',
          ),
        ],
        ephemeral: true,
      });

      await archiveAndDeleteTicketChannel({
        client: context.client,
        logger: context.logger,
        logChannelId,
        ticketChannelId: ticket.channelId,
        title: `Support ${ticket.ticketCode}`,
        summaryLines: [
          `• **Kode Support:** \`${ticket.ticketCode}\``,
          `• **Pelanggan:** <@${ticket.customerDiscordId}>`,
          `• **Topik:** ${ticket.topic}`,
          ticket.claimedBy ? `• **Ditangani Oleh:** <@${ticket.claimedBy}>` : null,
        ].filter((line): line is string => line !== null),
        deletedByDiscordId: actor.userId,
        reason: `Support ticket ${ticket.ticketCode} dihapus oleh staff ${actor.userId}`,
      });
    },
  );

  // ac:v1:vouch:open_modal:<orderId> (works in BOTH DM and Guild!)
  componentHandlers.set(
    getComponentRouteKey('vouch', 'open_modal'),
    async (interaction, parsed: ParsedCustomId, context) => {
      const actor = extractActorContext(interaction);
      const orderId = parsePositiveId(parsed.entityId, 'orderId');

      const { order } = context.vouchService.validateVouchEligibility(actor, orderId);
      await interaction.showModal(buildVouchModal(order.id, order.orderCode));
    },
  );

  // Modal submit: ac:v1:vouch:submit_modal:<orderId> (works in BOTH DM and Guild!)
  modalHandlers.set(
    getComponentRouteKey('vouch', 'submit_modal'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const orderId = parsePositiveId(parsed.entityId, 'orderId');

      const ratingRaw = interaction.fields.getTextInputValue('vouch_rating').trim();
      const comment = interaction.fields.getTextInputValue('vouch_comment').trim();
      const rating = Number.parseInt(ratingRaw, 10);
      if (!/^[1-5]$/.test(ratingRaw) || !Number.isInteger(rating)) {
        throw new ValidationError(
          `Invalid rating input: ${ratingRaw}`,
          'Rating harus berupa angka bulat antara **1** hingga **5**.',
        );
      }

      const result = context.vouchService.submitVouch(actor, {
        orderId,
        rating,
        comment,
      });

      const avatarUrl = interaction.user.displayAvatarURL({ extension: 'png', size: 256 });
      const published = await publishVouchCardToChannel({
        client: context.client,
        logger: context.logger,
        vouchService: context.vouchService,
        vouch: result.vouch,
        buyerAvatarUrl: avatarUrl,
        settings: result.settings,
      });

      const reviewTag = `#${String(result.vouch.reviewNumber).padStart(4, '0')}`;
      await context.panelRefresher.refresh(result.order.guildId, ['TOP_SPENDERS']);
      const channelInfo =
        published.published && published.channelId
          ? `\nTestimoni Anda telah dipublikasikan di <#${published.channelId}>.`
          : '\nTestimoni Anda telah tercatat di database TOKO ACIL.';

      await safeReply(interaction, {
        embeds: [
          createSuccessEmbed(
            `Terima Kasih atas Vouch Anda! (Review ${reviewTag})`,
            `Rating **${'⭐'.repeat(result.vouch.rating)} (${result.vouch.rating}/5)** untuk pesanan \`${result.order.orderCode}\` berhasil disimpan.${channelInfo}`,
          ),
        ],
        ephemeral: true,
      });
    },
  );

  // Modal submit: ac:v1:produk:bulk_submit
  modalHandlers.set(
    getComponentRouteKey('produk', 'bulk_submit'),
    async (interaction, _parsed, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);

      const defaultCategory = interaction.fields.getTextInputValue('bulk_category').trim() || null;
      const modeRaw = interaction.fields.getTextInputValue('bulk_mode').trim().toUpperCase();
      const rawLines = interaction.fields.getTextInputValue('bulk_lines');

      if (modeRaw && modeRaw !== 'MANUAL' && modeRaw !== 'AUTO') {
        throw new ValidationError(
          `Invalid bulk default mode: ${modeRaw}`,
          'Tipe pengiriman default harus `AUTO` atau `MANUAL` (atau biarkan kosong untuk `AUTO`).',
        );
      }

      const { products, createdCategoryNames } = context.catalogService.createProductsBulkFromText(
        actor,
        {
          rawLines,
          defaultCategoryName: defaultCategory,
          defaultDeliveryMode: modeRaw === 'MANUAL' ? 'MANUAL' : 'AUTO',
        },
      );

      if (actor.guildId) {
        await context.panelRefresher.refresh(actor.guildId, ['ORDER', 'PRICELIST']);
      }

      const previewLines = products
        .slice(0, 15)
        .map((p) => `• **${p.name}** — **${formatIdr(p.price)}** (${p.deliveryMode})`);
      if (products.length > 15) {
        previewLines.push(`_...dan ${products.length - 15} produk lainnya._`);
      }

      const catNote =
        createdCategoryNames.length > 0
          ? `\nKategori otomatis dibuat: **${createdCategoryNames.join(', ')}**.`
          : '';

      await safeReply(interaction, {
        embeds: [
          createSuccessEmbed(
            `${products.length} Produk Berhasil Ditambahkan!`,
            `${previewLines.join('\n')}${catNote}\n\n💡 Jalankan \`/panel kode\` untuk memperbarui daftar kode & live stock di channel.`,
          ),
        ],
        ephemeral: true,
      });
    },
  );

  // Modal submit: ac:v1:announce:submit:<draftId>
  modalHandlers.set(
    getComponentRouteKey('announce', 'submit'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      // Re-verify ADMIN permission on modal submission.
      const configSummary = context.setupService.getConfigSummary(actor);

      const draftId = parsed.entityId?.trim();
      const draft = draftId ? consumeAnnouncementDraft(draftId, actor.userId) : null;
      if (!draft) {
        throw new ValidationError(
          'Announcement draft expired or not found',
          'Sesi formulir pengumuman sudah kedaluwarsa. Silakan jalankan `/announce` kembali.',
        );
      }

      const title = interaction.fields.getTextInputValue('announce_title').trim();
      const body = interaction.fields.getTextInputValue('announce_body').trim();

      const fetchedChannel = await context.client.channels.fetch(draft.channelId).catch(() => null);
      if (!fetchedChannel || fetchedChannel.type !== ChannelType.GuildText) {
        throw new ValidationError(
          `Announcement target channel ${draft.channelId} is not a guild text channel`,
          'Channel tujuan pengumuman tidak dapat diakses bot. Periksa izin bot atau pilih channel lain.',
        );
      }

      const pingParts: string[] = [];
      if (draft.pingMode === 'EVERYONE') pingParts.push('@everyone');
      if (draft.pingMode === 'HERE') pingParts.push('@here');
      if (draft.pingRoleId) pingParts.push(`<@&${draft.pingRoleId}>`);
      const pingText = pingParts.length > 0 ? pingParts.join(' ') : null;

      let customImageFile: AttachmentBuilder | null = null;
      let customAttachmentUrl: string | null = null;
      if (draft.customImageUrl && draft.customImageFilename) {
        try {
          const res = await fetch(draft.customImageUrl, { signal: AbortSignal.timeout(10_000) });
          if (res.ok) {
            const buf = Buffer.from(await res.arrayBuffer());
            const safeName = draft.customImageFilename.replace(/[^a-zA-Z0-9._-]/g, '_');
            customImageFile = new AttachmentBuilder(buf, { name: safeName });
            customAttachmentUrl = `attachment://${safeName}`;
          }
        } catch (err) {
          context.logger.warn(
            { err },
            'Failed to re-attach custom announcement image; falling back to URL',
          );
          customAttachmentUrl = draft.customImageUrl;
        }
      }

      const payload = buildAnnouncementPanel({
        title,
        body,
        settings: configSummary.settings,
        pingText,
        includeBanner: draft.includeBanner,
        customImageFile,
        customImageUrl: customAttachmentUrl,
        includeOrderButtons: draft.includeOrderButtons,
      });

      const allowedMentionsParse: Array<'everyone' | 'roles'> = [];
      if (draft.pingMode === 'EVERYONE' || draft.pingMode === 'HERE') {
        allowedMentionsParse.push('everyone');
      }
      if (draft.pingRoleId) {
        allowedMentionsParse.push('roles');
      }

      await (fetchedChannel as TextChannel).send({
        flags: payload.flags,
        components: payload.components,
        files: payload.files,
        allowedMentions: { parse: allowedMentionsParse },
      });

      await safeReply(interaction, {
        embeds: [
          createSuccessEmbed(
            'Pengumuman Berhasil Dipublikasikan',
            `Pengumuman **${title}** telah dikirim ke <#${draft.channelId}>.`,
          ),
        ],
        ephemeral: true,
      });
    },
  );

  // Modal submit: ac:v1:stok:bulk_submit:<productId>_<variantIdOr0>
  modalHandlers.set(
    getComponentRouteKey('stok', 'bulk_submit'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);

      const [productRaw, variantRaw] = (parsed.entityId ?? '').split('_');
      const productId = parsePositiveId(productRaw, 'productId');
      const variantNum =
        variantRaw && /^\d+$/.test(variantRaw) ? Number.parseInt(variantRaw, 10) : 0;
      const variantId = variantNum > 0 ? variantNum : null;

      const rawText = interaction.fields.getTextInputValue('stock_lines');
      const payloads = parseStockPayloadsText(rawText);

      const result = context.inventoryService.addStockUnits(actor, {
        productId,
        variantId,
        rawPayloads: payloads,
      });

      let notifyResult = null;
      if (actor.guildId) {
        await context.panelRefresher.refresh(actor.guildId, ['ORDER', 'PRICELIST']);
        notifyResult = await context.restockNotifier.notifyRestocked({
          guildId: actor.guildId,
          productId,
          variantId,
        });
      }

      const product = context.catalogRepo.findProductById(productId);
      const dupNote =
        result.skippedDuplicateCount > 0
          ? ` _(${result.skippedDuplicateCount} kode duplikat dilewati otomatis)_`
          : '';
      await safeReply(interaction, {
        embeds: [
          createSuccessEmbed(
            `${result.addedCount} Unit Stok Ditambahkan`,
            `Berhasil menambahkan **${result.addedCount} kode terenkripsi** untuk **${product?.name ?? 'Produk'}**${dupNote}.\n\nPanel Kode & Pricelist otomatis diperbarui.${formatRestockNotifySummary(notifyResult)}`,
          ),
        ],
        ephemeral: true,
      });
    },
  );

  // Modal submit: ac:v1:custom_order:create:<draftId> (Admin creates copy-paste pricelist + popup form panel)
  modalHandlers.set(
    getComponentRouteKey('custom_order', 'create'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const configSummary = context.setupService.getConfigSummary(actor);

      const draftId = parsed.entityId?.trim();
      const draft = draftId ? consumeCustomPanelDraft(draftId, actor.userId) : null;
      if (!draft) {
        throw new ValidationError(
          'Custom order panel draft expired or not found',
          'Sesi formulir panel custom sudah kedaluwarsa. Silakan jalankan `/panel custom` kembali.',
        );
      }

      const title = interaction.fields.getTextInputValue('panel_title').trim();
      const pricelistBody = interaction.fields.getTextInputValue('panel_pricelist').trim();
      const stockSoldRaw = interaction.fields.getTextInputValue('panel_stock_sold').trim();
      const toggleRaw = interaction.fields.getTextInputValue('panel_order_toggle').trim();
      const { stockText, soldText } = parseStockAndSoldLine(stockSoldRaw);
      const isOpen = parseOnOffToggle(toggleRaw, true);
      const isRobux = /robux|rbx/i.test(`${title} ${pricelistBody}`);
      const buttonLabel = isRobux ? 'Order Robux' : 'Order Sekarang';

      const fetchedChannel = await context.client.channels.fetch(draft.channelId).catch(() => null);
      if (!fetchedChannel || fetchedChannel.type !== ChannelType.GuildText) {
        throw new ValidationError(
          `Custom panel target channel ${draft.channelId} is not a guild text channel`,
          'Channel tujuan tidak dapat diakses bot. Periksa izin bot atau pilih channel lain.',
        );
      }

      // Build concise slug for ticket naming (e.g. "ROBUX TOKO ACIL" -> "robux")
      const cleanedTitleForSlug = title
        .replace(/toko\s*acil/gi, '')
        .replace(/\border\b/gi, '')
        .replace(/[^a-zA-Z0-9\s-]/g, ' ')
        .trim();
      const slugSource = cleanedTitleForSlug || title;

      const savedPanel = context.customOrderPanelRepo.create({
        guildId: draft.guildId,
        title,
        slug: slugSource.slice(0, 40),
        pricelistBody,
        buttonLabel,
        questions: [...DEFAULT_CUSTOM_ORDER_QUESTIONS],
        isOpen,
        stockText,
        soldText,
        customImageUrl: draft.customImageUrl,
        createdBy: actor.userId,
      });

      let customImageFile: AttachmentBuilder | null = null;
      let customAttachmentUrl: string | null = null;
      if (draft.customImageUrl && draft.customImageFilename) {
        try {
          const res = await fetch(draft.customImageUrl, { signal: AbortSignal.timeout(10_000) });
          if (res.ok) {
            const buf = Buffer.from(await res.arrayBuffer());
            const safeName = draft.customImageFilename.replace(/[^a-zA-Z0-9._-]/g, '_');
            customImageFile = new AttachmentBuilder(buf, { name: safeName });
            customAttachmentUrl = `attachment://${safeName}`;
          }
        } catch (err) {
          context.logger.warn(
            { err },
            'Failed to re-attach custom order panel image; falling back to URL',
          );
          customAttachmentUrl = draft.customImageUrl;
        }
      }

      const payload = buildCustomOrderPanel({
        panel: savedPanel,
        settings: configSummary.settings,
        customImageFile,
        customImageUrl: customAttachmentUrl,
      });

      const sent = await (fetchedChannel as TextChannel).send({
        flags: payload.flags,
        components: payload.components,
        files: payload.files,
      });
      context.customOrderPanelRepo.updateMessageRef(savedPanel.id, draft.channelId, sent.id);

      await safeReply(interaction, {
        embeds: [
          createSuccessEmbed(
            `Panel Custom #${savedPanel.id} Dipublikasikan!`,
            `Panel **${savedPanel.title}** berhasil dikirim ke <#${draft.channelId}>.\n${savedPanel.isOpen ? `${GUILD_EMOJIS.approved.tag} **Tombol Order:** ON (Aktif)` : `${GUILD_EMOJIS.disapprove.tag} **Tombol Order:** OFF (Nonaktif)`}\n${GUILD_EMOJIS.shield.tag} Untuk menyalakan/mematikan tombol order atau update stok kapan saja, tinggal klik tombol **Atur (Admin)** langsung di panelnya!`,
          ),
        ],
        ephemeral: true,
      });
    },
  );

  // Button click: ac:v1:custom_order:manage:<panelId> (Admin-only 1-click ON/OFF + Edit control)
  componentHandlers.set(
    getComponentRouteKey('custom_order', 'manage'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      // Enforce ADMIN gate
      context.setupService.getConfigSummary(actor);

      const panelId = parsePositiveId(parsed.entityId, 'customPanelId');
      const panel = context.customOrderPanelRepo.findById(panelId);
      if (!panel || (actor.guildId && panel.guildId !== actor.guildId)) {
        throw new ValidationError(
          `Custom order panel #${panelId} not found`,
          'Panel custom tidak ditemukan.',
        );
      }

      await safeReply(interaction, {
        embeds: [
          createStoreEmbed({
            title: `Pengaturan Panel #${panel.id} — ${panel.title}`,
            description: [
              `${panel.isOpen ? `${GUILD_EMOJIS.approved.tag} **Status Tombol Order:** ON (Aktif)` : `${GUILD_EMOJIS.disapprove.tag} **Status Tombol Order:** OFF (Tutup / Stok Kosong)`}`,
              panel.stockText
                ? `${GUILD_EMOJIS.cart.tag} **Stock Tersedia:** ${panel.stockText}`
                : null,
              panel.soldText
                ? `${GUILD_EMOJIS.verified.tag} **Total Terjual:** ${panel.soldText}`
                : null,
              '',
              'Klik tombol di bawah untuk langsung menyalakan/mematikan tombol order atau mengedit pricelist & stok.',
            ]
              .filter((l): l is string => l !== null)
              .join('\n'),
          }),
        ],
        components: buildCustomPanelAdminControlRows(panel),
        ephemeral: true,
      });
    },
  );

  // Button click: ac:v1:custom_order:toggle_open:<panelId> (1-click instant ON/OFF flip!)
  componentHandlers.set(
    getComponentRouteKey('custom_order', 'toggle_open'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const configSummary = context.setupService.getConfigSummary(actor);

      const panelId = parsePositiveId(parsed.entityId, 'customPanelId');
      const existing = context.customOrderPanelRepo.findById(panelId);
      if (!existing || (actor.guildId && existing.guildId !== actor.guildId)) {
        throw new ValidationError(
          `Custom order panel #${panelId} not found`,
          'Panel custom tidak ditemukan.',
        );
      }

      const updated = context.customOrderPanelRepo.updateState(panelId, {
        isOpen: !existing.isOpen,
      });
      if (!updated) {
        throw new ValidationError('Failed to toggle custom panel', 'Gagal mengubah status panel.');
      }

      await refreshCustomOrderPanelMessage({
        client: context.client,
        logger: context.logger,
        panel: updated,
        settings: configSummary.settings,
      });

      await safeReply(interaction, {
        embeds: [
          createSuccessEmbed(
            updated.isOpen ? 'Tombol Order Dinyalakan (ON)' : 'Tombol Order Dimatikan (OFF)',
            updated.isOpen
              ? `Panel **${updated.title}** sekarang **AKTIF** — pembeli sudah bisa klik tombol order lagi!`
              : `Panel **${updated.title}** sekarang **NONAKTIF (TUTUP)** — tombol order sudah dimatikan secara otomatis.`,
          ),
        ],
        ephemeral: true,
      });
    },
  );

  // Button click: ac:v1:custom_order:edit_open:<panelId> (Opens pre-filled Edit Modal)
  componentHandlers.set(
    getComponentRouteKey('custom_order', 'edit_open'),
    async (interaction, parsed: ParsedCustomId, context) => {
      const actor = extractActorContext(interaction);
      context.setupService.getConfigSummary(actor);

      const panelId = parsePositiveId(parsed.entityId, 'customPanelId');
      const panel = context.customOrderPanelRepo.findById(panelId);
      if (!panel || (actor.guildId && panel.guildId !== actor.guildId)) {
        throw new ValidationError(
          `Custom order panel #${panelId} not found`,
          'Panel custom tidak ditemukan.',
        );
      }

      await interaction.showModal(buildCustomOrderEditModal(panel));
    },
  );

  // Modal submit: ac:v1:custom_order:edit_submit:<panelId> (Saves edits & updates Discord panel live)
  modalHandlers.set(
    getComponentRouteKey('custom_order', 'edit_submit'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const configSummary = context.setupService.getConfigSummary(actor);

      const panelId = parsePositiveId(parsed.entityId, 'customPanelId');
      const existing = context.customOrderPanelRepo.findById(panelId);
      if (!existing || (actor.guildId && existing.guildId !== actor.guildId)) {
        throw new ValidationError(
          `Custom order panel #${panelId} not found`,
          'Panel custom tidak ditemukan.',
        );
      }

      const title = interaction.fields.getTextInputValue('panel_title').trim();
      const pricelistBody = interaction.fields.getTextInputValue('panel_pricelist').trim();
      const stockSoldRaw = interaction.fields.getTextInputValue('panel_stock_sold').trim();
      const toggleRaw = interaction.fields.getTextInputValue('panel_order_toggle').trim();
      const { stockText, soldText } = parseStockAndSoldLine(stockSoldRaw);
      const isOpen = parseOnOffToggle(toggleRaw, existing.isOpen);

      const updated = context.customOrderPanelRepo.updateState(panelId, {
        title,
        pricelistBody,
        stockText,
        soldText,
        isOpen,
      });
      if (!updated) {
        throw new ValidationError('Failed to update custom panel', 'Gagal menyimpan perubahan.');
      }

      await refreshCustomOrderPanelMessage({
        client: context.client,
        logger: context.logger,
        panel: updated,
        settings: configSummary.settings,
      });

      await safeReply(interaction, {
        embeds: [
          createSuccessEmbed(
            `Panel #${updated.id} Berhasil Diperbarui!`,
            `${GUILD_EMOJIS.report.tag} **Judul:** ${updated.title}\n${updated.isOpen ? `${GUILD_EMOJIS.approved.tag} **Tombol Order:** ON (Aktif)` : `${GUILD_EMOJIS.disapprove.tag} **Tombol Order:** OFF (Nonaktif)`}${updated.stockText ? `\n${GUILD_EMOJIS.cart.tag} **Stock:** ${updated.stockText}` : ''}${updated.soldText ? `\n${GUILD_EMOJIS.verified.tag} **Total Terjual:** ${updated.soldText}` : ''}\n\nPesan panel di channel sudah otomatis di-update.`,
          ),
        ],
        ephemeral: true,
      });
    },
  );

  // Button click: ac:v1:custom_order:open:<panelId> (Opens buyer popup form!)
  componentHandlers.set(
    getComponentRouteKey('custom_order', 'open'),
    async (interaction, parsed: ParsedCustomId, context) => {
      const actor = extractActorContext(interaction);
      const settings = actor.guildId ? settingsRepo.findByGuildId(actor.guildId) : null;
      if (settings && !settings.storeIsOpen) {
        throw new ValidationError(
          'Store is currently closed',
          'Maaf, **TOKO ACIL** sedang tutup sementara. Silakan coba lagi saat toko sudah dibuka.',
        );
      }

      const panelId = parsePositiveId(parsed.entityId, 'customPanelId');
      const panel = context.customOrderPanelRepo.findById(panelId);
      if (!panel || (actor.guildId && panel.guildId !== actor.guildId)) {
        throw new ValidationError(
          `Custom order panel #${panelId} not found`,
          'Panel order ini sudah tidak aktif. Silakan hubungi admin.',
        );
      }
      if (!panel.isOpen) {
        throw new ValidationError(
          `Custom order panel #${panelId} is currently closed`,
          `Maaf, order **${panel.title}** sedang **tidak tersedia / stok kosong** sementara. Tunggu restok ya!`,
        );
      }

      await interaction.showModal(buildCustomOrderBuyerModal(panel));
    },
  );

  // Modal submit: ac:v1:custom_order:submit:<panelId> (Creates 1 order + 1 private ticket with buyer's form answers!)
  modalHandlers.set(
    getComponentRouteKey('custom_order', 'submit'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const settings = actor.guildId ? settingsRepo.findByGuildId(actor.guildId) : null;
      if (settings && !settings.storeIsOpen) {
        throw new ValidationError(
          'Store is currently closed',
          'Maaf, **TOKO ACIL** sedang tutup sementara. Silakan coba lagi saat toko sudah dibuka.',
        );
      }

      const panelId = parsePositiveId(parsed.entityId, 'customPanelId');
      const panel = context.customOrderPanelRepo.findById(panelId);
      if (!panel || (actor.guildId && panel.guildId !== actor.guildId)) {
        throw new ValidationError(
          `Custom order panel #${panelId} not found`,
          'Panel order ini sudah tidak aktif. Silakan hubungi admin.',
        );
      }
      if (!panel.isOpen) {
        throw new ValidationError(
          `Custom order panel #${panelId} is closed`,
          `Maaf, order **${panel.title}** sedang **tidak tersedia / stok kosong** sementara.`,
        );
      }

      const qaPairs: Array<{ question: string; answer: string }> = [];
      let detectedPriceIdr = 0;
      let orderItemHint: string | null = null;

      for (let i = 0; i < panel.questions.length; i += 1) {
        const question = panel.questions[i] ?? `Pertanyaan ${i + 1}`;
        let answer: string;
        try {
          answer = interaction.fields.getTextInputValue(`q_${i}`).trim();
        } catch {
          answer = '';
        }
        if (answer.length > 0) {
          qaPairs.push({ question, answer });
          if (detectedPriceIdr === 0 && /harga|nominal|total|rp/i.test(question)) {
            detectedPriceIdr = parseOptionalIdrInput(answer);
          }
          if (!orderItemHint && /robux|order|paket|jumlah|item/i.test(question)) {
            orderItemHint = answer;
          }
        }
      }

      const cleanTitleShort =
        panel.title.replace(/\s*[—–-]\s*TOKO ACIL$/i, '').trim() || panel.title;
      const productSnapshot = orderItemHint
        ? `${cleanTitleShort} (${orderItemHint})`.slice(0, 115)
        : cleanTitleShort.slice(0, 115);

      const formDetailsSummary = qaPairs
        .map((pair) => `${pair.question}: ${pair.answer}`)
        .join(' • ')
        .slice(0, 420);

      const idempotencyKey = `custom_order:${interaction.id}:${actor.userId}`;
      const { order } = context.orderService.createCustomFormOrder(actor, {
        slugSource: panel.slug || cleanTitleShort,
        productSnapshot,
        formDetailsSummary,
        totalPriceIdr: detectedPriceIdr,
        idempotencyKey,
      });

      try {
        const ticketResult = await context.ticketService.ensureTicketForOrder(
          actor,
          order.id,
          context.ticketAdapter,
        );

        // Post a super clear dedicated Q&A summary card right inside the ticket channel
        if (ticketResult.order.ticketChannelId && qaPairs.length > 0) {
          const ch = await context.client.channels
            .fetch(ticketResult.order.ticketChannelId)
            .catch(() => null);
          if (ch && ch.type === ChannelType.GuildText) {
            await (ch as TextChannel).send({
              embeds: [
                createStoreEmbed({
                  title: `Data Pesanan Pembeli — ${ticketResult.order.orderCode}`,
                  description: qaPairs
                    .map((pair) => {
                      const q = pair.question;
                      const icon = /roblox|username/i.test(q)
                        ? GUILD_EMOJIS.roblox.tag
                        : /harga|nominal|total|rp/i.test(q)
                          ? GUILD_EMOJIS.payments.tag
                          : /robux|order|paket|jumlah/i.test(q)
                            ? /robux|rbx/i.test(q)
                              ? GUILD_EMOJIS.robux.tag
                              : GUILD_EMOJIS.cart.tag
                            : GUILD_EMOJIS.report.tag;
                      return `${icon} **${pair.question}:** ${pair.answer}`;
                    })
                    .join('\n'),
                  brandColorHex: settings?.brandColorHex,
                }),
              ],
            });
          }
        }

        if (actor.guildId) {
          await context.panelRefresher.refresh(actor.guildId, ['ORDER', 'PRICELIST']);
        }

        await safeReply(interaction, {
          embeds: [buildOrderCreatedConfirmationEmbed(ticketResult.order)],
          ephemeral: true,
        });
      } catch (error) {
        if (error instanceof AppError && error.code === 'TICKET_CREATION_FAILED') {
          await safeReply(interaction, {
            embeds: [createErrorEmbed('Ticket Gagal Dibuat Sementara', error.userMessage)],
            components: buildTicketRetryRows(order.id),
            ephemeral: true,
          });
          return;
        }
        throw error;
      }
    },
  );

  return { componentHandlers, modalHandlers };
}
