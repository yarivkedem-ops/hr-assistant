import { readFileSync } from 'node:fs';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { demoHrScopes } from '@hr/authorization';
import { SYNTHETIC_OIDS } from '@hr/identity/testing';
import { buildApp } from '../../apps/api/src/app';
import type { RouteCatalogEntry } from '../../apps/api/src/plugins/access-control';
import { EMPLOYEES } from '../../src/hris/mock/seed';
import { hrisAuthFixture } from '../helpers/auth';
import { LogCapture } from '../helpers/log-capture';
import { testConfig } from '../helpers/test-config';

/**
 * M8 security sweep: driven by the routes actually registered, so a new endpoint cannot
 * escape it. Every route is called with no token, a bad token and a guest; then employee,
 * ITAdmin and Auditor call every route aimed at other people's records, and the sweep
 * checks that no one else's data appears, nothing changes, and logs and errors stay clean.
 */
const DANIEL = 'a0000000-0000-4000-8000-000000001012';
const COMMENT_MARKER = 'Sweep-comment-marker';
const QUESTION_MARKER = 'sweepquestionmarker';

let app: FastifyInstance;
let fx: Awaited<ReturnType<typeof hrisAuthFixture>>;
let logs: LogCapture;
let catalog: readonly RouteCatalogEntry[];
const ids = { draftId: '', caseId: '', taskId: '', leaveRequestId: 'LR-0003' };
const responses: { route: string; who: string; res: LightMyRequestResponse }[] = [];
let keySeq = 0;

const token = (oid: string, extra: Record<string, unknown> = {}) =>
  fx.issuer.mint({ oid, ...extra });

function call(
  method: string,
  url: string,
  auth: string | null,
  body?: unknown,
): Promise<LightMyRequestResponse> {
  return app.inject({
    method: method as 'GET' | 'POST',
    url,
    headers: {
      ...(auth === null ? {} : { authorization: `Bearer ${auth}` }),
      ...(method === 'POST'
        ? { 'idempotency-key': `sweep-key-${String(++keySeq).padStart(6, '0')}` }
        : {}),
    },
    ...(method === 'POST' ? { payload: body ?? {} } : {}),
  });
}

/** Concrete URL for a catalog route, pointed at records that belong to other people. */
const urlOf = (r: RouteCatalogEntry): string =>
  r.url
    .replace(':draftId', ids.draftId)
    .replace(':caseId', ids.caseId)
    .replace(':taskId', ids.taskId)
    .replace(':leaveRequestId', ids.leaveRequestId);

/** A plausible body per write route (the sweep checks authorization, not validation). */
function bodyOf(r: RouteCatalogEntry): unknown {
  if (r.url.endsWith('/leave-requests'))
    return { leaveTypeId: 'vacation', startDate: '2027-02-21', endDate: '2027-02-22' };
  if (r.url.endsWith('/decision') && r.url.includes('/approvals/')) return { decision: 'approve' };
  if (r.url.endsWith('/decision')) return { decision: 'approve' };
  if (r.url.endsWith('/confirm')) return { comment: COMMENT_MARKER };
  if (r.url.endsWith('/onboarding/cases')) return { employeeId: 'E-1051' };
  if (r.url.endsWith('/cancel') && r.url.includes('/onboarding/')) return { reason: 'other' };
  if (r.url.endsWith('/knowledge/answers'))
    return { question: `how do I request leave ${QUESTION_MARKER}` };
  return {};
}

