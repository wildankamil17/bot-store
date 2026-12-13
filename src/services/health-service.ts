import type { DatabaseSync } from 'node:sqlite';
import { checkDatabaseHealth, type DatabaseHealthStatus } from '../database/connection.js';
import { getMigrationStatus } from '../database/migrator.js';
import type { GuildSettingsRepository } from '../repositories/guild-settings-repository.js';
import type { ActorContext, PermissionService } from './permission-service.js';
import { evaluateSetupCompleteness } from './setup-service.js';

export interface SystemHealthSnapshot {
  appVersion: string;
  nodeVersion: string;
  uptimeSeconds: number;
  discordWsPingMs: number | null;
  database: DatabaseHealthStatus;
  appliedMigrationsCount: number;
  pendingMigrationsCount: number;
  isStoreConfigured: boolean;
  checkedAtUtc: string;
}

export class HealthService {
  private readonly db: DatabaseSync;
  private readonly settingsRepo: GuildSettingsRepository;
  private readonly permissionService: PermissionService;
  private readonly appVersion: string;

  public constructor(params: {
    db: DatabaseSync;
    settingsRepo: GuildSettingsRepository;
    permissionService: PermissionService;
    appVersion: string;
  }) {
    this.db = params.db;
    this.settingsRepo = params.settingsRepo;
    this.permissionService = params.permissionService;
    this.appVersion = params.appVersion;
  }

  public getSystemStatus(
    actor: ActorContext,
    runtime: { discordWsPingMs: number | null; uptimeSeconds: number },
  ): SystemHealthSnapshot {
    this.permissionService.assertAllowedGuild(actor.guildId);
    const guildId = actor.guildId as string;
    const settings = this.settingsRepo.findByGuildId(guildId);

    this.permissionService.assertAccess(actor, 'ADMIN', settings);

    const database = checkDatabaseHealth(this.db);
    const migrations = getMigrationStatus(this.db);
    const completeness = evaluateSetupCompleteness(settings);

    return {
      appVersion: this.appVersion,
      nodeVersion: process.version,
      uptimeSeconds: runtime.uptimeSeconds,
      discordWsPingMs: runtime.discordWsPingMs,
      database,
      appliedMigrationsCount: migrations.applied.length,
      pendingMigrationsCount: migrations.pending.length,
      isStoreConfigured: completeness.isConfigured,
      checkedAtUtc: new Date().toISOString(),
    };
  }
}
