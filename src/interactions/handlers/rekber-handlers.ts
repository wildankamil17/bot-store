import { ChannelType, MessageFlags, type Guild, type TextChannel } from 'discord.js';
import type { CommandContext } from '../../commands/types.js';
import {
  buildRekberPreTicketModal,
  buildRekberTicketButtons,
  buildRekberTicketCard,
  createRekberTicketChannel,
} from '../../modules/rekber/rekber-ui.js';
import {
  buildTicketTranscriptAttachment,
  fetchAllTicketMessages,
  type TranscriptMessageEntry,
} from '../../modules/tickets/ticket-html-transcript.js';
import type { GuildSettingsRepository } from '../../repositories/guild-settings-repository.js';
import type { RekberFeePayer, RekberTicketRecord } from '../../repositories/rekber-repository.js';
import { computeRekberTotals } from '../../services/rekber-service.js';
import {
  createErrorEmbed,
  createStoreEmbed,
  createSuccessEmbed,
} from '../../ui/embeds/base-embed.js';
import { ValidationError } from '../../utils/errors.js';
import { formatIdr } from '../../utils/format.js';
import { GUILD_EMOJIS } from '../../utils/guild-emojis.js';
import { getComponentRouteKey, type ParsedCustomId } from '../custom-id.js';
import { extractActorContext, safeReply } from '../reply.js';
import type { ComponentInteractionHandler, ModalInteractionHandler } from '../router.js';

function parseRekberId(raw: string | undefined): number {
  const id = Number.parseInt(raw ?? '', 10);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new ValidationError('Invalid rekber ID', 'ID tiket rekber tidak valid.');
  }
  return id;
}

function parseRupiahInput(raw: string): number {
  const digits = raw.replace(/^[Rr][Pp]\s*/, '').replace(/[.,\s_]/g, '');
  if (!/^\d+$/.test(digits)) {
    throw new ValidationError(
      `Invalid Rupiah amount: ${raw}`,
      'Nominal transaksi harus berupa angka Rupiah yang valid. Contoh: `250000`.',
    );
  }
  return Number.parseInt(digits, 10);
}

function parseFeePayerInput(raw: string): RekberFeePayer {
  const lower = raw.trim().toLowerCase();
  if (lower.includes('penjual') || lower.includes('seller')) {
    return 'SELLER';
  }
  if (lower.includes('bagi') || lower.includes('split') || lower.includes('50')) {
    return 'SPLIT';
  }
  return 'BUYER';
}

async function resolveCounterpartyMember(
  guild: Guild,
  rawInput: string,
): Promise<{ id: string; username: string } | null> {
  const trimmed = rawInput.trim();
  const mentionOrIdMatch = /^(?:<@!?)?(\d{17,20})>?$/.exec(trimmed);
  if (mentionOrIdMatch?.[1]) {
    const member = await guild.members.fetch(mentionOrIdMatch[1]).catch(() => null);
    if (member && !member.user.bot) {
      return { id: member.id, username: member.user.username };
    }
    return null;
  }

  const cleanUsername = trimmed.replace(/^@/, '').toLowerCase();
  if (!cleanUsername) {
    return null;
  }

  const results = await guild.members.search({ query: cleanUsername, limit: 10 }).catch(() => null);
  if (!results || results.size === 0) {
    return null;
  }

  const exact = results.find(
    (m) =>
      !m.user.bot &&
      (m.user.username.toLowerCase() === cleanUsername ||
        m.displayName.toLowerCase() === cleanUsername),
  );
  const candidate = exact ?? results.find((m) => !m.user.bot) ?? null;
  return candidate ? { id: candidate.id, username: candidate.user.username } : null;
}

async function updateRekberCardMessage(params: {
  context: CommandContext;
  settingsRepo: GuildSettingsRepository;
  ticket: RekberTicketRecord;
}): Promise<void> {
  const { context, settingsRepo, ticket } = params;
  if (!ticket.ticketChannelId || !ticket.panelMessageId) {
    return;
  }
  const settings = settingsRepo.findByGuildId(ticket.guildId);
  try {
    const channel = await context.client.channels.fetch(ticket.ticketChannelId);
    if (!channel || !('messages' in channel)) {
      return;
    }
    const msg = await channel.messages.fetch(ticket.panelMessageId);
    await msg.edit({
      embeds: [buildRekberTicketCard(ticket, settings)],
      components: buildRekberTicketButtons(ticket),
    });
  } catch (error) {
    context.logger.warn(
      { err: error, rekberCode: ticket.rekberCode },
      'Failed to refresh rekber card message',
    );
  }
}

