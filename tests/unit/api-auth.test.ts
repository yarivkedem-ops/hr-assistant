import Fastify, { type FastifyInstance } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { afterEach, describe, expect, it } from 'vitest';
import { noHrScopes, type RelationshipResolver } from '@hr/authorization';
import { createTokenVerifier } from '@hr/identity';
import { SYNTHETIC_OIDS } from '@hr/identity/testing';
import { buildApp } from '../../apps/api/src/app';
import { registerAccessControl } from '../../apps/api/src/plugins/access-control';
import { authFixture, TEST_SCOPE, type AuthFixture } from '../helpers/auth';
import { LogCapture } from '../helpers/log-capture';
import { TEST_AUDIENCE, TEST_TENANT_ID, testConfig } from '../helpers/test-config';

const OTHER_TENANT = '00000000-0000-4000-8000-00000000b002';
const PROBLEM = 'application/problem+json; charset=utf-8';

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

interface Made {
  app: FastifyInstance;
  fx: AuthFixture;
  logs: LogCapture;
}

async function make(
  opts: {
    env?: Record<string, string>;
    relationships?: RelationshipResolver;
    fx?: AuthFixture;
  } = {},
): Promise<Made> {
  const fx = opts.fx ?? (await authFixture(opts.relationships));
  const logs = new LogCapture();
  app = await buildApp({
    ...fx,
    config: testConfig({ LOG_LEVEL: 'info', ...opts.env }),
    readiness: () => Promise.resolve({ ready: true }),
    logStream: logs,
  });
  return { app, fx, logs };
}

