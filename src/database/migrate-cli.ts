import 'dotenv/config';
import { loadDatabaseEnv } from '../config/env.js';
import { checkDatabaseHealth, openDatabase } from './connection.js';
import { getMigrationStatus, runMigrations } from './migrator.js';

function main(): void {
  const command = process.argv[2] ?? 'up';
  if (command !== 'up' && command !== 'status') {
    console.error(`Unknown migration command "${command}". Use "up" or "status".`);
    process.exitCode = 1;
    return;
  }

  const env = loadDatabaseEnv();
  const db = openDatabase(env.DATABASE_PATH);

  try {
    const health = checkDatabaseHealth(db);
    if (!health.ok) {
      throw new Error('SQLite health check failed');
    }

    if (command === 'up') {
      const result = runMigrations(db);
      console.log(
        `Migrations complete (SQLite ${health.sqliteVersion}, mode=${health.journalMode}, fk=${health.foreignKeysEnabled}). Applied now: ${result.appliedNow.length}, total applied: ${result.totalApplied}.`,
      );
      for (const migration of result.appliedNow) {
        console.log(`  + ${migration.filename}`);
      }
      return;
    }

    const status = getMigrationStatus(db);
    console.log(
      `Migration status (SQLite ${health.sqliteVersion}, mode=${health.journalMode}, fk=${health.foreignKeysEnabled}): applied=${status.applied.length}, pending=${status.pending.length}`,
    );
    for (const migration of status.applied) {
      console.log(`  [applied] ${migration.version}_${migration.name} (${migration.appliedAt})`);
    }
    for (const migration of status.pending) {
      console.log(`  [pending] ${migration.filename}`);
    }
  } finally {
    db.close();
  }
}

main();
