import { inTransaction, type TransactionGuards } from '@hr/database';
import type pg from 'pg';
import type { EmployeeId } from '@hr/hris';
import { enqueueOutboxEvents, type OutboxEventInput } from '@hr/notifications';
import {
  OpenCaseExistsError,
  type CancelReason,
  type NewOnboardingTask,
  type OnboardingCase,
  type OnboardingStore,
  type OnboardingTask,
  type OnboardingTx,
} from './store';

const CASE_COLS = `case_id, employee_id, hr_scope, template_id, template_version,
  to_char(start_date, 'YYYY-MM-DD') AS start_date, status, created_by_oid, created_at, completed_at,
  cancelled_at, cancel_reason`;
const TASK_COLS = `task_id, case_id, task_key, owner_kind, owner_employee_id, visibility,
  to_char(due_date, 'YYYY-MM-DD') AS due_date, status, completed_by_oid, completed_at,
  reminder_sent_at, overdue_notified_at`;

interface CaseRow {
  case_id: string;
  employee_id: string;
  hr_scope: string;
  template_id: string;
  template_version: number;
  start_date: string;
  status: OnboardingCase['status'];
  created_by_oid: string;
  created_at: Date;
  completed_at: Date | null;
  cancelled_at: Date | null;
  cancel_reason: CancelReason | null;
}
interface TaskRow {
  task_id: string;
  case_id: string;
  task_key: string;
  owner_kind: OnboardingTask['ownerKind'];
  owner_employee_id: string | null;
  visibility: OnboardingTask['visibility'];
  due_date: string;
  status: OnboardingTask['status'];
  completed_by_oid: string | null;
  completed_at: Date | null;
  reminder_sent_at: Date | null;
  overdue_notified_at: Date | null;
}

const iso = (d: Date | null): string | null => (d === null ? null : d.toISOString());
const toCase = (r: CaseRow): OnboardingCase => ({
  caseId: r.case_id,
  employeeId: r.employee_id as EmployeeId,
  hrScope: r.hr_scope,
  templateId: r.template_id,
  templateVersion: r.template_version,
  startDate: r.start_date,
  status: r.status,
  createdByOid: r.created_by_oid,
  createdAt: r.created_at.toISOString(),
  completedAt: iso(r.completed_at),
  cancelledAt: iso(r.cancelled_at),
  cancelReason: r.cancel_reason,
});
const toTask = (r: TaskRow): OnboardingTask => ({
  taskId: r.task_id,
  caseId: r.case_id,
  taskKey: r.task_key,
  ownerKind: r.owner_kind,
  ownerEmployeeId: r.owner_employee_id as EmployeeId | null,
  visibility: r.visibility,
  dueDate: r.due_date,
  status: r.status,
  completedByOid: r.completed_by_oid,
  completedAt: iso(r.completed_at),
  reminderSentAt: iso(r.reminder_sent_at),
  overdueNotifiedAt: iso(r.overdue_notified_at),
});

class PgOnboardingTx implements OnboardingTx {
  readonly #c: pg.PoolClient;

  constructor(client: pg.PoolClient) {
    this.#c = client;
  }

