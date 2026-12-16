import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  actions,
  authorize,
  capabilitiesOf,
  noRelationships,
  POLICY,
  type RelationshipResolver,
  type Resource,
} from '@hr/authorization';
import { SYNTHETIC_OIDS } from '@hr/identity/testing';
import { actor, emp } from '../helpers/actors';

/** Synthetic reporting line: E-MGR manages E-001 only. */
const reportingLine: RelationshipResolver = {
  isDirectManagerOf: (a, employeeId) =>
    Promise.resolve(a.employeeId === emp('E-MGR') && employeeId === emp('E-001')),
  hasDirectReports: (a) => Promise.resolve(a.employeeId === emp('E-MGR')),
};
const ctx = { relationships: reportingLine };

const own: Resource = {
  type: 'leave_request',
  id: 'LR-1',
  ownerEmployeeId: emp('E-001'),
  hrScope: 'dept-ops',
};
const peer: Resource = {
  type: 'leave_request',
  id: 'LR-2',
  ownerEmployeeId: emp('E-002'),
  hrScope: 'dept-fin',
};

const employee = actor({ employeeId: emp('E-001') });
const manager = actor({ employeeId: emp('E-MGR') });
const hrOps = actor({ roles: ['HR'], employeeId: emp('E-HR'), hrScopes: ['dept-ops'] });
const hrNoScope = actor({ roles: ['HR'], employeeId: emp('E-HR2') });
const hrAdmin = actor({
  roles: ['HRAdmin'],
  oid: SYNTHETIC_OIDS.hrAdmin,
  employeeId: emp('E-HRA'),
});
const itAdmin = actor({ roles: ['ITAdmin'], oid: SYNTHETIC_OIDS.itAdmin, employeeId: emp('E-IT') });
const auditor = actor({
  roles: ['Auditor'],
  oid: SYNTHETIC_OIDS.auditor,
  employeeId: emp('E-AUD'),
});

describe('policy invariants (ADR-008)', () => {
  it('ITAdmin has no grant on any HR-content action', () => {
    for (const a of actions) {
      if (POLICY[a].hrContent) {
        expect(
          POLICY[a].grants.some((g) => g.role === 'ITAdmin'),
          a,
        ).toBe(false);
      }
    }
  });

  it('Auditor and ITAdmin have no write grant', () => {
    for (const a of actions) {
      if (POLICY[a].write) {
        expect(
          POLICY[a].grants.some((g) => ['Auditor', 'ITAdmin'].includes(g.role)),
          a,
        ).toBe(false);
      }
    }
  });

  it('Manager is never a grant role — it is the directReport relation', () => {
    for (const a of actions) expect(POLICY[a].grants.some((g) => g.role === 'Manager')).toBe(false);
  });

  it('personal HR records are never granted with relation "any"', () => {
    const personal = actions.filter(
      (x) => (x.startsWith('leave.') || x.startsWith('onboarding.')) && x !== 'leave.policy.read',
    );
    for (const a of personal) {
      expect(
        POLICY[a].grants.some((g) => g.relation === 'any'),
        a,
      ).toBe(false);
    }
  });

  it('every write and the audit log read are audited on success', () => {
    for (const a of actions) if (POLICY[a].write) expect(POLICY[a].auditAllowed, a).toBe(true);
    expect(POLICY['audit.read'].auditAllowed).toBe(true);
  });

  it('docs/architecture/permission-matrix.md lists every action', () => {
    const doc = readFileSync(
      new URL('../../docs/architecture/permission-matrix.md', import.meta.url),
      'utf8',
    );
    for (const a of actions) expect(doc, a).toContain(`\`${a}\``);
  });
});

