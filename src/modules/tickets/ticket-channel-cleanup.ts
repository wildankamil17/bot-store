import { ChannelType, type Client, type TextChannel } from 'discord.js';
import type { Logger } from 'pino';
import { createStoreEmbed } from '../../ui/embeds/base-embed.js';
import { STORE_BRAND, formatWib } from '../../utils/format.js';
import {
  buildTicketTranscriptAttachment,
  fetchAllTicketMessages,
  type TranscriptMessageEntry,
} from './ticket-html-transcript.js';

export interface ArchiveAndDeleteTicketParams {
  client: Client;
  logger: Logger;
  logChannelId: string | null;
  ticketChannelId: string;
  title: string;
  summaryLines: readonly string[];
  deletedByDiscordId: string;
  reason: string;
}

function sanitizeTranscriptLine(content: string): string {
  const trimmed = content.trim();
  if (!trimmed) {
    return '[lampiran/embed]';
  }
  // Never leak code blocks or potential digital item codes into the public/admin log channel.
  if (trimmed.includes('```')) {
    return '[pesan berisi blok kode, disensor demi keamanan]';
  }
  return trimmed.replace(/\s+/g, ' ').slice(0, 120);
}

export async function archiveAndDeleteTicketChannel(
  params: ArchiveAndDeleteTicketParams,
): Promise<{ logged: boolean; deleted: boolean; transcriptFilename?: string }> {
  let ticketChannel: TextChannel | null = null;
  try {
    const fetched = await params.client.channels.fetch(params.ticketChannelId);
    if (fetched && fetched.type === ChannelType.GuildText) {
      ticketChannel = fetched as TextChannel;
    }
  } catch (error) {
    params.logger.warn(
      { err: error, ticketChannelId: params.ticketChannelId },
      'Could not fetch ticket channel before deletion',
    );
  }

  let fetchedMessages: TranscriptMessageEntry[] = [];
  if (ticketChannel) {
    try {
      fetchedMessages = await fetchAllTicketMessages(ticketChannel);
    } catch (error) {
      params.logger.warn(
        { err: error, ticketChannelId: params.ticketChannelId },
        'Could not fetch full message history for HTML ticket transcript',
      );
    }
  }

  const transcriptLines = fetchedMessages
    .filter((msg) => !msg.isBot || msg.content.trim().length > 0)
    .slice(-10)
    .map((msg) => `• <@${msg.authorId}>: ${sanitizeTranscriptLine(msg.content)}`);

  let logged = false;
  let transcriptFilename: string | undefined;

  if (params.logChannelId) {
    try {
      const fetchedLog = await params.client.channels.fetch(params.logChannelId);
      if (fetchedLog && fetchedLog.type === ChannelType.GuildText) {
        const archivedAtIso = new Date().toISOString();
        const htmlTranscript = buildTicketTranscriptAttachment({
          title: params.title,
          channelName: ticketChannel?.name ?? params.ticketChannelId,
          channelId: params.ticketChannelId,
          summaryLines: params.summaryLines,
          deletedByLabel: `User #${params.deletedByDiscordId}`,
          archivedAtIso,
          messages: fetchedMessages,
        });
        transcriptFilename = htmlTranscript.filename;

        const embed = createStoreEmbed({
          title: `${STORE_BRAND.name} | Arsip & Hapus Ticket (${params.title})`,
          description: [
            ...params.summaryLines,
            `• **Dihapus oleh:** <@${params.deletedByDiscordId}>`,
            `• **Waktu Hapus:** ${formatWib(archivedAtIso)}`,
            `• **Transkrip Lengkap:** \`${htmlTranscript.filename}\` (${fetchedMessages.length} pesan, unduh & buka di browser)`,
          ].join('\n'),
        });

        if (transcriptLines.length > 0) {
          embed.addFields({
            name: 'Ringkasan Pesan Terakhir',
            value: transcriptLines.join('\n').slice(0, 1024),
            inline: false,
          });
        }

        await (fetchedLog as TextChannel).send({
          embeds: [embed],
          files: [htmlTranscript.attachment],
        });
        logged = true;
      }
    } catch (error) {
      params.logger.warn(
        { err: error, logChannelId: params.logChannelId },
        'Failed to post HTML ticket archive summary to log channel',
      );
    }
  }

  let deleted = false;
  if (ticketChannel) {
    try {
      await ticketChannel.delete(params.reason);
      deleted = true;
    } catch (error) {
      params.logger.warn(
        { err: error, ticketChannelId: params.ticketChannelId },
        'Failed to delete Discord ticket channel',
      );
    }
  }

  return { logged, deleted, transcriptFilename };
}
