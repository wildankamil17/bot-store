import type { DatabaseSync } from 'node:sqlite';
import { withTransaction } from '../database/connection.js';
import { assertOrderStatusTransition } from '../modules/orders/order-state-machine.js';
import type { DeliveryRecord, DeliveryRepository } from '../repositories/delivery-repository.js';
import type { GuildSettingsRepository } from '../repositories/guild-settings-repository.js';
import type {
  OrderRecord,
  OrderRepository,
  OrderStatusHistoryRecord,
} from '../repositories/order-repository.js';
import type {
  PaymentRepository,
  PaymentSubmissionRecord,
} from '../repositories/payment-repository.js';
import { AuthorizationError, NotFoundError, ValidationError } from '../utils/errors.js';
import type { AuditService } from './audit-service.js';
import type { ActorContext, PermissionService } from './permission-service.js';

const FORBIDDEN_CREDENTIAL_PATTERN = /(_\|WARNING:-DO-NOT-SHARE-THIS\|\.|\.?ROBLOSECURITY)/i;

export interface ManualDeliveryResult {
  order: OrderRecord;
  delivery: DeliveryRecord;
}

export interface OrderAdminDetailView {
  order: OrderRecord;
  history: readonly OrderStatusHistoryRecord[];
  submissions: readonly PaymentSubmissionRecord[];
  deliveries: readonly DeliveryRecord[];
}

export class DeliveryService {
  private readonly db: DatabaseSync;
  private readonly orderRepo: OrderRepository;
  private readonly deliveryRepo: DeliveryRepository;
  private readonly paymentRepo: PaymentRepository;
  private readonly settingsRepo: GuildSettingsRepository;
  private readonly permissionService: PermissionService;
  private readonly auditService: AuditService;

  public constructor(params: {
    db: DatabaseSync;
    orderRepo: OrderRepository;
    deliveryRepo: DeliveryRepository;
    paymentRepo: PaymentRepository;
    settingsRepo: GuildSettingsRepository;
    permissionService: PermissionService;
    auditService: AuditService;
  }) {
    this.db = params.db;
    this.orderRepo = params.orderRepo;
    this.deliveryRepo = params.deliveryRepo;
    this.paymentRepo = params.paymentRepo;
    this.settingsRepo = params.settingsRepo;
    this.permissionService = params.permissionService;
    this.auditService = params.auditService;
  }

  public submitManualDelivery(
    actor: ActorContext,
    input: { orderId: number; summary: string; deliveryReference?: string | null },
  ): ManualDeliveryResult {
    this.assertStaff(actor);
    const guildId = actor.guildId as string;

    const summary = input.summary.trim();
    if (summary.length === 0 || summary.length > 1000) {
      throw new ValidationError(
        'Invalid manual delivery summary length',
        'Ringkasan pengiriman wajib diisi (1–1000 karakter).',
      );
    }

    if (FORBIDDEN_CREDENTIAL_PATTERN.test(summary)) {
      throw new ValidationError(
        'Delivery summary appears to contain Roblox cookie/credentials',
        'Ringkasan pengiriman tidak boleh memuat cookie `.ROBLOSECURITY` atau credential akun Roblox pelanggan.',
      );
    }

    const deliveryReference = input.deliveryReference ? input.deliveryReference.trim() : null;
    if (deliveryReference && deliveryReference.length > 200) {
      throw new ValidationError(
        'Delivery reference exceeds 200 chars',
        'Referensi pengiriman maksimal 200 karakter.',
      );
    }

    return withTransaction(this.db, () => {
      const order = this.orderRepo.findById(input.orderId);
      if (!order || order.guildId !== guildId) {
        throw new NotFoundError(`Order ${input.orderId} not found`, 'Pesanan tidak ditemukan.');
      }

      this.assertAutoOrderRequiresAdmin(actor, order, 'mencatat pengiriman');

      if (
        order.status !== 'PROCESSING' &&
        order.status !== 'PAID' &&
        order.status !== 'PAID_NEEDS_STOCK'
      ) {
        throw new ValidationError(
          `Cannot mark order ${order.orderCode} delivered from status ${order.status}`,
          `Pengiriman manual hanya dapat dicatat pada pesanan berstatus **Diproses**, **Pembayaran Diverifikasi**, atau **Dibayar — Menunggu Stok**.`,
        );
      }

      const nowUtc = new Date().toISOString();
      const delivery = this.deliveryRepo.create({
        orderId: order.id,
        deliveryMode: 'MANUAL',
        deliveredBy: actor.userId,
        inventoryItemId: null,
        deliveryReference,
        note: summary,
        deliveredAt: nowUtc,
      });

      assertOrderStatusTransition(order.status, 'DELIVERED');
      const updatedOrder = this.orderRepo.updateStatus({
        orderId: order.id,
        fromStatus: order.status,
        toStatus: 'DELIVERED',
        actorId: actor.userId,
        reason: summary,
        nowUtc,
      });

      this.auditService.record({
        actorId: actor.userId,
        action: 'MANUAL_DELIVERY_RECORDED',
        entityType: 'order',
        entityId: updatedOrder.orderCode,
        metadata: {
          orderId: updatedOrder.id,
          deliveryId: delivery.id,
          deliveryReference,
        },
        createdAt: nowUtc,
      });

      return { order: updatedOrder, delivery };
    });
  }

