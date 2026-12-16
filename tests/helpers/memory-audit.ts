import {
  normalizeEvent,
  type AuditEvent,
  type AuditQuery,
  type AuditReader,
  type AuditSink,
  type StoredAuditEvent,
} from '@hr/audit';

/** In-memory audit store for unit tests. Applies the same normalization as Postgres. */
export class MemoryAuditStore implements AuditSink, AuditReader {
  readonly events: StoredAuditEvent[] = [];
  /** When set, record() rejects (simulates the database being down). */
  failing = false;
  #seq = 0;

  record(event: AuditEvent): Promise<void> {
    if (this.failing) return Promise.reject(new Error('audit store down'));
    const e = normalizeEvent(event);
    this.#seq += 1;
    this.events.push({
      id: `evt-${this.#seq}`,
      occurredAt: new Date(0).toISOString(),
      actorId: e.actorId,
      actorType: e.actorType,
      action: e.action,
      entityType: e.entityType,
      entityId: e.entityId,
      result: e.result,
      correlationId: e.correlationId,
      metadata: e.metadata,
    });
    return Promise.resolve();
  }

  list(query: AuditQuery): Promise<{ events: StoredAuditEvent[]; nextBeforeSeq: number | null }> {
    const withSeq = this.events.map((e, i) => ({ e, seq: i + 1 })).reverse();
    const filtered = withSeq.filter(
      (x) => query.beforeSeq === undefined || x.seq < query.beforeSeq,
    );
    const page = filtered.slice(0, query.limit);
    const last = page.at(-1);
    return Promise.resolve({
      events: page.map((x) => x.e),
      nextBeforeSeq: filtered.length > query.limit && last !== undefined ? last.seq : null,
    });
  }
}
