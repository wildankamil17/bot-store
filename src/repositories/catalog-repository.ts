import type { DatabaseSync } from 'node:sqlite';
import type { DeliveryMode, StockPolicy } from '../modules/orders/order-state-machine.js';

export interface CategoryRecord {
  id: number;
  name: string;
  sortOrder: number;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ProductRecord {
  id: number;
  categoryId: number;
  name: string;
  description: string;
  imageUrl: string | null;
  price: number;
  currency: 'IDR';
  deliveryMode: DeliveryMode;
  active: boolean;
  stockPolicy: StockPolicy;
  allowQuantity: boolean;
  requiresRobloxCheck: boolean;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface ProductVariantRecord {
  id: number;
  productId: number;
  name: string;
  priceOverride: number | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

interface CategoryRow {
  id: number;
  name: string;
  sort_order: number;
  active: number;
  created_at: string;
  updated_at: string;
}

interface ProductRow {
  id: number;
  category_id: number;
  name: string;
  description: string;
  image_url: string | null;
  price: number;
  currency: 'IDR';
  delivery_mode: DeliveryMode;
  active: number;
  stock_policy: StockPolicy;
  allow_quantity: number;
  requires_roblox_check: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

interface ProductVariantRow {
  id: number;
  product_id: number;
  name: string;
  price_override: number | null;
  active: number;
  created_at: string;
  updated_at: string;
}

function mapCategory(row: CategoryRow): CategoryRecord {
  return {
    id: row.id,
    name: row.name,
    sortOrder: row.sort_order,
    active: row.active === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapProduct(row: ProductRow): ProductRecord {
  return {
    id: row.id,
    categoryId: row.category_id,
    name: row.name,
    description: row.description,
    imageUrl: row.image_url,
    price: row.price,
    currency: row.currency,
    deliveryMode: row.delivery_mode,
    active: row.active === 1,
    stockPolicy: row.stock_policy,
    allowQuantity: row.allow_quantity === 1,
    requiresRobloxCheck: row.requires_roblox_check === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  };
}

function mapVariant(row: ProductVariantRow): ProductVariantRecord {
  return {
    id: row.id,
    productId: row.product_id,
    name: row.name,
    priceOverride: row.price_override,
    active: row.active === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class CatalogRepository {
  private readonly db: DatabaseSync;

  public constructor(db: DatabaseSync) {
    this.db = db;
  }

  public createCategory(input: {
    name: string;
    sortOrder: number;
    active?: boolean;
    nowUtc?: string;
  }): CategoryRecord {
    const now = input.nowUtc ?? new Date().toISOString();
    const res = this.db
      .prepare(
        `
        INSERT INTO categories (name, sort_order, active, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?)
        `,
      )
      .run(input.name, input.sortOrder, input.active === false ? 0 : 1, now, now);

    const created = this.findCategoryById(Number(res.lastInsertRowid));
    if (!created) {
      throw new Error('Failed to reload created category');
    }
    return created;
  }

  public findCategoryById(id: number): CategoryRecord | null {
    const row = this.db
      .prepare(
        `
        SELECT id, name, sort_order, active, created_at, updated_at
        FROM categories
        WHERE id = ?
        `,
      )
      .get(id) as CategoryRow | undefined;

    return row ? mapCategory(row) : null;
  }

  public findCategoryByName(name: string): CategoryRecord | null {
    const row = this.db
      .prepare(
        `
        SELECT id, name, sort_order, active, created_at, updated_at
        FROM categories
        WHERE LOWER(name) = LOWER(?)
        `,
      )
      .get(name) as CategoryRow | undefined;

    return row ? mapCategory(row) : null;
  }

  public listCategories(options: { activeOnly?: boolean } = {}): CategoryRecord[] {
    const sql = options.activeOnly
      ? `
        SELECT id, name, sort_order, active, created_at, updated_at
        FROM categories
        WHERE active = 1
        ORDER BY sort_order ASC, id ASC
        `
      : `
        SELECT id, name, sort_order, active, created_at, updated_at
        FROM categories
        ORDER BY sort_order ASC, id ASC
        `;

    const rows = this.db.prepare(sql).all() as unknown as CategoryRow[];
    return rows.map(mapCategory);
  }

  public updateCategory(
    id: number,
    patch: { name?: string; sortOrder?: number; active?: boolean; nowUtc?: string },
  ): CategoryRecord | null {
    const existing = this.findCategoryById(id);
    if (!existing) {
      return null;
    }

    const now = patch.nowUtc ?? new Date().toISOString();
    this.db
      .prepare(
        `
        UPDATE categories
        SET name = ?, sort_order = ?, active = ?, updated_at = ?
        WHERE id = ?
        `,
      )
      .run(
        patch.name ?? existing.name,
        patch.sortOrder ?? existing.sortOrder,
        (patch.active ?? existing.active) ? 1 : 0,
        now,
        id,
      );

    return this.findCategoryById(id);
  }

  public createProduct(input: {
    categoryId: number;
    name: string;
    description: string;
    imageUrl: string | null;
    price: number;
    deliveryMode: DeliveryMode;
    stockPolicy: StockPolicy;
    allowQuantity: boolean;
    requiresRobloxCheck?: boolean;
    active?: boolean;
    nowUtc?: string;
  }): ProductRecord {
    const now = input.nowUtc ?? new Date().toISOString();
    const res = this.db
      .prepare(
        `
        INSERT INTO products (
          category_id, name, description, image_url, price, currency,
          delivery_mode, active, stock_policy, allow_quantity,
          requires_roblox_check, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'IDR', ?, ?, ?, ?, ?, ?, ?)
        `,
      )
      .run(
        input.categoryId,
        input.name,
        input.description,
        input.imageUrl,
        input.price,
        input.deliveryMode,
        input.active === false ? 0 : 1,
        input.stockPolicy,
        input.allowQuantity ? 1 : 0,
        input.requiresRobloxCheck ? 1 : 0,
        now,
        now,
      );

    const created = this.findProductById(Number(res.lastInsertRowid));
    if (!created) {
      throw new Error('Failed to reload created product');
    }
    return created;
  }

  public findProductById(id: number): ProductRecord | null {
    const row = this.db
      .prepare(
        `
        SELECT
          id, category_id, name, description, image_url, price, currency,
          delivery_mode, active, stock_policy, allow_quantity,
          requires_roblox_check, created_at, updated_at, deleted_at
        FROM products
        WHERE id = ?
        `,
      )
      .get(id) as ProductRow | undefined;

    return row ? mapProduct(row) : null;
  }

  public listProducts(
    options: { categoryId?: number; activeOnly?: boolean; includeDeleted?: boolean } = {},
  ): ProductRecord[] {
    const conditions: string[] = [];
    const params: Array<number | string> = [];

    if (options.categoryId !== undefined) {
      conditions.push('category_id = ?');
      params.push(options.categoryId);
    }
    if (options.activeOnly) {
      conditions.push('active = 1');
    }
    if (!options.includeDeleted) {
      conditions.push('deleted_at IS NULL');
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.db
      .prepare(
        `
        SELECT
          id, category_id, name, description, image_url, price, currency,
          delivery_mode, active, stock_policy, allow_quantity,
          requires_roblox_check, created_at, updated_at, deleted_at
        FROM products
        ${whereClause}
        ORDER BY id ASC
        `,
      )
      .all(...params) as unknown as ProductRow[];

    return rows.map(mapProduct);
  }

  public updateProduct(
    id: number,
    patch: {
      categoryId?: number;
      name?: string;
      description?: string;
      imageUrl?: string | null;
      price?: number;
      deliveryMode?: DeliveryMode;
      stockPolicy?: StockPolicy;
      allowQuantity?: boolean;
      requiresRobloxCheck?: boolean;
      active?: boolean;
      nowUtc?: string;
    },
  ): ProductRecord | null {
    const existing = this.findProductById(id);
    if (!existing) {
      return null;
    }

    const now = patch.nowUtc ?? new Date().toISOString();
    this.db
      .prepare(
        `
        UPDATE products
        SET
          category_id = ?,
          name = ?,
          description = ?,
          image_url = ?,
          price = ?,
          delivery_mode = ?,
          stock_policy = ?,
          allow_quantity = ?,
          requires_roblox_check = ?,
          active = ?,
          updated_at = ?
        WHERE id = ?
        `,
      )
      .run(
        patch.categoryId ?? existing.categoryId,
        patch.name ?? existing.name,
        patch.description ?? existing.description,
        patch.imageUrl !== undefined ? patch.imageUrl : existing.imageUrl,
        patch.price ?? existing.price,
        patch.deliveryMode ?? existing.deliveryMode,
        patch.stockPolicy ?? existing.stockPolicy,
        (patch.allowQuantity ?? existing.allowQuantity) ? 1 : 0,
        (patch.requiresRobloxCheck ?? existing.requiresRobloxCheck) ? 1 : 0,
        (patch.active ?? existing.active) ? 1 : 0,
        now,
        id,
      );

    return this.findProductById(id);
  }

  public softDeleteProduct(id: number, nowUtc?: string): ProductRecord | null {
    const existing = this.findProductById(id);
    if (!existing) {
      return null;
    }

    const now = nowUtc ?? new Date().toISOString();
    this.db
      .prepare(
        `
        UPDATE products
        SET active = 0, deleted_at = ?, updated_at = ?
        WHERE id = ?
        `,
      )
      .run(now, now, id);

    return this.findProductById(id);
  }

  public createVariant(input: {
    productId: number;
    name: string;
    priceOverride: number | null;
    active?: boolean;
    nowUtc?: string;
  }): ProductVariantRecord {
    const now = input.nowUtc ?? new Date().toISOString();
    const res = this.db
      .prepare(
        `
        INSERT INTO product_variants (product_id, name, price_override, active, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        `,
      )
      .run(
        input.productId,
        input.name,
        input.priceOverride,
        input.active === false ? 0 : 1,
        now,
        now,
      );

    const created = this.findVariantById(Number(res.lastInsertRowid));
    if (!created) {
      throw new Error('Failed to reload created product variant');
    }
    return created;
  }

  public findVariantById(id: number): ProductVariantRecord | null {
    const row = this.db
      .prepare(
        `
        SELECT id, product_id, name, price_override, active, created_at, updated_at
        FROM product_variants
        WHERE id = ?
        `,
      )
      .get(id) as ProductVariantRow | undefined;

    return row ? mapVariant(row) : null;
  }

  public listVariantsByProductId(
    productId: number,
    options: { activeOnly?: boolean } = {},
  ): ProductVariantRecord[] {
    const sql = options.activeOnly
      ? `
        SELECT id, product_id, name, price_override, active, created_at, updated_at
        FROM product_variants
        WHERE product_id = ? AND active = 1
        ORDER BY id ASC
        `
      : `
        SELECT id, product_id, name, price_override, active, created_at, updated_at
        FROM product_variants
        WHERE product_id = ?
        ORDER BY id ASC
        `;

    const rows = this.db.prepare(sql).all(productId) as unknown as ProductVariantRow[];
    return rows.map(mapVariant);
  }

  public updateVariant(
    id: number,
    patch: { name?: string; priceOverride?: number | null; active?: boolean; nowUtc?: string },
  ): ProductVariantRecord | null {
    const existing = this.findVariantById(id);
    if (!existing) {
      return null;
    }

    const now = patch.nowUtc ?? new Date().toISOString();
    this.db
      .prepare(
        `
        UPDATE product_variants
        SET name = ?, price_override = ?, active = ?, updated_at = ?
        WHERE id = ?
        `,
      )
      .run(
        patch.name ?? existing.name,
        patch.priceOverride !== undefined ? patch.priceOverride : existing.priceOverride,
        (patch.active ?? existing.active) ? 1 : 0,
        now,
        id,
      );

    return this.findVariantById(id);
  }

  public countAvailableInventory(productId: number, variantId: number | null): number {
    const row =
      variantId === null
        ? (this.db
            .prepare(
              `
              SELECT COUNT(*) AS count
              FROM inventory_items
              WHERE product_id = ? AND variant_id IS NULL AND status = 'AVAILABLE'
              `,
            )
            .get(productId) as { count: number })
        : (this.db
            .prepare(
              `
              SELECT COUNT(*) AS count
              FROM inventory_items
              WHERE product_id = ? AND variant_id = ? AND status = 'AVAILABLE'
              `,
            )
            .get(productId, variantId) as { count: number });

    return Number(row.count);
  }

  public countReservedStockQuantity(
    productId: number,
    variantId: number | null,
    nowUtc: string,
  ): number {
    const baseQuery = `
      SELECT COALESCE(SUM(quantity), 0) AS total
      FROM orders
      WHERE product_id = ?
        AND ${variantId === null ? 'variant_id IS NULL' : 'variant_id = ?'}
        AND (
          (status IN ('PENDING_PAYMENT', 'PAYMENT_REJECTED') AND expires_at > ? AND ticket_status != 'TICKET_CREATION_FAILED')
          OR status IN ('PAYMENT_SUBMITTED', 'PAID', 'PAID_NEEDS_STOCK')
        )
    `;

    const row = (
      variantId === null
        ? this.db.prepare(baseQuery).get(productId, nowUtc)
        : this.db.prepare(baseQuery).get(productId, variantId, nowUtc)
    ) as { total: number };

    return Number(row.total);
  }
}
