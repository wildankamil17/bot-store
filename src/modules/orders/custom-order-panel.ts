import { randomBytes } from 'node:crypto';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  ContainerBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  ModalBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
  TextInputBuilder,
  TextInputStyle,
  type AttachmentBuilder,
  type Client,
  type TextChannel,
} from 'discord.js';
import type { Logger } from 'pino';
import { buildCustomId } from '../../interactions/custom-id.js';
import type { CustomOrderPanelRecord } from '../../repositories/custom-order-panel-repository.js';
import type { GuildSettings } from '../../repositories/guild-settings-repository.js';
import type { ComponentsV2Payload } from '../../ui/components-v2/storefront-panels.js';
import { isUsableRemoteAssetUrl, resolveMainBannerAsset } from '../../utils/brand-assets.js';
import { STORE_BRAND, hexColorToInt } from '../../utils/format.js';
import { GUILD_EMOJIS } from '../../utils/guild-emojis.js';

export const DEFAULT_CUSTOM_ORDER_QUESTIONS = [
  'Username Roblox',
  'Order Robux / Paket yang Dipilih',
  'Total Harga (Rp)',
  'Catatan Tambahan (Opsional)',
] as const;

export const DEFAULT_ROBUX_PRICELIST_SAMPLE = [
  '1.000 Robux = Rp. 130.000',
  '2.000 Robux = Rp. 260.000',
  'Dan Seterusnya',
].join('\n');

export interface PendingCustomPanelDraft {
  guildId: string;
  authorId: string;
  channelId: string;
  customImageUrl: string | null;
  customImageFilename: string | null;
  createdAtMs: number;
}

const DRAFT_TTL_MS = 10 * 60 * 1000;
const pendingDrafts = new Map<string, PendingCustomPanelDraft>();

function pruneDrafts(nowMs: number): void {
  for (const [key, draft] of pendingDrafts.entries()) {
    if (nowMs - draft.createdAtMs > DRAFT_TTL_MS) {
      pendingDrafts.delete(key);
    }
  }
}

export function saveCustomPanelDraft(draft: PendingCustomPanelDraft): string {
  const nowMs = Date.now();
  pruneDrafts(nowMs);
  const id = randomBytes(6).toString('hex');
  pendingDrafts.set(id, { ...draft, createdAtMs: nowMs });
  return id;
}

export function consumeCustomPanelDraft(
  draftId: string,
  authorId: string,
): PendingCustomPanelDraft | null {
  pruneDrafts(Date.now());
  const draft = pendingDrafts.get(draftId);
  if (!draft || draft.authorId !== authorId) {
    return null;
  }
  pendingDrafts.delete(draftId);
  return draft;
}

export function parseOnOffToggle(raw: string | null | undefined, fallback = true): boolean {
  if (!raw) {
    return fallback;
  }
  const lower = raw.trim().toLowerCase();
  if (['off', 'false', '0', 'tutup', 'mati', 'no', 'nonaktif', 'habis'].includes(lower)) {
    return false;
  }
  if (['on', 'true', '1', 'buka', 'aktif', 'yes', 'ready'].includes(lower)) {
    return true;
  }
  return fallback;
}

export function parseStockAndSoldLine(raw: string | null | undefined): {
  stockText: string | null;
  soldText: string | null;
} {
  if (!raw || !raw.trim()) {
    return { stockText: null, soldText: null };
  }
  const parts = raw.split('|').map((p) => p.trim());
  const stockText = parts[0] && parts[0].length > 0 ? parts[0].slice(0, 40) : null;
  const soldText = parts[1] && parts[1].length > 0 ? parts[1].slice(0, 40) : null;
  return { stockText, soldText };
}

/**
 * Parses flexible Indonesian price inputs such as "75000", "75.000", "Rp 75.000", "75rb", "150k".
 * Returns 0 when the input does not contain a valid positive price.
 */
