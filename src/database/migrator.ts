import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { withTransaction } from './connection.js';

export interface MigrationFile {
  version: string;
  name: string;
  filename: string;
  sql: string;
  checksum: string;
}

export interface AppliedMigration {
  version: string;
  name: string;
  checksum: string;
  appliedAt: string;
}

export interface MigrationRunResult {
  appliedNow: readonly MigrationFile[];
  totalApplied: number;
}

export interface MigrationStatus {
  applied: readonly AppliedMigration[];
  pending: readonly MigrationFile[];
}

const MIGRATION_FILENAME_PATTERN = /^(\d{4})_([a-z0-9_]+)\.sql$/;

export function getDefaultMigrationsDir(): string {
  const currentDir = dirname(fileURLToPath(import.meta.url));
  return resolve(currentDir, 'migrations');
}

function normalizeSql(content: string): string {
  return content.replace(/\r\n/g, '\n').trim();
}

function computeChecksum(normalizedSql: string): string {
  return createHash('sha256').update(normalizedSql, 'utf8').digest('hex');
}

export function loadMigrationFiles(migrationsDir = getDefaultMigrationsDir()): MigrationFile[] {
  const entries = readdirSync(migrationsDir, { withFileTypes: true });
  const migrations: MigrationFile[] = [];

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.sql')) {
      continue;
    }

    const match = MIGRATION_FILENAME_PATTERN.exec(entry.name);
    if (!match || !match[1] || !match[2]) {
      throw new Error(
        `Invalid migration filename "${entry.name}". Expected format NNNN_snake_case_name.sql`,
      );
    }

    const rawSql = readFileSync(join(migrationsDir, entry.name), 'utf8');
    const normalizedSql = normalizeSql(rawSql);

    migrations.push({
      version: match[1],
      name: match[2],
      filename: entry.name,
      sql: normalizedSql,
      checksum: computeChecksum(normalizedSql),
    });
  }

  migrations.sort((a, b) => a.version.localeCompare(b.version));

  for (let i = 1; i < migrations.length; i += 1) {
    const prev = migrations[i - 1];
    const curr = migrations[i];
    if (prev && curr && prev.version === curr.version) {
      throw new Error(`Duplicate migration version detected: ${curr.version}`);
    }
  }

  return migrations;
}

function ensureMigrationsTable(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      checksum TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);
}

function readAppliedMigrations(db: DatabaseSync): AppliedMigration[] {
  ensureMigrationsTable(db);
  const rows = db
    .prepare(
      `
      SELECT version, name, checksum, applied_at
      FROM schema_migrations
      ORDER BY version ASC
      `,
    )
    .all() as Array<{
    version: string;
    name: string;
    checksum: string;
    applied_at: string;
  }>;

  return rows.map((row) => ({
    version: row.version,
    name: row.name,
    checksum: row.checksum,
    appliedAt: row.applied_at,
  }));
}

function validateAppliedChecksums(
  applied: readonly AppliedMigration[],
  files: readonly MigrationFile[],
): void {
  const fileByVersion = new Map(files.map((file) => [file.version, file]));

  for (const record of applied) {
    const file = fileByVersion.get(record.version);
    if (!file) {
      throw new Error(
        `Applied migration ${record.version}_${record.name} is missing from migrations directory`,
      );
    }
    if (file.checksum !== record.checksum) {
      throw new Error(
        `Checksum mismatch for applied migration ${record.version}_${record.name}. Do not edit already-applied migrations; create a new migration instead.`,
      );
    }
  }
}

export function getMigrationStatus(
  db: DatabaseSync,
  migrationsDir = getDefaultMigrationsDir(),
): MigrationStatus {
  const files = loadMigrationFiles(migrationsDir);
  const applied = readAppliedMigrations(db);
  validateAppliedChecksums(applied, files);

  const appliedVersions = new Set(applied.map((item) => item.version));
  const pending = files.filter((file) => !appliedVersions.has(file.version));

  return { applied, pending };
}

export function runMigrations(
  db: DatabaseSync,
  migrationsDir = getDefaultMigrationsDir(),
): MigrationRunResult {
  const { applied, pending } = getMigrationStatus(db, migrationsDir);
  const insertStatement = db.prepare(`
    INSERT INTO schema_migrations (version, name, checksum, applied_at)
    VALUES (?, ?, ?, ?)
  `);

  const appliedNow: MigrationFile[] = [];

  for (const migration of pending) {
    withTransaction(db, () => {
      db.exec(migration.sql);
      insertStatement.run(
        migration.version,
        migration.name,
        migration.checksum,
        new Date().toISOString(),
      );
    });
    appliedNow.push(migration);
  }

  return {
    appliedNow,
    totalApplied: applied.length + appliedNow.length,
  };
}
