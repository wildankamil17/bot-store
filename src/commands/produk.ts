import {
  ActionRowBuilder,
  MessageFlags,
  ModalBuilder,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { respondProductAutocomplete } from '../interactions/autocomplete.js';
import { buildCustomId } from '../interactions/custom-id.js';
import { extractActorContext, safeReply } from '../interactions/reply.js';
import type { DeliveryMode, StockPolicy } from '../modules/orders/order-state-machine.js';
import { createSuccessEmbed } from '../ui/embeds/base-embed.js';
import { buildAdminProductListEmbed, formatDeliveryModeLabel } from '../ui/embeds/store-embeds.js';
import { formatIdr } from '../utils/format.js';
import type { SlashCommand } from './types.js';

function buildBulkAddProductsModal(): ModalBuilder {
  const categoryInput = new TextInputBuilder()
    .setCustomId('bulk_category')
    .setLabel('Kategori Default (Kosong = Umum)')
    .setPlaceholder('Contoh: Kode Redeem, Gift Card, Voucher')
    .setStyle(TextInputStyle.Short)
    .setMaxLength(60)
    .setRequired(false);

  const modeInput = new TextInputBuilder()
    .setCustomId('bulk_mode')
    .setLabel('Tipe Pengiriman Default (AUTO atau MANUAL)')
    .setValue('AUTO')
    .setPlaceholder('AUTO atau MANUAL')
    .setStyle(TextInputStyle.Short)
    .setMaxLength(10)
    .setRequired(false);

  const linesInput = new TextInputBuilder()
    .setCustomId('bulk_lines')
    .setLabel('Daftar Produk (1 baris = Nama | Harga)')
    .setPlaceholder('Kode Redeem 100RBX | 15000\nKode Redeem 400RBX | 55000')
    .setStyle(TextInputStyle.Paragraph)
    .setMinLength(3)
    .setMaxLength(3500)
    .setRequired(true);

  return new ModalBuilder()
    .setCustomId(buildCustomId({ domain: 'produk', action: 'bulk_submit' }))
    .setTitle('Tambah Banyak Produk Sekaligus')
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(categoryInput),
      new ActionRowBuilder<TextInputBuilder>().addComponents(modeInput),
      new ActionRowBuilder<TextInputBuilder>().addComponents(linesInput),
    );
}