export function parseOptionalIdrInput(raw: string | null | undefined): number {
  if (!raw) {
    return 0;
  }
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^rp\.?\s*/i, '');
  const kMatch = /^(\d+(?:[.,]\d+)?)\s*(k|rb|ribu)$/.exec(cleaned);
  if (kMatch && kMatch[1]) {
    const num = Number.parseFloat(kMatch[1].replace(',', '.'));
    if (Number.isFinite(num) && num > 0) {
      const value = Math.round(num * 1000);
      return Number.isSafeInteger(value) && value <= 500_000_000 ? value : 0;
    }
  }

  const digitsOnly = cleaned.replace(/[.,\s]/g, '');
  if (/^\d{3,9}$/.test(digitsOnly)) {
    const value = Number.parseInt(digitsOnly, 10);
    return Number.isSafeInteger(value) && value > 0 && value <= 500_000_000 ? value : 0;
  }

  return 0;
}

/**
 * Formats pasted pricelist lines cleanly into the blockquote + server emoji style.
 */
export function formatCustomPricelistBlock(rawBody: string, isRobuxThemed: boolean): string {
  const trimmed = rawBody.trim();
  if (!trimmed) {
    return '> _Daftar harga belum diisi._';
  }

  const lines = trimmed.split(/\r?\n/);
  const formattedLines = lines.map((rawLine) => {
    const line = rawLine.trim();
    if (!line) {
      return '>';
    }
    if (line.startsWith('>')) {
      return line;
    }
    if (/^dan\s+seterusnya$/i.test(line)) {
      return `> _${line}_`;
    }
    const alreadyHasEmoji = /^<a?:[a-zA-Z0-9_]+:\d+>/.test(line);
    if (alreadyHasEmoji) {
      return `> ${line}`;
    }
    const looksLikePriceLine = /=|rp\.?\s*\d|\d+\s*(k|rb|robux|rbx)/i.test(line);
    if (looksLikePriceLine) {
      const prefix = isRobuxThemed ? GUILD_EMOJIS.robux.tag : GUILD_EMOJIS.arrow.tag;
      return `> ${prefix} ${line}`;
    }
    return `> ${line}`;
  });

  return formattedLines.join('\n').slice(0, 3200);
}

/**
 * Super simple 4-field modal for `/panel custom`:
 * 1. Judul / Nama Produk
 * 2. Produk / Pricelist yang Dijual (copy-paste)
 * 3. Stock & Terjual (opsional)
 * 4. Tombol Order Aktif? (ON / OFF)
 */
export function buildCustomOrderCreateModal(draftId: string): ModalBuilder {
  const titleInput = new TextInputBuilder()
    .setCustomId('panel_title')
    .setLabel('Judul / Nama Produk')
    .setValue('ROBUX TOKO ACIL')
    .setPlaceholder('Contoh: ROBUX TOKO ACIL / ROBUX VIA GAMEPASS')
    .setStyle(TextInputStyle.Short)
    .setMinLength(2)
    .setMaxLength(80)
    .setRequired(true);

  const pricelistInput = new TextInputBuilder()
    .setCustomId('panel_pricelist')
    .setLabel('Produk / Pricelist yang Dijual (Copy-Paste)')
    .setPlaceholder(DEFAULT_ROBUX_PRICELIST_SAMPLE)
    .setStyle(TextInputStyle.Paragraph)
    .setMinLength(5)
    .setMaxLength(3200)
    .setRequired(true);

  const stockInput = new TextInputBuilder()
    .setCustomId('panel_stock_sold')
    .setLabel('Stock | Total Terjual (Opsional)')
    .setPlaceholder('Contoh: 1.611.000 | 4.505.000  (kosongkan jika tidak perlu)')
    .setStyle(TextInputStyle.Short)
    .setMaxLength(80)
    .setRequired(false);

  const toggleInput = new TextInputBuilder()
    .setCustomId('panel_order_toggle')
    .setLabel('Tombol Order Aktif? (Ketik ON atau OFF)')
    .setValue('ON')
    .setPlaceholder('ON = bisa order, OFF = tutup / stok kosong')
    .setStyle(TextInputStyle.Short)
    .setMinLength(2)
    .setMaxLength(10)
    .setRequired(true);

  return new ModalBuilder()
    .setCustomId(buildCustomId({ domain: 'custom_order', action: 'create', entityId: draftId }))
    .setTitle('Buat Panel Custom — TOKO ACIL')
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(titleInput),
      new ActionRowBuilder<TextInputBuilder>().addComponents(pricelistInput),
      new ActionRowBuilder<TextInputBuilder>().addComponents(stockInput),
      new ActionRowBuilder<TextInputBuilder>().addComponents(toggleInput),
    );
}

