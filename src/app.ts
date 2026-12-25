import type { DatabaseSync } from 'node:sqlite';
import { Client, GatewayIntentBits } from 'discord.js';
import type { Logger } from 'pino';
import { createRegisteredCommands } from './commands/registry.js';
import type { CommandContext } from './commands/types.js';
import type { BotEnv } from './config/env.js';
import { openDatabase } from './database/connection.js';
import { runMigrations } from './database/migrator.js';
import { registerEvents } from './events/register-events.js';
import { createCustomerProfileHandlers } from './interactions/handlers/customer-profile-handlers.js';
import { createPaymentDeliveryHandlers } from './interactions/handlers/payment-delivery-handlers.js';
import { createRekberHandlers } from './interactions/handlers/rekber-handlers.js';
import { createStoreComponentHandlers } from './interactions/handlers/store-handlers.js';
import { createStorefrontHandlers } from './interactions/handlers/storefront-handlers.js';
import { createWebsiteBridgeHandlers } from './interactions/handlers/website-bridge-handlers.js';
import { InteractionRouter } from './interactions/router.js';
import { AiCsResponder, resolveStoreInfoChannels } from './modules/ai/ai-cs-responder.js';
import { WebsiteBridgeWorker } from './modules/bridge/website-bridge-worker.js';
import { HttpGeminiCsAdapter, type AiCsModelAdapter } from './modules/ai/gemini-cs-adapter.js';
import { ServerBoosterHandler } from './modules/community/booster-handler.js';
import { WelcomeMemberHandler, parseRoleIdList } from './modules/community/welcome-handler.js';
import { LocalDashboardServer } from './modules/dashboard/dashboard-server.js';
import { RestockNotifier } from './modules/inventory/restock-notifier.js';
import { parseVipTiersConfig } from './modules/loyalty/vip-tiers.js';
import { OrderExpirySweeper } from './modules/orders/order-expiry-sweeper.js';
import { StorefrontPanelRefresher } from './modules/panels/panel-refresher.js';
import { RobloxPayoutChannelListener } from './modules/roblox/payout-channel-listener.js';
import { HttpRobloxApiClient, type RobloxApiClient } from './modules/roblox/roblox-api-client.js';
import { AutoBackupScheduler } from './modules/system/auto-backup-scheduler.js';
import { DiscordSupportTicketAdapter } from './modules/tickets/discord-support-adapter.js';
import { DiscordTicketChannelAdapter } from './modules/tickets/discord-ticket-adapter.js';
import { AuditLogRepository } from './repositories/audit-log-repository.js';
import { CatalogRepository } from './repositories/catalog-repository.js';
import { CustomOrderPanelRepository } from './repositories/custom-order-panel-repository.js';
import { DeliveryRepository } from './repositories/delivery-repository.js';
import { GuildSettingsRepository } from './repositories/guild-settings-repository.js';
import { InventoryRepository } from './repositories/inventory-repository.js';
import { OrderRepository } from './repositories/order-repository.js';
import { PaymentRepository } from './repositories/payment-repository.js';
import { RekberRepository } from './repositories/rekber-repository.js';
import { ReportRepository } from './repositories/report-repository.js';
import { RestockSubscriptionRepository } from './repositories/restock-subscription-repository.js';
import { RobloxGroupRepository } from './repositories/roblox-group-repository.js';
import { StorefrontPanelRepository } from './repositories/storefront-panel-repository.js';
import { SupportTicketRepository } from './repositories/support-ticket-repository.js';
import { TicketRepository } from './repositories/ticket-repository.js';
import { VouchRepository } from './repositories/vouch-repository.js';
import { AuditService } from './services/audit-service.js';
import { CatalogService } from './services/catalog-service.js';
import { CustomerProfileService } from './services/customer-profile-service.js';
import { DeliveryService } from './services/delivery-service.js';
import { HealthService } from './services/health-service.js';
import { InventoryService } from './services/inventory-service.js';
import { OrderService } from './services/order-service.js';
import { PaymentService } from './services/payment-service.js';
import { PermissionService } from './services/permission-service.js';
import { RekberService, parseRekberFeeTiers } from './services/rekber-service.js';
import { ReportService } from './services/report-service.js';
import { RobloxPayoutService } from './services/roblox-payout-service.js';
import { SetupService, evaluateSetupCompleteness } from './services/setup-service.js';
import {
  SupportTicketService,
  type SupportTicketChannelAdapter,
} from './services/support-ticket-service.js';
import { TicketService, type TicketChannelAdapter } from './services/ticket-service.js';
import { VouchService } from './services/vouch-service.js';
import { InventoryCipher } from './utils/crypto.js';
import { createLogger } from './utils/logger.js';

