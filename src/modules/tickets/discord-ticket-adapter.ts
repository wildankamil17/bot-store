import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  PermissionsBitField,
  type Client,
  type OverwriteResolvable,
  type TextChannel,
} from 'discord.js';
import { buildCustomId } from '../../interactions/custom-id.js';
import type {
  CreateTicketChannelParams,
  LockTicketChannelParams,
  TicketChannelAdapter,
} from '../../services/ticket-service.js';
import { buildTicketActionRows } from '../../ui/components/store-components.js';
import { createStoreEmbed, decorateEmbedWithBrand } from '../../ui/embeds/base-embed.js';
import { buildTicketWelcomeEmbed } from '../../ui/embeds/store-embeds.js';

export function buildTicketPermissionOverwrites(params: {
  guildId: string;
  botUserId: string;
  customerDiscordId: string;
  staffRoleId: string;
  adminRoleId: string;
  includeStaffRole?: boolean;
}): OverwriteResolvable[] {
  const includeStaff = params.includeStaffRole ?? true;
  const overwrites: OverwriteResolvable[] = [
    {
      id: params.guildId,
      deny: [PermissionsBitField.Flags.ViewChannel],
    },
    {
      id: params.customerDiscordId,
      allow: [
        PermissionsBitField.Flags.ViewChannel,
        PermissionsBitField.Flags.SendMessages,
        PermissionsBitField.Flags.ReadMessageHistory,
        PermissionsBitField.Flags.AttachFiles,
      ],
    },
  ];

  if (includeStaff) {
    overwrites.push({
      id: params.staffRoleId,
      allow: [
        PermissionsBitField.Flags.ViewChannel,
        PermissionsBitField.Flags.SendMessages,
        PermissionsBitField.Flags.ReadMessageHistory,
        PermissionsBitField.Flags.AttachFiles,
      ],
    });
  } else if (params.staffRoleId !== params.adminRoleId) {
    // Explicitly deny STAFF (Partner) from seeing AUTO secret-code ticket channels.
    overwrites.push({
      id: params.staffRoleId,
      deny: [PermissionsBitField.Flags.ViewChannel],
    });
  }

  overwrites.push(
    {
      id: params.adminRoleId,
      allow: [
        PermissionsBitField.Flags.ViewChannel,
        PermissionsBitField.Flags.SendMessages,
        PermissionsBitField.Flags.ReadMessageHistory,
        PermissionsBitField.Flags.AttachFiles,
        PermissionsBitField.Flags.ManageChannels,
      ],
    },
    {
      id: params.botUserId,
      allow: [
        PermissionsBitField.Flags.ViewChannel,
        PermissionsBitField.Flags.SendMessages,
        PermissionsBitField.Flags.ReadMessageHistory,
        PermissionsBitField.Flags.EmbedLinks,
        PermissionsBitField.Flags.AttachFiles,
        PermissionsBitField.Flags.ManageChannels,
        PermissionsBitField.Flags.ManageRoles,
      ],
    },
  );

  return overwrites;
}

export class DiscordTicketChannelAdapter implements TicketChannelAdapter {
  private readonly client: Client;

  public constructor(client: Client) {
    this.client = client;
  }

  public async createPrivateTicketChannel(
    params: CreateTicketChannelParams,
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
      includeStaffRole: params.includeStaffRole,
    });

    const channel = await guild.channels.create({
      name: params.channelName,
      type: ChannelType.GuildText,
      parent: params.categoryId,
      topic: `TOKO ACIL Order ${params.order.orderCode}`,
      permissionOverwrites,
    });

    const welcomeEmbed = buildTicketWelcomeEmbed(params.order, params.brandColorHex);
    const welcomeFiles = decorateEmbedWithBrand(welcomeEmbed, { logo: true, banner: 'main' });
    const handlerMention = params.includeStaffRole
      ? `<@&${params.staffRoleId}>`
      : `<@&${params.adminRoleId}>`;

    await channel.send({
      content: `<@${params.customerDiscordId}> ${handlerMention}`,
      embeds: [welcomeEmbed],
      files: welcomeFiles,
      components: buildTicketActionRows(params.order.id),
    });

    return { channelId: channel.id };
  }

  public async lockTicketChannel(params: LockTicketChannelParams): Promise<void> {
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
            domain: 'ticket',
            action: 'delete',
            entityId: String(params.orderId),
          }),
        )
        .setLabel('Hapus Channel Ticket (Staff)')
        .setStyle(ButtonStyle.Danger),
    );

    await textChannel.send({
      embeds: [
        createStoreEmbed({
          title: `Ticket ${params.orderCode} Ditutup`,
          description: `Ticket ini telah dikunci/diarsipkan oleh <@${params.closedByDiscordId}>. Riwayat transaksi tetap tersimpan aman di database TOKO ACIL.\n\nStaff/Admin dapat menekan tombol di bawah untuk menyimpan ringkasan ke channel log dan menghapus channel ini.`,
        }),
      ],
      components: [deleteRow],
    });
  }
}
