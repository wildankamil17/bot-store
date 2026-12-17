import type { DatabaseSync } from 'node:sqlite';

export interface RestockSubscriptionRecord {
  id: number;
  guildId: string;
  userDiscordId: string;
  productId: number;
  variantId: number | null;
  createdAt: string;
  notifiedAt: string | null;
}

export interface ActiveRestockSubscriptionDetail {
  id: number;
  productId: number;
  variantId: number | null;
  productName: string;
  variantName: string | null;
  effectivePrice: number;
  createdAt: string;
}

interface RestockSubscriptionRow {
  id: number;
  guild_id: string;
  user_discord_id: string;
  product_id: number;
  variant_id: number | null;
  created_at: string;
  notified_at: string | null;
}

function mapRow(row: RestockSubscriptionRow): RestockSubscriptionRecord {
  return {
    id: row.id,
    guildId: row.guild_id,
    userDiscordId: row.user_discord_id,
    productId: row.product_id,
    variantId: row.variant_id,
    createdAt: row.created_at,
    notifiedAt: row.notified_at,
  };
}

export class RestockSubscriptionRepository {
  private readonly db: DatabaseSync;

  public constructor(db: DatabaseSync) {
    this.db = db;
  }

  public isSubscribed(params: {
    guildId: string;
    userDiscordId: string;
    productId: number;
    variantId: number | null;
  }): boolean {
    const variantKey = params.variantId ?? 0;
    const row = this.db
      .prepare(
        `
        SELECT 1 AS ok
        FROM restock_subscriptions
        WHERE guild_id = ?
          AND user_discord_id = ?
          AND product_id = ?
          AND variant_key = ?
          AND notified_at IS NULL
        LIMIT 1
        `,
      )
      .get(params.guildId, params.userDiscordId, params.productId, variantKey) as
      { ok: number } | undefined;

    return row !== undefined;
  }

  public toggleSubscription(params: {
    guildId: string;
    userDiscordId: string;
    productId: number;
    variantId: number | null;
    nowUtc?: string;
  }): { subscribed: boolean } {
    const variantKey = params.variantId ?? 0;
    const existing = this.db
      .prepare(
        `
        SELECT id, notified_at
        FROM restock_subscriptions
        WHERE guild_id = ?
          AND user_discord_id = ?
          AND product_id = ?
          AND variant_key = ?
        LIMIT 1
        `,
      )
      .get(params.guildId, params.userDiscordId, params.productId, variantKey) as
      { id: number; notified_at: string | null } | undefined;

    if (existing && existing.notified_at === null) {
      this.db.prepare('DELETE FROM restock_subscriptions WHERE id = ?').run(existing.id);
      return { subscribed: false };
    }

    const now = params.nowUtc ?? new Date().toISOString();
    this.db
      .prepare(
        `
        INSERT INTO restock_subscriptions (
          guild_id, user_discord_id, product_id, variant_id, variant_key, created_at, notified_at
        )
        VALUES (?, ?, ?, ?, ?, ?, NULL)
        ON CONFLICT (guild_id, user_discord_id, product_id, variant_key)
        DO UPDATE SET
          variant_id = excluded.variant_id,
          created_at = excluded.created_at,
          notified_at = NULL
        `,
      )
      .run(
        params.guildId,
        params.userDiscordId,
        params.productId,
        params.variantId,
        variantKey,
        now,
      );

    return { subscribed: true };
  }

  public listPendingSubscribers(params: {
    guildId: string;
    productId: number;
    variantId: number | null;
  }): RestockSubscriptionRecord[] {
    const variantKey = params.variantId ?? 0;
    const rows = this.db
      .prepare(
        `
        SELECT id, guild_id, user_discord_id, product_id, variant_id, created_at, notified_at
        FROM restock_subscriptions
        WHERE guild_id = ?
          AND product_id = ?
          AND variant_key = ?
          AND notified_at IS NULL
        ORDER BY id ASC
        `,
      )
      .all(params.guildId, params.productId, variantKey) as unknown as RestockSubscriptionRow[];

    return rows.map(mapRow);
  }

  public listActiveKeysForUser(guildId: string, userDiscordId: string): Set<string> {
    const rows = this.db
      .prepare(
        `
        SELECT product_id, variant_key
        FROM restock_subscriptions
        WHERE guild_id = ?
          AND user_discord_id = ?
          AND notified_at IS NULL
        `,
      )
      .all(guildId, userDiscordId) as Array<{ product_id: number; variant_key: number }>;

    const keys = new Set<string>();
    for (const row of rows) {
      keys.add(`${row.product_id}_${row.variant_key}`);
    }
    return keys;
  }

  public countPendingByProductVariant(guildId: string): Map<string, number> {
    const rows = this.db
      .prepare(
        `
        SELECT product_id, variant_key, COUNT(*) AS cnt
        FROM restock_subscriptions
        WHERE guild_id = ?
          AND notified_at IS NULL
        GROUP BY product_id, variant_key
        `,
      )
      .all(guildId) as Array<{ product_id: number; variant_key: number; cnt: number }>;

    const counts = new Map<string, number>();
    for (const row of rows) {
      counts.set(`${row.product_id}_${row.variant_key}`, Number(row.cnt));
    }
    return counts;
  }

  public markNotified(ids: readonly number[], notifiedAt?: string): void {
    if (ids.length === 0) {
      return;
    }
    const now = notifiedAt ?? new Date().toISOString();
    const stmt = this.db.prepare('UPDATE restock_subscriptions SET notified_at = ? WHERE id = ?');
    for (const id of ids) {
      stmt.run(now, id);
    }
  }

  public listActiveDetailsForUser(
    guildId: string,
    userDiscordId: string,
    limit = 10,
  ): ActiveRestockSubscriptionDetail[] {
    const safeLimit = Math.max(1, Math.min(25, Math.trunc(limit)));
    const rows = this.db
      .prepare(
        `
        SELECT
          rs.id AS id,
          rs.product_id AS product_id,
          rs.variant_id AS variant_id,
          p.name AS product_name,
          v.name AS variant_name,
          COALESCE(v.price_override, p.price) AS effective_price,
          rs.created_at AS created_at
        FROM restock_subscriptions rs
        INNER JOIN products p ON p.id = rs.product_id AND p.deleted_at IS NULL
        LEFT JOIN product_variants v ON v.id = rs.variant_id
        WHERE rs.guild_id = ?
          AND rs.user_discord_id = ?
          AND rs.notified_at IS NULL
        ORDER BY rs.created_at DESC, rs.id DESC
        LIMIT ?
        `,
      )
      .all(guildId, userDiscordId, safeLimit) as Array<{
      id: number;
      product_id: number;
      variant_id: number | null;
      product_name: string;
      variant_name: string | null;
      effective_price: number;
      created_at: string;
    }>;

    return rows.map((row) => ({
      id: Number(row.id),
      productId: Number(row.product_id),
      variantId: row.variant_id === null ? null : Number(row.variant_id),
      productName: row.product_name,
      variantName: row.variant_name,
      effectivePrice: Number(row.effective_price),
      createdAt: row.created_at,
    }));
  }

  public removeSubscriptionById(
    guildId: string,
    userDiscordId: string,
    subscriptionId: number,
  ): boolean {
    const res = this.db
      .prepare(
        `
        DELETE FROM restock_subscriptions
        WHERE id = ?
          AND guild_id = ?
          AND user_discord_id = ?
          AND notified_at IS NULL
        `,
      )
      .run(subscriptionId, guildId, userDiscordId);

    return res.changes === 1;
  }
}
