import {
  MessageFlags,
  type Interaction,
  type InteractionEditReplyOptions,
  type InteractionReplyOptions,
  type MessageComponentInteraction,
  type RepliableInteraction,
} from 'discord.js';
import type { ActorContext } from '../services/permission-service.js';
import type { ComponentsV2Payload } from '../ui/components-v2/storefront-panels.js';
import { createErrorEmbed } from '../ui/embeds/base-embed.js';
import { AppError } from '../utils/errors.js';

export type ReplyableInteraction = RepliableInteraction | MessageComponentInteraction;

export function extractActorContext(
  interaction: Interaction | MessageComponentInteraction,
): ActorContext {
  const roleIds: string[] = [];
  const member = interaction.member;

  if (member) {
    if (Array.isArray(member.roles)) {
      roleIds.push(...member.roles);
    } else if ('cache' in member.roles) {
      for (const roleId of member.roles.cache.keys()) {
        roleIds.push(roleId);
      }
    }
  }

  return {
    userId: interaction.user.id,
    username: interaction.user.username,
    guildId: interaction.guildId,
    guildOwnerId: interaction.guild?.ownerId ?? null,
    roleIds,
  };
}

export async function safeReply(
  interaction: ReplyableInteraction,
  options: {
    content?: string;
    embeds?: InteractionReplyOptions['embeds'];
    components?: InteractionReplyOptions['components'];
    files?: InteractionReplyOptions['files'];
    ephemeral?: boolean;
  },
): Promise<void> {
  if (interaction.deferred && !interaction.replied) {
    const editOptions: InteractionEditReplyOptions = {
      content: options.content,
      embeds: options.embeds,
      components: options.components,
      files: options.files,
    };
    await interaction.editReply(editOptions);
    return;
  }

  const replyOptions: InteractionReplyOptions = {
    content: options.content,
    embeds: options.embeds,
    components: options.components,
    files: options.files,
    flags: options.ephemeral ? MessageFlags.Ephemeral : undefined,
  };

  if (interaction.replied) {
    await interaction.followUp(replyOptions);
    return;
  }

  await interaction.reply(replyOptions);
}

export async function safeReplyComponentsV2(
  interaction: ReplyableInteraction,
  payload: ComponentsV2Payload,
  options: { ephemeral?: boolean } = {},
): Promise<void> {
  if (interaction.deferred && !interaction.replied) {
    await interaction.editReply({
      flags: MessageFlags.IsComponentsV2,
      components: payload.components,
      files: payload.files,
    });
    return;
  }

  const combinedFlags = options.ephemeral
    ? MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral
    : MessageFlags.IsComponentsV2;

  if (interaction.replied) {
    await interaction.followUp({
      flags: combinedFlags,
      components: payload.components,
      files: payload.files,
    });
    return;
  }

  await interaction.reply({
    flags: combinedFlags,
    components: payload.components,
    files: payload.files,
  });
}

export async function replyWithError(
  interaction: ReplyableInteraction,
  error: unknown,
): Promise<void> {
  if (error instanceof AppError) {
    await safeReply(interaction, {
      embeds: [createErrorEmbed('Permintaan Tidak Dapat Diproses', error.userMessage)],
      ephemeral: true,
    });
    return;
  }

  await safeReply(interaction, {
    embeds: [
      createErrorEmbed(
        'Terjadi Gangguan Sistem',
        'Sistem gagal memproses interaksi Anda saat ini. Silakan coba beberapa saat lagi atau hubungi staff TOKO ACIL jika masalah berlanjut.',
      ),
    ],
    ephemeral: true,
  });
}
