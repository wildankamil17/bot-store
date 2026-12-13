import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { extractActorContext, safeReply } from '../interactions/reply.js';
import { buildConfigEmbed, buildStatusEmbed } from '../ui/embeds/system-embeds.js';
import type { SlashCommand } from './types.js';

export const statusCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('status')
    .setDescription('Cek kesehatan bot, SQLite, dan konfigurasi aktif .env (khusus Admin)'),

  async execute(interaction, context) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const actor = extractActorContext(interaction);
    const uptimeSeconds = (Date.now() - context.startedAtMs) / 1000;
    const wsPing = Number.isFinite(context.client.ws.ping)
      ? Math.round(context.client.ws.ping)
      : null;

    const snapshot = context.healthService.getSystemStatus(actor, {
      discordWsPingMs: wsPing,
      uptimeSeconds,
    });
    const configSummary = context.setupService.getConfigSummary(actor);

    await safeReply(interaction, {
      embeds: [
        buildStatusEmbed(snapshot),
        buildConfigEmbed(
          configSummary,
          context.vipTiers,
          context.aiCsResponder.getStatusSummary(),
          context.salesFeed,
        ),
      ],
      ephemeral: true,
    });
  },
};
