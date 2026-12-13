import { AttachmentBuilder, ChannelType, type Client, type TextChannel } from 'discord.js';
import type { Logger } from 'pino';
import type { OrderRecord } from '../../repositories/order-repository.js';
import type { PaymentSubmissionRecord } from '../../repositories/payment-repository.js';
import {
  createErrorEmbed,
  createStoreEmbed,
  createSuccessEmbed,
} from '../../ui/embeds/base-embed.js';
import { formatIdr, formatWib } from '../../utils/format.js';
import { GUILD_EMOJIS } from '../../utils/guild-emojis.js';

const MAX_REUPLOAD_BYTES = 8 * 1024 * 1024;
const MAX_TRACKED_LOG_ENTRIES = 500;

interface TrackedProofLogEntry {
  channelId: string;
  messageId: string;
  order: OrderRecord;
  submission: PaymentSubmissionRecord;
  paymentMethodLabel: string | null;
  reuploadedFilename: string | null;
  isPdf: boolean;
}

const trackedProofLogsByOrderId = new Map<number, TrackedProofLogEntry>();

function rememberProofLogEntry(orderId: number, entry: TrackedProofLogEntry): void {
  if (trackedProofLogsByOrderId.size >= MAX_TRACKED_LOG_ENTRIES) {
    const oldestKey = trackedProofLogsByOrderId.keys().next().value;
    if (oldestKey !== undefined) {
      trackedProofLogsByOrderId.delete(oldestKey);
    }
  }
  trackedProofLogsByOrderId.set(orderId, entry);
}

function inferSafeFilename(
  attachmentUrl: string,
  submissionId: number,
  orderCode: string,
  contentType?: string | null,
): {
  filename: string;
  isPdf: boolean;
} {
  const mime = (contentType ?? '').toLowerCase();
  let urlPath = attachmentUrl.toLowerCase();
  try {
    urlPath = new URL(attachmentUrl).pathname.toLowerCase();
  } catch {
    // Keep raw lowercase URL string
  }

  const isPdf = mime.includes('pdf') || urlPath.endsWith('.pdf');
  const ext = isPdf
    ? '.pdf'
    : mime.includes('png') || urlPath.endsWith('.png')
      ? '.png'
      : mime.includes('webp') || urlPath.endsWith('.webp')
        ? '.webp'
        : '.jpg';
  const slug = orderCode.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 48);
  return {
    filename: `bukti-${slug}-sub${submissionId}${ext}`,
    isPdf,
  };
}

async function downloadProofAttachment(
  submission: PaymentSubmissionRecord,
  orderCode: string,
  logger: Logger,
): Promise<{ file: AttachmentBuilder; filename: string; isPdf: boolean } | null> {
  try {
    const response = await fetch(submission.attachmentUrl, {
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      logger.warn(
        { status: response.status, submissionId: submission.id },
        'Could not download payment proof for permanent re-upload; falling back to source URL',
      );
      return null;
    }

    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.byteLength === 0 || buffer.byteLength > MAX_REUPLOAD_BYTES) {
      return null;
    }

    const { filename, isPdf } = inferSafeFilename(
      submission.attachmentUrl,
      submission.id,
      orderCode,
      response.headers.get('content-type'),
    );

    return {
      file: new AttachmentBuilder(buffer, { name: filename }),
      filename,
      isPdf,
    };
  } catch (error) {
    logger.warn(
      { err: error, submissionId: submission.id },
      'Failed downloading payment proof buffer for log re-upload; falling back to URL',
    );
    return null;
  }
}

