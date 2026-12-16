import type { FastifyInstance, FastifyReply, FastifyRequest, RouteOptions } from 'fastify';
import type { AuditEvent, AuditSink } from '@hr/audit';
import {
  authorize,
  POLICY,
  type Action,
  type HrScopeResolver,
  type RelationshipResolver,
  type Resource,
} from '@hr/authorization';
import {
  parseBearer,
  type AuthenticatedActor,
  type IdentityMapper,
  type TokenVerifier,
} from '@hr/identity';
import { AppError } from '@hr/shared';

/**
 * Every route under /api/v1 must declare one of these, or the app refuses to start.
 * - `public`: no authentication (non-HR metadata only).
 * - `action`: authenticate, then `authorize(actor, action, resource(request))`.
 *   Handlers that load records call {@link enforceAccess} again per record.
 */
export type RouteAccess =
  | { readonly public: true }
  /**
   * Record-level routes: authenticate here; the handler authorizes every record it loads
   * through `request.gate` (the named action documents the route's primary permission).
   */
  | { readonly perRecord: Action; readonly requiresEmployee?: boolean }
  | {
      readonly action: Action;
      readonly resource: (request: FastifyRequest, actor: AuthenticatedActor) => Resource;
      /** 404 where revealing that a record exists would leak information. Default 403. */
      readonly denyAs?: 403 | 404;
      /**
       * The route works on the caller's HRIS employee record. When the HRIS could not be
       * reached to link the caller, answer 503 (retry later) instead of a misleading 403.
       */
      readonly requiresEmployee?: boolean;
    };

declare module 'fastify' {
  interface FastifyContextConfig {
    access?: RouteAccess;
  }
  interface FastifyRequest {
    /** Set by the access-control hook for authenticated routes; null on public routes. */
    actor: AuthenticatedActor | null;
    /** Per-record authorization + audit for this request (authenticated routes only). */
    gate: RecordGate | null;
  }
}

export type RecordGate = (
  action: Action,
  resource: Resource,
  options?: { denyAs?: 403 | 404 },
) => Promise<void>;

/** The request's record gate. Throws if called on a public route. */
export function gateOf(request: FastifyRequest): RecordGate {
  if (request.gate === null) throw new AppError('UNAUTHENTICATED');
  return request.gate;
}

export interface AccessControlDeps {
  readonly verifier: TokenVerifier;
  /** oid → HRIS employee (ADR-006). */
  readonly identity: IdentityMapper;
  readonly audit: AuditSink;
  readonly relationships: RelationshipResolver;
  /** HR record scopes (M2-4: none by default). */
  readonly hrScopes: HrScopeResolver;
  readonly userRateLimit: { readonly max: number; readonly windowMs: number };
}

const REALM = 'hr-assistant';
const AUTH_DONE = Symbol('hr.accessControlDone');

type TrackedRequest = FastifyRequest & { [AUTH_DONE]?: boolean };

/** The authenticated actor of a protected route. Throws if called on a public route. */
export function actorOf(request: FastifyRequest): AuthenticatedActor {
  if (request.actor === null) throw new AppError('UNAUTHENTICATED');
  return request.actor;
}

const routeTemplate = (request: FastifyRequest): string => request.routeOptions.url ?? 'unknown';

/**
 * Writes an audit event. Denials are still denied if the audit write fails (logged as an
 * error); successful audited actions fail closed with 503 (see {@link enforceAccess}).
 */
async function writeAudit(
  request: FastifyRequest,
  audit: AuditSink,
  event: Omit<AuditEvent, 'correlationId'>,
): Promise<boolean> {
  try {
    await audit.record({ ...event, correlationId: request.id });
    return true;
  } catch (err) {
    request.log.error({ err, auditAction: event.action }, 'audit write failed');
    return false;
  }
}

/**
 * Authorizes one action on one resource and audits the outcome. Throws 403/404 on deny
 * (nothing else happens), and 503 if a required success audit cannot be written.
 */
export async function enforceAccess(
  request: FastifyRequest,
  deps: Pick<AccessControlDeps, 'audit' | 'relationships'>,
  action: Action,
  resource: Resource,
  denyAs: 403 | 404 = 403,
): Promise<void> {
  const actor = actorOf(request);
  const decision = await authorize(actor, action, resource, { relationships: deps.relationships });
  const base = {
    actorId: actor.oid,
    actorType: 'user' as const,
    action,
    entityType: resource.type,
    entityId: resource.id ?? null,
  };
  if (!decision.allowed) {
    await writeAudit(request, deps.audit, {
      ...base,
      result: 'denied',
      metadata: { reason: decision.reason, route: routeTemplate(request) },
    });
    request.log.info({ action, reason: decision.reason }, 'access denied');
    throw new AppError(denyAs === 404 ? 'NOT_FOUND' : 'FORBIDDEN');
  }
  if (POLICY[action].auditAllowed) {
    const ok = await writeAudit(request, deps.audit, {
      ...base,
      result: 'allowed',
      metadata: { relation: decision.via.relation, route: routeTemplate(request) },
    });
    if (!ok) throw new AppError('DEPENDENCY_UNAVAILABLE');
  }
}

