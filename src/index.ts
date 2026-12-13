import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import 'dotenv/config';
import { APP_VERSION, createBotApplication, type BotApplication } from './app.js';
import { loadBotEnv } from './config/env.js';

export { APP_VERSION, createBotApplication, type BotApplication } from './app.js';
export {
  EnvValidationError,
  appEnvSchema,
  botEnvSchema,
  databaseEnvSchema,
  loadBotEnv,
  loadDatabaseEnv,
  logLevelSchema,
  parseBotEnv,
  parseDatabaseEnv,
  type BotEnv,
  type DatabaseEnv,
} from './config/env.js';
export {
  backupDatabase,
  checkDatabaseHealth,
  openDatabase,
  withTransaction,
  type DatabaseHealthStatus,
  type OpenDatabaseOptions,
} from './database/connection.js';
export {
  getDefaultMigrationsDir,
  getMigrationStatus,
  loadMigrationFiles,
  runMigrations,
  type AppliedMigration,
  type MigrationFile,
  type MigrationRunResult,
  type MigrationStatus,
} from './database/migrator.js';

export const APP_META = {
  name: 'TOKO ACIL Discord Store Bot',
  brand: 'TOKO ACIL',
  tagline: 'Trusted Store Since 2022',
  version: APP_VERSION,
  phase: 7,
} as const;

async function bootstrap(): Promise<void> {
  const env = loadBotEnv();
  const app: BotApplication = createBotApplication(env);

  const handleSignal = (signal: string): void => {
    void app.shutdown(signal).finally(() => {
      process.exit(0);
    });
  };

  process.once('SIGINT', () => handleSignal('SIGINT'));
  process.once('SIGTERM', () => handleSignal('SIGTERM'));

  process.on('unhandledRejection', (reason) => {
    app.logger.error({ err: reason }, 'Unhandled promise rejection');
  });

  process.on('uncaughtException', (error) => {
    app.logger.fatal({ err: error }, 'Uncaught exception; shutting down');
    void app.shutdown('uncaughtException').finally(() => {
      process.exit(1);
    });
  });

  try {
    await app.start();
  } catch (error) {
    app.logger.fatal({ err: error }, 'Failed to start TOKO ACIL Discord bot');
    await app.shutdown('startup_failure');
    process.exit(1);
  }
}

function canonicalPath(filePath: string): string {
  const resolved = resolve(filePath);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

const currentFilePath = canonicalPath(fileURLToPath(import.meta.url));
const isDirectEntry =
  process.argv[1] !== undefined && canonicalPath(process.argv[1]) === currentFilePath;
const isPm2Entry =
  process.env.pm_exec_path !== undefined &&
  canonicalPath(process.env.pm_exec_path) === currentFilePath;

if (isDirectEntry || isPm2Entry) {
  void bootstrap().catch((error: unknown) => {
    console.error('Fatal error during TOKO ACIL bot bootstrap:', error);
    process.exit(1);
  });
}
