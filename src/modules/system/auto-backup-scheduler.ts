import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { AttachmentBuilder, ChannelType, type Client, type TextChannel } from 'discord.js';
import type { Logger } from 'pino';
import { backupDatabase, openDatabase } from '../../database/connection.js';
import { createSuccessEmbed } from '../../ui/embeds/base-embed.js';
import { STORE_BRAND, formatWib } from '../../utils/format.js';
import { GUILD_EMOJIS } from '../../utils/guild-emojis.js';

const MAX_DISCORD_BACKUP_BYTES = 8 * 1024 * 1024;
const BACKUP_FILE_PREFIX = 'toko-acil-auto-';
const BACKUP_FILE_SUFFIX = '.sqlite';

function formatBackupTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return [
    date.getUTCFullYear(),
    pad(date.getUTCMonth() + 1),
    pad(date.getUTCDate()),
    '-',
    pad(date.getUTCHours()),
    pad(date.getUTCMinutes()),
    pad(date.getUTCSeconds()),
    'Z',
  ].join('');
}

function verifySqliteIntegrity(filePath: string): boolean {
  const verifyDb = openDatabase(filePath, { readonly: true });
  try {
    const row = verifyDb.prepare('PRAGMA integrity_check').get() as
      { integrity_check: string } | undefined;
    return row?.integrity_check === 'ok';
  } finally {
    verifyDb.close();
  }
}

export interface AutoBackupRunResult {
  skipped: boolean;
  filePath: string | null;
  sizeBytes: number;
  prunedCount: number;
  uploadedToChannel: boolean;
}

export class AutoBackupScheduler {
  private readonly db: DatabaseSync;
  private readonly client: Client;
  private readonly logger: Logger;
  private readonly backupDir: string;
  private readonly intervalMs: number;
  private readonly keepFiles: number;
  private readonly backupLogChannelId: string | null;
  private startupTimer: NodeJS.Timeout | null = null;
  private intervalTimer: NodeJS.Timeout | null = null;
  private running = false;

  public constructor(params: {
    db: DatabaseSync;
    client: Client;
    logger: Logger;
    backupDir: string;
    intervalHours: number;
    keepFiles?: number;
    backupLogChannelId?: string | null;
  }) {
    this.db = params.db;
    this.client = params.client;
    this.logger = params.logger;
    this.backupDir = resolve(params.backupDir);
    this.intervalMs = params.intervalHours > 0 ? params.intervalHours * 60 * 60 * 1000 : 0;
    this.keepFiles = Math.max(1, params.keepFiles ?? 7);
    this.backupLogChannelId = params.backupLogChannelId ?? null;
  }

  public start(): void {
    if (this.intervalMs <= 0 || this.intervalTimer) {
      return;
    }

    // Run a non-blocking startup check 15s after boot (skips if a fresh backup already exists).
    this.startupTimer = setTimeout(() => {
      void this.runOnce({ respectRecentBackup: true }).catch((error: unknown) => {
        this.logger.warn({ err: error }, 'Startup auto-backup check failed');
      });
    }, 15_000);
    this.startupTimer.unref();

    this.intervalTimer = setInterval(() => {
      void this.runOnce({ respectRecentBackup: false }).catch((error: unknown) => {
        this.logger.warn({ err: error }, 'Scheduled daily auto-backup failed');
      });
    }, this.intervalMs);
    this.intervalTimer.unref();
  }

  public stop(): void {
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    if (this.intervalTimer) {
      clearInterval(this.intervalTimer);
      this.intervalTimer = null;
    }
  }

