import type { DatabaseSync } from 'node:sqlite';
import { withTransaction } from '../database/connection.js';
import { assertOrderStatusTransition } from '../modules/orders/order-state-machine.js';
import {
  validatePaymentProofAttachment,
  type PaymentProofAttachmentInput,
} from '../modules/payments/proof-validation.js';
import type { DeliveryRepository } from '../repositories/delivery-repository.js';
import type { GuildSettingsRepository } from '../repositories/guild-settings-repository.js';
import type { InventoryRepository } from '../repositories/inventory-repository.js';
import type { OrderRecord, OrderRepository } from '../repositories/order-repository.js';
import type {
  PaymentMethodRecord,
  PaymentMethodType,
  PaymentRepository,
  PaymentSubmissionRecord,
} from '../repositories/payment-repository.js';
import { isLocalQrisRef } from '../utils/brand-assets.js';
import type { InventoryCipher } from '../utils/crypto.js';
import { AuthorizationError, NotFoundError, ValidationError } from '../utils/errors.js';
import type { AuditService } from './audit-service.js';
import type { ActorContext, PermissionService } from './permission-service.js';

export type PaymentApprovalDeliveryOutcome =
  | { kind: 'MANUAL_PROCESSING' }
  | { kind: 'AUTO_NEEDS_STOCK' }
  | {
      kind: 'AUTO_DELIVERED';
      deliveredPayloads: readonly string[];
      inventoryItemIds: readonly number[];
    };

export interface ApprovePaymentResult {
  order: OrderRecord;
  submission: PaymentSubmissionRecord;
  delivery: PaymentApprovalDeliveryOutcome;
}

export interface RejectPaymentResult {
  order: OrderRecord;
  submission: PaymentSubmissionRecord;
}

export interface SubmitPaymentProofInput {
  orderId: number;
  messageId: string;
  attachment: PaymentProofAttachmentInput;
  amountClaimed?: number | null;
  note?: string | null;
}

function validateNonEmpty(value: string, label: string, maxLength: number): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new ValidationError(`${label} cannot be empty`, `Field **${label}** wajib diisi.`);
  }
  if (trimmed.length > maxLength) {
    throw new ValidationError(
      `${label} exceeds ${maxLength} chars`,
      `Field **${label}** maksimal ${maxLength} karakter.`,
    );
  }
  return trimmed;
}

function validateOptionalHttpsUrl(url: string | null | undefined, label: string): string | null {
  if (!url || url.trim() === '') {
    return null;
  }
  const trimmed = url.trim();
  if (isLocalQrisRef(trimmed)) {
    return trimmed;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ValidationError(
      `Invalid URL for ${label}`,
      `URL **${label}** tidak valid. Gunakan tautan \`https://...\` atau upload file gambar langsung.`,
    );
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new ValidationError(
      `Invalid URL protocol for ${label}`,
      `URL **${label}** harus menggunakan protokol \`https://\` atau \`http://\`.`,
    );
  }
  return parsed.toString();
}

export class PaymentService {
  private readonly db: DatabaseSync;
  private readonly paymentRepo: PaymentRepository;
  private readonly orderRepo: OrderRepository;
  private readonly inventoryRepo: InventoryRepository;
  private readonly deliveryRepo: DeliveryRepository;
  private readonly settingsRepo: GuildSettingsRepository;
  private readonly permissionService: PermissionService;
  private readonly auditService: AuditService;
  private readonly inventoryCipher: InventoryCipher;

  public constructor(params: {
    db: DatabaseSync;
    paymentRepo: PaymentRepository;
    orderRepo: OrderRepository;
    inventoryRepo: InventoryRepository;
    deliveryRepo: DeliveryRepository;
    settingsRepo: GuildSettingsRepository;
    permissionService: PermissionService;
    auditService: AuditService;
    inventoryCipher: InventoryCipher;
  }) {
    this.db = params.db;
    this.paymentRepo = params.paymentRepo;
    this.orderRepo = params.orderRepo;
    this.inventoryRepo = params.inventoryRepo;
    this.deliveryRepo = params.deliveryRepo;
    this.settingsRepo = params.settingsRepo;
    this.permissionService = params.permissionService;
    this.auditService = params.auditService;
    this.inventoryCipher = params.inventoryCipher;
  }

