import { ActionRowBuilder, ModalBuilder, TextInputBuilder, TextInputStyle } from 'discord.js';
import { buildCustomId } from '../../interactions/custom-id.js';
import type { ProductRecord, ProductVariantRecord } from '../../repositories/catalog-repository.js';
import type { OrderRecord } from '../../repositories/order-repository.js';

/**
 * Pre-ticket popup form shown before creating an Order ticket from Panel Kode / Katalog.
 * Asks: Jumlah Beli, Username Roblox (optional unless required by product), and Catatan Tambahan.
 */
export function buildOrderPreTicketModal(params: {
  product: ProductRecord;
  variant: ProductVariantRecord | null;
  defaultQuantity?: number;
}): ModalBuilder {
  const variantToken = params.variant ? String(params.variant.id) : '0';
  const defaultQty = Math.max(1, params.defaultQuantity ?? 1);
  const titleSuffix = params.variant
    ? `${params.product.name} (${params.variant.name})`
    : params.product.name;

  const isCodeProduct = params.product.deliveryMode === 'AUTO';

  const qtyInput = new TextInputBuilder()
    .setCustomId('order_quantity')
    .setLabel(isCodeProduct ? 'Jumlah Kode yang Mau Dibeli' : 'Jumlah yang Mau Dibeli')
    .setValue(String(defaultQty))
    .setPlaceholder(isCodeProduct ? 'Contoh: 1, 2, 5, dst.' : 'Contoh: 1, 100, 1000, dst.')
    .setStyle(TextInputStyle.Short)
    .setMinLength(1)
    .setMaxLength(7)
    .setRequired(true);

  const rows: Array<ActionRowBuilder<TextInputBuilder>> = [
    new ActionRowBuilder<TextInputBuilder>().addComponents(qtyInput),
  ];

  // For AUTO code products, ONLY ask quantity (no username / extra note needed).
  if (!isCodeProduct) {
    const robloxInput = new TextInputBuilder()
      .setCustomId('roblox_username')
      .setLabel(
        params.product.requiresRobloxCheck
          ? 'Username Roblox (Wajib)'
          : 'Username Roblox (Opsional)',
      )
      .setPlaceholder(
        params.product.requiresRobloxCheck
          ? 'Masukkan username Roblox kamu (tanpa @)'
          : 'Contoh: WillNotSeng (kosongkan jika tidak perlu)',
      )
      .setStyle(TextInputStyle.Short)
      .setMaxLength(60)
      .setRequired(params.product.requiresRobloxCheck);

    const noteInput = new TextInputBuilder()
      .setCustomId('buyer_note')
      .setLabel('Catatan Tambahan (Opsional)')
      .setPlaceholder('Contoh: request khusus / catatan untuk staff (kosongkan jika tidak ada)')
      .setStyle(TextInputStyle.Paragraph)
      .setMaxLength(400)
      .setRequired(false);

    rows.push(
      new ActionRowBuilder<TextInputBuilder>().addComponents(robloxInput),
      new ActionRowBuilder<TextInputBuilder>().addComponents(noteInput),
    );
  }

  return new ModalBuilder()
    .setCustomId(
      buildCustomId({
        domain: 'order',
        action: 'ticket_submit',
        entityId: `${params.product.id}_${variantToken}`,
      }),
    )
    .setTitle(`Form Order — ${titleSuffix}`.slice(0, 45))
    .addComponents(...rows);
}

/**
 * Pre-ticket popup form shown before creating a Support ticket.
 */
export function buildSupportPreTicketModal(): ModalBuilder {
  const topicInput = new TextInputBuilder()
    .setCustomId('support_topic')
    .setLabel('Topik / Keperluan Support')
    .setPlaceholder('Contoh: Kendala pembayaran / Tanya stok / Bantuan order')
    .setStyle(TextInputStyle.Short)
    .setMinLength(3)
    .setMaxLength(120)
    .setRequired(true);

  const orderCodeInput = new TextInputBuilder()
    .setCustomId('support_order_code')
    .setLabel('Kode Order Terkait (Opsional)')
    .setPlaceholder('Contoh: kode-redeem-budi-001 (kosongkan jika bukan tentang order)')
    .setStyle(TextInputStyle.Short)
    .setMaxLength(80)
    .setRequired(false);

  const detailsInput = new TextInputBuilder()
    .setCustomId('support_details')
    .setLabel('Jelaskan Kendala / Pertanyaan Kamu')
    .setPlaceholder('Ceritakan singkat kendala kamu supaya staff bisa langsung bantu.')
    .setStyle(TextInputStyle.Paragraph)
    .setMinLength(5)
    .setMaxLength(800)
    .setRequired(true);

  return new ModalBuilder()
    .setCustomId(buildCustomId({ domain: 'support', action: 'open_submit' }))
    .setTitle('Form Ticket Support — TOKO ACIL')
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(topicInput),
      new ActionRowBuilder<TextInputBuilder>().addComponents(orderCodeInput),
      new ActionRowBuilder<TextInputBuilder>().addComponents(detailsInput),
    );
}

/**
 * Pre-ticket popup form shown when a buyer clicks "Klaim Garansi" from their DM receipt.
 */
export function buildWarrantyClaimModal(order: OrderRecord): ModalBuilder {
  const issueInput = new TextInputBuilder()
    .setCustomId('warranty_issue')
    .setLabel('Kendala yang Dialami')
    .setPlaceholder('Contoh: Kode invalid / sudah terpakai / pesanan belum masuk')
    .setStyle(TextInputStyle.Short)
    .setMinLength(3)
    .setMaxLength(150)
    .setRequired(true);

  const chronologyInput = new TextInputBuilder()
    .setCustomId('warranty_chronology')
    .setLabel('Kronologi / Detail Kejadian')
    .setPlaceholder('Jelaskan kapan dicoba, pesan error yang muncul, dan detail lainnya.')
    .setStyle(TextInputStyle.Paragraph)
    .setMinLength(5)
    .setMaxLength(800)
    .setRequired(true);

  const extraInput = new TextInputBuilder()
    .setCustomId('warranty_extra')
    .setLabel('Catatan / Bukti Tambahan (Opsional)')
    .setPlaceholder('Contoh: Screenshot error akan saya kirim langsung di ticket')
    .setStyle(TextInputStyle.Short)
    .setMaxLength(300)
    .setRequired(false);

  return new ModalBuilder()
    .setCustomId(
      buildCustomId({
        domain: 'warranty',
        action: 'claim_submit',
        entityId: String(order.id),
      }),
    )
    .setTitle(`Klaim Garansi — ${order.orderCode}`.slice(0, 45))
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(issueInput),
      new ActionRowBuilder<TextInputBuilder>().addComponents(chronologyInput),
      new ActionRowBuilder<TextInputBuilder>().addComponents(extraInput),
    );
}
