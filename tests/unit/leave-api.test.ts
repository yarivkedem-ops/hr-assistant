import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { demoHrScopes, type HrScopeResolver } from '@hr/authorization';
import { createHRISProvider, type HRISProvider } from '@hr/hris';
import { SYNTHETIC_OIDS } from '@hr/identity/testing';
import { LeaveService, LeaveStatusSync } from '@hr/leave';
import { OutboxDispatcher, RecordingNotificationSink } from '@hr/notifications';
import { buildApp } from '../../apps/api/src/app';
import { hrisAuthFixture, MOCK_NOW } from '../helpers/auth';
import { LogCapture } from '../helpers/log-capture';
import { MemoryIdempotencyStore, MemoryWorkflowStore } from '../helpers/memory-stores';
import { testConfig } from '../helpers/test-config';

/** Generated object IDs of seed people without a named test identity. */
const oidOf = (employee: number): string =>
  `a0000000-0000-4000-8000-${String(employee).padStart(12, '0')}`;
const PEOPLE = {
  noa: SYNTHETIC_OIDS.employee, // E-1011, reports to E-1002
  eitan: SYNTHETIC_OIDS.manager, // E-1002, head of Operations
  daniel: oidOf(1012), // E-1012, Operations peer of Noa
  ronit: oidOf(1001), // E-1001, chief executive (skip-level for Noa)
  michal: oidOf(1003), // E-1003, head of Finance
  maya: SYNTHETIC_OIDS.hr, // E-1031, HR business partner
  ben: SYNTHETIC_OIDS.itAdmin, // E-1041
  hila: SYNTHETIC_OIDS.auditor, // E-1022
};

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

interface Env {
  app: FastifyInstance;
  hris: HRISProvider;
  workflow: MemoryWorkflowStore;
  idempotency: MemoryIdempotencyStore;
  logs: LogCapture;
  audit: Awaited<ReturnType<typeof hrisAuthFixture>>['audit'];
  clock: { now: Date };
  /** A key of PEOPLE, or a raw object ID. */
  as: (who: string, roles?: string[]) => Promise<Caller>;
}

interface Caller {
  get(url: string): Promise<LightMyRequestResponse>;
  post(url: string, body?: unknown, key?: string | null): Promise<LightMyRequestResponse>;
}

interface QueueBody {
  decision: unknown;
  items: { leaveRequestId: string }[];
}

let keySeq = 0;
const newKey = (): string => `test-key-${String(++keySeq).padStart(6, '0')}`;

async function make(
  opts: { hris?: HRISProvider; hrScopes?: HrScopeResolver; approvalUrl?: string } = {},
): Promise<Env> {
  const clock = { now: new Date(MOCK_NOW) };
  const hris = opts.hris ?? createHRISProvider('mock', { now: () => clock.now });
  const fx = await hrisAuthFixture(hris);
  const workflow = new MemoryWorkflowStore();
  const idempotency = new MemoryIdempotencyStore();
  const logs = new LogCapture();
  app = await buildApp({
    ...fx,
    ...(opts.hrScopes === undefined ? {} : { hrScopes: opts.hrScopes }),
    leave: {
      service: new LeaveService({
        hris,
        store: workflow,
        now: () => clock.now,
        timeZone: 'Asia/Jerusalem',
        draftTtlMinutes: 30,
        ...(opts.approvalUrl === undefined ? {} : { approvalUrl: opts.approvalUrl }),
      }),
      idempotency,
    },
    config: testConfig({
      LOG_LEVEL: 'info',
      RATE_LIMIT_MAX: '10000',
      RATE_LIMIT_USER_MAX: '10000',
    }),
    readiness: () => Promise.resolve({ ready: true }),
    logStream: logs,
  });
  const a = app;
  const as = async (who: string, roles: string[] = []): Promise<Caller> => {
    const oid = (PEOPLE as Record<string, string>)[who] ?? who;
    const token = await fx.issuer.mint({ oid, ...(roles.length > 0 ? { roles } : {}) });
    const headers = { authorization: `Bearer ${token}` };
    return {
      get: (url) => a.inject({ method: 'GET', url: `/api/v1${url}`, headers }),
      post: (url, body, key = newKey()) =>
        a.inject({
          method: 'POST',
          url: `/api/v1${url}`,
          headers: { ...headers, ...(key === null ? {} : { 'idempotency-key': key }) },
          payload: body ?? {},
        }),
    };
  };
  return { app: a, hris, workflow, idempotency, logs, audit: fx.audit, clock, as };
}

const vacation = (startDate: string, endDate: string, extra: Record<string, unknown> = {}) => ({
  leaveTypeId: 'vacation',
  startDate,
  endDate,
  ...extra,
});