  public confirmOrderReceived(actor: ActorContext, orderId: number): OrderRecord {
    this.permissionService.assertAllowedGuild(actor.guildId);
    const guildId = actor.guildId as string;
    const settings = this.settingsRepo.findByGuildId(guildId);

    return withTransaction(this.db, () => {
      const order = this.orderRepo.findById(orderId);
      if (!order || order.guildId !== guildId) {
        throw new NotFoundError(`Order ${orderId} not found`, 'Pesanan tidak ditemukan.');
      }

      const canManage =
        order.deliveryMode === 'AUTO'
          ? this.permissionService.hasAccess(actor, 'ADMIN', settings)
          : this.permissionService.hasAccess(actor, 'STAFF', settings);
      if (order.customerDiscordId !== actor.userId && !canManage) {
        throw new AuthorizationError(
          `Actor ${actor.userId} cannot confirm receipt for order ${order.orderCode}`,
          order.deliveryMode === 'AUTO'
            ? 'Untuk produk kode otomatis (AUTO), hanya pembeli atau **Admin / Owner TOKO ACIL** yang dapat menandai pesanan selesai.'
            : 'Hanya pemilik pesanan atau staff yang dapat menandai pesanan selesai.',
        );
      }

      if (order.status !== 'DELIVERED') {
        throw new ValidationError(
          `Order ${order.orderCode} is not DELIVERED (actual=${order.status})`,
          'Pesanan hanya dapat dikonfirmasi selesai setelah berstatus **Terkirim**.',
        );
      }

      assertOrderStatusTransition(order.status, 'COMPLETED');
      const updated = this.orderRepo.updateStatus({
        orderId: order.id,
        fromStatus: order.status,
        toStatus: 'COMPLETED',
        actorId: actor.userId,
        reason: canManage
          ? 'Ditandai selesai oleh staff'
          : 'Penerimaan dikonfirmasi oleh pelanggan',
      });

      this.auditService.record({
        actorId: actor.userId,
        action: 'ORDER_COMPLETED',
        entityType: 'order',
        entityId: updated.orderCode,
        metadata: { orderId: updated.id },
      });

      return updated;
    });
  }

