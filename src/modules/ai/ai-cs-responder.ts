import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  type Message,
} from 'discord.js';
import type { Logger } from 'pino';
import { buildCustomId } from '../../interactions/custom-id.js';
import type {
  GuildSettings,
  GuildSettingsRepository,
} from '../../repositories/guild-settings-repository.js';
import type { OrderRepository } from '../../repositories/order-repository.js';
import type { CatalogService } from '../../services/catalog-service.js';
import type { PaymentService } from '../../services/payment-service.js';
import type { ActorContext } from '../../services/permission-service.js';
import { STORE_BRAND, formatIdr, hexColorToInt } from '../../utils/format.js';
import type { AiCsModelAdapter } from './gemini-cs-adapter.js';

export type StoreInfoChannelKey =
  'ROBUX_VILOG' | 'ROBUX_VISEND' | 'GIFT_ITEM_GAME' | 'LIMITED_ITEM' | 'REDFINGER';

export type StoreInfoChannelEnvKey =
  | 'ROBUX_VILOG_CHANNEL_ID'
  | 'ROBUX_VISEND_CHANNEL_ID'
  | 'GIFT_ITEM_GAME_CHANNEL_ID'
  | 'LIMITED_ITEM_CHANNEL_ID'
  | 'REDFINGER_CHANNEL_ID';

export interface StoreInfoChannelEntry {
  key: StoreInfoChannelKey;
  label: string;
  envKey: StoreInfoChannelEnvKey;
  channelId: string;
}

export interface StoreInfoChannelsEnv {
  ROBUX_VILOG_CHANNEL_ID?: string;
  ROBUX_VISEND_CHANNEL_ID?: string;
  GIFT_ITEM_GAME_CHANNEL_ID?: string;
  LIMITED_ITEM_CHANNEL_ID?: string;
  REDFINGER_CHANNEL_ID?: string;
}

const STORE_INFO_CHANNEL_DEFINITIONS: readonly {
  key: StoreInfoChannelKey;
  label: string;
  envKey: StoreInfoChannelEnvKey;
}[] = [
  { key: 'ROBUX_VILOG', label: 'ROBUX VILOG', envKey: 'ROBUX_VILOG_CHANNEL_ID' },
  { key: 'ROBUX_VISEND', label: 'ROBUX VISEND', envKey: 'ROBUX_VISEND_CHANNEL_ID' },
  { key: 'GIFT_ITEM_GAME', label: 'GIFT ITEM GAME', envKey: 'GIFT_ITEM_GAME_CHANNEL_ID' },
  { key: 'LIMITED_ITEM', label: 'LIMITED ITEM', envKey: 'LIMITED_ITEM_CHANNEL_ID' },
  { key: 'REDFINGER', label: 'REDFINGER', envKey: 'REDFINGER_CHANNEL_ID' },
];

const storeInfoWibPartsFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Jakarta',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export function formatStoreInfoTimestampWib(date: Date = new Date()): string {
  const parts = storeInfoWibPartsFormatter.formatToParts(date);
  const byType = new Map(parts.map((part) => [part.type, part.value]));
  const day = byType.get('day') ?? '01';
  const month = byType.get('month') ?? '01';
  const year = byType.get('year') ?? '2026';
  const rawHour = byType.get('hour') ?? '00';
  const hour = rawHour === '24' ? '00' : rawHour;
  const minute = byType.get('minute') ?? '00';
  return `${day}/${month}/${year} ${hour}:${minute} WIB`;
}

export function resolveStoreInfoChannels(env: StoreInfoChannelsEnv): StoreInfoChannelEntry[] {
  const resolved: StoreInfoChannelEntry[] = [];
  for (const def of STORE_INFO_CHANNEL_DEFINITIONS) {
    const channelId = env[def.envKey]?.trim();
    if (channelId) {
      resolved.push({
        key: def.key,
        label: def.label,
        envKey: def.envKey,
        channelId,
      });
    }
  }
  return resolved;
}