describe('E2E: request → confirm → pending → manager decision → employee notified', () => {
  it('runs the whole leave flow with explicit confirmation and outbox notifications', async () => {
    const env = await make();
    const noa = await env.as('noa');

    // 1. Draft: validated against the HRIS, summarized, nothing sent yet.
    const drafted = await noa.post('/leave-requests', vacation('2027-01-03', '2027-01-05'));
    expect(drafted.statusCode).toBe(201);
    const { draft, balanceAfter } = drafted.json<{
      draft: { draftId: string; status: string; route: string; quantity: number };
      balanceAfter: number;
    }>();
    expect(draft).toMatchObject({ status: 'draft', route: 'manager', quantity: 3 });
    expect(balanceAfter).toBe(13); // 2027 sample entitlement 16 − 3
    const before = await env.hris.listLeaveRequests(
      { employeeIds: ['E-1011' as never], from: '2027-01-03', to: '2027-01-05' },
      { correlationId: 'corr-check-0001' },
    );
    expect(before.ok && before.data).toEqual([]);

    // 2. Explicit confirmation → HRIS request pending for the direct manager.
    const confirmed = await noa.post(`/leave-requests/drafts/${draft.draftId}/confirm`, {
      comment: 'Family trip (demo)',
    });
    expect(confirmed.statusCode).toBe(201);
    const lr = confirmed.json<{
      outcome: string;
      leaveRequest: { leaveRequestId: string; status: string; approverId: string; isMock: boolean };
    }>();
    expect(lr).toMatchObject({
      outcome: 'submitted',
      leaveRequest: { status: 'pending_approval', approverId: 'E-1002', isMock: true },
    });
    const id = lr.leaveRequest.leaveRequestId;

    // 3. The manager sees it in the approval queue, with the employee's (demo) name.
    const eitan = await env.as('eitan');
    const queue = (await eitan.get('/manager/approvals')).json<{
      items: { leaveRequestId: string; employeeDisplayName: string }[];
    }>();
    expect(queue.items.find((i) => i.leaveRequestId === id)).toMatchObject({
      employeeDisplayName: 'Noa Levin (demo)',
    });

    // 4. Manager approves.
    const decided = await eitan.post(`/approvals/${id}/decision`, { decision: 'approve' });
    expect(decided.statusCode).toBe(200);
    expect(decided.json()).toMatchObject({ leaveRequest: { status: 'approved' } });

    // 5. Outbox → sink: the manager was asked, the employee was told.
    const sink = new RecordingNotificationSink();
    const dispatcher = new OutboxDispatcher({
      store: env.workflow,
      sink,
      log: { info: () => undefined, warn: () => undefined, error: () => undefined },
      pollMs: 1_000,
    });
    await dispatcher.runOnce();
    expect(
      sink.delivered.map(
        (n) =>
          `${n.eventType}→${n.recipient.kind === 'employee' ? n.recipient.employeeId : n.recipient.scope}`,
      ),
    ).toEqual([
      'leave.submitted→E-1011',
      'leave.approval_requested→E-1002',
      'leave.approved→E-1011',
    ]);
    expect(sink.delivered.every((n) => n.leaveRequestId === id)).toBe(true);
    expect(env.workflow.pending()).toEqual([]);

    // The employee sees the approved request; the comment never reached logs or audit.
    const mine = (await noa.get('/me/leave-requests?status=approved&from=2027-01-01')).json<{
      items: { leaveRequestId: string; comment: string }[];
    }>();
    expect(mine.items.map((i) => i.leaveRequestId)).toEqual([id]);
    expect(mine.items[0]?.comment).toBe('Family trip (demo)');
    expect(env.logs.text).not.toContain('Family trip');
    expect(JSON.stringify(env.audit.events)).not.toContain('Family trip');
    // Writes are audited when allowed (draft, confirm, decision).
    const allowed = env.audit.events.filter((e) => e.result === 'allowed').map((e) => e.action);
    expect(allowed).toEqual(
      expect.arrayContaining(['leave.request.create', 'leave.request.decide']),
    );
  });

  it('auto-approves a leave type that needs no approval and tells the employee', async () => {
    const env = await make();
    const noa = await env.as('noa');
    const d = (
      await noa.post('/leave-requests', {
        leaveTypeId: 'sick',
        startDate: '2026-12-16',
        endDate: '2026-12-16',
      })
    ).json<{ draft: { draftId: string; route: string } }>();
    expect(d.draft.route).toBe('auto_approved');
    const c = await noa.post(`/leave-requests/drafts/${d.draft.draftId}/confirm`);
    expect(c.json()).toMatchObject({
      outcome: 'submitted',
      leaveRequest: { status: 'approved', approverId: null },
    });
    expect(env.workflow.events.map((e) => e.eventType)).toEqual(['leave.auto_approved']);
  });

  it('the employee can cancel a pending request; the approver is told', async () => {
    const env = await make();
    const daniel = await env.as('daniel');
    const res = await daniel.post('/leave-requests/LR-0003/cancel');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ leaveRequest: { status: 'cancelled' } });
    expect(env.workflow.events).toEqual([
      expect.objectContaining({
        eventType: 'leave.cancelled',
        recipient: { kind: 'employee', employeeId: 'E-1002' },
      }),
    ]);
  });

  it('request information → needs_information, employee notified', async () => {
    const env = await make();
    const eitan = await env.as('eitan');
    const res = await eitan.post('/approvals/LR-0004/decision', {
      decision: 'request_information',
      comment: 'Which project covers you? (demo)',
    });
    expect(res.json()).toMatchObject({ leaveRequest: { status: 'needs_information' } });
    expect(env.workflow.events.map((e) => e.eventType)).toEqual(['leave.information_requested']);
    const noNote = await eitan.post('/approvals/LR-0003/decision', {
      decision: 'request_information',
    });
    expect(noNote.statusCode).toBe(422);
  });
});

