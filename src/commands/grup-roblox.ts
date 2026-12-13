import { ChannelType, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { extractActorContext, safeReply } from '../interactions/reply.js';
import { buildPayoutChannelGuideMessage } from '../modules/roblox/payout-channel-listener.js';
import { buildRobloxGroupUrl } from '../modules/roblox/roblox-api-client.js';
import type { GuildSettingsRepository } from '../repositories/guild-settings-repository.js';
import { createErrorEmbed, createStoreEmbed, createSuccessEmbed } from '../ui/embeds/base-embed.js';
import { GUILD_EMOJIS } from '../utils/guild-emojis.js';
import type { SlashCommand } from './types.js';

export function createGrupRobloxCommand(settingsRepo: GuildSettingsRepository): SlashCommand {
  return {
    data: new SlashCommandBuilder()
      .setName('grup-roblox')
      .setDescription(
        'Kelola daftar grup Roblox untuk cek eligible payout di channel khusus (Admin)',
      )
      .addSubcommand((sub) =>
        sub
          .setName('tambah')
          .setDescription('Daftarkan grup Roblox toko (terima Group ID angka atau link grup)')
          .addStringOption((opt) =>
            opt
              .setName('group_id')
              .setDescription(
                'ID Grup Roblox atau link grup (contoh: 12345678 atau roblox.com/communities/12345678)',
              )
              .setMaxLength(200)
              .setRequired(true),
          )
          .addStringOption((opt) =>
            opt
              .setName('nama_tampilan')
              .setDescription('Nama tampilan opsional (kosong = ambil otomatis dari Roblox)')
              .setMaxLength(100)
              .setRequired(false),
          )
          .addIntegerOption((opt) =>
            opt
              .setName('urutan')
              .setDescription('Urutan tampil grup (default: 0)')
              .setMinValue(0)
              .setMaxValue(100)
              .setRequired(false),
          ),
      )
      .addSubcommand((sub) =>
        sub
          .setName('hapus')
          .setDescription('Hapus grup Roblox dari daftar cek eligible payout')
          .addStringOption((opt) =>
            opt
              .setName('grup')
              .setDescription('Pilih grup Roblox terdaftar yang ingin dihapus')
              .setAutocomplete(true)
              .setRequired(true),
          ),
      )
      .addSubcommand((sub) =>
        sub
          .setName('daftar')
          .setDescription('Lihat semua grup Roblox terdaftar & status konfigurasi cek payout'),
      )
      .addSubcommand((sub) =>
        sub
          .setName('aturan')
          .setDescription('Atur syarat minimal hari join grup sebelum payout (default 14 hari)')
          .addIntegerOption((opt) =>
            opt
              .setName('minimal_hari')
              .setDescription('Syarat minimal hari keanggotaan grup (standar Roblox: 14)')
              .setMinValue(0)
              .setMaxValue(90)
              .setRequired(true),
          ),
      )
      .addSubcommand((sub) =>
        sub
          .setName('panel')
          .setDescription('Kirim kartu panduan & tombol Join Grup ke channel cek eligible')
          .addChannelOption((opt) =>
            opt
              .setName('channel')
              .setDescription(
                'Channel tujuan (kosong = PAYOUT_CHECK_CHANNEL_ID di .env atau channel ini)',
              )
              .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
              .setRequired(false),
          ),
      ),

    async autocomplete(interaction, context) {
      const focused = interaction.options.getFocused(true);
      if (focused.name !== 'grup' || !interaction.guildId) {
        await interaction.respond([]);
        return;
      }

      const query = String(focused.value ?? '')
        .trim()
        .toLowerCase();
      const groups = context.robloxPayoutService.listGroups(interaction.guildId, {
        activeOnly: false,
      });

      const choices = groups
        .filter(
          (g) =>
            !query ||
            g.nameSnapshot.toLowerCase().includes(query) ||
            g.robloxGroupId.includes(query),
        )
        .slice(0, 25)
        .map((g) => ({
          name: `${g.nameSnapshot} (${g.robloxGroupId})`.slice(0, 100),
          value: g.robloxGroupId,
        }));

      await interaction.respond(choices);
    },

    async execute(interaction, context) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const actor = extractActorContext(interaction);
      const subcommand = interaction.options.getSubcommand(true);

      if (subcommand === 'tambah') {
        const groupIdOrUrl = interaction.options.getString('group_id', true);
        const customName = interaction.options.getString('nama_tampilan', false);
        const sortOrder = interaction.options.getInteger('urutan', false) ?? 0;

        const result = await context.robloxPayoutService.registerGroup(actor, {
          groupIdOrUrl,
          customName,
          sortOrder,
        });

        const payoutChannelId = context.robloxPayoutChannelListener.channelId;
        const lines = [
          `${GUILD_EMOJIS.roblox.tag} **Nama Grup:** ${result.group.nameSnapshot}`,
          `• **Group ID:** \`${result.group.robloxGroupId}\``,
          `• **Link Grup:** ${buildRobloxGroupUrl(result.group.robloxGroupId)}`,
          result.memberCount !== null
            ? `• **Total Member:** ${result.memberCount.toLocaleString('id-ID')}`
            : null,
          `• **Sumber Info:** ${result.fetchedFromRoblox ? 'Otomatis dari Roblox API' : 'Input Manual Admin'}`,
          '',
          payoutChannelId
            ? `${GUILD_EMOJIS.approved.tag} Channel cek eligible aktif di <#${payoutChannelId}> — member tinggal ketik username Roblox di sana.`
            : `${GUILD_EMOJIS.warning.tag} \`PAYOUT_CHECK_CHANNEL_ID\` belum diisi di \`.env\`. Isi ID channel cek eligible lalu restart bot agar auto-cek aktif.`,
          !context.robloxPayoutService.hasOpenCloudApiKey
            ? `${GUILD_EMOJIS.warning.tag} \`ROBLOX_OPEN_CLOUD_API_KEY\` belum diisi di \`.env\` (mode dasar: hanya cek sudah join/belum tanpa tanggal join 14 hari).`
            : `${GUILD_EMOJIS.approved.tag} Open Cloud API Key terdeteksi (tanggal join & hitung mundur 14 hari aktif).`,
        ].filter((line): line is string => line !== null);

        await safeReply(interaction, {
          embeds: [createSuccessEmbed('Grup Roblox Berhasil Didaftarkan', lines.join('\n'))],
          ephemeral: true,
        });
        return;
      }

      if (subcommand === 'hapus') {
        const groupIdOrUrl = interaction.options.getString('grup', true);
        const removed = context.robloxPayoutService.removeGroup(actor, groupIdOrUrl);

        await safeReply(interaction, {
          embeds: [
            createSuccessEmbed(
              'Grup Roblox Dihapus',
              `Grup **${removed.nameSnapshot}** (\`${removed.robloxGroupId}\`) telah dihapus dari daftar cek eligible payout.`,
            ),
          ],
          ephemeral: true,
        });
        return;
      }

      if (subcommand === 'aturan') {
        const minDays = interaction.options.getInteger('minimal_hari', true);
        const savedDays = context.robloxPayoutService.setMinimumDays(actor, minDays);

        await safeReply(interaction, {
          embeds: [
            createSuccessEmbed(
              'Aturan Minimal Hari Payout Diperbarui',
              `Syarat minimal keanggotaan grup Roblox diatur menjadi **${savedDays} hari**.\nCache pengecekan lama sudah dibersihkan otomatis.`,
            ),
          ],
          ephemeral: true,
        });
        return;
      }

      if (subcommand === 'daftar') {
        context.robloxPayoutService.assertAdmin(actor);
        const guildId = actor.guildId;
        if (!guildId) {
          await safeReply(interaction, {
            embeds: [
              createErrorEmbed('Server Tidak Valid', 'Jalankan perintah ini di dalam server.'),
            ],
            ephemeral: true,
          });
          return;
        }

        const settings = settingsRepo.findByGuildId(guildId);
        const groups = context.robloxPayoutService.listGroups(guildId, { activeOnly: true });
        const { days: minDays } = context.robloxPayoutService.getMinimumDays(guildId);
        const payoutChannelId = context.robloxPayoutChannelListener.channelId;

        const groupLines =
          groups.length > 0
            ? groups
                .map(
                  (g, index) =>
                    `${index + 1}. ${GUILD_EMOJIS.roblox.tag} **${g.nameSnapshot}** (\`${g.robloxGroupId}\`) — [Buka Grup](${buildRobloxGroupUrl(g.robloxGroupId)})`,
                )
                .join('\n')
            : '_Belum ada grup Roblox terdaftar. Gunakan `/grup-roblox tambah` untuk mendaftarkan grup._';

        const embed = createStoreEmbed({
          title: 'Daftar Grup Roblox & Konfigurasi Cek Payout',
          description: [
            `${GUILD_EMOJIS.pinned.tag} **Channel Cek Eligible:** ${
              payoutChannelId
                ? `<#${payoutChannelId}>`
                : '_Belum diatur (`PAYOUT_CHECK_CHANNEL_ID` di `.env`)_'
            }`,
            `${GUILD_EMOJIS.timer.tag} **Syarat Minimal Join:** **${minDays} hari**`,
            `${GUILD_EMOJIS.shield.tag} **Roblox Open Cloud API:** ${
              context.robloxPayoutService.hasOpenCloudApiKey
                ? `${GUILD_EMOJIS.approved.tag} **Aktif** (tanggal join & hitung mundur ${minDays} hari)`
                : `${GUILD_EMOJIS.warning.tag} **Belum Diatur** (mode dasar: cek status join saja)`
            }`,
            '',
            `**Grup Terdaftar (${groups.length}):**`,
            groupLines,
          ].join('\n'),
          brandColorHex: settings?.brandColorHex,
        });

        await safeReply(interaction, {
          embeds: [embed],
          ephemeral: true,
        });
        return;
      }

      if (subcommand === 'panel') {
        context.robloxPayoutService.assertAdmin(actor);
        const guildId = actor.guildId;
        const settings = guildId ? settingsRepo.findByGuildId(guildId) : null;
        const selectedChannel = interaction.options.getChannel('channel', false);
        const configuredChannelId = context.robloxPayoutChannelListener.channelId;

        const targetChannelId = selectedChannel?.id ?? configuredChannelId ?? interaction.channelId;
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
                'Bot tidak bisa mengirim pesan ke channel tujuan. Pastikan channel berupa text channel dan bot punya izin **Send Messages**.',
              ),
            ],
            ephemeral: true,
          });
          return;
        }

        const groups = guildId
          ? context.robloxPayoutService.listGroups(guildId, { activeOnly: true })
          : [];
        const { days: minDays } = guildId
          ? context.robloxPayoutService.getMinimumDays(guildId)
          : { days: 14 };

        const guide = buildPayoutChannelGuideMessage({
          groups,
          minimumDays: minDays,
          hasOpenCloudApiKey: context.robloxPayoutService.hasOpenCloudApiKey,
          brandColorHex: settings?.brandColorHex,
          logoUrl: settings?.logoUrl,
          bannerUrl: settings?.bannerUrl,
        });

        await fetchedChannel.send({
          embeds: [guide.embed],
          components: guide.components,
          files: guide.files,
        });

        await safeReply(interaction, {
          embeds: [
            createSuccessEmbed(
              'Panel Panduan Cek Eligible Terkirim',
              `Kartu panduan & daftar link grup berhasil dikirim ke <#${targetChannelId}>.\n${
                configuredChannelId !== targetChannelId
                  ? `\n${GUILD_EMOJIS.warning.tag} Pastikan \`PAYOUT_CHECK_CHANNEL_ID=${targetChannelId}\` sudah dipasang di \`.env\` agar bot otomatis membalas username di channel tersebut.`
                  : `${GUILD_EMOJIS.approved.tag} Bot sudah aktif memantau channel <#${targetChannelId}>.`
              }`,
            ),
          ],
          ephemeral: true,
        });
      }
    },
  };
}