function unauthenticated(reply: FastifyReply, error?: 'invalid_token'): AppError {
  void reply.header(
    'www-authenticate',
    error === undefined ? `Bearer realm="${REALM}"` : `Bearer realm="${REALM}", error="${error}"`,
  );
  return new AppError('UNAUTHENTICATED');
}

/**
 * Registers authentication + authorization for every route in this encapsulation scope
 * (call it inside the /api/v1 plugin, before declaring routes). Default deny: a route
 * without an `access` declaration makes startup fail.
 */
export function registerAccessControl(scope: FastifyInstance, deps: AccessControlDeps): void {
  if (!scope.hasRequestDecorator('actor')) scope.decorateRequest('actor', null);
  if (!scope.hasRequestDecorator('gate')) scope.decorateRequest('gate', null);

  const userLimiter = scope.createRateLimit({
    max: deps.userRateLimit.max,
    timeWindow: deps.userRateLimit.windowMs,
    keyGenerator: (req) => `user:${req.actor?.oid ?? 'none'}`,
  });

  const authenticate = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const tracked = request as TrackedRequest;
    if (tracked[AUTH_DONE] === true) return; // HEAD routes share the GET hook list
    tracked[AUTH_DONE] = true;

    const access = request.routeOptions.config.access;
    if (access === undefined) throw new AppError('FORBIDDEN'); // unreachable: checked at startup
    if ('public' in access) return;

    const parsed = parseBearer(request.headers.authorization);
    if (parsed.kind === 'missing') {
      // Not audited (no credential presented); the per-IP limiter bounds this path.
      throw unauthenticated(reply);
    }
    const verification =
      parsed.kind === 'token'
        ? await deps.verifier.verify(parsed.token)
        : ({ ok: false, reason: 'malformed', status: 401, subjectOid: null } as const);

    if (!verification.ok) {
      await writeAudit(request, deps.audit, {
        actorId: verification.subjectOid,
        actorType: verification.subjectOid === null ? 'anonymous' : 'user',
        action: 'auth.token.validate',
        entityType: 'api_route',
        entityId: null,
        result: 'rejected',
        metadata: { reason: verification.reason, route: routeTemplate(request) },
      });
      request.log.info({ reason: verification.reason }, 'token rejected');
      if (verification.status === 503) throw new AppError('DEPENDENCY_UNAVAILABLE');
      if (verification.status === 403) {
        if (verification.reason === 'missing_scope') {
          void reply.header(
            'www-authenticate',
            `Bearer realm="${REALM}", error="insufficient_scope"`,
          );
        }
        throw new AppError('FORBIDDEN');
      }
      throw unauthenticated(reply, 'invalid_token');
    }

    const linked = await deps.identity.link(verification.actor);
    if (linked.kind === 'terminated') {
      // The HRIS says this person has left (decision M3-1): refuse, even with a valid token.
      await writeAudit(request, deps.audit, {
        actorId: verification.actor.oid,
        actorType: 'user',
        action: 'auth.identity.link',
        entityType: 'api_route',
        entityId: null,
        result: 'rejected',
        metadata: { reason: 'employee_terminated', route: routeTemplate(request) },
      });
      request.log.info({ reason: 'employee_terminated' }, 'identity refused');
      throw new AppError('FORBIDDEN');
    }
    const hrScopes = linked.actor.roles.includes('HR')
      ? await deps.hrScopes.scopesFor(linked.actor)
      : [];
    const actor: AuthenticatedActor =
      hrScopes.length === 0 ? linked.actor : Object.freeze({ ...linked.actor, hrScopes });
    request.actor = actor;

    const limit = await userLimiter(request);
    if (!limit.isAllowed && limit.isExceeded) {
      void reply.header('retry-after', String(limit.ttlInSeconds));
      throw new AppError('RATE_LIMITED');
    }

    request.gate = (action, resource, options) =>
      enforceAccess(request, deps, action, resource, options?.denyAs);

    if (access.requiresEmployee === true && actor.employeeLink === 'unavailable') {
      throw new AppError('DEPENDENCY_UNAVAILABLE', { reason: 'hris_unavailable' });
    }
    if ('perRecord' in access) return;

    await enforceAccess(
      request,
      deps,
      access.action,
      access.resource(request, actor),
      access.denyAs,
    );
  };

  scope.addHook('onRoute', (route: RouteOptions) => {
    const access = route.config?.access;
    if (access === undefined) {
      throw new Error(
        `Route ${String(route.method)} ${route.url} declares no access policy (default deny)`,
      );
    }
    // Appended as a route-level hook so it runs AFTER the per-IP rate limiter, which the
    // rate-limit plugin also attaches at route level: floods of bad tokens are limited
    // before they cost a signature check or an audit write.
    const existing = route.onRequest;
    route.onRequest = [
      ...(existing === undefined ? [] : Array.isArray(existing) ? existing : [existing]),
      authenticate,
    ];
  });
}
