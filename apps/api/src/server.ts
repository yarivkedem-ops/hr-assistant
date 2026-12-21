import { PostgresAuditStore } from '@hr/audit';
import { demoHrScopes, hrisRelationships, noHrScopes } from '@hr/authorization';
import { ConfigError, loadConfig } from '@hr/config';
import { checkDatabaseReadiness, createPool } from '@hr/database';
import { buildHRISProvider, hrisCallBudgetMs } from '@hr/hris';
import { PostgresIdempotencyStore } from '@hr/idempotency';
import { KnowledgeService, LocalFixtureKnowledgeSource } from '@hr/knowledge';
import { LeaveService, LeaveStatusSync, PostgresLeaveWorkflowStore } from '@hr/leave';
import { OnboardingService, PostgresOnboardingStore } from '@hr/onboarding';
import { createAIProvider } from '@hr/ai-providers';
import { LoggingNotificationSink, OutboxDispatcher, PostgresOutboxStore } from '@hr/notifications';
import {
  createHrisIdentityMapper,
  createTokenVerifier,
  entraKeySource,
  localKeySourceFromFile,
} from '@hr/identity';
import { buildApp } from './app';
import {
  auditWithMetrics,
  createAppMetrics,
  hrisCallMetrics,
  startMetricsServer,
  timedJob,
  trackBreaker,
  trackDatabase,
} from './metrics';