beforeAll(async () => {
  fx = await hrisAuthFixture();
  logs = new LogCapture();
  app = await buildApp({
    ...fx,
    hrScopes: demoHrScopes(['dept-ops']),
    config: testConfig({
      LOG_LEVEL: 'info',
      RATE_LIMIT_MAX: '100000',
      RATE_LIMIT_USER_MAX: '100000',
    }),
    readiness: () => Promise.resolve({ ready: true }),
    logStream: logs,
  });
  await app.ready();
  catalog = app.routeCatalog;

  // Records owned by other people: Daniel's draft (with a comment in HR review later),
  // Lior's onboarding case with its HR-only task, Daniel's pending request LR-0003.
  const daniel = await token(DANIEL);
  const draft = await call('POST', '/api/v1/leave-requests', daniel, {
    leaveTypeId: 'vacation',
    startDate: '2027-03-07',
    endDate: '2027-03-31',
  });
  ids.draftId = draft.json<{ draft: { draftId: string } }>().draft.draftId;
  await call('POST', `/api/v1/leave-requests/drafts/${ids.draftId}/confirm`, daniel, {
    comment: COMMENT_MARKER,
  });
  const hr = await token(SYNTHETIC_OIDS.hr, { roles: ['HR'] });
  const opened = await call('POST', '/api/v1/onboarding/cases', hr, {
    employeeId: 'E-1015',
    startDate: '2026-12-20',
  });
  const c = opened.json<{
    case: { caseId: string; tasks: { taskId: string; visibility: string }[] };
  }>().case;
  ids.caseId = c.caseId;
  ids.taskId = c.tasks.find((t) => t.visibility === 'hr_only')?.taskId ?? '';
  expect(ids.draftId && ids.caseId && ids.taskId).toBeTruthy();
});

afterAll(async () => {
  await app.close();
});