export const APP_VERSION = '0.7.1';

export interface BotApplication {
  client: Client;
  db: DatabaseSync;
  logger: Logger;
  router: InteractionRouter;
  context: CommandContext;
  start: () => Promise<void>;
  shutdown: (reason: string) => Promise<void>;
}

export interface CreateBotApplicationOptions {
  logger?: Logger;
  client?: Client;
  ticketAdapter?: TicketChannelAdapter;
  supportTicketAdapter?: SupportTicketChannelAdapter;
  aiCsAdapter?: AiCsModelAdapter;
  robloxApiClient?: RobloxApiClient;
}

export function createBotApplication(
  env: BotEnv,
  options: CreateBotApplicationOptions = {},
): BotApplication {
  const logger = options.logger ?? createLogger(env.LOG_LEVEL);
  const db = openDatabase(env.DATABASE_PATH);

  const migrationResult = runMigrations(db);
  logger.info(
    {
      appliedNow: migrationResult.appliedNow.length,
      totalApplied: migrationResult.totalApplied,
    },
    'SQLite database initialized and migrations verified',
  );

  const settingsRepo = new GuildSettingsRepository(db);
  const auditRepo = new AuditLogRepository(db);
  const catalogRepo = new CatalogRepository(db);
  const orderRepo = new OrderRepository(db);
  const ticketRepo = new TicketRepository(db);
  const paymentRepo = new PaymentRepository(db);
  const inventoryRepo = new InventoryRepository(db);
  const deliveryRepo = new DeliveryRepository(db);
  const rekberRepo = new RekberRepository(db);
  const reportRepo = new ReportRepository(db);
  const restockRepo = new RestockSubscriptionRepository(db);
  const robloxGroupRepo = new RobloxGroupRepository(db);
  const panelRepo = new StorefrontPanelRepository(db);
  const customOrderPanelRepo = new CustomOrderPanelRepository(db);
  const supportTicketRepo = new SupportTicketRepository(db);
  const vouchRepo = new VouchRepository(db);

  const inventoryCipher = new InventoryCipher(env.INVENTORY_ENCRYPTION_KEY);
  const auditService = new AuditService(auditRepo, logger);

  const botOwnerIds = env.BOT_OWNER_IDS
    ? env.BOT_OWNER_IDS.split(',')
        .map((id) => id.trim())
        .filter(Boolean)
    : [];
  const permissionService = new PermissionService(env.DISCORD_GUILD_ID, botOwnerIds);

  const setupService = new SetupService({
    db,
    settingsRepo,
    permissionService,
    auditService,
    defaultPaymentExpiryMinutes: env.PAYMENT_EXPIRY_MINUTES,
  });
  const syncedSettings = setupService.syncFromEnv(env);
  if (syncedSettings) {
    const completeness = evaluateSetupCompleteness(syncedSettings);
    logger.info(
      {
        guildId: env.DISCORD_GUILD_ID,
        isConfigured: completeness.isConfigured,
        missingFields: completeness.missingFields,
      },
      'Guild store settings synced from .env',
    );
  }
  const healthService = new HealthService({
    db,
    settingsRepo,
    permissionService,
    appVersion: APP_VERSION,
  });
  const catalogService = new CatalogService({
    db,
    catalogRepo,
    settingsRepo,
    permissionService,
    auditService,
  });
  const orderService = new OrderService({
    db,
    catalogRepo,
    orderRepo,
    settingsRepo,
    permissionService,
    auditService,
    defaultPaymentExpiryMinutes: env.PAYMENT_EXPIRY_MINUTES,
  });
  const ticketService = new TicketService({
    db,
    orderRepo,
    ticketRepo,
    settingsRepo,
    permissionService,
    auditService,
  });
  const paymentService = new PaymentService({
    db,
    paymentRepo,
    orderRepo,
    inventoryRepo,
    deliveryRepo,
    settingsRepo,
    permissionService,
    auditService,
    inventoryCipher,
  });
  const inventoryService = new InventoryService({
    db,
    catalogRepo,
    inventoryRepo,
    orderRepo,
    deliveryRepo,
    settingsRepo,
    permissionService,
    auditService,
    inventoryCipher,
  });
  const deliveryService = new DeliveryService({
    db,
    orderRepo,
    deliveryRepo,
    paymentRepo,
    settingsRepo,
    permissionService,
    auditService,
  });
  const reportService = new ReportService({
    reportRepo,
    settingsRepo,
    permissionService,
  });
  const rekberService = new RekberService({
    rekberRepo,
    settingsRepo,
    permissionService,
    auditService,
    feeTiers: parseRekberFeeTiers(env.REKBER_FEE_TIERS),
  });
  const supportTicketService = new SupportTicketService({
    db,
    supportRepo: supportTicketRepo,
    settingsRepo,
    permissionService,
    auditService,
  });
  const vouchService = new VouchService({
    db,
    vouchRepo,
    orderRepo,
    deliveryRepo,
    settingsRepo,
    permissionService,
    auditService,
  });

  const welcomeAutoRoleIds = parseRoleIdList(env.WELCOME_AUTO_ROLE_ID);
  const boosterRewardRoleIds = parseRoleIdList(env.BOOSTER_REWARD_ROLE_ID);
  const needsGuildMembersIntent =
    Boolean(env.WELCOME_CHANNEL_ID) ||
    welcomeAutoRoleIds.length > 0 ||
    Boolean(env.BOOSTER_CHANNEL_ID) ||
    boosterRewardRoleIds.length > 0;
  const gatewayIntents = [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    ...(needsGuildMembersIntent ? [GatewayIntentBits.GuildMembers] : []),
  ];

  const client =
    options.client ??
    new Client({
      intents: gatewayIntents,
    });

  const parsedVipTiers = parseVipTiersConfig(env.VIP_TIERS);
  const vipTiers = parsedVipTiers.ok ? parsedVipTiers.tiers : [];
  const vipReplaceLowerRoles = env.VIP_REPLACE_LOWER_ROLES ?? true;
  const customerProfileService = new CustomerProfileService({
    orderRepo,
    deliveryRepo,
    reportRepo,
    vouchRepo,
    restockRepo,
    settingsRepo,
    permissionService,
    auditService,
    vipTiers,
  });
  const salesFeed = {
    channelId: env.SALES_FEED_CHANNEL_ID ?? null,
    anonymizeBuyer: env.SALES_FEED_ANONYMIZE ?? true,
  };
  const paymentProofLogChannelId =
    env.PAYMENT_PROOF_LOG_CHANNEL_ID ?? env.PAYMENT_LOG_CHANNEL_ID ?? null;

  const ticketAdapter = options.ticketAdapter ?? new DiscordTicketChannelAdapter(client);
  const supportTicketAdapter =
    options.supportTicketAdapter ?? new DiscordSupportTicketAdapter(client);
  const panelRefresher = new StorefrontPanelRefresher({
    client,
    logger,
    panelRepo,
    settingsRepo,
    catalogService,
    paymentService,
    reportService,
    vouchService,
    vipTiers,
  });
  const restockNotifier = new RestockNotifier({
    client,
    logger,
    restockRepo,
    catalogRepo,
    inventoryRepo,
    settingsRepo,
    permissionService,
  });
  const orderExpirySweeper = new OrderExpirySweeper({
    client,
    logger,
    orderService,
    orderRepo,
    ticketRepo,
    settingsRepo,
    auditService,
    panelRefresher,
    guildId: env.DISCORD_GUILD_ID,
    reminderBeforeMinutes: env.PAYMENT_REMINDER_BEFORE_MINUTES,
    ticketAutoCleanupHours: env.TICKET_AUTO_CLEANUP_HOURS,
  });
  const autoBackupScheduler = new AutoBackupScheduler({
    db,
    client,
    logger,
    backupDir: env.BACKUP_DIR,
    intervalHours: env.AUTO_BACKUP_INTERVAL_HOURS,
    keepFiles: env.AUTO_BACKUP_KEEP_FILES,
    backupLogChannelId: env.BACKUP_LOG_CHANNEL_ID ?? null,
  });
  const aiCsAdapter =
    options.aiCsAdapter ??
    new HttpGeminiCsAdapter({
      apiKey: env.GEMINI_API_KEY,
      modelName: env.GEMINI_MODEL,
    });
  const aiCsResponder = new AiCsResponder({
    adapter: aiCsAdapter,
    settingsRepo,
    orderRepo,
    catalogService,
    paymentService,
    customOrderPanelRepo,
    logger,
    targetGuildId: env.DISCORD_GUILD_ID,
    aiCsChannelId: env.AI_CS_CHANNEL_ID,
    storeInfoChannels: resolveStoreInfoChannels(env),
    cooldownSeconds: env.AI_CS_COOLDOWN_SECONDS,
  });

  const robloxApiClient =
    options.robloxApiClient ??
    new HttpRobloxApiClient({
      openCloudApiKey: env.ROBLOX_OPEN_CLOUD_API_KEY,
    });
  const robloxPayoutService = new RobloxPayoutService({
    groupRepo: robloxGroupRepo,
    settingsRepo,
    permissionService,
    auditService,
    apiClient: robloxApiClient,
    logger,
    defaultMinimumDays: env.ROBLOX_PAYOUT_MIN_DAYS,
    cacheTtlMinutes: env.ROBLOX_CACHE_TTL_MINUTES,
  });
  const payoutCheckChannelId = env.PAYOUT_CHECK_CHANNEL_ID ?? env.ROBLOX_PAYOUT_CHANNEL_ID ?? null;
  const robloxPayoutChannelListener = new RobloxPayoutChannelListener({
    payoutService: robloxPayoutService,
    logger,
    targetGuildId: env.DISCORD_GUILD_ID,
    payoutChannelId: payoutCheckChannelId,
    cooldownSeconds: env.PAYOUT_CHECK_COOLDOWN_SECONDS,
  });
  const welcomeHandler = new WelcomeMemberHandler({
    client,
    settingsRepo,
    logger,
    targetGuildId: env.DISCORD_GUILD_ID,
    welcomeChannelId: env.WELCOME_CHANNEL_ID ?? null,
    autoRoleIds: welcomeAutoRoleIds,
    payoutCheckChannelId,
    dmEnabled: env.WELCOME_DM_ENABLED ?? false,
  });
  const boosterHandler = new ServerBoosterHandler({
    client,
    settingsRepo,
    logger,
    targetGuildId: env.DISCORD_GUILD_ID,
    boosterChannelId: env.BOOSTER_CHANNEL_ID ?? null,
    rewardRoleIds: boosterRewardRoleIds,
  });

  const startedAtMs = Date.now();
  const dashboardServer = new LocalDashboardServer({
    db,
    client,
    logger,
    guildId: env.DISCORD_GUILD_ID,
    botOwnerIds,
    port: env.DASHBOARD_PORT,
    enabled: env.DASHBOARD_ENABLED ?? true,
    authToken: env.DASHBOARD_TOKEN ?? null,
    backupDir: env.BACKUP_DIR,
    startedAtMs,
    payoutCheckChannelId,
    welcomeChannelId: env.WELCOME_CHANNEL_ID ?? null,
    paymentProofLogChannelId,
    vipTiers,
    vipReplaceLowerRoles,
    salesFeed,
    settingsRepo,
    catalogRepo,
    inventoryRepo,
    orderRepo,
    paymentRepo,
    reportRepo,
    catalogService,
    paymentService,
    inventoryService,
    reportService,
    vouchService,
    robloxPayoutService,
    auditService,
    panelRefresher,
  });

  const storeComponents = createStoreComponentHandlers(settingsRepo);
  const paymentDelivery = createPaymentDeliveryHandlers(settingsRepo);
  const storefrontHandlers = createStorefrontHandlers(settingsRepo);
  const rekberHandlers = createRekberHandlers(settingsRepo);
  const customerProfileHandlers = createCustomerProfileHandlers();
  const websiteBridgeHandlers = createWebsiteBridgeHandlers(settingsRepo, permissionService);

  const websiteBridge = new WebsiteBridgeWorker({
    websiteUrl: env.WEBSITE_BRIDGE_URL,
    bridgeSecret: env.WEBSITE_BRIDGE_SECRET,
    pollSeconds: env.WEBSITE_BRIDGE_POLL_SECONDS,
    syncDiscordOrders: env.WEBSITE_BRIDGE_SYNC_DISCORD_ORDERS ?? true,
    botVersion: APP_VERSION,
    guildId: env.DISCORD_GUILD_ID,
    databasePath: env.DATABASE_PATH,
    discord: client,
    db,
    logger,
    settingsRepo,
    panelRefresher,
    salesFeedChannelId: salesFeed.channelId,
    paymentProofLogChannelId,
  });

  const mergedComponents = new Map([
    ...storeComponents,
    ...paymentDelivery.componentHandlers,
    ...storefrontHandlers.componentHandlers,
    ...rekberHandlers.componentHandlers,
    ...customerProfileHandlers,
    ...websiteBridgeHandlers,
  ]);
  const mergedModals = new Map([
    ...paymentDelivery.modalHandlers,
    ...storefrontHandlers.modalHandlers,
    ...rekberHandlers.modalHandlers,
  ]);

  const router = new InteractionRouter({
    commands: createRegisteredCommands(settingsRepo),
    componentHandlers: mergedComponents,
    modalHandlers: mergedModals,
  });

  const context: CommandContext = {
    client,
    logger,
    setupService,
    healthService,
    catalogService,
    orderService,
    ticketService,
    ticketAdapter,
    paymentService,
    inventoryService,
    deliveryService,
    reportService,
    supportTicketService,
    supportTicketAdapter,
    vouchService,
    customerProfileService,
    panelRefresher,
    restockNotifier,
    catalogRepo,
    customOrderPanelRepo,
    inventoryRepo,
    paymentRepo,
    orderExpirySweeper,
    aiCsResponder,
    robloxPayoutService,
    robloxPayoutChannelListener,
    welcomeHandler,
    boosterHandler,
    rekberService,
    rekberCategoryId: env.REKBER_CATEGORY_ID ?? null,
    rekberLogChannelId: env.REKBER_LOG_CHANNEL_ID ?? null,
    vipTiers,
    vipReplaceLowerRoles,
    salesFeed,
    paymentProofLogChannelId,
    websiteBridge,
    startedAtMs,
  };

  registerEvents({
    client,
    router,
    context,
    settingsRepo,
    targetGuildId: env.DISCORD_GUILD_ID,
  });

  let shutdownPromise: Promise<void> | null = null;

  const shutdown = async (reason: string): Promise<void> => {
    if (shutdownPromise) {
      return shutdownPromise;
    }

    shutdownPromise = (async () => {
      logger.info({ reason }, 'Initiating graceful shutdown');
      websiteBridge.stop();
      orderExpirySweeper.stop();
      autoBackupScheduler.stop();
      await dashboardServer.stop();

      try {
        await client.destroy();
      } catch (error) {
        logger.error({ err: error }, 'Error while destroying Discord client');
      }

      try {
        db.close();
      } catch (error) {
        logger.error({ err: error }, 'Error while closing SQLite database');
      }

      logger.info({ reason }, 'Graceful shutdown complete');
    })();

    return shutdownPromise;
  };

  const start = async (): Promise<void> => {
    logger.info(
      {
        appVersion: APP_VERSION,
        appEnv: env.APP_ENV,
        guildId: env.DISCORD_GUILD_ID,
      },
      'Starting TOKO ACIL Discord bot',
    );
    await client.login(env.DISCORD_TOKEN);
    orderExpirySweeper.start();
    autoBackupScheduler.start();
    websiteBridge.start();
    await dashboardServer.start();
  };

  return {
    client,
    db,
    logger,
    router,
    context,
    start,
    shutdown,
  };
}
