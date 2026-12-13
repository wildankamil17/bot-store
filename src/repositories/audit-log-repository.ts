import type { DatabaseSync } from 'node:sqlite';

export interface AuditLogRecord {
  id: number;
  actorId: string;
  action: string;
  entityType: string;
  entityId: string;
  metadataJson: string;
  createdAt: string;
}

export interface CreateAuditLogInput {
  actorId: string;
  action: string;
  entityType: string;
  entityId: string;
  metadataJson: string;
  createdAt?: string;
}

interface AuditLogRow {
  id: number;
  actor_id: string;
  action: string;
  entity_type: string;
  entity_id: string;
  metadata_json: string;
  created_at: string;
}

function mapRow(row: AuditLogRow): AuditLogRecord {
  return {
    id: row.id,
    actorId: row.actor_id,
    action: row.action,
    entityType: row.entity_type,
    entityId: row.entity_id,
    metadataJson: row.metadata_json,
    createdAt: row.created_at,
  };
}

export class AuditLogRepository {
  private readonly db: DatabaseSync;

  public constructor(db: DatabaseSync) {
    this.db = db;
  }

  public insert(input: CreateAuditLogInput): number {
    const createdAt = input.createdAt ?? new Date().toISOString();
    const result = this.db
      .prepare(
        `
        INSERT INTO audit_logs (
          actor_id,
          action,
          entity_type,
          entity_id,
          metadata_json,
          created_at
        ) VALUES (?, ?, ?, ?, ?, ?)
        `,
      )
      .run(
        input.actorId,
        input.action,
        input.entityType,
        input.entityId,
        input.metadataJson,
        createdAt,
      );

    return Number(result.lastInsertRowid);
  }

  public listRecent(limit = 20): AuditLogRecord[] {
    const safeLimit = Math.max(1, Math.min(100, Math.trunc(limit)));
    const rows = this.db
      .prepare(
        `
        SELECT id, actor_id, action, entity_type, entity_id, metadata_json, created_at
        FROM audit_logs
        ORDER BY id DESC
        LIMIT ?
        `,
      )
      .all(safeLimit) as unknown as AuditLogRow[];

    return rows.map(mapRow);
  }
}