  /**
   * Validates that an actor is allowed to file a warranty claim for an order
   * without writing an audit log (safe to call before opening the pre-ticket modal).
   */
  public validateWarrantyClaimEligibility(actor: ActorContext, orderId: number): OrderRecord {
    const order = this.orderRepo.findById(orderId);
    if (!order) {
      throw new NotFoundError(`Order ${orderId} not found`, 'Pesanan tidak ditemukan.');
    }

    this.permissionService.assertAllowedGuild(order.guildId);
    if (actor.guildId !== null && actor.guildId !== order.guildId) {
      throw new AuthorizationError(
        `Guild mismatch on warranty claim for order ${orderId}`,
        'Pesanan tersebut bukan milik server Discord ini.',
      );
    }

    if (order.customerDiscordId !== actor.userId) {
      throw new AuthorizationError(
        `Actor ${actor.userId} attempted warranty claim for order ${order.orderCode}`,
        'Hanya pembeli pemilik pesanan ini yang dapat mengajukan klaim garansi.',
      );
    }

    if (order.status !== 'DELIVERED' && order.status !== 'COMPLETED') {
      throw new ValidationError(
        `Order ${order.orderCode} not eligible for warranty claim (status=${order.status})`,
        'Klaim garansi hanya bisa diajukan untuk pesanan yang sudah **Terkirim** atau **Selesai**.',
      );
    }

    return order;
  }

  /**
   * Resolves an order for a warranty claim made by its buyer and records an audit event.
   * Works from DMs (actor.guildId === null) by trusting the order's own guildId,
   * while still enforcing the single allowed guild and strict buyer ownership.
   */
  public getOrderForWarrantyClaim(actor: ActorContext, orderId: number): OrderRecord {
    const order = this.validateWarrantyClaimEligibility(actor, orderId);

    this.auditService.record({
      actorId: actor.userId,
      action: 'WARRANTY_CLAIM_REQUESTED',
      entityType: 'order',
      entityId: order.orderCode,
      metadata: { orderId: order.id, viaDm: actor.guildId === null },
    });

    return order;
  }

  public getLatestDeliveryReference(orderId: number): string | null {
    const deliveries = this.deliveryRepo.listByOrderId(orderId);
    for (let i = deliveries.length - 1; i >= 0; i -= 1) {
      const ref = deliveries[i]?.deliveryReference?.trim();
      if (ref) {
        return ref;
      }
    }
    return null;
  }

  public getOrderAdminDetail(actor: ActorContext, orderCode: string): OrderAdminDetailView {
    this.assertStaff(actor);
    const guildId = actor.guildId as string;

    const order = this.orderRepo.findByOrderCode(orderCode);
    if (!order || order.guildId !== guildId) {
      throw new NotFoundError(
        `Order ${orderCode} not found`,
        `Pesanan \`${orderCode}\` tidak ditemukan.`,
      );
    }

    this.assertAutoOrderRequiresAdmin(actor, order, 'melihat detail pesanan');

    return {
      order,
      history: this.orderRepo.listStatusHistory(order.id),
      submissions: this.paymentRepo.listSubmissionsByOrderId(order.id),
      deliveries: this.deliveryRepo.listByOrderId(order.id),
    };
  }

  private assertStaff(actor: ActorContext): void {
    this.permissionService.assertAllowedGuild(actor.guildId);
    const settings = this.settingsRepo.findByGuildId(actor.guildId as string);
    this.permissionService.assertAccess(actor, 'STAFF', settings);
  }

  private assertAutoOrderRequiresAdmin(
    actor: ActorContext,
    order: OrderRecord,
    actionLabel: string,
  ): void {
    if (order.deliveryMode !== 'AUTO') {
      return;
    }
    const settings = this.settingsRepo.findByGuildId(order.guildId);
    if (!this.permissionService.hasAccess(actor, 'ADMIN', settings)) {
      throw new AuthorizationError(
        `Actor ${actor.userId} (non-ADMIN) cannot ${actionLabel} on AUTO order ${order.orderCode}`,
        `Aksi **${actionLabel}** untuk produk kode otomatis (\`AUTO\`) khusus untuk **Admin / Owner TOKO ACIL** demi keamanan stok kode.`,
      );
    }
  }
}
