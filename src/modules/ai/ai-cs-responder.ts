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
  CustomOrderPanelRecord,
  CustomOrderPanelRepository,
} from '../../repositories/custom-order-panel-repository.js';
import type {
  GuildSettings,
  GuildSettingsRepository,
} from '../../repositories/guild-settings-repository.js';
import type { OrderRepository } from '../../repositories/order-repository.js';
import type {
  ActiveCatalogView,
  CatalogService,
  ProductAvailabilityView,
} from '../../services/catalog-service.js';
import type { PaymentService } from '../../services/payment-service.js';
import type { ActorContext } from '../../services/permission-service.js';
import { STORE_BRAND, hexColorToInt } from '../../utils/format.js';
import { GUILD_EMOJIS } from '../../utils/guild-emojis.js';
import type { AiCsModelAdapter } from './gemini-cs-adapter.js';

export type StoreInfoChannelKey =
  'ROBUX_VILOG' | 'ROBUX_VISEND' | 'GIFT_ITEM_GAME' | 'LIMITED_ITEM' | 'REDFINGER';

export type StoreInfoChannelEnvKey =
  | 'ROBUX_VILOG_CHANNEL_ID'
  | 'ROBUX_VISEND_CHANNEL_ID'
  | 'GIFT_ITEM_GAME_CHANNEL_ID'
  | 'LIMITED_ITEM_CHANNEL_ID'
  | 'REDFINGER_CHANNEL_ID';

export type StoreInfoStockStatus = 'READY' | 'KOSONG';

export interface StoreInfoChannelEntry {
  key: StoreInfoChannelKey;
  label: string;
  envKey: StoreInfoChannelEnvKey;
  channelId: string;
}

export interface StoreInfoChannelDisplayEntry extends StoreInfoChannelEntry {
  stockStatus: StoreInfoStockStatus;
}

export interface StoreInfoChannelsEnv {
  ROBUX_VILOG_CHANNEL_ID?: string;
  ROBUX_VISEND_CHANNEL_ID?: string;
  GIFT_ITEM_GAME_CHANNEL_ID?: string;
  LIMITED_ITEM_CHANNEL_ID?: string;
  REDFINGER_CHANNEL_ID?: string;
}

const STORE_INFO_MARKER = 'Store Information!';

const STORE_INFO_CHANNEL_DEFINITIONS: readonly {
  key: StoreInfoChannelKey;
  label: string;
  envKey: StoreInfoChannelEnvKey;
  emojiTag: string;
  catalogMatcher: RegExp;
}[] = [
  {
    key: 'ROBUX_VILOG',
    label: 'ROBUX VILOG',
    envKey: 'ROBUX_VILOG_CHANNEL_ID',
    emojiTag: GUILD_EMOJIS.robux.tag,
    catalogMatcher: /(vilog|via\s*login)/i,
  },
  {
    key: 'ROBUX_VISEND',
    label: 'ROBUX VISEND',
    envKey: 'ROBUX_VISEND_CHANNEL_ID',
    emojiTag: GUILD_EMOJIS.robux.tag,
    catalogMatcher: /(visend|via\s*send|via\s*username)/i,
  },
  {
    key: 'GIFT_ITEM_GAME',
    label: 'GIFT ITEM GAME',
    envKey: 'GIFT_ITEM_GAME_CHANNEL_ID',
    emojiTag: GUILD_EMOJIS.roblox.tag,
    catalogMatcher: /(gift\s*item|gif\s*item|\bgig\b|gamepass|game\s*pass)/i,
  },
  {
    key: 'LIMITED_ITEM',
    label: 'LIMITED ITEM',
    envKey: 'LIMITED_ITEM_CHANNEL_ID',
    emojiTag: GUILD_EMOJIS.pricetag.tag,
    catalogMatcher: /\blimited\b/i,
  },
  {
    key: 'REDFINGER',
    label: 'REDFINGER',
    envKey: 'REDFINGER_CHANNEL_ID',
    emojiTag: GUILD_EMOJIS.redfinger.tag,
    catalogMatcher: /(red\s*finger|\brf\b)/i,
  },
];

const STORE_INFO_DEF_BY_KEY = new Map(
  STORE_INFO_CHANNEL_DEFINITIONS.map((def) => [def.key, def] as const),
);

