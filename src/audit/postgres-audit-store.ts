import {
  normalizeEvent,
  type AuditEvent,
  type AuditQuery,
  type AuditReader,
  type AuditSink,
  type StoredAuditEvent,
} from './audit-event';

interface Queryable {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

interface Row {
  seq: string;
  id: string;
  occurred_at: Date;
  actor_id: string | null;
  actor_type: StoredAuditEvent['actorType'];
  action: string;
  entity_type: string;
  entity_id: string | null;
  result: StoredAuditEvent['result'];
  correlation_id: string;
  metadata_redacted: Record<string, string | number | boolean>;
}

/**
 * Writes to `hr.audit_event`. The runtime role holds INSERT and SELECT only, and triggers
 * refuse UPDATE/DELETE/TRUNCATE even for the owner (migration 20261216130000000).
 */
export class PostgresAuditStore implements AuditSink, AuditReader {
  readonly #db: Queryable;

  constructor(db: Queryable) {
    this.#db = db;
  }

  async record(event: AuditEvent): Promise<void> {
    const e = normalizeEvent(event);
    await this.#db.query(
      `INSERT INTO hr.audit_event
         (actor_id, actor_type, action, entity_type, entity_id, result, correlation_id, metadata_redacted)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
      [
        e.actorId,
        e.actorType,
        e.action,
        e.entityType,
        e.entityId,
        e.result,
        e.correlationId,
        JSON.stringify(e.metadata),
      ],
    );
  }

  async list(
    query: AuditQuery,
  ): Promise<{ events: StoredAuditEvent[]; nextBeforeSeq: number | null }> {
    const limit = Math.min(Math.max(Math.trunc(query.limit), 1), 100);
    const { rows } = await this.#db.query(
      `SELECT seq, id, occurred_at, actor_id, actor_type, action, entity_type, entity_id,
              result, correlation_id, metadata_redacted
         FROM hr.audit_event
        WHERE ($1::bigint IS NULL OR seq < $1::bigint)
        ORDER BY seq DESC
        LIMIT $2`,
      [query.beforeSeq ?? null, limit + 1],
    );
    const page = (rows as Row[]).slice(0, limit);
    const last = page.at(-1);
    return {
      events: page.map((r) => ({
        id: r.id,
        occurredAt: r.occurred_at.toISOString(),
        actorId: r.actor_id,
        actorType: r.actor_type,
        action: r.action,
        entityType: r.entity_type,
        entityId: r.entity_id,
        result: r.result,
        correlationId: r.correlation_id,
        metadata: r.metadata_redacted,
      })),
      nextBeforeSeq: rows.length > limit && last !== undefined ? Number(last.seq) : null,
    };
  }
}
