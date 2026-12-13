import 'dotenv/config';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadDatabaseEnv } from '../config/env.js';
import { backupDatabase, checkDatabaseHealth, openDatabase } from '../database/connection.js';
import { getMigrationStatus } from '../database/migrator.js';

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

function verifyBackupFile(backupFilePath: string): {
  integrityOk: boolean;
  appliedMigrations: number;
  tableCount: number;
} {
  const resolved = resolve(backupFilePath);
  if (!existsSync(resolved)) {
    throw new Error(`Backup file not found: ${resolved}`);
  }

  const verifyDb = openDatabase(resolved, { readonly: true });
  try {
    const health = checkDatabaseHealth(verifyDb);
    if (!health.ok) {
      throw new Error('Backup DB ping failed');
    }

    const integrityRow = verifyDb.prepare('PRAGMA integrity_check').get() as
      { integrity_check: string } | undefined;
    const integrityOk = integrityRow?.integrity_check === 'ok';

    const migrations = getMigrationStatus(verifyDb);
    const tableRow = verifyDb
      .prepare(
        "SELECT COUNT(*) AS cnt FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
      )
      .get() as { cnt: number };

    return {
      integrityOk,
      appliedMigrations: migrations.applied.length,
      tableCount: Number(tableRow.cnt),
    };
  } finally {
    verifyDb.close();
  }
}

async function main(): Promise<void> {
  const action = process.argv[2] ?? 'backup';
  const env = loadDatabaseEnv();

  if (action === 'verify') {
    const targetPath = process.argv[3];
    if (!targetPath) {
      console.error('Usage: npm run db:verify-backup -- <path-to-backup.sqlite>');
      process.exitCode = 1;
      return;
    }

    const report = verifyBackupFile(targetPath);
    if (!report.integrityOk) {
      console.error('Backup integrity check FAILED!');
      process.exitCode = 1;
      return;
    }

    console.log(
      `Backup verified OK: integrity=ok, migrations=${report.appliedMigrations}, tables=${report.tableCount}.`,
    );
    return;
  }

  if (action !== 'backup') {
    console.error(`Unknown action "${action}". Use "backup" or "verify".`);
    process.exitCode = 1;
    return;
  }

  const sourcePath = resolve(env.DATABASE_PATH);
  if (!existsSync(sourcePath)) {
    console.error(`Source database not found at ${sourcePath}. Run "npm run db:migrate" first.`);
    process.exitCode = 1;
    return;
  }

  const customDest = process.argv[3];
  const destinationPath = customDest
    ? resolve(customDest)
    : resolve(join(env.BACKUP_DIR, `toko-acil-${formatBackupTimestamp(new Date())}.sqlite`));

  const db = openDatabase(sourcePath);
  try {
    const pagesCopied = await backupDatabase(db, destinationPath);
    const report = verifyBackupFile(destinationPath);

    if (!report.integrityOk) {
      throw new Error('Newly created backup failed PRAGMA integrity_check');
    }

    console.log(
      `Backup created & verified: ${destinationPath} (pages=${pagesCopied}, integrity=ok, migrations=${report.appliedMigrations}, tables=${report.tableCount}).`,
    );
  } finally {
    db.close();
  }
}

void main().catch((error: unknown) => {
  console.error('Backup CLI failed:', error instanceof Error ? error.message : 'Unknown error');
  process.exit(1);
});
