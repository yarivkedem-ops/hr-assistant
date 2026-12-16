import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { SYNTHETIC_OIDS } from '@hr/identity/testing';
import { buildApp } from '../../apps/api/src/app';
import { hrisAuthFixture } from '../helpers/auth';
import { LogCapture } from '../helpers/log-capture';
import { testConfig } from '../helpers/test-config';

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function make() {
  const fx = await hrisAuthFixture();
  const logs = new LogCapture();
  app = await buildApp({
    ...fx,
    config: testConfig({ LOG_LEVEL: 'info' }),
    readiness: () => Promise.resolve({ ready: true }),
    logStream: logs,
  });
  return { app, fx, logs };
}

describe('knowledge API (PRD §5.3)', () => {
  it('POST /knowledge/answers → cited answer; the question is never logged or audited', async () => {
    const { app: a, fx, logs } = await make();
    const token = await fx.issuer.mint();
    const res = await a.inject({
      method: 'POST',
      url: '/api/v1/knowledge/answers',
      headers: { authorization: `Bearer ${token}` },
      payload: { question: 'how do I request leave? zqmarker', locale: 'en' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      status: 'answered',
      isSample: true,
      citations: [{ itemId: 'KB-001', version: 2 }],
    });
    expect(logs.text).not.toContain('zqmarker');
    expect(JSON.stringify(fx.audit.events)).not.toContain('zqmarker');
  });

  it('refuses with an HR offer when no approved source exists', async () => {
    const { app: a, fx } = await make();
    const res = await a.inject({
      method: 'POST',
      url: '/api/v1/knowledge/answers',
      headers: { authorization: `Bearer ${await fx.issuer.mint()}` },
      payload: { question: 'what is the parental leave policy?' },
    });
    expect(res.json()).toEqual({
      status: 'refused',
      reason: 'no_approved_source',
      offerHrContact: true,
    });
  });

  it('every internal member may read approved knowledge (ITAdmin included); unauthenticated may not', async () => {
    const { app: a, fx } = await make();
    const it = await a.inject({
      method: 'GET',
      url: '/api/v1/knowledge/items',
      headers: {
        authorization: `Bearer ${await fx.issuer.mint({ oid: SYNTHETIC_OIDS.itAdmin, roles: ['ITAdmin'] })}`,
      },
    });
    expect(it.json<{ items: { itemId: string }[] }>().items.map((i) => i.itemId)).toEqual([
      'KB-001',
      'KB-002',
      'KB-003',
      'KB-009',
    ]);
    expect((await a.inject({ method: 'GET', url: '/api/v1/knowledge/items' })).statusCode).toBe(
      401,
    );
    const guest = await fx.issuer.mint({ acct: 1, oid: SYNTHETIC_OIDS.guest });
    expect(
      (
        await a.inject({
          method: 'POST',
          url: '/api/v1/knowledge/answers',
          headers: { authorization: `Bearer ${guest}` },
          payload: { question: 'leave' },
        })
      ).statusCode,
    ).toBe(403);
  });

  it.each([
    {},
    { question: '' },
    { question: 'x'.repeat(1_001) },
    { question: 'ok', locale: 'fr' },
    { question: 'ok', extra: 1 },
  ])('rejects %j with 400', async (payload) => {
    const { app: a, fx } = await make();
    const res = await a.inject({
      method: 'POST',
      url: '/api/v1/knowledge/answers',
      headers: { authorization: `Bearer ${await fx.issuer.mint()}` },
      payload,
    });
    expect(res.statusCode).toBe(400);
  });
});
