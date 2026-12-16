import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { ReadinessResult } from '@hr/database';
import { buildApp } from '../../apps/api/src/app';
import { authFixture } from '../helpers/auth';
import { LogCapture } from '../helpers/log-capture';
import { testConfig } from '../helpers/test-config';

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function make(
  opts: {
    readiness?: () => Promise<ReadinessResult>;
    env?: Record<string, string>;
    logs?: LogCapture;
  } = {},
): Promise<FastifyInstance> {
  const auth = await authFixture();
  app = await buildApp({
    ...auth,
    config: testConfig({ LOG_LEVEL: 'info', ...opts.env }),
    readiness: opts.readiness ?? (() => Promise.resolve({ ready: true })),
    logStream: opts.logs ?? new LogCapture(),
  });
  return app;
}

const PROBLEM = 'application/problem+json; charset=utf-8';

describe('health endpoints', () => {
  it('GET /healthz → 200 with security and data-marker headers', async () => {
    const res = await (await make()).inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
    expect(res.headers['x-data-environment']).toBe('MOCK');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(res.headers['strict-transport-security']).toContain('max-age=31536000');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('GET /readyz → 200 when ready', async () => {
    const res = await (await make()).inject({ method: 'GET', url: '/readyz' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ready' });
  });

  it('GET /readyz → 503 problem without exposing the internal reason', async () => {
    const logs = new LogCapture();
    const res = await (
      await make({
        logs,
        readiness: () => Promise.resolve({ ready: false, reason: 'data-mode-mismatch' }),
      })
    ).inject({ method: 'GET', url: '/readyz' });
    expect(res.statusCode).toBe(503);
    expect(res.headers['content-type']).toBe(PROBLEM);
    expect(res.json()).toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE', status: 503 });
    expect(res.body).not.toContain('data-mode');
    expect(logs.text).toContain('data-mode-mismatch');
  });
});

describe('API v1', () => {
  it('GET /api/v1/system/info returns the demo-data notice and nothing else', async () => {
    const res = await (await make()).inject({ method: 'GET', url: '/api/v1/system/info' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      service: 'hr-assistant-api',
      apiVersion: 'v1',
      environment: 'test',
      dataMode: 'MOCK',
      notice: 'DEMO DATA — NOT CONNECTED TO COMPANY HR SYSTEM',
    });
  });

  it('unversioned or unknown routes → 404 problem', async () => {
    const a = await make();
    for (const url of ['/system/info', '/api/v2/system/info', '/api/v1/nope']) {
      const res = await a.inject({ method: 'GET', url });
      expect(res.statusCode).toBe(404);
      expect(res.headers['content-type']).toBe(PROBLEM);
      expect(res.json()).toMatchObject({
        code: 'NOT_FOUND',
        type: 'urn:hr-assistant:problem:not-found',
      });
    }
  });
});

describe('correlation IDs', () => {
  it('echoes a valid inbound correlation ID in header and problem body', async () => {
    const res = await (
      await make()
    ).inject({
      method: 'GET',
      url: '/nope',
      headers: { 'x-correlation-id': 'teams-activity-0001' },
    });
    expect(res.headers['x-correlation-id']).toBe('teams-activity-0001');
    expect(res.json()).toMatchObject({ correlationId: 'teams-activity-0001' });
  });

  it('replaces an invalid inbound correlation ID', async () => {
    const res = await (
      await make()
    ).inject({
      method: 'GET',
      url: '/healthz',
      headers: { 'x-correlation-id': 'bad id <script>' },
    });
    expect(res.headers['x-correlation-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('exposes the correlation ID to handlers via async context and logs', async () => {
    const logs = new LogCapture();
    const a = await make({ logs });
    const { currentCorrelationId } = await import('@hr/observability');
    a.get('/__test/corr', async () => {
      await new Promise((r) => setTimeout(r, 1));
      return { id: currentCorrelationId() ?? null };
    });
    const res = await a.inject({
      method: 'GET',
      url: '/__test/corr',
      headers: { 'x-correlation-id': 'corr-propagate-1' },
    });
    expect(res.json()).toEqual({ id: 'corr-propagate-1' });
    expect(logs.records().some((r) => r['correlationId'] === 'corr-propagate-1')).toBe(true);
  });
});

describe('error handling', () => {
  it('hides internals of unexpected errors and logs them server-side', async () => {
    const logs = new LogCapture();
    const a = await make({ logs });
    a.get('/__test/boom', () => {
      throw new Error('db password=SUPERSECRET at host internal-db-7');
    });
    const res = await a.inject({ method: 'GET', url: '/__test/boom' });
    expect(res.statusCode).toBe(500);
    expect(res.headers['content-type']).toBe(PROBLEM);
    expect(res.json()).toMatchObject({ code: 'INTERNAL', title: 'Internal server error' });
    expect(res.body).not.toContain('SUPERSECRET');
    expect(res.body).not.toContain('internal-db-7');
    expect(logs.records().some((r) => r['level'] === 50)).toBe(true);
  });

  it('rejects malformed JSON with a 400 problem', async () => {
    const a = await make();
    a.post('/__test/echo', (req) => req.body ?? {});
    const res = await a.inject({
      method: 'POST',
      url: '/__test/echo',
      headers: { 'content-type': 'application/json' },
      payload: '{"broken":',
    });
    expect(res.statusCode).toBe(400);
    expect(res.headers['content-type']).toBe(PROBLEM);
  });

  it('rejects oversized bodies with 413', async () => {
    const a = await make({ env: { BODY_LIMIT_BYTES: '1024' } });
    a.post('/__test/echo', () => ({}));
    const res = await a.inject({
      method: 'POST',
      url: '/__test/echo',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ x: 'a'.repeat(2048) }),
    });
    expect(res.statusCode).toBe(413);
    expect(res.json()).toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
  });

  it('rejects unsupported media types with 415', async () => {
    const a = await make();
    a.post('/__test/echo', () => ({}));
    const res = await a.inject({
      method: 'POST',
      url: '/__test/echo',
      headers: { 'content-type': 'application/xml' },
      payload: '<x/>',
    });
    expect(res.statusCode).toBe(415);
    expect(res.json()).toMatchObject({ code: 'UNSUPPORTED_MEDIA_TYPE' });
  });

  it('maps Zod validation errors to a 400 problem with field paths', async () => {
    const a = await make();
    const { parseOrThrow } = await import('@hr/shared');
    const { z } = await import('zod');
    a.post('/__test/validate', (req) => parseOrThrow(z.object({ days: z.number() }), req.body));
    const res = await a.inject({ method: 'POST', url: '/__test/validate', payload: { days: 'x' } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: 'VALIDATION_FAILED', errors: [{ path: 'days' }] });
  });
});

describe('rate limiting', () => {
  it('returns 429 problem after the configured limit; /healthz is exempt', async () => {
    const a = await make({ env: { RATE_LIMIT_MAX: '2' } });
    const codes: number[] = [];
    for (let i = 0; i < 3; i++)
      codes.push((await a.inject({ method: 'GET', url: '/api/v1/system/info' })).statusCode);
    expect(codes).toEqual([200, 200, 429]);
    const limited = await a.inject({ method: 'GET', url: '/api/v1/system/info' });
    expect(limited.headers['content-type']).toBe(PROBLEM);
    expect(limited.json()).toMatchObject({ code: 'RATE_LIMITED', status: 429 });
    for (let i = 0; i < 5; i++)
      expect((await a.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200);
  });
});

describe('logging hygiene', () => {
  it('never logs authorization headers, cookies or query strings', async () => {
    const logs = new LogCapture();
    const a = await make({ logs });
    await a.inject({
      method: 'GET',
      url: '/api/v1/system/info?email=synthetic.person@example.test',
      headers: { authorization: 'Bearer eyJsecret.token.value', cookie: 'session=abc123secret' },
    });
    expect(logs.lines.length).toBeGreaterThan(0);
    expect(logs.text).not.toContain('eyJsecret');
    expect(logs.text).not.toContain('abc123secret');
    expect(logs.text).not.toContain('synthetic.person');
  });
});
