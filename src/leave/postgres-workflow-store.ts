import type pg from 'pg';
import type { EmployeeId } from '@hr/hris';
import type {
  DraftPatch,
  LeaveDraft,
  LeaveWorkflowStore,
  LeaveWorkflowTx,
  NewLeaveDraft,
} from './workflow-store';
import type { OutboxEventInput } from '@hr/notifications';

const COLUMNS = `draft_id, owner_oid, employee_id, leave_type_id,
  to_char(start_date, 'YYYY-MM-DD') AS start_date, to_char(end_date, 'YYYY-MM-DD') AS end_date,
  partial_day, quantity::float8 AS quantity, route, exceptions, status, hr_scope, comment,
  hris_request_id, decided_by_oid, created_at, updated_at, expires_at`;

interface Row {
  draft_id: string;
  owner_oid: string;
  employee_id: string;
  leave_type_id: string;
  start_date: string;
  end_date: string;
  partial_day: LeaveDraft['partialDay'];
  quantity: number;
  route: LeaveDraft['route'];
  exceptions: LeaveDraft['exceptions'];
  status: LeaveDraft['status'];
  hr_scope: string | null;
  comment: string | null;
  hris_request_id: string | null;
  decided_by_oid: string | null;
  created_at: Date;
  updated_at: Date;
  expires_at: Date;
}

const toDraft = (r: Row): LeaveDraft => ({
  draftId: r.draft_id,
  ownerOid: r.owner_oid,
  employeeId: r.employee_id as EmployeeId,
  leaveTypeId: r.leave_type_id,
  startDate: r.start_date,
  endDate: r.end_date,
  partialDay: r.partial_day,
  quantity: r.quantity,
  route: r.route,
  exceptions: r.exceptions,
  status: r.status,
  hrScope: r.hr_scope,
  comment: r.comment,
  hrisRequestId: r.hris_request_id,
  decidedByOid: r.decided_by_oid,
  createdAt: r.created_at.toISOString(),
  updatedAt: r.updated_at.toISOString(),
  expiresAt: r.expires_at.toISOString(),
});

const PATCH_COLUMNS: Readonly<Record<keyof DraftPatch, string>> = {
  status: 'status',
  hrScope: 'hr_scope',
  comment: 'comment',
  hrisRequestId: 'hris_request_id',
  decidedByOid: 'decided_by_oid',
};

class PgTx implements LeaveWorkflowTx {
  readonly #c: pg.PoolClient;

  constructor(client: pg.PoolClient) {
    this.#c = client;
  }

  async insertDraft(d: NewLeaveDraft): Promise<LeaveDraft> {
    const { rows } = await this.#c.query<Row>(
      `INSERT INTO hr.leave_draft
         (owner_oid, employee_id, leave_type_id, start_date, end_date, partial_day, quantity,
          route, exceptions, status, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'draft', $10)
       RETURNING ${COLUMNS}`,
      [
        d.ownerOid,
        d.employeeId,
        d.leaveTypeId,
        d.startDate,
        d.endDate,
        d.partialDay,
        d.quantity,
        d.route,
        d.exceptions,
        d.expiresAt,
      ],
    );
    return toDraft(rows[0] as Row);
  }

  async getDraft(
    draftId: string,
    options: { readonly lock?: boolean } = {},
  ): Promise<LeaveDraft | null> {
    const { rows } = await this.#c.query<Row>(
      `SELECT ${COLUMNS} FROM hr.leave_draft WHERE draft_id = $1${options.lock === true ? ' FOR UPDATE' : ''}`,
      [draftId],
    );
    return rows[0] === undefined ? null : toDraft(rows[0]);
  }

  async updateDraft(draftId: string, patch: DraftPatch): Promise<LeaveDraft> {
    const sets: string[] = [];
    const values: unknown[] = [draftId];
    for (const [key, column] of Object.entries(PATCH_COLUMNS) as [keyof DraftPatch, string][]) {
      if (Object.hasOwn(patch, key)) {
        values.push(patch[key]);
        sets.push(`${column} = $${values.length}`);
      }
    }
    const { rows } = await this.#c.query<Row>(
      `UPDATE hr.leave_draft SET ${[...sets, 'updated_at = now()'].join(', ')}
        WHERE draft_id = $1 RETURNING ${COLUMNS}`,
      values,
    );
    if (rows[0] === undefined) throw new Error('draft not found');
    return toDraft(rows[0]);
  }

  async listHrReview(scopes: readonly string[], limit: number): Promise<LeaveDraft[]> {
    if (scopes.length === 0) return [];
    const { rows } = await this.#c.query<Row>(
      `SELECT ${COLUMNS} FROM hr.leave_draft
        WHERE status = 'hr_review' AND hr_scope = ANY($1::text[])
        ORDER BY created_at, draft_id LIMIT $2`,
      [scopes, limit],
    );
    return rows.map(toDraft);
  }

  async listByOwner(
    employeeId: EmployeeId,
    statuses: readonly LeaveDraft['status'][],
    limit: number,
  ): Promise<LeaveDraft[]> {
    const { rows } = await this.#c.query<Row>(
      `SELECT ${COLUMNS} FROM hr.leave_draft
        WHERE employee_id = $1 AND status = ANY($2::text[])
        ORDER BY created_at DESC, draft_id LIMIT $3`,
      [employeeId, statuses, limit],
    );
    return rows.map(toDraft);
  }

  async enqueue(events: readonly OutboxEventInput[]): Promise<void> {
    for (const e of events) {
      await this.#c.query(
        `INSERT INTO hr.outbox_event
           (event_type, recipient_kind, recipient_ref, leave_request_id, draft_id, correlation_id)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          e.eventType,
          e.recipient.kind,
          e.recipient.kind === 'employee' ? e.recipient.employeeId : e.recipient.scope,
          e.leaveRequestId ?? null,
          e.draftId ?? null,
          e.correlationId,
        ],
      );
    }
  }
}

/** Runs workflow changes and their outbox events in one PostgreSQL transaction. */
export class PostgresLeaveWorkflowStore implements LeaveWorkflowStore {
  readonly #pool: pg.Pool;

  constructor(pool: pg.Pool) {
    this.#pool = pool;
  }

  async transaction<T>(work: (tx: LeaveWorkflowTx) => Promise<T>): Promise<T> {
    const client = await this.#pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(new PgTx(client));
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}
