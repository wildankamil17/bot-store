import type { DatabaseSync } from 'node:sqlite';

export type StorefrontPanelType =
  'ORDER' | 'PRICELIST' | 'STATUS' | 'PAYMENT' | 'TOP_SPENDERS' | 'SUPPORT';

export interface StorefrontPanelRecord {
  id: number;
  guildId: string;
  panelType: StorefrontPanelType;
  categoryId: number | null;
  channelId: string;
  messageId: string;
  createdAt: string;
  updatedAt: string;
}

interface StorefrontPanelRow {
  id: number;
  guild_id: string;
  panel_type: StorefrontPanelType;
  category_id: number | null;
  channel_id: string;
  message_id: string;
  created_at: string;
  updated_at: string;
}

function mapPanel(row: StorefrontPanelRow): StorefrontPanelRecord {
  return {
    id: row.id,
    guildId: row.guild_id,
    panelType: row.panel_type,
    categoryId: row.category_id,
    channelId: row.channel_id,
    messageId: row.message_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class StorefrontPanelRepository {
  private readonly db: DatabaseSync;

  public constructor(db: DatabaseSync) {
    this.db = db;
  }

  public recordPanel(input: {
    guildId: string;
    panelType: StorefrontPanelType;
    categoryId?: number | null;
    channelId: string;
    messageId: string;
    nowUtc?: string;
  }): StorefrontPanelRecord {
    const now = input.nowUtc ?? new Date().toISOString();
    this.db
      .prepare(
        `
        INSERT INTO storefront_panels (
          guild_id, panel_type, category_id, channel_id, message_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(message_id) DO UPDATE SET
          panel_type = excluded.panel_type,
          category_id = excluded.category_id,
          channel_id = excluded.channel_id,
          updated_at = excluded.updated_at
        `,
      )
      .run(
        input.guildId,
        input.panelType,
        input.categoryId ?? null,
        input.channelId,
        input.messageId,
        now,
        now,
      );

    const row = this.db
      .prepare(
        `
        SELECT id, guild_id, panel_type, category_id, channel_id, message_id, created_at, updated_at
        FROM storefront_panels
        WHERE message_id = ?
        `,
      )
      .get(input.messageId) as StorefrontPanelRow | undefined;

    if (!row) {
      throw new Error(`Failed to reload storefront panel ${input.messageId}`);
    }
    return mapPanel(row);
  }

  public listByGuildAndTypes(
    guildId: string,
    types: readonly StorefrontPanelType[],
  ): StorefrontPanelRecord[] {
    if (types.length === 0) {
      return [];
    }
    const placeholders = types.map(() => '?').join(', ');
    const rows = this.db
      .prepare(
        `
        SELECT id, guild_id, panel_type, category_id, channel_id, message_id, created_at, updated_at
        FROM storefront_panels
        WHERE guild_id = ? AND panel_type IN (${placeholders})
        ORDER BY id DESC
        LIMIT 25
        `,
      )
      .all(guildId, ...types) as unknown as StorefrontPanelRow[];

    return rows.map(mapPanel);
  }

  public touchUpdatedAt(messageId: string, nowUtc?: string): void {
    const now = nowUtc ?? new Date().toISOString();
    this.db
      .prepare('UPDATE storefront_panels SET updated_at = ? WHERE message_id = ?')
      .run(now, messageId);
  }

  public deleteByMessageId(messageId: string): boolean {
    const res = this.db
      .prepare('DELETE FROM storefront_panels WHERE message_id = ?')
      .run(messageId);
    return res.changes > 0;
  }
}