describe('authorize — allowed paths', () => {
  it.each([
    ['employee reads own leave request', employee, 'leave.request.read', own, 'self'],
    ['employee creates own leave request', employee, 'leave.request.create', own, 'self'],
    ['manager reads a direct report request', manager, 'leave.request.read', own, 'directReport'],
    [
      'manager decides a direct report request',
      manager,
      'leave.request.decide',
      own,
      'directReport',
    ],
    ['HR reads within granted scope', hrOps, 'leave.request.read', own, 'hrScope'],
    ['HR decides an exception within scope', hrOps, 'leave.exception.decide', own, 'hrScope'],
    ['HRAdmin manages knowledge', hrAdmin, 'knowledge.manage', { type: 'knowledge_item' }, 'any'],
    ['Auditor reads the audit log', auditor, 'audit.read', { type: 'audit_log' }, 'any'],
    ['ITAdmin reads ops status', itAdmin, 'ops.status.read', { type: 'ops_status' }, 'any'],
    [
      'anyone reads own profile',
      itAdmin,
      'profile.read',
      { type: 'profile', ownerOid: SYNTHETIC_OIDS.itAdmin },
      'self',
    ],
  ] as const)('%s', async (_n, a, action, resource, relation) => {
    expect(await authorize(a, action, resource, ctx)).toMatchObject({
      allowed: true,
      via: { relation },
    });
  });
});

describe('authorize — denied paths (negative tests)', () => {
  it.each([
    [
      'employee reads a peer request (IDOR)',
      employee,
      'leave.request.read',
      peer,
      'relation_not_satisfied',
    ],
    ['employee decides own request', employee, 'leave.request.decide', own, 'self_decision'],
    ['manager reads a non-report', manager, 'leave.request.read', peer, 'relation_not_satisfied'],
    [
      'manager decides a non-report',
      manager,
      'leave.request.decide',
      peer,
      'relation_not_satisfied',
    ],
    ['HR outside granted scope', hrOps, 'leave.request.read', peer, 'relation_not_satisfied'],
    [
      'HR without any granted scope',
      hrNoScope,
      'leave.request.read',
      own,
      'relation_not_satisfied',
    ],
    [
      'HR record without a scope label',
      hrOps,
      'leave.request.read',
      { type: 'leave_request', ownerEmployeeId: emp('E-009') },
      'relation_not_satisfied',
    ],
    ['ITAdmin reads HR leave data', itAdmin, 'leave.request.read', own, 'relation_not_satisfied'],
    ['ITAdmin reads balances', itAdmin, 'leave.balance.read', own, 'relation_not_satisfied'],
    ['ITAdmin manages onboarding', itAdmin, 'onboarding.case.manage', own, 'no_grant_for_role'],
    [
      'ITAdmin reads the audit log',
      itAdmin,
      'audit.read',
      { type: 'audit_log' },
      'no_grant_for_role',
    ],
    [
      'ITAdmin changes config',
      itAdmin,
      'admin.config.manage',
      { type: 'config' },
      'no_grant_for_role',
    ],
    [
      'Auditor writes (creates leave for someone)',
      auditor,
      'leave.request.create',
      peer,
      'relation_not_satisfied',
    ],
    ['Auditor decides a request', auditor, 'leave.exception.decide', peer, 'no_grant_for_role'],
    [
      'Auditor manages knowledge',
      auditor,
      'knowledge.manage',
      { type: 'knowledge_item' },
      'no_grant_for_role',
    ],
    [
      'Auditor changes config',
      auditor,
      'admin.config.manage',
      { type: 'config' },
      'no_grant_for_role',
    ],
    [
      'employee reads the audit log',
      employee,
      'audit.read',
      { type: 'audit_log' },
      'no_grant_for_role',
    ],
    [
      'employee manages knowledge',
      employee,
      'knowledge.manage',
      { type: 'knowledge_item' },
      'no_grant_for_role',
    ],
    [
      'HRAdmin reads HR records (no implicit record access)',
      hrAdmin,
      'leave.request.read',
      peer,
      'relation_not_satisfied',
    ],
    [
      'someone else profile',
      employee,
      'profile.read',
      { type: 'profile', ownerOid: SYNTHETIC_OIDS.hr },
      'relation_not_satisfied',
    ],
    [
      'profile with no owner',
      employee,
      'profile.read',
      { type: 'profile' },
      'relation_not_satisfied',
    ],
    ['unknown action', hrAdmin, 'leave.request.delete', own, 'unknown_action'],
    ['prototype-ish action name', hrAdmin, 'constructor', own, 'unknown_action'],
  ] as const)('%s → %s', async (_n, a, action, resource, reason) => {
    expect(await authorize(a, action, resource, ctx)).toMatchObject({ allowed: false, reason });
  });

  it('an actor not yet linked to an HRIS employee gets no record access', async () => {
    const unlinked = actor(); // employeeId null (Identity Mapper lands in M3)
    const res = await authorize(
      unlinked,
      'leave.request.read',
      { ...own, ownerEmployeeId: emp('E-001') },
      ctx,
    );
    expect(res).toMatchObject({ allowed: false });
  });

  it('a manager cannot decide on their own request even if the HRIS says they manage themselves', async () => {
    const selfLoop: RelationshipResolver = {
      isDirectManagerOf: () => Promise.resolve(true),
      hasDirectReports: () => Promise.resolve(true),
    };
    const mine: Resource = { type: 'leave_request', ownerEmployeeId: emp('E-MGR') };
    expect(
      await authorize(manager, 'leave.request.decide', mine, { relationships: selfLoop }),
    ).toMatchObject({
      allowed: false,
      reason: 'self_decision',
    });
    expect(
      await authorize(manager, 'leave.request.read', { ...mine }, { relationships: selfLoop }),
    ).toMatchObject({
      allowed: true,
      via: { relation: 'self' },
    });
  });

  it('fails closed when the reporting-line lookup throws', async () => {
    const broken: RelationshipResolver = {
      isDirectManagerOf: () => Promise.reject(new Error('HRIS timeout')),
      hasDirectReports: () => Promise.reject(new Error('HRIS timeout')),
    };
    expect(
      await authorize(manager, 'leave.request.read', own, { relationships: broken }),
    ).toMatchObject({
      allowed: false,
      reason: 'relationship_lookup_failed',
    });
    expect((await capabilitiesOf(manager, { relationships: broken })).isManager).toBe(false);
  });

  it('with the default resolver nobody is a manager (until the HRIS is wired in M3)', async () => {
    expect(
      await authorize(manager, 'leave.request.decide', own, { relationships: noRelationships }),
    ).toMatchObject({
      allowed: false,
    });
    expect(await noRelationships.hasDirectReports(manager)).toBe(false);
  });
});

