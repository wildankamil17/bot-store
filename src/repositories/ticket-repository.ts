import type { DatabaseSync } from 'node:sqlite';
import type { DeliveryMode, OrderStatus } from '../modules/orders/order-state-machine.js';

export type TicketRecordStatus = 'OPEN' | 'CREATION_FAILED' | 'LOCKED' | 'CLOSED';

export interface TicketRecord {
  id: number;
  orderId: number;
  channelId: string | null;
  status: TicketRecordStatus;
  openedAt: string;
  closedAt: string | null;
  closedBy: string | null;
  claimedBy: string | null;
  claimedAt: string | null;
}

export interface OpenOrderTicketQueueRow {
  ticketId: number;
  orderId: number;
  orderCode: string;
  customerDiscordId: string;
  productSnapshot: string;
  variantSnapshot: string | null;
  totalPrice: number;
  deliveryMode: DeliveryMode;
  orderStatus: OrderStatus;
  channelId: string | null;
  openedAt: string;
  claimedBy: string | null;
  claimedAt: string | null;
}

export interface TicketClaimStatRow {
  staffDiscordId: string;
  totalClaimed: number;
  openCount: number;
  closedCount: number;
}

interface TicketRow {
  id: number;
  order_id: number;
  channel_id: string | null;
  status: TicketRecordStatus;
  opened_at: string;
  closed_at: string | null;
  closed_by: string | null;
  claimed_by: string | null;
  claimed_at: string | null;
}

function mapTicket(row: TicketRow): TicketRecord {
  return {
    id: row.id,
    orderId: row.order_id,
    channelId: row.channel_id,
    status: row.status,
    openedAt: row.opened_at,
    closedAt: row.closed_at,
    closedBy: row.closed_by,
    claimedBy: row.claimed_by,
    claimedAt: row.claimed_at,
  };
}

const TICKET_SELECT_COLUMNS = `
  id, order_id, channel_id, status, opened_at, closed_at, closed_by, claimed_by, claimed_at
`;

export class TicketRepository {
  private readonly db: DatabaseSync;

  public constructor(db: DatabaseSync) {
    this.db = db;
  }

  public findByOrderId(orderId: number): TicketRecord | null {
    const row = this.db
      .prepare(
        `
        SELECT ${TICKET_SELECT_COLUMNS}
        FROM tickets
        WHERE order_id = ?
        `,
      )
      .get(orderId) as TicketRow | undefined;

    return row ? mapTicket(row) : null;
  }

  public findByChannelId(channelId: string): TicketRecord | null {
    const row = this.db
      .prepare(
        `
        SELECT ${TICKET_SELECT_COLUMNS}
        FROM tickets
        WHERE channel_id = ?
        `,
      )
      .get(channelId) as TicketRow | undefined;

    return row ? mapTicket(row) : null;
  }

  public upsertTicket(input: {
    orderId: number;
    channelId: string | null;
    status: TicketRecordStatus;
    openedAt?: string;
  }): TicketRecord {
    const openedAt = input.openedAt ?? new Date().toISOString();

    this.db
      .prepare(
        `
        INSERT INTO tickets (order_id, channel_id, status, opened_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(order_id) DO UPDATE SET
          channel_id = COALESCE(excluded.channel_id, tickets.channel_id),
          status = excluded.status
        `,
      )
      .run(input.orderId, input.channelId, input.status, openedAt);

    const saved = this.findByOrderId(input.orderId);
    if (!saved) {
      throw new Error(`Failed to reload ticket for order ${input.orderId}`);
    }
    return saved;
  }

  public claimTicket(params: {
    orderId: number;
    claimedBy: string;
    claimedAt?: string;
  }): TicketRecord {
    const claimedAt = params.claimedAt ?? new Date().toISOString();

    this.db
      .prepare(
        `
        UPDATE tickets
        SET claimed_by = ?, claimed_at = ?
        WHERE order_id = ?
        `,
      )
      .run(params.claimedBy, claimedAt, params.orderId);

    const saved = this.findByOrderId(params.orderId);
    if (!saved) {
      throw new Error(`Failed to reload ticket for order ${params.orderId} after claim`);
    }
    return saved;
  }

  public unclaimTicket(orderId: number): TicketRecord {
    this.db
      .prepare(
        `
        UPDATE tickets
        SET claimed_by = NULL, claimed_at = NULL
        WHERE order_id = ?
        `,
      )
      .run(orderId);

    const saved = this.findByOrderId(orderId);
    if (!saved) {
      throw new Error(`Failed to reload ticket for order ${orderId} after unclaim`);
    }
    return saved;
  }

