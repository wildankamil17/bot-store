import type { DatabaseSync } from 'node:sqlite';
import type { DeliveryMode } from '../modules/orders/order-state-machine.js';

export interface DeliveryRecord {
  id: number;
  orderId: number;
  deliveryMode: DeliveryMode;
  deliveredBy: string;
  inventoryItemId: number | null;
  deliveryReference: string | null;
  note: string | null;
  deliveredAt: string;
}

interface DeliveryRow {
  id: number;
  order_id: number;
  delivery_mode: DeliveryMode;
  delivered_by: string;
  inventory_item_id: number | null;
  delivery_reference: string | null;
  note: string | null;
  delivered_at: string;
}

function mapDelivery(row: DeliveryRow): DeliveryRecord {
  return {
    id: row.id,
    orderId: row.order_id,
    deliveryMode: row.delivery_mode,
    deliveredBy: row.delivered_by,
    inventoryItemId: row.inventory_item_id,
    deliveryReference: row.delivery_reference,
    note: row.note,
    deliveredAt: row.delivered_at,
  };
}

export class DeliveryRepository {
  private readonly db: DatabaseSync;

  public constructor(db: DatabaseSync) {
    this.db = db;
  }

  public create(input: {
    orderId: number;
    deliveryMode: DeliveryMode;
    deliveredBy: string;
    inventoryItemId: number | null;
    deliveryReference: string | null;
    note: string | null;
    deliveredAt?: string;
  }): DeliveryRecord {
    const deliveredAt = input.deliveredAt ?? new Date().toISOString();
    const res = this.db
      .prepare(
        `
        INSERT INTO deliveries (
          order_id, delivery_mode, delivered_by, inventory_item_id,
          delivery_reference, note, delivered_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        `,
      )
      .run(
        input.orderId,
        input.deliveryMode,
        input.deliveredBy,
        input.inventoryItemId,
        input.deliveryReference,
        input.note,
        deliveredAt,
      );

    const created = this.findById(Number(res.lastInsertRowid));
    if (!created) {
      throw new Error('Failed to reload created delivery');
    }
    return created;
  }

  public findById(id: number): DeliveryRecord | null {
    const row = this.db
      .prepare(
        `
        SELECT
          id, order_id, delivery_mode, delivered_by, inventory_item_id,
          delivery_reference, note, delivered_at
        FROM deliveries
        WHERE id = ?
        `,
      )
      .get(id) as DeliveryRow | undefined;

    return row ? mapDelivery(row) : null;
  }

  public listByOrderId(orderId: number): DeliveryRecord[] {
    const rows = this.db
      .prepare(
        `
        SELECT
          id, order_id, delivery_mode, delivered_by, inventory_item_id,
          delivery_reference, note, delivered_at
        FROM deliveries
        WHERE order_id = ?
        ORDER BY id ASC
        `,
      )
      .all(orderId) as unknown as DeliveryRow[];

    return rows.map(mapDelivery);
  }
}
