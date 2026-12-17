import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { extractActorContext, safeReplyComponentsV2 } from '../interactions/reply.js';
import { buildCustomerProfileCard } from '../ui/components-v2/customer-profile-panels.js';
import type { SlashCommand } from './types.js';

export const profilCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('profil')
    .setDescription(
      'Lihat profil belanja, tier VIP, riwayat order, dan ambil ulang kode atau struk',
    ),

  async execute(interaction, context) {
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
};
