import type {
  BeginResult,
  IdempotencyOutcome,
  IdempotencyScope,
  IdempotencyStore,
} from './idempotency-store';
import { STALE_IN_PROGRESS_SECONDS } from './idempotency-store';

interface Queryable {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[]; rowCount?: number | null }>;
}

interface Row {
  operation: string;
  request_hash: string;
  state: 'in_progress' | 'completed';
  status_code: number | null;
  result_type: string | null;
  result_id: string | null;
  reason: string | null;
  stale: boolean;
}

export class PostgresIdempotencyStore implements IdempotencyStore {
  readonly #db: Queryable;

  constructor(db: Queryable) {
    this.#db = db;
  }

  async begin(s: IdempotencyScope): Promise<BeginResult> {
    const inserted = await this.#db.query(
      `INSERT INTO hr.idempotency_key (actor_oid, idem_key, operation, request_hash, state)
       VALUES ($1, $2, $3, $4, 'in_progress')
       ON CONFLICT (actor_oid, idem_key) DO NOTHING RETURNING 1`,
      [s.actorOid, s.key, s.operation, s.requestHash],
    );
    if (inserted.rows.length === 1) return { kind: 'started' };

    const { rows } = await this.#db.query(
      `SELECT operation, request_hash, state, status_code, result_type, result_id, reason,
              created_at < now() - make_interval(secs => $3) AS stale
         FROM hr.idempotency_key WHERE actor_oid = $1 AND idem_key = $2`,
      [s.actorOid, s.key, STALE_IN_PROGRESS_SECONDS],
    );
    const row = rows[0] as Row | undefined;
    if (row === undefined) return this.begin(s); // released concurrently: try again
    if (row.operation !== s.operation || row.request_hash !== s.requestHash)
      return { kind: 'mismatch' };
    if (row.state === 'in_progress') {
      if (!row.stale) return { kind: 'in_progress' };
      const retaken = await this.#db.query(
        `UPDATE hr.idempotency_key SET created_at = now()
          WHERE actor_oid = $1 AND idem_key = $2 AND state = 'in_progress'
            AND created_at < now() - make_interval(secs => $3) RETURNING 1`,
        [s.actorOid, s.key, STALE_IN_PROGRESS_SECONDS],
      );
      return retaken.rows.length === 1 ? { kind: 'started' } : { kind: 'in_progress' };
    }
    return {
      kind: 'replay',
      outcome: {
        statusCode: row.status_code ?? 500,
        ...(row.result_type === null ? {} : { resultType: row.result_type }),
        ...(row.result_id === null ? {} : { resultId: row.result_id }),
        ...(row.reason === null ? {} : { reason: row.reason }),
      },
    };
  }

  async complete(s: IdempotencyScope, o: IdempotencyOutcome): Promise<void> {
    await this.#db.query(
      `UPDATE hr.idempotency_key
          SET state = 'completed', status_code = $3, result_type = $4, result_id = $5,
              reason = $6, completed_at = now()
        WHERE actor_oid = $1 AND idem_key = $2`,
      [s.actorOid, s.key, o.statusCode, o.resultType ?? null, o.resultId ?? null, o.reason ?? null],
    );
  }

  async release(s: IdempotencyScope): Promise<void> {
    await this.#db.query(
      `DELETE FROM hr.idempotency_key WHERE actor_oid = $1 AND idem_key = $2 AND state = 'in_progress'`,
      [s.actorOid, s.key],
    );
  }
}