  async insertCase(c: Parameters<OnboardingTx['insertCase']>[0]): Promise<OnboardingCase> {
    try {
      // A savepoint keeps the outer transaction usable if the unique index rejects the row.
      await this.#c.query('SAVEPOINT insert_case');
      const { rows } = await this.#c.query<CaseRow>(
        `INSERT INTO hr.onboarding_case (employee_id, hr_scope, template_id, template_version, start_date, status, created_by_oid)
         VALUES ($1, $2, $3, $4, $5, 'open', $6) RETURNING ${CASE_COLS}`,
        [c.employeeId, c.hrScope, c.templateId, c.templateVersion, c.startDate, c.createdByOid],
      );
      await this.#c.query('RELEASE SAVEPOINT insert_case');
      return toCase(rows[0] as CaseRow);
    } catch (err) {
      await this.#c.query('ROLLBACK TO SAVEPOINT insert_case');
      if ((err as { code?: unknown }).code === '23505') throw new OpenCaseExistsError();
      throw err;
    }
  }

  async insertTasks(
    caseId: string,
    tasks: readonly NewOnboardingTask[],
  ): Promise<OnboardingTask[]> {
    const out: OnboardingTask[] = [];
    for (const t of tasks) {
      const { rows } = await this.#c.query<TaskRow>(
        `INSERT INTO hr.onboarding_task (case_id, task_key, owner_kind, owner_employee_id, visibility, due_date, status)
         VALUES ($1, $2, $3, $4, $5, $6, 'open') RETURNING ${TASK_COLS}`,
        [caseId, t.taskKey, t.ownerKind, t.ownerEmployeeId, t.visibility, t.dueDate],
      );
      out.push(toTask(rows[0] as TaskRow));
    }
    return out;
  }

  async getCase(
    caseId: string,
    options: { readonly lock?: boolean } = {},
  ): Promise<OnboardingCase | null> {
    const { rows } = await this.#c.query<CaseRow>(
      `SELECT ${CASE_COLS} FROM hr.onboarding_case WHERE case_id = $1${options.lock === true ? ' FOR UPDATE' : ''}`,
      [caseId],
    );
    return rows[0] === undefined ? null : toCase(rows[0]);
  }

  async getTask(
    taskId: string,
    options: { readonly lock?: boolean } = {},
  ): Promise<OnboardingTask | null> {
    const { rows } = await this.#c.query<TaskRow>(
      `SELECT ${TASK_COLS} FROM hr.onboarding_task WHERE task_id = $1${options.lock === true ? ' FOR UPDATE' : ''}`,
      [taskId],
    );
    return rows[0] === undefined ? null : toTask(rows[0]);
  }

  async listTasks(caseId: string): Promise<OnboardingTask[]> {
    const { rows } = await this.#c.query<TaskRow>(
      `SELECT ${TASK_COLS} FROM hr.onboarding_task WHERE case_id = $1 ORDER BY due_date, task_key`,
      [caseId],
    );
    return rows.map(toTask);
  }

  async listCases(
    filter: Parameters<OnboardingTx['listCases']>[0],
    limit: number,
  ): Promise<OnboardingCase[]> {
    const { rows } = await this.#c.query<CaseRow>(
      `SELECT ${CASE_COLS} FROM hr.onboarding_case
        WHERE status = $1
          AND ($2::text[] IS NULL OR hr_scope = ANY($2::text[]))
          AND ($3::text[] IS NULL OR employee_id = ANY($3::text[]))
        ORDER BY start_date, case_id LIMIT $4`,
      [filter.status, filter.scopes ?? null, filter.employeeIds ?? null, limit],
    );
    return rows.map(toCase);
  }

  async completeTask(taskId: string, byOid: string): Promise<OnboardingTask> {
    const { rows } = await this.#c.query<TaskRow>(
      `UPDATE hr.onboarding_task SET status = 'done', completed_by_oid = $2, completed_at = now()
        WHERE task_id = $1 RETURNING ${TASK_COLS}`,
      [taskId, byOid],
    );
    return toTask(rows[0] as TaskRow);
  }

  async completeCase(caseId: string): Promise<OnboardingCase> {
    const { rows } = await this.#c.query<CaseRow>(
      `UPDATE hr.onboarding_case SET status = 'completed', completed_at = now(), updated_at = now()
        WHERE case_id = $1 RETURNING ${CASE_COLS}`,
      [caseId],
    );
    return toCase(rows[0] as CaseRow);
  }

  async cancelCase(caseId: string, byOid: string, reason: CancelReason): Promise<OnboardingCase> {
    const { rows } = await this.#c.query<CaseRow>(
      `UPDATE hr.onboarding_case
          SET status = 'cancelled', cancelled_at = now(), cancelled_by_oid = $2,
              cancel_reason = $3, updated_at = now()
        WHERE case_id = $1 AND status = 'open' RETURNING ${CASE_COLS}`,
      [caseId, byOid, reason],
    );
    if (rows[0] === undefined) throw new Error('case not open');
    return toCase(rows[0]);
  }

  async tasksNeedingNotice(
    today: string,
    until: string,
  ): Promise<{ task: OnboardingTask; case: OnboardingCase }[]> {
    // Lock the candidate tasks (another scanner skips them), then load them.
    const { rows } = await this.#c.query<{ task_id: string; case_id: string }>(
      `SELECT t.task_id, t.case_id
         FROM hr.onboarding_task t JOIN hr.onboarding_case c ON c.case_id = t.case_id
        WHERE t.status = 'open' AND c.status = 'open' AND t.due_date <= $2::date
          AND ((t.due_date < $1::date AND t.overdue_notified_at IS NULL)
            OR (t.due_date >= $1::date AND t.reminder_sent_at IS NULL))
        ORDER BY t.due_date, t.task_id
        FOR UPDATE OF t SKIP LOCKED`,
      [today, until],
    );
    const out: { task: OnboardingTask; case: OnboardingCase }[] = [];
    for (const r of rows) {
      const task = await this.getTask(r.task_id);
      const c = await this.getCase(r.case_id);
      if (task !== null && c !== null) out.push({ task, case: c });
    }
    return out;
  }

  async markReminded(taskId: string): Promise<void> {
    await this.#c.query(
      'UPDATE hr.onboarding_task SET reminder_sent_at = now() WHERE task_id = $1',
      [taskId],
    );
  }

  async setTaskOwner(taskId: string, ownerEmployeeId: EmployeeId | null): Promise<void> {
    await this.#c.query('UPDATE hr.onboarding_task SET owner_employee_id = $2 WHERE task_id = $1', [
      taskId,
      ownerEmployeeId,
    ]);
  }

  async markOverdueNotified(taskId: string): Promise<void> {
    await this.#c.query(
      'UPDATE hr.onboarding_task SET overdue_notified_at = now() WHERE task_id = $1',
      [taskId],
    );
  }

  async enqueue(events: readonly OutboxEventInput[]): Promise<void> {
    await enqueueOutboxEvents(this.#c, events);
  }
}

export class PostgresOnboardingStore implements OnboardingStore {
  readonly #pool: pg.Pool;

  readonly #guards: TransactionGuards;

  constructor(pool: pg.Pool, guards: TransactionGuards = {}) {
    this.#pool = pool;
    this.#guards = guards;
  }

  async transaction<T>(work: (tx: OnboardingTx) => Promise<T>): Promise<T> {
    return inTransaction(this.#pool, (client) => work(new PgOnboardingTx(client)), this.#guards);
  }
}