describe('over-balance and retroactive requests are routed to HR (never auto-decided)', () => {
  const overBalance = vacation('2027-03-07', '2027-03-31'); // 18 working days > 16 available

  it('confirm → HR review; HR without scopes cannot see or decide it', async () => {
    const env = await make();
    const noa = await env.as('noa');
    const d = (await noa.post('/leave-requests', overBalance)).json<{
      draft: { draftId: string; route: string; exceptions: string[] };
      balanceAfter: number;
    }>();
    expect(d.draft).toMatchObject({ route: 'hr_exception', exceptions: ['insufficient_balance'] });
    expect(d.balanceAfter).toBe(-2);
    const c = await noa.post(`/leave-requests/drafts/${d.draft.draftId}/confirm`, {
      comment: 'Long trip, will discuss (demo)',
    });
    expect(c.statusCode).toBe(202);
    expect(c.json()).toMatchObject({ outcome: 'hr_review', draft: { status: 'hr_review' } });
    expect(env.workflow.events.map((e) => [e.eventType, e.recipient])).toEqual([
      ['leave.exception_raised', { kind: 'hr_queue', scope: 'dept-ops' }],
      ['leave.submitted', { kind: 'employee', employeeId: 'E-1011' }],
    ]);
    // Nothing reached the HRIS, so the manager cannot approve it.
    const eitanQueue = (await (await env.as('eitan')).get('/manager/approvals')).json<{
      items: { startDate: string }[];
    }>();
    expect(eitanQueue.items.some((i) => i.startDate === '2027-03-07')).toBe(false);
    // The employee sees it waiting for HR.
    expect((await noa.get('/me/leave-requests')).json()).toMatchObject({
      awaitingHr: [{ draftId: d.draft.draftId, status: 'hr_review' }],
    });

    // Approved default M2-4: HR has no scopes → empty queue, decision denied (404) and audited.
    const maya = await env.as('maya', ['HR']);
    expect((await maya.get('/hr/leave-exceptions')).json()).toEqual({ items: [] });
    const denied = await maya.post(`/hr/leave-exceptions/${d.draft.draftId}/decision`, {
      decision: 'approve',
    });
    expect(denied.statusCode).toBe(404);
    expect(env.audit.events.at(-1)).toMatchObject({
      action: 'leave.exception.decide',
      result: 'denied',
    });
  });

  it('HR with the department in scope approves → HRIS request → manager approval as usual', async () => {
    const env = await make({ hrScopes: demoHrScopes(['dept-ops']) });
    const noa = await env.as('noa');
    const d = (await noa.post('/leave-requests', overBalance)).json<{
      draft: { draftId: string };
    }>();
    await noa.post(`/leave-requests/drafts/${d.draft.draftId}/confirm`, {
      comment: 'Please consider (demo)',
    });

    const maya = await env.as('maya', ['HR']);
    const list = (await maya.get('/hr/leave-exceptions')).json<{
      items: { draftId: string; comment: string; exceptions: string[] }[];
    }>();
    expect(list.items).toEqual([
      expect.objectContaining({
        draftId: d.draft.draftId,
        comment: 'Please consider (demo)',
        exceptions: ['insufficient_balance'],
      }),
    ]);

    const approved = await maya.post(`/hr/leave-exceptions/${d.draft.draftId}/decision`, {
      decision: 'approve',
    });
    expect(approved.statusCode).toBe(200);
    const lr = approved.json<{
      outcome: string;
      leaveRequest: { leaveRequestId: string; status: string; approverId: string; comment: string };
    }>();
    expect(lr).toMatchObject({
      outcome: 'submitted',
      leaveRequest: {
        status: 'pending_approval',
        approverId: 'E-1002',
        comment: 'Please consider (demo)',
      },
    });
    // The comment is cleared from the workflow table once it has reached the HRIS (M4-3).
    expect(env.workflow.drafts.get(d.draft.draftId)?.comment).toBeNull();
    // HR approval of the exception is not approval of the leave: the manager still decides.
    const eitan = await env.as('eitan');
    expect(
      (
        await eitan.post(`/approvals/${lr.leaveRequest.leaveRequestId}/decision`, {
          decision: 'reject',
        })
      ).json(),
    ).toMatchObject({
      leaveRequest: { status: 'rejected' },
    });
    // HR outside the scope (Finance) sees nothing.
    const env2 = await make({ hrScopes: demoHrScopes(['dept-fin']) });
    const noa2 = await env2.as('noa');
    const d2 = (await noa2.post('/leave-requests', overBalance)).json<{
      draft: { draftId: string };
    }>();
    await noa2.post(`/leave-requests/drafts/${d2.draft.draftId}/confirm`);
    const mayaFin = await env2.as('maya', ['HR']);
    expect((await mayaFin.get('/hr/leave-exceptions')).json()).toEqual({ items: [] });
    expect(
      (
        await mayaFin.post(`/hr/leave-exceptions/${d2.draft.draftId}/decision`, {
          decision: 'approve',
        })
      ).statusCode,
    ).toBe(404);
  });

  it('HR rejects → closed locally, employee notified, comment cleared', async () => {
    const env = await make({ hrScopes: demoHrScopes(['dept-ops']) });
    const noa = await env.as('noa');
    const d = (await noa.post('/leave-requests', vacation('2026-12-13', '2026-12-14'))).json<{
      draft: { draftId: string; exceptions: string[] };
    }>();
    expect(d.draft.exceptions).toEqual(['retroactive']);
    await noa.post(`/leave-requests/drafts/${d.draft.draftId}/confirm`, {
      comment: 'Forgot to file (demo)',
    });
    const maya = await env.as('maya', ['HR']);
    const res = await maya.post(`/hr/leave-exceptions/${d.draft.draftId}/decision`, {
      decision: 'reject',
    });
    expect(res.json()).toMatchObject({ outcome: 'hr_rejected', draft: { status: 'hr_rejected' } });
    expect(env.workflow.drafts.get(d.draft.draftId)?.comment).toBeNull();
    expect(env.workflow.events.at(-1)).toMatchObject({
      eventType: 'leave.exception_rejected',
      recipient: { kind: 'employee', employeeId: 'E-1011' },
    });
    expect(
      (
        await maya.post(`/hr/leave-exceptions/${d.draft.draftId}/decision`, { decision: 'approve' })
      ).json(),
    ).toMatchObject({ reason: 'invalid_transition' });
  });

  it('non-HR roles are denied the HR queue (audited)', async () => {
    const env = await make({ hrScopes: demoHrScopes(['dept-ops']) });
    for (const [who, roles] of [
      ['noa', []],
      ['ben', ['ITAdmin']],
      ['hila', ['Auditor']],
      ['eitan', ['HRAdmin']],
    ] as const) {
      const res = await (await env.as(who, [...roles])).get('/hr/leave-exceptions');
      expect(res.statusCode, who).toBe(403);
    }
    expect(
      env.audit.events.filter((e) => e.action === 'leave.exception.read' && e.result === 'denied'),
    ).toHaveLength(4);
  });
});

