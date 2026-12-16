import type { Role } from '@hr/identity';

/**
 * Every action the API or an agent tool can perform. Adding an endpoint means adding its
 * action here and a row in docs/architecture/permission-matrix.md, with negative tests.
 */
export const actions = [
  'profile.read',
  'leave.balance.read',
  'leave.policy.read',
  'leave.request.read',
  'leave.request.create',
  'leave.request.cancel',
  'leave.request.decide',
  'leave.exception.read',
  'leave.exception.decide',
  'knowledge.read',
  'knowledge.manage',
  'onboarding.case.manage',
  'onboarding.task.read',
  'onboarding.task.complete_own',
  'onboarding.task.complete_as_manager',
  'onboarding.task.complete_hr',
  'admin.config.manage',
  'audit.read',
  'ops.status.read',
] as const;
export type Action = (typeof actions)[number];

/**
 * How a grant relates the actor to the record:
 * - `any`: no record constraint (non-personal resources only).
 * - `self`: the record belongs to the actor.
 * - `directReport`: the record belongs to someone the HRIS says reports to the actor.
 *   This is how `Manager` is derived; it is never a token role.
 * - `hrScope`: the record falls inside a scope explicitly granted to the HR actor.
 */
export type Relation = 'any' | 'self' | 'directReport' | 'hrScope';

export interface Grant {
  readonly role: Role;
  readonly relation: Relation;
}

export interface ActionPolicy {
  readonly grants: readonly Grant[];
  /** Mutations: Auditor and ITAdmin may never be granted these. */
  readonly write: boolean;
  /** Touches HR content (records, policies, cases): ITAdmin may never be granted these. */
  readonly hrContent: boolean;
  /** Audit successful use too, not only denials (writes and cross-person reads). */
  readonly auditAllowed: boolean;
}

const g = (role: Role, relation: Relation): Grant => ({ role, relation });

/**
 * The permission matrix (ADR-008). Default deny: an action or role not listed has no access.
 * Mirrored in docs/architecture/permission-matrix.md; tests/unit/authorization.test.ts
 * checks the two stay in sync.
 */
export const POLICY: Readonly<Record<Action, ActionPolicy>> = {
  'profile.read': {
    grants: [g('Employee', 'self')],
    write: false,
    hrContent: false,
    auditAllowed: false,
  },
  'leave.balance.read': {
    grants: [g('Employee', 'self'), g('HR', 'hrScope')],
    write: false,
    hrContent: true,
    auditAllowed: false,
  },
  'leave.policy.read': {
    grants: [g('Employee', 'any')],
    write: false,
    hrContent: true,
    auditAllowed: false,
  },
  'leave.exception.read': {
    grants: [g('HR', 'hrScope')],
    write: false,
    hrContent: true,
    auditAllowed: true,
  },
  'leave.request.read': {
    grants: [g('Employee', 'self'), g('Employee', 'directReport'), g('HR', 'hrScope')],
    write: false,
    hrContent: true,
    auditAllowed: false,
  },
  'leave.request.create': {
    grants: [g('Employee', 'self')],
    write: true,
    hrContent: true,
    auditAllowed: true,
  },
  'leave.request.cancel': {
    grants: [g('Employee', 'self')],
    write: true,
    hrContent: true,
    auditAllowed: true,
  },
  'leave.request.decide': {
    grants: [g('Employee', 'directReport')],
    write: true,
    hrContent: true,
    auditAllowed: true,
  },
  'leave.exception.decide': {
    grants: [g('HR', 'hrScope')],
    write: true,
    hrContent: true,
    auditAllowed: true,
  },
  'knowledge.read': {
    grants: [g('Employee', 'any')],
    write: false,
    hrContent: true,
    auditAllowed: false,
  },
  'knowledge.manage': {
    grants: [g('HRAdmin', 'any')],
    write: true,
    hrContent: true,
    auditAllowed: true,
  },
  'onboarding.case.manage': {
    grants: [g('HR', 'hrScope')],
    write: true,
    hrContent: true,
    auditAllowed: true,
  },
  'onboarding.task.read': {
    grants: [g('Employee', 'self'), g('Employee', 'directReport'), g('HR', 'hrScope')],
    write: false,
    hrContent: true,
    auditAllowed: false,
  },
  /** A task owned by the new hire: the new hire, or HR in scope. */
  'onboarding.task.complete_own': {
    grants: [g('Employee', 'self'), g('HR', 'hrScope')],
    write: true,
    hrContent: true,
    auditAllowed: true,
  },
  /** A task owned by the manager: the current direct manager (HRIS), or HR in scope. */
  'onboarding.task.complete_as_manager': {
    grants: [g('Employee', 'directReport'), g('HR', 'hrScope')],
    write: true,
    hrContent: true,
    auditAllowed: true,
  },
  /** HR and IT checklist tasks: HR in scope only (ITAdmin has no HR-content access). */
  'onboarding.task.complete_hr': {
    grants: [g('HR', 'hrScope')],
    write: true,
    hrContent: true,
    auditAllowed: true,
  },
  'admin.config.manage': {
    grants: [g('HRAdmin', 'any')],
    write: true,
    hrContent: false,
    auditAllowed: true,
  },
  'audit.read': {
    grants: [g('Auditor', 'any')],
    write: false,
    hrContent: false,
    auditAllowed: true,
  },
  'ops.status.read': {
    grants: [g('ITAdmin', 'any')],
    write: false,
    hrContent: false,
    auditAllowed: false,
  },
};

export function isAction(value: unknown): value is Action {
  return typeof value === 'string' && (actions as readonly string[]).includes(value);
}