export const produkCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('produk')
    .setDescription('Kelola produk kode & katalog TOKO ACIL (khusus Admin)')
    .addSubcommand((sub) =>
      sub
        .setName('tambah')
        .setDescription('Tambah produk baru — cukup isi nama & harga (default: Produk Kode AUTO)')
        .addStringOption((opt) =>
          opt
            .setName('nama')
            .setDescription('Nama produk (contoh: Kode Redeem 100RBX)')
            .setMaxLength(80)
            .setRequired(true),
        )
        .addIntegerOption((opt) =>
          opt
            .setName('harga')
            .setDescription('Harga dalam Rupiah (contoh: 15000)')
            .setMinValue(0)
            .setRequired(true),
        )
        .addStringOption((opt) =>
          opt
            .setName('kategori')
            .setDescription('Nama kategori (default: Umum — otomatis dibuat jika belum ada)')
            .setMaxLength(60)
            .setRequired(false),
        )
        .addStringOption((opt) =>
          opt
            .setName('tipe')
            .setDescription('Tipe pengiriman (default: AUTO kirim kode dari /stok)')
            .addChoices(
              { name: 'Auto (Produk Kode • Live Stock dari /stok)', value: 'AUTO' },
              { name: 'Manual (Diproses Staff • Selalu Ready)', value: 'MANUAL' },
            )
            .setRequired(false),
        )
        .addStringOption((opt) =>
          opt
            .setName('deskripsi')
            .setDescription('Deskripsi singkat produk (opsional)')
            .setMaxLength(1000)
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('tambah-banyak')
        .setDescription('Buka form untuk paste banyak produk sekaligus (1 baris = Nama | Harga)'),
    )
    .addSubcommand((sub) => sub.setName('daftar').setDescription('Lihat daftar seluruh produk'))
    .addSubcommand((sub) =>
      sub
        .setName('edit')
        .setDescription('Ubah data produk — pilih langsung dari daftar produk')
        .addIntegerOption((opt) =>
          opt
            .setName('produk')
            .setDescription('Pilih produk dari daftar')
            .setMinValue(1)
            .setAutocomplete(true)
            .setRequired(true),
        )
        .addStringOption((opt) =>
          opt
            .setName('nama')
            .setDescription('Nama produk baru')
            .setMaxLength(80)
            .setRequired(false),
        )
        .addIntegerOption((opt) =>
          opt
            .setName('harga')
            .setDescription('Harga baru dalam Rupiah')
            .setMinValue(0)
            .setRequired(false),
        )
        .addStringOption((opt) =>
          opt
            .setName('deskripsi')
            .setDescription('Deskripsi baru')
            .setMaxLength(1000)
            .setRequired(false),
        )
        .addStringOption((opt) =>
          opt
            .setName('tipe')
            .setDescription('Mode pengiriman baru')
            .addChoices(
              { name: 'Auto (Produk Kode)', value: 'AUTO' },
              { name: 'Manual (Diproses Staff)', value: 'MANUAL' },
            )
            .setRequired(false),
        )
        .addBooleanOption((opt) =>
          opt
            .setName('aktif')
            .setDescription('Aktifkan atau nonaktifkan produk')
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('hapus')
        .setDescription('Hapus produk dari katalog — pilih langsung dari daftar produk')
        .addIntegerOption((opt) =>
          opt
            .setName('produk')
            .setDescription('Pilih produk yang mau dihapus')
            .setMinValue(1)
            .setAutocomplete(true)
            .setRequired(true),
        ),
    ),

  async autocomplete(interaction, context) {
    await respondProductAutocomplete(interaction, context);
  },

  async execute(interaction, context) {
    const actor = extractActorContext(interaction);
    const subcommand = interaction.options.getSubcommand(true);

    if (subcommand === 'tambah-banyak') {
      // Enforce ADMIN gate before opening modal
      context.setupService.getConfigSummary(actor);
      await interaction.showModal(buildBulkAddProductsModal());
      return;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    switch (subcommand) {
      case 'tambah': {
        const tipeRaw = interaction.options.getString('tipe', false);
        const deliveryMode: DeliveryMode = tipeRaw === 'MANUAL' ? 'MANUAL' : 'AUTO';

        const { product, category, categoryCreated } = context.catalogService.createProductQuick(
          actor,
          {
            name: interaction.options.getString('nama', true),
            price: interaction.options.getInteger('harga', true),
            categoryName: interaction.options.getString('kategori', false),
            deliveryMode,
            description: interaction.options.getString('deskripsi', false) ?? '',
            imageUrl: null,
            allowQuantity: false,
          },
        );

        if (actor.guildId) {
          await context.panelRefresher.refresh(actor.guildId, ['ORDER', 'PRICELIST']);
        }

        await safeReply(interaction, {
          embeds: [
            createSuccessEmbed(
              'Produk Berhasil Ditambahkan',
              [
                `• Nama: **${product.name}**`,
                `• Harga: **${formatIdr(product.price)}**`,
                `• Kategori: **${category.name}**${categoryCreated ? ' _(otomatis dibuat)_' : ''}`,
                `• Pengiriman: ${formatDeliveryModeLabel(product.deliveryMode)}`,
                product.deliveryMode === 'AUTO'
                  ? `\n💡 Isi stok kodenya langsung lewat \`/stok tambah-txt\` atau \`/stok tambah-banyak\` (tinggal pilih **${product.name}** di daftar!).`
                  : '\n💡 Produk siap diorder! Jalankan `/panel kode` untuk menampilkan di channel.',
              ].join('\n'),
            ),
          ],
          ephemeral: true,
        });
        return;
      }

      case 'edit': {
        const productId = interaction.options.getInteger('produk', true);
        const deliveryRaw = interaction.options.getString('tipe', false);
        const stockPolicy: StockPolicy | undefined =
          deliveryRaw === 'AUTO' ? 'TRACKED' : deliveryRaw === 'MANUAL' ? 'UNLIMITED' : undefined;

        const updated = context.catalogService.updateProduct(actor, productId, {
          name: interaction.options.getString('nama', false) ?? undefined,
          price: interaction.options.getInteger('harga', false) ?? undefined,
          description: interaction.options.getString('deskripsi', false) ?? undefined,
          deliveryMode: deliveryRaw ? (deliveryRaw as DeliveryMode) : undefined,
          stockPolicy,
          active: interaction.options.getBoolean('aktif', false) ?? undefined,
        });

        if (actor.guildId) {
          await context.panelRefresher.refresh(actor.guildId, ['ORDER', 'PRICELIST']);
        }

        await safeReply(interaction, {
          embeds: [
            createSuccessEmbed(
              'Produk Berhasil Diperbarui',
              `• Produk: **${updated.name}**\n• Harga: **${formatIdr(updated.price)}**\n• Tipe: **${updated.deliveryMode}**\n• Status: **${updated.active ? 'Aktif' : 'Nonaktif'}**`,
            ),
          ],
          ephemeral: true,
        });
        return;
      }

      case 'hapus': {
        const productId = interaction.options.getInteger('produk', true);
        const deleted = context.catalogService.softDeleteProduct(actor, productId);
        if (actor.guildId) {
          await context.panelRefresher.refresh(actor.guildId, ['ORDER', 'PRICELIST']);
        }

        await safeReply(interaction, {
          embeds: [
            createSuccessEmbed(
              'Produk Dihapus',
              `Produk **${deleted.name}** telah dihapus dari katalog aktif. Riwayat pesanan lama tetap aman.`,
            ),
          ],
          ephemeral: true,
        });
        return;
      }

      case 'daftar': {
        const products = context.catalogService.listAllProductsForAdmin(actor);
        await safeReply(interaction, {
          embeds: [buildAdminProductListEmbed(products)],
          ephemeral: true,
        });
      }
    }
  },
};