describe('business-rule violations (422, nothing stored)', () => {
  it.each([
    ['only a weekend', vacation('2027-01-08', '2027-01-09'), 'no_working_days'],
    ['too little notice', vacation('2026-12-17', '2026-12-17'), 'insufficient_notice'],
    [
      'unknown type',
      { leaveTypeId: 'sabbatical', startDate: '2027-01-03', endDate: '2027-01-03' },
      'unknown_leave_type',
    ],
    ['a two-year span', vacation('2027-01-03', '2029-01-03'), 'exceeds_max_consecutive_days'],
  ])('%s → %s', async (_n, body, code) => {
    const env = await make();
    const res = await (await env.as('noa')).post('/leave-requests', body);
    expect(res.statusCode).toBe(422);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.json<{ violations: { code: string }[] }>().violations.map((v) => v.code)).toContain(
      code,
    );
    expect(env.workflow.drafts.size).toBe(0);
  });

  it('overlap with an existing request (including one just submitted) is refused', async () => {
    const env = await make();
    const daniel = await env.as('daniel');
    const res = await daniel.post('/leave-requests', vacation('2026-12-29', '2026-12-30')); // LR-0003 covers the 29th
    expect(res.json<{ violations: { code: string }[] }>().violations).toContainEqual({
      code: 'overlaps_existing_request',
      path: 'startDate',
    });
  });

  it.each([
    ['malformed dates', vacation('2027-02-30', '2027-03-01')],
    [
      'extra fields (e.g. trying to set the owner)',
      vacation('2027-01-03', '2027-01-03', { employeeId: 'E-1012' }),
    ],
    ['end before start', vacation('2027-01-05', '2027-01-03')],
    [
      'a partial day over several days',
      vacation('2027-01-03', '2027-01-04', { partialDay: 'first_half' }),
    ],
  ])('%s → 400', async (_n, body) => {
    const env = await make();
    expect((await (await env.as('noa')).post('/leave-requests', body)).statusCode).toBe(400);
  });

  it('a request that became invalid between draft and confirm is re-checked and refused', async () => {
    const env = await make();
    const daniel = await env.as('daniel');
    const d = (await daniel.post('/leave-requests', vacation('2027-02-14', '2027-02-15'))).json<{
      draft: { draftId: string };
    }>();
    // Meanwhile an overlapping request appears in the HRIS (e.g. filed through another channel).
    await env.hris.createLeaveRequest(
      {
        employeeId: 'E-1012',
        leaveTypeId: 'vacation',
        startDate: '2027-02-15',
        endDate: '2027-02-15',
      },
      { correlationId: 'corr-other-0001', idempotencyKey: 'other-channel-0001' },
    );
    const c = await daniel.post(`/leave-requests/drafts/${d.draft.draftId}/confirm`);
    expect(c.statusCode).toBe(422);
    expect(env.workflow.drafts.get(d.draft.draftId)?.status).toBe('discarded');
  });
});