const bearer = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` });

describe('GET /api/v1/me — authenticated', () => {
  it('returns identity and capabilities only, no HR data, and audits nothing on success', async () => {
    const { app: a, fx } = await make();
    const res = await a.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: bearer(
        await fx.issuer.mint({ name: 'Synthetic Person', preferred_username: 'p@example.test' }),
      ),
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<Record<string, unknown>>();
    expect(body).toMatchObject({
      user: { oid: SYNTHETIC_OIDS.employee, employeeLinked: false },
      roles: ['Employee'],
      dataMode: 'MOCK',
      notice: 'DEMO DATA — NOT CONNECTED TO COMPANY HR SYSTEM',
    });
    expect(Object.keys(body).sort()).toEqual([
      'capabilities',
      'dataMode',
      'notice',
      'roles',
      'user',
    ]);
    expect(res.body).not.toContain('Synthetic Person');
    expect(res.body).not.toContain('example.test');
    expect(res.headers['x-data-environment']).toBe('MOCK');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(fx.audit.events).toEqual([]);
  });

  it('shows assigned app roles, ignores a Manager claim, derives Manager from the HRIS', async () => {
    const { app: a, fx } = await make();
    const res = await a.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: bearer(await fx.issuer.mint({ roles: ['Auditor', 'Manager', 'Owner'] })),
    });
    expect(res.json()).toMatchObject({ roles: ['Employee', 'Auditor'] });

    const managers: RelationshipResolver = {
      isDirectManagerOf: () => Promise.resolve(false),
      hasDirectReports: () => Promise.resolve(true),
    };
    await app?.close();
    const m = await make({ relationships: managers });
    const res2 = await m.app.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: bearer(await m.fx.issuer.mint()),
    });
    expect(res2.json()).toMatchObject({ roles: ['Employee', 'Manager'] });
    expect(JSON.stringify(res2.json())).toContain('leave.request.decide');
  });

  it('ITAdmin sees ops capability and no HR content capability beyond self-service', async () => {
    const { app: a, fx } = await make();
    const res = await a.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: bearer(await fx.issuer.mint({ oid: SYNTHETIC_OIDS.itAdmin, roles: ['ITAdmin'] })),
    });
    const caps = res.json<{ capabilities: { action: string; scopes: string[] }[] }>().capabilities;
    expect(caps).toContainEqual({ action: 'ops.status.read', scopes: ['any'] });
    expect(
      caps.filter((c) => c.scopes.some((s) => s === 'hrScope' || s === 'directReport')),
    ).toEqual([]);
    expect(caps.map((c) => c.action)).not.toContain('audit.read');
  });
});

describe('authentication failures (negative)', () => {
  it('no credentials → 401 with a bare Bearer challenge, not audited', async () => {
    const { app: a, fx } = await make();
    const res = await a.inject({ method: 'GET', url: '/api/v1/me' });
    expect(res.statusCode).toBe(401);
    expect(res.headers['content-type']).toBe(PROBLEM);
    expect(res.headers['www-authenticate']).toBe('Bearer realm="hr-assistant"');
    expect(res.json()).toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(fx.audit.events).toEqual([]);
  });

  it('HEAD routes are protected too', async () => {
    const { app: a } = await make();
    expect((await a.inject({ method: 'HEAD', url: '/api/v1/me' })).statusCode).toBe(401);
  });

  it('tokens in the query string or a cookie are ignored', async () => {
    const { app: a, fx } = await make();
    const token = await fx.issuer.mint();
    const q = await a.inject({ method: 'GET', url: `/api/v1/me?access_token=${token}` });
    const c = await a.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: { cookie: `token=${token}` },
    });
    expect([q.statusCode, c.statusCode]).toEqual([401, 401]);
  });

  type Case = [string, (fx: AuthFixture) => Promise<string>, number, string, string | null];
  const cases: Case[] = [
    ['malformed header value', () => Promise.resolve('not a jwt'), 401, 'malformed', null],
    [
      'wrong tenant',
      (fx) =>
        fx.issuer.mint({
          iss: `https://login.microsoftonline.com/${OTHER_TENANT}/v2.0`,
          tid: OTHER_TENANT,
        }),
      401,
      'wrong_issuer',
      null,
    ],
    [
      'wrong audience',
      (fx) => fx.issuer.mint({ aud: 'api://someone-else' }),
      401,
      'wrong_audience',
      null,
    ],
    ['expired', (fx) => fx.issuer.mint({}, { expiresIn: -600 }), 401, 'expired', null],
    [
      'forged signature',
      (fx) => fx.issuer.mint({}, { untrustedKey: true }),
      401,
      'bad_signature',
      null,
    ],
    [
      'tampered payload',
      async (fx) => {
        const [h, p, s] = (await fx.issuer.mint()).split('.') as [string, string, string];
        const claims = JSON.parse(Buffer.from(p, 'base64url').toString()) as Record<
          string,
          unknown
        >;
        claims['roles'] = ['Auditor'];
        return `${h}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${s}`;
      },
      401,
      'bad_signature',
      null,
    ],
    [
      'guest (acct=1)',
      (fx) => fx.issuer.mint({ acct: 1, oid: SYNTHETIC_OIDS.guest }),
      403,
      'guest_account',
      SYNTHETIC_OIDS.guest,
    ],
    [
      'external identity (idp)',
      (fx) =>
        fx.issuer.mint({
          idp: `https://sts.windows.net/${OTHER_TENANT}/`,
          oid: SYNTHETIC_OIDS.guest,
        }),
      403,
      'external_identity_provider',
      SYNTHETIC_OIDS.guest,
    ],
    [
      'missing scope',
      (fx) => fx.issuer.mint({ scp: 'User.Read' }),
      403,
      'missing_scope',
      SYNTHETIC_OIDS.employee,
    ],
    [
      'app-only token',
      (fx) => fx.issuer.mint({ scp: undefined, roles: ['HR'] }),
      403,
      'app_only_token',
      SYNTHETIC_OIDS.employee,
    ],
  ];

  it.each(cases)(
    '%s → %i, audited as %s, reason never disclosed',
    async (_n, mk, status, reason, actorId) => {
      const { app: a, fx, logs } = await make();
      const token = await mk(fx);
      const res = await a.inject({
        method: 'GET',
        url: '/api/v1/me',
        headers: { ...bearer(token), 'x-correlation-id': 'corr-auth-neg-0001' },
      });
      expect(res.statusCode).toBe(status);
      expect(res.headers['content-type']).toBe(PROBLEM);
      expect(res.body).not.toContain(reason);
      expect(fx.audit.events).toEqual([
        expect.objectContaining({
          action: 'auth.token.validate',
          result: 'rejected',
          actorId,
          actorType: actorId === null ? 'anonymous' : 'user',
          entityType: 'api_route',
          correlationId: 'corr-auth-neg-0001',
          metadata: { reason, route: '/api/v1/me' },
        }),
      ]);
      if (status === 401)
        expect(res.headers['www-authenticate']).toContain('error="invalid_token"');
      if (reason === 'missing_scope')
        expect(res.headers['www-authenticate']).toContain('insufficient_scope');
      expect(logs.text).toContain(reason);
      expect(logs.text).not.toContain(token.slice(-20));
    },
  );

  it('signing keys unreachable → 503, audited, not reported as a bad token', async () => {
    const fx = await authFixture();
    const down = {
      ...fx,
      verifier: createTokenVerifier({
        tenantId: TEST_TENANT_ID,
        audience: TEST_AUDIENCE,
        requiredScope: TEST_SCOPE,
        clockSkewSeconds: 0,
        keys: () => Promise.reject(new TypeError('fetch failed')),
      }),
    };
    const { app: a } = await make({ fx: down });
    const res = await a.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: bearer(await fx.issuer.mint()),
    });
    expect(res.statusCode).toBe(503);
    expect(fx.audit.events[0]?.metadata).toEqual({
      reason: 'key_source_unavailable',
      route: '/api/v1/me',
    });
  });

  it('public routes stay public and are not audited', async () => {
    const { app: a, fx } = await make();
    expect((await a.inject({ method: 'GET', url: '/api/v1/system/info' })).statusCode).toBe(200);
    expect(fx.audit.events).toEqual([]);
  });
});

