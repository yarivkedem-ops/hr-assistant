import { createServer, type Server } from 'node:http';
import type pg from 'pg';
import type { FastifyInstance } from 'fastify';
import type { AuditEvent, AuditReader, AuditSink } from '@hr/audit';
import type { BreakerState, HrisCallEvent } from '@hr/hris';
import {
  MetricsRegistry,
  PROMETHEUS_CONTENT_TYPE,
  type Counter,
  type Gauge,
  type Histogram,
} from '@hr/observability';

const SECONDS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
const BREAKER: Readonly<Record<BreakerState, number>> = { closed: 0, half_open: 1, open: 2 };

/** Every instrument the API exports. Labels are route templates and fixed codes only. */
export interface AppMetrics {
  readonly registry: MetricsRegistry;
  readonly httpRequests: Counter;
  readonly httpDuration: Histogram;
  readonly hrisCalls: Counter;
  readonly hrisDuration: Histogram;
  readonly hrisBreaker: Gauge;
  readonly auditEvents: Counter;
  readonly jobRuns: Counter;
  readonly jobLastSuccess: Gauge;
  readonly outboxPending: Gauge;
  readonly outboxOldestPendingSeconds: Gauge;
  readonly outboxStuck: Gauge;
  readonly leaveAwaitingHrisDecision: Gauge;
  readonly onboardingOverdueTasks: Gauge;
}

export function createAppMetrics(registry = new MetricsRegistry()): AppMetrics {
  return {
    registry,
    httpRequests: registry.counter(
      'hr_http_requests_total',
      'HTTP requests by method, route template and status class.',
      ['method', 'route', 'status'],
    ),
    httpDuration: registry.histogram(
      'hr_http_request_duration_seconds',
      'HTTP request duration by method and route template.',
      ['method', 'route'],
      SECONDS,
    ),
    hrisCalls: registry.counter(
      'hr_hris_calls_total',
      'HRIS calls through the resilience layer, by operation and outcome.',
      ['operation', 'outcome'],
    ),
    hrisDuration: registry.histogram(
      'hr_hris_call_duration_seconds',
      'HRIS call duration (all attempts) by operation.',
      ['operation'],
      SECONDS,
    ),
    hrisBreaker: registry.gauge(
      'hr_hris_breaker_state',
      'HRIS circuit breaker: 0 closed, 1 half-open, 2 open.',
    ),
    auditEvents: registry.counter(
      'hr_audit_events_total',
      'Audit events written, by result (denied = an access refusal).',
      ['result'],
    ),
    jobRuns: registry.counter('hr_job_runs_total', 'Background job runs by job and outcome.', [
      'job',
      'outcome',
    ]),
    jobLastSuccess: registry.gauge(
      'hr_job_last_success_timestamp_seconds',
      'Unix time of the last successful run of each background job.',
      ['job'],
    ),
    outboxPending: registry.gauge('hr_outbox_pending', 'Notifications waiting to be delivered.'),
    outboxOldestPendingSeconds: registry.gauge(
      'hr_outbox_oldest_pending_seconds',
      'Age of the oldest undelivered notification (0 when none).',
    ),
    outboxStuck: registry.gauge(
      'hr_outbox_stuck',
      'Undelivered notifications that stopped retrying (10 attempts).',
    ),
    leaveAwaitingHrisDecision: registry.gauge(
      'hr_leave_awaiting_hris_decision',
      'Leave requests followed by the status sync (still undecided in the HRIS).',
    ),
    onboardingOverdueTasks: registry.gauge(
      'hr_onboarding_overdue_tasks',
      'Open tasks past their due date in open onboarding cases.',
    ),
  };
}

/** Counts every response by route template (never the raw URL, which holds IDs). */
export function registerHttpMetrics(app: FastifyInstance, m: AppMetrics): void {
  app.addHook('onResponse', (request, reply, done) => {
    const route = request.routeOptions.url ?? 'unmatched';
    const status = `${String(Math.floor(reply.statusCode / 100))}xx`;
    m.httpRequests.inc({ method: request.method, route, status });
    m.httpDuration.observe({ method: request.method, route }, reply.elapsedTime / 1000);
    done();
  });
}