/**
 * Pre-filled modal when Admin clicks "Edit Panel / Stok" from the panel's own Admin control button!
 */
export function buildCustomOrderEditModal(panel: CustomOrderPanelRecord): ModalBuilder {
  const titleInput = new TextInputBuilder()
    .setCustomId('panel_title')
    .setLabel('Judul / Nama Produk')
    .setValue(panel.title.slice(0, 80))
    .setStyle(TextInputStyle.Short)
    .setMinLength(2)
    .setMaxLength(80)
    .setRequired(true);

  const pricelistInput = new TextInputBuilder()
    .setCustomId('panel_pricelist')
    .setLabel('Produk / Pricelist yang Dijual')
    .setValue(panel.pricelistBody.slice(0, 3200))
    .setStyle(TextInputStyle.Paragraph)
    .setMinLength(5)
    .setMaxLength(3200)
    .setRequired(true);

  const stockDefault = [panel.stockText ?? '', panel.soldText ?? '']
    .filter((v) => v.length > 0)
    .join(' | ');
  const stockInput = new TextInputBuilder()
    .setCustomId('panel_stock_sold')
    .setLabel('Stock | Total Terjual (Opsional)')
    .setPlaceholder('Contoh: 1.500.000 | 4.650.000')
    .setStyle(TextInputStyle.Short)
    .setMaxLength(80)
    .setRequired(false);
  if (stockDefault) {
    stockInput.setValue(stockDefault.slice(0, 80));
  }

  const toggleInput = new TextInputBuilder()
    .setCustomId('panel_order_toggle')
    .setLabel('Tombol Order Aktif? (Ketik ON atau OFF)')
    .setValue(panel.isOpen ? 'ON' : 'OFF')
    .setStyle(TextInputStyle.Short)
    .setMinLength(2)
    .setMaxLength(10)
    .setRequired(true);

  return new ModalBuilder()
    .setCustomId(
      buildCustomId({ domain: 'custom_order', action: 'edit_submit', entityId: String(panel.id) }),
    )
    .setTitle(`Edit Panel #${panel.id} — TOKO ACIL`.slice(0, 45))
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(titleInput),
      new ActionRowBuilder<TextInputBuilder>().addComponents(pricelistInput),
      new ActionRowBuilder<TextInputBuilder>().addComponents(stockInput),
      new ActionRowBuilder<TextInputBuilder>().addComponents(toggleInput),
    );
}

/**
 * Ephemeral control buttons shown ONLY to Admin/Staff when clicking "Atur (Admin)" on a custom panel.
 */
export function buildCustomPanelAdminControlRows(
  panel: CustomOrderPanelRecord,
): Array<ActionRowBuilder<ButtonBuilder>> {
  const toggleBtn = new ButtonBuilder()
    .setCustomId(
      buildCustomId({
        domain: 'custom_order',
        action: 'toggle_open',
        entityId: String(panel.id),
      }),
    )
    .setLabel(panel.isOpen ? 'Matikan Tombol Order (OFF)' : 'Nyalakan Tombol Order (ON)')
    .setEmoji(panel.isOpen ? GUILD_EMOJIS.disapprove.button : GUILD_EMOJIS.approved.button)
    .setStyle(panel.isOpen ? ButtonStyle.Danger : ButtonStyle.Success);

  const editBtn = new ButtonBuilder()
    .setCustomId(
      buildCustomId({
        domain: 'custom_order',
        action: 'edit_open',
        entityId: String(panel.id),
      }),
    )
    .setLabel('Edit Pricelist / Stok')
    .setEmoji(GUILD_EMOJIS.report.button)
    .setStyle(ButtonStyle.Primary);

  return [new ActionRowBuilder<ButtonBuilder>().addComponents(toggleBtn, editBtn)];
}