const EMPTY_STOCK_TEXT_REGEX =
  /^(0+([.,]0+)?|kosong|habis|sold\s*out|out\s*of\s*stock|empty|none|tutup|closed|-)$/i;

const QUESTION_OR_INTENT_REGEX =
  /(\?|\b(cara|gimana|gmn|bagaimana|dimana|dmn|dmna|berapa|brp|brpa|kapan|harga|pricelist|price\s*list|list|daftar|order|beli|pesan|pesen|buy|checkout|cek\s*stok|ready|stok|stock|restock|restok|kosong|habis|tanya|nanya|mau\s+(beli|order|pesan|tanya|nanya)|bayar|payment|qris|transfer|dana|gopay|ovo|seabank|bca|bri|mandiri|buka|tutup|open|close|jam\s*(buka|operasional)|aman|trusted|legit|vouch|testi|refund|kendala|masalah|komplain|support|tiket|ticket|rekber|middleman)\b)/i;

const PRODUCT_KEYWORD_REGEX =
  /\b(robux|rbx|robuk|vilog|via\s*login|visend|via\s*send|via\s*username|gift\s*item|gif\s*item|gig|gamepass|game\s*pass|limited|redfinger|red\s*finger|rf|redeem|voucher|kode)\b/i;

const CASUAL_ACK_ONLY_REGEX =
  /^(makasih|terima\s*kasih|terimakasih|thx|thanks|tq|ty|oke|ok|okay|sip|siap|mantap|aman|udah|sudah|done|gas|wkwk+|haha+|hehe+|nice)\b/i;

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

export function isStoreInquiryMessage(content: string): boolean {
  const trimmed = content.trim();
  if (trimmed.length === 0) {
    return false;
  }

  const hasQuestionMark = trimmed.includes('?');
  const hasProductKeyword = PRODUCT_KEYWORD_REGEX.test(trimmed);
  const hasQuestionOrIntent = QUESTION_OR_INTENT_REGEX.test(trimmed);

  if (
    !hasQuestionMark &&
    CASUAL_ACK_ONLY_REGEX.test(trimmed) &&
    !/\b(mau|beli|order|pesan|pesen|ready|stok|stock|harga|berapa|brp|dimana|dmn|cara)\b/i.test(
      trimmed,
    )
  ) {
    return false;
  }

  return hasQuestionMark || hasProductKeyword || hasQuestionOrIntent;
}

export function isCustomPanelStockReady(panel: CustomOrderPanelRecord): boolean {
  if (!panel.isOpen) {
    return false;
  }
  const stockText = panel.stockText?.trim();
  if (stockText && EMPTY_STOCK_TEXT_REGEX.test(stockText)) {
    return false;
  }
  return true;
}

export function resolveStoreInfoChannelStatuses(params: {
  channels: readonly StoreInfoChannelEntry[];
  catalog: ActiveCatalogView;
  customPanels: readonly CustomOrderPanelRecord[];
}): StoreInfoChannelDisplayEntry[] {
  const allProducts: ProductAvailabilityView[] = [];
  for (const items of params.catalog.productsByCategory.values()) {
    allProducts.push(...items);
  }

  return params.channels.map((entry) => {
    // 1. Check custom order panel bound directly to this channelId (newest panel first)
    const channelPanel = params.customPanels.find((panel) => panel.channelId === entry.channelId);
    if (channelPanel) {
      return {
        ...entry,
        stockStatus: isCustomPanelStockReady(channelPanel) ? 'READY' : 'KOSONG',
      };
    }

    // 2. Check active catalog products matching this category/channel key
    const def = STORE_INFO_DEF_BY_KEY.get(entry.key);
    if (def) {
      const matchedProducts = allProducts.filter(
        (item) =>
          def.catalogMatcher.test(item.categoryName) || def.catalogMatcher.test(item.product.name),
      );
      if (matchedProducts.length > 0) {
        const hasReadyProduct = matchedProducts.some((item) => item.isPurchasable);
        return {
          ...entry,
          stockStatus: hasReadyProduct ? 'READY' : 'KOSONG',
        };
      }
    }

    // 3. Fallback: check custom order panel matching by title/slug
    if (def) {
      const titledPanel = params.customPanels.find(
        (panel) => def.catalogMatcher.test(panel.title) || def.catalogMatcher.test(panel.slug),
      );
      if (titledPanel) {
        return {
          ...entry,
          stockStatus: isCustomPanelStockReady(titledPanel) ? 'READY' : 'KOSONG',
        };
      }
    }

    return {
      ...entry,
      stockStatus: 'KOSONG',
    };
  });
}

