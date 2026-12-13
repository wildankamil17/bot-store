import type { DatabaseSync } from 'node:sqlite';
import { withTransaction } from '../database/connection.js';
import { slugifyTicketSegment } from '../modules/orders/order-state-machine.js';
import type { GuildSettingsRepository } from '../repositories/guild-settings-repository.js';
import type {
  SupportTicketRecord,
  SupportTicketRepository,
} from '../repositories/support-ticket-repository.js';
import { AppError, AuthorizationError, NotFoundError, ValidationError } from '../utils/errors.js';
import type { AuditService } from './audit-service.js';
import type { ActorContext, PermissionService } from './permission-service.js';

export interface CreateSupportChannelParams {
  guildId: string;
  categoryId: string;
  channelName: string;
  ticketCode: string;
  topic: string;
  customerDiscordId: string;
  staffRoleId: string;
  adminRoleId: string;
  brandColorHex: string | null;
}

export interface CloseSupportChannelParams {
  guildId: string;
  supportTicketId: number;
  channelId: string;
  ticketCode: string;
  customerDiscordId: string;
  closedByDiscordId: string;
}

export interface SupportTicketChannelAdapter {
  createSupportChannel(params: CreateSupportChannelParams): Promise<{ channelId: string }>;
  postCloseControls(
    guildId: string,
    channelId: string,
    supportTicketId: number,
    ticketCode: string,
    customerDiscordId: string,
    staffRoleId: string,
    topic: string,
    brandColorHex: string | null,
  ): Promise<void>;
  lockSupportChannel(params: CloseSupportChannelParams): Promise<void>;
}

function formatSupportTicketCode(
  customerUsername: string | null | undefined,
  duplicateSuffix?: number,
): string {
  const userSlug = slugifyTicketSegment(customerUsername ?? '', 12, 'user');
  if (duplicateSuffix !== undefined && duplicateSuffix >= 2) {
    return `sup-${userSlug}-${duplicateSuffix}`;
  }
  return `sup-${userSlug}`;
}

export class SupportTicketService {
  private readonly db: DatabaseSync;
  private readonly supportRepo: SupportTicketRepository;
  private readonly settingsRepo: GuildSettingsRepository;
  private readonly permissionService: PermissionService;
  private readonly auditService: AuditService;

  public constructor(params: {
    db: DatabaseSync;
    supportRepo: SupportTicketRepository;
    settingsRepo: GuildSettingsRepository;
    permissionService: PermissionService;
    auditService: AuditService;
  }) {
    this.db = params.db;
    this.supportRepo = params.supportRepo;
    this.settingsRepo = params.settingsRepo;
    this.permissionService = params.permissionService;
    this.auditService = params.auditService;
  }

  /**
   * Checks guild/config readiness and returns an existing open support ticket for the customer (if any).
   * Safe to call synchronously before opening the pre-ticket modal.
   */
  public findOpenSupportTicketForCustomer(actor: ActorContext): SupportTicketRecord | null {
    this.permissionService.assertAllowedGuild(actor.guildId);
    const guildId = actor.guildId as string;

    const settings = this.settingsRepo.findByGuildId(guildId);
    const categoryId = settings?.supportCategoryId ?? settings?.ticketCategoryId ?? null;
    if (!settings || !categoryId || !settings.staffRoleId || !settings.adminRoleId) {
      throw new ValidationError(
        'Store support category or roles not configured',
        'Kategori ticket support atau role staff belum diatur. Lengkapi `TICKET_CATEGORY_ID`, `STAFF_ROLE_ID`, dan `ADMIN_ROLE_ID` di file `.env` lalu restart bot.',
      );
    }

    return this.supportRepo.findOpenByCustomer(guildId, actor.userId);
  }

