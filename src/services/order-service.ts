import type { DatabaseSync } from 'node:sqlite';
import { withTransaction } from '../database/connection.js';
import {
  assertOrderStatusTransition,
  formatOrderCode,
  type DeliveryMode,
} from '../modules/orders/order-state-machine.js';
import type {
  CatalogRepository,
  ProductRecord,
  ProductVariantRecord,
} from '../repositories/catalog-repository.js';
import type { GuildSettingsRepository } from '../repositories/guild-settings-repository.js';
import type { OrderRecord, OrderRepository } from '../repositories/order-repository.js';
import { AuthorizationError, NotFoundError, ValidationError } from '../utils/errors.js';
import type { AuditService } from './audit-service.js';
import type { ActorContext, PermissionService } from './permission-service.js';

export interface CheckoutInput {
  productId: number;
  variantId?: number | null;
  quantity?: number;
  idempotencyKey?: string;
}

export interface CheckoutPreview {
  product: ProductRecord;
  variant: ProductVariantRecord | null;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
  currency: 'IDR';
  deliveryMode: DeliveryMode;
  availableStock: number | null;
  paymentExpiryMinutes: number;
}

export interface CreateOrderResult {
  order: OrderRecord;
  created: boolean;
}

export interface CustomFormOrderInput {
  slugSource: string;
  productSnapshot: string;
  formDetailsSummary: string;
  totalPriceIdr: number;
  idempotencyKey?: string;
}

export function calculateOrderTotalIdr(unitPrice: number, quantity: number): number {
  if (!Number.isSafeInteger(unitPrice) || unitPrice < 0) {
    throw new ValidationError(
      `Invalid unitPrice: ${unitPrice}`,
      'Harga satuan produk tidak valid.',
    );
  }
  if (!Number.isSafeInteger(quantity) || quantity < 1) {
    throw new ValidationError(`Invalid quantity: ${quantity}`, 'Jumlah pembelian minimal 1 unit.');
  }
  const total = unitPrice * quantity;
  if (!Number.isSafeInteger(total)) {
    throw new ValidationError(
      'Order total exceeds safe integer limit',
      'Total harga terlalu besar.',
    );
  }
  return total;
}

export class OrderService {
  private readonly db: DatabaseSync;
  private readonly catalogRepo: CatalogRepository;
  private readonly orderRepo: OrderRepository;
  private readonly settingsRepo: GuildSettingsRepository;
  private readonly permissionService: PermissionService;
  private readonly auditService: AuditService;
  private readonly defaultPaymentExpiryMinutes: number;

  public constructor(params: {
    db: DatabaseSync;
    catalogRepo: CatalogRepository;
    orderRepo: OrderRepository;
    settingsRepo: GuildSettingsRepository;
    permissionService: PermissionService;
    auditService: AuditService;
    defaultPaymentExpiryMinutes: number;
  }) {
    this.db = params.db;
    this.catalogRepo = params.catalogRepo;
    this.orderRepo = params.orderRepo;
    this.settingsRepo = params.settingsRepo;
    this.permissionService = params.permissionService;
    this.auditService = params.auditService;
    this.defaultPaymentExpiryMinutes = params.defaultPaymentExpiryMinutes;
  }

  public previewCheckout(actor: ActorContext, input: CheckoutInput): CheckoutPreview {
    this.permissionService.assertAllowedGuild(actor.guildId);
    const guildId = actor.guildId as string;
    const nowUtc = new Date().toISOString();
    return this.validateCheckoutData(guildId, input, nowUtc);
  }

