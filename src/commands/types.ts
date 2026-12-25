import type {
  AutocompleteInteraction,
  ChatInputCommandInteraction,
  Client,
  SlashCommandBuilder,
  SlashCommandOptionsOnlyBuilder,
  SlashCommandSubcommandsOnlyBuilder,
} from 'discord.js';
import type { Logger } from 'pino';
import type { AiCsResponder } from '../modules/ai/ai-cs-responder.js';
import type { WebsiteBridgeWorker } from '../modules/bridge/website-bridge-worker.js';
import type { ServerBoosterHandler } from '../modules/community/booster-handler.js';
import type { WelcomeMemberHandler } from '../modules/community/welcome-handler.js';
import type { RestockNotifier } from '../modules/inventory/restock-notifier.js';
import type { VipTierConfig } from '../modules/loyalty/vip-tiers.js';
import type { OrderExpirySweeper } from '../modules/orders/order-expiry-sweeper.js';
import type { SalesFeedConfig } from '../modules/orders/receipt-and-feed.js';
import type { StorefrontPanelRefresher } from '../modules/panels/panel-refresher.js';
import type { RobloxPayoutChannelListener } from '../modules/roblox/payout-channel-listener.js';
import type { CatalogRepository } from '../repositories/catalog-repository.js';
import type { CustomOrderPanelRepository } from '../repositories/custom-order-panel-repository.js';
import type { InventoryRepository } from '../repositories/inventory-repository.js';
import type { PaymentRepository } from '../repositories/payment-repository.js';
import type { CatalogService } from '../services/catalog-service.js';
import type { CustomerProfileService } from '../services/customer-profile-service.js';
import type { DeliveryService } from '../services/delivery-service.js';
import type { HealthService } from '../services/health-service.js';
import type { InventoryService } from '../services/inventory-service.js';
import type { OrderService } from '../services/order-service.js';
import type { PaymentService } from '../services/payment-service.js';
import type { RekberService } from '../services/rekber-service.js';
import type { ReportService } from '../services/report-service.js';
import type { RobloxPayoutService } from '../services/roblox-payout-service.js';
import type { SetupService } from '../services/setup-service.js';
import type {
  SupportTicketChannelAdapter,
  SupportTicketService,
} from '../services/support-ticket-service.js';
import type { TicketChannelAdapter, TicketService } from '../services/ticket-service.js';
import type { VouchService } from '../services/vouch-service.js';

export type SlashCommandDefinition =
  SlashCommandBuilder | SlashCommandOptionsOnlyBuilder | SlashCommandSubcommandsOnlyBuilder;

export interface CommandContext {
  client: Client;
  logger: Logger;
  setupService: SetupService;
  healthService: HealthService;
  catalogService: CatalogService;
  orderService: OrderService;
  ticketService: TicketService;
  ticketAdapter: TicketChannelAdapter;
  paymentService: PaymentService;
  inventoryService: InventoryService;
  deliveryService: DeliveryService;
  reportService: ReportService;
  supportTicketService: SupportTicketService;
  supportTicketAdapter: SupportTicketChannelAdapter;
  vouchService: VouchService;
  customerProfileService: CustomerProfileService;
  panelRefresher: StorefrontPanelRefresher;
  restockNotifier: RestockNotifier;
  catalogRepo: CatalogRepository;
  customOrderPanelRepo: CustomOrderPanelRepository;
  inventoryRepo: InventoryRepository;
  paymentRepo: PaymentRepository;
  orderExpirySweeper: OrderExpirySweeper;
  aiCsResponder: AiCsResponder;
  robloxPayoutService: RobloxPayoutService;
  robloxPayoutChannelListener: RobloxPayoutChannelListener;
  welcomeHandler: WelcomeMemberHandler;
  boosterHandler: ServerBoosterHandler;
  rekberService: RekberService;
  rekberCategoryId: string | null;
  rekberLogChannelId: string | null;
  vipTiers: readonly VipTierConfig[];
  vipReplaceLowerRoles: boolean;
  salesFeed: SalesFeedConfig;
  paymentProofLogChannelId: string | null;
  websiteBridge: WebsiteBridgeWorker;
  startedAtMs: number;
}

export interface SlashCommand {
  data: SlashCommandDefinition;
  execute: (interaction: ChatInputCommandInteraction, context: CommandContext) => Promise<void>;
  autocomplete?: (interaction: AutocompleteInteraction, context: CommandContext) => Promise<void>;
}
