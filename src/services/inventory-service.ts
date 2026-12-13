import type { DatabaseSync } from 'node:sqlite';
import { withTransaction } from '../database/connection.js';
import { assertOrderStatusTransition } from '../modules/orders/order-state-machine.js';
import type { CatalogRepository, ProductRecord } from '../repositories/catalog-repository.js';
import type { DeliveryRepository } from '../repositories/delivery-repository.js';
import type { GuildSettingsRepository } from '../repositories/guild-settings-repository.js';
import type {
  InventoryRepository,
  InventoryStockSummaryRow,
} from '../repositories/inventory-repository.js';
import type { OrderRecord, OrderRepository } from '../repositories/order-repository.js';
import type { InventoryCipher } from '../utils/crypto.js';
import { AuthorizationError, NotFoundError, ValidationError } from '../utils/errors.js';
import type { AuditService } from './audit-service.js';
import type { ActorContext, PermissionService } from './permission-service.js';

export interface FulfillNeedsStockResult {
  order: OrderRecord;
  deliveredPayloads: readonly string[];
  inventoryItemIds: readonly number[];
}

export interface ClaimedStockCodesResult {
  product: ProductRecord;
  payloads: readonly string[];
  inventoryItemIds: readonly number[];
  remainingStock: number;
}

export class InventoryService {
  private readonly db: DatabaseSync;
  private readonly catalogRepo: CatalogRepository;
  private readonly inventoryRepo: InventoryRepository;
  private readonly orderRepo: OrderRepository;
  private readonly deliveryRepo: DeliveryRepository;
  private readonly settingsRepo: GuildSettingsRepository;
  private readonly permissionService: PermissionService;
  private readonly auditService: AuditService;
  private readonly inventoryCipher: InventoryCipher;

  public constructor(params: {
    db: DatabaseSync;
    catalogRepo: CatalogRepository;
    inventoryRepo: InventoryRepository;
    orderRepo: OrderRepository;
    deliveryRepo: DeliveryRepository;
    settingsRepo: GuildSettingsRepository;
    permissionService: PermissionService;
    auditService: AuditService;
    inventoryCipher: InventoryCipher;
  }) {
    this.db = params.db;
    this.catalogRepo = params.catalogRepo;
    this.inventoryRepo = params.inventoryRepo;
    this.orderRepo = params.orderRepo;
    this.deliveryRepo = params.deliveryRepo;
    this.settingsRepo = params.settingsRepo;
    this.permissionService = params.permissionService;
    this.auditService = params.auditService;
    this.inventoryCipher = params.inventoryCipher;
  }

  public addStockUnits(
    actor: ActorContext,
    input: { productId: number; variantId?: number | null; rawPayloads: readonly string[] },
  ): { addedCount: number; skippedDuplicateCount: number; itemIds: readonly number[] } {
    this.assertAdmin(actor);

    const product = this.catalogRepo.findProductById(input.productId);
    if (!product || product.deletedAt !== null) {
      throw new NotFoundError(
        `Product ${input.productId} not found`,
        `Produk ID **#${input.productId}** tidak ditemukan.`,
      );
    }

    const variantId = input.variantId ?? null;
    if (variantId !== null) {
      const variant = this.catalogRepo.findVariantById(variantId);
      if (!variant || variant.productId !== product.id) {
        throw new NotFoundError(
          `Variant ${variantId} does not belong to product ${product.id}`,
          `Varian ID **#${variantId}** tidak valid untuk produk **${product.name}**.`,
        );
      }
    }

    const cleanedPayloads = input.rawPayloads
      .map((item) => item.trim())
      .filter((item) => item.length > 0);

    if (cleanedPayloads.length === 0) {
      throw new ValidationError(
        'No non-empty inventory payloads provided',
        'Isi payload stok tidak boleh kosong.',
      );
    }

    return withTransaction(this.db, () => {
      // Anti-duplicate guard: decrypt existing codes for this product/variant inside the transaction
      // and skip both in-batch duplicates and codes already stored in SQLite (including sold/void).
      const existingEncrypted = this.inventoryRepo.listEncryptedPayloadsForProduct(
        product.id,
        variantId,
      );
      const seenCodes = new Set<string>();
      for (const enc of existingEncrypted) {
        try {
          seenCodes.add(this.inventoryCipher.decrypt(enc).trim());
        } catch {
          // Ignore undecryptable legacy entries if any
        }
      }

      const uniquePayloads: string[] = [];
      let skippedDuplicateCount = 0;
      for (const code of cleanedPayloads) {
        if (seenCodes.has(code)) {
          skippedDuplicateCount += 1;
          continue;
        }
        seenCodes.add(code);
        uniquePayloads.push(code);
      }

      if (uniquePayloads.length === 0) {
        throw new ValidationError(
          `All ${skippedDuplicateCount} stock payloads for product ${product.id} were duplicates`,
          `Semua kode (**${skippedDuplicateCount} kode**) sudah pernah terdaftar di stok **${product.name}** — duplikat otomatis ditolak agar tidak terkirim dobel ke pembeli.`,
        );
      }

      // Encrypt every unique unit before touching SQLite. Never log plaintext.
      const encryptedPayloads = uniquePayloads.map((plain) => this.inventoryCipher.encrypt(plain));

      const itemIds = this.inventoryRepo.addEncryptedItems({
        productId: product.id,
        variantId,
        encryptedPayloads,
      });

      this.auditService.record({
        actorId: actor.userId,
        action: 'INVENTORY_ADDED',
        entityType: 'product',
        entityId: String(product.id),
        metadata: {
          productId: product.id,
          variantId,
          addedCount: itemIds.length,
          skippedDuplicateCount,
          inventoryItemIds: itemIds,
        },
      });

      return { addedCount: itemIds.length, skippedDuplicateCount, itemIds };
    });
  }

