import { readdirSync, readFileSync } from 'node:fs';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { demoHrScopes, noHrScopes, type HrScopeResolver } from '@hr/authorization';
import { SYNTHETIC_OIDS } from '@hr/identity/testing';
import { selectTemplate, TEMPLATES } from '@hr/onboarding';
import { cardToText } from '@hr/teams-app';
import { buildApp } from '../../apps/api/src/app';
import { hrisAuthFixture, MOCK_NOW, type AuthFixture } from '../helpers/auth';
import { LogCapture } from '../helpers/log-capture';
import { teamsHarness } from '../helpers/teams';
import { testConfig } from '../helpers/test-config';

const LIOR = 'a0000000-0000-4000-8000-000000001015'; // E-1015, Shift Supervisor, Operations
const DANIEL = 'a0000000-0000-4000-8000-000000001012'; // E-1012, Operations peer

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

interface Caller {
  get(url: string): Promise<LightMyRequestResponse>;
  post(url: string, body?: unknown): Promise<LightMyRequestResponse>;
}
let seq = 0;

async function make(hrScopes: HrScopeResolver = demoHrScopes(['dept-ops'])) {
  const fx: AuthFixture = await hrisAuthFixture();
  app = await buildApp({
    ...fx,
    hrScopes,
    config: testConfig({ RATE_LIMIT_MAX: '10000', RATE_LIMIT_USER_MAX: '10000' }),
    readiness: () => Promise.resolve({ ready: true }),
    logStream: new LogCapture(),
  });
  const a = app;
  const as = async (oid: string, roles: string[] = []): Promise<Caller> => {
    const headers = {
      authorization: `Bearer ${await fx.issuer.mint({ oid, ...(roles.length > 0 ? { roles } : {}) })}`,
    };
    return {
      get: (url) => a.inject({ method: 'GET', url: `/api/v1${url}`, headers }),
      post: (url, body = {}) =>
        a.inject({
          method: 'POST',
          url: `/api/v1${url}`,
          headers: { ...headers, 'idempotency-key': `onb-key-${String(++seq).padStart(6, '0')}` },
          payload: body as object,
        }),
    };
  };
  return { fx, as, hr: await as(SYNTHETIC_OIDS.hr, ['HR']) };
}

type CaseJson = {
  caseId: string;
  templateId: string;
  tasks: {
    taskId: string;
    taskKey: string;
    ownerKind: string;
    visibility: string;
    status: string;
    overdue: boolean;
  }[];
  progress: { done: number; total: number; overdue: number };
};

describe('templates (ON-02)', () => {
  it('picks the most specific sample template by department and job title', () => {
    expect(
      selectTemplate({ departmentId: 'dept-ops', jobTitle: 'Shift Supervisor' }).templateId,
    ).toBe('operations-supervisor');
    expect(
      selectTemplate({ departmentId: 'dept-ops', jobTitle: 'Operations Coordinator' }).templateId,
    ).toBe('operations');
    expect(
      selectTemplate({ departmentId: 'dept-it', jobTitle: 'Security Engineer' }).templateId,
    ).toBe('it');
    expect(selectTemplate({ departmentId: 'dept-fin', jobTitle: 'Accountant' }).templateId).toBe(
      'general',
    );
  });

  it('every template is a marked sample with owner, due offset and visibility per task; keys are unique', () => {
    for (const tpl of TEMPLATES) {
      expect(tpl.isSample, tpl.templateId).toBe(true);
      expect(tpl.name.en).toMatch(/\(sample\)/);
      expect(new Set(tpl.tasks.map((t) => t.key)).size, tpl.templateId).toBe(tpl.tasks.length);
      for (const t of tpl.tasks) {
        expect(['new_hire', 'manager', 'hr', 'it']).toContain(t.ownerKind);
        expect(['all', 'manager_hr', 'hr_only']).toContain(t.visibility);
        expect(t.title.en).toMatch(/\(sample\)/);
        expect(t.title.he).toMatch(/דוגמה/);
      }
    }
  });

  it('ON-05: no task creates accounts, assigns licences or sends anything outside (static review)', () => {
    const dir = new URL('../../src/onboarding/', import.meta.url);
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.ts'))) {
      const src = readFileSync(new URL(f, dir), 'utf8');
      expect(src, f).not.toMatch(
        /\bfetch\(|graph\.microsoft|https?:\/\/|nodemailer|smtp|createUser|assignLicense/i,
      );
    }
    for (const tpl of TEMPLATES)
      for (const t of tpl.tasks)
        expect(Object.keys(t).sort()).toEqual([
          'dueOffsetDays',
          'key',
          'ownerKind',
          'title',
          'visibility',
        ]);
  });
});