export function buildStoreInformationEmbed(params: {
  channels: readonly StoreInfoChannelEntry[];
  brandColorHex?: string | null;
  now?: Date;
}): EmbedBuilder | null {
  if (params.channels.length === 0) {
    return null;
  }

  const lines = params.channels.map((entry, index) => {
    const branch =
      params.channels.length === 1
        ? '└'
        : index === 0
          ? '┌'
          : index === params.channels.length - 1
            ? '└'
            : '├';
    return `${branch} : ${entry.label} <#${entry.channelId}>`;
  });

  return new EmbedBuilder()
    .setColor(hexColorToInt(params.brandColorHex))
    .setTitle('📍 Store Information!')
    .setDescription(lines.join('\n'))
    .setFooter({
      text: `${STORE_BRAND.name} • ${formatStoreInfoTimestampWib(params.now)}`,
    });
}

export interface AiCsMessageLike {
  id: string;
  guildId: string | null;
  channelId: string;
  content: string;
  author: { id: string; bot: boolean; username?: string };
  reply: (options: Parameters<Message['reply']>[0]) => Promise<unknown>;
}

export type AiCsHandleOutcome =
  | {
      handled: false;
      reason: 'IGNORED' | 'NOT_TRIGGERED' | 'ORDER_TICKET_CHANNEL' | 'COOLDOWN' | 'EMPTY_QUESTION';
    }
  | { handled: true; source: 'AI' | 'FAQ_FALLBACK' };

interface StoreGroundContext {
  settings: GuildSettings | null;
  isOpen: boolean;
  hours: string;
  productLines: string[];
  paymentLabels: string[];
  storeInfoChannels: readonly StoreInfoChannelEntry[];
}

function buildQuickActionRow(): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(buildCustomId({ domain: 'shop', action: 'refresh' }))
      .setLabel('Order Sekarang')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(buildCustomId({ domain: 'support', action: 'open' }))
      .setLabel('Buka Support')
      .setStyle(ButtonStyle.Secondary),
  );
}

function matchStoreInfoChannelsForQuestion(
  question: string,
  channels: readonly StoreInfoChannelEntry[],
): StoreInfoChannelEntry[] {
  if (channels.length === 0) {
    return [];
  }

  const matchedKeys = new Set<StoreInfoChannelKey>();
  if (/\bvilog\b/i.test(question)) {
    matchedKeys.add('ROBUX_VILOG');
  }
  if (/\bvisend\b/i.test(question)) {
    matchedKeys.add('ROBUX_VISEND');
  }
  if (/\brobux\b/i.test(question) && matchedKeys.size === 0) {
    matchedKeys.add('ROBUX_VILOG');
    matchedKeys.add('ROBUX_VISEND');
  }
  if (/(gift\s*item|\bgig\b|gamepass)/i.test(question)) {
    matchedKeys.add('GIFT_ITEM_GAME');
  }
  if (/\blimited\b/i.test(question)) {
    matchedKeys.add('LIMITED_ITEM');
  }
  if (/(red\s*finger|\brf\b)/i.test(question)) {
    matchedKeys.add('REDFINGER');
  }

  return channels.filter((entry) => matchedKeys.has(entry.key));
}