describe('GET /api/v1/audit/events — Auditor only', () => {
  const auditorToken = (fx: AuthFixture): Promise<string> =>
    fx.issuer.mint({ oid: SYNTHETIC_OIDS.auditor, roles: ['Auditor'] });

  it('Auditor reads the log; the read itself is audited', async () => {
    const { app: a, fx } = await make();
    await a.inject({ method: 'GET', url: '/api/v1/me', headers: bearer('garbage') });
    const res = await a.inject({
      method: 'GET',
      url: '/api/v1/audit/events?limit=10',
      headers: { ...bearer(await auditorToken(fx)), 'x-correlation-id': 'corr-audit-read-01' },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{
      items: { action: string; result: string }[];
      nextCursor: string | null;
    }>();
    expect(body.items.map((e) => `${e.action}:${e.result}`)).toEqual([
      'audit.read:allowed',
      'auth.token.validate:rejected',
    ]);
    expect(body.nextCursor).toBeNull();
    expect(fx.audit.events.at(-1)).toMatchObject({
      actorId: SYNTHETIC_OIDS.auditor,
      action: 'audit.read',
      result: 'allowed',
      correlationId: 'corr-audit-read-01',
      metadata: { relation: 'any', route: '/api/v1/audit/events' },
    });
  });

  it('paginates newest-first with an opaque cursor and rejects a forged cursor', async () => {
    const { app: a, fx } = await make();
    for (let i = 0; i < 3; i++)
      await a.inject({ method: 'GET', url: '/api/v1/me', headers: bearer('x.y.z') });
    const token = await auditorToken(fx);
    const p1 = await a.inject({
      method: 'GET',
      url: '/api/v1/audit/events?limit=2',
      headers: bearer(token),
    });
    const b1 = p1.json<{ items: unknown[]; nextCursor: string }>();
    expect(b1.items).toHaveLength(2);
    expect(b1.nextCursor).toMatch(/^[A-Za-z0-9_-]+$/);
    const p2 = await a.inject({
      method: 'GET',
      url: `/api/v1/audit/events?limit=2&cursor=${b1.nextCursor}`,
      headers: bearer(token),
    });
    expect(p2.statusCode).toBe(200);
    for (const bad of [Buffer.from('{"s":-1}').toString('base64url'), 'bm90anNvbg', 'a b']) {
      const r = await a.inject({
        method: 'GET',
        url: `/api/v1/audit/events?cursor=${encodeURIComponent(bad)}`,
        headers: bearer(token),
      });
      expect(r.statusCode).toBe(400);
    }
    const tooMany = await a.inject({
      method: 'GET',
      url: '/api/v1/audit/events?limit=101',
      headers: bearer(token),
    });
    expect(tooMany.statusCode).toBe(400);
  });

  it.each([
    ['ITAdmin', SYNTHETIC_OIDS.itAdmin, ['ITAdmin']],
    ['HR', SYNTHETIC_OIDS.hr, ['HR']],
    ['HRAdmin', SYNTHETIC_OIDS.hrAdmin, ['HRAdmin']],
    ['Employee', SYNTHETIC_OIDS.employee, []],
  ])('%s → 403, denial audited, no data returned', async (_r, oid, roles) => {
    const { app: a, fx } = await make();
    const res = await a.inject({
      method: 'GET',
      url: '/api/v1/audit/events',
      headers: bearer(await fx.issuer.mint({ oid, roles })),
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: 'FORBIDDEN' });
    expect(res.body).not.toContain('items');
    expect(fx.audit.events).toEqual([
      expect.objectContaining({
        actorId: oid,
        action: 'audit.read',
        entityType: 'audit_log',
        result: 'denied',
        metadata: { reason: 'no_grant_for_role', route: '/api/v1/audit/events' },
      }),
    ]);
  });

  it('Auditor cannot write: no mutating method exists on the audit log', async () => {
    const { app: a, fx } = await make();
    const token = await auditorToken(fx);
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) {
      const res = await a.inject({
        method,
        url: '/api/v1/audit/events',
        headers: bearer(token),
        payload: {},
      });
      expect([404, 405]).toContain(res.statusCode);
    }
    expect(fx.audit.events).toEqual([]);
  });
});

describe('audit store failures', () => {
  it('a denial is still denied when the audit write fails (and the failure is logged)', async () => {
    const { app: a, fx, logs } = await make();
    fx.audit.failing = true;
    const res = await a.inject({
      method: 'GET',
      url: '/api/v1/audit/events',
      headers: bearer(await fx.issuer.mint({ roles: ['ITAdmin'] })),
    });
    expect(res.statusCode).toBe(403);
    expect(logs.text).toContain('audit write failed');
  });

  it('an audited read fails closed (503) when the audit write fails', async () => {
    const { app: a, fx } = await make();
    fx.audit.failing = true;
    const res = await a.inject({
      method: 'GET',
      url: '/api/v1/audit/events',
      headers: bearer(await fx.issuer.mint({ roles: ['Auditor'] })),
    });
    expect(res.statusCode).toBe(503);
    expect(res.body).not.toContain('items');
  });
});

describe('rate limiting with identity', () => {
  it('limits per authenticated user, independently of other users', async () => {
    const { app: a, fx } = await make({ env: { RATE_LIMIT_USER_MAX: '2', RATE_LIMIT_MAX: '100' } });
    const alice = bearer(await fx.issuer.mint());
    const bob = bearer(await fx.issuer.mint({ oid: SYNTHETIC_OIDS.hr }));
    const codes: number[] = [];
    for (let i = 0; i < 3; i++)
      codes.push((await a.inject({ method: 'GET', url: '/api/v1/me', headers: alice })).statusCode);
    expect(codes).toEqual([200, 200, 429]);
    const limited = await a.inject({ method: 'GET', url: '/api/v1/me', headers: alice });
    expect(limited.headers['retry-after']).toMatch(/^\d+$/);
    expect(limited.json()).toMatchObject({ code: 'RATE_LIMITED' });
    expect((await a.inject({ method: 'GET', url: '/api/v1/me', headers: bob })).statusCode).toBe(
      200,
    );
  });

  it('the per-IP limit runs before token validation, so bad-token floods are not audited', async () => {
    const { app: a, fx } = await make({ env: { RATE_LIMIT_MAX: '2' } });
    const codes: number[] = [];
    for (let i = 0; i < 4; i++)
      codes.push(
        (await a.inject({ method: 'GET', url: '/api/v1/me', headers: bearer('a.b.c') })).statusCode,
      );
    expect(codes).toEqual([401, 401, 429, 429]);
    expect(fx.audit.events).toHaveLength(2);
  });
});

describe('default deny for route declarations', () => {
  it('refuses to start when a /api/v1 route declares no access policy', async () => {
    const fx = await authFixture();
    const bare = Fastify();
    await bare.register(rateLimit, { global: true, max: 100, timeWindow: 60_000 });
    const registered = bare.register(
      (v1, _o, done) => {
        try {
          registerAccessControl(v1, {
            ...fx,
            hrScopes: noHrScopes,
            userRateLimit: { max: 10, windowMs: 60_000 },
          });
          v1.get('/forgotten', () => ({ leaked: true }));
          done();
        } catch (err) {
          done(err as Error);
        }
      },
      { prefix: '/api/v1' },
    );
    await expect(registered.then(() => bare.ready())).rejects.toThrow(/declares no access policy/);
  });
});