  public getStockOverview(actor: ActorContext): InventoryStockSummaryRow[] {
    this.assertStaff(actor);
    return this.inventoryRepo.listStockSummary();
  }

  public getProductStockDetail(
    actor: ActorContext,
    productId: number,
  ): { product: ProductRecord; rows: InventoryStockSummaryRow[] } {
    this.assertStaff(actor);
    const product = this.catalogRepo.findProductById(productId);
    if (!product || product.deletedAt !== null) {
      throw new NotFoundError(
        `Product ${productId} not found`,
        `Produk yang dipilih tidak ditemukan atau sudah dihapus.`,
      );
    }

    const rows = this.inventoryRepo
      .listStockSummary()
      .filter((row) => row.productId === product.id);
    return { product, rows };
  }

  /**
   * Admin withdraws `quantity` codes from encrypted stock (`/ambil-stok`).
   * Plaintext codes are returned ONLY to the caller and never written to audit logs.
   */
  public takeStockCodes(
    actor: ActorContext,
    input: {
      productId: number;
      variantId?: number | null;
      quantity: number;
      reason?: string | null;
    },
  ): ClaimedStockCodesResult {
    this.assertAdmin(actor);
    return this.claimCodesWithoutOrder(actor, {
      productId: input.productId,
      variantId: input.variantId ?? null,
      quantity: input.quantity,
      auditAction: 'INVENTORY_TAKEN_MANUALLY',
      metadata: { reason: input.reason?.trim() || null },
    });
  }

  /**
   * Staff/Admin dispatches `quantity` codes from encrypted stock directly to a buyer (`/kirim-manual`).
   * Plaintext codes are returned ONLY to the caller for DM delivery and never written to audit logs.
   */
  public dispatchManualStockCodes(
    actor: ActorContext,
    input: {
      productId: number;
      variantId?: number | null;
      quantity: number;
      recipientDiscordId: string;
      note?: string | null;
    },
  ): ClaimedStockCodesResult {
    this.assertStaff(actor);
    return this.claimCodesWithoutOrder(actor, {
      productId: input.productId,
      variantId: input.variantId ?? null,
      quantity: input.quantity,
      auditAction: 'MANUAL_CODE_DISPATCHED',
      metadata: {
        recipientDiscordId: input.recipientDiscordId,
        note: input.note?.trim() || null,
      },
    });
  }

