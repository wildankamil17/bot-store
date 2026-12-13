import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { buildCustomId } from '../../interactions/custom-id.js';
import type { PaymentMethodRecord } from '../../repositories/payment-repository.js';
import { GUILD_EMOJIS } from '../../utils/guild-emojis.js';
import { formatPaymentTypeLabel } from '../embeds/payment-delivery-embeds.js';

export function buildPaymentMethodSelectRows(
  orderId: number,
  methods: readonly PaymentMethodRecord[],
): Array<ActionRowBuilder<StringSelectMenuBuilder>> {
  if (methods.length === 0) {
    return [];
  }

  const select = new StringSelectMenuBuilder()
    .setCustomId(
      buildCustomId({
        domain: 'payment',
        action: 'select_method',
        entityId: String(orderId),
      }),
    )
    .setPlaceholder('Pilih metode pembayaran manual')
    .addOptions(
      methods.slice(0, 25).map((method) => ({
        label: `${method.label}`.slice(0, 100),
        value: String(method.id),
        description: `${formatPaymentTypeLabel(method.type)} • ${method.destinationName}`.slice(
          0,
          100,
        ),
      })),
    );

  return [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select)];
}

export function buildStaffPaymentReviewRows(
  orderId: number,
): Array<ActionRowBuilder<ButtonBuilder>> {
  const approveBtn = new ButtonBuilder()
    .setCustomId(
      buildCustomId({
        domain: 'payment',
        action: 'approve',
        entityId: String(orderId),
      }),
    )
    .setLabel('Setujui Pembayaran')
    .setEmoji(GUILD_EMOJIS.approved.button)
    .setStyle(ButtonStyle.Success);

  const rejectBtn = new ButtonBuilder()
    .setCustomId(
      buildCustomId({
        domain: 'payment',
        action: 'reject_modal',
        entityId: String(orderId),
      }),
    )
    .setLabel('Tolak Pembayaran')
    .setEmoji(GUILD_EMOJIS.disapprove.button)
    .setStyle(ButtonStyle.Danger);

  return [new ActionRowBuilder<ButtonBuilder>().addComponents(approveBtn, rejectBtn)];
}

export function buildManualDeliveryActionRows(
  orderId: number,
): Array<ActionRowBuilder<ButtonBuilder>> {
  const deliverBtn = new ButtonBuilder()
    .setCustomId(
      buildCustomId({
        domain: 'delivery',
        action: 'complete_modal',
        entityId: String(orderId),
      }),
    )
    .setLabel('Tandai Terkirim (Manual)')
    .setEmoji(GUILD_EMOJIS.verified.button)
    .setStyle(ButtonStyle.Primary);

  return [new ActionRowBuilder<ButtonBuilder>().addComponents(deliverBtn)];
}

export function buildCustomerConfirmReceivedRows(
  orderId: number,
): Array<ActionRowBuilder<ButtonBuilder>> {
  const confirmBtn = new ButtonBuilder()
    .setCustomId(
      buildCustomId({
        domain: 'order',
        action: 'confirm_received',
        entityId: String(orderId),
      }),
    )
    .setLabel('Konfirmasi Diterima')
    .setEmoji(GUILD_EMOJIS.approved.button)
    .setStyle(ButtonStyle.Success);

  const vouchBtn = new ButtonBuilder()
    .setCustomId(
      buildCustomId({
        domain: 'vouch',
        action: 'open_modal',
        entityId: String(orderId),
      }),
    )
    .setLabel('Beri Vouch / Rating')
    .setEmoji(GUILD_EMOJIS.thankYou.button)
    .setStyle(ButtonStyle.Primary);

  return [new ActionRowBuilder<ButtonBuilder>().addComponents(confirmBtn, vouchBtn)];
}

