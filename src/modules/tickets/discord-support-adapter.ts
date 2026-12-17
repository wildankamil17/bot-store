import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  type Client,
  type TextChannel,
} from 'discord.js';
import { buildCustomId } from '../../interactions/custom-id.js';
import type {
  CloseSupportChannelParams,
  CreateSupportChannelParams,
  SupportTicketChannelAdapter,
} from '../../services/support-ticket-service.js';
import { buildSupportTicketCloseRows } from '../../ui/components-v2/storefront-panels.js';
import { createStoreEmbed } from '../../ui/embeds/base-embed.js';
import { STORE_BRAND } from '../../utils/format.js';
import { GUILD_EMOJIS } from '../../utils/guild-emojis.js';
import { buildTicketPermissionOverwrites } from './discord-ticket-adapter.js';

export function buildSupportTicketWelcomeEmbed(params: {
  ticketCode: string;
  customerDiscordId: string;
  topic: string;
  brandColorHex: string | null;
  claimedByDiscordId?: string | null;
}) {
  return createStoreEmbed({
    title: `${STORE_BRAND.name} - Ticket Support ${params.ticketCode}`,
    description: [
      `Halo <@${params.customerDiscordId}>, terima kasih telah menghubungi support **${STORE_BRAND.name}**.`,
      '',
      `${GUILD_EMOJIS.report.tag} **Topik:** ${params.topic}`,
      `${GUILD_EMOJIS.shield.tag} **Ditangani Oleh:** ${
        params.claimedByDiscordId ? `<@${params.claimedByDiscordId}>` : '_Belum di-claim staff_'
      }`,
      `${GUILD_EMOJIS.ticket.tag} Jelaskan kendala atau kirim screenshot bukti pendukung langsung di channel ini.`,
      `${GUILD_EMOJIS.warning.tag} Jangan pernah mengirim password akun atau cookie \`.ROBLOSECURITY\` di channel ini.`,
    ].join('\n'),
    brandColorHex: params.brandColorHex,
  });
}

export class DiscordSupportTicketAdapter implements SupportTicketChannelAdapter {
  private readonly client: Client;

  public constructor(client: Client) {
    this.client = client;
  }

  public async createSupportChannel(
    params: CreateSupportChannelParams,
  ): Promise<{ channelId: string }> {
    const guild = await this.client.guilds.fetch(params.guildId);
    const botUserId = this.client.user?.id;
    if (!botUserId) {
      throw new Error('Discord client user is not initialized');
    }

    const permissionOverwrites = buildTicketPermissionOverwrites({
      guildId: params.guildId,
      botUserId,
      customerDiscordId: params.customerDiscordId,
      staffRoleId: params.staffRoleId,
      adminRoleId: params.adminRoleId,
    });

    const channel = await guild.channels.create({
      name: params.channelName,
      type: ChannelType.GuildText,
      parent: params.categoryId,
      topic: `TOKO ACIL Support ${params.ticketCode}`,
      permissionOverwrites,
    });

    return { channelId: channel.id };
  }

  public async postCloseControls(
    guildId: string,
    channelId: string,
    supportTicketId: number,
    ticketCode: string,
    customerDiscordId: string,
    staffRoleId: string,
    topic: string,
    brandColorHex: string | null,
  ): Promise<void> {
    const guild = await this.client.guilds.fetch(guildId);
    const fetched = await guild.channels.fetch(channelId).catch(() => null);
    if (!fetched || fetched.type !== ChannelType.GuildText) {
      return;
    }

    const textChannel = fetched as TextChannel;
    await textChannel.send({
      content: `<@${customerDiscordId}> <@&${staffRoleId}>`,
      embeds: [
        buildSupportTicketWelcomeEmbed({
          ticketCode,
          customerDiscordId,
          topic,
          brandColorHex,
        }),
      ],
      components: buildSupportTicketCloseRows(supportTicketId),
    });
  }

  public async lockSupportChannel(params: CloseSupportChannelParams): Promise<void> {
    const guild = await this.client.guilds.fetch(params.guildId);
    const fetched = await guild.channels.fetch(params.channelId).catch(() => null);
    if (!fetched || fetched.type !== ChannelType.GuildText) {
      return;
    }

    const textChannel = fetched as TextChannel;
    await textChannel.permissionOverwrites.edit(params.customerDiscordId, {
      SendMessages: false,
      AddReactions: false,
    });

    const deleteRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(
          buildCustomId({
            domain: 'support',
            action: 'delete',
            entityId: String(params.supportTicketId),
          }),
        )
        .setLabel('Hapus Channel Support (Staff)')
        .setStyle(ButtonStyle.Danger),
    );

    await textChannel.send({
      embeds: [
        createStoreEmbed({
          title: `Ticket Support ${params.ticketCode} Ditutup`,
          description: `Ticket support ini telah ditutup oleh <@${params.closedByDiscordId}>. Terima kasih telah menghubungi ${STORE_BRAND.name}.\n\nStaff/Admin dapat menekan tombol di bawah untuk menyimpan ringkasan ke channel log dan menghapus channel ini.`,
        }),
      ],
      components: [deleteRow],
    });
  }
}