  public markClosed(params: {
    orderId: number;
    closedBy: string;
    closedAt?: string;
  }): TicketRecord {
    const closedAt = params.closedAt ?? new Date().toISOString();

    this.db
      .prepare(
        `
        UPDATE tickets
        SET status = 'CLOSED', closed_at = ?, closed_by = ?
        WHERE order_id = ?
        `,
      )
      .run(closedAt, params.closedBy, params.orderId);

    const saved = this.findByOrderId(params.orderId);
    if (!saved) {
      throw new Error(`Failed to reload ticket for order ${params.orderId} after close`);
    }
    return saved;
  }

  public listOpenOrderTickets(params: {
    guildId: string;
    includeAuto: boolean;
    limit?: number;
  }): OpenOrderTicketQueueRow[] {
    const safeLimit = Math.max(1, Math.min(50, Math.trunc(params.limit ?? 25)));
    const modeFilter = params.includeAuto ? '' : "AND o.delivery_mode = 'MANUAL'";
    const rows = this.db
      .prepare(
        `
        SELECT
          t.id AS ticket_id,
          o.id AS order_id,
          o.order_code AS order_code,
          o.customer_discord_id AS customer_discord_id,
          o.product_snapshot AS product_snapshot,
          o.variant_snapshot AS variant_snapshot,
          o.total_price AS total_price,
          o.delivery_mode AS delivery_mode,
          o.status AS order_status,
          t.channel_id AS channel_id,
          t.opened_at AS opened_at,
          t.claimed_by AS claimed_by,
          t.claimed_at AS claimed_at
        FROM tickets t
        INNER JOIN orders o ON o.id = t.order_id
        WHERE o.guild_id = ?
          AND t.status = 'OPEN'
          ${modeFilter}
        ORDER BY (t.claimed_by IS NOT NULL) ASC, t.opened_at ASC
        LIMIT ?
        `,
      )
      .all(params.guildId, safeLimit) as Array<{
      ticket_id: number;
      order_id: number;
      order_code: string;
      customer_discord_id: string;
      product_snapshot: string;
      variant_snapshot: string | null;
      total_price: number;
      delivery_mode: DeliveryMode;
      order_status: OrderStatus;
      channel_id: string | null;
      opened_at: string;
      claimed_by: string | null;
      claimed_at: string | null;
    }>;

    return rows.map((row) => ({
      ticketId: Number(row.ticket_id),
      orderId: Number(row.order_id),
      orderCode: row.order_code,
      customerDiscordId: row.customer_discord_id,
      productSnapshot: row.product_snapshot,
      variantSnapshot: row.variant_snapshot,
      totalPrice: Number(row.total_price),
      deliveryMode: row.delivery_mode,
      orderStatus: row.order_status,
      channelId: row.channel_id,
      openedAt: row.opened_at,
      claimedBy: row.claimed_by,
      claimedAt: row.claimed_at,
    }));
  }

  public listClaimStats(params: {
    guildId: string;
    includeAuto: boolean;
    sinceIsoUtc?: string;
  }): TicketClaimStatRow[] {
    const modeFilter = params.includeAuto ? '' : "AND o.delivery_mode = 'MANUAL'";
    const sinceFilter = params.sinceIsoUtc ? 'AND t.claimed_at >= ?' : '';
    const queryParams: Array<string> = params.sinceIsoUtc
      ? [params.guildId, params.sinceIsoUtc]
      : [params.guildId];

    const rows = this.db
      .prepare(
        `
        SELECT
          t.claimed_by AS staff_discord_id,
          COUNT(*) AS total_claimed,
          COALESCE(SUM(CASE WHEN t.status = 'OPEN' THEN 1 ELSE 0 END), 0) AS open_count,
          COALESCE(SUM(CASE WHEN t.status = 'CLOSED' OR o.status IN ('DELIVERED', 'COMPLETED') THEN 1 ELSE 0 END), 0) AS closed_count
        FROM tickets t
        INNER JOIN orders o ON o.id = t.order_id
        WHERE o.guild_id = ?
          AND t.claimed_by IS NOT NULL
          ${modeFilter}
          ${sinceFilter}
        GROUP BY t.claimed_by
        ORDER BY total_claimed DESC, closed_count DESC
        `,
      )
      .all(...queryParams) as Array<{
      staff_discord_id: string;
      total_claimed: number;
      open_count: number;
      closed_count: number;
    }>;

    return rows.map((row) => ({
      staffDiscordId: row.staff_discord_id,
      totalClaimed: Number(row.total_claimed),
      openCount: Number(row.open_count),
      closedCount: Number(row.closed_count),
    }));
  }
}
