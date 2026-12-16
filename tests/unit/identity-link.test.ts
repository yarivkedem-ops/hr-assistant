import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { authorize, hrisRelationships, type Resource } from '@hr/authorization';
import { createHRISProvider, type EmployeeId } from '@hr/hris';
import { createHrisIdentityMapper } from '@hr/identity';
import { SYNTHETIC_OIDS } from '@hr/identity/testing';
import { buildApp } from '../../apps/api/src/app';
import { actor, emp } from '../helpers/actors';
import { hrisAuthFixture, MOCK_NOW } from '../helpers/auth';
import { LogCapture } from '../helpers/log-capture';
import { testConfig } from '../helpers/test-config';

const mock = (opts: Parameters<typeof createHRISProvider>[1] = {}) =>
  createHRISProvider('mock', { now: () => MOCK_NOW, ...opts });
const UNKNOWN_MEMBER = '0abcdef0-1234-4567-89ab-0123456789ab';

describe('Identity Mapper (oid → HRIS employee)', () => {
  const mapper = createHrisIdentityMapper(mock());

  it('links a known member to their employee ID', async () => {
    const out = await mapper.link(actor());
    expect(out).toMatchObject({
      kind: 'actor',
      actor: { employeeId: 'E-1011', employeeLink: 'linked' },
    });
    if (out.kind === 'actor') expect(Object.isFrozen(out.actor)).toBe(true);
  });

  it('leaves an unknown member unlinked (no guessing by email or name)', async () => {
    expect(await mapper.link(actor({ oid: UNKNOWN_MEMBER }))).toMatchObject({
      kind: 'actor',
      actor: { employeeId: null, employeeLink: 'not_found' },
    });
  });

  it('refuses a person the HRIS reports as terminated', async () => {
    expect(await mapper.link(actor({ oid: SYNTHETIC_OIDS.terminated }))).toEqual({
      kind: 'terminated',
      employeeId: 'E-1052',
    });
  });

  it('marks the link unavailable when the HRIS cannot answer', async () => {
    for (const fault of ['unavailable', 'timeout'] as const) {
      const down = createHrisIdentityMapper(mock({ faults: { getEmployeeByIdentity: fault } }));
      expect(await down.link(actor())).toMatchObject({
        actor: { employeeId: null, employeeLink: 'unavailable' },
      });
    }
  });

  it('treats an HRIS without identity resolution as "not found", never as linked', async () => {
    const none = createHrisIdentityMapper(
      mock({ capabilities: { 'identity.resolve': { status: 'not_supported' } } }),
    );
    expect(await none.link(actor())).toMatchObject({
      actor: { employeeId: null, employeeLink: 'not_found' },
    });
  });
});

describe('HRIS-backed reporting line (derived Manager)', () => {
  const relationships = hrisRelationships(mock());
  const ctx = { relationships };
  const manager = actor({ oid: SYNTHETIC_OIDS.manager, employeeId: emp('E-1002') });
  const staff = actor({ employeeId: emp('E-1011') });
  const requestOf = (owner: string): Resource => ({
    type: 'leave_request',
    ownerEmployeeId: owner as EmployeeId,
  });

  it('the head of Operations manages Operations staff only', async () => {
    expect(
      await authorize(manager, 'leave.request.decide', requestOf('E-1011'), ctx),
    ).toMatchObject({
      allowed: true,
      via: { relation: 'directReport' },
    });
    expect(await authorize(manager, 'leave.request.read', requestOf('E-1021'), ctx)).toMatchObject({
      allowed: false,
      reason: 'relation_not_satisfied',
    });
    expect(await relationships.hasDirectReports(manager)).toBe(true);
    expect(await relationships.hasDirectReports(staff)).toBe(false);
  });

  it('a skip-level manager is not a direct manager', async () => {
    const ceo = actor({ employeeId: emp('E-1001') });
    expect(await authorize(ceo, 'leave.request.decide', requestOf('E-1011'), ctx)).toMatchObject({
      allowed: false,
    });
    expect(await authorize(ceo, 'leave.request.decide', requestOf('E-1002'), ctx)).toMatchObject({
      allowed: true,
    });
  });

  it('staff cannot act on a peer, and nobody decides on their own request', async () => {
    expect(await authorize(staff, 'leave.request.read', requestOf('E-1012'), ctx)).toMatchObject({
      allowed: false,
    });
    expect(
      await authorize(manager, 'leave.request.decide', requestOf('E-1002'), ctx),
    ).toMatchObject({
      allowed: false,
      reason: 'self_decision',
    });
  });

  it('fails closed when the HRIS is unavailable, and denies when it lacks reporting lines', async () => {
    const down = {
      relationships: hrisRelationships(mock({ faults: { getManager: 'unavailable' } })),
    };
    expect(await authorize(manager, 'leave.request.read', requestOf('E-1011'), down)).toMatchObject(
      {
        allowed: false,
        reason: 'relationship_lookup_failed',
      },
    );
    const unsupported = {
      relationships: hrisRelationships(
        mock({ capabilities: { 'manager.read': { status: 'not_supported' } } }),
      ),
    };
    expect(
      await authorize(manager, 'leave.request.read', requestOf('E-1011'), unsupported),
    ).toMatchObject({
      allowed: false,
      reason: 'relation_not_satisfied',
    });
    expect(await unsupported.relationships.hasDirectReports(manager)).toBe(false);
  });

  it('an unlinked actor manages nobody', async () => {
    expect(await relationships.isDirectManagerOf(actor(), emp('E-1011'))).toBe(false);
    expect(await relationships.hasDirectReports(actor())).toBe(false);
  });
});

