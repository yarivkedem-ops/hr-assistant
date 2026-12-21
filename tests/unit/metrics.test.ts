import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Server } from 'node:http';
import { createHRISProvider, ResilientHRISProvider, defaultHrisResilience } from '@hr/hris';
import { MetricsRegistry, PROMETHEUS_CONTENT_TYPE } from '@hr/observability';
import { buildApp } from '../../apps/api/src/app';
import {
  auditWithMetrics,
  createAppMetrics,
  hrisCallMetrics,
  startMetricsServer,
  timedJob,
  trackBreaker,
} from '../../apps/api/src/metrics';
import { SYNTHETIC_OIDS } from '@hr/identity/testing';
import { hrisAuthFixture, MOCK_NOW } from '../helpers/auth';
import { LogCapture } from '../helpers/log-capture';
import { testConfig } from '../helpers/test-config';

let app: FastifyInstance | undefined;
let server: Server | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
  server?.close();
  server = undefined;
});

describe('metrics registry (Prometheus text format)', () => {
  it('renders counters, gauges and histograms with escaped labels', async () => {
    const r = new MetricsRegistry();
    const c = r.counter('demo_total', 'A counter.', ['kind']);
    c.inc({ kind: 'a"b\\c' });
    c.inc({ kind: 'a"b\\c' }, 2);
    r.gauge('demo_gauge', 'A gauge.').set({}, 7);
    const h = r.histogram('demo_seconds', 'A histogram.', ['op'], [0.1, 1]);
    h.observe({ op: 'x' }, 0.05);
    h.observe({ op: 'x' }, 0.5);
    h.observe({ op: 'x' }, 3);
    const text = await r.render();
    expect(text).toContain('# TYPE demo_total counter');
    expect(text).toContain('demo_total{kind="a\\"b\\\\c"} 3');
    expect(text).toContain('demo_gauge 7');
    expect(text).toContain('demo_seconds_bucket{op="x",le="0.1"} 1');
    expect(text).toContain('demo_seconds_bucket{op="x",le="1"} 2');
    expect(text).toContain('demo_seconds_bucket{op="x",le="+Inf"} 3');
    expect(text).toContain('demo_seconds_sum{op="x"} 3.55');
    expect(text).toContain('demo_seconds_count{op="x"} 3');
    expect(text.endsWith('\n')).toBe(true);
  });

  it('refuses bad names, unknown labels, duplicates and negative counter steps', () => {
    const r = new MetricsRegistry();
    expect(() => r.counter('Bad-Name', 'x')).toThrow();
    const c = r.counter('ok_total', 'x', ['a']);
    expect(() => {
      c.inc({ b: '1' });
    }).toThrow();
    expect(() => {
      c.inc({}, -1);
    }).toThrow();
    expect(() => r.gauge('ok_total', 'x')).toThrow();
  });

  it('a failing collector is counted and does not break the scrape', async () => {
    const r = new MetricsRegistry();
    r.gauge('still_here', 'x').set({}, 1);
    r.addCollector('broken', () => Promise.reject(new Error('db down')));
    const text = await r.render();
    expect(text).toContain('still_here 1');
    expect(text).toContain('hr_metrics_collector_errors_total{collector="broken"} 1');
    expect(text).not.toContain('db down');
  });
});

describe('API metrics', () => {
  it('counts requests by route template, never by raw URL, and exposes no IDs', async () => {
    const m = createAppMetrics();
    const fx = await hrisAuthFixture();
    app = await buildApp({
      ...fx,
      audit: auditWithMetrics(fx.audit, m),
      metrics: m,
      config: testConfig({ RATE_LIMIT_MAX: '10000', RATE_LIMIT_USER_MAX: '10000' }),
      readiness: () => Promise.resolve({ ready: true }),
      logStream: new LogCapture(),
    });
    const token = await fx.issuer.mint({ oid: SYNTHETIC_OIDS.employee });
    const headers = { authorization: `Bearer ${token}` };
    await app.inject({ method: 'GET', url: '/healthz' });
    // Noa asks for Daniel's request: denied (404) and audited as denied.
    const res = await app.inject({ method: 'GET', url: '/api/v1/leave-requests/LR-0003', headers });
    expect(res.statusCode).toBe(404);
    await app.inject({ method: 'GET', url: '/no/such/route' });

    expect(
      m.httpRequests.get({
        method: 'GET',
        route: '/api/v1/leave-requests/:leaveRequestId',
        status: '4xx',
      }),
    ).toBe(1);
    expect(m.httpRequests.get({ method: 'GET', route: '/healthz', status: '2xx' })).toBe(1);
    expect(m.httpRequests.get({ method: 'GET', route: 'unmatched', status: '4xx' })).toBe(1);
    expect(m.auditEvents.get({ result: 'denied' })).toBeGreaterThanOrEqual(1);

    const text = await m.registry.render();
    for (const secret of [
      'LR-0003',
      SYNTHETIC_OIDS.employee,
      'E-1011',
      token.slice(0, 20),
      '/no/such/route',
    ])
      expect(text, secret).not.toContain(secret);
  });

  it('HRIS calls and the breaker state are recorded from the resilience layer', async () => {
    const m = createAppMetrics();
    const down = createHRISProvider('mock', {
      now: () => MOCK_NOW,
      faults: { getEmployee: 'unavailable' },
    });
    const hris = new ResilientHRISProvider(
      down,
      { ...defaultHrisResilience, readAttempts: 1, breakerThreshold: 1 },
      { onCall: hrisCallMetrics(m) },
    );
    trackBreaker(m, () => hris.breakerState);
    await hris.getEmployee('E-1011' as never, { correlationId: 'corr-metrics-1' });
    await hris.getEmployee('E-1011' as never, { correlationId: 'corr-metrics-2' });
    expect(m.hrisCalls.get({ operation: 'getEmployee', outcome: 'error' })).toBe(1);
    expect(m.hrisCalls.get({ operation: 'getEmployee', outcome: 'short_circuited' })).toBe(1);
    expect(await m.registry.render()).toContain('hr_hris_breaker_state 2');
  });

  it('jobs record their outcome and last success time', async () => {
    const m = createAppMetrics();
    await timedJob(
      m,
      'leave_status_sync',
      () => Promise.resolve(1),
      () => 1_700_000_000_000,
    );
    await expect(
      timedJob(m, 'leave_status_sync', () => Promise.reject(new Error('x'))),
    ).rejects.toThrow();
    expect(m.jobRuns.get({ job: 'leave_status_sync', outcome: 'ok' })).toBe(1);
    expect(m.jobRuns.get({ job: 'leave_status_sync', outcome: 'failed' })).toBe(1);
    expect(m.jobLastSuccess.get({ job: 'leave_status_sync' })).toBe(1_700_000_000);
  });

  it('the metrics server answers GET /metrics only, on its own port', async () => {
    const m = createAppMetrics();
    m.httpRequests.inc({ method: 'GET', route: '/healthz', status: '2xx' });
    server = await startMetricsServer(m.registry, '127.0.0.1', 0, () => undefined);
    const address = server.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    const ok = await fetch(`http://127.0.0.1:${String(port)}/metrics`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toBe(PROMETHEUS_CONTENT_TYPE);
    expect(await ok.text()).toContain(
      'hr_http_requests_total{method="GET",route="/healthz",status="2xx"} 1',
    );
    expect((await fetch(`http://127.0.0.1:${String(port)}/`)).status).toBe(404);
    expect(
      (await fetch(`http://127.0.0.1:${String(port)}/metrics`, { method: 'POST' })).status,
    ).toBe(404);
  });
});
