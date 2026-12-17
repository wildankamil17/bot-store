import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  type MessageComponentInteraction,
} from 'discord.js';
import {
  buildOfficialReceiptCard,
  sendBuyerReceiptDm,
} from '../../modules/orders/receipt-and-feed.js';
import {
  buildCustomerOrderDetailCard,
  buildCustomerProfileCard,
  buildCustomerRestockManageCard,
} from '../../ui/components-v2/customer-profile-panels.js';
import type { ComponentsV2Payload } from '../../ui/components-v2/storefront-panels.js';
import { createStoreEmbed, createSuccessEmbed } from '../../ui/embeds/base-embed.js';
import { ValidationError } from '../../utils/errors.js';
import { GUILD_EMOJIS } from '../../utils/guild-emojis.js';
import { buildCustomId, getComponentRouteKey, type ParsedCustomId } from '../custom-id.js';
import { extractActorContext, safeReply, safeReplyComponentsV2 } from '../reply.js';
import type { ComponentInteractionHandler } from '../router.js';

function parsePositiveId(raw: string | undefined, label: string): number {
  if (!raw || !/^\d+$/.test(raw)) {
    throw new ValidationError(
      `Invalid integer entity segment for ${label}: ${raw ?? 'empty'}`,
      'Komponen interaksi tidak valid. Silakan muat ulang profil Anda.',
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

async function renderEphemeralOrUpdateV2(
  interaction: MessageComponentInteraction,
  payload: ComponentsV2Payload,
  preferInPlaceUpdate: boolean,
): Promise<void> {
  const canUpdateInPlace =
    preferInPlaceUpdate &&
    interaction.message.flags.has(MessageFlags.Ephemeral) &&
    interaction.message.flags.has(MessageFlags.IsComponentsV2);

  if (canUpdateInPlace) {
    if (!interaction.deferred && !interaction.replied) {
      await interaction.deferUpdate();
    }
    await interaction.editReply({
      flags: MessageFlags.IsComponentsV2,
      components: payload.components,
      files: payload.files,
      attachments: [],
    });
    return;
  }

  if (!interaction.deferred && !interaction.replied) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  }
  await safeReplyComponentsV2(interaction, payload, { ephemeral: true });
}

export function createCustomerProfileHandlers(): Map<string, ComponentInteractionHandler> {
  const componentHandlers = new Map<string, ComponentInteractionHandler>();

  // ac:v1:profile:open (from public storefront panels -> always opens a fresh ephemeral profile card)
  componentHandlers.set(
    getComponentRouteKey('profile', 'open'),
    async (interaction, _parsed, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const profile = context.customerProfileService.getCustomerProfile(actor);
      const payload = buildCustomerProfileCard({
        profile,
        displayName: interaction.user.displayName || interaction.user.username,
        avatarUrl: interaction.user.displayAvatarURL({ extension: 'png', size: 128 }),
      });

      await safeReplyComponentsV2(interaction, payload, { ephemeral: true });
    },
  );

  // ac:v1:profile:refresh (from inside ephemeral profile / order detail / restock card)
  componentHandlers.set(
    getComponentRouteKey('profile', 'refresh'),
    async (interaction, _parsed, context) => {
      const actor = extractActorContext(interaction);
      const profile = context.customerProfileService.getCustomerProfile(actor);
      const payload = buildCustomerProfileCard({
        profile,
        displayName: interaction.user.displayName || interaction.user.username,
        avatarUrl: interaction.user.displayAvatarURL({ extension: 'png', size: 128 }),
      });

      await renderEphemeralOrUpdateV2(interaction, payload, true);
    },
  );

  // ac:v1:profile:select_order (StringSelectMenu -> shows owned order detail & recovery actions)
  componentHandlers.set(
    getComponentRouteKey('profile', 'select_order'),
    async (interaction, _parsed, context) => {
      if (!interaction.isStringSelectMenu() || !interaction.values[0]) {
        throw new ValidationError(
          'Expected StringSelectMenu for profile order selection',
          'Silakan pilih pesanan dari menu dropdown terlebih dahulu.',
        );
      }

      const actor = extractActorContext(interaction);
      const orderId = parsePositiveId(interaction.values[0], 'orderId');
      const view = context.customerProfileService.getOwnedOrderDetail(actor, orderId);
      const payload = buildCustomerOrderDetailCard({ view });

      await renderEphemeralOrUpdateV2(interaction, payload, true);
    },
  );

  // ac:v1:profile:view_receipt:<orderId> (ephemeral official receipt card for buyer's own delivered/completed order)
  componentHandlers.set(
    getComponentRouteKey('profile', 'view_receipt'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const orderId = parsePositiveId(parsed.entityId, 'orderId');

      const view = context.customerProfileService.getOwnedOrderDetail(actor, orderId);
      if (!view.canViewReceipt) {
        throw new ValidationError(
          `Order ${view.order.orderCode} is not eligible for receipt view (status=${view.order.status})`,
          'Struk resmi baru tersedia setelah pesanan berstatus **Terkirim** atau **Selesai**.',
        );
      }

      context.customerProfileService.recordReceiptAccess(actor, view.order, 'EPHEMERAL');
      const receipt = buildOfficialReceiptCard({
        order: view.order,
        settings: view.settings,
        deliveredAtIso: view.deliveredAtIso ?? view.order.updatedAt,
        deliveryReference: view.deliveryReference,
      });

      await safeReplyComponentsV2(interaction, receipt, { ephemeral: true });
    },
  );

  // ac:v1:profile:resend_receipt:<orderId> (resends official receipt to buyer DM for MANUAL delivered/completed orders)
  componentHandlers.set(
    getComponentRouteKey('profile', 'resend_receipt'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const orderId = parsePositiveId(parsed.entityId, 'orderId');

      const view = context.customerProfileService.getOwnedOrderDetail(actor, orderId);
      if (!view.canViewReceipt) {
        throw new ValidationError(
          `Order ${view.order.orderCode} is not eligible for receipt resend (status=${view.order.status})`,
          'Struk resmi baru tersedia setelah pesanan berstatus **Terkirim** atau **Selesai**.',
        );
      }

      context.customerProfileService.recordReceiptAccess(actor, view.order, 'DM');
      const dmSent = await sendBuyerReceiptDm({
        client: context.client,
        logger: context.logger,
        settings: view.settings,
        order: view.order,
        deliveryReference: view.deliveryReference,
      });

      if (dmSent) {
        await safeReply(interaction, {
          embeds: [
            createSuccessEmbed(
              `Struk Terkirim ke DM - ${view.order.orderCode}`,
              `${GUILD_EMOJIS.approved.tag} Struk resmi pesanan kamu sudah dikirim ulang ke **DM**. Cek pesan dari bot **TOKO ACIL** ya!`,
            ),
          ],
          ephemeral: true,
        });
        return;
      }

      const fallbackRows = [
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(
              buildCustomId({
                domain: 'profile',
                action: 'view_receipt',
                entityId: String(view.order.id),
              }),
            )
            .setLabel('Lihat Struk (Privat)')
            .setEmoji(GUILD_EMOJIS.report.button)
            .setStyle(ButtonStyle.Secondary),
        ),
      ];

      await safeReply(interaction, {
        embeds: [
          createStoreEmbed({
            title: `DM Masih Tertutup - ${view.order.orderCode}`,
            description: [
              `${GUILD_EMOJIS.warning.tag} Bot tidak bisa mengirim DM karena izin Direct Messages dari server ini sedang tertutup.`,
              '',
              `${GUILD_EMOJIS.arrowGreen.tag} Klik **Lihat Struk (Privat)** di bawah untuk menampilkan struk resmi langsung di sini.`,
            ].join('\n'),
          }),
        ],
        components: fallbackRows,
        ephemeral: true,
      });
    },
  );

  // ac:v1:profile:restock_manage (opens active restock subscription management view)
  componentHandlers.set(
    getComponentRouteKey('profile', 'restock_manage'),
    async (interaction, _parsed, context) => {
      const actor = extractActorContext(interaction);
      const profile = context.customerProfileService.getCustomerProfile(actor);
      const payload = buildCustomerRestockManageCard({ profile });

      await renderEphemeralOrUpdateV2(interaction, payload, true);
    },
  );

  // ac:v1:profile:restock_cancel (cancels selected active restock subscription)
  componentHandlers.set(
    getComponentRouteKey('profile', 'restock_cancel'),
    async (interaction, _parsed, context) => {
      if (!interaction.isStringSelectMenu() || !interaction.values[0]) {
        throw new ValidationError(
          'Expected StringSelectMenu for restock cancellation',
          'Silakan pilih notifikasi restock yang ingin dibatalkan.',
        );
      }

      const actor = extractActorContext(interaction);
      const subscriptionId = parsePositiveId(interaction.values[0], 'subscriptionId');
      const removed = context.customerProfileService.cancelRestockSubscription(
        actor,
        subscriptionId,
      );

      const updatedProfile = context.customerProfileService.getCustomerProfile(actor);
      const payload = buildCustomerRestockManageCard({
        profile: updatedProfile,
        noticeText: removed
          ? 'Notifikasi restock yang dipilih berhasil dibatalkan.'
          : 'Notifikasi restock tersebut sudah tidak aktif.',
      });

      await renderEphemeralOrUpdateV2(interaction, payload, true);
    },
  );

  return componentHandlers;
}
