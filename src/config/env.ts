import { z } from 'zod';
import { parseVipTiersConfig } from '../modules/loyalty/vip-tiers.js';

const emptyToUndefined = (value: unknown): unknown => {
  if (typeof value === 'string' && value.trim() === '') {
    return undefined;
  }
  return value;
};

const optionalNonEmptyString = z.preprocess(emptyToUndefined, z.string().min(1).optional());
const optionalUrl = z.preprocess(emptyToUndefined, z.url().optional());
const optionalHexKey64 = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'must be a 64-character hex string (32 bytes)')
    .optional(),
);

const discordSnowflake = z
  .string()
  .regex(/^\d{17,20}$/, 'must be a valid Discord snowflake ID (17-20 digits)');
const optionalDiscordSnowflake = z.preprocess(emptyToUndefined, discordSnowflake.optional());
const optionalDiscordSnowflakeList = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .refine(
      (val) =>
        val
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean)
          .every((id) => /^\d{17,20}$/.test(id)),
      'must be a Discord snowflake ID or comma-separated list of snowflake IDs',
    )
    .optional(),
);
const optionalHexColor = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .regex(/^#?[0-9a-fA-F]{6}$/, 'must be a 6-digit hex color like #08CEFF')
    .optional(),
);
const optionalBooleanDefaultTrue = z.preprocess((value) => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    if (lower === '' || lower === 'true' || lower === '1' || lower === 'yes') return true;
    if (lower === 'false' || lower === '0' || lower === 'no') return false;
  }
  return value === undefined ? undefined : value;
}, z.boolean().optional());
const optionalBooleanDefaultFalse = z.preprocess((value) => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    if (lower === '' || lower === 'false' || lower === '0' || lower === 'no') return false;
    if (lower === 'true' || lower === '1' || lower === 'yes') return true;
  }
  return value === undefined ? undefined : value;
}, z.boolean().optional());
const optionalVipTiersString = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .superRefine((val, ctx) => {
      const parsed = parseVipTiersConfig(val);
      if (!parsed.ok) {
        ctx.addIssue({
          code: 'custom',
          message: parsed.error,
        });
      }
    })
    .optional(),
);

export const logLevelSchema = z.enum([
  'fatal',
  'error',
  'warn',
  'info',
  'debug',
  'trace',
  'silent',
]);

export const appEnvSchema = z.enum(['development', 'test', 'production']);

export const databaseEnvSchema = z.object({
  DATABASE_PATH: z.preprocess(
    emptyToUndefined,
    z.string().min(1).default('./data/toko-acil.sqlite'),
  ),
  BACKUP_DIR: z.preprocess(emptyToUndefined, z.string().min(1).default('./backups')),
  LOG_LEVEL: z.preprocess(emptyToUndefined, logLevelSchema.default('info')),
  APP_ENV: z.preprocess(emptyToUndefined, appEnvSchema.default('development')),
  PAYMENT_EXPIRY_MINUTES: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(1).max(10080).default(30),
  ),
  ROBLOX_CACHE_TTL_MINUTES: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(1).max(60).default(15),
  ),
});

