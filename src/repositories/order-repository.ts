import type { DatabaseSync } from 'node:sqlite';
import type {
  DeliveryMode,
  OrderStatus,
  OrderTicketStatus,
} from '../modules/orders/order-state-machine.js';

export interface OrderRecord {
  id: number;
  orderCode: string;
  guildId: string;
  customerDiscordId: string;
  robloxUserId: string | null;
  productId: number | null;
  variantId: number | null;
  productSnapshot: string;
  variantSnapshot: string | null;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
  currency: 'IDR';
  deliveryMode: DeliveryMode;
  status: OrderStatus;
  paymentMethodId: number | null;
  ticketChannelId: string | null;
  ticketStatus: OrderTicketStatus;
  idempotencyKey: string | null;
  vouchPromptSentAt: string | null;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface OrderStatusHistoryRecord {
  id: number;
  orderId: number;
  fromStatus: OrderStatus | null;
  toStatus: OrderStatus;
  actorId: string;
  reason: string | null;
  createdAt: string;
}

export interface CreateOrderInput {
  orderCode: string;
  guildId: string;
  customerDiscordId: string;
  robloxUserId?: string | null;
  productId: number | null;
  variantId: number | null;
  productSnapshot: string;
  variantSnapshot: string | null;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
  deliveryMode: DeliveryMode;
  status: OrderStatus;
  idempotencyKey?: string | null;
  expiresAt: string;
  actorId: string;
  initialReason?: string | null;
  nowUtc?: string;
}

interface OrderRow {
  id: number;
  order_code: string;
  guild_id: string;
  customer_discord_id: string;
  roblox_user_id: string | null;
  product_id: number | null;
  variant_id: number | null;
  product_snapshot: string;
  variant_snapshot: string | null;
  quantity: number;
  unit_price: number;
  total_price: number;
  currency: 'IDR';
  delivery_mode: DeliveryMode;
  status: OrderStatus;
  payment_method_id: number | null;
  ticket_channel_id: string | null;
  ticket_status: OrderTicketStatus;
  idempotency_key: string | null;
  vouch_prompt_sent_at: string | null;
  expires_at: string;
  created_at: string;
  updated_at: string;
}

interface OrderStatusHistoryRow {
  id: number;
  order_id: number;
  from_status: OrderStatus | null;
  to_status: OrderStatus;
  actor_id: string;
  reason: string | null;
  created_at: string;
}

function mapOrder(row: OrderRow): OrderRecord {
  return {
    id: row.id,
    orderCode: row.order_code,
    guildId: row.guild_id,
    customerDiscordId: row.customer_discord_id,
    robloxUserId: row.roblox_user_id,
    productId: row.product_id,
    variantId: row.variant_id,
    productSnapshot: row.product_snapshot,
    variantSnapshot: row.variant_snapshot,
    quantity: row.quantity,
    unitPrice: row.unit_price,
    totalPrice: row.total_price,
    currency: row.currency,
    deliveryMode: row.delivery_mode,
    status: row.status,
    paymentMethodId: row.payment_method_id,
    ticketChannelId: row.ticket_channel_id,
    ticketStatus: row.ticket_status,
    idempotencyKey: row.idempotency_key,
    vouchPromptSentAt: row.vouch_prompt_sent_at,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapHistory(row: OrderStatusHistoryRow): OrderStatusHistoryRecord {
  return {
    id: row.id,
    orderId: row.order_id,
    fromStatus: row.from_status,
    toStatus: row.to_status,
    actorId: row.actor_id,
    reason: row.reason,
    createdAt: row.created_at,
  };
}

const ORDER_SELECT_COLUMNS = `
  id, order_code, guild_id, customer_discord_id, roblox_user_id,
  product_id, variant_id, product_snapshot, variant_snapshot,
  quantity, unit_price, total_price, currency, delivery_mode,
  status, payment_method_id, ticket_channel_id, ticket_status,
  idempotency_key, vouch_prompt_sent_at, expires_at, created_at, updated_at
`;

export class OrderRepository {
  private readonly db: DatabaseSync;

  public constructor(db: DatabaseSync) {
    this.db = db;
  }

  public create(input: CreateOrderInput): OrderRecord {
    const now = input.nowUtc ?? new Date().toISOString();
    const res = this.db
      .prepare(
        `
        INSERT INTO orders (
          order_code, guild_id, customer_discord_id, roblox_user_id,
          product_id, variant_id, product_snapshot, variant_snapshot,
          quantity, unit_price, total_price, currency, delivery_mode,
          status, ticket_status, idempotency_key, expires_at,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'IDR', ?, ?, 'PENDING', ?, ?, ?, ?)
        `,
      )
      .run(
        input.orderCode,
        input.guildId,
        input.customerDiscordId,
        input.robloxUserId ?? null,
        input.productId,
        input.variantId,
        input.productSnapshot,
        input.variantSnapshot,
        input.quantity,
        input.unitPrice,
        input.totalPrice,
        input.deliveryMode,
        input.status,
        input.idempotencyKey ?? null,
        input.expiresAt,
        now,
        now,
      );

    const orderId = Number(res.lastInsertRowid);
    this.db
      .prepare(
        `
        INSERT INTO order_status_history (
          order_id, from_status, to_status, actor_id, reason, created_at
        ) VALUES (?, NULL, ?, ?, ?, ?)
        `,
      )
      .run(orderId, input.status, input.actorId, input.initialReason ?? 'Order dibuat', now);

    const created = this.findById(orderId);
    if (!created) {
      throw new Error('Failed to reload created order');
    }
    return created;
  }

  public findById(id: number): OrderRecord | null {
    const row = this.db
      .prepare(`SELECT ${ORDER_SELECT_COLUMNS} FROM orders WHERE id = ?`)
      .get(id) as OrderRow | undefined;

    return row ? mapOrder(row) : null;
  }

  public findByOrderCode(orderCode: string): OrderRecord | null {
    const row = this.db
      .prepare(`SELECT ${ORDER_SELECT_COLUMNS} FROM orders WHERE UPPER(order_code) = UPPER(?)`)
      .get(orderCode.trim()) as OrderRow | undefined;

    return row ? mapOrder(row) : null;
  }

  public getNextOrderSequence(guildId: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM orders WHERE guild_id = ?')
      .get(guildId) as { cnt: number } | undefined;

    return Number(row?.cnt ?? 0) + 1;
  }

  public findByIdempotencyKey(idempotencyKey: string): OrderRecord | null {
    const row = this.db
      .prepare(`SELECT ${ORDER_SELECT_COLUMNS} FROM orders WHERE idempotency_key = ?`)
      .get(idempotencyKey) as OrderRow | undefined;

    return row ? mapOrder(row) : null;
  }

  public findByTicketChannelId(ticketChannelId: string): OrderRecord | null {
    const row = this.db
      .prepare(
        `
        SELECT ${ORDER_SELECT_COLUMNS}
        FROM orders
        WHERE ticket_channel_id = ?
        ORDER BY id DESC
        LIMIT 1
        `,
      )
      .get(ticketChannelId) as OrderRow | undefined;

    return row ? mapOrder(row) : null;
  }

  public listByCustomer(guildId: string, customerDiscordId: string, limit = 10): OrderRecord[] {
    const safeLimit = Math.max(1, Math.min(25, Math.trunc(limit)));
    const rows = this.db
      .prepare(
        `
        SELECT ${ORDER_SELECT_COLUMNS}
        FROM orders
        WHERE guild_id = ? AND customer_discord_id = ?
        ORDER BY created_at DESC, id DESC
        LIMIT ?
        `,
      )
      .all(guildId, customerDiscordId, safeLimit) as unknown as OrderRow[];

    return rows.map(mapOrder);
  }

  public updateStatus(params: {
    orderId: number;
    fromStatus: OrderStatus;
    toStatus: OrderStatus;
    actorId: string;
    reason: string | null;
    nowUtc?: string;
  }): OrderRecord {
    const now = params.nowUtc ?? new Date().toISOString();
    const res = this.db
      .prepare(
        `
        UPDATE orders
        SET status = ?, updated_at = ?
        WHERE id = ? AND status = ?
        `,
      )
      .run(params.toStatus, now, params.orderId, params.fromStatus);

    if (res.changes !== 1) {
      throw new Error(
        `Concurrent status change detected for order ${params.orderId} (expected ${params.fromStatus})`,
      );
    }

    this.db
      .prepare(
        `
        INSERT INTO order_status_history (
          order_id, from_status, to_status, actor_id, reason, created_at
        ) VALUES (?, ?, ?, ?, ?, ?)
        `,
      )
      .run(params.orderId, params.fromStatus, params.toStatus, params.actorId, params.reason, now);

    const updated = this.findById(params.orderId);
    if (!updated) {
      throw new Error(`Failed to reload order ${params.orderId} after status update`);
    }
    return updated;
  }

  public updateTicketInfo(params: {
    orderId: number;
    ticketChannelId: string | null;
    ticketStatus: OrderTicketStatus;
    nowUtc?: string;
  }): OrderRecord {
    const now = params.nowUtc ?? new Date().toISOString();
    this.db
      .prepare(
        `
        UPDATE orders
        SET ticket_channel_id = ?, ticket_status = ?, updated_at = ?
        WHERE id = ?
        `,
      )
      .run(params.ticketChannelId, params.ticketStatus, now, params.orderId);

    const updated = this.findById(params.orderId);
    if (!updated) {
      throw new Error(`Failed to reload order ${params.orderId} after ticket update`);
    }
    return updated;
  }

  public markVouchPromptSent(orderId: number, nowUtc?: string): boolean {
    const now = nowUtc ?? new Date().toISOString();
    const res = this.db
      .prepare(
        `
        UPDATE orders
        SET vouch_prompt_sent_at = ?, updated_at = ?
        WHERE id = ? AND vouch_prompt_sent_at IS NULL
        `,
      )
      .run(now, now, orderId);

    return res.changes === 1;
  }

  public listStatusHistory(orderId: number): OrderStatusHistoryRecord[] {
    const rows = this.db
      .prepare(
        `
        SELECT id, order_id, from_status, to_status, actor_id, reason, created_at
        FROM order_status_history
        WHERE order_id = ?
        ORDER BY id ASC
        `,
      )
      .all(orderId) as unknown as OrderStatusHistoryRow[];

    return rows.map(mapHistory);
  }

  public listExpiredPendingOrders(guildId: string, nowUtc: string, limit = 50): OrderRecord[] {
    const safeLimit = Math.max(1, Math.min(100, Math.trunc(limit)));
    const rows = this.db
      .prepare(
        `
        SELECT ${ORDER_SELECT_COLUMNS}
        FROM orders
        WHERE guild_id = ?
          AND status IN ('PENDING_PAYMENT', 'PAYMENT_REJECTED')
          AND expires_at <= ?
        ORDER BY expires_at ASC
        LIMIT ?
        `,
      )
      .all(guildId, nowUtc, safeLimit) as unknown as OrderRow[];

    return rows.map(mapOrder);
  }

  public listPendingOrdersExpiringSoon(
    guildId: string,
    nowUtc: string,
    windowEndUtc: string,
    limit = 50,
  ): OrderRecord[] {
    const safeLimit = Math.max(1, Math.min(100, Math.trunc(limit)));
    const rows = this.db
      .prepare(
        `
        SELECT ${ORDER_SELECT_COLUMNS}
        FROM orders
        WHERE guild_id = ?
          AND status IN ('PENDING_PAYMENT', 'PAYMENT_REJECTED')
          AND ticket_status = 'OPEN'
          AND ticket_channel_id IS NOT NULL
          AND expires_at > ?
          AND expires_at <= ?
        ORDER BY expires_at ASC
        LIMIT ?
        `,
      )
      .all(guildId, nowUtc, windowEndUtc, safeLimit) as unknown as OrderRow[];

    return rows.map(mapOrder);
  }

  public listFinishedOrdersWithOpenTicketsOlderThan(
    guildId: string,
    cutoffUtc: string,
    limit = 25,
  ): OrderRecord[] {
    const safeLimit = Math.max(1, Math.min(100, Math.trunc(limit)));
    const rows = this.db
      .prepare(
        `
        SELECT ${ORDER_SELECT_COLUMNS}
        FROM orders
        WHERE guild_id = ?
          AND status IN ('COMPLETED', 'CANCELLED', 'EXPIRED')
          AND ticket_status = 'OPEN'
          AND ticket_channel_id IS NOT NULL
          AND updated_at <= ?
        ORDER BY updated_at ASC
        LIMIT ?
        `,
      )
      .all(guildId, cutoffUtc, safeLimit) as unknown as OrderRow[];

    return rows.map(mapOrder);
  }
}