describe('opening a case (ON-01)', () => {
  it('HR in scope opens a case for a pre-hire: template tasks, owners, due dates; notifications queued', async () => {
    const { fx, hr } = await make();
    const res = await hr.post('/onboarding/cases', { employeeId: 'E-1051' });
    expect(res.statusCode).toBe(201);
    const c = res.json<{ case: CaseJson & { startDate: string; isSample: boolean } }>().case;
    expect(c).toMatchObject({
      templateId: 'operations',
      startDate: '2027-01-17',
      isSample: true,
      progress: { done: 0, total: 9, overdue: 0 },
    });
    expect(c.tasks.find((t) => t.taskKey === 'verify_documents')).toMatchObject({
      ownerKind: 'hr',
      visibility: 'hr_only',
    });
    expect(fx.onboardingStore.events.map((e) => [e.eventType, e.recipient])).toEqual([
      ['onboarding.case_opened', { kind: 'employee', employeeId: 'E-1051' }],
      ['onboarding.case_opened', { kind: 'employee', employeeId: 'E-1002' }],
    ]);
    const tasks = [...fx.onboardingStore.tasks.values()];
    expect(tasks.find((t) => t.taskKey === 'first_week_plan')).toMatchObject({
      ownerEmployeeId: 'E-1002',
      dueDate: '2027-01-14',
    });
    expect(tasks.find((t) => t.taskKey === 'code_of_conduct')).toMatchObject({
      ownerEmployeeId: 'E-1051',
      dueDate: '2027-01-20',
    });
    expect(tasks.find((t) => t.taskKey === 'prepare_equipment')).toMatchObject({
      ownerEmployeeId: null,
    });
  });

  it('at most one open case per person', async () => {
    const { hr } = await make();
    expect((await hr.post('/onboarding/cases', { employeeId: 'E-1051' })).statusCode).toBe(201);
    const again = await hr.post('/onboarding/cases', { employeeId: 'E-1051' });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ reason: 'case_already_open' });
  });

  it.each([
    [
      'HR outside the department scope (Finance only)',
      demoHrScopes(['dept-fin']),
      SYNTHETIC_OIDS.hr,
      ['HR'],
      403,
    ],
    ['HR with no scopes (approved default M2-4)', noHrScopes, SYNTHETIC_OIDS.hr, ['HR'], 403],
    ['the manager', demoHrScopes(['dept-ops']), SYNTHETIC_OIDS.manager, [], 403],
    ['HRAdmin', demoHrScopes(['dept-ops']), SYNTHETIC_OIDS.hrAdmin, ['HRAdmin'], 403],
    ['ITAdmin', demoHrScopes(['dept-ops']), SYNTHETIC_OIDS.itAdmin, ['ITAdmin'], 403],
  ])('%s cannot open a case', async (_n, scopes, oid, roles, status) => {
    const { fx, as } = await make(scopes);
    const res = await (await as(oid, roles)).post('/onboarding/cases', { employeeId: 'E-1051' });
    expect(res.statusCode).toBe(status);
    expect(fx.audit.events.at(-1)).toMatchObject({
      action: 'onboarding.case.manage',
      result: 'denied',
    });
    expect(fx.onboardingStore.cases.size).toBe(0);
  });

  it.each([
    [{ employeeId: 'E-9999' }, 404, undefined],
    [{ employeeId: 'E-1052' }, 422, 'employee_not_eligible'], // terminated
    [{ employeeId: 'E-1051', startDate: '2026-01-01' }, 422, 'start_date_out_of_range'],
    [{ employeeId: 'E-1051', startDate: '2028-01-01' }, 422, 'start_date_out_of_range'],
    [{ employeeId: 'someone@example.test' }, 400, undefined],
    [{ employeeId: 'E-1051', extra: 1 }, 400, undefined],
  ])('%j → %i', async (body, status, code) => {
    const { hr } = await make(demoHrScopes(['dept-ops', 'dept-fin']));
    const res = await hr.post('/onboarding/cases', body);
    expect(res.statusCode).toBe(status);
    if (code !== undefined)
      expect(res.json<{ violations: { code: string }[] }>().violations[0]?.code).toBe(code);
  });
});

