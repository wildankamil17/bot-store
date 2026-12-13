import { ChannelType, type Client, type TextChannel } from 'discord.js';
import type { Logger } from 'pino';
import type { GuildSettingsRepository } from '../../repositories/guild-settings-repository.js';
import type { OrderRepository } from '../../repositories/order-repository.js';
import type { TicketRepository } from '../../repositories/ticket-repository.js';
import type { AuditService } from '../../services/audit-service.js';
import type { OrderService } from '../../services/order-service.js';
import { createStoreEmbed } from '../../ui/embeds/base-embed.js';
import { STORE_BRAND, formatIdr, formatWib } from '../../utils/format.js';
import { GUILD_EMOJIS } from '../../utils/guild-emojis.js';
import type { StorefrontPanelRefresher } from '../panels/panel-refresher.js';
import { archiveAndDeleteTicketChannel } from '../tickets/ticket-channel-cleanup.js';
import { getOrderStatusLabel } from './order-state-machine.js';

export const DEFAULT_EXPIRY_SWEEP_INTERVAL_MS = 60 * 1000;
export const DEFAULT_PAYMENT_REMINDER_MINUTES = 10;
export const DEFAULT_TICKET_AUTO_CLEANUP_HOURS = 6;
const MAX_REMINDED_TRACK = 1000;

export class OrderExpirySweeper {
  private readonly client: Client;
  private readonly logger: Logger;
  private readonly orderService: OrderService;
  private readonly orderRepo?: OrderRepository;
  private readonly ticketRepo?: TicketRepository;
  private readonly settingsRepo?: GuildSettingsRepository;
  private readonly auditService?: AuditService;
  private readonly panelRefresher?: StorefrontPanelRefresher;
  private readonly guildId: string;
  private readonly intervalMs: number;
  private readonly reminderBeforeMinutes: number;
  private readonly ticketAutoCleanupHours: number;
  private readonly remindedOrderIds = new Set<number>();
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  public constructor(params: {
    client: Client;
    logger: Logger;
    orderService: OrderService;
    orderRepo?: OrderRepository;
    ticketRepo?: TicketRepository;
    settingsRepo?: GuildSettingsRepository;
    auditService?: AuditService;
    panelRefresher?: StorefrontPanelRefresher;
    guildId: string;
    intervalMs?: number;
    reminderBeforeMinutes?: number;
    ticketAutoCleanupHours?: number;
  }) {
    this.client = params.client;
    this.logger = params.logger;
    this.orderService = params.orderService;
    this.orderRepo = params.orderRepo;
    this.ticketRepo = params.ticketRepo;
    this.settingsRepo = params.settingsRepo;
    this.auditService = params.auditService;
    this.panelRefresher = params.panelRefresher;
    this.guildId = params.guildId;
    this.intervalMs = params.intervalMs ?? DEFAULT_EXPIRY_SWEEP_INTERVAL_MS;
    this.reminderBeforeMinutes = params.reminderBeforeMinutes ?? DEFAULT_PAYMENT_REMINDER_MINUTES;
    this.ticketAutoCleanupHours =
      params.ticketAutoCleanupHours ?? DEFAULT_TICKET_AUTO_CLEANUP_HOURS;
  }

