import { ChannelType, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { extractActorContext, safeReply } from '../interactions/reply.js';
import { buildRekberPanelMessage, formatFeeTiersTable } from '../modules/rekber/rekber-ui.js';
import type { GuildSettingsRepository } from '../repositories/guild-settings-repository.js';
import { computeRekberTotals } from '../services/rekber-service.js';
import { createErrorEmbed, createStoreEmbed, createSuccessEmbed } from '../ui/embeds/base-embed.js';
import { formatIdr, formatWib } from '../utils/format.js';
import { GUILD_EMOJIS } from '../utils/guild-emojis.js';
import type { SlashCommand } from './types.js';

export function createRekberCommand(settingsRepo: GuildSettingsRepository): SlashCommand {
  return {
    data: new SlashCommandBuilder()
      .setName('rekber')
      .setDescription('Layanan Rekber / Middleman transaksi 2 pihak (TOKO ACIL)')
      .addSubcommand((sub) =>
        sub
          .setName('panel')
          .setDescription('Kirim panel Buka Tiket Rekber & daftar tarif fee (Admin)')
          .addChannelOption((opt) =>
            opt
              .setName('channel')
              .setDescription('Channel tujuan (kosong = channel ini)')
              .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
              .setRequired(false),
          ),
      )
      .addSubcommand((sub) =>
        sub
          .setName('fee')
          .setDescription('Hitung simulasi fee rekber untuk nominal transaksi tertentu')
          .addIntegerOption((opt) =>
            opt
              .setName('nominal')
              .setDescription('Nominal transaksi dalam Rupiah (contoh: 250000)')
              .setMinValue(1000)
              .setMaxValue(100000000)
              .setRequired(true),
          ),
      )
      .addSubcommand((sub) =>
        sub.setName('daftar').setDescription('Lihat 15 tiket rekber terbaru (Staff)'),
      ),

    async execute(interaction, context) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const actor = extractActorContext(interaction);
      const subcommand = interaction.options.getSubcommand(true);

      if (subcommand === 'fee') {
        const nominal = interaction.options.getInteger('nominal', true);
        const fee = context.rekberService.calculateFee(nominal);
        const byBuyer = computeRekberTotals(nominal, fee, 'BUYER');
        const bySeller = computeRekberTotals(nominal, fee, 'SELLER');
        const bySplit = computeRekberTotals(nominal, fee, 'SPLIT');
        const settings = actor.guildId ? settingsRepo.findByGuildId(actor.guildId) : null;

        const embed = createStoreEmbed({
          title: 'Simulasi Tarif Fee Rekber',
          description: [
            `${GUILD_EMOJIS.payments.tag} **Nominal Transaksi:** **${formatIdr(nominal)}**`,
            `${GUILD_EMOJIS.pricetag.tag} **Fee Rekber:** **${formatIdr(fee)}**`,
            '',
            `**Rincian Berdasarkan Penanggung Fee:**`,
            `• Ditanggung Pembeli: Pembeli transfer **${formatIdr(byBuyer.buyerTransfersIdr)}**, Penjual terima **${formatIdr(byBuyer.sellerReceivesIdr)}**`,
            `• Ditanggung Penjual: Pembeli transfer **${formatIdr(bySeller.buyerTransfersIdr)}**, Penjual terima **${formatIdr(bySeller.sellerReceivesIdr)}**`,
            `• Bagi Dua (50/50): Pembeli transfer **${formatIdr(bySplit.buyerTransfersIdr)}**, Penjual terima **${formatIdr(bySplit.sellerReceivesIdr)}**`,
            '',
            `**Tabel Tarif Resmi:**`,
            formatFeeTiersTable(context.rekberService.getFeeTiers()),
          ].join('\n'),
          brandColorHex: settings?.brandColorHex,
        });

        await safeReply(interaction, { embeds: [embed], ephemeral: true });
        return;
      }

      if (subcommand === 'daftar') {
        const tickets = context.rekberService.listRecent(actor, 15);
        const settings = actor.guildId ? settingsRepo.findByGuildId(actor.guildId) : null;

        const lines =
          tickets.length > 0
            ? tickets.map((t) => {
                const statusTag =
                  t.status === 'COMPLETED'
                    ? GUILD_EMOJIS.approved.tag
                    : t.status === 'CANCELLED'
                      ? GUILD_EMOJIS.disapprove.tag
                      : t.status === 'FUNDS_HELD'
                        ? GUILD_EMOJIS.shield.tag
                        : GUILD_EMOJIS.pending.tag;
                return `${statusTag} \`${t.rekberCode}\` • **${formatIdr(t.amountIdr)}** (Fee ${formatIdr(t.feeIdr)}) • <@${t.buyerDiscordId}> ↔ <@${t.sellerDiscordId}> • ${formatWib(t.createdAt)}`;
              })
            : ['_Belum ada tiket rekber tercatat._'];

        const embed = createStoreEmbed({
          title: 'Daftar Transaksi Rekber Terbaru',
          description: lines.join('\n'),
          brandColorHex: settings?.brandColorHex,
        });

        await safeReply(interaction, { embeds: [embed], ephemeral: true });
        return;
      }

      if (subcommand === 'panel') {
        context.rekberService.assertAdmin(actor);
        const selectedChannel = interaction.options.getChannel('channel', false);
        const targetChannelId = selectedChannel?.id ?? interaction.channelId;
        const fetchedChannel =
          selectedChannel && 'send' in selectedChannel
            ? selectedChannel
            : await context.client.channels.fetch(targetChannelId).catch(() => null);

        if (
          !fetchedChannel ||
          !('send' in fetchedChannel) ||
          typeof fetchedChannel.send !== 'function'
        ) {
          await safeReply(interaction, {
            embeds: [
              createErrorEmbed(
                'Channel Tidak Valid',
                'Bot tidak bisa mengirim panel rekber ke channel tujuan. Pastikan bot memiliki izin **Send Messages**.',
              ),
            ],
            ephemeral: true,
          });
          return;
        }

        const settings = actor.guildId ? settingsRepo.findByGuildId(actor.guildId) : null;
        const panel = buildRekberPanelMessage({
          settings,
          tiers: context.rekberService.getFeeTiers(),
        });

        await fetchedChannel.send({
          embeds: [panel.embed],
          components: panel.components,
          files: panel.files,
        });

        await safeReply(interaction, {
          embeds: [
            createSuccessEmbed(
              'Panel Rekber Berhasil Dikirim',
              `Panel layanan Rekber / Middleman sudah dipasang di <#${targetChannelId}>.`,
            ),
          ],
          ephemeral: true,
        });
      }
    },
  };
}
