import type { DatabaseSync } from 'node:sqlite';
import type { OrderStatus } from '../modules/orders/order-state-machine.js';
import type { OrderRecord } from './order-repository.js';

export interface TopSpenderRecord {
  customerDiscordId: string;
  totalSpentIdr: number;
  orderCount: number;
}

export interface CustomerSpendStatsRecord {
  totalSpentIdr: number;
  totalOrdersCount: number;
  paidOrdersCount: number;
  completedOrdersCount: number;
  autoDeliverableOrdersCount: number;
  firstOrderAt: string | null;
  lastOrderAt: string | null;
  spenderRank: number | null;
  totalSpendersCount: number;
}

export interface TransactionReportSummary {
  totalOrders: number;
  paidOrdersCount: number;
  completedOrdersCount: number;
  pendingReviewCount: number;
  needsStockCount: number;
  processingCount: number;
  grossPaidRevenueIdr: number;
  refundedTotalIdr: number;
  countsByStatus: ReadonlyMap<OrderStatus, number>;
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
  delivery_mode: 'AUTO' | 'MANUAL';
  status: OrderStatus;
  payment_method_id: number | null;
  ticket_channel_id: string | null;
  ticket_status: 'PENDING' | 'OPEN' | 'TICKET_CREATION_FAILED' | 'CLOSED';
  idempotency_key: string | null;
  vouch_prompt_sent_at: string | null;
  expires_at: string;
  created_at: string;
  updated_at: string;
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

export class ReportRepository {
  private readonly db: DatabaseSync;

  public constructor(db: DatabaseSync) {
    this.db = db;
  }

  public getSummary(guildId: string, sinceIsoUtc?: string): TransactionReportSummary {
    const whereClause = sinceIsoUtc
      ? 'WHERE guild_id = ? AND created_at >= ?'
      : 'WHERE guild_id = ?';
    const params = sinceIsoUtc ? [guildId, sinceIsoUtc] : [guildId];

    const statusRows = this.db
      .prepare(
        `
        SELECT status, COUNT(*) AS cnt, COALESCE(SUM(total_price), 0) AS sum_price
        FROM orders
        ${whereClause}
        GROUP BY status
        `,
      )
      .all(...params) as unknown as Array<{ status: OrderStatus; cnt: number; sum_price: number }>;

    const countsByStatus = new Map<OrderStatus, number>();
    let totalOrders = 0;
    let paidOrdersCount = 0;
    let completedOrdersCount = 0;
    let pendingReviewCount = 0;
    let needsStockCount = 0;
    let processingCount = 0;
    let grossPaidRevenueIdr = 0;
    let refundedTotalIdr = 0;

    for (const row of statusRows) {
      const count = Number(row.cnt);
      const sum = Number(row.sum_price);
      countsByStatus.set(row.status, count);
      totalOrders += count;

      if (row.status === 'PAYMENT_SUBMITTED') pendingReviewCount += count;
      if (row.status === 'PAID_NEEDS_STOCK') needsStockCount += count;
      if (row.status === 'PROCESSING') processingCount += count;
      if (row.status === 'COMPLETED') completedOrdersCount += count;
      if (row.status === 'REFUNDED') refundedTotalIdr += sum;

      if (
        row.status === 'PAID' ||
        row.status === 'PAID_NEEDS_STOCK' ||
        row.status === 'PROCESSING' ||
        row.status === 'DELIVERED' ||
        row.status === 'COMPLETED'
      ) {
        paidOrdersCount += count;
        grossPaidRevenueIdr += sum;
      }
    }

    return {
      totalOrders,
      paidOrdersCount,
      completedOrdersCount,
      pendingReviewCount,
      needsStockCount,
      processingCount,
      grossPaidRevenueIdr,
      refundedTotalIdr,
      countsByStatus,
    };
  }

  public listOrders(params: {
    guildId: string;
    status?: OrderStatus;
    deliveryMode?: 'AUTO' | 'MANUAL';
    limit?: number;
  }): OrderRecord[] {
    const safeLimit = Math.max(1, Math.min(25, Math.trunc(params.limit ?? 15)));
    const conditions = ['guild_id = ?'];
    const queryParams: Array<string | number> = [params.guildId];
    if (params.status) {
      conditions.push('status = ?');
      queryParams.push(params.status);
    }
    if (params.deliveryMode) {
      conditions.push('delivery_mode = ?');
      queryParams.push(params.deliveryMode);
    }
    queryParams.push(safeLimit);
    const whereClause = `WHERE ${conditions.join(' AND ')}`;

    const rows = this.db
      .prepare(
        `
        SELECT
          id, order_code, guild_id, customer_discord_id, roblox_user_id,
          product_id, variant_id, product_snapshot, variant_snapshot,
          quantity, unit_price, total_price, currency, delivery_mode,
          status, payment_method_id, ticket_channel_id, ticket_status,
          idempotency_key, vouch_prompt_sent_at, expires_at, created_at, updated_at
        FROM orders
        ${whereClause}
        ORDER BY created_at DESC, id DESC
        LIMIT ?
        `,
      )
      .all(...queryParams) as unknown as OrderRow[];

    return rows.map(mapOrder);
  }

