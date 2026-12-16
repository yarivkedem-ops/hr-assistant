import type { EmployeeId } from '@hr/hris';
import type { AuthenticatedActor } from '@hr/identity';
import { isAction, POLICY, type Action, type Grant, type Relation } from './policy';
import type { RelationshipResolver } from './relationships';

/**
 * What is being accessed. Ownership fields come from the system of record (or the
 * validated token for the actor's own identity) — never from the request body or chat.
 */
export interface Resource {
  readonly type: string;
  readonly id?: string;
  /** Owner by Entra object ID (identity-level resources such as the actor's profile). */
  readonly ownerOid?: string;
  /** Owner by HRIS employee ID (HR records). */
  readonly ownerEmployeeId?: EmployeeId;
  /** HR scope the record belongs to (e.g. department), for `hrScope` grants. */
  readonly hrScope?: string;
}

export type DenyReason =
  | 'unknown_action'
  | 'no_grant_for_role'
  | 'relation_not_satisfied'
  | 'self_decision'
  | 'relationship_lookup_failed';

export type Decision =
  | { readonly allowed: true; readonly action: Action; readonly via: Grant }
  | { readonly allowed: false; readonly action: string; readonly reason: DenyReason };

export interface AuthorizeContext {
  readonly relationships: RelationshipResolver;
}

const isSelf = (actor: AuthenticatedActor, r: Resource): boolean => {
  if (r.ownerEmployeeId !== undefined) {
    return actor.employeeId !== null && r.ownerEmployeeId === actor.employeeId;
  }
  return r.ownerOid !== undefined && r.ownerOid === actor.oid;
};

async function relationHolds(
  relation: Relation,
  actor: AuthenticatedActor,
  resource: Resource,
  ctx: AuthorizeContext,
): Promise<boolean> {
  switch (relation) {
    case 'any':
      return true;
    case 'self':
      return isSelf(actor, resource);
    case 'directReport':
      // Requires an HRIS employee on both sides; an identity-only resource never qualifies.
      if (resource.ownerEmployeeId === undefined || actor.employeeId === null) return false;
      if (resource.ownerEmployeeId === actor.employeeId) return false;
      return ctx.relationships.isDirectManagerOf(actor, resource.ownerEmployeeId);
    case 'hrScope':
      return resource.hrScope !== undefined && actor.hrScopes.includes(resource.hrScope);
  }
}

/**
 * The central policy decision (ADR-008), called by every endpoint and agent tool.
 * Default deny; any error while evaluating denies. Pure decision — auditing is done by
 * the caller (see the API's access-control plugin), so denials can never change data.
 */
export async function authorize(
  actor: AuthenticatedActor,
  action: string,
  resource: Resource,
  ctx: AuthorizeContext,
): Promise<Decision> {
  if (!isAction(action)) return { allowed: false, action, reason: 'unknown_action' };
  const policy = POLICY[action];
  const grants = policy.grants.filter((gr) => actor.roles.includes(gr.role));
  if (grants.length === 0) return { allowed: false, action, reason: 'no_grant_for_role' };

  // Nobody decides on their own request, whatever their roles.
  if (
    (action === 'leave.request.decide' || action === 'leave.exception.decide') &&
    isSelf(actor, resource)
  ) {
    return { allowed: false, action, reason: 'self_decision' };
  }

  for (const grant of grants) {
    try {
      if (await relationHolds(grant.relation, actor, resource, ctx)) {
        return { allowed: true, action, via: grant };
      }
    } catch {
      return { allowed: false, action, reason: 'relationship_lookup_failed' };
    }
  }
  return { allowed: false, action, reason: 'relation_not_satisfied' };
}

export interface Capability {
  readonly action: Action;
  /** The relations under which the actor may perform it. */
  readonly scopes: readonly Relation[];
}

/**
 * What the actor may do in principle, for UI hints (`GET /me`). Not an authorization
 * decision: every request is still checked per record. `directReport` grants appear only
 * when the HRIS reports the actor has direct reports.
 */
export async function capabilitiesOf(
  actor: AuthenticatedActor,
  ctx: AuthorizeContext,
): Promise<{ readonly isManager: boolean; readonly capabilities: readonly Capability[] }> {
  let isManager = false;
  try {
    isManager = await ctx.relationships.hasDirectReports(actor);
  } catch {
    isManager = false;
  }
  const capabilities: Capability[] = [];
  for (const [action, policy] of Object.entries(POLICY) as [Action, (typeof POLICY)[Action]][]) {
    const scopes = [
      ...new Set(
        policy.grants
          .filter((gr) => actor.roles.includes(gr.role))
          .filter((gr) => gr.relation !== 'directReport' || isManager)
          .filter((gr) => gr.relation !== 'hrScope' || actor.hrScopes.length > 0)
          .map((gr) => gr.relation),
      ),
    ];
    if (scopes.length > 0) capabilities.push({ action, scopes });
  }
  return { isManager, capabilities };
}