export function buildStoreInformationEmbed(params: {
  channels: readonly StoreInfoChannelDisplayEntry[];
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
    const itemEmoji = STORE_INFO_DEF_BY_KEY.get(entry.key)?.emojiTag ?? GUILD_EMOJIS.arrow.tag;
    const stockBadge =
      entry.stockStatus === 'READY'
        ? `${GUILD_EMOJIS.approved.tag} **READY**`
        : `${GUILD_EMOJIS.disapprove.tag} **KOSONG**`;
    return `${branch} ${itemEmoji} **${entry.label}** <#${entry.channelId}> — ${stockBadge}`;
  });

  return new EmbedBuilder()
    .setColor(hexColorToInt(params.brandColorHex))
    .setDescription(
      [`### ${GUILD_EMOJIS.pinned.tag} ${STORE_INFO_MARKER}`, '', ...lines].join('\n'),
    )
    .setFooter({
      text: `${STORE_BRAND.name} • ${formatStoreInfoTimestampWib(params.now)}`,
    });
}

export interface SentMessageLike {
  id?: string;
  author?: { id: string };
  embeds?: readonly { title?: string | null; description?: string | null }[];
  delete?: () => Promise<unknown>;
}

interface ChannelMessageManagerLike {
  fetch?: (options: { limit: number }) => Promise<{
    values: () => IterableIterator<SentMessageLike>;
  }>;
  delete?: (messageId: string) => Promise<unknown>;
}

export interface AiCsMessageLike {
  id: string;
  guildId: string | null;
  channelId: string;
  content: string;
  author: { id: string; bot: boolean; username?: string };
  channel?: unknown;
  reply: (options: Parameters<Message['reply']>[0]) => Promise<unknown>;
}

export type AiCsHandleOutcome =
  | {
      handled: false;
      reason:
        | 'IGNORED'
        | 'NOT_TRIGGERED'
        | 'NOT_A_QUESTION'
        | 'ORDER_TICKET_CHANNEL'
        | 'COOLDOWN'
        | 'EMPTY_QUESTION'
        | 'NO_STORE_INFO_CHANNELS';
    }
  | { handled: true; source: 'STORE_INFO' };

function buildQuickActionRow(): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(buildCustomId({ domain: 'shop', action: 'refresh' }))
      .setLabel('Order Sekarang')
      .setEmoji(GUILD_EMOJIS.shoppingCart.button)
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(buildCustomId({ domain: 'support', action: 'open' }))
      .setLabel('Buka Support')
      .setEmoji(GUILD_EMOJIS.ticket.button)
      .setStyle(ButtonStyle.Secondary),
  );
}

function getChannelMessageManager(channel: unknown): ChannelMessageManagerLike | null {
  if (!channel || typeof channel !== 'object' || !('messages' in channel)) {
    return null;
  }
  const messages = (channel as { messages?: unknown }).messages;
  if (!messages || typeof messages !== 'object') {
    return null;
  }
  return messages as ChannelMessageManagerLike;
}

function isStoreInformationBotMessage(
  msg: SentMessageLike,
  botUserId: string | null | undefined,
): boolean {
  if (botUserId && msg.author?.id !== botUserId) {
    return false;
  }
  return Boolean(
    msg.embeds?.some(
      (embed) =>
        embed.description?.includes(STORE_INFO_MARKER) || embed.title?.includes(STORE_INFO_MARKER),
    ),
  );
}

export class AiCsResponder {
  private readonly adapter: AiCsModelAdapter;
  private readonly settingsRepo: GuildSettingsRepository;
  private readonly orderRepo: OrderRepository;
  private readonly catalogService: CatalogService;
  private readonly paymentService: PaymentService;
  private readonly customOrderPanelRepo: CustomOrderPanelRepository | null;
  private readonly logger: Logger;
  private readonly targetGuildId: string;
  private readonly aiCsChannelId: string | null;
  private readonly storeInfoChannels: readonly StoreInfoChannelEntry[];
  private readonly cooldownMs: number;
  private readonly lastReplyByUser = new Map<string, number>();
  private readonly lastStickyMessageByChannel = new Map<string, SentMessageLike>();
  private readonly channelLocks = new Map<string, Promise<void>>();

