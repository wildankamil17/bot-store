import type { DatabaseSync } from 'node:sqlite';
import { withTransaction } from '../database/connection.js';
import type { DeliveryRepository } from '../repositories/delivery-repository.js';
import type {
  GuildSettings,
  GuildSettingsRepository,
} from '../repositories/guild-settings-repository.js';
import type { OrderRecord, OrderRepository } from '../repositories/order-repository.js';
import type { VouchRecord, VouchRepository } from '../repositories/vouch-repository.js';
import {
  AuthorizationError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../utils/errors.js';
import type { AuditService } from './audit-service.js';
import type { ActorContext, PermissionService } from './permission-service.js';

export interface SubmitVouchInput {
  orderId: number;
  rating: number;
  comment: string;
}

export interface SubmitVouchByCodeInput {
  orderCode: string;
  rating: number;
  comment: string;
}

export interface VouchSubmissionResult {
  vouch: VouchRecord;
  order: OrderRecord;
  settings: GuildSettings | null;
}

export class VouchService {
  private readonly db: DatabaseSync;
  private readonly vouchRepo: VouchRepository;
  private readonly orderRepo: OrderRepository;
  private readonly deliveryRepo: DeliveryRepository;
  private readonly settingsRepo: GuildSettingsRepository;
  private readonly permissionService: PermissionService;
  private readonly auditService: AuditService;

  public constructor(params: {
    db: DatabaseSync;
    vouchRepo: VouchRepository;
    orderRepo: OrderRepository;
    deliveryRepo: DeliveryRepository;
    settingsRepo: GuildSettingsRepository;
    permissionService: PermissionService;
    auditService: AuditService;
  }) {
    this.db = params.db;
    this.vouchRepo = params.vouchRepo;
    this.orderRepo = params.orderRepo;
    this.deliveryRepo = params.deliveryRepo;
    this.settingsRepo = params.settingsRepo;
    this.permissionService = params.permissionService;
    this.auditService = params.auditService;
  }

  /**
   * Validates vouch eligibility. Supports BOTH guild interactions and DM interactions
   * (where actor.guildId is null) by resolving the authoritative guildId from the order.
   */
  public validateVouchEligibility(
    actor: ActorContext,
    orderId: number,
  ): { order: OrderRecord; settings: GuildSettings | null } {
    const order = this.orderRepo.findById(orderId);
    if (!order) {
      throw new NotFoundError(
        `Order ${orderId} not found for vouch`,
        'Pesanan tidak ditemukan di database TOKO ACIL.',
      );
    }

    this.permissionService.assertAllowedGuild(order.guildId);
    if (actor.guildId !== null && actor.guildId !== order.guildId) {
      throw new AuthorizationError(
        `Guild mismatch on vouch for order ${orderId}`,
        'Pesanan tersebut bukan milik server Discord ini.',
      );
    }

    if (actor.userId !== order.customerDiscordId) {
      throw new AuthorizationError(
        `User ${actor.userId} attempted to vouch order ${orderId} owned by ${order.customerDiscordId}`,
        'Hanya pembeli asli pesanan ini yang dapat memberikan vouch/rating.',
      );
    }

    if (order.status !== 'DELIVERED' && order.status !== 'COMPLETED') {
      throw new ValidationError(
        `Order ${order.orderCode} status ${order.status} is not eligible for vouch`,
        'Vouch/rating hanya dapat diberikan setelah pesanan berstatus **Terkirim** atau **Selesai**.',
      );
    }

    const existing = this.vouchRepo.findByOrderId(order.id);
    if (existing) {
      throw new ConflictError(
        `Vouch already exists for order ${order.orderCode}`,
        `Anda sudah memberikan vouch (**Review #${String(existing.reviewNumber).padStart(4, '0')}**) untuk pesanan \`${order.orderCode}\`. Terima kasih!`,
      );
    }

    const settings = this.settingsRepo.findByGuildId(order.guildId);
    return { order, settings };
  }

  public submitVouch(actor: ActorContext, input: SubmitVouchInput): VouchSubmissionResult {
    const { order, settings } = this.validateVouchEligibility(actor, input.orderId);

    if (!Number.isInteger(input.rating) || input.rating < 1 || input.rating > 5) {
      throw new ValidationError(
        `Invalid vouch rating: ${input.rating}`,
        'Rating harus berupa angka bulat antara **1** hingga **5**.',
      );
    }

    const comment = input.comment.trim();
    if (comment.length < 3 || comment.length > 500) {
      throw new ValidationError(
        `Invalid vouch comment length: ${comment.length}`,
        'Ulasan/komentar harus berisi antara **3** hingga **500** karakter.',
      );
    }

    const deliveries = this.deliveryRepo.listByOrderId(order.id);
    const manualDelivery = deliveries.find((d) => d.deliveryMode === 'MANUAL');
    const firstDelivery = manualDelivery ?? deliveries[0] ?? null;
    const staffDiscordId =
      firstDelivery && /^\d{17,20}$/.test(firstDelivery.deliveredBy)
        ? firstDelivery.deliveredBy
        : null;

    const productLabel = order.variantSnapshot
      ? `${order.productSnapshot} — ${order.variantSnapshot}`
      : order.productSnapshot;

    const vouch = withTransaction(this.db, () => {
      const reviewNumber = this.vouchRepo.getNextReviewNumber(order.guildId);
      const created = this.vouchRepo.create({
        reviewNumber,
        guildId: order.guildId,
        orderId: order.id,
        customerDiscordId: order.customerDiscordId,
        staffDiscordId,
        productSnapshot: productLabel,
        amountIdr: order.totalPrice,
        rating: input.rating,
        comment,
      });

      this.auditService.record({
        actorId: actor.userId,
        action: 'VOUCH_CREATED',
        entityType: 'vouch',
        entityId: String(created.id),
        metadata: {
          reviewNumber: created.reviewNumber,
          orderId: order.id,
          orderCode: order.orderCode,
          rating: created.rating,
          amountIdr: created.amountIdr,
          viaDm: actor.guildId === null,
        },
      });

      return created;
    });

    return { vouch, order, settings };
  }

  public submitVouchByOrderCode(
    actor: ActorContext,
    input: SubmitVouchByCodeInput,
  ): VouchSubmissionResult {
    const order = this.orderRepo.findByOrderCode(input.orderCode);
    if (!order) {
      throw new NotFoundError(
        `Order ${input.orderCode} not found for vouch`,
        `Pesanan dengan kode \`${input.orderCode.trim()}\` tidak ditemukan.`,
      );
    }

    return this.submitVouch(actor, {
      orderId: order.id,
      rating: input.rating,
      comment: input.comment,
    });
  }

  public markVouchPublished(vouchId: number, channelId: string, messageId: string): VouchRecord {
    return this.vouchRepo.attachPublishedMessage(vouchId, channelId, messageId);
  }

  public tryClaimAutoVouchPrompt(orderId: number): boolean {
    const existingVouch = this.vouchRepo.findByOrderId(orderId);
    if (existingVouch) {
      return false;
    }
    return this.orderRepo.markVouchPromptSent(orderId);
  }

  public listRecentVouches(actor: ActorContext, limit = 10): VouchRecord[] {
    this.permissionService.assertAllowedGuild(actor.guildId);
    return this.vouchRepo.listRecent(actor.guildId as string, limit);
  }

  public getGuildStats(guildId: string): { totalCount: number; averageRating: number } {
    return this.vouchRepo.getGuildStats(guildId);
  }
}