describe('API with the Mock HRIS', () => {
  let app: FastifyInstance | undefined;
  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  async function make(hris = mock()) {
    const fx = await hrisAuthFixture(hris);
    app = await buildApp({
      ...fx,
      config: testConfig(),
      readiness: () => Promise.resolve({ ready: true }),
      logStream: new LogCapture(),
    });
    return { app, fx };
  }

  const me = async (a: FastifyInstance, token: string) =>
    a.inject({ method: 'GET', url: '/api/v1/me', headers: { authorization: `Bearer ${token}` } });

  it('/me links the employee and still returns no HR data', async () => {
    const { app: a, fx } = await make();
    const res = await me(a, await fx.issuer.mint());
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      user: {
        oid: SYNTHETIC_OIDS.employee,
        employeeId: 'E-1011',
        employeeLinked: true,
        employeeLink: 'linked',
      },
      roles: ['Employee'],
    });
    expect(res.body).not.toContain('(demo)');
    expect(res.body).not.toContain('Operations');
  });

  it('/me shows the derived Manager role for a department head', async () => {
    const { app: a, fx } = await make();
    const body = (await me(a, await fx.issuer.mint({ oid: SYNTHETIC_OIDS.manager }))).json<{
      roles: string[];
      capabilities: { action: string; scopes: string[] }[];
    }>();
    expect(body.roles).toEqual(['Employee', 'Manager']);
    expect(body.capabilities).toContainEqual({
      action: 'leave.request.decide',
      scopes: ['directReport'],
    });
  });

  it('/me for a tenant member unknown to the HRIS: authenticated, unlinked', async () => {
    const { app: a, fx } = await make();
    expect((await me(a, await fx.issuer.mint({ oid: UNKNOWN_MEMBER }))).json()).toMatchObject({
      user: { employeeId: null, employeeLinked: false, employeeLink: 'not_found' },
    });
  });

  it('/me when the HRIS is down: still answers, link marked unavailable, no Manager role', async () => {
    const { app: a, fx } = await make(mock({ faults: { getEmployeeByIdentity: 'unavailable' } }));
    const res = await me(a, await fx.issuer.mint({ oid: SYNTHETIC_OIDS.manager }));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      user: { employeeLink: 'unavailable' },
      roles: ['Employee'],
    });
  });

  it('a terminated employee with a still-valid token is refused and audited', async () => {
    const { app: a, fx } = await make();
    const res = await me(a, await fx.issuer.mint({ oid: SYNTHETIC_OIDS.terminated }));
    expect(res.statusCode).toBe(403);
    expect(res.body).not.toContain('terminated');
    expect(fx.audit.events).toEqual([
      expect.objectContaining({
        actorId: SYNTHETIC_OIDS.terminated,
        action: 'auth.identity.link',
        result: 'rejected',
        metadata: { reason: 'employee_terminated', route: '/api/v1/me' },
      }),
    ]);
  });
});