  public constructor(params: {
    adapter: AiCsModelAdapter;
    settingsRepo: GuildSettingsRepository;
    orderRepo: OrderRepository;
    catalogService: CatalogService;
    paymentService: PaymentService;
    customOrderPanelRepo?: CustomOrderPanelRepository | null;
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
    this.customOrderPanelRepo = params.customOrderPanelRepo ?? null;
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
    } else if (!isMentioned && !isStoreInquiryMessage(cleanedQuestion)) {
      return { handled: false, reason: 'NOT_A_QUESTION' };
    }

    if (this.storeInfoChannels.length === 0) {
      return { handled: false, reason: 'NO_STORE_INFO_CHANNELS' };
    }

    const nowMs = Date.now();
    const lastTs = this.lastReplyByUser.get(message.author.id) ?? 0;
    if (nowMs - lastTs < this.cooldownMs) {
      return { handled: false, reason: 'COOLDOWN' };
    }
    this.lastReplyByUser.set(message.author.id, nowMs);

    return this.withChannelLock(message.channelId, async () => {
      const { settings, displayChannels } = this.collectLiveStoreInfoState();
      const storeInfoEmbed = buildStoreInformationEmbed({
        channels: displayChannels,
        brandColorHex: settings?.brandColorHex,
      });

      if (!storeInfoEmbed) {
        return { handled: false, reason: 'NO_STORE_INFO_CHANNELS' } as const;
      }

      await this.deletePreviousStickyMessage(message, botUserId);

      const sent = (await message.reply({
        embeds: [storeInfoEmbed],
        components: [buildQuickActionRow()],
        allowedMentions: { repliedUser: true, parse: [] },
      })) as SentMessageLike | undefined;

      if (sent) {
        this.lastStickyMessageByChannel.set(message.channelId, sent);
      }

      return { handled: true, source: 'STORE_INFO' } as const;
    });
  }

  private async withChannelLock<T>(channelId: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.channelLocks.get(channelId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = previous.then(() => current);
    this.channelLocks.set(channelId, chained);

    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.channelLocks.get(channelId) === chained) {
        this.channelLocks.delete(channelId);
      }
    }
  }

  private async deletePreviousStickyMessage(
    message: AiCsMessageLike,
    botUserId: string | null | undefined,
  ): Promise<void> {
    const msgManager = getChannelMessageManager(message.channel);
    const tracked = this.lastStickyMessageByChannel.get(message.channelId);
    if (tracked) {
      this.lastStickyMessageByChannel.delete(message.channelId);
      try {
        if (typeof tracked.delete === 'function') {
          await tracked.delete();
          return;
        }
        if (tracked.id && typeof msgManager?.delete === 'function') {
          await msgManager.delete(tracked.id);
          return;
        }
      } catch (error) {
        this.logger.debug(
          { err: error, channelId: message.channelId, messageId: tracked.id },
          'Previous sticky Store Information message was already removed',
        );
      }
    }

    // Also clean up any older Store Information embed left from before a bot restart
    if (typeof msgManager?.fetch !== 'function') {
      return;
    }

    try {
      const recentMessages = await msgManager.fetch({ limit: 15 });
      for (const candidate of recentMessages.values()) {
        if (isStoreInformationBotMessage(candidate, botUserId)) {
          if (typeof candidate.delete === 'function') {
            await candidate.delete().catch(() => undefined);
          }
        }
      }
    } catch (error) {
      this.logger.debug(
        { err: error, channelId: message.channelId },
        'Unable to scan recent messages for old sticky Store Information embed',
      );
    }
  }

  private collectLiveStoreInfoState(): {
    settings: GuildSettings | null;
    displayChannels: StoreInfoChannelDisplayEntry[];
  } {
    const systemActor: ActorContext = {
      userId: 'SYSTEM_AI_CS',
      guildId: this.targetGuildId,
      guildOwnerId: null,
      roleIds: [],
    };
    const settings = this.settingsRepo.findByGuildId(this.targetGuildId);
    const catalog = this.catalogService.getActiveCatalog(systemActor);
    const customPanels = this.customOrderPanelRepo
      ? this.customOrderPanelRepo.listByGuild(this.targetGuildId)
      : [];

    void this.paymentService;

    const displayChannels = resolveStoreInfoChannelStatuses({
      channels: this.storeInfoChannels,
      catalog,
      customPanels,
    });

    return { settings, displayChannels };
  }
}
