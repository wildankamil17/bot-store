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
import { formatRestockNotifySummary } from '../modules/inventory/restock-notifier.js';
import { loadStockPayloadsFromTxtAttachment } from '../modules/inventory/stock-import.js';
import { notifyRestockedAutoDelivery } from '../modules/payments/channel-notifier.js';
import { createSuccessEmbed } from '../ui/embeds/base-embed.js';
import { buildStockOverviewEmbed } from '../ui/embeds/payment-delivery-embeds.js';
import type { SlashCommand } from './types.js';

function buildBulkStockModal(productId: number, productName: string): ModalBuilder {
  const linesInput = new TextInputBuilder()
    .setCustomId('stock_lines')
    .setLabel('Daftar Kode Stok (1 baris = 1 kode)')
    .setPlaceholder('KODE-001-XXXX\nKODE-002-YYYY\nKODE-003-ZZZZ')
    .setStyle(TextInputStyle.Paragraph)
    .setMinLength(1)
    .setMaxLength(3900)
    .setRequired(true);

  return new ModalBuilder()
    .setCustomId(
      buildCustomId({
        domain: 'stok',
        action: 'bulk_submit',
        entityId: `${productId}_0`,
      }),
    )
    .setTitle(`Tambah Stok — ${productName}`.slice(0, 45))
    .addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(linesInput));
}