export function buildAutoDeliveryTicketRows(
  orderId: number,
  options: { dmSent: boolean },
): Array<ActionRowBuilder<ButtonBuilder>> {
  const confirmBtn = new ButtonBuilder()
    .setCustomId(
      buildCustomId({
        domain: 'order',
        action: 'confirm_received',
        entityId: String(orderId),
      }),
    )
    .setLabel('Konfirmasi Diterima')
    .setEmoji(GUILD_EMOJIS.approved.button)
    .setStyle(ButtonStyle.Success);

  const vouchBtn = new ButtonBuilder()
    .setCustomId(
      buildCustomId({
        domain: 'vouch',
        action: 'open_modal',
        entityId: String(orderId),
      }),
    )
    .setLabel('Beri Vouch / Rating')
    .setEmoji(GUILD_EMOJIS.thankYou.button)
    .setStyle(ButtonStyle.Primary);

  const resendDmBtn = new ButtonBuilder()
    .setCustomId(
      buildCustomId({
        domain: 'delivery',
        action: 'resend_dm',
        entityId: String(orderId),
      }),
    )
    .setLabel('Kirim Ulang ke DM')
    .setEmoji(GUILD_EMOJIS.paymentMobile.button)
    .setStyle(options.dmSent ? ButtonStyle.Secondary : ButtonStyle.Primary);

  if (options.dmSent) {
    return [new ActionRowBuilder<ButtonBuilder>().addComponents(confirmBtn, vouchBtn, resendDmBtn)];
  }

  const revealCodeBtn = new ButtonBuilder()
    .setCustomId(
      buildCustomId({
        domain: 'delivery',
        action: 'reveal_code',
        entityId: String(orderId),
      }),
    )
    .setLabel('Lihat Kode (Privat)')
    .setEmoji(GUILD_EMOJIS.shield.button)
    .setStyle(ButtonStyle.Secondary);

  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(resendDmBtn, revealCodeBtn),
    new ActionRowBuilder<ButtonBuilder>().addComponents(confirmBtn, vouchBtn),
  ];
}

export function buildRevealCodeFallbackRows(
  orderId: number,
): Array<ActionRowBuilder<ButtonBuilder>> {
  const revealCodeBtn = new ButtonBuilder()
    .setCustomId(
      buildCustomId({
        domain: 'delivery',
        action: 'reveal_code',
        entityId: String(orderId),
      }),
    )
    .setLabel('Lihat Kode (Privat)')
    .setEmoji(GUILD_EMOJIS.shield.button)
    .setStyle(ButtonStyle.Secondary);

  return [new ActionRowBuilder<ButtonBuilder>().addComponents(revealCodeBtn)];
}

export function buildBuyerOrderCodeRecoveryRows(
  orderId: number,
): Array<ActionRowBuilder<ButtonBuilder>> {
  const resendDmBtn = new ButtonBuilder()
    .setCustomId(
      buildCustomId({
        domain: 'delivery',
        action: 'resend_dm',
        entityId: String(orderId),
      }),
    )
    .setLabel('Kirim Ulang Kode ke DM')
    .setEmoji(GUILD_EMOJIS.paymentMobile.button)
    .setStyle(ButtonStyle.Primary);

  const revealCodeBtn = new ButtonBuilder()
    .setCustomId(
      buildCustomId({
        domain: 'delivery',
        action: 'reveal_code',
        entityId: String(orderId),
      }),
    )
    .setLabel('Lihat Kode (Privat)')
    .setEmoji(GUILD_EMOJIS.shield.button)
    .setStyle(ButtonStyle.Secondary);

  return [new ActionRowBuilder<ButtonBuilder>().addComponents(resendDmBtn, revealCodeBtn)];
}

export function buildRejectPaymentModal(orderId: number): ModalBuilder {
  const reasonInput = new TextInputBuilder()
    .setCustomId('rejection_reason')
    .setLabel('Alasan Penolakan Pembayaran (Wajib)')
    .setPlaceholder('Contoh: Nominal transfer tidak sesuai atau bukti belum terbaca jelas.')
    .setStyle(TextInputStyle.Paragraph)
    .setMinLength(5)
    .setMaxLength(500)
    .setRequired(true);

  return new ModalBuilder()
    .setCustomId(
      buildCustomId({
        domain: 'payment',
        action: 'reject_submit',
        entityId: String(orderId),
      }),
    )
    .setTitle('Tolak Bukti Pembayaran')
    .addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(reasonInput));
}

export function buildManualDeliveryModal(orderId: number): ModalBuilder {
  const summaryInput = new TextInputBuilder()
    .setCustomId('delivery_summary')
    .setLabel('Ringkasan Pengiriman (Tanpa Credential)')
    .setPlaceholder('Contoh: Gamepass sudah dikirim ke akun Roblox tujuan.')
    .setStyle(TextInputStyle.Paragraph)
    .setMinLength(5)
    .setMaxLength(1000)
    .setRequired(true);

  const referenceInput = new TextInputBuilder()
    .setCustomId('delivery_reference')
    .setLabel('Referensi Pengiriman (Opsional)')
    .setPlaceholder('Contoh: ID transaksi / catatan non-rahasia')
    .setStyle(TextInputStyle.Short)
    .setMaxLength(200)
    .setRequired(false);

  return new ModalBuilder()
    .setCustomId(
      buildCustomId({
        domain: 'delivery',
        action: 'complete_submit',
        entityId: String(orderId),
      }),
    )
    .setTitle('Catat Pengiriman Manual')
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(summaryInput),
      new ActionRowBuilder<TextInputBuilder>().addComponents(referenceInput),
    );
}
