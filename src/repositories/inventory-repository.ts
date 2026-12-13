import type { DatabaseSync } from 'node:sqlite';

export type InventoryItemStatus = 'AVAILABLE' | 'ALLOCATED' | 'DELIVERED' | 'VOID';

export interface InventoryItemRecord {
  id: number;
  productId: number;
  variantId: number | null;
  encryptedPayload: string;
  status: InventoryItemStatus;
  allocatedOrderId: number | null;
  createdAt: string;
  deliveredAt: string | null;
}

export interface InventoryStockSummaryRow {
  productId: number;
  productName: string;
  variantId: number | null;
  variantName: string | null;
  deliveryMode: 'AUTO' | 'MANUAL';
  stockPolicy: 'TRACKED' | 'UNLIMITED';
  availableCount: number;
  allocatedCount: number;
  deliveredCount: number;
  voidCount: number;
}

interface InventoryItemRow {
  id: number;
  product_id: number;
  variant_id: number | null;
  encrypted_payload: string;
  status: InventoryItemStatus;
  allocated_order_id: number | null;
  created_at: string;
  delivered_at: string | null;
}

function mapItem(row: InventoryItemRow): InventoryItemRecord {
  return {
    id: row.id,
    productId: row.product_id,
    variantId: row.variant_id,
    encryptedPayload: row.encrypted_payload,
    status: row.status,
    allocatedOrderId: row.allocated_order_id,
    createdAt: row.created_at,
    deliveredAt: row.delivered_at,
  };
}

export class InventoryRepository {
  private readonly db: DatabaseSync;

  public constructor(db: DatabaseSync) {
    this.db = db;
  }

  public listEncryptedPayloadsForProduct(productId: number, variantId: number | null): string[] {
    const rows = (variantId === null
      ? this.db
          .prepare(
            `
              SELECT encrypted_payload
              FROM inventory_items
              WHERE product_id = ? AND variant_id IS NULL
              `,
          )
          .all(productId)
      : this.db
          .prepare(
            `
              SELECT encrypted_payload
              FROM inventory_items
              WHERE product_id = ? AND variant_id = ?
              `,
          )
          .all(productId, variantId)) as unknown as Array<{ encrypted_payload: string }>;

    return rows.map((row) => row.encrypted_payload);
  }

  public addEncryptedItems(input: {
    productId: number;
    variantId: number | null;
    encryptedPayloads: readonly string[];
    createdAt?: string;
  }): number[] {
    const createdAt = input.createdAt ?? new Date().toISOString();
    const insertStmt = this.db.prepare(`
      INSERT INTO inventory_items (
        product_id, variant_id, encrypted_payload, status, created_at
      ) VALUES (?, ?, ?, 'AVAILABLE', ?)
    `);

    const insertedIds: number[] = [];
    for (const payload of input.encryptedPayloads) {
      const res = insertStmt.run(input.productId, input.variantId, payload, createdAt);
      insertedIds.push(Number(res.lastInsertRowid));
    }
    return insertedIds;
  }

  /**
   * Atomically allocates `quantity` AVAILABLE inventory items to `orderId`.
   * Must be invoked inside an active `BEGIN IMMEDIATE` transaction.
   * Returns null without allocating anything if fewer than `quantity` items exist.
   */
  public allocateAvailableItems(params: {
    productId: number;
    variantId: number | null;
    orderId: number;
    quantity: number;
  }): InventoryItemRecord[] | null {
    const selectSql = `
      SELECT
        id, product_id, variant_id, encrypted_payload, status,
        allocated_order_id, created_at, delivered_at
      FROM inventory_items
      WHERE product_id = ?
        AND ${params.variantId === null ? 'variant_id IS NULL' : 'variant_id = ?'}
        AND status = 'AVAILABLE'
        AND allocated_order_id IS NULL
      ORDER BY id ASC
      LIMIT ?
    `;

    const candidates = (params.variantId === null
      ? this.db.prepare(selectSql).all(params.productId, params.quantity)
      : this.db
          .prepare(selectSql)
          .all(
            params.productId,
            params.variantId,
            params.quantity,
          )) as unknown as InventoryItemRow[];

    if (candidates.length < params.quantity) {
      return null;
    }

    const updateStmt = this.db.prepare(`
      UPDATE inventory_items
      SET status = 'ALLOCATED', allocated_order_id = ?
      WHERE id = ? AND status = 'AVAILABLE' AND allocated_order_id IS NULL
    `);

    const allocated: InventoryItemRecord[] = [];
    for (const row of candidates) {
      const res = updateStmt.run(params.orderId, row.id);
      if (res.changes !== 1) {
        throw new Error(`Failed to atomically allocate inventory item ${row.id}`);
      }
      allocated.push({
        ...mapItem(row),
        status: 'ALLOCATED',
        allocatedOrderId: params.orderId,
      });
    }

    return allocated;
  }