describe('capabilitiesOf', () => {
  const names = async (a: Parameters<typeof capabilitiesOf>[0], c = ctx) =>
    (await capabilitiesOf(a, c)).capabilities.map((x) => `${x.action}:${x.scopes.join('|')}`);

  it('employee: self-service only', async () => {
    expect(await names(employee)).toEqual([
      'profile.read:self',
      'leave.balance.read:self',
      'leave.policy.read:any',
      'leave.request.read:self',
      'leave.request.create:self',
      'leave.request.cancel:self',
      'knowledge.read:any',
      'onboarding.task.read:self',
      'onboarding.task.complete_own:self',
    ]);
  });

  it('manager: adds directReport scopes only when the HRIS reports direct reports', async () => {
    const caps = await capabilitiesOf(manager, ctx);
    expect(caps.isManager).toBe(true);
    expect(await names(manager)).toContain('leave.request.decide:directReport');
    expect(await names(manager)).toContain('leave.request.read:self|directReport');
  });

  it("ITAdmin: ops status plus own self-service, nothing on others' HR data", async () => {
    const caps = await names(itAdmin);
    expect(caps).toContain('ops.status.read:any');
    expect(
      caps.filter(
        (c) =>
          /:(any|hrScope|directReport)/.test(c) &&
          !c.startsWith('knowledge.read') &&
          !c.startsWith('leave.policy.read') &&
          !c.startsWith('ops.'),
      ),
    ).toEqual([]);
  });

  it('HR without granted scopes gets no hrScope capability', async () => {
    expect((await names(hrNoScope)).some((c) => c.includes('hrScope'))).toBe(false);
    expect(await names(hrOps)).toContain('leave.exception.decide:hrScope');
  });

  it('Auditor: audit.read, no write capability', async () => {
    const caps = await capabilitiesOf(auditor, ctx);
    expect(caps.capabilities.map((c) => c.action)).toContain('audit.read');
    for (const c of caps.capabilities) {
      if (POLICY[c.action].write) expect(c.scopes).toEqual(['self']);
    }
  });
});