describe('idempotency (ADR-009)', () => {
  it('every write requires an Idempotency-Key', async () => {
    const env = await make();
    const noa = await env.as('noa');
    for (const url of [
      '/leave-requests',
      '/leave-requests/LR-0001/cancel',
      '/approvals/LR-0003/decision',
    ]) {
      const res = await noa.post(url, vacation('2027-01-03', '2027-01-05'), null);
      expect(res.statusCode, url).toBe(400);
      expect(res.json(), url).toMatchObject({ reason: 'idempotency_key_required' });
    }
    expect(
      (await noa.post('/leave-requests', vacation('2027-01-03', '2027-01-05'), 'short')).statusCode,
    ).toBe(400);
  });

  it('a retry returns the same draft; the same key with another body is a 409', async () => {
    const env = await make();
    const noa = await env.as('noa');
    const key = newKey();
    const first = await noa.post('/leave-requests', vacation('2027-01-03', '2027-01-05'), key);
    const retry = await noa.post('/leave-requests', vacation('2027-01-03', '2027-01-05'), key);
    expect(retry.statusCode).toBe(201);
    expect(retry.headers['idempotent-replayed']).toBe('true');
    expect(retry.json<{ draft: { draftId: string } }>().draft.draftId).toBe(
      first.json<{ draft: { draftId: string } }>().draft.draftId,
    );
    expect(env.workflow.drafts.size).toBe(1);
    const reused = await noa.post('/leave-requests', vacation('2027-01-03', '2027-01-04'), key);
    expect(reused.statusCode).toBe(409);
    expect(reused.json()).toMatchObject({ reason: 'idempotency_key_reused' });
  });

  it('confirming twice (even with different keys) creates exactly one HRIS request', async () => {
    const env = await make();
    const noa = await env.as('noa');
    const d = (await noa.post('/leave-requests', vacation('2027-01-03', '2027-01-05'))).json<{
      draft: { draftId: string };
    }>();
    const a = await noa.post(`/leave-requests/drafts/${d.draft.draftId}/confirm`);
    const b = await noa.post(`/leave-requests/drafts/${d.draft.draftId}/confirm`);
    expect(b.json<{ leaveRequest: { leaveRequestId: string } }>().leaveRequest.leaveRequestId).toBe(
      a.json<{ leaveRequest: { leaveRequestId: string } }>().leaveRequest.leaveRequestId,
    );
    const list = await env.hris.listLeaveRequests(
      { employeeIds: ['E-1011' as never], from: '2027-01-03', to: '2027-01-05' },
      { correlationId: 'corr-check-0002' },
    );
    expect(list.ok && list.data).toHaveLength(1);
    expect(
      env.workflow.events.filter((e) => e.eventType === 'leave.approval_requested'),
    ).toHaveLength(1);
  });

  it('keys are per caller: the same key from two people does not collide', async () => {
    const env = await make();
    const key = newKey();
    const a = await (
      await env.as('noa')
    ).post('/leave-requests', vacation('2027-01-03', '2027-01-05'), key);
    const b = await (
      await env.as('daniel')
    ).post('/leave-requests', vacation('2027-01-17', '2027-01-18'), key);
    expect([a.statusCode, b.statusCode]).toEqual([201, 201]);
  });

  it('a failed write releases the key so the retry can succeed', async () => {
    const hris = createHRISProvider('mock', {
      now: () => MOCK_NOW,
      faults: { getLeavePolicies: 'unavailable' },
    });
    const env = await make({ hris });
    const noa = await env.as('noa');
    const key = newKey();
    const down = await noa.post('/leave-requests', vacation('2027-01-03', '2027-01-05'), key);
    expect(down.statusCode).toBe(503);
    expect(down.json()).toMatchObject({
      code: 'DEPENDENCY_UNAVAILABLE',
      reason: 'hris_unavailable',
    });
    expect(env.idempotency.records.size).toBe(0);
    expect(env.workflow.drafts.size).toBe(0);
  });
});