  public createPaymentMethod(
    actor: ActorContext,
    input: {
      type: PaymentMethodType;
      label: string;
      destinationName: string;
      destinationValue: string;
      instructions?: string;
      qrImageUrl?: string | null;
      sortOrder?: number;
    },
  ): PaymentMethodRecord {
    this.assertAdmin(actor);

    const label = validateNonEmpty(input.label, 'Nama Metode', 80);
    const destinationName = validateNonEmpty(
      input.destinationName,
      'Nama Pemilik Rekening/Akun',
      100,
    );
    const destinationValue = validateNonEmpty(
      input.destinationValue,
      'Nomor Rekening/Akun/Tujuan',
      120,
    );
    const instructions = (input.instructions ?? '').trim();
    if (instructions.length > 1000) {
      throw new ValidationError(
        'Instructions exceed 1000 chars',
        'Instruksi maksimal 1000 karakter.',
      );
    }
    const qrImageUrl = validateOptionalHttpsUrl(input.qrImageUrl, 'Gambar QRIS');
    const sortOrder = input.sortOrder ?? 0;

    return withTransaction(this.db, () => {
      const created = this.paymentRepo.createMethod({
        type: input.type,
        label,
        instructions,
        destinationName,
        destinationValue,
        qrImageUrl,
        sortOrder,
      });

      this.auditService.record({
        actorId: actor.userId,
        action: 'PAYMENT_METHOD_CREATED',
        entityType: 'payment_method',
        entityId: String(created.id),
        metadata: {
          type: created.type,
          label: created.label,
          active: created.active,
        },
      });

      return created;
    });
  }

  public togglePaymentMethod(
    actor: ActorContext,
    methodId: number,
    active: boolean,
  ): PaymentMethodRecord {
    this.assertAdmin(actor);
    const existing = this.paymentRepo.findMethodById(methodId);
    if (!existing) {
      throw new NotFoundError(
        `Payment method ${methodId} not found`,
        `Metode pembayaran ID **#${methodId}** tidak ditemukan.`,
      );
    }

    return withTransaction(this.db, () => {
      const updated = this.paymentRepo.updateMethod(methodId, { active });
      if (!updated) {
        throw new NotFoundError(
          `Payment method ${methodId} not found`,
          `Metode pembayaran ID **#${methodId}** tidak ditemukan.`,
        );
      }

      this.auditService.record({
        actorId: actor.userId,
        action: 'PAYMENT_METHOD_UPDATED',
        entityType: 'payment_method',
        entityId: String(updated.id),
        metadata: { label: updated.label, active: updated.active },
      });

      return updated;
    });
  }

  public listPaymentMethods(
    actor: ActorContext,
    options: { activeOnly?: boolean } = {},
  ): PaymentMethodRecord[] {
    this.permissionService.assertAllowedGuild(actor.guildId);
    if (!options.activeOnly) {
      this.assertAdmin(actor);
    }
    return this.paymentRepo.listMethods(options);
  }

