import type { DatabaseSync } from 'node:sqlite';

export type SupportTicketStatus = 'OPEN' | 'CLOSED';

export interface SupportTicketRecord {
  id: number;
  ticketCode: string;
  guildId: string;
  customerDiscordId: string;
  channelId: string;
  topic: string;
  status: SupportTicketStatus;
  openedAt: string;
  closedAt: string | null;
  closedBy: string | null;
}

interface SupportTicketRow {
  id: number;
  ticket_code: string;
  guild_id: string;
  customer_discord_id: string;
  channel_id: string;
  topic: string;
  status: SupportTicketStatus;
  opened_at: string;
  closed_at: string | null;
  closed_by: string | null;
}

function mapSupportTicket(row: SupportTicketRow): SupportTicketRecord {
  return {
    id: row.id,
    ticketCode: row.ticket_code,
    guildId: row.guild_id,
    customerDiscordId: row.customer_discord_id,
    channelId: row.channel_id,
    topic: row.topic,
    status: row.status,
    openedAt: row.opened_at,
    closedAt: row.closed_at,
    closedBy: row.closed_by,
  };
}

export class SupportTicketRepository {
  private readonly db: DatabaseSync;

  public constructor(db: DatabaseSync) {
    this.db = db;
  }

  public create(input: {
    ticketCode: string;
    guildId: string;
    customerDiscordId: string;
    channelId: string;
    topic: string;
    openedAt?: string;
  }): SupportTicketRecord {
    const openedAt = input.openedAt ?? new Date().toISOString();
    const res = this.db
      .prepare(
        `
        INSERT INTO support_tickets (
          ticket_code, guild_id, customer_discord_id, channel_id, topic, status, opened_at
        ) VALUES (?, ?, ?, ?, ?, 'OPEN', ?)
        `,
      )
      .run(
        input.ticketCode,
        input.guildId,
        input.customerDiscordId,
        input.channelId,
        input.topic,
        openedAt,
      );

    const created = this.findById(Number(res.lastInsertRowid));
    if (!created) {
      throw new Error('Failed to reload created support ticket');
    }
    return created;
  }

  public findById(id: number): SupportTicketRecord | null {
    const row = this.db
      .prepare(
        `
        SELECT
          id, ticket_code, guild_id, customer_discord_id, channel_id,
          topic, status, opened_at, closed_at, closed_by
        FROM support_tickets
        WHERE id = ?
        `,
      )
      .get(id) as SupportTicketRow | undefined;

    return row ? mapSupportTicket(row) : null;
  }

  public getNextSupportSequence(guildId: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM support_tickets WHERE guild_id = ?')
      .get(guildId) as { cnt: number } | undefined;

    return Number(row?.cnt ?? 0) + 1;
  }

  public findByTicketCode(ticketCode: string): SupportTicketRecord | null {
    const row = this.db
      .prepare(
        `
        SELECT
          id, ticket_code, guild_id, customer_discord_id, channel_id,
          topic, status, opened_at, closed_at, closed_by
        FROM support_tickets
        WHERE UPPER(ticket_code) = UPPER(?)
        `,
      )
      .get(ticketCode.trim()) as SupportTicketRow | undefined;

    return row ? mapSupportTicket(row) : null;
  }

  public findOpenByCustomer(
    guildId: string,
    customerDiscordId: string,
  ): SupportTicketRecord | null {
    const row = this.db
      .prepare(
        `
        SELECT
          id, ticket_code, guild_id, customer_discord_id, channel_id,
          topic, status, opened_at, closed_at, closed_by
        FROM support_tickets
        WHERE guild_id = ? AND customer_discord_id = ? AND status = 'OPEN'
        ORDER BY id DESC
        LIMIT 1
        `,
      )
      .get(guildId, customerDiscordId) as SupportTicketRow | undefined;

    return row ? mapSupportTicket(row) : null;
  }

  public markClosed(id: number, closedBy: string, closedAt?: string): SupportTicketRecord {
    const now = closedAt ?? new Date().toISOString();
    this.db
      .prepare(
        `
        UPDATE support_tickets
        SET status = 'CLOSED', closed_at = ?, closed_by = ?
        WHERE id = ?
        `,
      )
      .run(now, closedBy, id);

    const updated = this.findById(id);
    if (!updated) {
      throw new Error(`Failed to reload closed support ticket ${id}`);
    }
    return updated;
  }
}