export const botEnvSchema = databaseEnvSchema.extend({
  DISCORD_TOKEN: z.preprocess(emptyToUndefined, z.string().min(1, 'is required')),
  DISCORD_CLIENT_ID: z.preprocess(emptyToUndefined, discordSnowflake),
  DISCORD_GUILD_ID: z.preprocess(emptyToUndefined, discordSnowflake),
  BOT_OWNER_IDS: optionalNonEmptyString,
  INVENTORY_ENCRYPTION_KEY: optionalHexKey64,
  // Store setup via .env — clear names (with legacy aliases supported seamlessly)
  ORDER_PANEL_CHANNEL_ID: optionalDiscordSnowflake,
  PAYMENT_APPROVAL_CHANNEL_ID: optionalDiscordSnowflake,
  PAYMENT_PROOF_LOG_CHANNEL_ID: optionalDiscordSnowflake,
  PAYMENT_LOG_CHANNEL_ID: optionalDiscordSnowflake,
  ORDER_LOG_CHANNEL_ID: optionalDiscordSnowflake,
  SHOP_CHANNEL_ID: optionalDiscordSnowflake,
  ORDER_CHANNEL_ID: optionalDiscordSnowflake,
  LOG_CHANNEL_ID: optionalDiscordSnowflake,
  TICKET_CATEGORY_ID: optionalDiscordSnowflake,
  STAFF_ROLE_ID: optionalDiscordSnowflake,
  ADMIN_ROLE_ID: optionalDiscordSnowflake,
  OWNER_ROLE_ID: optionalDiscordSnowflake,
  VOUCH_CHANNEL_ID: optionalDiscordSnowflake,
  STATUS_CHANNEL_ID: optionalDiscordSnowflake,
  PROMO_CHANNEL_ID: optionalDiscordSnowflake,
  SUPPORT_CATEGORY_ID: optionalDiscordSnowflake,
  OPERATIONAL_HOURS: optionalNonEmptyString,
  BRAND_COLOR_HEX: optionalHexColor,
  LOGO_URL: optionalUrl,
  BANNER_URL: optionalUrl,
  // VIP / Member Tiers via .env: "Silver:100000:ROLE_ID,Gold:500000:ROLE_ID"
  VIP_TIERS: optionalVipTiersString,
  VIP_REPLACE_LOWER_ROLES: optionalBooleanDefaultTrue,
  // AI CS Auto-Responder via Gemini API (optional — falls back to local FAQ if omitted)
  GEMINI_API_KEY: optionalNonEmptyString,
  GEMINI_MODEL: optionalNonEmptyString,
  AI_CS_CHANNEL_ID: optionalDiscordSnowflake,
  AI_CS_COOLDOWN_SECONDS: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(3).max(120).optional(),
  ),
  // Store Information channels shown automatically on AI CS replies (optional)
  ROBUX_VILOG_CHANNEL_ID: optionalDiscordSnowflake,
  ROBUX_VISEND_CHANNEL_ID: optionalDiscordSnowflake,
  GIFT_ITEM_GAME_CHANNEL_ID: optionalDiscordSnowflake,
  LIMITED_ITEM_CHANNEL_ID: optionalDiscordSnowflake,
  REDFINGER_CHANNEL_ID: optionalDiscordSnowflake,
  // Live Sales Feed ("Baru Saja Terjual!") via .env (optional)
  SALES_FEED_CHANNEL_ID: optionalDiscordSnowflake,
  SALES_FEED_ANONYMIZE: optionalBooleanDefaultTrue,
  // Auto-backup database & ticket hygiene (optional, with safe defaults)
  BACKUP_LOG_CHANNEL_ID: optionalDiscordSnowflake,
  AUTO_BACKUP_INTERVAL_HOURS: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(0).max(168).default(24),
  ),
  AUTO_BACKUP_KEEP_FILES: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(1).max(60).default(7),
  ),
  PAYMENT_REMINDER_BEFORE_MINUTES: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(0).max(120).default(10),
  ),
  TICKET_AUTO_CLEANUP_HOURS: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(0).max(720).default(6),
  ),
  // Roblox Group Payout Eligibility Channel (ketik username langsung di channel khusus)
  PAYOUT_CHECK_CHANNEL_ID: optionalDiscordSnowflake,
  ROBLOX_PAYOUT_CHANNEL_ID: optionalDiscordSnowflake,
  ROBLOX_PAYOUT_MIN_DAYS: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(0).max(90).default(14),
  ),
  PAYOUT_CHECK_COOLDOWN_SECONDS: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(1).max(60).default(5),
  ),
  // Welcome Card & Auto-Role Member Baru (opsional — butuh Server Members Intent aktif di Discord Developer Portal)
  WELCOME_CHANNEL_ID: optionalDiscordSnowflake,
  WELCOME_AUTO_ROLE_ID: optionalDiscordSnowflakeList,
  WELCOME_DM_ENABLED: optionalBooleanDefaultFalse,
  // Server Booster Appreciation & Reward Role (opsional)
  BOOSTER_CHANNEL_ID: optionalDiscordSnowflake,
  BOOSTER_REWARD_ROLE_ID: optionalDiscordSnowflakeList,
  // Rekber / Middleman Two-Party Escrow (opsional)
  REKBER_CATEGORY_ID: optionalDiscordSnowflake,
  REKBER_LOG_CHANNEL_ID: optionalDiscordSnowflake,
  REKBER_FEE_TIERS: optionalNonEmptyString,
  // Local Web Admin Dashboard (binds strictly to 127.0.0.1)
  DASHBOARD_ENABLED: optionalBooleanDefaultTrue,
  DASHBOARD_PORT: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(1024).max(65535).default(3847),
  ),
  DASHBOARD_TOKEN: optionalNonEmptyString,
  // Roblox Open Cloud API Key (opsional — scope group:read agar tanggal join akurat)
  ROBLOX_OPEN_CLOUD_API_KEY: optionalNonEmptyString,
  ROBLOX_OAUTH_CLIENT_ID: optionalNonEmptyString,
  ROBLOX_OAUTH_CLIENT_SECRET: optionalNonEmptyString,
  ROBLOX_OAUTH_REDIRECT_URI: optionalUrl,
  ROBLOX_TOKEN_ENCRYPTION_KEY: optionalHexKey64,
  WEB_BASE_URL: optionalUrl,
  // Website Bridge (Sinkronisasi 2 arah dengan tokoacil.web.id)
  WEBSITE_BRIDGE_URL: optionalUrl,
  WEBSITE_BRIDGE_SECRET: optionalHexKey64,
  WEBSITE_BRIDGE_POLL_SECONDS: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(5).max(120).default(8),
  ),
  WEBSITE_BRIDGE_SYNC_DISCORD_ORDERS: optionalBooleanDefaultTrue,
});

