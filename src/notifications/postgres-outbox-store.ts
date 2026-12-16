import type pg from 'pg';
import type { EmployeeId } from '@hr/hris';
import { backoffSeconds, MAX_ATTEMPTS } from './dispatcher';
import type { OutboxEventInput, OutboxStore, PendingNotification } from './types';

interface Client {
  query(text: string, values?: unknown[]): Promise<unknown>;
}

/** Inserts outbox events inside the caller's transaction (same commit as the change). */
export async function enqueueOutboxEvents(
  client: Client,
  events: readonly OutboxEventInput[],
): Promise<void> {
  for (const e of events) {
    await client.query(
      `INSERT INTO hr.outbox_event
         (event_type, recipient_kind, recipient_ref, leave_request_id, draft_id, case_id,
          task_id, correlation_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        e.eventType,
        e.recipient.kind,
        e.recipient.kind === 'employee' ? e.recipient.employeeId : e.recipient.scope,
        e.leaveRequestId ?? null,
        e.draftId ?? null,
        e.caseId ?? null,
        e.taskId ?? null,
        e.correlationId,
      ],
    );
  }
}

interface Row {
  seq: string;
  event_id: string;
  event_type: PendingNotification['eventType'];
  recipient_kind: 'employee' | 'hr_queue';
  recipient_ref: string;
  leave_request_id: string | null;
  draft_id: string | null;
  case_id: string | null;
  task_id: string | null;
  correlation_id: string;
  attempts: number;
}

export class PostgresOutboxStore implements OutboxStore {
  readonly #pool: pg.Pool;

  constructor(pool: pg.Pool) {
    this.#pool = pool;
  }

  async processBatch(
    limit: number,
    handle: (n: PendingNotification) => Promise<'delivered' | { readonly error: string }>,
  ): Promise<number> {
    const client = await this.#pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<Row>(
        `SELECT seq, event_id, event_type, recipient_kind, recipient_ref, leave_request_id,
                draft_id, case_id, task_id, correlation_id, attempts
           FROM hr.outbox_event
          WHERE dispatched_at IS NULL AND available_at <= now() AND attempts < $2
          ORDER BY available_at, seq
          LIMIT $1
          FOR UPDATE SKIP LOCKED`,
        [limit, MAX_ATTEMPTS],
      );
      for (const r of rows) {
        const outcome = await handle({
          eventId: r.event_id,
          eventType: r.event_type,
          recipient:
            r.recipient_kind === 'employee'
              ? { kind: 'employee', employeeId: r.recipient_ref as EmployeeId }
              : { kind: 'hr_queue', scope: r.recipient_ref },
          ...(r.leave_request_id === null ? {} : { leaveRequestId: r.leave_request_id }),
          ...(r.draft_id === null ? {} : { draftId: r.draft_id }),
          ...(r.case_id === null ? {} : { caseId: r.case_id }),
          ...(r.task_id === null ? {} : { taskId: r.task_id }),
          correlationId: r.correlation_id,
          attempts: r.attempts,
        });
        if (outcome === 'delivered') {
          await client.query('UPDATE hr.outbox_event SET dispatched_at = now() WHERE seq = $1', [
            r.seq,
          ]);
        } else {
          await client.query(
            `UPDATE hr.outbox_event
                SET attempts = attempts + 1, last_error = $2,
                    available_at = now() + make_interval(secs => $3)
              WHERE seq = $1`,
            [r.seq, outcome.error, backoffSeconds(r.attempts + 1)],
          );
        }
      }
      await client.query('COMMIT');
      return rows.length;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}
