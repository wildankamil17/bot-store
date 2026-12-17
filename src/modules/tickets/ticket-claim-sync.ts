import { ChannelType, type Client, type Message, type TextChannel } from 'discord.js';
import type { Logger } from 'pino';
import type { OrderRecord } from '../../repositories/order-repository.js';
import type { SupportTicketRecord } from '../../repositories/support-ticket-repository.js';
import { buildTicketActionRows } from '../../ui/components/store-components.js';
import { buildSupportTicketCloseRows } from '../../ui/components-v2/storefront-panels.js';
import {
  createStoreEmbed,
  createSuccessEmbed,
  decorateEmbedWithBrand,
} from '../../ui/embeds/base-embed.js';
import { buildTicketWelcomeEmbed } from '../../ui/embeds/store-embeds.js';
import { GUILD_EMOJIS } from '../../utils/guild-emojis.js';
import { buildSupportTicketWelcomeEmbed } from './discord-support-adapter.js';

async function findBotControlMessage(
  channel: TextChannel,
  botUserId: string | undefined,
  prefix: string,
): Promise<Message | null> {
  try {
    const messages = await channel.messages.fetch({ limit: 25 });
    for (const msg of messages.values()) {
      if (botUserId && msg.author.id !== botUserId) {
        continue;
      }
      const hasMatchingButton = msg.components.some((row) => {
        if (!('components' in row) || !Array.isArray(row.components)) {
          return false;
        }
        return row.components.some(
          (comp) =>
            'customId' in comp &&
            typeof comp.customId === 'string' &&
            comp.customId.startsWith(prefix),
        );
      });
      if (hasMatchingButton) {
        return msg;
      }
    }
  } catch {
    return null;
  }
  return null;
}

export async function syncOrderTicketClaimUi(params: {
  client: Client;
  logger: Logger;
  order: OrderRecord;
  claimedByDiscordId: string | null;
  actorDiscordId: string;
  actorUsername?: string | null;
  action: 'CLAIM' | 'TAKEOVER' | 'UNCLAIM';
  previousClaimedBy: string | null;
  brandColorHex: string | null;
  controlMessage?: Message | null;
}): Promise<void> {
  const channelId = params.order.ticketChannelId;
  if (!channelId) {
    return;
  }

  const fetched = await params.client.channels.fetch(channelId).catch(() => null);
  if (!fetched || fetched.type !== ChannelType.GuildText) {
    return;
  }
  const textChannel = fetched as TextChannel;

  // 1. Update welcome control message embed + buttons in-place
  const targetMessage =
    params.controlMessage ??
    (await findBotControlMessage(textChannel, params.client.user?.id, 'ac:v1:ticket:'));

  if (targetMessage && targetMessage.editable) {
    try {
      const welcomeEmbed = buildTicketWelcomeEmbed(params.order, params.brandColorHex, {
        claimedByDiscordId: params.claimedByDiscordId,
      });
      const files = decorateEmbedWithBrand(welcomeEmbed, { logo: true, banner: 'main' });
      await targetMessage.edit({
        embeds: [welcomeEmbed],
        files,
        attachments: [],
        components: buildTicketActionRows(params.order.id, {
          claimedByDiscordId: params.claimedByDiscordId,
        }),
      });
    } catch (error) {
      params.logger.warn(
        { err: error, orderCode: params.order.orderCode, channelId },
        'Failed to edit order ticket control message after claim update',
      );
    }
  }

  // 2. Update channel topic (best effort, ignores Discord topic rate limits)
  try {
    const baseTopic = `TOKO ACIL Order ${params.order.orderCode}`;
    const staffLabel = params.actorUsername?.trim() || params.actorDiscordId;
    const nextTopic = params.claimedByDiscordId
      ? `${baseTopic} | Ditangani: @${staffLabel}`
      : baseTopic;
    await textChannel.setTopic(nextTopic.slice(0, 1024));
  } catch (error) {
    params.logger.debug(
      { err: error, channelId },
      'Skipped order ticket channel topic update (rate limited or missing permission)',
    );
  }

  // 3. Post crisp live notice in the ticket channel
  try {
    if (params.action === 'CLAIM') {
      await textChannel.send({
        embeds: [
          createSuccessEmbed(
            'Ticket Di-claim Staff',
            `${GUILD_EMOJIS.shield.tag} Ticket order \`${params.order.orderCode}\` sekarang ditangani oleh <@${params.actorDiscordId}>. Mohon tunggu responnya ya!`,
          ),
        ],
      });
    } else if (params.action === 'TAKEOVER') {
      await textChannel.send({
        embeds: [
          createStoreEmbed({
            title: 'Penanggung Jawab Ticket Diambil Alih',
            description: `${GUILD_EMOJIS.shield.tag} Penanganan ticket \`${params.order.orderCode}\` diambil alih oleh <@${params.actorDiscordId}>${
              params.previousClaimedBy ? ` (sebelumnya <@${params.previousClaimedBy}>)` : ''
            }.`,
            brandColorHex: params.brandColorHex,
          }),
        ],
      });
    } else {
      await textChannel.send({
        embeds: [
          createStoreEmbed({
            title: 'Klaim Ticket Dilepas',
            description: `${GUILD_EMOJIS.refresh.tag} Klaim ticket \`${params.order.orderCode}\` dilepas oleh <@${params.actorDiscordId}>. Ticket kini kembali terbuka untuk di-claim staff lain.`,
            brandColorHex: params.brandColorHex,
          }),
        ],
      });
    }
  } catch (error) {
    params.logger.warn(
      { err: error, channelId },
      'Failed to send claim notice in order ticket channel',
    );
  }
}

