import {
  resolveVipTierForSpend,
  type VipTierConfig,
  type VipTierProgress,
} from '../modules/loyalty/vip-tiers.js';
import type { DeliveryRepository } from '../repositories/delivery-repository.js';
import type {
  GuildSettings,
  GuildSettingsRepository,
} from '../repositories/guild-settings-repository.js';
import type { OrderRecord, OrderRepository } from '../repositories/order-repository.js';
import type {
  CustomerSpendStatsRecord,
  ReportRepository,
} from '../repositories/report-repository.js';
import type {
  ActiveRestockSubscriptionDetail,
  RestockSubscriptionRepository,
} from '../repositories/restock-subscription-repository.js';
import type { CustomerVouchSummary, VouchRepository } from '../repositories/vouch-repository.js';
import { AuthorizationError, NotFoundError } from '../utils/errors.js';
import type { AuditService } from './audit-service.js';
import type { ActorContext, PermissionService } from './permission-service.js';

export interface CustomerProfileView {
  guildId: string;
  customerDiscordId: string;
  settings: GuildSettings | null;
  stats: CustomerSpendStatsRecord;
  vipProgress: VipTierProgress;
  vipTiersConfigured: boolean;
  vouchSummary: CustomerVouchSummary;
  recentOrders: readonly OrderRecord[];
  activeRestocks: readonly ActiveRestockSubscriptionDetail[];
}

export interface CustomerOwnedOrderView {
  order: OrderRecord;
  settings: GuildSettings | null;
  deliveryReference: string | null;
  deliveredAtIso: string | null;
  hasVouch: boolean;
  canRecoverAutoCode: boolean;
  canViewReceipt: boolean;
  canConfirmReceived: boolean;
  canVouch: boolean;
  canClaimWarranty: boolean;
}

export class CustomerProfileService {
  private readonly orderRepo: OrderRepository;
  private readonly deliveryRepo: DeliveryRepository;
  private readonly reportRepo: ReportRepository;
  private readonly vouchRepo: VouchRepository;
  private readonly restockRepo: RestockSubscriptionRepository;
  private readonly settingsRepo: GuildSettingsRepository;
  private readonly permissionService: PermissionService;
  private readonly auditService: AuditService;
  private readonly vipTiers: readonly VipTierConfig[];

  public constructor(params: {
    orderRepo: OrderRepository;
    deliveryRepo: DeliveryRepository;
    reportRepo: ReportRepository;
    vouchRepo: VouchRepository;
    restockRepo: RestockSubscriptionRepository;
    settingsRepo: GuildSettingsRepository;
    permissionService: PermissionService;
    auditService: AuditService;
    vipTiers: readonly VipTierConfig[];
  }) {
    this.orderRepo = params.orderRepo;
    this.deliveryRepo = params.deliveryRepo;
    this.reportRepo = params.reportRepo;
    this.vouchRepo = params.vouchRepo;
    this.restockRepo = params.restockRepo;
    this.settingsRepo = params.settingsRepo;
    this.permissionService = params.permissionService;
    this.auditService = params.auditService;
    this.vipTiers = params.vipTiers;
  }

  public getCustomerProfile(
    actor: ActorContext,
    options: { orderLimit?: number; restockLimit?: number } = {},
  ): CustomerProfileView {
    this.permissionService.assertAllowedGuild(actor.guildId);
    const guildId = actor.guildId as string;

    const settings = this.settingsRepo.findByGuildId(guildId);
    const stats = this.reportRepo.getCustomerSpendStats(guildId, actor.userId);
    const vipProgress = resolveVipTierForSpend(this.vipTiers, stats.totalSpentIdr);
    const vouchSummary = this.vouchRepo.getCustomerVouchSummary(guildId, actor.userId);
    const recentOrders = this.orderRepo.listByCustomer(
      guildId,
      actor.userId,
      options.orderLimit ?? 15,
    );
    const activeRestocks = this.restockRepo.listActiveDetailsForUser(
      guildId,
      actor.userId,
      options.restockLimit ?? 10,
    );

    return {
      guildId,
      customerDiscordId: actor.userId,
      settings,
      stats,
      vipProgress,
      vipTiersConfigured: this.vipTiers.length > 0,
      vouchSummary,
      recentOrders,
      activeRestocks,
    };
  }

  public getOwnedOrderDetail(actor: ActorContext, orderId: number): CustomerOwnedOrderView {
    this.permissionService.assertAllowedGuild(actor.guildId);
    const guildId = actor.guildId as string;

    const order = this.orderRepo.findById(orderId);
    if (!order || order.guildId !== guildId) {
      throw new NotFoundError(`Order ${orderId} not found`, 'Pesanan tidak ditemukan.');
    }

    if (order.customerDiscordId !== actor.userId) {
      throw new AuthorizationError(
        `Actor ${actor.userId} attempted to access profile order detail for ${order.orderCode}`,
        'Anda hanya dapat melihat detail dan mengambil ulang struk atau kode dari pesanan milik Anda sendiri.',
      );
    }

    const settings = this.settingsRepo.findByGuildId(guildId);
    const deliveries = this.deliveryRepo.listByOrderId(order.id);
    let deliveryReference: string | null = null;
    let deliveredAtIso: string | null = null;
    for (let i = deliveries.length - 1; i >= 0; i -= 1) {
      const entry = deliveries[i];
      if (!entry) continue;
      if (!deliveredAtIso) {
        deliveredAtIso = entry.deliveredAt;
      }
      const ref = entry.deliveryReference?.trim();
      if (ref && !deliveryReference) {
        deliveryReference = ref;
      }
    }

    const isDeliveredOrDone = order.status === 'DELIVERED' || order.status === 'COMPLETED';
    const hasVouch = this.vouchRepo.findByOrderId(order.id) !== null;

    return {
      order,
      settings,
      deliveryReference,
      deliveredAtIso: deliveredAtIso ?? (isDeliveredOrDone ? order.updatedAt : null),
      hasVouch,
      canRecoverAutoCode: order.deliveryMode === 'AUTO' && isDeliveredOrDone,
      canViewReceipt: isDeliveredOrDone,
      canConfirmReceived: order.status === 'DELIVERED',
      canVouch: isDeliveredOrDone && !hasVouch,
      canClaimWarranty: isDeliveredOrDone,
    };
  }

  public recordReceiptAccess(
    actor: ActorContext,
    order: OrderRecord,
    channel: 'DM' | 'EPHEMERAL',
  ): void {
    this.auditService.record({
      actorId: actor.userId,
      action: 'BUYER_RECEIPT_ACCESSED',
      entityType: 'order',
      entityId: order.orderCode,
      metadata: {
        orderId: order.id,
        deliveryMode: order.deliveryMode,
        channel,
      },
    });
  }

  public cancelRestockSubscription(actor: ActorContext, subscriptionId: number): boolean {
    this.permissionService.assertAllowedGuild(actor.guildId);
    const guildId = actor.guildId as string;
    return this.restockRepo.removeSubscriptionById(guildId, actor.userId, subscriptionId);
  }
}
