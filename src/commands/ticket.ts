import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { extractActorContext, safeReply } from '../interactions/reply.js';
import { getOrderStatusLabel } from '../modules/orders/order-state-machine.js';
import {
  syncOrderTicketClaimUi,
  syncSupportTicketClaimUi,
} from '../modules/tickets/ticket-claim-sync.js';
import type { GuildSettingsRepository } from '../repositories/guild-settings-repository.js';
import { createStoreEmbed, createSuccessEmbed } from '../ui/embeds/base-embed.js';
import { ValidationError } from '../utils/errors.js';
import { STORE_BRAND, formatIdr } from '../utils/format.js';
import { GUILD_EMOJIS } from '../utils/guild-emojis.js';
import type { SlashCommand } from './types.js';

function formatElapsedCompact(isoUtc: string): string {
  const diffMs = Math.max(0, Date.now() - Date.parse(isoUtc));
  if (!Number.isFinite(diffMs)) {
    return '-';
  }
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 60) {
    return `${Math.max(1, mins)}m`;
  }
  const hours = Math.floor(mins / 60);
  if (hours < 24) {
    const remMins = mins % 60;
    return remMins > 0 ? `${hours}j ${remMins}m` : `${hours}j`;
  }
  const days = Math.floor(hours / 24);
  return `${days}h`;
}