export async function syncSupportTicketClaimUi(params: {
  client: Client;
  logger: Logger;
  ticket: SupportTicketRecord;
  claimedByDiscordId: string | null;
  actorDiscordId: string;
  actorUsername?: string | null;
  action: 'CLAIM' | 'TAKEOVER' | 'UNCLAIM';
  previousClaimedBy: string | null;
  brandColorHex: string | null;
  controlMessage?: Message | null;
}): Promise<void> {
  const channelId = params.ticket.channelId;
  const fetched = await params.client.channels.fetch(channelId).catch(() => null);
  if (!fetched || fetched.type !== ChannelType.GuildText) {
    return;
  }
  const textChannel = fetched as TextChannel;

  // 1. Update support welcome control message embed + buttons in-place
  const targetMessage =
    params.controlMessage ??
    (await findBotControlMessage(textChannel, params.client.user?.id, 'ac:v1:support:'));

  if (targetMessage && targetMessage.editable) {
    try {
      await targetMessage.edit({
        embeds: [
          buildSupportTicketWelcomeEmbed({
            ticketCode: params.ticket.ticketCode,
            customerDiscordId: params.ticket.customerDiscordId,
            topic: params.ticket.topic,
            brandColorHex: params.brandColorHex,
            claimedByDiscordId: params.claimedByDiscordId,
          }),
        ],
        components: buildSupportTicketCloseRows(params.ticket.id, {
          claimedByDiscordId: params.claimedByDiscordId,
        }),
      });
    } catch (error) {
      params.logger.warn(
        { err: error, ticketCode: params.ticket.ticketCode, channelId },
        'Failed to edit support ticket control message after claim update',
      );
    }
  }

  // 2. Update channel topic (best effort)
  try {
    const baseTopic = `TOKO ACIL Support ${params.ticket.ticketCode}`;
    const staffLabel = params.actorUsername?.trim() || params.actorDiscordId;
    const nextTopic = params.claimedByDiscordId
      ? `${baseTopic} | Ditangani: @${staffLabel}`
      : baseTopic;
    await textChannel.setTopic(nextTopic.slice(0, 1024));
  } catch (error) {
    params.logger.debug(
      { err: error, channelId },
      'Skipped support ticket channel topic update (rate limited or missing permission)',
    );
  }

  // 3. Post live notice in the support channel
  try {
    if (params.action === 'CLAIM') {
      await textChannel.send({
        embeds: [
          createSuccessEmbed(
            'Ticket Support Di-claim Staff',
            `${GUILD_EMOJIS.shield.tag} Ticket support \`${params.ticket.ticketCode}\` sekarang ditangani oleh <@${params.actorDiscordId}>.`,
          ),
        ],
      });
    } else if (params.action === 'TAKEOVER') {
      await textChannel.send({
        embeds: [
          createStoreEmbed({
            title: 'Penanggung Jawab Ticket Diambil Alih',
            description: `${GUILD_EMOJIS.shield.tag} Penanganan ticket support \`${params.ticket.ticketCode}\` diambil alih oleh <@${params.actorDiscordId}>${
              params.previousClaimedBy ? ` (sebelumnya <@${params.previousClaimedBy}>)` : ''
            }.`,
            brandColorHex: params.brandColorHex,
          }),
        ],
      });
    } else {
      await textChannel.send({
        embeds: [
          createStoreEmbed({
            title: 'Klaim Ticket Dilepas',
            description: `${GUILD_EMOJIS.refresh.tag} Klaim ticket support \`${params.ticket.ticketCode}\` dilepas oleh <@${params.actorDiscordId}>. Ticket kini kembali terbuka untuk di-claim staff lain.`,
            brandColorHex: params.brandColorHex,
          }),
        ],
      });
    }
  } catch (error) {
    params.logger.warn(
      { err: error, channelId },
      'Failed to send claim notice in support ticket channel',
    );
  }
}
