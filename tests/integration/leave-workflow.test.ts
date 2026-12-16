import { createHash } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PostgresAuditStore } from '@hr/audit';
import { createPool } from '@hr/database';
import { runMigrations } from '@hr/database/migrate';
import { createHRISProvider, type EmployeeId } from '@hr/hris';
import { PostgresIdempotencyStore } from '@hr/idempotency';
import { SYNTHETIC_OIDS } from '@hr/identity/testing';
import { LeaveService, PostgresLeaveWorkflowStore } from '@hr/leave';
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

const noLog = { info: () => undefined, warn: () => undefined, error: () => undefined };
const asOwner = async (sql: string, values: unknown[] = []): Promise<pg.QueryResult> => {
  const c = new pg.Client({ connectionString: migratorUrl().reveal() });
  await c.connect();
  try {
    return await c.query(sql, values);
  } finally {
    await c.end();
  }
};
const hash = (s: string): string => createHash('sha256').update(s).digest('hex');

describe('leave workflow persistence (PostgreSQL)', () => {
  let pool: pg.Pool;
  let workflow: PostgresLeaveWorkflowStore;

  beforeAll(async () => {
    await runMigrations({ databaseUrl: migratorUrl(), direction: 'up' });
    pool = createPool(testConfig({ DATABASE_URL: appUrl().reveal() }).database);
    workflow = new PostgresLeaveWorkflowStore(pool);
  });

  beforeEach(async () => {
    await asOwner('TRUNCATE hr.leave_draft, hr.idempotency_key, hr.outbox_event');
  });

  afterAll(async () => {
    await pool.end();
  });

  const newDraft = {
    ownerOid: SYNTHETIC_OIDS.employee,
    employeeId: 'E-1011' as EmployeeId,
    leaveTypeId: 'vacation',
    startDate: '2027-01-03',
    endDate: '2027-01-05',
    partialDay: 'none' as const,
    quantity: 2.5,
    route: 'manager' as const,
    exceptions: [],
    expiresAt: '2027-01-01T00:00:00.000Z',
  };

  describe('drafts and outbox (runtime role)', () => {
    it('inserts, reads, updates and lists drafts with exact dates and quantities', async () => {
      const d = await workflow.transaction((tx) => tx.insertDraft(newDraft));
      expect(d).toMatchObject({
        status: 'draft',
        startDate: '2027-01-03',
        endDate: '2027-01-05',
        quantity: 2.5,
        exceptions: [],
      });
      const reviewed = await workflow.transaction((tx) =>
        tx.updateDraft(d.draftId, {
          status: 'hr_review',
          hrScope: 'dept-ops',
          comment: 'note (demo)',
        }),
      );
      expect(reviewed).toMatchObject({
        status: 'hr_review',
        hrScope: 'dept-ops',
        comment: 'note (demo)',
      });
      expect(await workflow.transaction((tx) => tx.listHrReview(['dept-ops'], 10))).toHaveLength(1);
      expect(await workflow.transaction((tx) => tx.listHrReview(['dept-fin'], 10))).toHaveLength(0);
      expect(await workflow.transaction((tx) => tx.listHrReview([], 10))).toHaveLength(0);
      expect(
        await workflow.transaction((tx) =>
          tx.listByOwner('E-1011' as EmployeeId, ['hr_review'], 10),
        ),
      ).toHaveLength(1);
      expect(
        await workflow.transaction((tx) => tx.getDraft('00000000-0000-4000-8000-000000000000')),
      ).toBeNull();
    });

    it('rolls back the whole unit of work (draft change and outbox) on error', async () => {
      const d = await workflow.transaction((tx) => tx.insertDraft(newDraft));
      await expect(
        workflow.transaction(async (tx) => {
          await tx.updateDraft(d.draftId, { status: 'discarded' });
          await tx.enqueue([
            {
              eventType: 'leave.submitted',
              recipient: { kind: 'employee', employeeId: 'E-1011' as EmployeeId },
              draftId: d.draftId,
              correlationId: 'corr-rollback-01',
            },
          ]);
          throw new Error('boom');
        }),
      ).rejects.toThrow('boom');
      expect((await workflow.transaction((tx) => tx.getDraft(d.draftId)))?.status).toBe('draft');
      expect((await asOwner('SELECT count(*)::int AS n FROM hr.outbox_event')).rows[0]).toEqual({
        n: 0,
      });
    });

    it.each([
      ['a comment outside HR review', { comment: 'x' }],
      ['submitted without an HRIS reference', { status: 'submitted' as const }],
      ['HR review without a scope', { status: 'hr_review' as const }],
      ['an email as HR scope', { status: 'hr_review' as const, hrScope: 'a@b.test' }],
    ])('constraints refuse %s', async (_n, patch) => {
      const d = await workflow.transaction((tx) => tx.insertDraft(newDraft));
      await expect(
        workflow.transaction((tx) => tx.updateDraft(d.draftId, patch)),
      ).rejects.toMatchObject({ code: '23514' });
    });

    it.each([
      ['DELETE drafts', 'DELETE FROM hr.leave_draft'],
      ['DELETE outbox events', 'DELETE FROM hr.outbox_event'],
      ['TRUNCATE drafts', 'TRUNCATE hr.leave_draft'],
      ['DROP drafts', 'DROP TABLE hr.leave_draft'],
    ])('runtime role cannot %s', async (_n, sql) => {
      await expect(pool.query(sql)).rejects.toMatchObject({ code: '42501' });
    });
  });

  describe('idempotency keys (runtime role)', () => {
    const store = () => new PostgresIdempotencyStore(pool);
    const scope = (key: string, body = 'a') => ({
      actorOid: SYNTHETIC_OIDS.employee,
      key,
      operation: 'leave.draft.create',
      requestHash: hash(body),
    });

    it('start → complete → replay; another body → mismatch; another caller → independent', async () => {
      const s = store();
      expect(await s.begin(scope('int-key-0001'))).toEqual({ kind: 'started' });
      expect(await s.begin(scope('int-key-0001'))).toEqual({ kind: 'in_progress' });
      await s.complete(scope('int-key-0001'), {
        statusCode: 201,
        resultType: 'leave_draft',
        resultId: 'D-1',
      });
      expect(await s.begin(scope('int-key-0001'))).toEqual({
        kind: 'replay',
        outcome: { statusCode: 201, resultType: 'leave_draft', resultId: 'D-1' },
      });
      expect(await s.begin(scope('int-key-0001', 'b'))).toEqual({ kind: 'mismatch' });
      expect(await s.begin({ ...scope('int-key-0001'), actorOid: SYNTHETIC_OIDS.manager })).toEqual(
        { kind: 'started' },
      );
      // No response body is stored — only the reference.
      const cols = await asOwner(
        "SELECT column_name FROM information_schema.columns WHERE table_schema = 'hr' AND table_name = 'idempotency_key'",
      );
      expect(cols.rows.map((r: { column_name: string }) => r.column_name)).not.toContain(
        'response_body',
      );
    });

    it('release frees an in-progress key; a stale in-progress key can be retaken', async () => {
      const s = store();
      await s.begin(scope('int-key-0002'));
      await s.release(scope('int-key-0002'));
      expect(await s.begin(scope('int-key-0002'))).toEqual({ kind: 'started' });
      await asOwner(
        "UPDATE hr.idempotency_key SET created_at = now() - interval '10 minutes' WHERE idem_key = 'int-key-0002'",
      );
      expect(await s.begin(scope('int-key-0002'))).toEqual({ kind: 'started' });
      expect(await s.begin(scope('int-key-0002'))).toEqual({ kind: 'in_progress' });
    });

    it('concurrent first use: exactly one caller starts', async () => {
      const s = store();
      const results = await Promise.all(
        Array.from({ length: 5 }, () => s.begin(scope('int-key-0003'))),
      );
      expect(results.filter((r) => r.kind === 'started')).toHaveLength(1);
    });
  });

  describe('outbox dispatch (runtime role)', () => {
    async function enqueue(n: number): Promise<void> {
      await workflow.transaction((tx) =>
        tx.enqueue(
          Array.from({ length: n }, (_, i) => ({
            eventType: 'leave.approved' as const,
            recipient: { kind: 'employee' as const, employeeId: 'E-1011' as EmployeeId },
            leaveRequestId: `LR-${String(i + 1).padStart(4, '0')}`,
            correlationId: 'corr-outbox-int-1',
          })),
        ),
      );
    }

    it('delivers once; failures are retried later with backoff', async () => {
      await enqueue(2);
      const sink = new RecordingNotificationSink();
      sink.failNext = 1;
      const d = new OutboxDispatcher({
        store: new PostgresOutboxStore(pool),
        sink,
        log: noLog,
        pollMs: 1_000,
      });
      expect(await d.runOnce()).toBe(2);
      expect(sink.delivered).toHaveLength(1);
      const failed = (
        await asOwner(
          'SELECT attempts, last_error, available_at > now() AS later FROM hr.outbox_event WHERE dispatched_at IS NULL',
        )
      ).rows;
      expect(failed).toEqual([{ attempts: 1, last_error: 'sink_unavailable', later: true }]);
      expect(await d.runOnce()).toBe(0); // not due yet
      await asOwner('UPDATE hr.outbox_event SET available_at = now() WHERE dispatched_at IS NULL');
      expect(await d.runOnce()).toBe(1);
      expect(sink.delivered).toHaveLength(2);
    });

    it('two dispatchers never deliver the same event twice (SKIP LOCKED)', async () => {
      await enqueue(20);
      const sink = new RecordingNotificationSink();
      const slowSink = {
        name: 'slow',
        deliver: async (n: Parameters<typeof sink.deliver>[0]) => {
          await new Promise((r) => setTimeout(r, 5));
          await sink.deliver(n);
        },
      };
      const a = new OutboxDispatcher({
        store: new PostgresOutboxStore(pool),
        sink: slowSink,
        log: noLog,
        pollMs: 1_000,
        batchSize: 7,
      });
      const b = new OutboxDispatcher({
        store: new PostgresOutboxStore(pool),
        sink: slowSink,
        log: noLog,
        pollMs: 1_000,
        batchSize: 7,
      });
      for (let i = 0; i < 4; i++) await Promise.all([a.runOnce(), b.runOnce()]);
      const ids = sink.delivered.map((n) => n.eventId);
      expect(ids).toHaveLength(20);
      expect(new Set(ids).size).toBe(20);
    });
  });

  describe('end to end through the API with PostgreSQL stores', () => {
    it('draft → confirm → manager decision → notifications, with idempotent replays', async () => {
      const hris = createHRISProvider('mock', { now: () => MOCK_NOW });
      const fx = await hrisAuthFixture(hris);
      const idempotency = new PostgresIdempotencyStore(pool);
      const app = await buildApp({
        ...fx,
        audit: new PostgresAuditStore(pool),
        leave: {
          service: new LeaveService({
            hris,
            store: workflow,
            now: () => MOCK_NOW,
            timeZone: 'Asia/Jerusalem',
            draftTtlMinutes: 30,
          }),
          idempotency,
        },
        config: testConfig({ DATABASE_URL: appUrl().reveal() }),
        readiness: () => Promise.resolve({ ready: true }),
        logStream: new LogCapture(),
      });
      try {
        const noa = {
          authorization: `Bearer ${await fx.issuer.mint({ oid: SYNTHETIC_OIDS.employee })}`,
        };
        const eitan = {
          authorization: `Bearer ${await fx.issuer.mint({ oid: SYNTHETIC_OIDS.manager })}`,
        };
        const post = (
          headers: Record<string, string>,
          url: string,
          key: string,
          payload: object = {},
        ) =>
          app.inject({
            method: 'POST',
            url: `/api/v1${url}`,
            headers: { ...headers, 'idempotency-key': key },
            payload,
          });

        const body = { leaveTypeId: 'vacation', startDate: '2027-01-17', endDate: '2027-01-19' };
        const d1 = await post(noa, '/leave-requests', 'e2e-int-key-001', body);
        const d2 = await post(noa, '/leave-requests', 'e2e-int-key-001', body);
        expect(d1.statusCode).toBe(201);
        expect(d2.headers['idempotent-replayed']).toBe('true');
        const draftId = d1.json<{ draft: { draftId: string } }>().draft.draftId;
        expect(d2.json<{ draft: { draftId: string } }>().draft.draftId).toBe(draftId);

        const c = await post(noa, `/leave-requests/drafts/${draftId}/confirm`, 'e2e-int-key-002');
        expect(c.statusCode).toBe(201);
        const id = c.json<{ leaveRequest: { leaveRequestId: string } }>().leaveRequest
          .leaveRequestId;

        const dec = await post(eitan, `/approvals/${id}/decision`, 'e2e-int-key-003', {
          decision: 'approve',
        });
        expect(dec.json()).toMatchObject({ leaveRequest: { status: 'approved' } });
        const replay = await post(eitan, `/approvals/${id}/decision`, 'e2e-int-key-003', {
          decision: 'approve',
        });
        expect(replay.headers['idempotent-replayed']).toBe('true');
        expect(replay.json()).toMatchObject({ leaveRequest: { status: 'approved' } });

        const draftRow: unknown = (
          await asOwner(
            'SELECT status, hris_request_id, comment FROM hr.leave_draft WHERE draft_id = $1',
            [draftId],
          )
        ).rows[0];
        expect(draftRow).toEqual({ status: 'submitted', hris_request_id: id, comment: null });

        const sink = new RecordingNotificationSink();
        await new OutboxDispatcher({
          store: new PostgresOutboxStore(pool),
          sink,
          log: noLog,
          pollMs: 1_000,
        }).runOnce();
        expect(sink.delivered.map((n) => n.eventType)).toEqual([
          'leave.submitted',
          'leave.approval_requested',
          'leave.approved',
        ]);

        const audited = (
          await asOwner(
            "SELECT action, result FROM hr.audit_event WHERE action LIKE 'leave.%' ORDER BY seq",
          )
        ).rows;
        expect(audited).toEqual(
          expect.arrayContaining([{ action: 'leave.request.decide', result: 'allowed' }]),
        );
      } finally {
        await app.close();
      }
    });
  });
});