export function createTicketCommand(settingsRepo: GuildSettingsRepository): SlashCommand {
  return {
    data: new SlashCommandBuilder()
      .setName('ticket')
      .setDescription('Claim ticket, lepas klaim, cek antrean, dan rekap penanganan staff')
      .addSubcommand((sub) =>
        sub
          .setName('claim')
          .setDescription('Claim (atau ambil alih) ticket Order / Support di channel ini'),
      )
      .addSubcommand((sub) =>
        sub.setName('unclaim').setDescription('Lepas klaim ticket Order / Support di channel ini'),
      )
      .addSubcommand((sub) =>
        sub
          .setName('antrean')
          .setDescription('Lihat daftar ticket Order & Support aktif (belum & sudah di-claim)'),
      )
      .addSubcommand((sub) =>
        sub
          .setName('rekap')
          .setDescription('Lihat rekap jumlah ticket yang di-claim per staff')
          .addIntegerOption((opt) =>
            opt
              .setName('hari')
              .setDescription('Filter rentang hari terakhir (1-365, kosongkan untuk seluruh waktu)')
              .setMinValue(1)
              .setMaxValue(365)
              .setRequired(false),
          ),
      ),

    async execute(interaction, context) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const actor = extractActorContext(interaction);
      const subcommand = interaction.options.getSubcommand(true);
      const settings = actor.guildId ? settingsRepo.findByGuildId(actor.guildId) : null;

      if (subcommand === 'claim') {
        const orderMatch = context.ticketService.findOpenOrderTicketByChannelId(
          actor,
          interaction.channelId,
        );
        if (orderMatch) {
          const result = context.ticketService.claimOrderTicket(actor, orderMatch.order.id);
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
          return;
        }

        const supportMatch = context.supportTicketService.findOpenSupportTicketByChannelId(
          actor,
          interaction.channelId,
        );
        if (supportMatch) {
          const result = context.supportTicketService.claimSupportTicket(actor, supportMatch.id);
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
          return;
        }

        throw new ValidationError(
          `Channel ${interaction.channelId} is not an open order or support ticket`,
          'Channel ini bukan ticket Order atau Support yang sedang **OPEN**. Jalankan perintah ini di dalam channel ticket.',
        );
      }

      if (subcommand === 'unclaim') {
        const orderMatch = context.ticketService.findOpenOrderTicketByChannelId(
          actor,
          interaction.channelId,
        );
        if (orderMatch) {
          const result = context.ticketService.unclaimOrderTicket(actor, orderMatch.order.id);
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
          });

          await safeReply(interaction, {
            embeds: [
              createSuccessEmbed(
                'Klaim Ticket Dilepas',
                `${GUILD_EMOJIS.refresh.tag} Klaim ticket order \`${result.order.orderCode}\` sudah dilepas dan bisa diambil staff lain.`,
              ),
            ],
            ephemeral: true,
          });
          return;
        }

        const supportMatch = context.supportTicketService.findOpenSupportTicketByChannelId(
          actor,
          interaction.channelId,
        );
        if (supportMatch) {
          const result = context.supportTicketService.unclaimSupportTicket(actor, supportMatch.id);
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
          });

          await safeReply(interaction, {
            embeds: [
              createSuccessEmbed(
                'Klaim Ticket Support Dilepas',
                `${GUILD_EMOJIS.refresh.tag} Klaim ticket support \`${result.ticket.ticketCode}\` sudah dilepas dan bisa diambil staff lain.`,
              ),
            ],
            ephemeral: true,
          });
          return;
        }

        throw new ValidationError(
          `Channel ${interaction.channelId} is not an open order or support ticket`,
          'Channel ini bukan ticket Order atau Support yang sedang **OPEN**. Jalankan perintah ini di dalam channel ticket.',
        );
      }

      if (subcommand === 'antrean') {
        const orderQueue = context.ticketService.listOpenOrderTicketQueue(actor, 25);
        const supportQueue = context.supportTicketService.listOpenSupportTicketQueue(actor, 25);

        const unclaimedOrders = orderQueue.items.filter((item) => !item.claimedBy);
        const claimedOrders = orderQueue.items.filter((item) => item.claimedBy !== null);
        const unclaimedSupport = supportQueue.filter((item) => !item.claimedBy);
        const claimedSupport = supportQueue.filter((item) => item.claimedBy !== null);

        const scopeNote = orderQueue.includeAuto
          ? 'Menampilkan semua ticket aktif (AUTO, MANUAL, dan Support).'
          : 'Menampilkan ticket order MANUAL dan Support (ticket AUTO khusus Admin/Owner).';

        const embed = createStoreEmbed({
          title: `${STORE_BRAND.name} - Antrean Ticket Aktif`,
          description: [
            scopeNote,
            `${GUILD_EMOJIS.alert.tag} **Belum Di-claim:** **${unclaimedOrders.length + unclaimedSupport.length}** ticket (${unclaimedOrders.length} order, ${unclaimedSupport.length} support)`,
            `${GUILD_EMOJIS.shield.tag} **Sedang Ditangani:** **${claimedOrders.length + claimedSupport.length}** ticket (${claimedOrders.length} order, ${claimedSupport.length} support)`,
          ].join('\n'),
          brandColorHex: settings?.brandColorHex,
        });

        const unclaimedLines: string[] = [];
        for (const item of unclaimedOrders.slice(0, 8)) {
          const ch = item.channelId ? `<#${item.channelId}>` : `\`${item.orderCode}\``;
          const modeTag = item.deliveryMode === 'AUTO' ? '[AUTO]' : '[MANUAL]';
          unclaimedLines.push(
            `• ${ch} ${modeTag} **${item.productSnapshot}** (${formatIdr(item.totalPrice)}) - ${getOrderStatusLabel(item.orderStatus)} • ${formatElapsedCompact(item.openedAt)}`,
          );
        }
        for (const item of unclaimedSupport.slice(0, 6)) {
          unclaimedLines.push(
            `• <#${item.channelId}> [SUPPORT] ${item.topic.slice(0, 60)} • ${formatElapsedCompact(item.openedAt)}`,
          );
        }

        const claimedLines: string[] = [];
        for (const item of claimedOrders.slice(0, 8)) {
          const ch = item.channelId ? `<#${item.channelId}>` : `\`${item.orderCode}\``;
          const modeTag = item.deliveryMode === 'AUTO' ? '[AUTO]' : '[MANUAL]';
          claimedLines.push(
            `• ${ch} ${modeTag} **${item.productSnapshot}** - <@${item.claimedBy}> (${formatElapsedCompact(item.claimedAt ?? item.openedAt)})`,
          );
        }
        for (const item of claimedSupport.slice(0, 6)) {
          claimedLines.push(
            `• <#${item.channelId}> [SUPPORT] ${item.topic.slice(0, 50)} - <@${item.claimedBy}> (${formatElapsedCompact(item.claimedAt ?? item.openedAt)})`,
          );
        }

        embed.addFields(
          {
            name: `Menunggu Di-claim (${unclaimedOrders.length + unclaimedSupport.length})`,
            value:
              unclaimedLines.length > 0
                ? unclaimedLines.join('\n').slice(0, 1024)
                : 'Semua ticket aktif sudah ada penanggung jawabnya.',
            inline: false,
          },
          {
            name: `Sedang Ditangani (${claimedOrders.length + claimedSupport.length})`,
            value:
              claimedLines.length > 0
                ? claimedLines.join('\n').slice(0, 1024)
                : 'Belum ada ticket aktif yang di-claim.',
            inline: false,
          },
        );

        await safeReply(interaction, { embeds: [embed], ephemeral: true });
        return;
      }

      if (subcommand === 'rekap') {
        const days = interaction.options.getInteger('hari', false) ?? undefined;
        const orderStats = context.ticketService.listOrderTicketClaimStats(actor, days);
        const supportStats = context.supportTicketService.listSupportTicketClaimStats(actor, days);

        const merged = new Map<
          string,
          {
            orderClaimed: number;
            orderClosed: number;
            supportClaimed: number;
            supportClosed: number;
          }
        >();

        for (const row of orderStats) {
          const curr = merged.get(row.staffDiscordId) ?? {
            orderClaimed: 0,
            orderClosed: 0,
            supportClaimed: 0,
            supportClosed: 0,
          };
          curr.orderClaimed += row.totalClaimed;
          curr.orderClosed += row.closedCount;
          merged.set(row.staffDiscordId, curr);
        }
        for (const row of supportStats) {
          const curr = merged.get(row.staffDiscordId) ?? {
            orderClaimed: 0,
            orderClosed: 0,
            supportClaimed: 0,
            supportClosed: 0,
          };
          curr.supportClaimed += row.totalClaimed;
          curr.supportClosed += row.closedCount;
          merged.set(row.staffDiscordId, curr);
        }

        const ranked = [...merged.entries()].sort((a, b) => {
          const totalA = a[1].orderClaimed + a[1].supportClaimed;
          const totalB = b[1].orderClaimed + b[1].supportClaimed;
          if (totalB !== totalA) return totalB - totalA;
          return b[1].orderClosed + b[1].supportClosed - (a[1].orderClosed + a[1].supportClosed);
        });

        const periodLabel = days ? `${days} hari terakhir` : 'Seluruh waktu';
        const lines =
          ranked.length === 0
            ? ['_Belum ada data claim ticket pada periode ini._']
            : ranked.slice(0, 15).map(([staffId, stat], idx) => {
                const total = stat.orderClaimed + stat.supportClaimed;
                const done = stat.orderClosed + stat.supportClosed;
                return `**#${idx + 1}** <@${staffId}> - **${total}** ticket (${stat.orderClaimed} order, ${stat.supportClaimed} support • **${done}** selesai)`;
              });

        const embed = createStoreEmbed({
          title: `${STORE_BRAND.name} - Rekap Claim Ticket (${periodLabel})`,
          description: lines.join('\n').slice(0, 4000),
          brandColorHex: settings?.brandColorHex,
        });

        await safeReply(interaction, { embeds: [embed], ephemeral: true });
      }
    },
  };
}