async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`${err.message}\n`);
      process.exit(1);
    }
    throw err;
  }

  const pool = createPool(config.database);
  const { auth } = config;
  // Only the mock exists (config refuses anything else): synthetic data, marked isMock.
  // Every call goes through the resilience layer (time limit, read retries, breaker).
  // The app's logger exists only after buildApp; the provider is built before it.
  const hrisLog: { current?: { warn: (obj: object, msg: string) => void } } = {};
  const metrics = createAppMetrics();
  const recordHrisCall = hrisCallMetrics(metrics);
  const hris = buildHRISProvider(config, {
    onCall: (event) => {
      recordHrisCall(event);
      const outage = event.error === 'unavailable' || event.error === 'timeout';
      if (outage || event.attempts > 1) hrisLog.current?.warn(event, 'HRIS call degraded');
    },
  });
  trackBreaker(metrics, () => hris.breakerState);
  trackDatabase(metrics, pool);
  // Backstop for R6: a transaction left idle longer than one HRIS call can take (plus a
  // margin) is ended by PostgreSQL, which releases its row locks.
  const txGuards = { idleInTransactionTimeoutMs: hrisCallBudgetMs(config.hrisResilience) + 5_000 };
  const verifier = createTokenVerifier({
    tenantId: auth.tenantId,
    audience: auth.audience,
    requiredScope: auth.requiredScope,
    clockSkewSeconds: auth.clockSkewSeconds,
    keys:
      auth.jwksFile === undefined
        ? entraKeySource(auth.tenantId)
        : localKeySourceFromFile(auth.jwksFile),
  });
  const onboarding = new OnboardingService({
    hris,
    store: new PostgresOnboardingStore(pool, txGuards),
    now: () => new Date(),
    timeZone: config.leave.businessTimeZone,
  });
  const app = await buildApp({
    config,
    readiness: () => checkDatabaseReadiness(pool, config.dataMode),
    verifier,
    identity: createHrisIdentityMapper(hris),
    audit: auditWithMetrics(new PostgresAuditStore(pool), metrics),
    metrics,
    relationships: hrisRelationships(hris),
    hrScopes:
      config.leave.hrScopesDemo.length > 0 ? demoHrScopes(config.leave.hrScopesDemo) : noHrScopes,
    leave: {
      service: new LeaveService({
        hris,
        store: new PostgresLeaveWorkflowStore(pool, txGuards),
        now: () => new Date(),
        timeZone: config.leave.businessTimeZone,
        draftTtlMinutes: config.leave.draftTtlMinutes,
        ...(config.leave.approvalUrl === undefined
          ? {}
          : { approvalUrl: config.leave.approvalUrl }),
      }),
      idempotency: new PostgresIdempotencyStore(pool),
    },
    // SAMPLE corpus only, until an approved HR knowledge source exists (B10).
    onboarding,
    knowledge: new KnowledgeService({
      source: new LocalFixtureKnowledgeSource(),
      ai: createAIProvider(config.providers.ai),
      now: () => new Date(),
      timeZone: config.leave.businessTimeZone,
    }),
  });

  hrisLog.current = app.log.child({ component: 'hris' });

  // Notifications: transactional outbox → log sink until the Teams sink exists (M5).
  const dispatcherLog = app.log.child({ component: 'outbox' });
  const dispatcher = new OutboxDispatcher({
    store: new PostgresOutboxStore(pool),
    sink: new LoggingNotificationSink(dispatcherLog),
    log: dispatcherLog,
    pollMs: config.leave.outboxPollMs,
  });

  if (config.leave.hrScopesDemo.length > 0) {
    app.log.warn(
      { departments: config.leave.hrScopesDemo },
      'HR_SCOPES_DEMO is set: HR-role holders get demo record scopes (dev/test only)',
    );
  }

  if (auth.jwksFile !== undefined) {
    app.log.warn(
      'AUTH_JWKS_FILE is set: accepting tokens signed by a LOCAL key set (dev/test only)',
    );
  }

  app.log.warn(
    { appEnv: config.appEnv, dataMode: config.dataMode, providers: config.providers },
    'Starting HR Assistant API — DEMO DATA ONLY, not connected to any company HR system',
  );

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, 'shutting down');
    const timer = setTimeout(() => process.exit(1), 10_000);
    timer.unref();
    clearInterval(reminders);
    clearInterval(statusSyncTimer);
    metricsServer?.close();
    void dispatcher
      .stop()
      .then(() => app.close())
      .then(() => pool.end())
      .then(() => process.exit(0))
      .catch((closeErr: unknown) => {
        app.log.error({ err: closeErr }, 'shutdown failed');
        process.exit(1);
      });
  };
  process.once('SIGTERM', () => {
    shutdown('SIGTERM');
  });
  process.once('SIGINT', () => {
    shutdown('SIGINT');
  });

  await app.listen({ host: config.server.host, port: config.server.port });
  dispatcher.start();
  // Metrics on their own port (off unless METRICS_PORT is set); keep it internal.
  const metricsServer =
    config.server.metricsPort === undefined
      ? undefined
      : await startMetricsServer(
          metrics.registry,
          config.server.host,
          config.server.metricsPort,
          (err) => {
            app.log.error({ err }, 'metrics scrape failed');
          },
        );
  if (metricsServer !== undefined)
    app.log.info({ port: config.server.metricsPort }, 'metrics listening on GET /metrics');
  // Onboarding reminders and overdue notices (idempotent; delivered through the outbox).
  const reminders = setInterval(() => {
    timedJob(metrics, 'onboarding_reminders', () => onboarding.runReminders())
      .then((r) => {
        if (r.reminded + r.overdue > 0) app.log.info(r, 'onboarding reminders queued');
      })
      .catch((err: unknown) => {
        app.log.error({ err }, 'onboarding reminder scan failed');
      });
  }, config.onboarding.reminderIntervalMs);
  reminders.unref();

  // Leave status sync (ADR-012 case 2): tells employees about decisions made in the HRIS.
  const statusSync = new LeaveStatusSync({
    hris,
    store: new PostgresLeaveWorkflowStore(pool, txGuards),
    now: () => new Date(),
    intervalMs: config.leave.statusSyncIntervalMs,
  });
  const statusSyncTimer = setInterval(() => {
    timedJob(metrics, 'leave_status_sync', () => statusSync.run())
      .then((r) => {
        if (r.changed + r.failed > 0) app.log.info(r, 'leave status sync');
      })
      .catch((err: unknown) => {
        app.log.error({ err }, 'leave status sync failed');
      });
  }, config.leave.statusSyncIntervalMs);
  statusSyncTimer.unref();
}

main().catch((err: unknown) => {
  process.stderr.write(`Fatal startup error: ${err instanceof Error ? err.name : 'unknown'}\n`);
  process.exit(1);
});
