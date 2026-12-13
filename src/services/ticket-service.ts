import type { DatabaseSync } from 'node:sqlite';
import { withTransaction } from '../database/connection.js';
import type { GuildSettingsRepository } from '../repositories/guild-settings-repository.js';
import type { OrderRecord, OrderRepository } from '../repositories/order-repository.js';
import type { TicketRecord, TicketRepository } from '../repositories/ticket-repository.js';
import {
  AppError,
  AuthorizationError,
  ConfigurationError,
  NotFoundError,
} from '../utils/errors.js';
import type { AuditService } from './audit-service.js';
import type { ActorContext, PermissionService } from './permission-service.js';

export interface CreateTicketChannelParams {
  guildId: string;
  categoryId: string;
  channelName: string;
  customerDiscordId: string;
  staffRoleId: string;
  adminRoleId: string;
  includeStaffRole: boolean;
  order: OrderRecord;
  brandColorHex: string | null;
}

export interface LockTicketChannelParams {
  guildId: string;
  orderId: number;
  channelId: string;
  customerDiscordId: string;
  orderCode: string;
  closedByDiscordId: string;
}

export interface TicketChannelAdapter {
  createPrivateTicketChannel(params: CreateTicketChannelParams): Promise<{ channelId: string }>;
  lockTicketChannel(params: LockTicketChannelParams): Promise<void>;
}

export interface EnsureTicketResult {
  order: OrderRecord;
  ticket: TicketRecord;
  created: boolean;
}

export function buildTicketChannelName(orderCode: string): string {
  const sanitized = orderCode
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 95)
    .replace(/-+$/g, '');
  return sanitized || 'order-ticket';
}

export class TicketService {
  private readonly db: DatabaseSync;
  private readonly orderRepo: OrderRepository;
  private readonly ticketRepo: TicketRepository;
  private readonly settingsRepo: GuildSettingsRepository;
  private readonly permissionService: PermissionService;
  private readonly auditService: AuditService;

  public constructor(params: {
    db: DatabaseSync;
    orderRepo: OrderRepository;
    ticketRepo: TicketRepository;
    settingsRepo: GuildSettingsRepository;
    permissionService: PermissionService;
    auditService: AuditService;
  }) {
    this.db = params.db;
    this.orderRepo = params.orderRepo;
    this.ticketRepo = params.ticketRepo;
    this.settingsRepo = params.settingsRepo;
    this.permissionService = params.permissionService;
    this.auditService = params.auditService;
  }

  public async ensureTicketForOrder(
    actor: ActorContext,
    orderId: number,
    adapter: TicketChannelAdapter,
  ): Promise<EnsureTicketResult> {
    this.permissionService.assertAllowedGuild(actor.guildId);
    const guildId = actor.guildId as string;

    const order = this.orderRepo.findById(orderId);
    if (!order || order.guildId !== guildId) {
      throw new NotFoundError(
        `Order ${orderId} not found`,
        'Pesanan tidak ditemukan untuk pembuatan ticket.',
      );
    }

    const settings = this.settingsRepo.findByGuildId(guildId);
    const canManage =
      order.deliveryMode === 'AUTO'
        ? this.permissionService.hasAccess(actor, 'ADMIN', settings)
        : this.permissionService.hasAccess(actor, 'STAFF', settings);
    if (order.customerDiscordId !== actor.userId && !canManage) {
      throw new AuthorizationError(
        `Actor ${actor.userId} cannot access ticket for order ${order.orderCode}`,
        'Anda tidak memiliki izin untuk mengakses ticket pesanan milik pelanggan lain.',
      );
    }

    const existingTicket = this.ticketRepo.findByOrderId(order.id);
    if (existingTicket && existingTicket.status === 'OPEN' && existingTicket.channelId) {
      return { order, ticket: existingTicket, created: false };
    }

    if (!settings || !settings.ticketCategoryId || !settings.staffRoleId || !settings.adminRoleId) {
      this.recordTicketFailure(order, actor.userId, 'Guild setup incomplete for ticket creation');
      throw new ConfigurationError(
        `Guild ${guildId} missing ticket configuration`,
        `Pesanan \`${order.orderCode}\` sudah tersimpan, tetapi kategori ticket/role belum diatur di file \`.env\`. Hubungi admin TOKO ACIL lalu gunakan \`/order retry-ticket ${order.orderCode}\`.`,
      );
    }

    const channelName = buildTicketChannelName(order.orderCode);
    try {
      const { channelId } = await adapter.createPrivateTicketChannel({
        guildId,
        categoryId: settings.ticketCategoryId,
        channelName,
        customerDiscordId: order.customerDiscordId,
        staffRoleId: settings.staffRoleId,
        adminRoleId: settings.adminRoleId,
        includeStaffRole: order.deliveryMode !== 'AUTO',
        order,
        brandColorHex: settings.brandColorHex,
      });

      const saved = withTransaction(this.db, () => {
        const ticket = this.ticketRepo.upsertTicket({
          orderId: order.id,
          channelId,
          status: 'OPEN',
        });
        const updatedOrder = this.orderRepo.updateTicketInfo({
          orderId: order.id,
          ticketChannelId: channelId,
          ticketStatus: 'OPEN',
        });
        this.auditService.record({
          actorId: actor.userId,
          action: 'TICKET_CREATED',
          entityType: 'ticket',
          entityId: order.orderCode,
          metadata: {
            orderId: order.id,
            ticketId: ticket.id,
            channelId,
          },
        });
        return { order: updatedOrder, ticket };
      });

      return { ...saved, created: true };
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Unknown Discord API error';
      this.recordTicketFailure(order, actor.userId, reason);
      throw new AppError(
        'TICKET_CREATION_FAILED',
        `Failed to create ticket channel for ${order.orderCode}: ${reason}`,
        `Pesanan \`${order.orderCode}\` **sudah tercatat aman**, tetapi channel ticket gagal dibuat sementara. Klik tombol **Coba Buat Ticket Lagi** atau jalankan \`/order retry-ticket kode_order:${order.orderCode}\`.`,
      );
    }
  }