export function buildCustomOrderPanel(params: {
  panel: CustomOrderPanelRecord;
  settings: GuildSettings | null;
  customImageFile?: AttachmentBuilder | null;
  customImageUrl?: string | null;
}): ComponentsV2Payload {
  const files: AttachmentBuilder[] = [];

  let bannerUrl: string | null = null;
  const candidateCustomUrl = params.customImageUrl ?? params.panel.customImageUrl;
  if (params.customImageFile && params.customImageUrl) {
    files.push(params.customImageFile);
    bannerUrl = params.customImageUrl;
  } else if (isUsableRemoteAssetUrl(candidateCustomUrl)) {
    bannerUrl = candidateCustomUrl;
  } else {
    const mainBanner = resolveMainBannerAsset(params.settings ?? undefined);
    if (mainBanner) {
      if (mainBanner.file) {
        files.push(mainBanner.file);
      }
      bannerUrl = mainBanner.url;
    }
  }

  const storeOpen = params.settings?.storeIsOpen ?? true;
  const orderEnabled = storeOpen && params.panel.isOpen;
  const isRobuxThemed = /robux|rbx/i.test(
    `${params.panel.title} ${params.panel.slug} ${params.panel.pricelistBody}`,
  );
  const pricelistHeading = isRobuxThemed ? 'Robux Pricelist' : 'Daftar Harga / Pricelist';

  const container = new ContainerBuilder().setAccentColor(
    orderEnabled ? hexColorToInt(params.settings?.brandColorHex) : STORE_BRAND.errorColorInt,
  );

  // 1. Clean bold title
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`## ${params.panel.title.toUpperCase()}`),
  );
  container.addSeparatorComponents(
    new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small),
  );

  // 2. Pricelist blockquote with server Robux / arrow emojis + brand signature
  const formattedPricelist = formatCustomPricelistBlock(params.panel.pricelistBody, isRobuxThemed);
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      [
        `${GUILD_EMOJIS.arrow.tag} **__${pricelistHeading}__**`,
        formattedPricelist,
        '',
        `${GUILD_EMOJIS.brand.tag} **__${STORE_BRAND.name}__** — ${STORE_BRAND.tagline}`,
      ].join('\n'),
    ),
  );

  // 3. Stock & Sold counters
  const statLines: string[] = [];
  if (params.panel.stockText !== null && params.panel.stockText.trim().length > 0) {
    const stockDisplay = orderEnabled
      ? params.panel.stockText.trim()
      : `${params.panel.stockText.trim()} _(Order Nonaktif)_`;
    statLines.push(
      `${isRobuxThemed ? GUILD_EMOJIS.robuxAnimated.tag : GUILD_EMOJIS.verified.tag} **Stock ${isRobuxThemed ? 'Robux ' : ''}Tersedia:** ${stockDisplay}`,
    );
  } else if (!orderEnabled) {
    statLines.push(
      `${GUILD_EMOJIS.danger.tag} **Status Stock:** Sedang kosong / penjualan sementara ditutup`,
    );
  }

  if (params.panel.soldText !== null && params.panel.soldText.trim().length > 0) {
    statLines.push(
      `${isRobuxThemed ? GUILD_EMOJIS.robux.tag : GUILD_EMOJIS.approved.tag} **Total ${isRobuxThemed ? 'Robux ' : ''}Terjual:** ${params.panel.soldText.trim()}`,
    );
  }

  if (statLines.length > 0) {
    container.addSeparatorComponents(
      new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small),
    );
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(statLines.join('\n')));
  }

  // 4. Centerpiece Brand Banner / Uploaded Poster
  if (bannerUrl) {
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(bannerUrl)),
    );
  }

  container.addSeparatorComponents(
    new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small),
  );

  const adminManageBtn = new ButtonBuilder()
    .setCustomId(
      buildCustomId({
        domain: 'custom_order',
        action: 'manage',
        entityId: String(params.panel.id),
      }),
    )
    .setLabel('Atur (Admin)')
    .setEmoji(GUILD_EMOJIS.shield.button)
    .setStyle(ButtonStyle.Secondary);

  // 5. Bottom interactive area — Active Order Button vs Disabled Unavailable Notice + 1-click Admin control
  if (orderEnabled) {
    container.addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(
            buildCustomId({
              domain: 'custom_order',
              action: 'open',
              entityId: String(params.panel.id),
            }),
          )
          .setLabel(params.panel.buttonLabel.slice(0, 80))
          .setEmoji(isRobuxThemed ? GUILD_EMOJIS.robux.button : GUILD_EMOJIS.cart.button)
          .setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
          .setCustomId(buildCustomId({ domain: 'panel', action: 'payment_info' }))
          .setLabel('Metode Bayar')
          .setEmoji(GUILD_EMOJIS.creditCard.button)
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId(buildCustomId({ domain: 'support', action: 'open' }))
          .setLabel('Support')
          .setEmoji(GUILD_EMOJIS.ticket.button)
          .setStyle(ButtonStyle.Secondary),
        adminManageBtn,
      ),
    );
  } else {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        [
          `${GUILD_EMOJIS.warning.tag} **Order Sedang Tidak Tersedia**`,
          !storeOpen
            ? 'Toko sedang tutup sementara. Silakan kembali saat jam operasional dibuka.'
            : 'Stok sedang kosong atau penjualan sementara dinonaktifkan oleh admin.',
        ].join('\n'),
      ),
    );
    container.addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(
            buildCustomId({
              domain: 'custom_order',
              action: 'open',
              entityId: String(params.panel.id),
            }),
          )
          .setLabel(`${params.panel.buttonLabel} (Tutup)`.slice(0, 80))
          .setEmoji(GUILD_EMOJIS.disapprove.button)
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(true),
        new ButtonBuilder()
          .setCustomId(buildCustomId({ domain: 'support', action: 'open' }))
          .setLabel('Support')
          .setEmoji(GUILD_EMOJIS.ticket.button)
          .setStyle(ButtonStyle.Secondary),
        adminManageBtn,
      ),
    );
  }

  container.addSeparatorComponents(
    new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small),
  );
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`-# ${STORE_BRAND.footerText}`),
  );

  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    files,
  };
}

