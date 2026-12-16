import type { FastifyInstance, FastifyReply, FastifyRequest, RouteOptions } from 'fastify';
import {
  authenticateToken,
  createRecordGate,
  type AccessChannel,
  type RecordGate,
} from '@hr/access';
import type { AuditSink } from '@hr/audit';
import type { Action, HrScopeResolver, RelationshipResolver, Resource } from '@hr/authorization';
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

export type { RecordGate } from '@hr/access';

/** The request's record gate. Throws if called on a public route. */
export function gateOf(request: FastifyRequest): RecordGate {
  if (request.gate === null) throw new AppError('UNAUTHENTICATED');
  return request.gate;
}

/** One registered /api/v1 route and its declared access (for sweeps and documentation). */
export interface RouteCatalogEntry {
  readonly method: string;
  readonly url: string;
  readonly access: 'public' | 'route' | 'perRecord';
  readonly action: Action | null;
  readonly requiresEmployee: boolean;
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
  /** Filled with every route as it is registered (optional). */
  readonly catalog?: RouteCatalogEntry[];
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

/** This request as an access channel (correlation ID, route template, request logger). */
function channelOf(request: FastifyRequest): AccessChannel {
  return { correlationId: request.id, channel: routeTemplate(request), log: request.log };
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
  await createRecordGate(actorOf(request), deps, channelOf(request))(action, resource, {
    denyAs,
  });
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
    const outcome = await authenticateToken(
      parsed.kind === 'token' ? parsed.token : null,
      deps,
      channelOf(request),
    );
    if (!outcome.ok) {
      if (outcome.status === 503) throw new AppError('DEPENDENCY_UNAVAILABLE');
      if (outcome.status === 403) {
        if (outcome.reason === 'missing_scope') {
          void reply.header(
            'www-authenticate',
            `Bearer realm="${REALM}", error="insufficient_scope"`,
          );
        }
        throw new AppError('FORBIDDEN');
      }
      throw unauthenticated(reply, 'invalid_token');
    }
    const { actor } = outcome;
    request.actor = actor;

    const limit = await userLimiter(request);
    if (!limit.isAllowed && limit.isExceeded) {
      void reply.header('retry-after', String(limit.ttlInSeconds));
      throw new AppError('RATE_LIMITED');
    }

    request.gate = createRecordGate(actor, deps, channelOf(request));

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
    for (const method of [route.method].flat()) {
      if (method === 'HEAD') continue;
      deps.catalog?.push({
        method,
        url: route.url,
        access: 'public' in access ? 'public' : 'perRecord' in access ? 'perRecord' : 'route',
        action:
          'public' in access ? null : 'perRecord' in access ? access.perRecord : access.action,
        requiresEmployee: !('public' in access) && access.requiresEmployee === true,
      });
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
