import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPool } from '@hr/database';
import { runMigrations } from '@hr/database/migrate';
import { createHRISProvider, type EmployeeId } from '@hr/hris';
import { LeaveStatusSync, PostgresLeaveWorkflowStore } from '@hr/leave';
import { MOCK_NOW } from '../helpers/auth';
import { testConfig } from '../helpers/test-config';
import { appUrl, migratorUrl } from './db-env';

const asOwner = async (sql: string, values: unknown[] = []): Promise<pg.QueryResult> => {
  const c = new pg.Client({ connectionString: migratorUrl().reveal() });
  await c.connect();
  try {
    return await c.query(sql, values);
  } finally {
    await c.end();
  }
};

const DANIEL = 'E-1012' as EmployeeId;

describe('leave status watch (PostgreSQL)', () => {
  let pool: pg.Pool;
  let store: PostgresLeaveWorkflowStore;

  beforeAll(async () => {
    await runMigrations({ databaseUrl: migratorUrl(), direction: 'up' });
    pool = createPool(testConfig({ DATABASE_URL: appUrl().reveal() }).database);
    store = new PostgresLeaveWorkflowStore(pool);
  });

  beforeEach(async () => {
    await asOwner('TRUNCATE hr.leave_status_watch, hr.outbox_event');
  });

  afterAll(async () => {
    await pool.end();
  });

  const watch = (id: string, status: 'pending_approval' | 'approved' = 'pending_approval') =>
    store.transaction((tx) => tx.watchStatus({ leaveRequestId: id, employeeId: DANIEL, status }));

  it('claims only due, open watches, and leases them so a second claim skips them', async () => {
    await watch('LR-0003');
    await watch('LR-0004');
    await watch('LR-0001', 'approved'); // final: stored closed, never claimed
    const first = await store.transaction((tx) => tx.claimStatusChecks(10, 60_000));
    expect(first.map((w) => w.leaveRequestId).sort()).toEqual(['LR-0003', 'LR-0004']);
    expect(first[0]).toMatchObject({ employeeId: DANIEL, lastStatus: 'pending_approval' });
    expect(await store.transaction((tx) => tx.claimStatusChecks(10, 60_000))).toEqual([]);
  });

  it('two workers never claim the same watch (SKIP LOCKED)', async () => {
    for (let i = 1; i <= 6; i += 1) await watch(`LR-10${String(i)}`);
    const [a, b] = await Promise.all([
      store.transaction((tx) => tx.claimStatusChecks(3, 60_000)),
      store.transaction((tx) => tx.claimStatusChecks(3, 60_000)),
    ]);
    const ids = [...a, ...b].map((w) => w.leaveRequestId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('records a status with compare-and-set, and a final status closes the watch', async () => {
    await watch('LR-0003');
    expect(
      await store.transaction((tx) => tx.recordStatus('LR-0003', 'approved', 'needs_information')),
    ).toBe(false);
    expect(
      await store.transaction((tx) =>
        tx.recordStatus('LR-0003', 'needs_information', 'pending_approval'),
      ),
    ).toBe(true);
    expect(await store.transaction((tx) => tx.recordStatus('LR-0003', 'needs_information'))).toBe(
      false,
    );
    expect(await store.transaction((tx) => tx.recordStatus('LR-0003', 'approved'))).toBe(true);
    const { rows } = await asOwner(
      'SELECT last_status, closed_at IS NOT NULL AS closed FROM hr.leave_status_watch WHERE leave_request_id = $1',
      ['LR-0003'],
    );
    expect(rows[0]).toEqual({ last_status: 'approved', closed: true });
  });

  it('the database refuses an open watch with a final status', async () => {
    await expect(
      asOwner(
        `INSERT INTO hr.leave_status_watch (leave_request_id, employee_id, last_status)
         VALUES ('LR-0007', 'E-1012', 'approved')`,
      ),
    ).rejects.toThrow(/leave_status_watch_final_is_closed/);
  });

  it('end to end: a decision in the HRIS becomes one outbox event for the employee', async () => {
    const hris = createHRISProvider('mock', { now: () => MOCK_NOW });
    await watch('LR-0003');
    await hris.decideLeaveRequest(
      'LR-0003',
      { decision: 'approve', deciderId: 'E-1002' },
      { correlationId: 'corr-int-0001', idempotencyKey: 'int-approve-0001' },
    );
    const sync = new LeaveStatusSync({ hris, store, now: () => MOCK_NOW, intervalMs: 60_000 });
    expect(await sync.run()).toMatchObject({ checked: 1, changed: 1, closed: 1 });
    const { rows } = await asOwner(
      `SELECT event_type, recipient_kind, recipient_ref, leave_request_id FROM hr.outbox_event`,
    );
    expect(rows).toEqual([
      {
        event_type: 'leave.approved',
        recipient_kind: 'employee',
        recipient_ref: 'E-1012',
        leave_request_id: 'LR-0003',
      },
    ]);
  });
});