export function buildLocalFaqReply(question: string, ctx: StoreGroundContext): string {
  const q = question.toLowerCase();
  const orderChannelHint = ctx.settings?.shopChannelId
    ? `<#${ctx.settings.shopChannelId}>`
    : 'panel Order';
  const vouchChannelHint = ctx.settings?.vouchChannelId
    ? `<#${ctx.settings.vouchChannelId}>`
    : 'channel Vouch';

  const matchedChannels = matchStoreInfoChannelsForQuestion(q, ctx.storeInfoChannels);
  if (matchedChannels.length > 0) {
    const channelHints = matchedChannels
      .map((entry) => `**${entry.label}** di <#${entry.channelId}>`)
      .join(', ');
    return `Untuk informasi & pemesanan ${channelHints}, kamu bisa langsung cek channel tersebut atau lihat daftar lengkapnya di **Store Information** di bawah ya!`;
  }

  if (/(cara\s*(order|beli|pesan)|gimana\s*(order|beli|pesan)|mau\s*(order|beli|pesan))/i.test(q)) {
    return [
      `Gampang banget! Klik tombol **Order Sekarang** di bawah atau buka ${orderChannelHint}, pilih produk di dropdown → bot langsung bikin ticket privat.`,
      'Setelah transfer, tinggal kirim foto bukti bayar langsung di dalam ticket itu, lalu tunggu admin verifikasi ya!',
    ].join('\n');
  }

  if (/(harga|list|pricelist|daftar|stok|ready|ada\s+apa)/i.test(q)) {
    const preview =
      ctx.productLines.length > 0
        ? ctx.productLines.slice(0, 8).join('\n')
        : '_Belum ada produk aktif saat ini._';
    return `Ini sebagian produk aktif di **${STORE_BRAND.name}** sekarang:\n${preview}\n\nKlik **Order Sekarang** di bawah untuk lihat lengkap dan langsung pesan!`;
  }

  if (/(bayar|payment|qris|dana|ovo|gopay|bca|bri|mandiri|transfer|ewallet|e-wallet)/i.test(q)) {
    const methods =
      ctx.paymentLabels.length > 0
        ? ctx.paymentLabels.join(', ')
        : 'QRIS, Transfer Bank, dan E-Wallet resmi';
    return `Kami terima pembayaran lewat **${methods}** (verifikasi manual oleh staff). Detail rekening/QRIS resmi muncul otomatis begitu lo bikin ticket order.`;
  }

  if (/(buka|tutup|open|close|jam|operasional|online)/i.test(q)) {
    const statusText = ctx.isOpen ? '🟢 **BUKA (OPEN)**' : '🔴 **TUTUP (CLOSED)**';
    return `Status **${STORE_BRAND.name}** sekarang: ${statusText}.\nJam operasional: **${ctx.hours}**.`;
  }

  if (/(aman|trusted|scam|tipu|vouch|testi|legit)/i.test(q)) {
    return `Aman 100%! **${STORE_BRAND.footerText}** — lo bisa cek testimoni pembeli asli langsung di ${vouchChannelHint}. Ingat juga, kami **ga pernah** minta password, cookie, atau kode OTP akun lo.`;
  }

  if (/(refund|kendala|masalah|komplain|lama|belum\s+masuk|admin|staff|cs)/i.test(q)) {
    return 'Kalau ada kendala pesanan, pembayaran, atau pertanyaan khusus, langsung klik tombol **Buka Support** di bawah biar langsung ditangani staff kami ya!';
  }

  return [
    `Halo! Ada yang bisa dibantu di **${STORE_BRAND.name}**?`,
    `Status toko sekarang: ${ctx.isOpen ? '🟢 **OPEN**' : '🔴 **CLOSED**'} (${ctx.hours}).`,
    `Lo bisa langsung klik **Order Sekarang** buat lihat harga & pesan, atau **Buka Support** kalau mau tanya langsung ke admin.`,
  ].join('\n');
}