  public selectPaymentMethodForOrder(
    actor: ActorContext,
    orderId: number,
    methodId: number,
  ): { order: OrderRecord; method: PaymentMethodRecord } {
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
          `Actor ${actor.userId} cannot select payment method for order ${order.orderCode}`,
          'Anda hanya dapat memilih metode pembayaran untuk pesanan Anda sendiri.',
        );
      }

      this.assertOrderAcceptsPayment(order, actor.userId);

      const method = this.paymentRepo.findMethodById(methodId);
      if (!method || !method.active) {
        throw new ValidationError(
          `Payment method ${methodId} is inactive or missing`,
          'Metode pembayaran tersebut tidak aktif. Pilih metode pembayaran lain yang tersedia.',
        );
      }

      this.paymentRepo.setOrderPaymentMethod(order.id, method.id);
      const updated = this.orderRepo.findById(order.id);
      if (!updated) {
        throw new Error(`Failed to reload order ${order.id}`);
      }

      this.auditService.record({
        actorId: actor.userId,
        action: 'ORDER_PAYMENT_METHOD_SELECTED',
        entityType: 'order',
        entityId: updated.orderCode,
        metadata: {
          orderId: updated.id,
          paymentMethodId: method.id,
          paymentMethodType: method.type,
        },
      });

      return { order: updated, method };
    });
  }

  public submitPaymentProof(
    actor: ActorContext,
    input: SubmitPaymentProofInput,
  ): { order: OrderRecord; submission: PaymentSubmissionRecord } {
    this.permissionService.assertAllowedGuild(actor.guildId);
    const guildId = actor.guildId as string;

    const validatedAttachment = validatePaymentProofAttachment(input.attachment);
    const note = input.note ? input.note.trim() : null;
    if (note && note.length > 500) {
      throw new ValidationError(
        'Payment proof note exceeds 500 chars',
        'Catatan bukti maksimal 500 karakter.',
      );
    }
    if (
      input.amountClaimed !== undefined &&
      input.amountClaimed !== null &&
      (!Number.isSafeInteger(input.amountClaimed) || input.amountClaimed < 0)
    ) {
      throw new ValidationError(
        `Invalid amountClaimed: ${input.amountClaimed}`,
        'Nominal klaim pembayaran harus berupa angka bulat Rupiah (>= 0).',
      );
    }

    return withTransaction(this.db, () => {
      const order = this.orderRepo.findById(input.orderId);
      if (!order || order.guildId !== guildId) {
        throw new NotFoundError(`Order ${input.orderId} not found`, 'Pesanan tidak ditemukan.');
      }

      if (order.customerDiscordId !== actor.userId) {
        throw new AuthorizationError(
          `Actor ${actor.userId} attempted to submit payment proof for order ${order.orderCode}`,
          'Hanya pemilik pesanan yang dapat mengirim bukti pembayaran untuk order ini.',
        );
      }

      this.assertOrderAcceptsPayment(order, actor.userId);
      assertOrderStatusTransition(order.status, 'PAYMENT_SUBMITTED');

      const nowUtc = new Date().toISOString();
      const submission = this.paymentRepo.createSubmission({
        orderId: order.id,
        submittedBy: actor.userId,
        messageId: input.messageId,
        attachmentUrl: validatedAttachment.url,
        amountClaimed: input.amountClaimed ?? null,
        note,
        createdAt: nowUtc,
      });

      const updatedOrder = this.orderRepo.updateStatus({
        orderId: order.id,
        fromStatus: order.status,
        toStatus: 'PAYMENT_SUBMITTED',
        actorId: actor.userId,
        reason: 'Bukti pembayaran dikirim oleh pelanggan — menunggu verifikasi manual staff',
        nowUtc,
      });

      this.auditService.record({
        actorId: actor.userId,
        action: 'PAYMENT_PROOF_SUBMITTED',
        entityType: 'payment_submission',
        entityId: String(submission.id),
        metadata: {
          orderId: updatedOrder.id,
          orderCode: updatedOrder.orderCode,
          contentType: validatedAttachment.contentType,
          sizeBytes: validatedAttachment.sizeBytes,
          amountClaimed: submission.amountClaimed,
        },
        createdAt: nowUtc,
      });

      return { order: updatedOrder, submission };
    });
  }

  public rejectPayment(
    actor: ActorContext,
    input: { orderId: number; reason: string },
  ): RejectPaymentResult {
    this.assertStaff(actor);
    const guildId = actor.guildId as string;
    const reason = validateNonEmpty(input.reason, 'Alasan Penolakan', 500);

    return withTransaction(this.db, () => {
      const order = this.orderRepo.findById(input.orderId);
      if (!order || order.guildId !== guildId) {
        throw new NotFoundError(`Order ${input.orderId} not found`, 'Pesanan tidak ditemukan.');
      }

      if (order.status !== 'PAYMENT_SUBMITTED') {
        throw new ValidationError(
          `Cannot reject payment for order ${order.orderCode} in status ${order.status}`,
          `Bukti pembayaran tidak dapat ditolak karena status pesanan saat ini bukan **Bukti Dikirim** (\`${order.status}\`).`,
        );
      }

      this.assertAutoOrderRequiresAdmin(actor, order, 'menolak pembayaran');

      const pendingSubmission = this.paymentRepo.findLatestPendingSubmission(order.id);
      if (!pendingSubmission) {
        throw new ValidationError(
          `No pending payment submission for order ${order.orderCode}`,
          'Tidak ditemukan bukti pembayaran yang sedang menunggu verifikasi untuk pesanan ini.',
        );
      }

      const nowUtc = new Date().toISOString();
      const submission = this.paymentRepo.markSubmissionRejected({
        submissionId: pendingSubmission.id,
        reviewedBy: actor.userId,
        rejectionReason: reason,
        reviewedAt: nowUtc,
      });

      assertOrderStatusTransition(order.status, 'PAYMENT_REJECTED');
      const updatedOrder = this.orderRepo.updateStatus({
        orderId: order.id,
        fromStatus: order.status,
        toStatus: 'PAYMENT_REJECTED',
        actorId: actor.userId,
        reason,
        nowUtc,
      });

      this.auditService.record({
        actorId: actor.userId,
        action: 'PAYMENT_REJECTED',
        entityType: 'order',
        entityId: updatedOrder.orderCode,
        metadata: {
          orderId: updatedOrder.id,
          submissionId: submission.id,
          reason,
        },
        createdAt: nowUtc,
      });

      return { order: updatedOrder, submission };
    });
  }

  public approvePayment(actor: ActorContext, input: { orderId: number }): ApprovePaymentResult {
    this.assertStaff(actor);
    const guildId = actor.guildId as string;

    return withTransaction(this.db, () => {
      const order = this.orderRepo.findById(input.orderId);
      if (!order || order.guildId !== guildId) {
        throw new NotFoundError(`Order ${input.orderId} not found`, 'Pesanan tidak ditemukan.');
      }

      if (order.status !== 'PAYMENT_SUBMITTED') {
        throw new ValidationError(
          `Cannot approve payment for order ${order.orderCode} in status ${order.status}`,
          `Pembayaran untuk pesanan \`${order.orderCode}\` tidak dapat disetujui karena status saat ini bukan **Bukti Dikirim** (mungkin sudah disetujui atau ditolak sebelumnya).`,
        );
      }

      this.assertAutoOrderRequiresAdmin(actor, order, 'menyetujui pembayaran');

      const pendingSubmission = this.paymentRepo.findLatestPendingSubmission(order.id);
      if (!pendingSubmission) {
        throw new ValidationError(
          `No pending payment submission for order ${order.orderCode}`,
          'Tidak ada bukti pembayaran tertunda untuk disetujui pada pesanan ini.',
        );
      }

      const nowUtc = new Date().toISOString();
      const submission = this.paymentRepo.markSubmissionApproved({
        submissionId: pendingSubmission.id,
        reviewedBy: actor.userId,
        reviewedAt: nowUtc,
      });

      assertOrderStatusTransition(order.status, 'PAID');
      let currentOrder = this.orderRepo.updateStatus({
        orderId: order.id,
        fromStatus: order.status,
        toStatus: 'PAID',
        actorId: actor.userId,
        reason: 'Pembayaran diverifikasi manual oleh staff',
        nowUtc,
      });

      this.auditService.record({
        actorId: actor.userId,
        action: 'PAYMENT_APPROVED',
        entityType: 'order',
        entityId: currentOrder.orderCode,
        metadata: {
          orderId: currentOrder.id,
          submissionId: submission.id,
          totalPrice: currentOrder.totalPrice,
          deliveryMode: currentOrder.deliveryMode,
        },
        createdAt: nowUtc,
      });

      if (currentOrder.deliveryMode === 'MANUAL') {
        assertOrderStatusTransition(currentOrder.status, 'PROCESSING');
        currentOrder = this.orderRepo.updateStatus({
          orderId: currentOrder.id,
          fromStatus: currentOrder.status,
          toStatus: 'PROCESSING',
          actorId: actor.userId,
          reason: 'Menunggu pengiriman manual oleh staff',
          nowUtc,
        });

        return {
          order: currentOrder,
          submission,
          delivery: { kind: 'MANUAL_PROCESSING' },
        };
      }

      // AUTO delivery path: allocate unique inventory units atomically.
      if (currentOrder.productId === null) {
        throw new ValidationError(
          `Order ${currentOrder.orderCode} missing productId for AUTO delivery`,
          'Data produk pada pesanan tidak ditemukan untuk pengiriman otomatis.',
        );
      }

      const allocatedItems = this.inventoryRepo.allocateAvailableItems({
        productId: currentOrder.productId,
        variantId: currentOrder.variantId,
        orderId: currentOrder.id,
        quantity: currentOrder.quantity,
      });

      if (!allocatedItems) {
        assertOrderStatusTransition(currentOrder.status, 'PAID_NEEDS_STOCK');
        currentOrder = this.orderRepo.updateStatus({
          orderId: currentOrder.id,
          fromStatus: currentOrder.status,
          toStatus: 'PAID_NEEDS_STOCK',
          actorId: 'SYSTEM',
          reason: 'Stok digital habis saat pembayaran disetujui — menunggu restok staff',
          nowUtc,
        });

        this.auditService.record({
          actorId: actor.userId,
          action: 'ORDER_PAID_NEEDS_STOCK',
          entityType: 'order',
          entityId: currentOrder.orderCode,
          metadata: {
            orderId: currentOrder.id,
            productId: currentOrder.productId,
            variantId: currentOrder.variantId,
            requiredQuantity: currentOrder.quantity,
          },
          createdAt: nowUtc,
        });

        return {
          order: currentOrder,
          submission,
          delivery: { kind: 'AUTO_NEEDS_STOCK' },
        };
      }

      // Decrypt payloads ONLY after payment approval, inside the atomic transaction.
      const deliveredPayloads = allocatedItems.map((item) =>
        this.inventoryCipher.decrypt(item.encryptedPayload),
      );
      const itemIds = allocatedItems.map((item) => item.id);

      this.inventoryRepo.markItemsDelivered({
        itemIds,
        orderId: currentOrder.id,
        deliveredAt: nowUtc,
      });

      for (const itemId of itemIds) {
        this.deliveryRepo.create({
          orderId: currentOrder.id,
          deliveryMode: 'AUTO',
          deliveredBy: actor.userId,
          inventoryItemId: itemId,
          deliveryReference: null,
          note: 'Pengiriman otomatis setelah pembayaran disetujui staff',
          deliveredAt: nowUtc,
        });
      }

      assertOrderStatusTransition(currentOrder.status, 'DELIVERED');
      currentOrder = this.orderRepo.updateStatus({
        orderId: currentOrder.id,
        fromStatus: currentOrder.status,
        toStatus: 'DELIVERED',
        actorId: actor.userId,
        reason: 'Item digital dialokasikan dan dikirim otomatis',
        nowUtc,
      });

      this.auditService.record({
        actorId: actor.userId,
        action: 'AUTO_DELIVERY_EXECUTED',
        entityType: 'order',
        entityId: currentOrder.orderCode,
        metadata: {
          orderId: currentOrder.id,
          inventoryItemIds: itemIds,
          quantity: itemIds.length,
        },
        createdAt: nowUtc,
      });

      return {
        order: currentOrder,
        submission,
        delivery: {
          kind: 'AUTO_DELIVERED',
          deliveredPayloads,
          inventoryItemIds: itemIds,
        },
      };
    });
  }

  private assertOrderAcceptsPayment(order: OrderRecord, actorId: string): void {
    if (order.status !== 'PENDING_PAYMENT' && order.status !== 'PAYMENT_REJECTED') {
      throw new ValidationError(
        `Order ${order.orderCode} in status ${order.status} does not accept payment`,
        `Pesanan \`${order.orderCode}\` tidak dapat menerima bukti pembayaran pada status saat ini.`,
      );
    }

    const nowUtc = new Date().toISOString();
    if (order.expiresAt <= nowUtc) {
      assertOrderStatusTransition(order.status, 'EXPIRED');
      this.orderRepo.updateStatus({
        orderId: order.id,
        fromStatus: order.status,
        toStatus: 'EXPIRED',
        actorId,
        reason: 'Batas waktu pembayaran telah berakhir',
        nowUtc,
      });
      throw new ValidationError(
        `Order ${order.orderCode} expired at ${order.expiresAt}`,
        `Batas waktu pembayaran untuk pesanan \`${order.orderCode}\` telah berakhir. Silakan buat pesanan baru di \`/shop\`.`,
      );
    }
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
