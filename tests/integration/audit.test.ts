import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresAuditStore } from '@hr/audit';
import { createPool } from '@hr/database';
import { runMigrations } from '@hr/database/migrate';
import { SYNTHETIC_OIDS } from '@hr/identity/testing';
import { buildApp } from '../../apps/api/src/app';
import { authFixture } from '../helpers/auth';
import { LogCapture } from '../helpers/log-capture';
import { testConfig } from '../helpers/test-config';
import { appUrl, migratorUrl } from './db-env';

async function asRole(url: string, sql: string, values: unknown[] = []): Promise<pg.QueryResult> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return await c.query(sql, values);
  } finally {
    await c.end();
  }
}

const INSERT =
  "INSERT INTO hr.audit_event (actor_type, action, entity_type, result, correlation_id) VALUES ('anonymous', 'probe.insert', 'api_route', 'rejected', 'corr-probe-0001')";

describe('audit log (PostgreSQL, ADR-009)', () => {
  let pool: pg.Pool;
  let store: PostgresAuditStore;

  beforeAll(async () => {
    await runMigrations({ databaseUrl: migratorUrl(), direction: 'up' });
    pool = createPool(testConfig({ DATABASE_URL: appUrl().reveal() }).database);
    store = new PostgresAuditStore(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('runtime role can append and read', async () => {
    await store.record({
      actorId: SYNTHETIC_OIDS.itAdmin,
      actorType: 'user',
      action: 'audit.read',
      entityType: 'audit_log',
      entityId: null,
      result: 'denied',
      correlationId: 'corr-int-append-01',
      metadata: { reason: 'no_grant_for_role', comment: 'dropped' },
    });
    const { events } = await store.list({ limit: 5 });
    expect(events[0]).toMatchObject({
      actorId: SYNTHETIC_OIDS.itAdmin,
      action: 'audit.read',
      result: 'denied',
      correlationId: 'corr-int-append-01',
      metadata: { reason: 'no_grant_for_role' },
    });
    expect(events[0]?.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it.each([
    ['UPDATE', "UPDATE hr.audit_event SET result = 'allowed'"],
    ['DELETE', 'DELETE FROM hr.audit_event'],
    ['TRUNCATE', 'TRUNCATE hr.audit_event'],
    ['DROP', 'DROP TABLE hr.audit_event'],
    ['ALTER', 'ALTER TABLE hr.audit_event DISABLE TRIGGER ALL'],
  ])('runtime role cannot %s', async (_op, sql) => {
    await expect(asRole(appUrl().reveal(), sql)).rejects.toMatchObject({ code: '42501' });
  });

  it.each([
    ['UPDATE', "UPDATE hr.audit_event SET result = 'allowed'"],
    ['DELETE', 'DELETE FROM hr.audit_event'],
    ['TRUNCATE', 'TRUNCATE hr.audit_event'],
  ])('even the schema owner cannot %s (trigger)', async (_op, sql) => {
    await asRole(migratorUrl().reveal(), INSERT);
    await expect(asRole(migratorUrl().reveal(), sql)).rejects.toThrow(/append-only/);
  });

  it.each([
    [
      'a user event without an actor',
      "('user', NULL, 'x.y', 'api_route', 'rejected', 'corr-12345678', '{}')",
    ],
    [
      'an email as actor',
      "('user', 'p@example.test', 'x.y', 'api_route', 'denied', 'corr-12345678', '{}')",
    ],
    [
      'a free-text action',
      "('anonymous', NULL, 'Read Leave', 'api_route', 'denied', 'corr-12345678', '{}')",
    ],
    [
      'an unknown result',
      "('anonymous', NULL, 'x.y', 'api_route', 'maybe', 'corr-12345678', '{}')",
    ],
    [
      'non-object metadata',
      "('anonymous', NULL, 'x.y', 'api_route', 'denied', 'corr-12345678', '[1]')",
    ],
    [
      'oversized metadata',
      `('anonymous', NULL, 'x.y', 'api_route', 'denied', 'corr-12345678', '{"reason":"${'a'.repeat(3000)}"}')`,
    ],
  ])('schema constraints refuse %s', async (_n, values) => {
    await expect(
      asRole(
        appUrl().reveal(),
        `INSERT INTO hr.audit_event (actor_type, actor_id, action, entity_type, result, correlation_id, metadata_redacted) VALUES ${values}`,
      ),
    ).rejects.toMatchObject({ code: expect.stringMatching(/^(23514|22P02)$/) as unknown });
  });

  it('end to end: a denied request is persisted and readable by an Auditor', async () => {
    const fx = await authFixture();
    const app = await buildApp({
      ...fx,
      audit: store,
      config: testConfig({ DATABASE_URL: appUrl().reveal() }),
      readiness: () => Promise.resolve({ ready: true }),
      logStream: new LogCapture(),
    });
    try {
      const denied = await app.inject({
        method: 'GET',
        url: '/api/v1/audit/events',
        headers: {
          authorization: `Bearer ${await fx.issuer.mint({ oid: SYNTHETIC_OIDS.itAdmin, roles: ['ITAdmin'] })}`,
          'x-correlation-id': 'corr-int-e2e-deny-1',
        },
      });
      expect(denied.statusCode).toBe(403);
      const read = await app.inject({
        method: 'GET',
        url: '/api/v1/audit/events?limit=2',
        headers: {
          authorization: `Bearer ${await fx.issuer.mint({ oid: SYNTHETIC_OIDS.auditor, roles: ['Auditor'] })}`,
        },
      });
      expect(read.statusCode).toBe(200);
      const items = read.json<{
        items: { action: string; result: string; correlationId: string }[];
      }>().items;
      expect(items[0]).toMatchObject({ action: 'audit.read', result: 'allowed' });
      expect(items[1]).toMatchObject({
        action: 'audit.read',
        result: 'denied',
        correlationId: 'corr-int-e2e-deny-1',
      });
    } finally {
      await app.close();
    }
  });
});