  private claimCodesWithoutOrder(
    actor: ActorContext,
    input: {
      productId: number;
      variantId: number | null;
      quantity: number;
      auditAction: string;
      metadata: Record<string, unknown>;
    },
  ): ClaimedStockCodesResult {
    if (!Number.isSafeInteger(input.quantity) || input.quantity < 1 || input.quantity > 50) {
      throw new ValidationError(
        `Invalid stock claim quantity: ${input.quantity}`,
        'Jumlah kode harus berupa angka antara **1** hingga **50** unit.',
      );
    }

    return withTransaction(this.db, () => {
      const product = this.catalogRepo.findProductById(input.productId);
      if (!product || product.deletedAt !== null) {
        throw new NotFoundError(
          `Product ${input.productId} not found`,
          'Produk yang dipilih tidak ditemukan atau sudah dihapus.',
        );
      }

      if (product.deliveryMode !== 'AUTO' || product.stockPolicy !== 'TRACKED') {
        throw new ValidationError(
          `Product ${product.id} is not a tracked AUTO code product`,
          `Produk **${product.name}** bukan produk kode otomatis (stok kode hanya tersedia untuk produk bertipe **AUTO**).`,
        );
      }

      const available = this.inventoryRepo.countAvailable(product.id, input.variantId);
      if (available < input.quantity) {
        throw new ValidationError(
          `Insufficient stock for product ${product.id} (available=${available}, requested=${input.quantity})`,
          `Stok kode **${product.name}** tidak mencukupi. Diminta **${input.quantity}**, tersedia **${available} unit**.`,
        );
      }

      const nowUtc = new Date().toISOString();
      const claimed = this.inventoryRepo.claimAvailableItemsWithoutOrder({
        productId: product.id,
        variantId: input.variantId,
        quantity: input.quantity,
        claimedAt: nowUtc,
      });

      if (!claimed) {
        throw new ValidationError(
          `Concurrent stock claim failed for product ${product.id}`,
          `Stok kode **${product.name}** berubah saat diproses dan tidak mencukupi lagi. Silakan cek stok lalu coba lagi.`,
        );
      }

      const payloads = claimed.map((item) => this.inventoryCipher.decrypt(item.encryptedPayload));
      const itemIds = claimed.map((item) => item.id);
      const remainingStock = this.inventoryRepo.countAvailable(product.id, input.variantId);

      this.auditService.record({
        actorId: actor.userId,
        action: input.auditAction,
        entityType: 'product',
        entityId: String(product.id),
        metadata: {
          productId: product.id,
          variantId: input.variantId,
          quantity: itemIds.length,
          inventoryItemIds: itemIds,
          remainingStock,
          ...input.metadata,
        },
        createdAt: nowUtc,
      });

      return {
        product,
        payloads,
        inventoryItemIds: itemIds,
        remainingStock,
      };
    });
  }

  public fulfillNeedsStockOrder(actor: ActorContext, orderCode: string): FulfillNeedsStockResult {
    this.assertStaff(actor);
    const guildId = actor.guildId as string;

    return withTransaction(this.db, () => {
      const order = this.orderRepo.findByOrderCode(orderCode);
      if (!order || order.guildId !== guildId) {
        throw new NotFoundError(
          `Order ${orderCode} not found`,
          `Pesanan \`${orderCode}\` tidak ditemukan.`,
        );
      }

      if (order.status !== 'PAID_NEEDS_STOCK') {
        throw new ValidationError(
          `Order ${order.orderCode} is not in PAID_NEEDS_STOCK (actual=${order.status})`,
          `Pesanan \`${order.orderCode}\` tidak berstatus **Dibayar — Menunggu Stok**.`,
        );
      }

      if (order.productId === null) {
        throw new ValidationError(
          `Order ${order.orderCode} missing productId`,
          'Data produk pada pesanan tidak ditemukan.',
        );
      }

      const allocated = this.inventoryRepo.allocateAvailableItems({
        productId: order.productId,
        variantId: order.variantId,
        orderId: order.id,
        quantity: order.quantity,
      });

      if (!allocated) {
        throw new ValidationError(
          `Still insufficient stock for order ${order.orderCode}`,
          `Stok untuk pesanan \`${order.orderCode}\` masih belum mencukupi (dibutuhkan ${order.quantity} unit). Tambahkan stok lewat \`/stok tambah\` terlebih dahulu.`,
        );
      }

      const nowUtc = new Date().toISOString();
      const deliveredPayloads = allocated.map((item) =>
        this.inventoryCipher.decrypt(item.encryptedPayload),
      );
      const itemIds = allocated.map((item) => item.id);

      this.inventoryRepo.markItemsDelivered({
        itemIds,
        orderId: order.id,
        deliveredAt: nowUtc,
      });

      for (const itemId of itemIds) {
        this.deliveryRepo.create({
          orderId: order.id,
          deliveryMode: 'AUTO',
          deliveredBy: actor.userId,
          inventoryItemId: itemId,
          deliveryReference: null,
          note: 'Pengiriman otomatis susulan setelah restok',
          deliveredAt: nowUtc,
        });
      }

      assertOrderStatusTransition(order.status, 'DELIVERED');
      const updatedOrder = this.orderRepo.updateStatus({
        orderId: order.id,
        fromStatus: order.status,
        toStatus: 'DELIVERED',
        actorId: actor.userId,
        reason: 'Stok terpenuhi dan item digital dikirim otomatis',
        nowUtc,
      });

      this.auditService.record({
        actorId: actor.userId,
        action: 'AUTO_DELIVERY_EXECUTED',
        entityType: 'order',
        entityId: updatedOrder.orderCode,
        metadata: {
          orderId: updatedOrder.id,
          inventoryItemIds: itemIds,
          quantity: itemIds.length,
          afterRestock: true,
        },
        createdAt: nowUtc,
      });

      return {
        order: updatedOrder,
        deliveredPayloads,
        inventoryItemIds: itemIds,
      };
    });
  }

