import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PostgresAuditStore } from '@hr/audit';
import { demoHrScopes } from '@hr/authorization';
import { createPool } from '@hr/database';
import { runMigrations } from '@hr/database/migrate';
import { createHRISProvider } from '@hr/hris';
import { PostgresIdempotencyStore } from '@hr/idempotency';
import { SYNTHETIC_OIDS } from '@hr/identity/testing';
import { OnboardingService, PostgresOnboardingStore } from '@hr/onboarding';
import {
  OutboxDispatcher,
  PostgresOutboxStore,
  RecordingNotificationSink,
} from '@hr/notifications';
import { buildApp } from '../../apps/api/src/app';
import { hrisAuthFixture, MOCK_NOW } from '../helpers/auth';
import { LogCapture } from '../helpers/log-capture';
import { testConfig } from '../helpers/test-config';
import { appUrl, migratorUrl } from './db-env';

const asOwner = async (sql: string): Promise<pg.QueryResult> => {
  const c = new pg.Client({ connectionString: migratorUrl().reveal() });
  await c.connect();
  try {
    return await c.query(sql);
  } finally {
    await c.end();
  }
};
const hrActor = {
  kind: 'user' as const,
  oid: SYNTHETIC_OIDS.hr,
  tenantId: 't',
  roles: ['Employee', 'HR'] as ('Employee' | 'HR')[],
  scopes: [],
  employeeId: null,
  employeeLink: 'not_checked' as const,
  hrScopes: ['dept-ops'],
};
const allow = () => Promise.resolve('hrScope' as const);

