import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPool } from '@hr/database';
import { runMigrations } from '@hr/database/migrate';
import { createAppMetrics, trackDatabase } from '../../apps/api/src/metrics';
import { testConfig } from '../helpers/test-config';
import { appUrl, migratorUrl } from './db-env';

const asOwner = async (sql: string): Promise<void> => {
  const c = new pg.Client({ connectionString: migratorUrl().reveal() });
  await c.connect();
  try {
    await c.query(sql);
  } finally {
    await c.end();
  }
};

describe('database metrics (PostgreSQL, runtime role)', () => {
  let pool: pg.Pool;

  beforeAll(async () => {
    await runMigrations({ databaseUrl: migratorUrl(), direction: 'up' });
    pool = createPool(testConfig({ DATABASE_URL: appUrl().reveal() }).database);
  });
  beforeEach(async () => {
    await asOwner(
      'TRUNCATE hr.outbox_event, hr.leave_status_watch, hr.onboarding_task, hr.onboarding_case CASCADE',
    );
  });
  afterAll(async () => {
    await pool.end();
  });

  it('reads backlog, stuck notifications and awaiting decisions as the runtime role', async () => {
    await asOwner(`
      INSERT INTO hr.outbox_event (event_type, recipient_kind, recipient_ref, leave_request_id, correlation_id, created_at)
      VALUES ('leave.approved', 'employee', 'E-1011', 'LR-1', 'corr-m-1', now() - interval '120 seconds'),
             ('leave.approved', 'employee', 'E-1011', 'LR-2', 'corr-m-2', now());
      UPDATE hr.outbox_event SET attempts = 10 WHERE leave_request_id = 'LR-2';
      INSERT INTO hr.outbox_event (event_type, recipient_kind, recipient_ref, leave_request_id, correlation_id, dispatched_at)
      VALUES ('leave.approved', 'employee', 'E-1011', 'LR-3', 'corr-m-3', now());
      INSERT INTO hr.leave_status_watch (leave_request_id, employee_id, last_status)
      VALUES ('LR-1', 'E-1011', 'pending_approval');
    `);
    const m = createAppMetrics();
    trackDatabase(m, pool);
    const text = await m.registry.render();
    expect(text).not.toContain('hr_metrics_collector_errors_total{');
    expect(m.outboxPending.get()).toBe(2);
    expect(m.outboxStuck.get()).toBe(1);
    expect(m.outboxOldestPendingSeconds.get()).toBeGreaterThanOrEqual(119);
    expect(m.leaveAwaitingHrisDecision.get()).toBe(1);
    expect(m.onboardingOverdueTasks.get()).toBe(0);
  });
});