export type DatabaseEnv = z.infer<typeof databaseEnvSchema>;
export type BotEnv = z.infer<typeof botEnvSchema>;

export class EnvValidationError extends Error {
  public readonly invalidKeys: readonly string[];

  public constructor(invalidKeys: readonly string[], details: readonly string[]) {
    super(
      `Invalid environment configuration for [${invalidKeys.join(', ')}]: ${details.join('; ')}`,
    );
    this.name = 'EnvValidationError';
    this.invalidKeys = invalidKeys;
  }
}

function formatSafeZodIssues(issues: readonly z.core.$ZodIssue[]): {
  invalidKeys: string[];
  details: string[];
} {
  const keys = new Set<string>();
  const details: string[] = [];

  for (const issue of issues) {
    const key = issue.path.length > 0 ? issue.path.join('.') : 'ENV';
    keys.add(key);
    // Deliberately report only key name and schema message, never raw values.
    details.push(`${key}: ${issue.message}`);
  }

  return {
    invalidKeys: Array.from(keys),
    details,
  };
}

export function parseDatabaseEnv(
  source: Readonly<Record<string, string | undefined>>,
): DatabaseEnv {
  const result = databaseEnvSchema.safeParse(source);
  if (!result.success) {
    const { invalidKeys, details } = formatSafeZodIssues(result.error.issues);
    throw new EnvValidationError(invalidKeys, details);
  }
  return result.data;
}

export function loadDatabaseEnv(): DatabaseEnv {
  return parseDatabaseEnv(process.env);
}

export function parseBotEnv(source: Readonly<Record<string, string | undefined>>): BotEnv {
  const result = botEnvSchema.safeParse(source);
  if (!result.success) {
    const { invalidKeys, details } = formatSafeZodIssues(result.error.issues);
    throw new EnvValidationError(invalidKeys, details);
  }
  return result.data;
}

export function loadBotEnv(): BotEnv {
  return parseBotEnv(process.env);
}
