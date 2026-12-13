import type { DatabaseSync } from 'node:sqlite';

export type PaymentMethodType = 'QRIS' | 'BANK_TRANSFER' | 'EWALLET';
export type PaymentSubmissionStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export interface PaymentMethodRecord {
  id: number;
  type: PaymentMethodType;
  label: string;
  instructions: string;
  destinationName: string;
  destinationValue: string;
  qrImageUrl: string | null;
  active: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface PaymentSubmissionRecord {
  id: number;
  orderId: number;
  submittedBy: string;
  messageId: string;
  attachmentUrl: string;
  amountClaimed: number | null;
  note: string | null;
  status: PaymentSubmissionStatus;
  reviewedBy: string | null;
  reviewedAt: string | null;
  rejectionReason: string | null;
  createdAt: string;
}

interface PaymentMethodRow {
  id: number;
  type: PaymentMethodType;
  label: string;
  instructions: string;
  destination_name: string;
  destination_value: string;
  qr_image_url: string | null;
  active: number;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

interface PaymentSubmissionRow {
  id: number;
  order_id: number;
  submitted_by: string;
  message_id: string;
  attachment_url: string;
  amount_claimed: number | null;
  note: string | null;
  status: PaymentSubmissionStatus;
  reviewed_by: string | null;
  reviewed_at: string | null;
  rejection_reason: string | null;
  created_at: string;
}

function mapMethod(row: PaymentMethodRow): PaymentMethodRecord {
  return {
    id: row.id,
    type: row.type,
    label: row.label,
    instructions: row.instructions,
    destinationName: row.destination_name,
    destinationValue: row.destination_value,
    qrImageUrl: row.qr_image_url,
    active: row.active === 1,
    sortOrder: row.sort_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapSubmission(row: PaymentSubmissionRow): PaymentSubmissionRecord {
  return {
    id: row.id,
    orderId: row.order_id,
    submittedBy: row.submitted_by,
    messageId: row.message_id,
    attachmentUrl: row.attachment_url,
    amountClaimed: row.amount_claimed,
    note: row.note,
    status: row.status,
    reviewedBy: row.reviewed_by,
    reviewedAt: row.reviewed_at,
    rejectionReason: row.rejection_reason,
    createdAt: row.created_at,
  };
}

export class PaymentRepository {
  private readonly db: DatabaseSync;

  public constructor(db: DatabaseSync) {
    this.db = db;
  }

  public createMethod(input: {
    type: PaymentMethodType;
    label: string;
    instructions: string;
    destinationName: string;
    destinationValue: string;
    qrImageUrl: string | null;
    sortOrder: number;
    active?: boolean;
    nowUtc?: string;
  }): PaymentMethodRecord {
    const now = input.nowUtc ?? new Date().toISOString();
    const res = this.db
      .prepare(
        `
        INSERT INTO payment_methods (
          type, label, instructions, destination_name, destination_value,
          qr_image_url, active, sort_order, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
      )
      .run(
        input.type,
        input.label,
        input.instructions,
        input.destinationName,
        input.destinationValue,
        input.qrImageUrl,
        input.active === false ? 0 : 1,
        input.sortOrder,
        now,
        now,
      );

    const created = this.findMethodById(Number(res.lastInsertRowid));
    if (!created) {
      throw new Error('Failed to reload created payment method');
    }
    return created;
  }

  public findMethodById(id: number): PaymentMethodRecord | null {
    const row = this.db
      .prepare(
        `
        SELECT
          id, type, label, instructions, destination_name, destination_value,
          qr_image_url, active, sort_order, created_at, updated_at
        FROM payment_methods
        WHERE id = ?
        `,
      )
      .get(id) as PaymentMethodRow | undefined;

    return row ? mapMethod(row) : null;
  }

  public listMethods(options: { activeOnly?: boolean } = {}): PaymentMethodRecord[] {
    const whereClause = options.activeOnly ? 'WHERE active = 1' : '';
    const rows = this.db
      .prepare(
        `
        SELECT
          id, type, label, instructions, destination_name, destination_value,
          qr_image_url, active, sort_order, created_at, updated_at
        FROM payment_methods
        ${whereClause}
        ORDER BY sort_order ASC, id ASC
        `,
      )
      .all() as unknown as PaymentMethodRow[];

    return rows.map(mapMethod);
  }

  public updateMethod(
    id: number,
    patch: {
      label?: string;
      instructions?: string;
      destinationName?: string;
      destinationValue?: string;
      qrImageUrl?: string | null;
      active?: boolean;
      sortOrder?: number;
      nowUtc?: string;
    },
  ): PaymentMethodRecord | null {
    const existing = this.findMethodById(id);
    if (!existing) {
      return null;
    }

    const now = patch.nowUtc ?? new Date().toISOString();
    this.db
      .prepare(
        `
        UPDATE payment_methods
        SET
          label = ?,
          instructions = ?,
          destination_name = ?,
          destination_value = ?,
          qr_image_url = ?,
          active = ?,
          sort_order = ?,
          updated_at = ?
        WHERE id = ?
        `,
      )
      .run(
        patch.label ?? existing.label,
        patch.instructions ?? existing.instructions,
        patch.destinationName ?? existing.destinationName,
        patch.destinationValue ?? existing.destinationValue,
        patch.qrImageUrl !== undefined ? patch.qrImageUrl : existing.qrImageUrl,
        (patch.active ?? existing.active) ? 1 : 0,
        patch.sortOrder ?? existing.sortOrder,
        now,
        id,
      );

    return this.findMethodById(id);
  }

  public setOrderPaymentMethod(orderId: number, paymentMethodId: number, nowUtc?: string): void {
    const now = nowUtc ?? new Date().toISOString();
    this.db
      .prepare(
        `
        UPDATE orders
        SET payment_method_id = ?, updated_at = ?
        WHERE id = ?
        `,
      )
      .run(paymentMethodId, now, orderId);
  }

  public createSubmission(input: {
    orderId: number;
    submittedBy: string;
    messageId: string;
    attachmentUrl: string;
    amountClaimed: number | null;
    note: string | null;
    createdAt?: string;
  }): PaymentSubmissionRecord {
    const createdAt = input.createdAt ?? new Date().toISOString();
    const res = this.db
      .prepare(
        `
        INSERT INTO payment_submissions (
          order_id, submitted_by, message_id, attachment_url,
          amount_claimed, note, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?)
        `,
      )
      .run(
        input.orderId,
        input.submittedBy,
        input.messageId,
        input.attachmentUrl,
        input.amountClaimed,
        input.note,
        createdAt,
      );

    const created = this.findSubmissionById(Number(res.lastInsertRowid));
    if (!created) {
      throw new Error('Failed to reload created payment submission');
    }
    return created;
  }

  public findSubmissionById(id: number): PaymentSubmissionRecord | null {
    const row = this.db
      .prepare(
        `
        SELECT
          id, order_id, submitted_by, message_id, attachment_url,
          amount_claimed, note, status, reviewed_by, reviewed_at,
          rejection_reason, created_at
        FROM payment_submissions
        WHERE id = ?
        `,
      )
      .get(id) as PaymentSubmissionRow | undefined;

    return row ? mapSubmission(row) : null;
  }

  public findLatestPendingSubmission(orderId: number): PaymentSubmissionRecord | null {
    const row = this.db
      .prepare(
        `
        SELECT
          id, order_id, submitted_by, message_id, attachment_url,
          amount_claimed, note, status, reviewed_by, reviewed_at,
          rejection_reason, created_at
        FROM payment_submissions
        WHERE order_id = ? AND status = 'PENDING'
        ORDER BY id DESC
        LIMIT 1
        `,
      )
      .get(orderId) as PaymentSubmissionRow | undefined;

    return row ? mapSubmission(row) : null;
  }

  public listSubmissionsByOrderId(orderId: number): PaymentSubmissionRecord[] {
    const rows = this.db
      .prepare(
        `
        SELECT
          id, order_id, submitted_by, message_id, attachment_url,
          amount_claimed, note, status, reviewed_by, reviewed_at,
          rejection_reason, created_at
        FROM payment_submissions
        WHERE order_id = ?
        ORDER BY id DESC
        `,
      )
      .all(orderId) as unknown as PaymentSubmissionRow[];

    return rows.map(mapSubmission);
  }

  public markSubmissionApproved(params: {
    submissionId: number;
    reviewedBy: string;
    reviewedAt?: string;
  }): PaymentSubmissionRecord {
    const reviewedAt = params.reviewedAt ?? new Date().toISOString();
    const res = this.db
      .prepare(
        `
        UPDATE payment_submissions
        SET status = 'APPROVED', reviewed_by = ?, reviewed_at = ?
        WHERE id = ? AND status = 'PENDING'
        `,
      )
      .run(params.reviewedBy, reviewedAt, params.submissionId);

    if (res.changes !== 1) {
      throw new Error(
        `Payment submission ${params.submissionId} is no longer PENDING and cannot be approved`,
      );
    }

    const updated = this.findSubmissionById(params.submissionId);
    if (!updated) {
      throw new Error(`Failed to reload payment submission ${params.submissionId}`);
    }
    return updated;
  }

  public markSubmissionRejected(params: {
    submissionId: number;
    reviewedBy: string;
    rejectionReason: string;
    reviewedAt?: string;
  }): PaymentSubmissionRecord {
    const reviewedAt = params.reviewedAt ?? new Date().toISOString();
    const res = this.db
      .prepare(
        `
        UPDATE payment_submissions
        SET status = 'REJECTED', reviewed_by = ?, reviewed_at = ?, rejection_reason = ?
        WHERE id = ? AND status = 'PENDING'
        `,
      )
      .run(params.reviewedBy, reviewedAt, params.rejectionReason, params.submissionId);

    if (res.changes !== 1) {
      throw new Error(
        `Payment submission ${params.submissionId} is no longer PENDING and cannot be rejected`,
      );
    }

    const updated = this.findSubmissionById(params.submissionId);
    if (!updated) {
      throw new Error(`Failed to reload payment submission ${params.submissionId}`);
    }
    return updated;
  }
}
