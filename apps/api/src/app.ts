import Fastify, { LogController, type FastifyInstance } from 'fastify';
import type { DestinationStream } from 'pino';
import type { AuditReader, AuditSink } from '@hr/audit';
import { noHrScopes, type HrScopeResolver, type RelationshipResolver } from '@hr/authorization';
import type { AppConfig } from '@hr/config';
import type { ReadinessResult } from '@hr/database';
import type { IdempotencyStore } from '@hr/idempotency';
import type { IdentityMapper, TokenVerifier } from '@hr/identity';
import type { KnowledgeService } from '@hr/knowledge';
import type { LeaveService } from '@hr/leave';
import type { OnboardingService } from '@hr/onboarding';
import { CORRELATION_HEADER, createLoggerOptions, resolveCorrelationId } from '@hr/observability';
import { registerAccessControl, type RouteCatalogEntry } from './plugins/access-control';
import { registerCorrelation } from './plugins/correlation';
import { registerErrorHandling } from './plugins/errors';
import { registerSecurity } from './plugins/security';
import { registerAuditRoutes } from './routes/audit';
import { registerHealthRoutes } from './routes/health';
import { registerKnowledgeRoutes } from './routes/knowledge';
import { registerLeaveRoutes } from './routes/leave';
import { registerMeRoutes } from './routes/me';
import { registerOnboardingRoutes } from './routes/onboarding';
import { registerSystemRoutes } from './routes/system';
import { registerHttpMetrics, type AppMetrics } from './metrics';

export interface AppDependencies {
  readonly config: AppConfig;
  readonly readiness: () => Promise<ReadinessResult>;
  /** Entra access-token validation (ADR-007). */
  readonly verifier: TokenVerifier;
  /** Entra oid → HRIS employee (ADR-006). */
  readonly identity: IdentityMapper;
  /** Append-only audit log (ADR-009). */
  readonly audit: AuditSink & AuditReader;
  /** Reporting-line source for the derived Manager relation (HRIS-backed from M3). */
  readonly relationships: RelationshipResolver;
  /** HR record scopes. Default: none (decision M2-4). */
  readonly hrScopes?: HrScopeResolver;
  /** Leave workflow (M4) and Idempotency-Key store (ADR-009). */
  readonly leave: { readonly service: LeaveService; readonly idempotency: IdempotencyStore };
  /** Approved HR knowledge Q&A (M6). */
  readonly knowledge: KnowledgeService;
  /** Onboarding workflow (M7). */
  readonly onboarding: OnboardingService;
  /** Metrics (request counts and durations by route template). Omit to record none. */
  readonly metrics?: AppMetrics;
  /** Test hook: capture log output. Defaults to stdout. */
  readonly logStream?: DestinationStream;
}

export const API_PREFIX = '/api/v1';

declare module 'fastify' {
  interface FastifyInstance {
    /** Every /api/v1 route with its declared access policy (filled during startup). */
    routeCatalog: readonly RouteCatalogEntry[];
  }
}

/** Composition root for the HTTP API. All dependencies are injected (no globals). */
export async function buildApp(deps: AppDependencies): Promise<FastifyInstance> {
  const { config } = deps;
  const app = Fastify({
    logger: {
      ...createLoggerOptions(config.logLevel),
      ...(deps.logStream === undefined ? {} : { stream: deps.logStream }),
    },
    genReqId: (req) => resolveCorrelationId(req.headers[CORRELATION_HEADER]),
    logController: new LogController({ requestIdLogLabel: 'correlationId' }),
    bodyLimit: config.server.bodyLimitBytes,
    trustProxy: config.server.trustProxy,
    return503OnClosing: true,
    routerOptions: { ignoreTrailingSlash: false, caseSensitive: true },
  });

  registerCorrelation(app);
  if (deps.metrics !== undefined) registerHttpMetrics(app, deps.metrics);
  registerErrorHandling(app);
  await registerSecurity(app, config);

  registerHealthRoutes(app, deps.readiness);
  const catalog: RouteCatalogEntry[] = [];
  app.decorate('routeCatalog', catalog);
  await app.register(
    (v1, _opts, done) => {
      try {
        // Must precede route declarations: it rejects any route without an access policy.
        registerAccessControl(v1, {
          verifier: deps.verifier,
          identity: deps.identity,
          audit: deps.audit,
          relationships: deps.relationships,
          hrScopes: deps.hrScopes ?? noHrScopes,
          catalog,
          userRateLimit: { max: config.rateLimit.userMax, windowMs: config.rateLimit.windowMs },
        });
        registerSystemRoutes(v1, config);
        registerMeRoutes(v1, config, deps.relationships);
        registerAuditRoutes(v1, deps.audit);
        registerLeaveRoutes(v1, deps.leave.service, deps.leave.idempotency);
        registerKnowledgeRoutes(v1, deps.knowledge);
        registerOnboardingRoutes(v1, deps.onboarding, deps.leave.idempotency);
        done();
      } catch (err) {
        // e.g. a route without an access policy: fail startup instead of hanging.
        done(err as Error);
      }
    },
    { prefix: API_PREFIX },
  );

  return app;
}
