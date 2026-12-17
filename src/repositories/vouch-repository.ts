import type { DatabaseSync } from 'node:sqlite';

export interface VouchRecord {
  id: number;
  reviewNumber: number;
  guildId: string;
  orderId: number;
  customerDiscordId: string;
  staffDiscordId: string | null;
  productSnapshot: string;
  amountIdr: number;
  rating: number;
  comment: string;
  messageId: string | null;
  channelId: string | null;
  createdAt: string;
}

interface VouchRow {
  id: number;
  review_number: number;
  guild_id: string;
  order_id: number;
  customer_discord_id: string;
  staff_discord_id: string | null;
  product_snapshot: string;
  amount_idr: number;
  rating: number;
  comment: string;
  message_id: string | null;
  channel_id: string | null;
  created_at: string;
}

function mapVouch(row: VouchRow): VouchRecord {
  return {
    id: row.id,
    reviewNumber: row.review_number,
    guildId: row.guild_id,
    orderId: row.order_id,
    customerDiscordId: row.customer_discord_id,
    staffDiscordId: row.staff_discord_id,
    productSnapshot: row.product_snapshot,
    amountIdr: row.amount_idr,
    rating: row.rating,
    comment: row.comment,
    messageId: row.message_id,
    channelId: row.channel_id,
    createdAt: row.created_at,
  };
}

export interface CustomerVouchSummary {
  vouchCount: number;
  averageRating: number;
  vouchedOrderIds: number[];
}

export class VouchRepository {
  private readonly db: DatabaseSync;

  public constructor(db: DatabaseSync) {
    this.db = db;
  }

  public getNextReviewNumber(guildId: string): number {
    const row = this.db
      .prepare('SELECT COALESCE(MAX(review_number), 0) AS max_num FROM vouches WHERE guild_id = ?')
      .get(guildId) as { max_num: number } | undefined;

    return Number(row?.max_num ?? 0) + 1;
  }

  public create(input: {
    reviewNumber: number;
    guildId: string;
    orderId: number;
    customerDiscordId: string;
    staffDiscordId: string | null;
    productSnapshot: string;
    amountIdr: number;
    rating: number;
    comment: string;
    createdAt?: string;
  }): VouchRecord {
    const createdAt = input.createdAt ?? new Date().toISOString();
    const res = this.db
      .prepare(
        `
        INSERT INTO vouches (
          review_number, guild_id, order_id, customer_discord_id, staff_discord_id,
          product_snapshot, amount_idr, rating, comment, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
      )
      .run(
        input.reviewNumber,
        input.guildId,
        input.orderId,
        input.customerDiscordId,
        input.staffDiscordId,
        input.productSnapshot,
        input.amountIdr,
        input.rating,
        input.comment,
        createdAt,
      );

    const created = this.findById(Number(res.lastInsertRowid));
    if (!created) {
      throw new Error('Failed to reload created vouch');
    }
    return created;
  }

  public findById(id: number): VouchRecord | null {
    const row = this.db
      .prepare(
        `
        SELECT
          id, review_number, guild_id, order_id, customer_discord_id, staff_discord_id,
          product_snapshot, amount_idr, rating, comment, message_id, channel_id, created_at
        FROM vouches
        WHERE id = ?
        `,
      )
      .get(id) as VouchRow | undefined;

    return row ? mapVouch(row) : null;
  }

  public findByOrderId(orderId: number): VouchRecord | null {
    const row = this.db
      .prepare(
        `
        SELECT
          id, review_number, guild_id, order_id, customer_discord_id, staff_discord_id,
          product_snapshot, amount_idr, rating, comment, message_id, channel_id, created_at
        FROM vouches
        WHERE order_id = ?
        `,
      )
      .get(orderId) as VouchRow | undefined;

    return row ? mapVouch(row) : null;
  }

  public attachPublishedMessage(id: number, channelId: string, messageId: string): VouchRecord {
    this.db
      .prepare('UPDATE vouches SET channel_id = ?, message_id = ? WHERE id = ?')
      .run(channelId, messageId, id);

    const updated = this.findById(id);
    if (!updated) {
      throw new Error(`Failed to reload vouch ${id}`);
    }
    return updated;
  }

  public listRecent(guildId: string, limit = 10): VouchRecord[] {
    const safeLimit = Math.max(1, Math.min(25, Math.trunc(limit)));
    const rows = this.db
      .prepare(
        `
        SELECT
          id, review_number, guild_id, order_id, customer_discord_id, staff_discord_id,
          product_snapshot, amount_idr, rating, comment, message_id, channel_id, created_at
        FROM vouches
        WHERE guild_id = ?
        ORDER BY review_number DESC
        LIMIT ?
        `,
      )
      .all(guildId, safeLimit) as unknown as VouchRow[];

    return rows.map(mapVouch);
  }

  public getGuildStats(guildId: string): { totalCount: number; averageRating: number } {
    const row = this.db
      .prepare(
        `
        SELECT
          COUNT(*) AS total_count,
          COALESCE(AVG(rating), 0) AS avg_rating
        FROM vouches
        WHERE guild_id = ?
        `,
      )
      .get(guildId) as { total_count: number; avg_rating: number } | undefined;

    return {
      totalCount: Number(row?.total_count ?? 0),
      averageRating: Number(row?.avg_rating ?? 0),
    };
  }

  public getCustomerVouchSummary(guildId: string, customerDiscordId: string): CustomerVouchSummary {
    const rows = this.db
      .prepare(
        `
        SELECT order_id, rating
        FROM vouches
        WHERE guild_id = ? AND customer_discord_id = ?
        ORDER BY id DESC
        `,
      )
      .all(guildId, customerDiscordId) as Array<{ order_id: number; rating: number }>;

    if (rows.length === 0) {
      return { vouchCount: 0, averageRating: 0, vouchedOrderIds: [] };
    }

    let ratingSum = 0;
    const vouchedOrderIds: number[] = [];
    for (const row of rows) {
      ratingSum += Number(row.rating);
      vouchedOrderIds.push(Number(row.order_id));
    }

    return {
      vouchCount: rows.length,
      averageRating: ratingSum / rows.length,
      vouchedOrderIds,
    };
  }
}