export function buildPaymentProofLogEmbed(params: {
  order: OrderRecord;
  submission: PaymentSubmissionRecord;
  paymentMethodLabel?: string | null;
  imageUrl?: string | null;
  status:
    | { kind: 'SUBMITTED' }
    | { kind: 'APPROVED'; staffDiscordId: string; decidedAtIso: string }
    | { kind: 'REJECTED'; staffDiscordId: string; reason: string; decidedAtIso: string };
}) {
  const { order, submission, status } = params;
  const productDisplay = order.variantSnapshot
    ? `${order.productSnapshot} (${order.variantSnapshot})`
    : order.productSnapshot;
  const qtySuffix = order.quantity > 1 ? ` ×${order.quantity}` : '';
  const totalDisplay =
    order.totalPrice > 0 ? formatIdr(order.totalPrice) : 'Sesuai Pricelist (Manual)';

  const statusLine =
    status.kind === 'APPROVED'
      ? `${GUILD_EMOJIS.approved.tag} **Status:** **DISETUJUI (LUNAS)** oleh <@${status.staffDiscordId}> • ${formatWib(status.decidedAtIso)}`
      : status.kind === 'REJECTED'
        ? `${GUILD_EMOJIS.disapprove.tag} **Status:** **DITOLAK** oleh <@${status.staffDiscordId}> • ${formatWib(status.decidedAtIso)}`
        : `${GUILD_EMOJIS.timer.tag} **Status:** **Menunggu Verifikasi Staff**`;

  const lines = [
    statusLine,
    status.kind === 'REJECTED'
      ? `${GUILD_EMOJIS.warning.tag} **Alasan Tolak:** ${status.reason}`
      : null,
    '',
    `${GUILD_EMOJIS.ticket.tag} **Kode Order:** \`${order.orderCode}\` _(Submission #${submission.id})_`,
    `${GUILD_EMOJIS.member.tag} **Pembeli:** <@${order.customerDiscordId}> (\`${order.customerDiscordId}\`)`,
    `${GUILD_EMOJIS.cart.tag} **Produk:** **${productDisplay}**${qtySuffix}`,
    `${GUILD_EMOJIS.payments.tag} **Total Tagihan:** **${totalDisplay}**`,
    params.paymentMethodLabel
      ? `${GUILD_EMOJIS.creditCard.tag} **Metode Bayar:** ${params.paymentMethodLabel}`
      : null,
    submission.amountClaimed !== null
      ? `${GUILD_EMOJIS.pricetag.tag} **Nominal Diklaim:** **${formatIdr(submission.amountClaimed)}**`
      : null,
    submission.note ? `${GUILD_EMOJIS.report.tag} **Catatan Pembeli:** ${submission.note}` : null,
    order.ticketChannelId
      ? `${GUILD_EMOJIS.ticketAlt.tag} **Ticket:** <#${order.ticketChannelId}>`
      : null,
    `${GUILD_EMOJIS.timer.tag} **Waktu Upload:** ${formatWib(submission.createdAt)}`,
    `${GUILD_EMOJIS.link.tag} **Sumber Asli:** [Lihat Lampiran](${submission.attachmentUrl})`,
  ].filter((line): line is string => line !== null);

  const title =
    status.kind === 'APPROVED'
      ? `Log Pembayaran [LUNAS] — ${order.orderCode}`
      : status.kind === 'REJECTED'
        ? `Log Pembayaran [DITOLAK] — ${order.orderCode}`
        : `Log Bukti Pembayaran — ${order.orderCode}`;

  const embed =
    status.kind === 'APPROVED'
      ? createSuccessEmbed(title, lines.join('\n'))
      : status.kind === 'REJECTED'
        ? createErrorEmbed(title, lines.join('\n'))
        : createStoreEmbed({
            title,
            description: lines.join('\n'),
          });

  if (params.imageUrl) {
    embed.setImage(params.imageUrl);
  }

  return embed;
}

/**
 * Posts a permanent payment proof archive entry (with the buyer's transfer photo/PDF re-uploaded
 * as a Discord attachment so it survives even after the order ticket channel is deleted).
 */
export async function logPaymentProofArchive(params: {
  client: Client;
  logger: Logger;
  channelId: string | null | undefined;
  order: OrderRecord;
  submission: PaymentSubmissionRecord;
  paymentMethodLabel?: string | null;
}): Promise<{ logged: boolean; messageId: string | null }> {
  if (!params.channelId) {
    return { logged: false, messageId: null };
  }

  try {
    const channel = await params.client.channels.fetch(params.channelId);
    if (!channel || channel.type !== ChannelType.GuildText) {
      return { logged: false, messageId: null };
    }

    const downloaded = await downloadProofAttachment(
      params.submission,
      params.order.orderCode,
      params.logger,
    );

    const isPdfFallback = inferSafeFilename(
      params.submission.attachmentUrl,
      params.submission.id,
      params.order.orderCode,
    ).isPdf;
    const isPdf = downloaded ? downloaded.isPdf : isPdfFallback;
    const imageUrl = isPdf
      ? null
      : downloaded
        ? `attachment://${downloaded.filename}`
        : params.submission.attachmentUrl;

    const embed = buildPaymentProofLogEmbed({
      order: params.order,
      submission: params.submission,
      paymentMethodLabel: params.paymentMethodLabel,
      imageUrl,
      status: { kind: 'SUBMITTED' },
    });

    const sent = await (channel as TextChannel).send({
      embeds: [embed],
      files: downloaded ? [downloaded.file] : [],
      allowedMentions: { parse: [] },
    });

    rememberProofLogEntry(params.order.id, {
      channelId: params.channelId,
      messageId: sent.id,
      order: params.order,
      submission: params.submission,
      paymentMethodLabel: params.paymentMethodLabel ?? null,
      reuploadedFilename: downloaded?.filename ?? null,
      isPdf,
    });

    params.logger.info(
      {
        orderCode: params.order.orderCode,
        submissionId: params.submission.id,
        channelId: params.channelId,
        messageId: sent.id,
        reuploaded: Boolean(downloaded),
      },
      'Archived payment transfer proof to payment proof log channel',
    );
    return { logged: true, messageId: sent.id };
  } catch (error) {
    params.logger.warn(
      { err: error, orderCode: params.order.orderCode, channelId: params.channelId },
      'Failed to post payment proof archive log',
    );
    return { logged: false, messageId: null };
  }
}

