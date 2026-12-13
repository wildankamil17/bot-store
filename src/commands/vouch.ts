import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { extractActorContext, safeReply } from '../interactions/reply.js';
import { publishVouchCardToChannel } from '../modules/vouch/vouch-notifier.js';
import { createStoreEmbed, createSuccessEmbed } from '../ui/embeds/base-embed.js';
import { STORE_BRAND, formatIdr, formatWib } from '../utils/format.js';
import type { SlashCommand } from './types.js';

export const vouchCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('vouch')
    .setDescription('Berikan atau lihat testimoni / vouch terverifikasi TOKO ACIL')
    .addSubcommand((sub) =>
      sub
        .setName('kirim')
        .setDescription('Kirim rating dan testimoni untuk pesanan Anda yang sudah terkirim/selesai')
        .addStringOption((opt) =>
          opt
            .setName('kode_order')
            .setDescription('Kode order TOKO ACIL Anda (contoh: robux-via-username-budi-001)')
            .setMaxLength(80)
            .setRequired(true),
        )
        .addIntegerOption((opt) =>
          opt
            .setName('rating')
            .setDescription('Rating pengalaman belanja (1 sampai 5 bintang)')
            .setMinValue(1)
            .setMaxValue(5)
            .setRequired(true),
        )
        .addStringOption((opt) =>
          opt
            .setName('komentar')
            .setDescription('Ulasan singkat Anda (minimal 3 karakter)')
            .setMinLength(3)
            .setMaxLength(500)
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('terbaru')
        .setDescription('Lihat ringkasan testimoni terbaru TOKO ACIL')
        .addIntegerOption((opt) =>
          opt
            .setName('jumlah')
            .setDescription('Jumlah vouch yang ditampilkan (1-10)')
            .setMinValue(1)
            .setMaxValue(10)
            .setRequired(false),
        ),
    ),

  async execute(interaction, context) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const actor = extractActorContext(interaction);
    const subcommand = interaction.options.getSubcommand(true);

    if (subcommand === 'kirim') {
      const orderCode = interaction.options.getString('kode_order', true);
      const rating = interaction.options.getInteger('rating', true);
      const comment = interaction.options.getString('komentar', true);

      const result = context.vouchService.submitVouchByOrderCode(actor, {
        orderCode,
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
      const channelNote =
        published.published && published.channelId
          ? `\nTestimoni Anda telah tampil di <#${published.channelId}>.`
          : '\nTestimoni Anda telah tersimpan di database TOKO ACIL.';

      await safeReply(interaction, {
        embeds: [
          createSuccessEmbed(
            `Vouch Berhasil Dikirim (Review ${reviewTag})`,
            `Terima kasih! Rating **${'⭐'.repeat(result.vouch.rating)} (${result.vouch.rating}/5)** untuk \`${result.order.orderCode}\` berhasil dicatat.${channelNote}`,
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    const limit = interaction.options.getInteger('jumlah', false) ?? 5;
    const recent = context.vouchService.listRecentVouches(actor, limit);
    const stats = actor.guildId ? context.vouchService.getGuildStats(actor.guildId) : null;

    const lines =
      recent.length === 0
        ? ['Belum ada testimoni yang tercatat.']
        : recent.map((v) => {
            const tag = `#${String(v.reviewNumber).padStart(4, '0')}`;
            return `• **${tag}** ${'⭐'.repeat(v.rating)} (${v.rating}/5) — <@${v.customerDiscordId}> • ${v.productSnapshot} (${formatIdr(v.amountIdr)})\n  > ${v.comment}\n  _${formatWib(v.createdAt)}_`;
          });

    const headerSummary =
      stats && stats.totalCount > 0
        ? `Total Vouch: **${stats.totalCount}** • Rata-rata Rating: **${stats.averageRating.toFixed(2)}/5**\n\n`
        : '';

    await safeReply(interaction, {
      embeds: [
        createStoreEmbed({
          title: `${STORE_BRAND.name} — Testimoni & Vouch Terbaru`,
          description: `${headerSummary}${lines.join('\n\n')}`,
        }),
      ],
      ephemeral: true,
    });
  },
};