describe('visibility (ON-03) and completion by owner', () => {
  async function liorCase() {
    const env = await make();
    const res = await env.hr.post('/onboarding/cases', {
      employeeId: 'E-1015',
      startDate: '2026-12-20',
    });
    const c = res.json<{ case: CaseJson }>().case;
    const task = (key: string) => c.tasks.find((t) => t.taskKey === key)?.taskId ?? '';
    return {
      ...env,
      c,
      task,
      lior: await env.as(LIOR),
      eitan: await env.as(SYNTHETIC_OIDS.manager),
    };
  }

  it('the new hire sees only "all" tasks, the manager also "manager_hr", HR everything', async () => {
    const { c, lior, eitan, hr } = await liorCase();
    expect(c.templateId).toBe('operations-supervisor');
    const view = async (who: Caller) =>
      (await who.get(`/onboarding/cases/${c.caseId}`))
        .json<{ case: CaseJson }>()
        .case.tasks.map((t) => t.visibility);
    expect(new Set(await view(lior))).toEqual(new Set(['all']));
    expect(new Set(await view(eitan))).toEqual(new Set(['all', 'manager_hr']));
    expect(new Set(await view(hr))).toEqual(new Set(['all', 'manager_hr', 'hr_only']));
  });

  it('peers, other managers, ITAdmin, Auditor and out-of-scope HR get 404', async () => {
    const { c, as } = await liorCase();
    for (const [oid, roles] of [
      [DANIEL, []],
      [SYNTHETIC_OIDS.itAdmin, ['ITAdmin']],
      [SYNTHETIC_OIDS.auditor, ['Auditor']],
      ['a0000000-0000-4000-8000-000000001003', []],
    ] as const) {
      expect(
        (await (await as(oid, [...roles])).get(`/onboarding/cases/${c.caseId}`)).statusCode,
        oid,
      ).toBe(404);
    }
  });

  it('each owner completes only their own kind of task; hidden tasks are 404; repeats are idempotent', async () => {
    const { c, task, lior, eitan, hr, fx } = await liorCase();
    expect(
      (await lior.post(`/onboarding/tasks/${task('code_of_conduct')}/complete`)).json(),
    ).toMatchObject({ task: { status: 'done' } });
    expect(
      (await lior.post(`/onboarding/tasks/${task('welcome_meeting')}/complete`)).statusCode,
    ).toBe(403); // manager's task
    expect(
      (await lior.post(`/onboarding/tasks/${task('verify_documents')}/complete`)).statusCode,
    ).toBe(404); // hr_only, hidden
    expect(
      (await eitan.post(`/onboarding/tasks/${task('welcome_meeting')}/complete`)).statusCode,
    ).toBe(200);
    expect(
      (await eitan.post(`/onboarding/tasks/${task('safety_training')}/complete`)).statusCode,
    ).toBe(403); // new hire's task
    expect(
      (await eitan.post(`/onboarding/tasks/${task('verify_documents')}/complete`)).statusCode,
    ).toBe(404); // hr_only
    expect(
      (await hr.post(`/onboarding/tasks/${task('verify_documents')}/complete`)).statusCode,
    ).toBe(200);
    const again = await hr.post(`/onboarding/tasks/${task('verify_documents')}/complete`);
    expect(again.json()).toMatchObject({ task: { status: 'done' } });
    const denied = fx.audit.events.filter((e) => e.result === 'denied').map((e) => e.action);
    expect(denied).toEqual(
      expect.arrayContaining([
        'onboarding.task.complete_as_manager',
        'onboarding.task.complete_own',
      ]),
    );
    expect(fx.audit.events.filter((e) => e.result === 'allowed').map((e) => e.action)).toEqual(
      expect.arrayContaining([
        'onboarding.task.complete_own',
        'onboarding.task.complete_as_manager',
        'onboarding.task.complete_hr',
      ]),
    );
    expect(c.caseId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('completing the last task closes the case and tells HR', async () => {
    const { c, hr, fx } = await liorCase();
    for (const t of c.tasks)
      expect((await hr.post(`/onboarding/tasks/${t.taskId}/complete`)).statusCode).toBe(200);
    expect([...fx.onboardingStore.cases.values()][0]).toMatchObject({ status: 'completed' });
    expect(fx.onboardingStore.events.at(-1)).toMatchObject({
      eventType: 'onboarding.case_completed',
      recipient: { kind: 'hr_queue', scope: 'dept-ops' },
    });
    expect((await hr.get('/onboarding/cases')).json()).toEqual({ items: [] });
  });

  it('"my onboarding" for the new hire and the manager', async () => {
    const { lior, eitan } = await liorCase();
    const mine = (await lior.get('/me/onboarding')).json<{
      asNewHire: CaseJson;
      asManager: unknown[];
    }>();
    expect(mine.asNewHire.tasks.every((t) => t.visibility === 'all')).toBe(true);
    expect(mine.asManager).toEqual([]);
    const team = (await eitan.get('/me/onboarding')).json<{
      asNewHire: null;
      asManager: (CaseJson & { employeeDisplayName: string })[];
    }>();
    expect(team.asNewHire).toBeNull();
    expect(team.asManager[0]?.employeeDisplayName).toBe('Lior Peretz (demo)');
  });
});

describe('cancelling a case', () => {
  async function opened() {
    const env = await make();
    const res = await env.hr.post('/onboarding/cases', {
      employeeId: 'E-1015',
      startDate: '2026-12-20',
    });
    const c = res.json<{ case: CaseJson }>().case;
    env.fx.onboardingStore.events.length = 0;
    return { ...env, c };
  }

  it('HR in scope cancels with a reason: the new hire and the manager are told, reminders stop, tasks are frozen', async () => {
    const { fx, hr, as, c } = await opened();
    const res = await hr.post(`/onboarding/cases/${c.caseId}/cancel`, { reason: 'hire_withdrawn' });
    expect(res.statusCode).toBe(200);
    expect(res.json<{ case: { status: string } }>().case.status).toBe('cancelled');
    expect(fx.onboardingStore.cases.get(c.caseId)).toMatchObject({
      status: 'cancelled',
      cancelReason: 'hire_withdrawn',
    });
    expect(
      fx.onboardingStore.events.map(
        (e) => `${e.eventType}→${e.recipient.kind === 'employee' ? e.recipient.employeeId : ''}`,
      ),
    ).toEqual(['onboarding.case_cancelled→E-1015', 'onboarding.case_cancelled→E-1002']);

    // No reminders for a cancelled case, and its tasks can no longer be completed.
    expect(await fx.onboarding.runReminders()).toEqual({ reminded: 0, overdue: 0 });
    const task = c.tasks.find((t) => t.ownerKind === 'new_hire');
    const lior = await as(LIOR);
    const done = await lior.post(`/onboarding/tasks/${task?.taskId ?? ''}/complete`);
    expect(done.statusCode).toBe(409);
    expect(done.json()).toMatchObject({ reason: 'case_closed' });

    // It no longer shows on the dashboard or in "my onboarding"; a new case can be opened.
    expect((await hr.get('/onboarding/cases')).json<{ items: unknown[] }>().items).toEqual([]);
    expect((await lior.get('/me/onboarding')).json()).toMatchObject({ asNewHire: null });
    expect(
      (await hr.post('/onboarding/cases', { employeeId: 'E-1015', startDate: '2026-12-27' }))
        .statusCode,
    ).toBe(201);
  });

  it('a closed case cannot be cancelled again (409), and only a known reason code is accepted', async () => {
    const { hr, c } = await opened();
    expect(
      (await hr.post(`/onboarding/cases/${c.caseId}/cancel`, { reason: 'because' })).statusCode,
    ).toBe(400);
    expect(
      (await hr.post(`/onboarding/cases/${c.caseId}/cancel`, { reason: 'other', note: 'x' }))
        .statusCode,
    ).toBe(400);
    expect(
      (await hr.post(`/onboarding/cases/${c.caseId}/cancel`, { reason: 'duplicate' })).statusCode,
    ).toBe(200);
    const again = await hr.post(`/onboarding/cases/${c.caseId}/cancel`, { reason: 'duplicate' });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ reason: 'case_closed' });
  });

  it('nobody else can cancel: HR outside the scope, the manager, the new hire, a peer, ITAdmin (404, nothing changed)', async () => {
    const { fx, as, c } = await opened();
    const callers = [
      await as(SYNTHETIC_OIDS.manager),
      await as(LIOR),
      await as(DANIEL),
      await as(SYNTHETIC_OIDS.itAdmin, ['ITAdmin']),
    ];
    for (const who of callers) {
      const r = await who.post(`/onboarding/cases/${c.caseId}/cancel`, { reason: 'other' });
      expect([403, 404]).toContain(r.statusCode);
    }
    // HR whose scope is another department.
    const outOfScope = await make(demoHrScopes(['dept-fin']));
    const res = await outOfScope.hr.post(`/onboarding/cases/${c.caseId}/cancel`, {
      reason: 'other',
    });
    expect(res.statusCode).toBe(404);
    expect(fx.onboardingStore.cases.get(c.caseId)?.status).toBe('open');
  });
});

describe('reminders, overdue detection and dashboard (ON-04)', () => {
  it('queues one due-soon reminder and one overdue notice per task, to the owner and HR', async () => {
    const { fx, hr } = await make();
    await hr.post('/onboarding/cases', { employeeId: 'E-1015', startDate: '2026-12-20' });
    fx.onboardingStore.events.length = 0;
    // Today 2026-12-16: verify_documents (12-15) is overdue; first_week_plan (12-17) and
    // prepare_equipment (12-18) are due within 2 days.
    expect(await fx.onboarding.runReminders()).toEqual({ reminded: 2, overdue: 1 });
    expect(
      fx.onboardingStore.events.map(
        (e) =>
          `${e.eventType}→${e.recipient.kind === 'employee' ? e.recipient.employeeId : `hr:${e.recipient.scope}`}`,
      ),
    ).toEqual([
      'onboarding.task_overdue→hr:dept-ops',
      'onboarding.task_due_soon→E-1002',
      'onboarding.task_due_soon→hr:dept-ops',
    ]);
    expect(await fx.onboarding.runReminders()).toEqual({ reminded: 0, overdue: 0 });

    const board = (await hr.get('/onboarding/cases')).json<{
      items: {
        employeeDisplayName: string;
        progress: { overdue: number };
        overdueTasks: { taskKey: string }[];
      }[];
    }>();
    expect(board.items[0]).toMatchObject({
      employeeDisplayName: 'Lior Peretz (demo)',
      progress: { overdue: 1 },
      overdueTasks: [{ taskKey: 'verify_documents' }],
    });
  });

  it('the dashboard is HR-only and limited to HR scopes', async () => {
    const { as, hr } = await make(demoHrScopes(['dept-fin']));
    expect((await hr.get('/onboarding/cases')).json()).toEqual({ items: [] });
    expect((await (await as(SYNTHETIC_OIDS.manager)).get('/onboarding/cases')).statusCode).toBe(
      403,
    );
    expect(
      (await (await as(SYNTHETIC_OIDS.itAdmin, ['ITAdmin'])).get('/onboarding/cases')).statusCode,
    ).toBe(403);
  });
});

describe('Teams emulation: onboarding', () => {
  it('opening via API, then the new hire and the manager in Teams', async () => {
    const h = await teamsHarness({ hrScopes: ['dept-ops'] });
    // Open the case as HR through the same bot dependencies' service (no HR UI in Teams yet).
    const hrGate = () => Promise.resolve('hrScope' as const);
    const { OnboardingService } = await import('@hr/onboarding');
    const svc = new OnboardingService({
      hris: h.hris,
      store: h.onboardingStore,
      now: () => MOCK_NOW,
      timeZone: 'Asia/Jerusalem',
    });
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
    await svc.openCase(hrActor, { employeeId: 'E-1015', startDate: '2026-12-20' }, hrGate);

    const lior = h.emulator('lior');
    const card = await lior.say('show my onboarding tasks');
    const text = lior.text(card);
    expect(text).toContain('My onboarding tasks');
    expect(text).toContain('SAMPLE onboarding template');
    expect(text).not.toContain('Check employment documents'); // hr_only
    const buttons = cardToText(card).actions.filter((a) => a.verb === 'onboarding.complete');
    expect(buttons.length).toBeGreaterThan(0);
    const done = await lior.click(
      (a) => a.verb === 'onboarding.complete' && a.title.includes('code of conduct'),
    );
    expect(lior.text(done)).toContain(
      'Marked as done: Read and acknowledge the code of conduct (sample).',
    );

    const eitan = h.emulator('eitan', 'he-IL');
    const team = await eitan.say('המשימות שלי בקליטה');
    expect(eitan.text(team)).toContain('עובדים חדשים בצוות שלי: Lior Peretz (demo)');
    expect(eitan.text(team)).not.toContain('בדיקת מסמכי העסקה');
  });
});