  public getDeliveredPayloadsForBuyer(
    actor: ActorContext,
    orderId: number,
  ): { order: OrderRecord; payloads: readonly string[] } {
    this.permissionService.assertAllowedGuild(actor.guildId);
    const guildId = actor.guildId as string;

    const order = this.orderRepo.findById(orderId);
    if (!order || order.guildId !== guildId) {
      throw new NotFoundError(`Order ${orderId} not found`, 'Pesanan tidak ditemukan.');
    }

    // Strict owner-only gate: only the buyer may view or resend their decrypted codes.
    if (order.customerDiscordId !== actor.userId) {
      throw new AuthorizationError(
        `Actor ${actor.userId} attempted to access delivered codes for order ${order.orderCode}`,
        'Hanya pembeli pemilik pesanan ini yang dapat melihat atau mengirim ulang kode ke DM.',
      );
    }

    if (order.deliveryMode !== 'AUTO') {
      throw new ValidationError(
        `Order ${order.orderCode} is not an AUTO delivery order`,
        'Pesanan ini bukan produk kode otomatis.',
      );
    }

    if (order.status !== 'DELIVERED' && order.status !== 'COMPLETED') {
      throw new ValidationError(
        `Order ${order.orderCode} is not delivered yet (status=${order.status})`,
        'Kode belum tersedia karena pesanan belum berstatus **Terkirim**.',
      );
    }

    const items = this.inventoryRepo.listDeliveredItemsByOrderId(order.id);
    if (items.length === 0) {
      throw new NotFoundError(
        `No delivered inventory items found for order ${order.orderCode}`,
        'Data kode untuk pesanan ini tidak ditemukan. Silakan hubungi staff TOKO ACIL.',
      );
    }

    const payloads = items.map((item) => this.inventoryCipher.decrypt(item.encryptedPayload));

    this.auditService.record({
      actorId: actor.userId,
      action: 'AUTO_DELIVERY_ACCESSED',
      entityType: 'order',
      entityId: order.orderCode,
      metadata: {
        orderId: order.id,
        itemCount: items.length,
      },
    });

    return { order, payloads };
  }

  private assertAdmin(actor: ActorContext): void {
    this.permissionService.assertAllowedGuild(actor.guildId);
    const settings = this.settingsRepo.findByGuildId(actor.guildId as string);
    this.permissionService.assertAccess(actor, 'ADMIN', settings);
  }

  private assertStaff(actor: ActorContext): void {
    this.permissionService.assertAllowedGuild(actor.guildId);
    const settings = this.settingsRepo.findByGuildId(actor.guildId as string);
    this.permissionService.assertAccess(actor, 'STAFF', settings);
  }
}
