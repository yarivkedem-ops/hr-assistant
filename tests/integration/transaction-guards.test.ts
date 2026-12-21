import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPool, inTransaction } from '@hr/database';
import { runMigrations } from '@hr/database/migrate';
import type { EmployeeId } from '@hr/hris';
import { SYNTHETIC_OIDS } from '@hr/identity/testing';
import { PostgresLeaveWorkflowStore } from '@hr/leave';
import { testConfig } from '../helpers/test-config';
import { appUrl, migratorUrl } from './db-env';

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const asOwner = async (sql: string, values: unknown[] = []): Promise<pg.QueryResult> => {
  const c = new pg.Client({ connectionString: migratorUrl().reveal() });
  await c.connect();
  try {
    return await c.query(sql, values);
  } finally {
    await c.end();
  }
};

const newDraft = {
  ownerOid: SYNTHETIC_OIDS.employee,
  employeeId: 'E-1011' as EmployeeId,
  leaveTypeId: 'vacation',
  startDate: '2027-01-03',
  endDate: '2027-01-05',
  partialDay: 'none' as const,
  quantity: 3,
  route: 'manager' as const,
  exceptions: [],
  expiresAt: '2027-01-01T00:00:00.000Z',
};

// Threat model R6: a transaction that waits too long (for example on the HRIS) is ended by
// PostgreSQL, its locks are released and its connection is not reused.
describe('transaction guards (PostgreSQL)', () => {
  let pool: pg.Pool;

  beforeAll(async () => {
    await runMigrations({ databaseUrl: migratorUrl(), direction: 'up' });
    pool = createPool(testConfig({ DATABASE_URL: appUrl().reveal() }).database);
  });

  beforeEach(async () => {
    await asOwner('TRUNCATE hr.leave_draft, hr.idempotency_key, hr.outbox_event');
  });

  afterAll(async () => {
    await pool.end();
  });

  it('sets the idle limit for the transaction only', async () => {
    const inside = await inTransaction(
      pool,
      async (c) =>
        (
          await c.query<{ v: string }>(
            "SELECT current_setting('idle_in_transaction_session_timeout') AS v",
          )
        ).rows[0]?.v,
      { idleInTransactionTimeoutMs: 15_200 },
    );
    expect(inside).toBe('15200ms');
    const unguarded = await inTransaction(
      pool,
      async (c) =>
        (
          await c.query<{ v: string }>(
            "SELECT current_setting('idle_in_transaction_session_timeout') AS v",
          )
        ).rows[0]?.v,
    );
    expect(unguarded).toBe('0');
  });

  it('ends an idle transaction, releases its row lock and rolls back its writes', async () => {
    const store = new PostgresLeaveWorkflowStore(pool, { idleInTransactionTimeoutMs: 200 });
    const draft = await store.transaction((tx) => tx.insertDraft(newDraft));

    const stuck = store.transaction(async (tx) => {
      await tx.getDraft(draft.draftId, { lock: true });
      await tx.updateDraft(draft.draftId, { status: 'discarded' });
      await sleep(800); // longer than the limit, as if the HRIS never answered
      return tx.getDraft(draft.draftId);
    });
    const outcome = stuck.then(
      () => 'committed',
      () => 'failed',
    );

    await sleep(500);
    // Another session can take the lock at once (NOWAIT fails if it is still held).
    const locked = await asOwner(
      'SELECT status FROM hr.leave_draft WHERE draft_id = $1 FOR UPDATE NOWAIT',
      [draft.draftId],
    );
    expect(locked.rows[0]).toEqual({ status: 'draft' });

    expect(await outcome).toBe('failed');
    const after = await store.transaction((tx) => tx.getDraft(draft.draftId));
    expect(after?.status).toBe('draft');
  });

  it('keeps the pool usable after a connection was ended', async () => {
    const guarded = { idleInTransactionTimeoutMs: 150 };
    await expect(
      inTransaction(
        pool,
        async (c) => {
          await sleep(500);
          return c.query('SELECT 1');
        },
        guarded,
      ),
    ).rejects.toThrow();
    for (let i = 0; i < 3; i += 1) {
      const r = await inTransaction(pool, (c) => c.query<{ n: number }>('SELECT 1 AS n'), guarded);
      expect(r.rows[0]?.n).toBe(1);
    }
  });
});