  public createOrder(actor: ActorContext, input: CheckoutInput): CreateOrderResult {
    this.permissionService.assertAllowedGuild(actor.guildId);
    const guildId = actor.guildId as string;

    return withTransaction(this.db, () => {
      if (input.idempotencyKey) {
        const existing = this.orderRepo.findByIdempotencyKey(input.idempotencyKey);
        if (existing) {
          if (existing.customerDiscordId !== actor.userId || existing.guildId !== guildId) {
            throw new AuthorizationError(
              `Idempotency key ${input.idempotencyKey} belongs to another actor`,
              'Permintaan checkout ini tidak valid. Silakan mulai ulang checkout dari katalog `/shop`.',
            );
          }
          return { order: existing, created: false };
        }
      }

      const now = new Date();
      const nowUtc = now.toISOString();
      const preview = this.validateCheckoutData(guildId, input, nowUtc);
      const expiresAt = new Date(
        now.getTime() + preview.paymentExpiryMinutes * 60 * 1000,
      ).toISOString();

      let orderCode = formatOrderCode({
        productName: preview.product.name,
        customerUsername: actor.username,
      });
      let duplicateSuffix = 2;
      while (this.orderRepo.findByOrderCode(orderCode)) {
        orderCode = formatOrderCode({
          productName: preview.product.name,
          customerUsername: actor.username,
          duplicateSuffix,
        });
        duplicateSuffix += 1;
      }

      const order = this.orderRepo.create({
        orderCode,
        guildId,
        customerDiscordId: actor.userId,
        productId: preview.product.id,
        variantId: preview.variant?.id ?? null,
        productSnapshot: preview.product.name,
        variantSnapshot: preview.variant?.name ?? null,
        quantity: preview.quantity,
        unitPrice: preview.unitPrice,
        totalPrice: preview.totalPrice,
        deliveryMode: preview.deliveryMode,
        status: 'PENDING_PAYMENT',
        idempotencyKey: input.idempotencyKey ?? null,
        expiresAt,
        actorId: actor.userId,
        initialReason: 'Checkout dikonfirmasi oleh pelanggan',
        nowUtc,
      });

      this.auditService.record({
        actorId: actor.userId,
        action: 'ORDER_CREATED',
        entityType: 'order',
        entityId: order.orderCode,
        metadata: {
          orderId: order.id,
          productId: order.productId,
          variantId: order.variantId,
          quantity: order.quantity,
          totalPrice: order.totalPrice,
          deliveryMode: order.deliveryMode,
        },
        createdAt: nowUtc,
      });

      return { order, created: true };
    });
  }

  public createCustomFormOrder(
    actor: ActorContext,
    input: CustomFormOrderInput,
  ): CreateOrderResult {
    this.permissionService.assertAllowedGuild(actor.guildId);
    const guildId = actor.guildId as string;

    const cleanSnapshot = input.productSnapshot.trim().slice(0, 120);
    const cleanDetails = input.formDetailsSummary.trim().slice(0, 450);
    if (!cleanSnapshot) {
      throw new ValidationError('Empty custom order title', 'Judul pesanan tidak valid.');
    }

    const totalPrice =
      Number.isSafeInteger(input.totalPriceIdr) && input.totalPriceIdr >= 0
        ? input.totalPriceIdr
        : 0;

    return withTransaction(this.db, () => {
      if (input.idempotencyKey) {
        const existing = this.orderRepo.findByIdempotencyKey(input.idempotencyKey);
        if (existing) {
          if (existing.customerDiscordId !== actor.userId || existing.guildId !== guildId) {
            throw new AuthorizationError(
              `Idempotency key ${input.idempotencyKey} belongs to another actor`,
              'Permintaan order tidak valid. Silakan coba lagi.',
            );
          }
          return { order: existing, created: false };
        }
      }

      const now = new Date();
      const nowUtc = now.toISOString();
      const settings = this.settingsRepo.findByGuildId(guildId);
      const paymentExpiryMinutes =
        settings?.paymentExpiryMinutes ?? this.defaultPaymentExpiryMinutes;
      const expiresAt = new Date(now.getTime() + paymentExpiryMinutes * 60 * 1000).toISOString();

      let orderCode = formatOrderCode({
        productName: input.slugSource,
        customerUsername: actor.username,
      });
      let duplicateSuffix = 2;
      while (this.orderRepo.findByOrderCode(orderCode)) {
        orderCode = formatOrderCode({
          productName: input.slugSource,
          customerUsername: actor.username,
          duplicateSuffix,
        });
        duplicateSuffix += 1;
      }

      const order = this.orderRepo.create({
        orderCode,
        guildId,
        customerDiscordId: actor.userId,
        productId: null,
        variantId: null,
        productSnapshot: cleanSnapshot,
        variantSnapshot: cleanDetails || null,
        quantity: 1,
        unitPrice: totalPrice,
        totalPrice,
        deliveryMode: 'MANUAL',
        status: 'PENDING_PAYMENT',
        idempotencyKey: input.idempotencyKey ?? null,
        expiresAt,
        actorId: actor.userId,
        initialReason: 'Order custom via form popup pelanggan',
        nowUtc,
      });

      this.auditService.record({
        actorId: actor.userId,
        action: 'ORDER_CREATED',
        entityType: 'order',
        entityId: order.orderCode,
        metadata: {
          orderId: order.id,
          customForm: true,
          totalPrice,
          deliveryMode: 'MANUAL',
        },
        createdAt: nowUtc,
      });

      return { order, created: true };
    });
  }