describe('authorization on every record (negative cases)', () => {
  it("an employee cannot read, cancel or decide a peer's request (404, audited)", async () => {
    const env = await make();
    const noa = await env.as('noa');
    expect((await noa.get('/leave-requests/LR-0003')).statusCode).toBe(404);
    expect((await noa.post('/leave-requests/LR-0003/cancel')).statusCode).toBe(404);
    expect(
      (await noa.post('/approvals/LR-0003/decision', { decision: 'approve' })).statusCode,
    ).toBe(404);
    expect((await noa.get('/leave-requests/LR-9999')).statusCode).toBe(404);
    const denials = env.audit.events.filter((e) => e.result === 'denied');
    expect(denials.length).toBeGreaterThanOrEqual(4);
    expect(denials.every((e) => e.actorId === PEOPLE.noa)).toBe(true);
    // Nothing changed in the HRIS.
    const r = await env.hris.getLeaveRequest('LR-0003', { correlationId: 'corr-check-0003' });
    expect(r.ok && r.data.status).toBe('pending_approval');
  });

  it('a manager cannot decide for a non-report, a skip-level report, or themselves', async () => {
    const env = await make();
    const eitan = await env.as('eitan');
    expect(
      (await eitan.post('/approvals/LR-0006/decision', { decision: 'approve' })).statusCode,
    ).toBe(404); // Finance
    const own = await eitan.post('/approvals/LR-0008/decision', { decision: 'approve' }); // his own request
    expect(own.statusCode).toBe(403);
    const ronit = await env.as('ronit');
    expect(
      (await ronit.post('/approvals/LR-0004/decision', { decision: 'approve' })).statusCode,
    ).toBe(404); // skip-level
    expect(
      (await ronit.post('/approvals/LR-0008/decision', { decision: 'approve' })).json(),
    ).toMatchObject({ leaveRequest: { status: 'approved' } });
  });

  it("nobody can confirm someone else's draft", async () => {
    const env = await make();
    const d = (
      await (await env.as('noa')).post('/leave-requests', vacation('2027-01-03', '2027-01-05'))
    ).json<{ draft: { draftId: string } }>();
    const daniel = await env.as('daniel');
    expect(
      (await daniel.post(`/leave-requests/drafts/${d.draft.draftId}/confirm`)).statusCode,
    ).toBe(404);
    expect((await daniel.get(`/leave-requests/drafts/${d.draft.draftId}`)).statusCode).toBe(404);
    expect(env.workflow.drafts.get(d.draft.draftId)?.status).toBe('draft');
  });

  it("ITAdmin and Auditor get no access to others' HR records", async () => {
    const env = await make();
    for (const [who, roles] of [
      ['ben', ['ITAdmin']],
      ['hila', ['Auditor']],
    ] as const) {
      const c = await env.as(who, [...roles]);
      expect((await c.get('/leave-requests/LR-0003')).statusCode, who).toBe(404);
      expect(
        (await c.post('/approvals/LR-0003/decision', { decision: 'reject' })).statusCode,
        who,
      ).toBe(404);
      expect((await c.get('/manager/approvals')).json(), who).toEqual({
        items: [],
        decision: { mode: 'in_app' },
      });
    }
  });

  it("a manager reads a direct report's request; HR reads within scope only", async () => {
    const env = await make({ hrScopes: demoHrScopes(['dept-ops']) });
    expect((await (await env.as('eitan')).get('/leave-requests/LR-0003')).statusCode).toBe(200);
    const maya = await env.as('maya', ['HR']);
    expect((await maya.get('/leave-requests/LR-0003')).statusCode).toBe(200); // Operations
    expect((await maya.get('/leave-requests/LR-0006')).statusCode).toBe(404); // Finance
  });

  it('a tenant member unknown to the HRIS cannot file leave; an HRIS outage on linking is a 503', async () => {
    const env = await make();
    const stranger = await env.as('0abcdef0-1234-4567-89ab-0123456789ab');
    expect(
      (await stranger.post('/leave-requests', vacation('2027-01-03', '2027-01-05'))).statusCode,
    ).toBe(403);
    expect((await stranger.get('/me/leave-balances')).statusCode).toBe(403);
    expect((await stranger.get('/leave-types')).statusCode).toBe(200);

    const down = await make({
      hris: createHRISProvider('mock', {
        now: () => MOCK_NOW,
        faults: { getEmployeeByIdentity: 'timeout' },
      }),
    });
    const noa = await down.as('noa');
    const res = await noa.get('/me/leave-balances');
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ reason: 'hris_unavailable' });
  });
});

