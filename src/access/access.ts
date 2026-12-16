import type { AuditEvent, AuditSink } from '@hr/audit';
import {
  authorize,
  POLICY,
  type Action,
  type HrScopeResolver,
  type Relation,
  type RelationshipResolver,
  type Resource,
} from '@hr/authorization';
import type {
  AuthenticatedActor,
  IdentityMapper,
  TokenRejectReason,
  TokenVerifier,
} from '@hr/identity';
import { AppError } from '@hr/shared';

/**
 * Framework-neutral authentication and per-record authorization, shared by the HTTP API
 * and the Teams bot so both channels apply the same checks and the same audit trail.
 */
export interface AccessLog {
  info(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

export interface AccessChannel {
  readonly correlationId: string;
  /** Where the call came from, for audit metadata: a route template or `teams:<verb>`. */
  readonly channel: string;
  readonly log: AccessLog;
}

/** Resolves with the relation that granted access (used e.g. for visibility filtering). */
export type RecordGate = (
  action: Action,
  resource: Resource,
  options?: { denyAs?: 403 | 404 },
) => Promise<Relation>;

/** Denials stay denials if auditing fails (logged); callers decide what a failure means. */
export async function writeAuditSafely(
  audit: AuditSink,
  ch: AccessChannel,
  event: Omit<AuditEvent, 'correlationId'>,
): Promise<boolean> {
  try {
    await audit.record({ ...event, correlationId: ch.correlationId });
    return true;
  } catch (err) {
    ch.log.error({ err, auditAction: event.action }, 'audit write failed');
    return false;
  }
}

/**
 * Authorizes one action on one record for this actor and audits the outcome. Throws
 * 403/404 on deny (nothing else happens) and 503 if a required success audit fails.
 */
export function createRecordGate(
  actor: AuthenticatedActor,
  deps: { readonly audit: AuditSink; readonly relationships: RelationshipResolver },
  ch: AccessChannel,
): RecordGate {
  return async (action, resource, options) => {
    const decision = await authorize(actor, action, resource, {
      relationships: deps.relationships,
    });
    const base = {
      actorId: actor.oid,
      actorType: 'user' as const,
      action,
      entityType: resource.type,
      entityId: resource.id ?? null,
    };
    if (!decision.allowed) {
      await writeAuditSafely(deps.audit, ch, {
        ...base,
        result: 'denied',
        metadata: { reason: decision.reason, route: ch.channel },
      });
      ch.log.info({ action, reason: decision.reason }, 'access denied');
      throw new AppError(options?.denyAs === 404 ? 'NOT_FOUND' : 'FORBIDDEN');
    }
    if (POLICY[action].auditAllowed) {
      const ok = await writeAuditSafely(deps.audit, ch, {
        ...base,
        result: 'allowed',
        metadata: { relation: decision.via.relation, route: ch.channel },
      });
      if (!ok) throw new AppError('DEPENDENCY_UNAVAILABLE');
    }
    return decision.via.relation;
  };
}

export interface AuthenticateDeps {
  readonly verifier: TokenVerifier;
  readonly identity: IdentityMapper;
  readonly hrScopes: HrScopeResolver;
  readonly audit: AuditSink;
}

export type AuthOutcome =
  | { readonly ok: true; readonly actor: AuthenticatedActor }
  | {
      readonly ok: false;
      readonly status: 401 | 403 | 503;
      readonly reason: TokenRejectReason | 'employee_terminated';
    };

/**
 * Token → validated, HRIS-linked actor with HR scopes (ADR-007, ADR-006, M2-4). `null` means
 * a credential was presented but is not a bearer token. Every refusal is audited.
 */
export async function authenticateToken(
  token: string | null,
  deps: AuthenticateDeps,
  ch: AccessChannel,
): Promise<AuthOutcome> {
  const verification =
    token === null
      ? ({ ok: false, reason: 'malformed', status: 401, subjectOid: null } as const)
      : await deps.verifier.verify(token);

  if (!verification.ok) {
    await writeAuditSafely(deps.audit, ch, {
      actorId: verification.subjectOid,
      actorType: verification.subjectOid === null ? 'anonymous' : 'user',
      action: 'auth.token.validate',
      entityType: 'api_route',
      entityId: null,
      result: 'rejected',
      metadata: { reason: verification.reason, route: ch.channel },
    });
    ch.log.info({ reason: verification.reason }, 'token rejected');
    return { ok: false, status: verification.status, reason: verification.reason };
  }

  const linked = await deps.identity.link(verification.actor);
  if (linked.kind === 'terminated') {
    // The HRIS says this person has left (decision M3-1): refuse, even with a valid token.
    await writeAuditSafely(deps.audit, ch, {
      actorId: verification.actor.oid,
      actorType: 'user',
      action: 'auth.identity.link',
      entityType: 'api_route',
      entityId: null,
      result: 'rejected',
      metadata: { reason: 'employee_terminated', route: ch.channel },
    });
    ch.log.info({ reason: 'employee_terminated' }, 'identity refused');
    return { ok: false, status: 403, reason: 'employee_terminated' };
  }
  const hrScopes = linked.actor.roles.includes('HR')
    ? await deps.hrScopes.scopesFor(linked.actor)
    : [];
  return {
    ok: true,
    actor: hrScopes.length === 0 ? linked.actor : Object.freeze({ ...linked.actor, hrScopes }),
  };
}