export const stokCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('stok')
    .setDescription('Lihat dan kelola stok kode/digital AUTO TOKO ACIL (khusus Admin)')
    .addSubcommand((sub) =>
      sub.setName('lihat').setDescription('Lihat ringkasan jumlah stok per produk'),
    )
    .addSubcommand((sub) =>
      sub
        .setName('tambah')
        .setDescription('Tambah 1 kode stok terenkripsi — pilih langsung dari daftar produk')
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
            .setName('payload')
            .setDescription('Isi kode/item digital (dienkripsi sebelum disimpan)')
            .setMaxLength(1500)
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('tambah-txt')
        .setDescription('Upload file .txt berisi banyak kode (1 baris = 1 kode — Admin)')
        .addIntegerOption((opt) =>
          opt
            .setName('produk')
            .setDescription('Pilih produk dari daftar')
            .setMinValue(1)
            .setAutocomplete(true)
            .setRequired(true),
        )
        .addAttachmentOption((opt) =>
          opt
            .setName('file')
            .setDescription('File .txt berisi daftar kode (1 baris = 1 kode, maks. 500 baris)')
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('tambah-banyak')
        .setDescription('Buka form popup untuk paste banyak kode sekaligus (1 baris = 1 kode)')
        .addIntegerOption((opt) =>
          opt
            .setName('produk')
            .setDescription('Pilih produk dari daftar')
            .setMinValue(1)
            .setAutocomplete(true)
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('kirim-pending')
        .setDescription(
          'Alokasikan & kirim stok AUTO untuk order berstatus Dibayar — Menunggu Stok',
        )
        .addStringOption((opt) =>
          opt
            .setName('kode_order')
            .setDescription('Kode order yang menunggu restok')
            .setMaxLength(80)
            .setRequired(true),
        ),
    ),

  async autocomplete(interaction, context) {
    await respondProductAutocomplete(interaction, context, { preferAutoFirst: true });
  },

  async execute(interaction, context) {
    const actor = extractActorContext(interaction);
    const subcommand = interaction.options.getSubcommand(true);

    if (subcommand === 'tambah-banyak') {
      // Enforce ADMIN gate before opening modal.
      context.setupService.getConfigSummary(actor);
      const productId = interaction.options.getInteger('produk', true);
      const product = context.catalogRepo.findProductById(productId);
      const productName = product?.name ?? `#${productId}`;
      await interaction.showModal(buildBulkStockModal(productId, productName));
      return;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    if (subcommand === 'lihat') {
      const overview = context.inventoryService.getStockOverview(actor);
      const waitingCounts = actor.guildId
        ? context.restockNotifier.countPendingByProductVariant(actor.guildId)
        : undefined;
      await safeReply(interaction, {
        embeds: [buildStockOverviewEmbed(overview, waitingCounts)],
        ephemeral: true,
      });
      return;
    }

    if (subcommand === 'tambah') {
      const productId = interaction.options.getInteger('produk', true);
      const payload = interaction.options.getString('payload', true);
      const product = context.catalogRepo.findProductById(productId);

      const result = context.inventoryService.addStockUnits(actor, {
        productId,
        variantId: null,
        rawPayloads: [payload],
      });
      let notifyResult = null;
      if (actor.guildId) {
        await context.panelRefresher.refresh(actor.guildId, ['ORDER', 'PRICELIST']);
        notifyResult = await context.restockNotifier.notifyRestocked({
          guildId: actor.guildId,
          productId,
          variantId: null,
        });
      }

      await safeReply(interaction, {
        embeds: [
          createSuccessEmbed(
            'Stok Digital Ditambahkan',
            `Berhasil menambahkan **${result.addedCount} unit** stok terenkripsi untuk **${product?.name ?? `#${productId}`}**. Panel Kode & Pricelist otomatis diperbarui.${formatRestockNotifySummary(notifyResult)}`,
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    if (subcommand === 'tambah-txt') {
      const productId = interaction.options.getInteger('produk', true);
      const attachment = interaction.options.getAttachment('file', true);
      const product = context.catalogRepo.findProductById(productId);

      const payloads = await loadStockPayloadsFromTxtAttachment({
        url: attachment.url,
        filename: attachment.name,
        contentType: attachment.contentType,
        sizeBytes: attachment.size,
      });

      const result = context.inventoryService.addStockUnits(actor, {
        productId,
        variantId: null,
        rawPayloads: payloads,
      });
      let notifyResult = null;
      if (actor.guildId) {
        await context.panelRefresher.refresh(actor.guildId, ['ORDER', 'PRICELIST']);
        notifyResult = await context.restockNotifier.notifyRestocked({
          guildId: actor.guildId,
          productId,
          variantId: null,
        });
      }

      const dupNote =
        result.skippedDuplicateCount > 0
          ? ` _(${result.skippedDuplicateCount} kode duplikat dilewati otomatis)_`
          : '';
      await safeReply(interaction, {
        embeds: [
          createSuccessEmbed(
            `${result.addedCount} Unit Stok Ditambahkan dari .txt`,
            `Berhasil mengimpor dan mengenkripsi **${result.addedCount} kode baru** dari \`${attachment.name}\` untuk **${product?.name ?? `#${productId}`}**${dupNote}.\n\nPanel Kode & Pricelist otomatis diperbarui. Isi kode tidak ditampilkan ulang demi keamanan.${formatRestockNotifySummary(notifyResult)}`,
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    const orderCode = interaction.options.getString('kode_order', true);
    const fulfilled = context.inventoryService.fulfillNeedsStockOrder(actor, orderCode);

    const configSummary = context.setupService.getConfigSummary(actor);
    const notifyOutcome = await notifyRestockedAutoDelivery({
      client: context.client,
      logger: context.logger,
      vouchService: context.vouchService,
      settings: configSummary.settings,
      salesFeed: context.salesFeed,
      order: fulfilled.order,
      payloads: fulfilled.deliveredPayloads,
    });
    if (actor.guildId) {
      await context.panelRefresher.refresh(actor.guildId, ['ORDER', 'PRICELIST']);
    }

    const dmStatusText = notifyOutcome.autoDeliveryDmSent
      ? 'dan dikirim langsung ke **DM pembeli** (konfirmasi juga dikirim di ticket).'
      : 'tetapi **DM pembeli tertutup** — tombol **Kirim Ulang ke DM** & **Lihat Kode (Privat)** sudah dikirim di ticket.';

    await safeReply(interaction, {
      embeds: [
        createSuccessEmbed(
          `Stok Terkirim — ${fulfilled.order.orderCode}`,
          `Berhasil mengalokasikan **${fulfilled.inventoryItemIds.length} unit** stok ${dmStatusText}`,
        ),
      ],
      ephemeral: true,
    });
  },
};