export async function refreshCustomOrderPanelMessage(params: {
  client: Client;
  logger: Logger;
  panel: CustomOrderPanelRecord;
  settings: GuildSettings | null;
}): Promise<boolean> {
  if (!params.panel.channelId || !params.panel.messageId) {
    return false;
  }
  try {
    const ch = await params.client.channels.fetch(params.panel.channelId);
    if (!ch || ch.type !== ChannelType.GuildText) {
      return false;
    }
    const msg = await (ch as TextChannel).messages.fetch(params.panel.messageId);
    const payload = buildCustomOrderPanel({
      panel: params.panel,
      settings: params.settings,
    });
    await msg.edit({
      flags: payload.flags,
      components: payload.components,
      files: payload.files,
    });
    return true;
  } catch (error) {
    params.logger.warn(
      { err: error, panelId: params.panel.id, messageId: params.panel.messageId },
      'Failed to edit custom order panel message in place',
    );
    return false;
  }
}

export function buildCustomOrderBuyerModal(panel: CustomOrderPanelRecord): ModalBuilder {
  const questions =
    panel.questions.length > 0 ? panel.questions.slice(0, 5) : [...DEFAULT_CUSTOM_ORDER_QUESTIONS];

  const rows = questions.map((question, idx) => {
    const isOptional = /opsional|optional/i.test(question);
    const isNote = /catatan|note|keterangan/i.test(question);
    const isPrice = /harga|nominal|total|rp/i.test(question);

    const input = new TextInputBuilder()
      .setCustomId(`q_${idx}`)
      .setLabel(question.slice(0, 45))
      .setStyle(isNote ? TextInputStyle.Paragraph : TextInputStyle.Short)
      .setRequired(!isOptional)
      .setMaxLength(isNote ? 300 : 120);

    if (isPrice) {
      input.setPlaceholder('Contoh: 130000 atau 130rb');
    } else if (/username|user/i.test(question)) {
      input.setPlaceholder('Contoh: WillNotSeng');
    } else if (/robux|order|paket/i.test(question)) {
      input.setPlaceholder('Contoh: 1000 Robux');
    }

    return new ActionRowBuilder<TextInputBuilder>().addComponents(input);
  });

  return new ModalBuilder()
    .setCustomId(
      buildCustomId({
        domain: 'custom_order',
        action: 'submit',
        entityId: String(panel.id),
      }),
    )
    .setTitle(panel.title.slice(0, 45))
    .addComponents(...rows);
}
