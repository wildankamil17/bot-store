export const STORE_BRAND = {
  name: 'TOKO ACIL',
  tagline: 'Trusted Store Since 2022',
  footerText: 'TOKO ACIL • Trusted Store Since 2022',
  defaultColorHex: '#C28B2E',
  defaultColorInt: 0xc28b2e,
  successColorInt: 0x15803d,
  warningColorInt: 0xb45309,
  errorColorInt: 0xb91c1c,
} as const;

const idrFormatter = new Intl.NumberFormat('id-ID', {
  maximumFractionDigits: 0,
  minimumFractionDigits: 0,
});

const wibDateTimeFormatter = new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Jakarta',
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export function formatIdr(amount: number): string {
  if (!Number.isSafeInteger(amount)) {
    throw new RangeError('IDR amount must be a safe integer');
  }
  const absFormatted = idrFormatter.format(Math.abs(amount));
  return amount < 0 ? `-Rp${absFormatted}` : `Rp${absFormatted}`;
}

export function formatWib(input: string | Date): string {
  const date = typeof input === 'string' ? new Date(input) : input;
  if (Number.isNaN(date.getTime())) {
    return 'Waktu tidak valid';
  }
  return `${wibDateTimeFormatter.format(date)} WIB`;
}

export function formatUptime(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;

  const parts: string[] = [];
  if (days > 0) parts.push(`${days}h`);
  if (hours > 0) parts.push(`${hours}j`);
  if (minutes > 0) parts.push(`${minutes}m`);
  parts.push(`${secs}d`);
  return parts.join(' ');
}

export function normalizeHexColor(input: string | null | undefined): string | null {
  if (!input) {
    return null;
  }
  const trimmed = input.trim();
  const match = /^#?([0-9a-fA-F]{6})$/.exec(trimmed);
  if (!match || !match[1]) {
    return null;
  }
  return `#${match[1].toUpperCase()}`;
}

export function hexColorToInt(hex: string | null | undefined): number {
  const normalized = normalizeHexColor(hex);
  if (!normalized) {
    return STORE_BRAND.defaultColorInt;
  }
  return Number.parseInt(normalized.slice(1), 16);
}