  public getOrderByIdForActor(actor: ActorContext, orderId: number): OrderRecord {
    this.permissionService.assertAllowedGuild(actor.guildId);
    const order = this.orderRepo.findById(orderId);
    if (!order || order.guildId !== actor.guildId) {
      throw new NotFoundError(
        `Order ${orderId} not found`,
        'Pesanan tidak ditemukan. Pastikan kode atau ID pesanan sudah benar.',
      );
    }

    this.assertCanViewOrder(actor, order);
    return order;
  }

  public getOrderByCodeForActor(actor: ActorContext, orderCode: string): OrderRecord {
    this.permissionService.assertAllowedGuild(actor.guildId);
    const order = this.orderRepo.findByOrderCode(orderCode);
    if (!order || order.guildId !== actor.guildId) {
      throw new NotFoundError(
        `Order ${orderCode} not found`,
        `Pesanan dengan kode \`${orderCode}\` tidak ditemukan. Periksa kembali kode pesanan Anda di \`/pesanan\`.`,
      );
    }

    this.assertCanViewOrder(actor, order);
    return order;
  }

  public listOrdersForCustomer(actor: ActorContext, limit = 10): OrderRecord[] {
    this.permissionService.assertAllowedGuild(actor.guildId);
    return this.orderRepo.listByCustomer(actor.guildId as string, actor.userId, limit);
  }

  public cancelOrder(actor: ActorContext, orderId: number, reason?: string): OrderRecord {
    this.permissionService.assertAllowedGuild(actor.guildId);
    const settings = this.settingsRepo.findByGuildId(actor.guildId as string);

    return withTransaction(this.db, () => {
      const order = this.orderRepo.findById(orderId);
      if (!order || order.guildId !== actor.guildId) {
        throw new NotFoundError(
          `Order ${orderId} not found`,
          'Pesanan tidak ditemukan atau sudah tidak berlaku.',
        );
      }

      const canManage =
        order.deliveryMode === 'AUTO'
          ? this.permissionService.hasAccess(actor, 'ADMIN', settings)
          : this.permissionService.hasAccess(actor, 'STAFF', settings);
      const isOwner = order.customerDiscordId === actor.userId;

      if (!canManage && !isOwner) {
        throw new AuthorizationError(
          `Actor ${actor.userId} tried to cancel order ${order.orderCode} belonging to ${order.customerDiscordId}`,
          order.deliveryMode === 'AUTO'
            ? 'Pesanan produk kode otomatis (`AUTO`) hanya dapat dibatalkan oleh pembeli atau **Admin / Owner TOKO ACIL**.'
            : 'Anda tidak memiliki izin untuk membatalkan pesanan milik pelanggan lain.',
        );
      }

      if (!canManage && order.status !== 'PENDING_PAYMENT') {
        throw new AuthorizationError(
          `Customer ${actor.userId} cannot cancel order ${order.orderCode} in status ${order.status}`,
          'Pesanan hanya dapat dibatalkan sendiri saat masih **Menunggu Pembayaran**. Hubungi staff di ticket untuk bantuan.',
        );
      }

      assertOrderStatusTransition(order.status, 'CANCELLED');

      const cancelReason =
        reason?.trim() || (canManage ? 'Dibatalkan oleh staff' : 'Dibatalkan oleh pelanggan');
      const updated = this.orderRepo.updateStatus({
        orderId: order.id,
        fromStatus: order.status,
        toStatus: 'CANCELLED',
        actorId: actor.userId,
        reason: cancelReason,
      });

      this.auditService.record({
        actorId: actor.userId,
        action: 'ORDER_CANCELLED',
        entityType: 'order',
        entityId: updated.orderCode,
        metadata: {
          orderId: updated.id,
          previousStatus: order.status,
          reason: cancelReason,
        },
      });

      return updated;
    });
  }

  public findOrderByTicketChannelId(
    actor: ActorContext,
    ticketChannelId: string,
  ): OrderRecord | null {
    this.permissionService.assertAllowedGuild(actor.guildId);
    const order = this.orderRepo.findByTicketChannelId(ticketChannelId);
    if (!order || order.guildId !== actor.guildId) {
      return null;
    }
    return order;
  }