  public start(): void {
    if (this.timer) {
      return;
    }

    this.timer = setInterval(() => {
      void this.sweepOnce().catch((error: unknown) => {
        this.logger.warn({ err: error }, 'Order expiry sweep failed');
      });
    }, this.intervalMs);
    this.timer.unref();
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public async sweepOnce(nowUtc?: string): Promise<number> {
    if (this.running) {
      return 0;
    }
    this.running = true;

    try {
      const nowDate = nowUtc ? new Date(nowUtc) : new Date();
      const nowIso = nowDate.toISOString();

      // 1. Send polite payment reminders for unpaid orders expiring within reminderBeforeMinutes
      await this.sendPaymentReminders(nowDate, nowIso);

      // 2. Expire overdue unpaid orders
      const expiredOrders = this.orderService.expireOverdueOrders(this.guildId, nowIso);
      if (expiredOrders.length > 0) {
        for (const order of expiredOrders) {
          this.remindedOrderIds.delete(order.id);
          if (!order.ticketChannelId) {
            continue;
          }
          try {
            const fetched = await this.client.channels.fetch(order.ticketChannelId);
            if (!fetched || fetched.type !== ChannelType.GuildText) {
              continue;
            }
            await (fetched as TextChannel).send({
              content: `<@${order.customerDiscordId}>`,
              embeds: [
                createStoreEmbed({
                  title: `Pesanan ${order.orderCode} Kedaluwarsa`,
                  description: [
                    `${GUILD_EMOJIS.timer.tag} Batas waktu pembayaran untuk pesanan ini telah habis sehingga status otomatis diubah menjadi **Kedaluwarsa**.`,
                    '',
                    `${GUILD_EMOJIS.cart.tag} Jika Anda masih ingin membeli **${order.productSnapshot}**, silakan buat pesanan baru dari panel Order **${STORE_BRAND.name}**.`,
                  ].join('\n'),
                }),
              ],
            });
          } catch (error) {
            this.logger.warn(
              { err: error, orderCode: order.orderCode, channelId: order.ticketChannelId },
              'Failed to send expiration notice to ticket channel',
            );
          }
        }

        if (this.panelRefresher) {
          await this.panelRefresher.refresh(this.guildId, ['ORDER', 'PRICELIST']).catch((error) => {
            this.logger.warn({ err: error }, 'Failed to refresh panels after order expiry sweep');
          });
        }

        this.logger.info(
          { expiredCount: expiredOrders.length },
          'Auto-expired overdue unpaid orders',
        );
      }

      // 3. Auto-archive & delete finished (COMPLETED / CANCELLED / EXPIRED) ticket channels after grace period
      await this.autoCleanupFinishedTickets(nowDate);

      return expiredOrders.length;
    } finally {
      this.running = false;
    }
  }

  private rememberRemindedOrder(orderId: number): void {
    if (this.remindedOrderIds.size >= MAX_REMINDED_TRACK) {
      const oldest = this.remindedOrderIds.values().next().value;
      if (oldest !== undefined) {
        this.remindedOrderIds.delete(oldest);
      }
    }
    this.remindedOrderIds.add(orderId);
  }

  private async sendPaymentReminders(nowDate: Date, nowIso: string): Promise<number> {
    if (!this.orderRepo || this.reminderBeforeMinutes <= 0) {
      return 0;
    }

    const windowEndIso = new Date(
      nowDate.getTime() + this.reminderBeforeMinutes * 60 * 1000,
    ).toISOString();
    const candidates = this.orderRepo.listPendingOrdersExpiringSoon(
      this.guildId,
      nowIso,
      windowEndIso,
    );

    let sentCount = 0;
    for (const order of candidates) {
      if (this.remindedOrderIds.has(order.id) || !order.ticketChannelId) {
        continue;
      }

      const remainingMinutes = Math.max(
        1,
        Math.ceil((Date.parse(order.expiresAt) - nowDate.getTime()) / 60_000),
      );
      this.rememberRemindedOrder(order.id);

      try {
        const fetched = await this.client.channels.fetch(order.ticketChannelId);
        if (!fetched || fetched.type !== ChannelType.GuildText) {
          continue;
        }

        await (fetched as TextChannel).send({
          content: `<@${order.customerDiscordId}>`,
          embeds: [
            createStoreEmbed({
              title: `Pengingat Pembayaran — ${order.orderCode}`,
              description: [
                `${GUILD_EMOJIS.timer.tag} Sisa waktu pembayaran untuk pesanan **${order.productSnapshot}** tinggal **~${remainingMinutes} menit lagi** _(berakhir ${formatWib(order.expiresAt)})_.`,
                `${GUILD_EMOJIS.payments.tag} Klik **Pilih Metode Bayar** lalu kirim foto bukti transfer di channel ini sebelum pesanan otomatis kedaluwarsa.`,
              ].join('\n'),
            }),
          ],
        });
        sentCount += 1;
      } catch (error) {
        this.logger.warn(
          { err: error, orderCode: order.orderCode, channelId: order.ticketChannelId },
          'Failed to send payment reminder to ticket channel',
        );
      }
    }

    return sentCount;
  }

  private async autoCleanupFinishedTickets(nowDate: Date): Promise<number> {
    if (!this.orderRepo || this.ticketAutoCleanupHours <= 0) {
      return 0;
    }

    const cutoffIso = new Date(
      nowDate.getTime() - this.ticketAutoCleanupHours * 60 * 60 * 1000,
    ).toISOString();
    const staleOrders = this.orderRepo.listFinishedOrdersWithOpenTicketsOlderThan(
      this.guildId,
      cutoffIso,
    );
    if (staleOrders.length === 0) {
      return 0;
    }

    const settings = this.settingsRepo?.findByGuildId(this.guildId) ?? null;
    const logChannelId = settings?.logChannelId ?? null;
    const botUserId = this.client.user?.id ?? 'SYSTEM_AUTO_CLEANUP';
    let cleanedCount = 0;

    for (const order of staleOrders) {
      if (!order.ticketChannelId) {
        continue;
      }

      try {
        await archiveAndDeleteTicketChannel({
          client: this.client,
          logger: this.logger,
          logChannelId,
          ticketChannelId: order.ticketChannelId,
          title: `Auto-Bersih ${order.orderCode}`,
          summaryLines: [
            `${GUILD_EMOJIS.ticket.tag} **Kode Order:** \`${order.orderCode}\``,
            `${GUILD_EMOJIS.member.tag} **Pelanggan:** <@${order.customerDiscordId}>`,
            `${GUILD_EMOJIS.cart.tag} **Produk:** ${order.productSnapshot}${order.variantSnapshot ? ` — ${order.variantSnapshot}` : ''} ×${order.quantity}`,
            `${GUILD_EMOJIS.payments.tag} **Total:** ${formatIdr(order.totalPrice)}`,
            `${GUILD_EMOJIS.report.tag} **Status Terakhir:** **${getOrderStatusLabel(order.status)}**`,
            `${GUILD_EMOJIS.timer.tag} **Alasan:** Auto-bersih setelah ${this.ticketAutoCleanupHours} jam selesai/tutup`,
          ],
          deletedByDiscordId: botUserId,
          reason: `Auto-cleanup finished ticket ${order.orderCode} after ${this.ticketAutoCleanupHours}h`,
        });

        this.orderRepo.updateTicketInfo({
          orderId: order.id,
          ticketChannelId: order.ticketChannelId,
          ticketStatus: 'CLOSED',
        });
        if (this.ticketRepo?.findByOrderId(order.id)) {
          this.ticketRepo.markClosed({
            orderId: order.id,
            closedBy: botUserId,
          });
        }
        this.auditService?.record({
          actorId: 'SYSTEM_AUTO_CLEANUP',
          action: 'TICKET_AUTO_ARCHIVED',
          entityType: 'ticket',
          entityId: order.orderCode,
          metadata: {
            orderId: order.id,
            channelId: order.ticketChannelId,
            orderStatus: order.status,
            afterHours: this.ticketAutoCleanupHours,
          },
        });
        cleanedCount += 1;
      } catch (error) {
        this.logger.warn(
          { err: error, orderCode: order.orderCode, channelId: order.ticketChannelId },
          'Failed auto-cleaning finished ticket channel',
        );
      }
    }

    if (cleanedCount > 0) {
      this.logger.info(
        { cleanedCount, graceHours: this.ticketAutoCleanupHours },
        'Auto-archived & cleaned finished ticket channels',
      );
    }

    return cleanedCount;
  }
}
