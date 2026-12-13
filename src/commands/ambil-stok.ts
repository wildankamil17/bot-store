import { AttachmentBuilder, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { respondProductAutocomplete } from '../interactions/autocomplete.js';
import { extractActorContext, safeReply } from '../interactions/reply.js';
import { createSuccessEmbed } from '../ui/embeds/base-embed.js';
import { STORE_BRAND } from '../utils/format.js';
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

export const ambilStokCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('ambil-stok')
    .setDescription(
      'Tarik kode dari stok terenkripsi untuk keperluan pribadi/manual (khusus Admin)',
    )
    .addIntegerOption((opt) =>
      opt
        .setName('produk')
        .setDescription('Pilih produk kode yang ingin diambil stoknya')
        .setMinValue(1)
        .setAutocomplete(true)
        .setRequired(true),
    )
    .addIntegerOption((opt) =>
      opt
        .setName('jumlah')
        .setDescription('Jumlah kode yang diambil (default: 1, maks. 50)')
        .setMinValue(1)
        .setMaxValue(50)
        .setRequired(false),
    )
    .addStringOption((opt) =>
      opt
        .setName('alasan')
        .setDescription('Opsional: catatan alasan pengambilan stok (mis. jual offline / cek kode)')
        .setMaxLength(200)
        .setRequired(false),
    ),

  async autocomplete(interaction, context) {
    await respondProductAutocomplete(interaction, context, { preferAutoFirst: true });
  },

  async execute(interaction, context) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const actor = extractActorContext(interaction);
    const productId = interaction.options.getInteger('produk', true);
    const quantity = interaction.options.getInteger('jumlah', false) ?? 1;
    const reason = interaction.options.getString('alasan', false);

    const result = context.inventoryService.takeStockCodes(actor, {
      productId,
      variantId: null,
      quantity,
      reason,
    });

    if (actor.guildId) {
      await context.panelRefresher.refresh(actor.guildId, ['ORDER', 'PRICELIST']);
    }

    const rawLines = result.payloads.join('\n');
    const safeBlockText = rawLines.replace(/```/g, '`\u200b`\u200b`');
    const previewBlock =
      safeBlockText.length > 3000
        ? `${safeBlockText.slice(0, 3000)}\n... (daftar lengkap ada di file .txt terlampir)`
        : safeBlockText;

    const txtFilename = `ambil-stok-${slugifyFilePart(result.product.name)}-${result.payloads.length}x.txt`;
    const txtFile = new AttachmentBuilder(Buffer.from(`${rawLines}\n`, 'utf8'), {
      name: txtFilename,
    });

    const lines = [
      `${GUILD_EMOJIS.approved.tag} Berhasil menarik **${result.payloads.length} kode** dari stok **${result.product.name}**.`,
      `${GUILD_EMOJIS.cart.tag} **Sisa Stok Tersedia:** **${result.remainingStock} unit** _(panel kode otomatis diperbarui)_`,
      reason?.trim() ? `${GUILD_EMOJIS.report.tag} **Alasan:** ${reason.trim()}` : null,
      '',
      `${GUILD_EMOJIS.bot.tag} **Kode yang Diambil (1-Klik Copy atau Unduh \`.txt\`):**`,
      '```',
      previewBlock,
      '```',
      `${GUILD_EMOJIS.shield.tag} Pesan ini privat (hanya terlihat olehmu). Kode yang sudah diambil ditandai keluar dan tidak akan dikirim ke order lain.`,
    ].filter((l): l is string => l !== null);

    await safeReply(interaction, {
      embeds: [
        createSuccessEmbed(
          `${STORE_BRAND.name} — Ambil Stok (${result.payloads.length} Unit)`,
          lines.join('\n'),
        ),
      ],
      files: [txtFile],
      ephemeral: true,
    });
  },
};
