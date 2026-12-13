import type { OrderStatus } from '../modules/orders/order-state-machine.js';
import type { GuildSettingsRepository } from '../repositories/guild-settings-repository.js';
import type { OrderRecord } from '../repositories/order-repository.js';
import type {
  ReportRepository,
  TopSpenderRecord,
  TransactionReportSummary,
} from '../repositories/report-repository.js';
import { ValidationError } from '../utils/errors.js';
import type { ActorContext, PermissionService } from './permission-service.js';

export class ReportService {
  private readonly reportRepo: ReportRepository;
  private readonly settingsRepo: GuildSettingsRepository;
  private readonly permissionService: PermissionService;

  public constructor(params: {
    reportRepo: ReportRepository;
    settingsRepo: GuildSettingsRepository;
    permissionService: PermissionService;
  }) {
    this.reportRepo = params.reportRepo;
    this.settingsRepo = params.settingsRepo;
    this.permissionService = params.permissionService;
  }

  public getTransactionReport(
    actor: ActorContext,
    days?: number,
  ): { summary: TransactionReportSummary; periodLabel: string } {
    this.permissionService.assertAllowedGuild(actor.guildId);
    const guildId = actor.guildId as string;
    const settings = this.settingsRepo.findByGuildId(guildId);
    this.permissionService.assertAccess(actor, 'ADMIN', settings);

    if (days !== undefined) {
      if (!Number.isSafeInteger(days) || days < 1 || days > 365) {
        throw new ValidationError(
          `Invalid report days: ${days}`,
          'Rentang laporan harus antara **1** sampai **365** hari.',
        );
      }
      const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
      return {
        summary: this.reportRepo.getSummary(guildId, since),
        periodLabel: `${days} hari terakhir`,
      };
    }

    return {
      summary: this.reportRepo.getSummary(guildId),
      periodLabel: 'Seluruh waktu',
    };
  }

  public listOrdersForStaff(
    actor: ActorContext,
    options: { status?: OrderStatus; limit?: number } = {},
  ): OrderRecord[] {
    this.permissionService.assertAllowedGuild(actor.guildId);
    const guildId = actor.guildId as string;
    const settings = this.settingsRepo.findByGuildId(guildId);
    this.permissionService.assertAccess(actor, 'STAFF', settings);

    // Non-admin STAFF (Partner) only sees MANUAL orders; AUTO code orders are Admin/Owner only.
    const isAdmin = this.permissionService.hasAccess(actor, 'ADMIN', settings);
    return this.reportRepo.listOrders({
      guildId,
      status: options.status,
      deliveryMode: isAdmin ? undefined : 'MANUAL',
      limit: options.limit ?? 15,
    });
  }

  public getTopSpenders(actor: ActorContext, limit = 10): TopSpenderRecord[] {
    this.permissionService.assertAllowedGuild(actor.guildId);
    return this.reportRepo.listTopSpenders(actor.guildId as string, limit);
  }

  public getCustomerTotalSpentIdr(guildId: string, customerDiscordId: string): number {
    return this.reportRepo.getCustomerTotalSpentIdr(guildId, customerDiscordId);
  }
}
