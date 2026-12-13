import { randomBytes } from 'node:crypto';
import { ChannelType, SlashCommandBuilder } from 'discord.js';
import { extractActorContext } from '../interactions/reply.js';
import { buildAnnouncementModal } from '../ui/components-v2/storefront-panels.js';
import { ValidationError } from '../utils/errors.js';
import type { SlashCommand } from './types.js';

export type AnnouncePingMode = 'NONE' | 'EVERYONE' | 'HERE';

export interface PendingAnnouncementDraft {
  guildId: string;
  authorId: string;
  channelId: string;
  pingMode: AnnouncePingMode;
  pingRoleId: string | null;
  includeBanner: boolean;
  includeOrderButtons: boolean;
  customImageUrl: string | null;
  customImageFilename: string | null;
  createdAtMs: number;
}

const DRAFT_TTL_MS = 10 * 60 * 1000;
const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const MAX_ANNOUNCE_IMAGE_BYTES = 8 * 1024 * 1024;

const pendingDrafts = new Map<string, PendingAnnouncementDraft>();

function pruneExpiredDrafts(nowMs: number): void {
  for (const [key, draft] of pendingDrafts.entries()) {
    if (nowMs - draft.createdAtMs > DRAFT_TTL_MS) {
      pendingDrafts.delete(key);
    }
  }
}

export function saveAnnouncementDraft(draft: PendingAnnouncementDraft): string {
  const nowMs = Date.now();
  pruneExpiredDrafts(nowMs);
  const draftId = randomBytes(6).toString('hex');
  pendingDrafts.set(draftId, { ...draft, createdAtMs: nowMs });
  return draftId;
}

export function consumeAnnouncementDraft(
  draftId: string,
  authorId: string,
): PendingAnnouncementDraft | null {
  pruneExpiredDrafts(Date.now());
  const draft = pendingDrafts.get(draftId);
  if (!draft || draft.authorId !== authorId) {
    return null;
  }
  pendingDrafts.delete(draftId);
  return draft;
}

export const announceCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('announce')
    .setDescription('Kirim pengumuman / promo ber-banner TOKO ACIL lewat form popup (Admin)')
    .addChannelOption((opt) =>
      opt
        .setName('channel')
        .setDescription('Channel tujuan (default: PROMO_CHANNEL_ID atau channel saat ini)')
        .addChannelTypes(ChannelType.GuildText)
        .setRequired(false),
    )
    .addStringOption((opt) =>
      opt
        .setName('ping')
        .setDescription('Opsi mention pengumuman (default: Tanpa Ping)')
        .addChoices(
          { name: 'Tanpa Ping', value: 'NONE' },
          { name: '@everyone', value: 'EVERYONE' },
          { name: '@here', value: 'HERE' },
        )
        .setRequired(false),
    )
    .addRoleOption((opt) =>
      opt
        .setName('ping_role')
        .setDescription('Opsional: mention role tertentu pada pengumuman')
        .setRequired(false),
    )
    .addAttachmentOption((opt) =>
      opt
        .setName('gambar')
        .setDescription('Opsional: upload gambar/banner custom (PNG/JPG/WEBP/GIF, maks. 8 MB)')
        .setRequired(false),
    )
    .addBooleanOption((opt) =>
      opt
        .setName('pakai_banner')
        .setDescription(
          'Tampilkan banner animasi standar TOKO ACIL jika tidak upload gambar (default: true)',
        )
        .setRequired(false),
    )
    .addBooleanOption((opt) =>
      opt
        .setName('tombol_order')
        .setDescription(
          'Sertakan tombol Order Sekarang & Support di bawah pengumuman (default: true)',
        )
        .setRequired(false),
    ),

  async execute(interaction, context) {
    const actor = extractActorContext(interaction);
    // Enforce ADMIN gate immediately before opening the modal.
    const configSummary = context.setupService.getConfigSummary(actor);

    const explicitChannel = interaction.options.getChannel('channel', false);
    const targetChannelId =
      explicitChannel?.id ?? configSummary.settings?.promoChannelId ?? interaction.channelId;

    const pingMode = (interaction.options.getString('ping', false) ?? 'NONE') as AnnouncePingMode;
    const pingRole = interaction.options.getRole('ping_role', false);
    const includeBanner = interaction.options.getBoolean('pakai_banner', false) ?? true;
    const includeOrderButtons = interaction.options.getBoolean('tombol_order', false) ?? true;
    const uploadedImage = interaction.options.getAttachment('gambar', false);

    let customImageUrl: string | null = null;
    let customImageFilename: string | null = null;
    if (uploadedImage) {
      const mime = uploadedImage.contentType?.split(';')[0]?.trim().toLowerCase() ?? '';
      if (!ALLOWED_IMAGE_MIMES.has(mime)) {
        throw new ValidationError(
          `Invalid announcement image MIME: ${mime}`,
          'Gambar pengumuman harus berformat **PNG**, **JPG**, **WEBP**, atau **GIF**.',
        );
      }
      if (uploadedImage.size > MAX_ANNOUNCE_IMAGE_BYTES) {
        throw new ValidationError(
          `Announcement image exceeds 8 MB: ${uploadedImage.size}`,
          'Ukuran gambar pengumuman maksimal **8 MB**.',
        );
      }
      customImageUrl = uploadedImage.url;
      customImageFilename = uploadedImage.name;
    }

    const draftId = saveAnnouncementDraft({
      guildId: actor.guildId as string,
      authorId: actor.userId,
      channelId: targetChannelId,
      pingMode,
      pingRoleId: pingRole?.id ?? null,
      includeBanner,
      includeOrderButtons,
      customImageUrl,
      customImageFilename,
      createdAtMs: Date.now(),
    });

    await interaction.showModal(buildAnnouncementModal(draftId));
  },
};
