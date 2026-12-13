import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { respondProductAutocomplete } from '../interactions/autocomplete.js';
import { extractActorContext, safeReply } from '../interactions/reply.js';
import { createStoreEmbed } from '../ui/embeds/base-embed.js';
import { buildStockOverviewEmbed } from '../ui/embeds/payment-delivery-embeds.js';
import { STORE_BRAND, formatIdr } from '../utils/format.js';
import { GUILD_EMOJIS } from '../utils/guild-emojis.js';
import type { SlashCommand } from './types.js';

export const cekStokCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('cek-stok')
    .setDescription('Cek jumlah stok produk kode TOKO ACIL secara instan (khusus Admin)')
    .addIntegerOption((opt) =>
      opt
        .setName('produk')
        .setDescription('Opsional: pilih satu produk kode untuk lihat rincian stoknya')
        .setMinValue(1)
        .setAutocomplete(true)
        .setRequired(false),
    ),

  async autocomplete(interaction, context) {
    await respondProductAutocomplete(interaction, context, { preferAutoFirst: true });
  },

  async execute(interaction, context) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const actor = extractActorContext(interaction);
    const productId = interaction.options.getInteger('produk', false);
    const waitingCounts = actor.guildId
      ? context.restockNotifier.countPendingByProductVariant(actor.guildId)
      : undefined;

    if (!productId) {
      const overview = context.inventoryService.getStockOverview(actor);
      await safeReply(interaction, {
        embeds: [buildStockOverviewEmbed(overview, waitingCounts)],
        ephemeral: true,
      });
      return;
    }

    const { product, rows } = context.inventoryService.getProductStockDetail(actor, productId);
    const totalAvailable = rows.reduce((sum, r) => sum + r.availableCount, 0);
    const totalAllocated = rows.reduce((sum, r) => sum + r.allocatedCount, 0);
    const totalDelivered = rows.reduce((sum, r) => sum + r.deliveredCount, 0);
    const totalVoid = rows.reduce((sum, r) => sum + r.voidCount, 0);
    const waitingCount = rows.reduce(
      (sum, r) => sum + (waitingCounts?.get(`${r.productId}_${r.variantId ?? 0}`) ?? 0),
      0,
    );

    const statusEmoji = !product.active
      ? GUILD_EMOJIS.disapprove.tag
      : product.stockPolicy === 'UNLIMITED' || totalAvailable > 0
        ? GUILD_EMOJIS.approved.tag
        : GUILD_EMOJIS.warning.tag;
    const statusLabel = !product.active
      ? 'Nonaktif'
      : product.stockPolicy === 'UNLIMITED'
        ? 'Aktif (Unlimited)'
        : totalAvailable > 0
          ? `Ready (${totalAvailable} unit)`
          : 'Stok Habis (0 unit)';

    const lines = [
      `${GUILD_EMOJIS.cart.tag} **Produk:** **${product.name}**`,
      `${GUILD_EMOJIS.pricetag.tag} **Harga:** **${formatIdr(product.price)}**`,
      `${product.deliveryMode === 'AUTO' ? GUILD_EMOJIS.bot.tag : GUILD_EMOJIS.verified.tag} **Tipe:** \`${product.deliveryMode}\` • \`${product.stockPolicy}\``,
      `${statusEmoji} **Status:** **${statusLabel}**`,
      '',
      product.stockPolicy === 'TRACKED'
        ? [
            `${GUILD_EMOJIS.approved.tag} **Tersedia (Siap Kirim):** **${totalAvailable} unit**`,
            `${GUILD_EMOJIS.timer.tag} **Dialokasikan (Order Aktif):** ${totalAllocated} unit`,
            `${GUILD_EMOJIS.bot.tag} **Terkirim (Auto Order):** ${totalDelivered} unit`,
            `${GUILD_EMOJIS.report.tag} **Diambil / Kirim Manual:** ${totalVoid} unit`,
            waitingCount > 0
              ? `${GUILD_EMOJIS.alert.tag} **Menunggu Restock:** ${waitingCount} pembeli`
              : null,
          ]
            .filter((l): l is string => l !== null)
            .join('\n')
        : `${GUILD_EMOJIS.verified.tag} Produk ini bertipe **UNLIMITED** (tidak memakai stok kode).`,
    ];

    if (rows.length > 1) {
      const variantLines = rows.map(
        (r) =>
          `${GUILD_EMOJIS.arrow.tag} **${r.variantName ?? 'Standar'}:** Tersedia **${r.availableCount}** | Terkirim ${r.deliveredCount} | Manual ${r.voidCount}`,
      );
      lines.push('', '**Rincian per Varian:**', ...variantLines);
    }

    await safeReply(interaction, {
      embeds: [
        createStoreEmbed({
          title: `${STORE_BRAND.name} — Cek Stok ${product.name}`,
          description: lines.join('\n'),
        }),
      ],
      ephemeral: true,
    });
  },
};