async function sendRekberArchiveLog(params: {
  context: CommandContext;
  settingsRepo: GuildSettingsRepository;
  ticket: RekberTicketRecord;
}): Promise<void> {
  const { context, settingsRepo, ticket } = params;
  const settings = settingsRepo.findByGuildId(ticket.guildId);
  const logChannelId = context.rekberLogChannelId ?? settings?.logChannelId ?? null;
  if (!logChannelId) {
    return;
  }
  try {
    const channel = await context.client.channels.fetch(logChannelId);
    if (!channel || !('send' in channel) || typeof channel.send !== 'function') {
      return;
    }
    const totals = computeRekberTotals(ticket.amountIdr, ticket.feeIdr, ticket.feePayer);
    const summaryLines = [
      `• **Kode:** \`${ticket.rekberCode}\``,
      `• **Pembeli:** <@${ticket.buyerDiscordId}> | **Penjual:** <@${ticket.sellerDiscordId}>`,
      `• **Middleman:** ${ticket.middlemanDiscordId ? `<@${ticket.middlemanDiscordId}>` : 'Belum di-claim'}`,
      `• **Barang:** ${ticket.itemSummary}`,
      `• **Nominal:** **${formatIdr(ticket.amountIdr)}** | **Fee:** **${formatIdr(ticket.feeIdr)}**`,
      `• **Total Transfer:** ${formatIdr(totals.buyerTransfersIdr)} | **Cair ke Penjual:** ${formatIdr(totals.sellerReceivesIdr)}`,
      ticket.closeReason ? `• **Catatan:** ${ticket.closeReason}` : null,
    ].filter((line): line is string => line !== null);

    let messages: TranscriptMessageEntry[] = [];
    let channelName = ticket.rekberCode;
    if (ticket.ticketChannelId) {
      const fetchedTicket = await context.client.channels
        .fetch(ticket.ticketChannelId)
        .catch(() => null);
      if (fetchedTicket && fetchedTicket.type === ChannelType.GuildText) {
        const textTicket = fetchedTicket as TextChannel;
        channelName = textTicket.name;
        messages = await fetchAllTicketMessages(textTicket).catch(() => []);
      }
    }

    const htmlTranscript = buildTicketTranscriptAttachment({
      title: `Rekber ${ticket.rekberCode}`,
      channelName,
      channelId: ticket.ticketChannelId ?? ticket.rekberCode,
      summaryLines,
      deletedByLabel: ticket.middlemanDiscordId
        ? `Middleman #${ticket.middlemanDiscordId}`
        : 'Staff TOKO ACIL',
      messages,
    });

    const title =
      ticket.status === 'COMPLETED'
        ? `Arsip Rekber Selesai (${ticket.rekberCode})`
        : `Arsip Rekber Dibatalkan (${ticket.rekberCode})`;
    const embed = createStoreEmbed({
      title,
      description: [
        ...summaryLines,
        `• **Transkrip Lengkap:** \`${htmlTranscript.filename}\` (${messages.length} pesan, unduh & buka di browser)`,
      ].join('\n'),
      brandColorHex: settings?.brandColorHex,
    });
    await channel.send({ embeds: [embed], files: [htmlTranscript.attachment] });
  } catch (error) {
    context.logger.warn(
      { err: error, rekberCode: ticket.rekberCode, logChannelId },
      'Failed to post rekber archive log',
    );
  }
}