/** Feeds the resilience layer's call events into the HRIS metrics. */
export function hrisCallMetrics(m: AppMetrics): (event: HrisCallEvent) => void {
  return (event) => {
    m.hrisCalls.inc({ operation: event.operation, outcome: event.outcome });
    m.hrisDuration.observe({ operation: event.operation }, event.durationMs / 1000);
  };
}

export function trackBreaker(m: AppMetrics, state: () => BreakerState): void {
  m.registry.addCollector('hris_breaker', () => {
    m.hrisBreaker.set({}, BREAKER[state()]);
    return Promise.resolve();
  });
}

/** Counts audit results (denials above all) as they are written. */
export function auditWithMetrics<A extends AuditSink & AuditReader>(audit: A, m: AppMetrics): A {
  return new Proxy(audit, {
    get(target, prop, receiver) {
      if (prop === 'record')
        return async (event: AuditEvent) => {
          await target.record(event);
          m.auditEvents.inc({ result: event.result });
        };
      const value: unknown = Reflect.get(target, prop, receiver);
      return typeof value === 'function'
        ? (value as (...a: unknown[]) => unknown).bind(target)
        : value;
    },
  });
}

/** Runs a background job and records its outcome and last success time. */
export async function timedJob<T>(
  m: AppMetrics,
  job: string,
  run: () => Promise<T>,
  now: () => number = Date.now,
): Promise<T> {
  try {
    const result = await run();
    m.jobRuns.inc({ job, outcome: 'ok' });
    m.jobLastSuccess.set({ job }, Math.floor(now() / 1000));
    return result;
  } catch (err) {
    m.jobRuns.inc({ job, outcome: 'failed' });
    throw err;
  }
}

/** Workflow health read from PostgreSQL at scrape time (runtime role; counts only). */
export function trackDatabase(m: AppMetrics, db: Pick<pg.Pool, 'query'>): void {
  m.registry.addCollector('database', async () => {
    const { rows } = await db.query<{
      pending: number;
      oldest: number;
      stuck: number;
      watched: number;
      overdue: number;
    }>(
      `SELECT
         (SELECT count(*) FROM hr.outbox_event WHERE dispatched_at IS NULL)::int AS pending,
         coalesce((SELECT extract(epoch FROM now() - min(created_at))
                     FROM hr.outbox_event WHERE dispatched_at IS NULL), 0)::float8 AS oldest,
         (SELECT count(*) FROM hr.outbox_event
           WHERE dispatched_at IS NULL AND attempts >= 10)::int AS stuck,
         (SELECT count(*) FROM hr.leave_status_watch WHERE closed_at IS NULL)::int AS watched,
         (SELECT count(*) FROM hr.onboarding_task t
            JOIN hr.onboarding_case c ON c.case_id = t.case_id
           WHERE t.status = 'open' AND c.status = 'open' AND t.due_date < current_date)::int AS overdue`,
    );
    const r = rows[0];
    if (r === undefined) return;
    m.outboxPending.set({}, r.pending);
    m.outboxOldestPendingSeconds.set({}, Math.round(r.oldest));
    m.outboxStuck.set({}, r.stuck);
    m.leaveAwaitingHrisDecision.set({}, r.watched);
    m.onboardingOverdueTasks.set({}, r.overdue);
  });
}

/**
 * Serves GET /metrics on its own port, apart from the API, so the scrape endpoint is never
 * exposed with the public routes. Anything else is 404.
 */
export function startMetricsServer(
  registry: MetricsRegistry,
  host: string,
  port: number,
  onError: (err: unknown) => void,
): Promise<Server> {
  const server = createServer((req, res) => {
    if (req.method !== 'GET' || req.url !== '/metrics') {
      res.writeHead(404).end();
      return;
    }
    registry.render().then(
      (body) => {
        res.writeHead(200, { 'content-type': PROMETHEUS_CONTENT_TYPE }).end(body);
      },
      (err: unknown) => {
        onError(err);
        res.writeHead(500).end();
      },
    );
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      resolve(server);
    });
  });
}