function buildAiSystemPrompt(ctx: StoreGroundContext): string {
  const productSummary =
    ctx.productLines.length > 0
      ? ctx.productLines.slice(0, 30).join('\n')
      : '(Belum ada produk aktif)';
  const paymentSummary =
    ctx.paymentLabels.length > 0 ? ctx.paymentLabels.join(', ') : '(Belum diatur)';
  const storeInfoChannelSummary =
    ctx.storeInfoChannels.length > 0
      ? [
          '- Channel Store Information (Order & Info Per Kategori):',
          ...ctx.storeInfoChannels.map((entry) => `  • ${entry.label}: <#${entry.channelId}>`),
        ].join('\n')
      : null;

  return [
    `Kamu adalah CS ramah dari toko Discord "${STORE_BRAND.name}" (${STORE_BRAND.footerText}).`,
    'Gunakan bahasa Indonesia santai, akrab, sopan, dan ringkas (maksimal 3-5 kalimat). Jangan kaku seperti robot.',
    '',
    'DATA TOKO ASLI SAAT INI (JANGAN PERNAH MENGARANG HARGA/STOK DI LUAR DATA INI):',
    `- Status Toko: ${ctx.isOpen ? 'BUKA (OPEN)' : 'TUTUP (CLOSED)'}`,
    `- Jam Operasional: ${ctx.hours}`,
    `- Metode Pembayaran Aktif: ${paymentSummary}`,
    ctx.settings?.shopChannelId ? `- Channel Order: <#${ctx.settings.shopChannelId}>` : null,
    ctx.settings?.vouchChannelId
      ? `- Channel Testimoni/Vouch: <#${ctx.settings.vouchChannelId}>`
      : null,
    storeInfoChannelSummary,
    '- Daftar Produk & Harga IDR:',
    productSummary,
    '',
    'ATURAN KETAT:',
    '1. Jawab HANYA berdasarkan data di atas. Jika produk/harga tidak ada di daftar, bilang jujur belum tersedia dan sarankan klik Buka Support atau arahkan ke channel Store Information yang relevan jika tersedia.',
    '2. Jika calon pembeli bertanya tentang kategori yang punya channel di Store Information (misalnya ROBUX VILOG, ROBUX VISEND, GIFT ITEM GAME, LIMITED ITEM, REDFINGER), sebutkan channel terkaitnya (`<#channelId>`) agar pembeli mudah langsung cek.',
    '3. Cara order: pilih produk di panel Order / tombol "Order Sekarang" atau masuk ke channel kategori di Store Information -> bot buka ticket privat -> transfer -> kirim foto bukti transfer langsung di ticket.',
    '4. TOKO ACIL TIDAK PERNAH meminta password, cookie .ROBLOSECURITY, email, atau kode OTP/2FA (kecuali informasi resmi yang hanya ditangani langsung di dalam ticket privat sesuai layanan).',
    '5. Jangan pernah menjanjikan diskon manual, approve pembayaran, atau refund — untuk komplain/kendala arahkan klik tombol "Buka Support".',
  ]
    .filter((line): line is string => line !== null)
    .join('\n');
}

export class AiCsResponder {
  private readonly adapter: AiCsModelAdapter;
  private readonly settingsRepo: GuildSettingsRepository;
  private readonly orderRepo: OrderRepository;
  private readonly catalogService: CatalogService;
  private readonly paymentService: PaymentService;
  private readonly logger: Logger;
  private readonly targetGuildId: string;
  private readonly aiCsChannelId: string | null;
  private readonly storeInfoChannels: readonly StoreInfoChannelEntry[];
  private readonly cooldownMs: number;
  private readonly lastReplyByUser = new Map<string, number>();

  public constructor(params: {
    adapter: AiCsModelAdapter;
    settingsRepo: GuildSettingsRepository;
    orderRepo: OrderRepository;
    catalogService: CatalogService;
    paymentService: PaymentService;
    logger: Logger;
    targetGuildId: string;
    aiCsChannelId?: string | null;
    storeInfoChannels?: readonly StoreInfoChannelEntry[];
    cooldownSeconds?: number;
  }) {
    this.adapter = params.adapter;
    this.settingsRepo = params.settingsRepo;
    this.orderRepo = params.orderRepo;
    this.catalogService = params.catalogService;
    this.paymentService = params.paymentService;
    this.logger = params.logger;
    this.targetGuildId = params.targetGuildId;
    this.aiCsChannelId = params.aiCsChannelId?.trim() || null;
    this.storeInfoChannels = params.storeInfoChannels ?? [];
    this.cooldownMs = (params.cooldownSeconds ?? 10) * 1000;
  }

  public getStatusSummary(): {
    aiEnabled: boolean;
    modelName: string;
    dedicatedChannelId: string | null;
    storeInfoChannels: readonly StoreInfoChannelEntry[];
  } {
    return {
      aiEnabled: this.adapter.isConfigured,
      modelName: this.adapter.modelName,
      dedicatedChannelId: this.aiCsChannelId,
      storeInfoChannels: this.storeInfoChannels,
    };
  }