export function createRekberHandlers(settingsRepo: GuildSettingsRepository): {
  componentHandlers: Map<string, ComponentInteractionHandler>;
  modalHandlers: Map<string, ModalInteractionHandler>;
} {
  const componentHandlers = new Map<string, ComponentInteractionHandler>();
  const modalHandlers = new Map<string, ModalInteractionHandler>();

  // ac:v1:rekber:open -> show pre-ticket modal immediately (no deferReply!)
  componentHandlers.set(getComponentRouteKey('rekber', 'open'), async (interaction) => {
    await interaction.showModal(buildRekberPreTicketModal());
  });

  // Modal submit: ac:v1:rekber:create_submit
  modalHandlers.set(
    getComponentRouteKey('rekber', 'create_submit'),
    async (interaction, _parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const actor = extractActorContext(interaction);
      if (!actor.guildId || !interaction.guild) {
        await safeReply(interaction, {
          embeds: [createErrorEmbed('Server Tidak Valid', 'Buka tiket rekber dari dalam server.')],
          ephemeral: true,
        });
        return;
      }

      const counterpartyRaw = interaction.fields.getTextInputValue('rekber_counterparty');
      const myRoleRaw = interaction.fields.getTextInputValue('rekber_my_role');
      const itemSummary = interaction.fields.getTextInputValue('rekber_item');
      const amountRaw = interaction.fields.getTextInputValue('rekber_amount');
      const feePayerRaw = interaction.fields.getTextInputValue('rekber_fee_payer');

      const counterparty = await resolveCounterpartyMember(interaction.guild, counterpartyRaw);
      if (!counterparty) {
        await safeReply(interaction, {
          embeds: [
            createErrorEmbed(
              'Lawan Transaksi Tidak Ditemukan',
              `${GUILD_EMOJIS.warning.tag} Akun \`${counterpartyRaw.trim()}\` tidak ditemukan di server ini. Pastikan lawan transaksimu sudah bergabung di server dan masukkan **Discord ID** atau **username** yang tepat.`,
            ),
          ],
          ephemeral: true,
        });
        return;
      }

      const amountIdr = parseRupiahInput(amountRaw);
      const feePayer = parseFeePayerInput(feePayerRaw);
      const creatorIsSeller =
        myRoleRaw.trim().toLowerCase().includes('penjual') ||
        myRoleRaw.trim().toLowerCase().includes('seller');

      const buyerDiscordId = creatorIsSeller ? counterparty.id : actor.userId;
      const sellerDiscordId = creatorIsSeller ? actor.userId : counterparty.id;
      const buyerUsername = creatorIsSeller
        ? counterparty.username
        : (actor.username ?? interaction.user.username);
      const sellerUsername = creatorIsSeller
        ? (actor.username ?? interaction.user.username)
        : counterparty.username;

      const ticket = context.rekberService.createTicket(actor, {
        buyerDiscordId,
        sellerDiscordId,
        buyerUsername,
        sellerUsername,
        itemSummary,
        amountIdr,
        feePayer,
      });

      const settings = settingsRepo.findByGuildId(actor.guildId);
      const categoryId =
        context.rekberCategoryId ??
        settings?.supportCategoryId ??
        settings?.ticketCategoryId ??
        null;

      const channel = await createRekberTicketChannel({
        client: context.client,
        guildId: actor.guildId,
        categoryId,
        ticket,
        settings,
      });

      const staffMention = settings?.staffRoleId ? `<@&${settings.staffRoleId}>` : '';
      const posted = await channel.send({
        content: [
          `${GUILD_EMOJIS.shield.tag} **Tiket Rekber Dibuka:** <@${ticket.buyerDiscordId}> (Pembeli) & <@${ticket.sellerDiscordId}> (Penjual)`,
          staffMention
            ? `${staffMention} silakan klik **Claim Middleman** untuk menangani transaksi ini.`
            : null,
        ]
          .filter((line): line is string => line !== null)
          .join('\n'),
        embeds: [buildRekberTicketCard(ticket, settings)],
        components: buildRekberTicketButtons(ticket),
      });

      context.rekberService.setChannelInfo(ticket.id, channel.id, posted.id);

      await safeReply(interaction, {
        embeds: [
          createSuccessEmbed(
            `Tiket Rekber ${ticket.rekberCode} Berhasil Dibuat`,
            `Silakan lanjutkan transaksi di <#${channel.id}> bersama <@${counterparty.id}> dan Middleman resmi TOKO ACIL.`,
          ),
        ],
        ephemeral: true,
      });
    },
  );

  // Staff: Claim Middleman
  componentHandlers.set(
    getComponentRouteKey('rekber', 'claim'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const rekberId = parseRekberId(parsed.entityId);
      const updated = context.rekberService.claimMiddleman(actor, rekberId);

      await updateRekberCardMessage({ context, settingsRepo, ticket: updated });
      if (interaction.channel && 'send' in interaction.channel) {
        await interaction.channel.send(
          `${GUILD_EMOJIS.shield.tag} <@${actor.userId}> sekarang bertugas sebagai **Middleman** untuk transaksi \`${updated.rekberCode}\`. Pembeli (<@${updated.buyerDiscordId}>) silakan ikuti instruksi transfer dari Middleman.`,
        );
      }

      await safeReply(interaction, {
        embeds: [
          createSuccessEmbed(
            'Middleman Diambil',
            `Kamu resmi menjadi Middleman pada tiket \`${updated.rekberCode}\`.`,
          ),
        ],
        ephemeral: true,
      });
    },
  );

  // Staff: Mark Funds Held
  componentHandlers.set(
    getComponentRouteKey('rekber', 'hold'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const rekberId = parseRekberId(parsed.entityId);
      const updated = context.rekberService.markFundsHeld(actor, rekberId);

      await updateRekberCardMessage({ context, settingsRepo, ticket: updated });
      if (interaction.channel && 'send' in interaction.channel) {
        await interaction.channel.send(
          `${GUILD_EMOJIS.approved.tag} **Dana Sudah Masuk ke Middleman!**\n<@${updated.sellerDiscordId}> (Penjual) silakan serahkan barang/akun kepada <@${updated.buyerDiscordId}> (Pembeli). Setelah serah terima selesai, **kedua pihak** silakan klik tombol konfirmasi di atas.`,
        );
      }

      await safeReply(interaction, {
        embeds: [
          createSuccessEmbed(
            'Dana Ditandai Masuk',
            `Status rekber \`${updated.rekberCode}\` sekarang **DANA DIPEGANG MIDDLEMAN**.`,
          ),
        ],
        ephemeral: true,
      });
    },
  );

  // Buyer & Seller Confirmations
  for (const [action, party] of [
    ['confirm_buyer', 'BUYER'],
    ['confirm_seller', 'SELLER'],
  ] as const) {
    componentHandlers.set(
      getComponentRouteKey('rekber', action),
      async (interaction, parsed: ParsedCustomId, context) => {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const actor = extractActorContext(interaction);
        const rekberId = parseRekberId(parsed.entityId);
        const updated = context.rekberService.confirmParty(actor, rekberId, party);

        await updateRekberCardMessage({ context, settingsRepo, ticket: updated });
        if (interaction.channel && 'send' in interaction.channel) {
          const roleLabel = party === 'BUYER' ? 'Pembeli' : 'Penjual';
          const bothDone = updated.buyerConfirmed && updated.sellerConfirmed;
          const middlemanPing = updated.middlemanDiscordId
            ? `<@${updated.middlemanDiscordId}>`
            : 'Middleman';
          await interaction.channel.send(
            bothDone
              ? `${GUILD_EMOJIS.approved.tag} **${roleLabel}** (<@${actor.userId}>) telah mengonfirmasi! **Kedua pihak sudah setuju** — ${middlemanPing} silakan cairkan dana ke Penjual lalu klik **Selesaikan Rekber**.`
              : `${GUILD_EMOJIS.approved.tag} **${roleLabel}** (<@${actor.userId}>) telah menekan konfirmasi. Menunggu konfirmasi dari pihak satunya.`,
          );
        }

        await safeReply(interaction, {
          embeds: [
            createSuccessEmbed(
              'Konfirmasi Tercatat',
              'Konfirmasi kamu sudah dicatat pada transaksi rekber ini.',
            ),
          ],
          ephemeral: true,
        });
      },
    );
  }

  // Staff: Complete Rekber
  componentHandlers.set(
    getComponentRouteKey('rekber', 'complete'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const rekberId = parseRekberId(parsed.entityId);
      const updated = context.rekberService.completeRekber(actor, rekberId);

      await updateRekberCardMessage({ context, settingsRepo, ticket: updated });
      await sendRekberArchiveLog({ context, settingsRepo, ticket: updated });

      if (interaction.channel && 'send' in interaction.channel) {
        await interaction.channel.send(
          `${GUILD_EMOJIS.approved.tag} **Transaksi Rekber \`${updated.rekberCode}\` SELESAI!** Terima kasih <@${updated.buyerDiscordId}> dan <@${updated.sellerDiscordId}> telah menggunakan Middleman resmi **TOKO ACIL**. Channel akan otomatis ditutup dalam 15 detik.`,
        );
        const targetChannel = interaction.channel;
        setTimeout(() => {
          void targetChannel.delete('Tiket Rekber selesai').catch(() => undefined);
        }, 15_000);
      }

      await safeReply(interaction, {
        embeds: [
          createSuccessEmbed(
            `Rekber ${updated.rekberCode} Selesai`,
            'Arsip transaksi telah dicatat ke channel log dan channel akan dihapus dalam 15 detik.',
          ),
        ],
        ephemeral: true,
      });
    },
  );

  // Staff: Cancel & Close Rekber
  componentHandlers.set(
    getComponentRouteKey('rekber', 'cancel'),
    async (interaction, parsed: ParsedCustomId, context) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const actor = extractActorContext(interaction);
      const rekberId = parseRekberId(parsed.entityId);
      const updated = context.rekberService.cancelRekber(
        actor,
        rekberId,
        `Dibatalkan oleh Staff <@${actor.userId}>`,
      );

      await updateRekberCardMessage({ context, settingsRepo, ticket: updated });
      await sendRekberArchiveLog({ context, settingsRepo, ticket: updated });

      if (interaction.channel && 'send' in interaction.channel) {
        await interaction.channel.send(
          `${GUILD_EMOJIS.disapprove.tag} **Tiket Rekber \`${updated.rekberCode}\` DIBATALKAN** oleh Middleman (<@${actor.userId}>). Channel akan otomatis dihapus dalam 10 detik.`,
        );
        const targetChannel = interaction.channel;
        setTimeout(() => {
          void targetChannel.delete('Tiket Rekber dibatalkan').catch(() => undefined);
        }, 10_000);
      }

      await safeReply(interaction, {
        embeds: [
          createSuccessEmbed(
            `Rekber ${updated.rekberCode} Dibatalkan`,
            'Transaksi dibatalkan, diarsipkan ke log, dan channel akan dihapus dalam 10 detik.',
          ),
        ],
        ephemeral: true,
      });
    },
  );

  return { componentHandlers, modalHandlers };
}