describe('onboarding persistence (PostgreSQL)', () => {
  let pool: pg.Pool;
  let service: OnboardingService;

  beforeAll(async () => {
    await runMigrations({ databaseUrl: migratorUrl(), direction: 'up' });
    pool = createPool(testConfig({ DATABASE_URL: appUrl().reveal() }).database);
    service = new OnboardingService({
      hris: createHRISProvider('mock', { now: () => MOCK_NOW }),
      store: new PostgresOnboardingStore(pool),
      now: () => MOCK_NOW,
      timeZone: 'Asia/Jerusalem',
    });
  });
  beforeEach(async () => {
    await asOwner(
      'TRUNCATE hr.onboarding_task, hr.onboarding_case, hr.outbox_event, hr.idempotency_key CASCADE',
    );
  });
  afterAll(async () => {
    await pool.end();
  });

  it('cancels a case: reason, who and when recorded; reminders skip it; a new case can be opened', async () => {
    const c = await service.openCase(
      hrActor,
      { employeeId: 'E-1015', startDate: '2026-12-20' },
      allow,
    );
    const cancelled = await service.cancelCase(hrActor, c.caseId, { reason: 'duplicate' }, allow);
    expect(cancelled.status).toBe('cancelled');
    const row: unknown = (
      await asOwner(
        `SELECT status, cancel_reason, cancelled_by_oid, cancelled_at IS NOT NULL AS has_time
           FROM hr.onboarding_case WHERE case_id = '${c.caseId}'`,
      )
    ).rows[0];
    expect(row).toEqual({
      status: 'cancelled',
      cancel_reason: 'duplicate',
      cancelled_by_oid: SYNTHETIC_OIDS.hr,
      has_time: true,
    });
    const events: unknown = (
      await asOwner(
        `SELECT recipient_ref FROM hr.outbox_event WHERE event_type = 'onboarding.case_cancelled' ORDER BY seq`,
      )
    ).rows;
    expect(events).toEqual([{ recipient_ref: 'E-1015' }, { recipient_ref: 'E-1002' }]);
    expect(await service.runReminders()).toEqual({ reminded: 0, overdue: 0 });
    await expect(
      service.cancelCase(hrActor, c.caseId, { reason: 'other' }, allow),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(
      service.openCase(hrActor, { employeeId: 'E-1015', startDate: '2026-12-27' }, allow),
    ).resolves.toMatchObject({ status: 'open' });
  });

  it('a manager task can be pointed at the current manager, or at nobody (runtime role)', async () => {
    const c = await service.openCase(hrActor, { employeeId: 'E-1051' }, allow);
    const task = c.tasks.find((t) => t.ownerKind === 'manager');
    expect(task).toBeDefined();
    const store = new PostgresOnboardingStore(pool);
    for (const owner of ['E-1003', null] as const) {
      await store.transaction((tx) =>
        tx.setTaskOwner(task?.taskId ?? '', owner as Parameters<typeof tx.setTaskOwner>[1]),
      );
      const row: unknown = (
        await asOwner(
          `SELECT owner_employee_id FROM hr.onboarding_task WHERE task_id = '${task?.taskId ?? ''}'`,
        )
      ).rows[0];
      expect(row).toEqual({ owner_employee_id: owner });
    }
  });

  it('the database refuses a cancelled case without a reason', async () => {
    const c = await service.openCase(hrActor, { employeeId: 'E-1051' }, allow);
    await expect(
      asOwner(`UPDATE hr.onboarding_case SET status = 'cancelled' WHERE case_id = '${c.caseId}'`),
    ).rejects.toThrow(/onboarding_case_cancelled/);
  });

  it('opens a case with tasks and outbox events in one transaction (runtime role)', async () => {
    const c = await service.openCase(hrActor, { employeeId: 'E-1051' }, allow);
    expect(c).toMatchObject({
      templateId: 'operations',
      startDate: '2027-01-17',
      progress: { total: 9 },
    });
    const counts: unknown = (
      await asOwner(
        `SELECT (SELECT count(*) FROM hr.onboarding_task)::int AS tasks, (SELECT count(*) FROM hr.outbox_event WHERE case_id IS NOT NULL)::int AS events`,
      )
    ).rows[0];
    expect(counts).toEqual({ tasks: 9, events: 2 });
  });

  it('allows only one open case per person, even under concurrent requests', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 4 }, () => service.openCase(hrActor, { employeeId: 'E-1051' }, allow)),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of results)
      if (r.status === 'rejected')
        expect(r.reason).toMatchObject({ code: 'CONFLICT', reason: 'case_already_open' });
    expect((await asOwner('SELECT count(*)::int AS n FROM hr.onboarding_task')).rows[0]).toEqual({
      n: 9,
    });
  });

  it('reminders are idempotent and delivered through the outbox', async () => {
    await service.openCase(hrActor, { employeeId: 'E-1015', startDate: '2026-12-20' }, allow);
    expect(await service.runReminders()).toEqual({ reminded: 2, overdue: 1 });
    expect(await service.runReminders()).toEqual({ reminded: 0, overdue: 0 });
    const sink = new RecordingNotificationSink();
    await new OutboxDispatcher({
      store: new PostgresOutboxStore(pool),
      sink,
      log: { info: () => undefined, warn: () => undefined, error: () => undefined },
      pollMs: 1_000,
    }).runOnce();
    expect(sink.delivered.map((n) => n.eventType).sort()).toEqual([
      'onboarding.case_opened',
      'onboarding.case_opened',
      'onboarding.task_due_soon',
      'onboarding.task_due_soon',
      'onboarding.task_overdue',
    ]);
    expect(sink.delivered.every((n) => n.caseId !== undefined)).toBe(true);
  });

  it.each([
    ['DELETE cases', 'DELETE FROM hr.onboarding_case'],
    ['DELETE tasks', 'DELETE FROM hr.onboarding_task'],
    ['TRUNCATE tasks', 'TRUNCATE hr.onboarding_task'],
  ])('runtime role cannot %s', async (_n, sql) => {
    await expect(pool.query(sql)).rejects.toMatchObject({ code: '42501' });
  });

  it('constraints refuse a done task without who/when, and unknown owner kinds', async () => {
    const c = await service.openCase(hrActor, { employeeId: 'E-1051' }, allow);
    await expect(
      pool.query(`UPDATE hr.onboarding_task SET status = 'done' WHERE case_id = $1`, [c.caseId]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      pool.query(`UPDATE hr.onboarding_task SET owner_kind = 'robot' WHERE case_id = $1`, [
        c.caseId,
      ]),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('end to end through the API with PostgreSQL stores', async () => {
    const hris = createHRISProvider('mock', { now: () => MOCK_NOW });
    const fx = await hrisAuthFixture(hris);
    const onboarding = new OnboardingService({
      hris,
      store: new PostgresOnboardingStore(pool),
      now: () => MOCK_NOW,
      timeZone: 'Asia/Jerusalem',
    });
    const app = await buildApp({
      ...fx,
      onboarding,
      audit: new PostgresAuditStore(pool),
      hrScopes: demoHrScopes(['dept-ops']),
      leave: { ...fx.leave, idempotency: new PostgresIdempotencyStore(pool) },
      config: testConfig({ DATABASE_URL: appUrl().reveal() }),
      readiness: () => Promise.resolve({ ready: true }),
      logStream: new LogCapture(),
    });
    try {
      const hr = {
        authorization: `Bearer ${await fx.issuer.mint({ oid: SYNTHETIC_OIDS.hr, roles: ['HR'] })}`,
      };
      const opened = await app.inject({
        method: 'POST',
        url: '/api/v1/onboarding/cases',
        headers: { ...hr, 'idempotency-key': 'onb-int-key-01' },
        payload: { employeeId: 'E-1015', startDate: '2026-12-20' },
      });
      expect(opened.statusCode).toBe(201);
      const replay = await app.inject({
        method: 'POST',
        url: '/api/v1/onboarding/cases',
        headers: { ...hr, 'idempotency-key': 'onb-int-key-01' },
        payload: { employeeId: 'E-1015', startDate: '2026-12-20' },
      });
      expect(replay.headers['idempotent-replayed']).toBe('true');
      const caseId = opened.json<{ case: { caseId: string } }>().case.caseId;
      expect(replay.json<{ case: { caseId: string } }>().case.caseId).toBe(caseId);

      const lior = {
        authorization: `Bearer ${await fx.issuer.mint({ oid: 'a0000000-0000-4000-8000-000000001015' })}`,
      };
      const view = await app.inject({
        method: 'GET',
        url: `/api/v1/onboarding/cases/${caseId}`,
        headers: lior,
      });
      const tasks = view.json<{
        case: { tasks: { taskId: string; taskKey: string; visibility: string }[] };
      }>().case.tasks;
      expect(tasks.every((t) => t.visibility === 'all')).toBe(true);
      const own = tasks.find((t) => t.taskKey === 'code_of_conduct')?.taskId ?? '';
      const done = await app.inject({
        method: 'POST',
        url: `/api/v1/onboarding/tasks/${own}/complete`,
        headers: { ...lior, 'idempotency-key': 'onb-int-key-02' },
      });
      expect(done.json()).toMatchObject({ task: { status: 'done' } });
      const row = (
        await asOwner(
          `SELECT status, completed_by_oid FROM hr.onboarding_task WHERE task_key = 'code_of_conduct'`,
        )
      ).rows[0] as { status: string; completed_by_oid: string };
      expect(row).toEqual({
        status: 'done',
        completed_by_oid: 'a0000000-0000-4000-8000-000000001015',
      });
      const audited = (
        await asOwner(
          `SELECT action, result FROM hr.audit_event WHERE action LIKE 'onboarding.%' ORDER BY seq`,
        )
      ).rows as { action: string; result: string }[];
      expect(audited).toEqual(
        expect.arrayContaining([
          { action: 'onboarding.case.manage', result: 'allowed' },
          { action: 'onboarding.task.complete_own', result: 'allowed' },
        ]),
      );
    } finally {
      await app.close();
    }
  });
});
