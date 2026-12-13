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
}
