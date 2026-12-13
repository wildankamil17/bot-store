import pino, { type Logger } from 'pino';

export type LogLevel = 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';

const REDACT_PATHS = [
  'token',
  'secret',
  'password',
  'cookie',
  'authorization',
  'encryptedPayload',
  'encrypted_payload',
  'plaintextPayload',
  'inventoryPayload',
  'DISCORD_TOKEN',
  'INVENTORY_ENCRYPTION_KEY',
  'ROBLOX_OPEN_CLOUD_API_KEY',
  'ROBLOX_OAUTH_CLIENT_SECRET',
  'ROBLOX_TOKEN_ENCRYPTION_KEY',
  'GEMINI_API_KEY',
  'geminiApiKey',
  'xApiKey',
  '*.xApiKey',
  '*.token',
  '*.secret',
  '*.password',
  '*.cookie',
  '*.authorization',
  '*.encryptedPayload',
  '*.encrypted_payload',
  '*.plaintextPayload',
  '*.inventoryPayload',
  '*.apiKey',
  '*.api_key',
  '*.encryptionKey',
  '*.encryption_key',
  'req.headers.authorization',
  'req.headers.cookie',
];

const SENSITIVE_KEY_PATTERN =
  /(token|secret|password|passwd|cookie|roblosecurity|authorization|api[_-]?key|encryption[_-]?key|encrypted[_-]?payload|plaintext|credential|2fa|otp)/i;

export function createLogger(level: LogLevel = 'info'): Logger {
  return pino({
    level,
    base: {
      service: 'toko-acil-discord-bot',
    },
    redact: {
      paths: REDACT_PATHS,
      censor: '[REDACTED]',
    },
    timestamp: pino.stdTimeFunctions.isoTime,
  });
}

export function sanitizeMetadata(value: unknown, depth = 0): unknown {
  if (depth > 6) {
    return '[TRUNCATED]';
  }
  if (value === null || value === undefined) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeMetadata(item, depth + 1));
  }
  if (typeof value === 'object') {
    const output: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        output[key] = '[REDACTED]';
      } else {
        output[key] = sanitizeMetadata(entry, depth + 1);
      }
    }
    return output;
  }
  return value;
}
