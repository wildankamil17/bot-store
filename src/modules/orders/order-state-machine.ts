import { ValidationError } from '../../utils/errors.js';

export const ORDER_STATUSES = [
  'PENDING_PAYMENT',
  'PAYMENT_SUBMITTED',
  'PAYMENT_REJECTED',
  'PAID',
  'PAID_NEEDS_STOCK',
  'PROCESSING',
  'DELIVERED',
  'COMPLETED',
  'CANCELLED',
  'EXPIRED',
  'REFUND_REQUESTED',
  'REFUNDED',
] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

export type DeliveryMode = 'AUTO' | 'MANUAL';
export type StockPolicy = 'TRACKED' | 'UNLIMITED';
export type OrderTicketStatus = 'PENDING' | 'OPEN' | 'TICKET_CREATION_FAILED' | 'CLOSED';

export const ORDER_STATUS_LABELS_ID: Record<OrderStatus, string> = {
  PENDING_PAYMENT: 'Menunggu Pembayaran',
  PAYMENT_SUBMITTED: 'Bukti Dikirim',
  PAYMENT_REJECTED: 'Pembayaran Ditolak',
  PAID: 'Pembayaran Diverifikasi',
  PAID_NEEDS_STOCK: 'Dibayar — Menunggu Stok',
  PROCESSING: 'Diproses',
  DELIVERED: 'Terkirim',
  COMPLETED: 'Selesai',
  CANCELLED: 'Dibatalkan',
  EXPIRED: 'Kedaluwarsa',
  REFUND_REQUESTED: 'Permintaan Refund',
  REFUNDED: 'Dana Dikembalikan',
};

const ALLOWED_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  PENDING_PAYMENT: ['PAYMENT_SUBMITTED', 'CANCELLED', 'EXPIRED'],
  PAYMENT_SUBMITTED: ['PAID', 'PAYMENT_REJECTED', 'CANCELLED'],
  PAYMENT_REJECTED: ['PAYMENT_SUBMITTED', 'CANCELLED', 'EXPIRED'],
  PAID: ['PROCESSING', 'DELIVERED', 'PAID_NEEDS_STOCK', 'REFUND_REQUESTED'],
  PAID_NEEDS_STOCK: ['DELIVERED', 'PROCESSING', 'REFUND_REQUESTED'],
  PROCESSING: ['DELIVERED', 'REFUND_REQUESTED'],
  DELIVERED: ['COMPLETED', 'REFUND_REQUESTED'],
  COMPLETED: ['REFUND_REQUESTED'],
  CANCELLED: [],
  EXPIRED: [],
  REFUND_REQUESTED: ['REFUNDED', 'PAID', 'PROCESSING', 'DELIVERED', 'COMPLETED'],
  REFUNDED: [],
};

export function canTransitionOrderStatus(from: OrderStatus, to: OrderStatus): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export function assertOrderStatusTransition(from: OrderStatus, to: OrderStatus): void {
  if (!canTransitionOrderStatus(from, to)) {
    throw new ValidationError(
      `Invalid order status transition from ${from} to ${to}`,
      `Status pesanan tidak dapat diubah dari **${ORDER_STATUS_LABELS_ID[from]}** ke **${ORDER_STATUS_LABELS_ID[to]}**.`,
    );
  }
}

export function getOrderStatusLabel(status: OrderStatus): string {
  return ORDER_STATUS_LABELS_ID[status];
}

export function slugifyTicketSegment(raw: string, maxLength: number, fallback: string): string {
  const cleaned = raw
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLength)
    .replace(/-+$/g, '');

  return cleaned || fallback;
}

const PRODUCT_FILLER_WORDS = new Set([
  'via',
  'dan',
  'di',
  'ke',
  'untuk',
  'the',
  'of',
  'to',
  'for',
  'toko',
  'acil',
  'price',
  'pricelist',
  'list',
  'order',
  'paket',
]);

const PRODUCT_WORD_ABBREVIATIONS: Record<string, string> = {
  redfinger: 'rf',
  robux: 'rbx',
  roblox: 'rblx',
  gamepass: 'gp',
  username: 'usr',
  user: 'usr',
  login: 'lgn',
  voucher: 'vcr',
  redeem: 'rdm',
  kode: 'kd',
  code: 'kd',
  nitro: 'ntr',
  spotify: 'spt',
  netflix: 'nflx',
  youtube: 'yt',
  discord: 'dc',
  day: 'd',
  days: 'd',
  hari: 'd',
  week: 'w',
  weeks: 'w',
  minggu: 'w',
  month: 'm',
  months: 'm',
  bulan: 'm',
  year: 'y',
  tahun: 'y',
  vip: 'vip',
  kvip: 'kvip',
  svip: 'svip',
  xv10: 'xv10',
  android: 'and',
};

/**
 * Turns a product name into a compact abbreviation for ticket channel names & order codes.
 * Examples:
 * - "REDFINGER 7 DAY" -> "rf7d"
 * - "ROBUX VIA LOGIN" -> "rbxlgn"
 * - "ROBUX VIA USERNAME" -> "rbxusr"
 * - "ROBUX 1000" -> "rbx1000"
 * - "Joki Blox Fruits" -> "jbf"
 */
export function abbreviateProductName(raw: string): string {
  const normalized = raw
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]+/g, ' ')
    .trim();

  if (!normalized) {
    return 'prd';
  }

  const rawTokens = normalized.split(/\s+/).filter((t) => t.length > 0);
  const meaningful = rawTokens.filter((t) => !PRODUCT_FILLER_WORDS.has(t));
  const tokens = meaningful.length > 0 ? meaningful : rawTokens;

  if (tokens.length === 1) {
    const single = tokens[0] ?? 'prd';
    const mapped = PRODUCT_WORD_ABBREVIATIONS[single];
    return (mapped ?? single.slice(0, 6)) || 'prd';
  }

  const parts: string[] = [];
  for (const token of tokens) {
    const mapped = PRODUCT_WORD_ABBREVIATIONS[token];
    if (mapped) {
      parts.push(mapped);
      continue;
    }
    if (/^\d+[a-z]{0,3}$/.test(token)) {
      parts.push(token.slice(0, 5));
      continue;
    }
    // Generic multi-word token: keep compact initial (or first 3 chars if only 2 tokens)
    parts.push(tokens.length <= 2 ? token.slice(0, 3) : token.slice(0, 1));
  }

  const joined = parts
    .join('')
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 8);

  return joined || 'prd';
}

export function formatOrderCode(params: {
  productName: string;
  customerUsername?: string | null;
  sequenceNumber?: number;
  duplicateSuffix?: number;
}): string {
  const productAbbr = abbreviateProductName(params.productName);
  const userSlug = slugifyTicketSegment(params.customerUsername ?? '', 12, 'buyer');
  const suffix = params.duplicateSuffix;

  if (suffix !== undefined && Number.isSafeInteger(suffix) && suffix >= 2) {
    return `${productAbbr}-${userSlug}-${suffix}`;
  }
  return `${productAbbr}-${userSlug}`;
}