  /**
   * Atomically claims `quantity` AVAILABLE inventory items for admin stock withdrawal
   * (`/ambil-stok`) or manual code dispatch (`/kirim-manual`) without attaching an order row.
   * Marks them `VOID` with `delivered_at` so they can never be allocated again.
   * Must be invoked inside an active `BEGIN IMMEDIATE` transaction.
   */
  public claimAvailableItemsWithoutOrder(params: {
    productId: number;
    variantId: number | null;
    quantity: number;
    claimedAt?: string;
  }): InventoryItemRecord[] | null {
    const claimedAt = params.claimedAt ?? new Date().toISOString();
    const selectSql = `
      SELECT
        id, product_id, variant_id, encrypted_payload, status,
        allocated_order_id, created_at, delivered_at
      FROM inventory_items
      WHERE product_id = ?
        AND ${params.variantId === null ? 'variant_id IS NULL' : 'variant_id = ?'}
        AND status = 'AVAILABLE'
        AND allocated_order_id IS NULL
      ORDER BY id ASC
      LIMIT ?
    `;

    const candidates = (params.variantId === null
      ? this.db.prepare(selectSql).all(params.productId, params.quantity)
      : this.db
          .prepare(selectSql)
          .all(
            params.productId,
            params.variantId,
            params.quantity,
          )) as unknown as InventoryItemRow[];

    if (candidates.length < params.quantity) {
      return null;
    }

    const updateStmt = this.db.prepare(`
      UPDATE inventory_items
      SET status = 'VOID', delivered_at = ?
      WHERE id = ? AND status = 'AVAILABLE' AND allocated_order_id IS NULL
    `);

    const claimed: InventoryItemRecord[] = [];
    for (const row of candidates) {
      const res = updateStmt.run(claimedAt, row.id);
      if (res.changes !== 1) {
        throw new Error(`Failed to atomically claim inventory item ${row.id}`);
      }
      claimed.push({
        ...mapItem(row),
        status: 'VOID',
        deliveredAt: claimedAt,
      });
    }

    return claimed;
  }

  public markItemsDelivered(params: {
    itemIds: readonly number[];
    orderId: number;
    deliveredAt?: string;
  }): void {
    const deliveredAt = params.deliveredAt ?? new Date().toISOString();
    const stmt = this.db.prepare(`
      UPDATE inventory_items
      SET status = 'DELIVERED', delivered_at = ?
      WHERE id = ? AND allocated_order_id = ? AND status = 'ALLOCATED'
    `);

    for (const itemId of params.itemIds) {
      const res = stmt.run(deliveredAt, itemId, params.orderId);
      if (res.changes !== 1) {
        throw new Error(`Inventory item ${itemId} could not be marked DELIVERED`);
      }
    }
  }

  public listDeliveredItemsByOrderId(orderId: number): InventoryItemRecord[] {
    const rows = this.db
      .prepare(
        `
        SELECT
          id, product_id, variant_id, encrypted_payload, status,
          allocated_order_id, created_at, delivered_at
        FROM inventory_items
        WHERE allocated_order_id = ? AND status = 'DELIVERED'
        ORDER BY id ASC
        `,
      )
      .all(orderId) as unknown as InventoryItemRow[];

    return rows.map(mapItem);
  }

  public listStockSummary(): InventoryStockSummaryRow[] {
    const rows = this.db
      .prepare(
        `
        SELECT
          p.id AS product_id,
          p.name AS product_name,
          v.id AS variant_id,
          v.name AS variant_name,
          p.delivery_mode AS delivery_mode,
          p.stock_policy AS stock_policy,
          SUM(CASE WHEN i.status = 'AVAILABLE' THEN 1 ELSE 0 END) AS available_count,
          SUM(CASE WHEN i.status = 'ALLOCATED' THEN 1 ELSE 0 END) AS allocated_count,
          SUM(CASE WHEN i.status = 'DELIVERED' THEN 1 ELSE 0 END) AS delivered_count,
          SUM(CASE WHEN i.status = 'VOID' THEN 1 ELSE 0 END) AS void_count
        FROM products p
        LEFT JOIN product_variants v ON v.product_id = p.id AND v.active = 1
        LEFT JOIN inventory_items i
          ON i.product_id = p.id
          AND (
            (v.id IS NULL AND i.variant_id IS NULL)
            OR (v.id IS NOT NULL AND i.variant_id = v.id)
          )
        WHERE p.deleted_at IS NULL
        GROUP BY p.id, v.id
        ORDER BY p.id ASC, v.id ASC
        `,
      )
      .all() as unknown as Array<{
      product_id: number;
      product_name: string;
      variant_id: number | null;
      variant_name: string | null;
      delivery_mode: 'AUTO' | 'MANUAL';
      stock_policy: 'TRACKED' | 'UNLIMITED';
      available_count: number | null;
      allocated_count: number | null;
      delivered_count: number | null;
      void_count: number | null;
    }>;

    return rows.map((row) => ({
      productId: row.product_id,
      productName: row.product_name,
      variantId: row.variant_id,
      variantName: row.variant_name,
      deliveryMode: row.delivery_mode,
      stockPolicy: row.stock_policy,
      availableCount: Number(row.available_count ?? 0),
      allocatedCount: Number(row.allocated_count ?? 0),
      deliveredCount: Number(row.delivered_count ?? 0),
      voidCount: Number(row.void_count ?? 0),
    }));
  }

  public countAvailable(productId: number, variantId: number | null): number {
    const row = (
      variantId === null
        ? this.db
            .prepare(
              `
              SELECT COUNT(*) AS cnt
              FROM inventory_items
              WHERE product_id = ? AND variant_id IS NULL AND status = 'AVAILABLE'
              `,
            )
            .get(productId)
        : this.db
            .prepare(
              `
              SELECT COUNT(*) AS cnt
              FROM inventory_items
              WHERE product_id = ? AND variant_id = ? AND status = 'AVAILABLE'
              `,
            )
            .get(productId, variantId)
    ) as { cnt: number } | undefined;

    return Number(row?.cnt ?? 0);
  }
}
