import type { Logger } from 'pino';
import type { AuditLogRecord, AuditLogRepository } from '../repositories/audit-log-repository.js';
import { sanitizeMetadata } from '../utils/logger.js';

export interface RecordAuditInput {
  actorId: string;
  action: string;
  entityType: string;
  entityId: string;
  metadata?: Record<string, unknown>;
  createdAt?: string;
}

export class AuditService {
  private readonly repository: AuditLogRepository;
  private readonly logger: Logger;

  public constructor(repository: AuditLogRepository, logger: Logger) {
    this.repository = repository;
    this.logger = logger;
  }

  public record(input: RecordAuditInput): number {
    const sanitized = sanitizeMetadata(input.metadata ?? {});
    const metadataJson = JSON.stringify(sanitized);

    const id = this.repository.insert({
      actorId: input.actorId,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      metadataJson,
      createdAt: input.createdAt,
    });

    this.logger.info(
      {
        auditId: id,
        actorId: input.actorId,
        action: input.action,
        entityType: input.entityType,
        entityId: input.entityId,
      },
      'Audit event recorded',
    );

    return id;
  }

  public listRecent(limit = 20): AuditLogRecord[] {
    return this.repository.listRecent(limit);
  }
}