  public expireOverdueOrders(guildId: string, nowUtc?: string): OrderRecord[] {
    const now = nowUtc ?? new Date().toISOString();
    const candidates = this.orderRepo.listExpiredPendingOrders(guildId, now, 50);
    if (candidates.length === 0) {
      return [];
    }

    const expired: OrderRecord[] = [];
    for (const order of candidates) {
      try {
        const updated = withTransaction(this.db, () => {
          assertOrderStatusTransition(order.status, 'EXPIRED');
          const next = this.orderRepo.updateStatus({
            orderId: order.id,
            fromStatus: order.status,
            toStatus: 'EXPIRED',
            actorId: 'SYSTEM_EXPIRER',
            reason: 'Melewati batas waktu pembayaran otomatis',
            nowUtc: now,
          });
          this.auditService.record({
            actorId: 'SYSTEM_EXPIRER',
            action: 'ORDER_EXPIRED',
            entityType: 'order',
            entityId: next.orderCode,
            metadata: {
              orderId: next.id,
              previousStatus: order.status,
              expiresAt: order.expiresAt,
            },
            createdAt: now,
          });
          return next;
        });
        expired.push(updated);
      } catch {
        // Ignore concurrent transitions (e.g., customer paid right before sweep).
      }
    }

    return expired;
  }

  private assertCanViewOrder(actor: ActorContext, order: OrderRecord): void {
    if (order.customerDiscordId === actor.userId) {
      return;
    }

    const settings = this.settingsRepo.findByGuildId(order.guildId);
    const requiredLevel = order.deliveryMode === 'AUTO' ? 'ADMIN' : 'STAFF';
    if (this.permissionService.hasAccess(actor, requiredLevel, settings)) {
      return;
    }

    throw new AuthorizationError(
      `Actor ${actor.userId} denied access to order ${order.orderCode}`,
      'Anda hanya dapat melihat pesanan milik Anda sendiri.',
    );
  }

  private validateCheckoutData(
    guildId: string,
    input: CheckoutInput,
    nowUtc: string,
  ): CheckoutPreview {
    const product = this.catalogRepo.findProductById(input.productId);
    if (!product || product.deletedAt !== null || !product.active) {
      throw new ValidationError(
        `Product ${input.productId} is unavailable`,
        'Produk ini sedang nonaktif atau sudah dihapus sehingga tidak dapat dibeli.',
      );
    }

    const category = this.catalogRepo.findCategoryById(product.categoryId);
    if (!category || !category.active) {
      throw new ValidationError(
        `Category ${product.categoryId} is inactive`,
        'Kategori produk ini sedang tidak aktif. Silakan pilih produk lain di `/shop`.',
      );
    }

    const activeVariants = this.catalogRepo.listVariantsByProductId(product.id, {
      activeOnly: true,
    });

    let selectedVariant: ProductVariantRecord | null = null;
    if (input.variantId !== undefined && input.variantId !== null) {
      const variant = this.catalogRepo.findVariantById(input.variantId);
      if (!variant || variant.productId !== product.id || !variant.active) {
        throw new ValidationError(
          `Variant ${input.variantId} is invalid for product ${product.id}`,
          'Varian yang dipilih tidak valid atau sudah dinonaktifkan. Silakan pilih ulang di katalog.',
        );
      }
      selectedVariant = variant;
    } else if (activeVariants.length > 0) {
      throw new ValidationError(
        `Product ${product.id} requires selecting a variant`,
        `Produk **${product.name}** memiliki pilihan varian. Silakan pilih varian terlebih dahulu sebelum checkout.`,
      );
    }

    const quantity = input.quantity ?? 1;
    if (!Number.isSafeInteger(quantity) || quantity < 1) {
      throw new ValidationError(
        `Invalid quantity ${quantity}`,
        'Jumlah pembelian harus minimal 1.',
      );
    }

    let availableStock: number | null = null;
    if (product.stockPolicy === 'TRACKED') {
      const totalAvailable = this.catalogRepo.countAvailableInventory(
        product.id,
        selectedVariant?.id ?? null,
      );
      const reservedQty = this.catalogRepo.countReservedStockQuantity(
        product.id,
        selectedVariant?.id ?? null,
        nowUtc,
      );
      availableStock = Math.max(0, totalAvailable - reservedQty);

      if (availableStock < quantity) {
        throw new ValidationError(
          `Insufficient stock for product ${product.id} (available=${availableStock}, requested=${quantity})`,
          'Maaf, stok untuk produk/varian ini sedang habis atau sedang dipesan pelanggan lain. Silakan cek kembali nanti atau hubungi staff.',
        );
      }
    }

    const unitPrice = selectedVariant?.priceOverride ?? product.price;
    const totalPrice = calculateOrderTotalIdr(unitPrice, quantity);
    const settings = this.settingsRepo.findByGuildId(guildId);
    const paymentExpiryMinutes = settings?.paymentExpiryMinutes ?? this.defaultPaymentExpiryMinutes;

    return {
      product,
      variant: selectedVariant,
      quantity,
      unitPrice,
      totalPrice,
      currency: 'IDR',
      deliveryMode: product.deliveryMode,
      availableStock,
      paymentExpiryMinutes,
    };
  }
}