  public async openSupportTicket(
    actor: ActorContext,
    rawTopic: string | undefined,
    adapter: SupportTicketChannelAdapter,
  ): Promise<{ ticket: SupportTicketRecord; created: boolean }> {
    this.permissionService.assertAllowedGuild(actor.guildId);
    const guildId = actor.guildId as string;

    const settings = this.settingsRepo.findByGuildId(guildId);
    const categoryId = settings?.supportCategoryId ?? settings?.ticketCategoryId ?? null;
    if (!settings || !categoryId || !settings.staffRoleId || !settings.adminRoleId) {
      throw new ValidationError(
        'Store support category or roles not configured',
        'Kategori ticket support atau role staff belum diatur. Lengkapi `TICKET_CATEGORY_ID`, `STAFF_ROLE_ID`, dan `ADMIN_ROLE_ID` di file `.env` lalu restart bot.',
      );
    }

    const existingOpen = this.supportRepo.findOpenByCustomer(guildId, actor.userId);
    if (existingOpen) {
      return { ticket: existingOpen, created: false };
    }

    const topic = (rawTopic?.trim() || 'Bantuan Umum & Pertanyaan Pelanggan').slice(0, 200);
    let ticketCode = formatSupportTicketCode(actor.username);
    let duplicateSuffix = 2;
    while (this.supportRepo.findByTicketCode(ticketCode)) {
      ticketCode = formatSupportTicketCode(actor.username, duplicateSuffix);
      duplicateSuffix += 1;
    }
    const channelName = ticketCode;

    let createdChannelId: string;
    try {
      const createdChannel = await adapter.createSupportChannel({
        guildId,
        categoryId,
        channelName,
        ticketCode,
        topic,
        customerDiscordId: actor.userId,
        staffRoleId: settings.staffRoleId,
        adminRoleId: settings.adminRoleId,
        brandColorHex: settings.brandColorHex,
      });
      createdChannelId = createdChannel.channelId;
    } catch (error) {
      throw new AppError(
        'SUPPORT_TICKET_CREATION_FAILED',
        error instanceof Error ? error.message : 'Failed to create support channel',
        'Channel ticket support gagal dibuat sementara. Pastikan bot memiliki izin `ManageChannels` dan `ManageRoles`, lalu coba lagi.',
      );
    }

    const saved = withTransaction(this.db, () => {
      const ticket = this.supportRepo.create({
        ticketCode,
        guildId,
        customerDiscordId: actor.userId,
        channelId: createdChannelId,
        topic,
      });

      this.auditService.record({
        actorId: actor.userId,
        action: 'SUPPORT_TICKET_OPENED',
        entityType: 'support_ticket',
        entityId: String(ticket.id),
        metadata: {
          ticketCode: ticket.ticketCode,
          channelId: ticket.channelId,
          topic: ticket.topic,
        },
      });

      return ticket;
    });

    await adapter.postCloseControls(
      guildId,
      createdChannelId,
      saved.id,
      saved.ticketCode,
      saved.customerDiscordId,
      settings.staffRoleId,
      saved.topic,
      settings.brandColorHex,
    );

    return { ticket: saved, created: true };
  }

  public async closeSupportTicket(
    actor: ActorContext,
    supportTicketId: number,
    adapter: SupportTicketChannelAdapter,
  ): Promise<SupportTicketRecord> {
    this.permissionService.assertAllowedGuild(actor.guildId);
    const guildId = actor.guildId as string;
    const settings = this.settingsRepo.findByGuildId(guildId);

    const ticket = this.supportRepo.findById(supportTicketId);
    if (!ticket || ticket.guildId !== guildId) {
      throw new NotFoundError(
        `Support ticket ${supportTicketId} not found`,
        'Ticket support tidak ditemukan.',
      );
    }

    const isOwnerOfTicket = ticket.customerDiscordId === actor.userId;
    const isStaff = this.permissionService.hasAccess(actor, 'STAFF', settings);
    if (!isOwnerOfTicket && !isStaff) {
      throw new AuthorizationError(
        `User ${actor.userId} cannot close support ticket ${supportTicketId}`,
        'Hanya pembuat ticket atau Staff/Admin TOKO ACIL yang dapat menutup ticket support ini.',
      );
    }

    if (ticket.status === 'CLOSED') {
      return ticket;
    }

    await adapter.lockSupportChannel({
      guildId: ticket.guildId,
      supportTicketId: ticket.id,
      channelId: ticket.channelId,
      ticketCode: ticket.ticketCode,
      customerDiscordId: ticket.customerDiscordId,
      closedByDiscordId: actor.userId,
    });

    return withTransaction(this.db, () => {
      const closed = this.supportRepo.markClosed(ticket.id, actor.userId);
      this.auditService.record({
        actorId: actor.userId,
        action: 'SUPPORT_TICKET_CLOSED',
        entityType: 'support_ticket',
        entityId: String(closed.id),
        metadata: {
          ticketCode: closed.ticketCode,
          channelId: closed.channelId,
        },
      });
      return closed;
    });
  }

  public authorizeAndAuditSupportChannelDelete(
    actor: ActorContext,
    supportTicketId: number,
  ): { ticket: SupportTicketRecord; logChannelId: string | null } {
    this.permissionService.assertAllowedGuild(actor.guildId);
    const guildId = actor.guildId as string;
    const settings = this.settingsRepo.findByGuildId(guildId);
    this.permissionService.assertAccess(actor, 'STAFF', settings);

    const ticket = this.supportRepo.findById(supportTicketId);
    if (!ticket || ticket.guildId !== guildId) {
      throw new NotFoundError(
        `Support ticket ${supportTicketId} not found`,
        'Ticket support tidak ditemukan.',
      );
    }

    withTransaction(this.db, () => {
      if (ticket.status !== 'CLOSED') {
        this.supportRepo.markClosed(ticket.id, actor.userId);
      }
      this.auditService.record({
        actorId: actor.userId,
        action: 'SUPPORT_CHANNEL_DELETED',
        entityType: 'support_ticket',
        entityId: String(ticket.id),
        metadata: {
          ticketCode: ticket.ticketCode,
          channelId: ticket.channelId,
        },
      });
    });

    return {
      ticket,
      logChannelId: settings?.logChannelId ?? null,
    };
  }
}