/**
 * Updates the existing payment proof archive card in-place when staff approves or rejects payment
 * (falls back to posting a concise status note if the bot restarted since proof submission).
 */
export async function updatePaymentProofLogStatus(params: {
  client: Client;
  logger: Logger;
  channelId: string | null | undefined;
  order: OrderRecord;
  decision: 'APPROVED' | 'REJECTED';
  staffDiscordId: string;
  reason?: string;
}): Promise<boolean> {
  if (!params.channelId) {
    return false;
  }

  const decidedAtIso = new Date().toISOString();
  const tracked = trackedProofLogsByOrderId.get(params.order.id);

  try {
    const channel = await params.client.channels.fetch(params.channelId);
    if (!channel || channel.type !== ChannelType.GuildText) {
      return false;
    }
    const textChannel = channel as TextChannel;

    if (tracked && tracked.channelId === params.channelId) {
      try {
        const msg = await textChannel.messages.fetch(tracked.messageId);
        // Preserve the already-uploaded permanent attachment image URL on the Discord message.
        const permanentAttachmentUrl = !tracked.isPdf
          ? (msg.attachments.first()?.url ??
            (tracked.reuploadedFilename ? `attachment://${tracked.reuploadedFilename}` : null))
          : null;

        const updatedEmbed = buildPaymentProofLogEmbed({
          order: params.order,
          submission: tracked.submission,
          paymentMethodLabel: tracked.paymentMethodLabel,
          imageUrl: permanentAttachmentUrl,
          status:
            params.decision === 'APPROVED'
              ? { kind: 'APPROVED', staffDiscordId: params.staffDiscordId, decidedAtIso }
              : {
                  kind: 'REJECTED',
                  staffDiscordId: params.staffDiscordId,
                  reason: params.reason ?? '-',
                  decidedAtIso,
                },
        });

        await msg.edit({
          embeds: [updatedEmbed],
          allowedMentions: { parse: [] },
        });
        return true;
      } catch (editError) {
        params.logger.warn(
          { err: editError, orderCode: params.order.orderCode, messageId: tracked.messageId },
          'Could not edit existing payment proof log message; posting status note instead',
        );
      }
    }

    // Fallback note if bot restarted or original message was pruned
    const noteEmbed =
      params.decision === 'APPROVED'
        ? createSuccessEmbed(
            `Update Log Pembayaran [LUNAS] — ${params.order.orderCode}`,
            [
              `${GUILD_EMOJIS.approved.tag} Pembayaran untuk \`${params.order.orderCode}\` (<@${params.order.customerDiscordId}>) **DISETUJUI** oleh <@${params.staffDiscordId}>.`,
              `${GUILD_EMOJIS.payments.tag} **Nominal:** **${formatIdr(params.order.totalPrice)}** • ${formatWib(decidedAtIso)}`,
            ].join('\n'),
          )
        : createErrorEmbed(
            `Update Log Pembayaran [DITOLAK] — ${params.order.orderCode}`,
            [
              `${GUILD_EMOJIS.disapprove.tag} Bukti pembayaran untuk \`${params.order.orderCode}\` (<@${params.order.customerDiscordId}>) **DITOLAK** oleh <@${params.staffDiscordId}>.`,
              `${GUILD_EMOJIS.warning.tag} **Alasan:** ${params.reason ?? '-'}`,
              `${GUILD_EMOJIS.timer.tag} **Waktu:** ${formatWib(decidedAtIso)}`,
            ].join('\n'),
          );

    await textChannel.send({
      embeds: [noteEmbed],
      allowedMentions: { parse: [] },
    });
    return true;
  } catch (error) {
    params.logger.warn(
      { err: error, orderCode: params.order.orderCode, channelId: params.channelId },
      'Failed to update payment proof log status',
    );
    return false;
  }
}