describe('lifecycle and HRIS capability branches', () => {
  it('an expired draft cannot be confirmed', async () => {
    const env = await make();
    const noa = await env.as('noa');
    const d = (await noa.post('/leave-requests', vacation('2027-01-03', '2027-01-05'))).json<{
      draft: { draftId: string };
    }>();
    env.clock.now = new Date(MOCK_NOW.getTime() + 31 * 60_000);
    const res = await noa.post(`/leave-requests/drafts/${d.draft.draftId}/confirm`);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ reason: 'draft_expired' });
    expect(env.workflow.drafts.get(d.draft.draftId)?.status).toBe('discarded');
  });

  it('a past approved request cannot be cancelled', async () => {
    const env = await make();
    const res = await (await env.as('noa')).post('/leave-requests/LR-0001/cancel');
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ reason: 'invalid_transition' });
  });

  it('a decided request cannot be decided again', async () => {
    const env = await make();
    const eitan = await env.as('eitan');
    expect(
      (await eitan.post('/approvals/LR-0003/decision', { decision: 'approve' })).statusCode,
    ).toBe(200);
    expect(
      (await eitan.post('/approvals/LR-0003/decision', { decision: 'reject' })).json(),
    ).toMatchObject({ reason: 'invalid_transition' });
  });

  it('when the HRIS needs a human in its own UI, the API returns a deep link and changes nothing (ADR-012 case 2)', async () => {
    const hris = createHRISProvider('mock', {
      now: () => MOCK_NOW,
      capabilities: {
        'leave.request.decide': {
          status: 'requires_human_in_hris',
          deepLink: 'https://hris.example.test/approvals',
        },
      },
    });
    const env = await make({ hris });
    const res = await (
      await env.as('eitan')
    ).post('/approvals/LR-0003/decision', { decision: 'approve' });
    expect(res.statusCode).toBe(501);
    expect(res.json()).toMatchObject({
      code: 'NOT_SUPPORTED',
      reason: 'requires_human_in_hris',
      deepLink: 'https://hris.example.test/approvals',
    });
    expect(env.workflow.events).toEqual([]);
  });

  it('the approval queue says where decisions are made (ADR-012)', async () => {
    const env = await make();
    const body = (await (await env.as('eitan')).get('/manager/approvals')).json<QueueBody>();
    expect(body.decision).toEqual({ mode: 'in_app' });
    expect(body.items.map((i) => i.leaveRequestId)).toContain('LR-0003');
  });

  it('HRIS_APPROVAL_URL sends every decision to the HRIS: the queue links there, a decision is refused before any write', async () => {
    const env = await make({ approvalUrl: 'https://talexio.example.test/leave/approvals' });
    const eitan = await env.as('eitan');
    const queue = (await eitan.get('/manager/approvals')).json<QueueBody>();
    expect(queue.decision).toEqual({
      mode: 'in_hris',
      deepLink: 'https://talexio.example.test/leave/approvals',
    });
    expect(queue.items.map((i) => i.leaveRequestId)).toContain('LR-0003');
    const res = await eitan.post('/approvals/LR-0003/decision', { decision: 'approve' });
    expect(res.statusCode).toBe(501);
    expect(res.json()).toMatchObject({
      reason: 'requires_human_in_hris',
      deepLink: 'https://talexio.example.test/leave/approvals',
    });
    expect(env.workflow.events).toEqual([]);
    const after = await env.hris.getLeaveRequest('LR-0003', { correlationId: 'test' });
    expect(after.ok && after.data.status).toBe('pending_approval');
  });

  it('the authorization checks still come first in HRIS mode (non-report → 404, not a link)', async () => {
    const env = await make({ approvalUrl: 'https://talexio.example.test/leave/approvals' });
    const res = await (
      await env.as('noa')
    ).post('/approvals/LR-0003/decision', {
      decision: 'approve',
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).not.toHaveProperty('deepLink');
  });

  it('an adapter link that is not https is never passed on', async () => {
    const hris = createHRISProvider('mock', {
      now: () => MOCK_NOW,
      capabilities: {
        'leave.request.decide': {
          status: 'requires_human_in_hris',
          deepLink: 'javascript:alert(1)',
        },
      },
    });
    const env = await make({ hris });
    const eitan = await env.as('eitan');
    expect((await eitan.get('/manager/approvals')).json()).toMatchObject({
      decision: { mode: 'in_hris', deepLink: null },
    });
    const res = await eitan.post('/approvals/LR-0003/decision', { decision: 'approve' });
    expect(res.statusCode).toBe(501);
    expect(res.json()).not.toHaveProperty('deepLink');
  });

  it('an HRIS with no decision support: the queue says so and a decision is refused', async () => {
    const hris = createHRISProvider('mock', {
      now: () => MOCK_NOW,
      capabilities: { 'leave.request.decide': { status: 'not_supported' } },
    });
    const env = await make({ hris });
    const eitan = await env.as('eitan');
    expect((await eitan.get('/manager/approvals')).json()).toMatchObject({
      decision: { mode: 'not_supported' },
    });
    const res = await eitan.post('/approvals/LR-0003/decision', { decision: 'approve' });
    expect(res.statusCode).toBe(501);
    expect(res.json()).toMatchObject({ reason: 'not_supported' });
    expect(env.workflow.events).toEqual([]);
  });

  describe('status sync with the HRIS (ADR-012 case 2)', () => {
    const syncFor = (env: Env) =>
      new LeaveStatusSync({
        hris: env.hris,
        store: env.workflow,
        now: () => env.clock.now,
        intervalMs: 60_000,
      });

    async function submit(env: Env): Promise<string> {
      const noa = await env.as('noa');
      const d = (await noa.post('/leave-requests', vacation('2027-01-03', '2027-01-05'))).json<{
        draft: { draftId: string };
      }>();
      const c = await noa.post(`/leave-requests/drafts/${d.draft.draftId}/confirm`);
      return c.json<{ leaveRequest: { leaveRequestId: string } }>().leaveRequest.leaveRequestId;
    }

    const approvedFor = (env: Env, id: string) =>
      env.workflow.events.filter(
        (e) => e.eventType === 'leave.approved' && e.leaveRequestId === id,
      );

    it('approval in the app notifies once; the sync does not repeat it', async () => {
      const env = await make();
      const id = await submit(env);
      expect(
        (await (await env.as('eitan')).post(`/approvals/${id}/decision`, { decision: 'approve' }))
          .statusCode,
      ).toBe(200);
      expect(approvedFor(env, id)).toHaveLength(1);
      env.workflow.makeWatchesDue();
      await syncFor(env).run();
      expect(approvedFor(env, id)).toHaveLength(1);
    });

    it('approval in the HRIS itself reaches the employee through the sync', async () => {
      const env = await make({ approvalUrl: 'https://talexio.example.test/leave/approvals' });
      const id = await submit(env);
      expect(
        (await (await env.as('eitan')).post(`/approvals/${id}/decision`, { decision: 'approve' }))
          .statusCode,
      ).toBe(501);
      // The manager decides in the HRIS's own UI.
      await env.hris.decideLeaveRequest(
        id,
        { decision: 'approve', deciderId: 'E-1002' },
        { correlationId: 'corr-hris-ui-0001', idempotencyKey: 'hris-ui-approve-0001' },
      );
      expect(approvedFor(env, id)).toHaveLength(0);
      await syncFor(env).run();
      expect(approvedFor(env, id)).toEqual([
        expect.objectContaining({ recipient: { kind: 'employee', employeeId: 'E-1011' } }),
      ]);
    });

    it('a request the employee cancels in the app is not reported as cancelled in the HRIS', async () => {
      const env = await make();
      const id = await submit(env);
      expect((await (await env.as('noa')).post(`/leave-requests/${id}/cancel`)).statusCode).toBe(
        200,
      );
      env.workflow.makeWatchesDue();
      await syncFor(env).run();
      expect(env.workflow.events.map((e) => e.eventType)).not.toContain('leave.cancelled_in_hris');
    });
  });

  it('balances, leave types and filters', async () => {
    const env = await make();
    const noa = await env.as('noa');
    expect((await noa.get('/me/leave-balances')).json()).toMatchObject({
      items: [{ leaveTypeId: 'vacation', available: 11 }, { leaveTypeId: 'sick' }],
    });
    expect(
      (await noa.get('/leave-types'))
        .json<{ items: { isSample: boolean }[] }>()
        .items.every((t) => t.isSample),
    ).toBe(true);
    expect((await noa.get('/me/leave-requests?status=sick')).statusCode).toBe(400);
    expect(
      (await noa.get('/me/leave-requests?status=approved')).json<{ items: unknown[] }>().items,
    ).toHaveLength(2);
  });
});
