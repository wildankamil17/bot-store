import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';

export interface OpenDatabaseOptions {
  readonly?: boolean;
  busyTimeoutMs?: number;
}

export interface DatabaseHealthStatus {
  ok: boolean;
  foreignKeysEnabled: boolean;
  journalMode: string;
  sqliteVersion: string;
}

const DEFAULT_BUSY_TIMEOUT_MS = 5000;

export function openDatabase(
  databasePath: string,
  options: OpenDatabaseOptions = {},
): DatabaseSync {
  const isMemory = databasePath === ':memory:';
  const targetPath = isMemory ? ':memory:' : resolve(databasePath);

  if (!isMemory && !options.readonly) {
    mkdirSync(dirname(targetPath), { recursive: true });
  }

  const db = new DatabaseSync(targetPath, {
    readOnly: options.readonly ?? false,
  });

  const busyTimeout = Math.max(0, Math.trunc(options.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS));
  db.exec(`PRAGMA busy_timeout = ${busyTimeout};`);
  db.exec('PRAGMA foreign_keys = ON;');

  if (!isMemory && !options.readonly) {
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = NORMAL;');
  }

  return db;
}

export function withTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn();
    db.exec('COMMIT;');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // Preserve the original error if rollback also fails (e.g., already rolled back).
    }
    throw error;
  }
}

export async function backupDatabase(
  sourceDb: DatabaseSync,
  destinationPath: string,
): Promise<number> {
  const resolvedDestination = resolve(destinationPath);
  mkdirSync(dirname(resolvedDestination), { recursive: true });
  return backup(sourceDb, resolvedDestination);
}

export function checkDatabaseHealth(db: DatabaseSync): DatabaseHealthStatus {
  const ping = db.prepare('SELECT 1 AS ok').get() as { ok: number } | undefined;
  const fk = db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number } | undefined;
  const journal = db.prepare('PRAGMA journal_mode').get() as { journal_mode: string } | undefined;
  const version = db.prepare('SELECT sqlite_version() AS version').get() as
    { version: string } | undefined;

  return {
    ok: ping?.ok === 1,
    foreignKeysEnabled: fk?.foreign_keys === 1,
    journalMode: String(journal?.journal_mode ?? 'unknown').toLowerCase(),
    sqliteVersion: String(version?.version ?? 'unknown'),
  };
}