  public listTopSpenders(guildId: string, limit = 10): TopSpenderRecord[] {
    const safeLimit = Math.max(1, Math.min(25, Math.trunc(limit)));
    const rows = this.db
      .prepare(
        `
        SELECT
          customer_discord_id,
          COALESCE(SUM(total_price), 0) AS total_spent_idr,
          COUNT(*) AS order_count
        FROM orders
        WHERE guild_id = ?
          AND status IN ('PAID', 'PAID_NEEDS_STOCK', 'PROCESSING', 'DELIVERED', 'COMPLETED')
        GROUP BY customer_discord_id
        ORDER BY total_spent_idr DESC, order_count DESC, customer_discord_id ASC
        LIMIT ?
        `,
      )
      .all(guildId, safeLimit) as unknown as Array<{
      customer_discord_id: string;
      total_spent_idr: number;
      order_count: number;
    }>;

    return rows.map((row) => ({
      customerDiscordId: row.customer_discord_id,
      totalSpentIdr: Number(row.total_spent_idr),
      orderCount: Number(row.order_count),
    }));
  }

  public getCustomerTotalSpentIdr(guildId: string, customerDiscordId: string): number {
    const row = this.db
      .prepare(
        `
        SELECT COALESCE(SUM(total_price), 0) AS total_spent_idr
        FROM orders
        WHERE guild_id = ?
          AND customer_discord_id = ?
          AND status IN ('PAID', 'PAID_NEEDS_STOCK', 'PROCESSING', 'DELIVERED', 'COMPLETED')
        `,
      )
      .get(guildId, customerDiscordId) as { total_spent_idr: number } | undefined;

    return Number(row?.total_spent_idr ?? 0);
  }

  public getCustomerSpendStats(
    guildId: string,
    customerDiscordId: string,
  ): CustomerSpendStatsRecord {
    const row = this.db
      .prepare(
        `
        SELECT
          COUNT(*) AS total_orders,
          COALESCE(SUM(CASE WHEN status IN ('PAID', 'PAID_NEEDS_STOCK', 'PROCESSING', 'DELIVERED', 'COMPLETED') THEN 1 ELSE 0 END), 0) AS paid_orders,
          COALESCE(SUM(CASE WHEN status IN ('PAID', 'PAID_NEEDS_STOCK', 'PROCESSING', 'DELIVERED', 'COMPLETED') THEN total_price ELSE 0 END), 0) AS total_spent_idr,
          COALESCE(SUM(CASE WHEN status IN ('DELIVERED', 'COMPLETED') THEN 1 ELSE 0 END), 0) AS completed_orders,
          COALESCE(SUM(CASE WHEN delivery_mode = 'AUTO' AND status IN ('DELIVERED', 'COMPLETED') THEN 1 ELSE 0 END), 0) AS auto_deliverable_orders,
          MIN(created_at) AS first_order_at,
          MAX(created_at) AS last_order_at
        FROM orders
        WHERE guild_id = ? AND customer_discord_id = ?
        `,
      )
      .get(guildId, customerDiscordId) as
      | {
          total_orders: number;
          paid_orders: number;
          total_spent_idr: number;
          completed_orders: number;
          auto_deliverable_orders: number;
          first_order_at: string | null;
          last_order_at: string | null;
        }
      | undefined;

    const totalOrdersCount = Number(row?.total_orders ?? 0);
    const paidOrdersCount = Number(row?.paid_orders ?? 0);
    const totalSpentIdr = Number(row?.total_spent_idr ?? 0);
    const completedOrdersCount = Number(row?.completed_orders ?? 0);
    const autoDeliverableOrdersCount = Number(row?.auto_deliverable_orders ?? 0);

    let spenderRank: number | null = null;
    let totalSpendersCount = 0;

    if (paidOrdersCount > 0) {
      const rankRow = this.db
        .prepare(
          `
          WITH spender_totals AS (
            SELECT
              customer_discord_id,
              COALESCE(SUM(total_price), 0) AS total_spent_idr,
              COUNT(*) AS order_count
            FROM orders
            WHERE guild_id = ?
              AND status IN ('PAID', 'PAID_NEEDS_STOCK', 'PROCESSING', 'DELIVERED', 'COMPLETED')
            GROUP BY customer_discord_id
          )
          SELECT
            COUNT(*) AS total_spenders,
            COALESCE(SUM(CASE
              WHEN total_spent_idr > ?
                OR (total_spent_idr = ? AND order_count > ?)
                OR (total_spent_idr = ? AND order_count = ? AND customer_discord_id < ?)
              THEN 1 ELSE 0 END), 0) AS higher_count
          FROM spender_totals
          `,
        )
        .get(
          guildId,
          totalSpentIdr,
          totalSpentIdr,
          paidOrdersCount,
          totalSpentIdr,
          paidOrdersCount,
          customerDiscordId,
        ) as { total_spenders: number; higher_count: number } | undefined;

      totalSpendersCount = Number(rankRow?.total_spenders ?? 0);
      if (totalSpendersCount > 0) {
        spenderRank = Number(rankRow?.higher_count ?? 0) + 1;
      }
    }

    return {
      totalSpentIdr,
      totalOrdersCount,
      paidOrdersCount,
      completedOrdersCount,
      autoDeliverableOrdersCount,
      firstOrderAt: row?.first_order_at ?? null,
      lastOrderAt: row?.last_order_at ?? null,
      spenderRank,
      totalSpendersCount,
    };
  }
}
