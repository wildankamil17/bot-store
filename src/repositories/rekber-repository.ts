import type { DatabaseSync } from 'node:sqlite';

export type RekberFeePayer = 'BUYER' | 'SELLER' | 'SPLIT';
export type RekberStatus = 'OPEN' | 'FUNDS_HELD' | 'COMPLETED' | 'CANCELLED';

export interface RekberTicketRecord {
  id: number;
  rekberCode: string;
  guildId: string;
  creatorDiscordId: string;
  buyerDiscordId: string;
  sellerDiscordId: string;
  middlemanDiscordId: string | null;
  itemSummary: string;
  amountIdr: number;
  feeIdr: number;
  feePayer: RekberFeePayer;
  buyerConfirmed: boolean;
  sellerConfirmed: boolean;
  status: RekberStatus;
  ticketChannelId: string | null;
  panelMessageId: string | null;
  closeReason: string | null;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
}

interface RekberTicketRow {
  id: number;
  rekber_code: string;
  guild_id: string;
  creator_discord_id: string;
  buyer_discord_id: string;
  seller_discord_id: string;
  middleman_discord_id: string | null;
  item_summary: string;
  amount_idr: number;
  fee_idr: number;
  fee_payer: RekberFeePayer;
  buyer_confirmed: number;
  seller_confirmed: number;
  status: RekberStatus;
  ticket_channel_id: string | null;
  panel_message_id: string | null;
  close_reason: string | null;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
}

function mapRow(row: RekberTicketRow): RekberTicketRecord {
  return {
    id: row.id,
    rekberCode: row.rekber_code,
    guildId: row.guild_id,
    creatorDiscordId: row.creator_discord_id,
    buyerDiscordId: row.buyer_discord_id,
    sellerDiscordId: row.seller_discord_id,
    middlemanDiscordId: row.middleman_discord_id,
    itemSummary: row.item_summary,
    amountIdr: row.amount_idr,
    feeIdr: row.fee_idr,
    feePayer: row.fee_payer,
    buyerConfirmed: row.buyer_confirmed === 1,
    sellerConfirmed: row.seller_confirmed === 1,
    status: row.status,
    ticketChannelId: row.ticket_channel_id,
    panelMessageId: row.panel_message_id,
    closeReason: row.close_reason,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    closedAt: row.closed_at,
  };
}

export class RekberRepository {
  private readonly db: DatabaseSync;

  public constructor(db: DatabaseSync) {
    this.db = db;
  }

  public create(input: {
    rekberCode: string;
    guildId: string;
    creatorDiscordId: string;
    buyerDiscordId: string;
    sellerDiscordId: string;
    itemSummary: string;
    amountIdr: number;
    feeIdr: number;
    feePayer: RekberFeePayer;
  }): RekberTicketRecord {
    const now = new Date().toISOString();
    const res = this.db
      .prepare(
        `INSERT INTO rekber_tickets (
          rekber_code, guild_id, creator_discord_id, buyer_discord_id, seller_discord_id,
          item_summary, amount_idr, fee_idr, fee_payer, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?, ?)`,
      )
      .run(
        input.rekberCode,
        input.guildId,
        input.creatorDiscordId,
        input.buyerDiscordId,
        input.sellerDiscordId,
        input.itemSummary,
        input.amountIdr,
        input.feeIdr,
        input.feePayer,
        now,
        now,
      );

    const created = this.findById(Number(res.lastInsertRowid));
    if (!created) {
      throw new Error('Failed to reload created rekber ticket');
    }
    return created;
  }

  public findById(id: number): RekberTicketRecord | null {
    const row = this.db.prepare(`SELECT * FROM rekber_tickets WHERE id = ?`).get(id) as
      RekberTicketRow | undefined;
    return row ? mapRow(row) : null;
  }

  public findByCode(rekberCode: string): RekberTicketRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM rekber_tickets WHERE rekber_code = ?`)
      .get(rekberCode) as RekberTicketRow | undefined;
    return row ? mapRow(row) : null;
  }

  public listRecent(guildId: string, limit = 15): RekberTicketRecord[] {
    const safeLimit = Math.max(1, Math.min(50, limit));
    const rows = this.db
      .prepare(
        `SELECT * FROM rekber_tickets
         WHERE guild_id = ?
         ORDER BY created_at DESC, id DESC
         LIMIT ?`,
      )
      .all(guildId, safeLimit) as unknown as RekberTicketRow[];
    return rows.map(mapRow);
  }

  public countOpenForUser(guildId: string, discordUserId: string): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM rekber_tickets
         WHERE guild_id = ?
           AND status IN ('OPEN', 'FUNDS_HELD')
           AND (creator_discord_id = ? OR buyer_discord_id = ? OR seller_discord_id = ?)`,
      )
      .get(guildId, discordUserId, discordUserId, discordUserId) as { cnt: number };
    return Number(row.cnt);
  }

  public setChannelInfo(
    id: number,
    ticketChannelId: string,
    panelMessageId: string | null,
  ): RekberTicketRecord | null {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE rekber_tickets
         SET ticket_channel_id = ?, panel_message_id = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(ticketChannelId, panelMessageId, now, id);
    return this.findById(id);
  }

  public claimMiddleman(id: number, middlemanDiscordId: string): RekberTicketRecord | null {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE rekber_tickets
         SET middleman_discord_id = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(middlemanDiscordId, now, id);
    return this.findById(id);
  }

  public markFundsHeld(id: number, middlemanDiscordId: string): RekberTicketRecord | null {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE rekber_tickets
         SET status = 'FUNDS_HELD',
             middleman_discord_id = COALESCE(middleman_discord_id, ?),
             updated_at = ?
         WHERE id = ?`,
      )
      .run(middlemanDiscordId, now, id);
    return this.findById(id);
  }

  public setPartyConfirmation(id: number, party: 'BUYER' | 'SELLER'): RekberTicketRecord | null {
    const now = new Date().toISOString();
    const column = party === 'BUYER' ? 'buyer_confirmed' : 'seller_confirmed';
    this.db
      .prepare(`UPDATE rekber_tickets SET ${column} = 1, updated_at = ? WHERE id = ?`)
      .run(now, id);
    return this.findById(id);
  }

  public markClosed(
    id: number,
    status: 'COMPLETED' | 'CANCELLED',
    reason: string | null,
  ): RekberTicketRecord | null {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE rekber_tickets
         SET status = ?, close_reason = ?, closed_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(status, reason, now, now, id);
    return this.findById(id);
  }
}