  public async handleMessage(
    message: AiCsMessageLike,
    botUserId: string | null | undefined,
  ): Promise<AiCsHandleOutcome> {
    if (message.author.bot || !message.guildId || message.guildId !== this.targetGuildId) {
      return { handled: false, reason: 'IGNORED' };
    }

    const isDedicatedChannel =
      this.aiCsChannelId !== null && message.channelId === this.aiCsChannelId;
    const mentionRegex = botUserId ? new RegExp(`<@!?${botUserId}>`, 'g') : null;
    const isMentioned = mentionRegex ? mentionRegex.test(message.content) : false;

    if (!isDedicatedChannel && !isMentioned) {
      return { handled: false, reason: 'NOT_TRIGGERED' };
    }

    // Never interfere inside active order ticket channels!
    if (this.orderRepo.findByTicketChannelId(message.channelId)) {
      return { handled: false, reason: 'ORDER_TICKET_CHANNEL' };
    }

    const cleanedQuestion = (
      mentionRegex ? message.content.replace(mentionRegex, '') : message.content
    ).trim();

    if (cleanedQuestion.length === 0) {
      if (!isMentioned) {
        return { handled: false, reason: 'EMPTY_QUESTION' };
      }
    }

    const nowMs = Date.now();
    const lastTs = this.lastReplyByUser.get(message.author.id) ?? 0;
    if (nowMs - lastTs < this.cooldownMs) {
      return { handled: false, reason: 'COOLDOWN' };
    }
    this.lastReplyByUser.set(message.author.id, nowMs);

    const storeCtx = this.collectLiveStoreContext();
    const questionForReply = cleanedQuestion || 'Halo, saya mau tanya tentang TOKO ACIL';

    let replyText: string;
    let source: 'AI' | 'FAQ_FALLBACK' = 'FAQ_FALLBACK';

    if (this.adapter.isConfigured) {
      const aiResult = await this.adapter.generateReply({
        systemPrompt: buildAiSystemPrompt(storeCtx),
        userMessage: questionForReply.slice(0, 600),
      });

      if (aiResult.ok) {
        replyText = aiResult.text;
        source = 'AI';
      } else {
        this.logger.warn(
          { reason: aiResult.reason, detail: aiResult.detail },
          'Gemini CS failed; falling back to local FAQ reply',
        );
        replyText = buildLocalFaqReply(questionForReply, storeCtx);
      }
    } else {
      replyText = buildLocalFaqReply(questionForReply, storeCtx);
    }

    const storeInfoEmbed = buildStoreInformationEmbed({
      channels: this.storeInfoChannels,
      brandColorHex: storeCtx.settings?.brandColorHex,
    });

    await message.reply({
      content: replyText,
      ...(storeInfoEmbed ? { embeds: [storeInfoEmbed] } : {}),
      components: [buildQuickActionRow()],
      allowedMentions: { repliedUser: true, parse: [] },
    });

    return { handled: true, source };
  }

  private collectLiveStoreContext(): StoreGroundContext {
    const systemActor: ActorContext = {
      userId: 'SYSTEM_AI_CS',
      guildId: this.targetGuildId,
      guildOwnerId: null,
      roleIds: [],
    };
    const settings = this.settingsRepo.findByGuildId(this.targetGuildId);
    const catalog = this.catalogService.getActiveCatalog(systemActor);
    const methods = this.paymentService.listPaymentMethods(systemActor, { activeOnly: true });

    const productLines: string[] = [];
    for (const category of catalog.categories) {
      const items = catalog.productsByCategory.get(category.id) ?? [];
      for (const item of items) {
        const stockNote =
          item.product.deliveryMode === 'AUTO'
            ? item.availableStock && item.availableStock > 0
              ? `AUTO, stok ${item.availableStock}`
              : 'AUTO, stok habis'
            : 'MANUAL, ready';
        productLines.push(
          `• [${category.name}] ${item.product.name} — ${formatIdr(item.product.price)} (${stockNote})`,
        );
      }
    }

    return {
      settings,
      isOpen: settings?.storeIsOpen ?? true,
      hours: settings?.operationalHoursText?.trim() || 'Setiap hari • 08:00 - 23:00 WIB',
      productLines,
      paymentLabels: methods.map((m) => m.label),
      storeInfoChannels: this.storeInfoChannels,
    };
  }
}
