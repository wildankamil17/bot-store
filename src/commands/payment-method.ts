import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { respondProductAutocomplete } from '../interactions/autocomplete.js';
import { extractActorContext, safeReply } from '../interactions/reply.js';
import type { PaymentMethodType } from '../repositories/payment-repository.js';
import { createSuccessEmbed } from '../ui/embeds/base-embed.js';
import {
  buildPaymentMethodsListEmbed,
  formatPaymentTypeLabel,
} from '../ui/embeds/payment-delivery-embeds.js';
import { saveUploadedQrisImage } from '../utils/brand-assets.js';
import type { SlashCommand } from './types.js';

export const paymentMethodCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('payment-method')
    .setDescription('Kelola metode pembayaran manual (QRIS, Transfer Bank, E-Wallet — Admin)')
    .addSubcommand((sub) =>
      sub
        .setName('tambah')
        .setDescription('Tambah metode pembayaran manual baru')
        .addStringOption((opt) =>
          opt
            .setName('tipe')
            .setDescription('Jenis metode pembayaran manual')
            .addChoices(
              { name: 'QRIS', value: 'QRIS' },
              { name: 'Transfer Bank', value: 'BANK_TRANSFER' },
              { name: 'E-Wallet', value: 'EWALLET' },
            )
            .setRequired(true),
        )
        .addStringOption((opt) =>
          opt
            .setName('label')
            .setDescription('Nama tampilan metode (contoh: BCA, DANA, QRIS TOKO ACIL)')
            .setMaxLength(80)
            .setRequired(true),
        )
        .addStringOption((opt) =>
          opt
            .setName('nama_tujuan')
            .setDescription('Nama pemilik rekening / merchant')
            .setMaxLength(100)
            .setRequired(true),
        )
        .addStringOption((opt) =>
          opt
            .setName('nomor_tujuan')
            .setDescription('Nomor rekening / nomor e-wallet / keterangan QRIS')
            .setMaxLength(120)
            .setRequired(true),
        )
        .addStringOption((opt) =>
          opt
            .setName('instruksi')
            .setDescription('Instruksi pembayaran opsional')
            .setMaxLength(1000)
            .setRequired(false),
        )
        .addAttachmentOption((opt) =>
          opt
            .setName('gambar_qris')
            .setDescription(
              'Upload langsung gambar QRIS (PNG/JPG/WEBP, maks. 8 MB — direkomendasikan)',
            )
            .setRequired(false),
        )
        .addStringOption((opt) =>
          opt
            .setName('qr_image_url')
            .setDescription('Alternatif URL gambar QRIS opsional (https://...)')
            .setRequired(false),
        )
        .addIntegerOption((opt) =>
          opt.setName('urutan').setDescription('Urutan tampil (default 0)').setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('toggle')
        .setDescription('Aktifkan atau nonaktifkan metode pembayaran')
        .addIntegerOption((opt) =>
          opt
            .setName('metode')
            .setDescription('Pilih metode pembayaran dari daftar')
            .setMinValue(1)
            .setAutocomplete(true)
            .setRequired(true),
        )
        .addBooleanOption((opt) =>
          opt.setName('aktif').setDescription('Status aktif').setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub.setName('daftar').setDescription('Lihat semua metode pembayaran manual yang tersimpan'),
    ),

  async autocomplete(interaction, context) {
    await respondProductAutocomplete(interaction, context);
  },

  async execute(interaction, context) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const actor = extractActorContext(interaction);
    const subcommand = interaction.options.getSubcommand(true);

    if (subcommand === 'tambah') {
      const uploadedQris = interaction.options.getAttachment('gambar_qris', false);
      let qrImageRef = interaction.options.getString('qr_image_url', false);
      if (uploadedQris) {
        qrImageRef = await saveUploadedQrisImage({
          url: uploadedQris.url,
          filename: uploadedQris.name,
          contentType: uploadedQris.contentType,
          sizeBytes: uploadedQris.size,
        });
      }

      const created = context.paymentService.createPaymentMethod(actor, {
        type: interaction.options.getString('tipe', true) as PaymentMethodType,
        label: interaction.options.getString('label', true),
        destinationName: interaction.options.getString('nama_tujuan', true),
        destinationValue: interaction.options.getString('nomor_tujuan', true),
        instructions: interaction.options.getString('instruksi', false) ?? '',
        qrImageUrl: qrImageRef,
        sortOrder: interaction.options.getInteger('urutan', false) ?? 0,
      });

      if (actor.guildId) {
        await context.panelRefresher.refresh(actor.guildId, ['PAYMENT']);
      }

      await safeReply(interaction, {
        embeds: [
          createSuccessEmbed(
            'Metode Pembayaran Ditambahkan',
            [
              `• ID: **#${created.id}**`,
              `• Tipe: **${formatPaymentTypeLabel(created.type)}**`,
              `• Label: **${created.label}**`,
              `• Penerima: **${created.destinationName}** (\`${created.destinationValue}\`)`,
              uploadedQris ? '• Gambar QRIS: **Tersimpan lokal (tidak kedaluwarsa)**' : null,
            ]
              .filter((line): line is string => line !== null)
              .join('\n'),
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    if (subcommand === 'toggle') {
      const updated = context.paymentService.togglePaymentMethod(
        actor,
        interaction.options.getInteger('metode', true),
        interaction.options.getBoolean('aktif', true),
      );
      if (actor.guildId) {
        await context.panelRefresher.refresh(actor.guildId, ['PAYMENT']);
      }

      await safeReply(interaction, {
        embeds: [
          createSuccessEmbed(
            'Status Metode Pembayaran Diperbarui',
            `Metode **#${updated.id} — ${updated.label}** kini **${updated.active ? 'Aktif' : 'Nonaktif'}**.`,
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    const methods = context.paymentService.listPaymentMethods(actor, { activeOnly: false });
    await safeReply(interaction, {
      embeds: [buildPaymentMethodsListEmbed(methods, true)],
      ephemeral: true,
    });
  },
};
