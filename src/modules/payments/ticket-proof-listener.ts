import type { Message } from 'discord.js';
import type { CommandContext } from '../../commands/types.js';
import type { GuildSettingsRepository } from '../../repositories/guild-settings-repository.js';
import type { ActorContext } from '../../services/permission-service.js';
import { createErrorEmbed, createSuccessEmbed } from '../../ui/embeds/base-embed.js';
import { AppError } from '../../utils/errors.js';
import { notifyPaymentSubmitted } from './channel-notifier.js';

export type TicketProofMessageResult =
  | {
      handled: false;
      reason: 'IGNORED' | 'NOT_ORDER_TICKET' | 'NOT_ORDER_OWNER' | 'NOT_AWAITING_PAYMENT';
    }
  | { handled: true; outcome: 'SUBMITTED' | 'REJECTED_INVALID'; orderCode: string };

export interface TicketProofMessageLike {
  id: string;
  guildId: string | null;
  channelId: string;
  content: string;
  author: { id: string; bot: boolean };
  guild?: { ownerId?: string | null } | null;
  member?: { roles?: { cache?: { keys(): IterableIterator<string> } } } | null;
  attachments: {
    size: number;
    first():
      | {
          url: string;
          name: string;
          contentType: string | null;
          size: number;
        }
      | undefined;
  };
  reply: (options: Parameters<Message['reply']>[0]) => Promise<unknown>;
}

function buildActorFromMessage(message: TicketProofMessageLike): ActorContext {
  const roleIds: string[] = [];
  if (message.member?.roles?.cache) {
    for (const roleId of message.member.roles.cache.keys()) {
      roleIds.push(roleId);
    }
  }
  return {
    userId: message.author.id,
    guildId: message.guildId,
    guildOwnerId: message.guild?.ownerId ?? null,
    roleIds,
  };
}

export async function handleTicketPaymentProofMessage(params: {
  message: TicketProofMessageLike;
  targetGuildId: string;
  context: CommandContext;
  settingsRepo: GuildSettingsRepository;
}): Promise<TicketProofMessageResult> {
  const { message, targetGuildId, context, settingsRepo } = params;

  if (
    message.author.bot ||
    !message.guildId ||
    message.guildId !== targetGuildId ||
    message.attachments.size === 0
  ) {
    return { handled: false, reason: 'IGNORED' };
  }

  const actor = buildActorFromMessage(message);
  const order = context.orderService.findOrderByTicketChannelId(actor, message.channelId);
  if (!order) {
    return { handled: false, reason: 'NOT_ORDER_TICKET' };
  }

  if (order.customerDiscordId !== message.author.id) {
    return { handled: false, reason: 'NOT_ORDER_OWNER' };
  }

  if (order.status !== 'PENDING_PAYMENT' && order.status !== 'PAYMENT_REJECTED') {
    return { handled: false, reason: 'NOT_AWAITING_PAYMENT' };
  }

  const firstAttachment = message.attachments.first();
  if (!firstAttachment) {
    return { handled: false, reason: 'IGNORED' };
  }

  const trimmedNote = message.content.trim();
  const note = trimmedNote.length > 0 ? trimmedNote.slice(0, 500) : null;

  try {
    const result = context.paymentService.submitPaymentProof(actor, {
      orderId: order.id,
      messageId: message.id,
      attachment: {
        url: firstAttachment.url,
        filename: firstAttachment.name,
        contentType: firstAttachment.contentType,
        sizeBytes: firstAttachment.size,
      },
      note,
    });

    const selectedMethod = result.order.paymentMethodId
      ? context.paymentRepo.findMethodById(result.order.paymentMethodId)
      : null;

    await notifyPaymentSubmitted({
      client: context.client,
      logger: context.logger,
      settingsRepo,
      order: result.order,
      submission: result.submission,
      paymentProofLogChannelId: context.paymentProofLogChannelId,
      paymentMethodLabel: selectedMethod
        ? `${selectedMethod.label} (${selectedMethod.destinationName})`
        : null,
    });

    await message.reply({
      embeds: [
        createSuccessEmbed(
          `Bukti Pembayaran Diterima — ${result.order.orderCode}`,
          'Terima kasih! Bukti pembayaran Anda sudah otomatis diteruskan ke channel konfirmasi pembayaran admin/staff **TOKO ACIL**.\n\nMohon tunggu sebentar sampai staff selesai memverifikasi pembayaran Anda.',
        ),
      ],
    });

    return { handled: true, outcome: 'SUBMITTED', orderCode: result.order.orderCode };
  } catch (error) {
    if (error instanceof AppError) {
      await message.reply({
        embeds: [createErrorEmbed('Bukti Pembayaran Belum Valid', error.userMessage)],
      });
      return { handled: true, outcome: 'REJECTED_INVALID', orderCode: order.orderCode };
    }
    throw error;
  }
}
