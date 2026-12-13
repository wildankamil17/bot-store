import type { DatabaseSync } from 'node:sqlite';

export interface CustomOrderPanelRecord {
  id: number;
  guildId: string;
  title: string;
  slug: string;
  pricelistBody: string;
  buttonLabel: string;
  questions: string[];
  isOpen: boolean;
  stockText: string | null;
  soldText: string | null;
  customImageUrl: string | null;
  channelId: string | null;
  messageId: string | null;
  createdBy: string;
  createdAt: string;
}

interface CustomOrderPanelRow {
  id: number;
  guild_id: string;
  title: string;
  slug: string;
  pricelist_body: string;
  button_label: string;
  questions_json: string;
  is_open: number;
  stock_text: string | null;
  sold_text: string | null;
  custom_image_url: string | null;
  channel_id: string | null;
  message_id: string | null;
  created_by: string;
  created_at: string;
}

function parseQuestionsJson(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) {
      return parsed
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .slice(0, 5);
    }
  } catch {
    // ignore malformed JSON
  }
  return ['Username Roblox', 'Order / Paket yang Dipilih', 'Total Harga (Rp)'];
}

function mapRow(row: CustomOrderPanelRow): CustomOrderPanelRecord {
  return {
    id: row.id,
    guildId: row.guild_id,
    title: row.title,
    slug: row.slug,
    pricelistBody: row.pricelist_body,
    buttonLabel: row.button_label,
    questions: parseQuestionsJson(row.questions_json),
    isOpen: row.is_open === 1,
    stockText: row.stock_text,
    soldText: row.sold_text,
    customImageUrl: row.custom_image_url,
    channelId: row.channel_id,
    messageId: row.message_id,
    createdBy: row.created_by,
    createdAt: row.created_at,
  };
}

const SELECT_COLUMNS = `
  id, guild_id, title, slug, pricelist_body, button_label, questions_json,
  is_open, stock_text, sold_text, custom_image_url,
  channel_id, message_id, created_by, created_at
`;

export class CustomOrderPanelRepository {
  private readonly db: DatabaseSync;

  public constructor(db: DatabaseSync) {
    this.db = db;
  }

  public create(input: {
    guildId: string;
    title: string;
    slug: string;
    pricelistBody: string;
    buttonLabel: string;
    questions: readonly string[];
    isOpen?: boolean;
    stockText?: string | null;
    soldText?: string | null;
    customImageUrl?: string | null;
    channelId?: string | null;
    messageId?: string | null;
    createdBy: string;
    createdAt?: string;
  }): CustomOrderPanelRecord {
    const now = input.createdAt ?? new Date().toISOString();
    const res = this.db
      .prepare(
        `
        INSERT INTO custom_order_panels (
          guild_id, title, slug, pricelist_body, button_label, questions_json,
          is_open, stock_text, sold_text, custom_image_url,
          channel_id, message_id, created_by, created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
      )
      .run(
        input.guildId,
        input.title,
        input.slug,
        input.pricelistBody,
        input.buttonLabel,
        JSON.stringify(input.questions.slice(0, 5)),
        input.isOpen === false ? 0 : 1,
        input.stockText ?? null,
        input.soldText ?? null,
        input.customImageUrl ?? null,
        input.channelId ?? null,
        input.messageId ?? null,
        input.createdBy,
        now,
      );

    const created = this.findById(Number(res.lastInsertRowid));
    if (!created) {
      throw new Error('Failed to reload created custom order panel');
    }
    return created;
  }

  public updateMessageRef(id: number, channelId: string, messageId: string): void {
    this.db
      .prepare('UPDATE custom_order_panels SET channel_id = ?, message_id = ? WHERE id = ?')
      .run(channelId, messageId, id);
  }

  public updateState(
    id: number,
    patch: {
      title?: string;
      isOpen?: boolean;
      stockText?: string | null;
      soldText?: string | null;
      pricelistBody?: string;
      buttonLabel?: string;
    },
  ): CustomOrderPanelRecord | null {
    const existing = this.findById(id);
    if (!existing) {
      return null;
    }

    const nextTitle = patch.title !== undefined ? patch.title : existing.title;
    const nextOpen = patch.isOpen !== undefined ? (patch.isOpen ? 1 : 0) : existing.isOpen ? 1 : 0;
    const nextStock = patch.stockText !== undefined ? patch.stockText : existing.stockText;
    const nextSold = patch.soldText !== undefined ? patch.soldText : existing.soldText;
    const nextBody =
      patch.pricelistBody !== undefined ? patch.pricelistBody : existing.pricelistBody;
    const nextBtn = patch.buttonLabel !== undefined ? patch.buttonLabel : existing.buttonLabel;

    this.db
      .prepare(
        `
        UPDATE custom_order_panels
        SET title = ?, is_open = ?, stock_text = ?, sold_text = ?, pricelist_body = ?, button_label = ?
        WHERE id = ?
        `,
      )
      .run(nextTitle, nextOpen, nextStock, nextSold, nextBody, nextBtn, id);

    return this.findById(id);
  }

  public findById(id: number): CustomOrderPanelRecord | null {
    const row = this.db
      .prepare(`SELECT ${SELECT_COLUMNS} FROM custom_order_panels WHERE id = ?`)
      .get(id) as CustomOrderPanelRow | undefined;

    return row ? mapRow(row) : null;
  }

  public findLatestByGuild(guildId: string): CustomOrderPanelRecord | null {
    const row = this.db
      .prepare(
        `SELECT ${SELECT_COLUMNS} FROM custom_order_panels WHERE guild_id = ? ORDER BY id DESC LIMIT 1`,
      )
      .get(guildId) as CustomOrderPanelRow | undefined;

    return row ? mapRow(row) : null;
  }

  public listByGuild(guildId: string): CustomOrderPanelRecord[] {
    const rows = this.db
      .prepare(
        `SELECT ${SELECT_COLUMNS} FROM custom_order_panels WHERE guild_id = ? ORDER BY id DESC LIMIT 20`,
      )
      .all(guildId) as unknown as CustomOrderPanelRow[];

    return rows.map(mapRow);
  }
}