  public async runOnce(
    options: { respectRecentBackup?: boolean } = {},
  ): Promise<AutoBackupRunResult> {
    if (this.running) {
      return {
        skipped: true,
        filePath: null,
        sizeBytes: 0,
        prunedCount: 0,
        uploadedToChannel: false,
      };
    }

    this.running = true;
    try {
      mkdirSync(this.backupDir, { recursive: true });

      if (options.respectRecentBackup && this.intervalMs > 0) {
        const latestMtime = this.getLatestBackupMtimeMs();
        if (latestMtime !== null && Date.now() - latestMtime < this.intervalMs * 0.9) {
          this.logger.debug(
            { backupDir: this.backupDir },
            'Recent auto-backup already exists; skipping startup backup',
          );
          return {
            skipped: true,
            filePath: null,
            sizeBytes: 0,
            prunedCount: 0,
            uploadedToChannel: false,
          };
        }
      }

      const filename = `${BACKUP_FILE_PREFIX}${formatBackupTimestamp(new Date())}${BACKUP_FILE_SUFFIX}`;
      const destinationPath = join(this.backupDir, filename);

      await backupDatabase(this.db, destinationPath);
      const integrityOk = verifySqliteIntegrity(destinationPath);
      if (!integrityOk) {
        if (existsSync(destinationPath)) {
          unlinkSync(destinationPath);
        }
        throw new Error(`Auto-backup failed PRAGMA integrity_check: ${destinationPath}`);
      }

      const sizeBytes = statSync(destinationPath).size;
      const prunedCount = this.pruneOldBackups();
      const uploadedToChannel = await this.notifyBackupChannel({
        filePath: destinationPath,
        filename,
        sizeBytes,
        prunedCount,
      });

      this.logger.info(
        { destinationPath, sizeBytes, prunedCount, uploadedToChannel },
        'Auto-backup database completed & verified OK',
      );

      return {
        skipped: false,
        filePath: destinationPath,
        sizeBytes,
        prunedCount,
        uploadedToChannel,
      };
    } finally {
      this.running = false;
    }
  }

  private listManagedBackups(): Array<{ name: string; fullPath: string; mtimeMs: number }> {
    if (!existsSync(this.backupDir)) {
      return [];
    }
    return readdirSync(this.backupDir)
      .filter((name) => name.startsWith(BACKUP_FILE_PREFIX) && name.endsWith(BACKUP_FILE_SUFFIX))
      .map((name) => {
        const fullPath = join(this.backupDir, name);
        const mtimeMs = statSync(fullPath).mtimeMs;
        return { name, fullPath, mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
  }

  private getLatestBackupMtimeMs(): number | null {
    const files = this.listManagedBackups();
    return files[0]?.mtimeMs ?? null;
  }

  private pruneOldBackups(): number {
    const files = this.listManagedBackups();
    let pruned = 0;
    for (const stale of files.slice(this.keepFiles)) {
      try {
        unlinkSync(stale.fullPath);
        pruned += 1;
      } catch (error) {
        this.logger.warn({ err: error, filePath: stale.fullPath }, 'Failed to prune old backup');
      }
    }
    return pruned;
  }

  private async notifyBackupChannel(params: {
    filePath: string;
    filename: string;
    sizeBytes: number;
    prunedCount: number;
  }): Promise<boolean> {
    if (!this.backupLogChannelId) {
      return false;
    }

    try {
      const channel = await this.client.channels.fetch(this.backupLogChannelId);
      if (!channel || channel.type !== ChannelType.GuildText) {
        return false;
      }

      const sizeKb = Math.max(1, Math.round(params.sizeBytes / 1024));
      const canAttach = params.sizeBytes <= MAX_DISCORD_BACKUP_BYTES;
      const embed = createSuccessEmbed(
        `Auto-Backup Database — ${STORE_BRAND.name}`,
        [
          `${GUILD_EMOJIS.approved.tag} Backup database SQLite otomatis berhasil dibuat & lulus \`PRAGMA integrity_check\`.`,
          `${GUILD_EMOJIS.report.tag} **File:** \`${params.filename}\` (**${sizeKb} KB**)`,
          `${GUILD_EMOJIS.timer.tag} **Waktu:** ${formatWib(new Date())}`,
          `${GUILD_EMOJIS.shield.tag} **Retensi Lokal:** Maks. ${this.keepFiles} file terakhir${params.prunedCount > 0 ? ` _(${params.prunedCount} backup lama dihapus)_` : ''}`,
          !canAttach
            ? `${GUILD_EMOJIS.warning.tag} Ukuran file melebihi batas upload Discord 8 MB — file tersimpan aman di folder \`backups/\` server.`
            : null,
        ]
          .filter((l): l is string => l !== null)
          .join('\n'),
      );

      await (channel as TextChannel).send({
        embeds: [embed],
        files: canAttach ? [new AttachmentBuilder(params.filePath, { name: params.filename })] : [],
      });
      return true;
    } catch (error) {
      this.logger.warn(
        { err: error, channelId: this.backupLogChannelId },
        'Failed to upload auto-backup to backup log channel',
      );
      return false;
    }
  }
}