  public async closeTicket(
    actor: ActorContext,
    orderId: number,
    adapter: TicketChannelAdapter,
  ): Promise<{ order: OrderRecord; ticket: TicketRecord }> {
    this.permissionService.assertAllowedGuild(actor.guildId);
    const guildId = actor.guildId as string;
    const settings = this.settingsRepo.findByGuildId(guildId);

    this.permissionService.assertAccess(actor, 'STAFF', settings);

    const order = this.orderRepo.findById(orderId);
    if (!order || order.guildId !== guildId) {
      throw new NotFoundError(
        `Order ${orderId} not found`,
        'Pesanan untuk ticket ini tidak ditemukan.',
      );
    }

    const ticket = this.ticketRepo.findByOrderId(order.id);
    if (!ticket) {
      throw new NotFoundError(
        `Ticket for order ${order.orderCode} not found`,
        'Data ticket untuk pesanan ini tidak ditemukan.',
      );
    }

    if (
      order.deliveryMode === 'AUTO' &&
      !this.permissionService.hasAccess(actor, 'ADMIN', settings)
    ) {
      throw new AuthorizationError(
        `Actor ${actor.userId} (non-ADMIN) cannot close AUTO order ticket ${order.orderCode}`,
        'Ticket produk kode otomatis (`AUTO`) hanya dapat ditutup oleh **Admin / Owner TOKO ACIL**.',
      );
    }

    if (ticket.status === 'CLOSED') {
      return { order, ticket };
    }

    if (ticket.channelId) {
      await adapter.lockTicketChannel({
        guildId,
        orderId: order.id,
        channelId: ticket.channelId,
        customerDiscordId: order.customerDiscordId,
        orderCode: order.orderCode,
        closedByDiscordId: actor.userId,
      });
    }

    return withTransaction(this.db, () => {
      const closedTicket = this.ticketRepo.markClosed({
        orderId: order.id,
        closedBy: actor.userId,
      });
      const updatedOrder = this.orderRepo.updateTicketInfo({
        orderId: order.id,
        ticketChannelId: closedTicket.channelId,
        ticketStatus: 'CLOSED',
      });
      this.auditService.record({
        actorId: actor.userId,
        action: 'TICKET_CLOSED',
        entityType: 'ticket',
        entityId: order.orderCode,
        metadata: {
          orderId: order.id,
          ticketId: closedTicket.id,
          channelId: closedTicket.channelId,
        },
      });
      return { order: updatedOrder, ticket: closedTicket };
    });
  }

  public authorizeAndAuditTicketChannelDelete(
    actor: ActorContext,
    orderId: number,
  ): { order: OrderRecord; ticket: TicketRecord; logChannelId: string | null } {
    this.permissionService.assertAllowedGuild(actor.guildId);
    const guildId = actor.guildId as string;
    const settings = this.settingsRepo.findByGuildId(guildId);
    this.permissionService.assertAccess(actor, 'STAFF', settings);

    const order = this.orderRepo.findById(orderId);
    if (!order || order.guildId !== guildId) {
      throw new NotFoundError(
        `Order ${orderId} not found`,
        'Pesanan untuk ticket ini tidak ditemukan.',
      );
    }

    const ticket = this.ticketRepo.findByOrderId(order.id);
    if (!ticket || !ticket.channelId) {
      throw new NotFoundError(
        `Ticket channel for order ${order.orderCode} not found`,
        'Channel ticket untuk pesanan ini tidak ditemukan.',
      );
    }

    if (
      order.deliveryMode === 'AUTO' &&
      !this.permissionService.hasAccess(actor, 'ADMIN', settings)
    ) {
      throw new AuthorizationError(
        `Actor ${actor.userId} (non-ADMIN) cannot delete AUTO order ticket ${order.orderCode}`,
        'Channel ticket produk kode otomatis (`AUTO`) hanya dapat dihapus oleh **Admin / Owner TOKO ACIL**.',
      );
    }

    withTransaction(this.db, () => {
      if (ticket.status !== 'CLOSED') {
        this.ticketRepo.markClosed({ orderId: order.id, closedBy: actor.userId });
        this.orderRepo.updateTicketInfo({
          orderId: order.id,
          ticketChannelId: ticket.channelId,
          ticketStatus: 'CLOSED',
        });
      }
      this.auditService.record({
        actorId: actor.userId,
        action: 'TICKET_CHANNEL_DELETED',
        entityType: 'ticket',
        entityId: order.orderCode,
        metadata: {
          orderId: order.id,
          ticketId: ticket.id,
          channelId: ticket.channelId,
        },
      });
    });

    return {
      order,
      ticket,
      logChannelId: settings?.logChannelId ?? null,
    };
  }

  private recordTicketFailure(order: OrderRecord, actorId: string, reason: string): void {
    withTransaction(this.db, () => {
      this.ticketRepo.upsertTicket({
        orderId: order.id,
        channelId: null,
        status: 'CREATION_FAILED',
      });
      this.orderRepo.updateTicketInfo({
        orderId: order.id,
        ticketChannelId: null,
        ticketStatus: 'TICKET_CREATION_FAILED',
      });
      this.auditService.record({
        actorId,
        action: 'TICKET_CREATION_FAILED',
        entityType: 'ticket',
        entityId: order.orderCode,
        metadata: {
          orderId: order.id,
          reason: reason.slice(0, 300),
        },
      });
    });
  }
}
