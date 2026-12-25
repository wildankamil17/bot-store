import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
} from 'discord.js';
import type { ComponentInteractionHandler } from '../router.js';
import { extractActorContext, safeReply } from '../reply.js';
import { buildCustomId } from '../custom-id.js';
import type { GuildSettingsRepository } from '../../repositories/guild-settings-repository.js';
import type { PermissionService } from '../../services/permission-service.js';
import { createErrorEmbed, createSuccessEmbed } from '../../ui/embeds/base-embed.js';
import { STORE_BRAND } from '../../utils/format.js';

export function createWebsiteBridgeHandlers(
  settingsRepo: GuildSettingsRepository,
  permissionService: PermissionService,
): Map<string, ComponentInteractionHandler> {
  const handlers = new Map<string, ComponentInteractionHandler>();

  const handleAction = (
    bridgeAction: 'APPROVE_PAID' | 'MARK_COMPLETED' | 'REJECT_PAYMENT',
  ): ComponentInteractionHandler => {
    return async (interaction, parsedId, context) => {
      if (!interaction.isButton()) return;
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const actor = extractActorContext(interaction);
      const settings = actor.guildId ? settingsRepo.findByGuildId(actor.guildId) : null;

      // Enforce ADMIN or OWNER role strictly (preserves Partner/STAFF isolation)
      permissionService.assertAccess(actor, 'ADMIN', settings);

      const orderId = parsedId.entityId?.trim().toUpperCase();
      if (!orderId || !/^ACIL-\d{8}-[A-Z0-9]{6}$/.test(orderId)) {
        await safeReply(interaction, {
          embeds: [createErrorEmbed('Order ID Tidak Valid', 'Format Order ID website tidak dikenali.')],
          ephemeral: true,
        });
        return;
      }

      if (!context.websiteBridge?.client) {
        await safeReply(interaction, {
          embeds: [
            createErrorEmbed(
              'Website Bridge Nonaktif',
              'Konfigurasi `WEBSITE_BRIDGE_URL` dan `WEBSITE_BRIDGE_SECRET` belum aktif di bot.',
            ),
          ],
          ephemeral: true,
        });
        return;
      }

      const result = await context.websiteBridge.client.performOrderAction(orderId, {
        action: bridgeAction,
        discordActorId: interaction.user.id,
        discordActorTag: interaction.user.username,
      });

      const isTerminal = result.status === 'Completed' || result.status === 'Failed';
      const statusBadge =
        result.status === 'Completed'
          ? 'SELESAI (COMPLETED)'
          : result.status === 'Paid'
            ? 'TERVERIFIKASI (PAID)'
            : 'DITOLAK (FAILED)';

      const updatedEmbed = EmbedBuilder.from(interaction.message.embeds[0] ?? new EmbedBuilder())
        .setColor(
          result.status === 'Completed'
            ? 0x15803d
            : result.status === 'Paid'
              ? 0xa5e34a
              : 0xb91c1c,
        )
        .addFields({
          name: `Status Bridge: ${statusBadge}`,
          value:
            result.autoDispensedCount > 0
              ? `Diproses oleh <@${interaction.user.id}> · **${result.autoDispensedCount} kode otomatis dirilis ke pembeli** (\`${result.autoDispensedMasked.join(', ')}\`).`
              : result.autoDispenseShortage !== null
                ? `Diproses oleh <@${interaction.user.id}> · **Stok Brankas Kode kurang** (tersedia ${result.autoDispenseShortage}). Silakan isi stok di \`/admin\`.`
                : `Diproses oleh <@${interaction.user.id}> -> status website sekarang **${result.status}**.`,
          inline: false,
        })
        .setFooter({ text: `${STORE_BRAND.name} Website Bridge` });

      const nextRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(buildCustomId({ domain: 'webord', action: 'approve', entityId: orderId }))
          .setLabel(result.status === 'Paid' ? 'Sudah Paid' : 'Verifikasi Paid')
          .setStyle(ButtonStyle.Success)
          .setDisabled(isTerminal || result.status === 'Paid'),
        new ButtonBuilder()
          .setCustomId(buildCustomId({ domain: 'webord', action: 'complete', entityId: orderId }))
          .setLabel(result.status === 'Completed' ? 'Completed' : 'Tandai Completed')
          .setStyle(ButtonStyle.Primary)
          .setDisabled(isTerminal),
        new ButtonBuilder()
          .setCustomId(buildCustomId({ domain: 'webord', action: 'reject', entityId: orderId }))
          .setLabel('Tolak Bukti')
          .setStyle(ButtonStyle.Danger)
          .setDisabled(isTerminal),
      );

      await interaction.message
        .edit({
          embeds: [updatedEmbed],
          components: [nextRow],
        })
        .catch(() => undefined);

      const summaryText =
        result.autoDispensedCount > 0
          ? `Order **${orderId}** berhasil diverifikasi! **${result.autoDispensedCount} kode** langsung dirilis otomatis ke halaman Cek Pesanan pembeli (status **Completed**).`
          : result.autoDispenseShortage !== null
            ? `Order **${orderId}** ditandai **Paid**, namun stok Brankas Kode website baru tersedia **${result.autoDispenseShortage}**. Segera isi stok di \`https://tokoacil.web.id/admin\`.`
            : `Order **${orderId}** berhasil diperbarui dari **${result.prevStatus}** menjadi **${result.status}** di website.`;

      await safeReply(interaction, {
        embeds: [createSuccessEmbed('Aksi Website Berhasil', summaryText)],
        ephemeral: true,
      });
    };
  };

  handlers.set('webord:approve', handleAction('APPROVE_PAID'));
  handlers.set('webord:complete', handleAction('MARK_COMPLETED'));
  handlers.set('webord:reject', handleAction('REJECT_PAYMENT'));

  return handlers;
}
