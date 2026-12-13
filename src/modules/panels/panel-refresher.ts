import { ChannelType, type Client, type TextChannel } from 'discord.js';
import type { Logger } from 'pino';
import type { VipTierConfig } from '../loyalty/vip-tiers.js';
import type { GuildSettingsRepository } from '../../repositories/guild-settings-repository.js';
import type {
  StorefrontPanelRepository,
  StorefrontPanelType,
} from '../../repositories/storefront-panel-repository.js';
import type { CatalogService } from '../../services/catalog-service.js';
import type { PaymentService } from '../../services/payment-service.js';
import type { ActorContext } from '../../services/permission-service.js';
import type { ReportService } from '../../services/report-service.js';
import type { VouchService } from '../../services/vouch-service.js';
import {
  buildPaymentInfoPanel,
  buildPricelistPanel,
  buildQuickOrderPanel,
  buildStoreStatusPanel,
  buildSupportAreaPanel,
  buildTopSpendersPanel,
  type ComponentsV2Payload,
} from '../../ui/components-v2/storefront-panels.js';

export class StorefrontPanelRefresher {
  private readonly client: Client;
  private readonly logger: Logger;
  private readonly panelRepo: StorefrontPanelRepository;
  private readonly settingsRepo: GuildSettingsRepository;
  private readonly catalogService: CatalogService;
  private readonly paymentService: PaymentService;
  private readonly reportService: ReportService;
  private readonly vouchService: VouchService;
  private readonly vipTiers: readonly VipTierConfig[];

  public constructor(params: {
    client: Client;
    logger: Logger;
    panelRepo: StorefrontPanelRepository;
    settingsRepo: GuildSettingsRepository;
    catalogService: CatalogService;
    paymentService: PaymentService;
    reportService: ReportService;
    vouchService: VouchService;
    vipTiers?: readonly VipTierConfig[];
  }) {
    this.client = params.client;
    this.logger = params.logger;
    this.panelRepo = params.panelRepo;
    this.settingsRepo = params.settingsRepo;
    this.catalogService = params.catalogService;
    this.paymentService = params.paymentService;
    this.reportService = params.reportService;
    this.vouchService = params.vouchService;
    this.vipTiers = params.vipTiers ?? [];
  }

  public track(input: {
    guildId: string;
    panelType: StorefrontPanelType;
    categoryId?: number | null;
    channelId: string;
    messageId: string;
  }): void {
    this.panelRepo.recordPanel(input);
  }

  public async refresh(
    guildId: string,
    types: readonly StorefrontPanelType[],
  ): Promise<{ refreshedCount: number; prunedCount: number }> {
    const panels = this.panelRepo.listByGuildAndTypes(guildId, types);
    if (panels.length === 0) {
      return { refreshedCount: 0, prunedCount: 0 };
    }

    const systemActor: ActorContext = {
      userId: 'SYSTEM_PANEL_REFRESHER',
      guildId,
      guildOwnerId: null,
      roleIds: [],
    };
    const settings = this.settingsRepo.findByGuildId(guildId);

    let refreshedCount = 0;
    let prunedCount = 0;

    for (const panel of panels) {
      try {
        const fetchedChannel = await this.client.channels.fetch(panel.channelId);
        if (!fetchedChannel || fetchedChannel.type !== ChannelType.GuildText) {
          this.panelRepo.deleteByMessageId(panel.messageId);
          prunedCount += 1;
          continue;
        }

        const textChannel = fetchedChannel as TextChannel;
        const message = await textChannel.messages.fetch(panel.messageId);
        const payload = this.buildPayloadForPanel(
          systemActor,
          guildId,
          panel.panelType,
          panel.categoryId,
          settings,
        );
        if (!payload) {
          continue;
        }

        await message.edit({
          flags: payload.flags,
          components: payload.components,
          files: payload.files,
        });
        this.panelRepo.touchUpdatedAt(panel.messageId);
        refreshedCount += 1;
      } catch (error) {
        const discordCode =
          typeof error === 'object' && error !== null && 'code' in error
            ? Number((error as { code?: unknown }).code)
            : null;
        if (discordCode === 10008 || discordCode === 10003) {
          // Message or channel was manually deleted by admin — prune stale tracker cleanly
          this.panelRepo.deleteByMessageId(panel.messageId);
          prunedCount += 1;
        } else {
          this.logger.warn(
            { err: error, panelType: panel.panelType, messageId: panel.messageId },
            'Failed to auto-refresh storefront panel',
          );
        }
      }
    }

    return { refreshedCount, prunedCount };
  }

  private buildPayloadForPanel(
    actor: ActorContext,
    guildId: string,
    panelType: StorefrontPanelType,
    categoryId: number | null,
    settings: ReturnType<GuildSettingsRepository['findByGuildId']>,
  ): ComponentsV2Payload | null {
    if (panelType === 'ORDER') {
      const catalog = this.catalogService.getActiveCatalog(actor);
      const categoryFilter = categoryId
        ? (catalog.categories.find((c) => c.id === categoryId) ?? null)
        : null;
      return buildQuickOrderPanel({ catalog, settings, categoryFilter });
    }

    if (panelType === 'PRICELIST') {
      const catalog = this.catalogService.getActiveCatalog(actor);
      const categoryFilter = categoryId
        ? (catalog.categories.find((c) => c.id === categoryId) ?? null)
        : null;
      return buildPricelistPanel({ catalog, settings, categoryFilter });
    }

    if (panelType === 'PAYMENT') {
      const methods = this.paymentService.listPaymentMethods(actor, { activeOnly: true });
      return buildPaymentInfoPanel({ methods, settings });
    }

    if (panelType === 'TOP_SPENDERS') {
      const spenders = this.reportService.getTopSpenders(actor, 10);
      const vouchSummary = this.vouchService.getGuildStats(guildId);
      return buildTopSpendersPanel({
        spenders,
        settings,
        vouchSummary,
        vipTiers: this.vipTiers,
      });
    }

    if (panelType === 'STATUS') {
      return buildStoreStatusPanel({
        settings,
        isOpen: settings?.storeIsOpen ?? true,
      });
    }

    if (panelType === 'SUPPORT') {
      return buildSupportAreaPanel(settings);
    }

    return null;
  }
}
