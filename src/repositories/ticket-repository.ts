import type { DatabaseSync } from 'node:sqlite';

export type TicketRecordStatus = 'OPEN' | 'CREATION_FAILED' | 'LOCKED' | 'CLOSED';

export interface TicketRecord {
  id: number;
  orderId: number;
  channelId: string | null;
  status: TicketRecordStatus;
  openedAt: string;
  closedAt: string | null;
  closedBy: string | null;
}

interface TicketRow {
  id: number;
  order_id: number;
  channel_id: string | null;
  status: TicketRecordStatus;
  opened_at: string;
  closed_at: string | null;
  closed_by: string | null;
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
  };
}

export class TicketRepository {
  private readonly db: DatabaseSync;

  public constructor(db: DatabaseSync) {
    this.db = db;
  }

  public findByOrderId(orderId: number): TicketRecord | null {
    const row = this.db
      .prepare(
        `
        SELECT id, order_id, channel_id, status, opened_at, closed_at, closed_by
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
        SELECT id, order_id, channel_id, status, opened_at, closed_at, closed_by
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
}
