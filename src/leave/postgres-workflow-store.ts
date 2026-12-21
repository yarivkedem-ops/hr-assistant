import { inTransaction, type TransactionGuards } from '@hr/database';
import type pg from 'pg';
import type { EmployeeId } from '@hr/hris';
import type {
  DraftPatch,
  LeaveDraft,
  LeaveWorkflowStore,
  LeaveWorkflowTx,
  NewLeaveDraft,
  StatusWatch,
  WatchStatus,
} from './workflow-store';
import { enqueueOutboxEvents, type OutboxEventInput } from '@hr/notifications';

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
    await enqueueOutboxEvents(this.#c, events);
  }

  async watchStatus(w: {
    readonly leaveRequestId: string;
    readonly employeeId: EmployeeId;
    readonly status: WatchStatus;
  }): Promise<void> {
    await this.#c.query(
      `INSERT INTO hr.leave_status_watch (leave_request_id, employee_id, last_status, closed_at)
       VALUES ($1, $2, $3, CASE WHEN $3 IN ('pending_approval', 'needs_information') THEN NULL ELSE now() END)
       ON CONFLICT (leave_request_id) DO NOTHING`,
      [w.leaveRequestId, w.employeeId, w.status],
    );
  }

  async recordStatus(
    leaveRequestId: string,
    to: WatchStatus,
    from?: WatchStatus,
  ): Promise<boolean> {
    const { rowCount } = await this.#c.query(
      `UPDATE hr.leave_status_watch
          SET last_status = $2, updated_at = now(),
              closed_at = CASE WHEN $2 IN ('pending_approval', 'needs_information') THEN NULL
                               ELSE coalesce(closed_at, now()) END
        WHERE leave_request_id = $1 AND ($3::text IS NULL OR last_status = $3)
          AND last_status IS DISTINCT FROM $2`,
      [leaveRequestId, to, from ?? null],
    );
    return (rowCount ?? 0) > 0;
  }

  async claimStatusChecks(limit: number, leaseMs: number): Promise<StatusWatch[]> {
    const { rows } = await this.#c.query<{
      leave_request_id: string;
      employee_id: string;
      last_status: WatchStatus;
      created_at: Date;
    }>(
      `UPDATE hr.leave_status_watch w
          SET next_check_at = now() + make_interval(secs => $2::double precision / 1000)
         FROM (SELECT leave_request_id FROM hr.leave_status_watch
                WHERE closed_at IS NULL AND next_check_at <= now()
                ORDER BY next_check_at, leave_request_id
                LIMIT $1 FOR UPDATE SKIP LOCKED) due
        WHERE w.leave_request_id = due.leave_request_id
        RETURNING w.leave_request_id, w.employee_id, w.last_status, w.created_at`,
      [limit, leaseMs],
    );
    return rows.map((r) => ({
      leaveRequestId: r.leave_request_id,
      employeeId: r.employee_id as EmployeeId,
      lastStatus: r.last_status,
      createdAt: r.created_at.toISOString(),
    }));
  }

  async closeWatch(leaveRequestId: string): Promise<void> {
    await this.#c.query(
      `UPDATE hr.leave_status_watch SET closed_at = now(), updated_at = now()
        WHERE leave_request_id = $1 AND closed_at IS NULL`,
      [leaveRequestId],
    );
  }
}

/** Runs workflow changes and their outbox events in one PostgreSQL transaction. */
export class PostgresLeaveWorkflowStore implements LeaveWorkflowStore {
  readonly #pool: pg.Pool;

  readonly #guards: TransactionGuards;

  constructor(pool: pg.Pool, guards: TransactionGuards = {}) {
    this.#pool = pool;
    this.#guards = guards;
  }

  async transaction<T>(work: (tx: LeaveWorkflowTx) => Promise<T>): Promise<T> {
    return inTransaction(this.#pool, (client) => work(new PgTx(client)), this.#guards);
  }
}
