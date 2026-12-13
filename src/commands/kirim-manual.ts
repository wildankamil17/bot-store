import { AttachmentBuilder, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { respondProductAutocomplete } from '../interactions/autocomplete.js';
import { extractActorContext, safeReply } from '../interactions/reply.js';
import type { GuildSettingsRepository } from '../repositories/guild-settings-repository.js';
import {
  createStoreEmbed,
  createSuccessEmbed,
  decorateEmbedWithBrand,
} from '../ui/embeds/base-embed.js';
import { STORE_BRAND, formatWib } from '../utils/format.js';
import { GUILD_EMOJIS } from '../utils/guild-emojis.js';
import type { SlashCommand } from './types.js';

function slugifyFilePart(raw: string): string {
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'produk'
  );
}

export function createKirimManualCommand(settingsRepo: GuildSettingsRepository): SlashCommand {
  return {
    data: new SlashCommandBuilder()
      .setName('kirim-manual')
      .setDescription(
        'Ambil kode dari stok dan kirim langsung ke DM pembeli secara instan (khusus Admin)',
      )
      .addUserOption((opt) =>
        opt
          .setName('pembeli')
          .setDescription('User Discord pembeli yang akan menerima kode di DM')
          .setRequired(true),
      )
      .addIntegerOption((opt) =>
        opt
          .setName('produk')
          .setDescription('Pilih produk kode yang akan dikirim dari stok')
          .setMinValue(1)
          .setAutocomplete(true)
          .setRequired(true),
      )
      .addIntegerOption((opt) =>
        opt
          .setName('jumlah')
          .setDescription('Jumlah kode yang dikirim (default: 1, maks. 25)')
          .setMinValue(1)
          .setMaxValue(25)
          .setRequired(false),
      )
      .addStringOption((opt) =>
        opt
          .setName('catatan')
          .setDescription('Opsional: catatan ke pembeli (mis. Penggantian Garansi / Order Manual)')
          .setMaxLength(300)
          .setRequired(false),
      ),

    async autocomplete(interaction, context) {
      await respondProductAutocomplete(interaction, context, { preferAutoFirst: true });
    },

    async execute(interaction, context) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const targetUser = interaction.options.getUser('pembeli', true);
      const productId = interaction.options.getInteger('produk', true);
      const quantity = interaction.options.getInteger('jumlah', false) ?? 1;
      const note = interaction.options.getString('catatan', false)?.trim() || null;

      const result = context.inventoryService.dispatchManualStockCodes(actor, {
        productId,
        variantId: null,
        quantity,
        recipientDiscordId: targetUser.id,
        note,
      });

      if (actor.guildId) {
        await context.panelRefresher.refresh(actor.guildId, ['ORDER', 'PRICELIST']);
      }

      const rawLines = result.payloads.join('\n');
      const safeBlockText = rawLines.replace(/```/g, '`\u200b`\u200b`');
      const previewBlock =
        safeBlockText.length > 2800
          ? `${safeBlockText.slice(0, 2800)}\n... (daftar lengkap ada di file .txt terlampir)`
          : safeBlockText;

      const slug = slugifyFilePart(result.product.name);
      const txtFilename = `kode-${slug}-${result.payloads.length}x.txt`;
      const makeTxtFile = () =>
        new AttachmentBuilder(Buffer.from(`${rawLines}\n`, 'utf8'), { name: txtFilename });

      const settings = actor.guildId ? settingsRepo.findByGuildId(actor.guildId) : null;
      const qtySuffix = result.payloads.length > 1 ? ` ×${result.payloads.length}` : '';

      const dmEmbed = createSuccessEmbed(
        `Pengiriman Kode — ${STORE_BRAND.name}`,
        [
          `${GUILD_EMOJIS.approved.tag} Berikut kode pesanan kamu yang dikirim oleh staff **${STORE_BRAND.name}**!`,
          `${GUILD_EMOJIS.cart.tag} **Produk:** **${result.product.name}**${qtySuffix}`,
          `${GUILD_EMOJIS.timer.tag} **Waktu:** ${formatWib(new Date())}`,
          note ? `${GUILD_EMOJIS.report.tag} **Catatan:** ${note}` : null,
          '',
          `${GUILD_EMOJIS.bot.tag} **Kode Pesanan Kamu (1-Klik Copy atau Unduh \`.txt\`):**`,
          '```',
          previewBlock,
          '```',
          `${GUILD_EMOJIS.shield.tag} Simpan kode & file \`.txt\` ini baik-baik, jangan bagikan ke siapa pun.`,
          `${GUILD_EMOJIS.thankYou.tag} Terima kasih sudah berbelanja di **${STORE_BRAND.name}**!`,
        ]
          .filter((l): l is string => l !== null)
          .join('\n'),
      );
      const brandFiles = decorateEmbedWithBrand(dmEmbed, {
        settings,
        logo: true,
        banner: 'main',
      });

      let dmSent = false;
      try {
        await targetUser.send({
          embeds: [dmEmbed],
          files: [...brandFiles, makeTxtFile()],
        });
        dmSent = true;
      } catch (error) {
        context.logger.warn(
          { err: error, targetUserId: targetUser.id, productId: result.product.id },
          'Failed to send manual code dispatch DM (buyer may have DMs disabled)',
        );
      }

      if (dmSent) {
        await safeReply(interaction, {
          embeds: [
            createSuccessEmbed(
              `Kode Terkirim ke DM — ${result.product.name}`,
              [
                `${GUILD_EMOJIS.approved.tag} Berhasil mengirim **${result.payloads.length} kode** **${result.product.name}** langsung ke DM <@${targetUser.id}>.`,
                `${GUILD_EMOJIS.cart.tag} **Sisa Stok Tersedia:** **${result.remainingStock} unit** _(panel kode otomatis diperbarui)_`,
                note ? `${GUILD_EMOJIS.report.tag} **Catatan:** ${note}` : null,
                `${GUILD_EMOJIS.shield.tag} Isi kode tidak ditampilkan di sini demi keamanan.`,
              ]
                .filter((l): l is string => l !== null)
                .join('\n'),
            ),
          ],
          ephemeral: true,
        });
        return;
      }

      // Fallback when recipient's DMs are closed: deliver codes privately (ephemeral) to the staff so nothing is lost.
      await safeReply(interaction, {
        embeds: [
          createStoreEmbed({
            title: `DM Pembeli Tertutup — Kode Sudah Diambil (${result.payloads.length} Unit)`,
            description: [
              `${GUILD_EMOJIS.warning.tag} Bot gagal mengirim DM ke <@${targetUser.id}> (DM pembeli sedang tertutup).`,
              `${GUILD_EMOJIS.cart.tag} **Produk:** **${result.product.name}**${qtySuffix} • **Sisa Stok:** **${result.remainingStock} unit**`,
              '',
              `${GUILD_EMOJIS.bot.tag} **Silakan salin & kirim manual ke ticket/chat pembeli:**`,
              '```',
              previewBlock,
              '```',
              `${GUILD_EMOJIS.shield.tag} Pesan ini hanya terlihat olehmu (ephemeral).`,
            ].join('\n'),
          }),
        ],
        files: [makeTxtFile()],
        ephemeral: true,
      });
    },
  };
}