describe('route catalog', () => {
  it('captures every /api/v1 route with its declared access', () => {
    expect(catalog.length).toBeGreaterThanOrEqual(20);
    for (const r of catalog) {
      expect(r.url.startsWith('/api/v1/'), r.url).toBe(true);
      if (r.access !== 'public') expect(r.action, r.url).not.toBeNull();
    }
    expect(catalog.filter((r) => r.access === 'public').map((r) => r.url)).toEqual([
      '/api/v1/system/info',
    ]);
  });

  it('every route is documented in the permission matrix', () => {
    const doc = readFileSync(
      new URL('../../docs/architecture/permission-matrix.md', import.meta.url),
      'utf8',
    );
    const norm = (s: string) => s.replace(/[:{]\w+}?/g, '{}');
    const documented = new Set(
      [
        ...doc.matchAll(/`(GET|POST|PUT|PATCH|DELETE)(?:\/(?:GET|POST))? (\/api\/v1\/[^`\s]*)`/g),
      ].map((m) => `${m[1] ?? ''} ${norm(m[2] ?? '')}`),
    );
    for (const m of doc.matchAll(/`POST\/GET (\/api\/v1\/[^`\s]*)`/g)) {
      documented.add(`GET ${norm(m[1] ?? '')}`);
      documented.add(`POST ${norm(m[1] ?? '')}`);
    }
    const missing = catalog
      .map((r) => `${r.method} ${norm(r.url)}`)
      .filter((k) => !documented.has(k));
    expect(missing).toEqual([]);
  });
});

describe('authentication baseline on every route', () => {
  it('no token → 401 (public routes excepted); bad token → 401; guest → 403', async () => {
    const guest = await token(SYNTHETIC_OIDS.guest, { acct: 1 });
    const forged = await fx.issuer.mint({ oid: SYNTHETIC_OIDS.employee }, { untrustedKey: true });
    for (const r of catalog) {
      const url = urlOf(r);
      const anon = await call(r.method, url, null, bodyOf(r));
      responses.push({ route: `${r.method} ${r.url}`, who: 'anonymous', res: anon });
      if (r.access === 'public') {
        expect(anon.statusCode, url).toBe(200);
        continue;
      }
      expect(anon.statusCode, `${r.method} ${url}`).toBe(401);
      expect(anon.headers['www-authenticate'], url).toContain('Bearer');
      const bad = await call(r.method, url, forged, bodyOf(r));
      expect(bad.statusCode, `${r.method} ${url} forged`).toBe(401);
      const g = await call(r.method, url, guest, bodyOf(r));
      expect(g.statusCode, `${r.method} ${url} guest`).toBe(403);
      responses.push({ route: `${r.method} ${r.url}`, who: 'guest', res: g });
    }
  });
});

describe('cross-person access sweep (employee, ITAdmin, Auditor)', () => {
  const personas = [
    {
      who: 'employee',
      oid: SYNTHETIC_OIDS.employee,
      roles: [] as string[],
      self: 'Noa Levin (demo)',
    },
    { who: 'itAdmin', oid: SYNTHETIC_OIDS.itAdmin, roles: ['ITAdmin'], self: 'Ben Zohar (demo)' },
    { who: 'auditor', oid: SYNTHETIC_OIDS.auditor, roles: ['Auditor'], self: 'Hila Tal (demo)' },
  ];

  it.each(personas)(
    "$who sees no one else's HR data on any route and changes nothing",
    async (p) => {
      const others = EMPLOYEES.map((e) => e.displayName).filter((n) => n !== p.self);
      const t = await token(p.oid, p.roles.length > 0 ? { roles: p.roles } : {});
      for (const r of catalog) {
        if (r.url.endsWith('/audit/events') && p.who === 'auditor') continue; // the auditor's own job
        const res = await call(r.method, urlOf(r), t, bodyOf(r));
        responses.push({ route: `${r.method} ${r.url}`, who: p.who, res });
        for (const name of others)
          expect(res.body, `${p.who} ${r.method} ${r.url} leaked ${name}`).not.toContain(name);
        expect(res.body, `${p.who} ${r.method} ${r.url}`).not.toContain(COMMENT_MARKER);
        if (r.url.includes(':'))
          expect(res.statusCode, `${p.who} ${r.method} ${r.url}`).toBeGreaterThanOrEqual(400);
      }
      const lr = await fx.hris.getLeaveRequest('LR-0003', { correlationId: 'corr-sweep-0001' });
      expect(lr.ok && lr.data.status).toBe('pending_approval');
      expect(fx.workflow.drafts.get(ids.draftId)?.status).toBe('hr_review');
      expect(fx.onboardingStore.tasks.get(ids.taskId)?.status).toBe('open');
      expect(
        [...fx.onboardingStore.cases.values()].filter((c) => c.employeeId === 'E-1051'),
      ).toEqual([]);
    },
  );

  it('a terminated employee is refused on every non-public route', async () => {
    const t = await token(SYNTHETIC_OIDS.terminated);
    for (const r of catalog.filter((x) => x.access !== 'public')) {
      expect((await call(r.method, urlOf(r), t, bodyOf(r))).statusCode, r.url).toBe(403);
    }
  });
});

describe('hygiene across the whole sweep', () => {
  it('every error is problem+json without internals', () => {
    const errors = responses.filter((x) => x.res.statusCode >= 400);
    expect(errors.length).toBeGreaterThan(50);
    for (const { route, who, res } of errors) {
      expect(res.headers['content-type'], `${who} ${route}`).toBe(
        'application/problem+json; charset=utf-8',
      );
      expect(res.body, `${who} ${route}`).not.toMatch(
        /"stack"|\bat [\w.]+ \(|node_modules|\.ts:\d+|SELECT |INSERT |hr\.\w+_\w+/,
      );
      expect(res.json<{ correlationId: string }>().correlationId, route).toMatch(/\S{8,}/);
    }
  });

  it('every response carries the security headers and the MOCK data marker', () => {
    for (const { route, res } of responses) {
      expect(res.headers['x-data-environment'], route).toBe('MOCK');
      expect(res.headers['cache-control'], route).toBe('no-store');
      expect(res.headers['x-content-type-options'], route).toBe('nosniff');
      expect(res.headers['access-control-allow-origin'], route).toBeUndefined();
    }
  });

  it('logs contain no names, comments, questions, emails or tokens', () => {
    expect(logs.lines.length).toBeGreaterThan(100);
    for (const e of EMPLOYEES) expect(logs.text, e.displayName).not.toContain(e.displayName);
    expect(logs.text).not.toContain(COMMENT_MARKER);
    expect(logs.text).not.toContain(QUESTION_MARKER);
    expect(logs.text).not.toMatch(/eyJ[A-Za-z0-9_-]{10,}|@example\.test/);
  });

  it('audit metadata never holds free text', () => {
    const blob = JSON.stringify(fx.audit.events);
    expect(blob).not.toContain(COMMENT_MARKER);
    expect(blob).not.toContain(QUESTION_MARKER);
    for (const e of EMPLOYEES) expect(blob).not.toContain(e.displayName);
  });
});
