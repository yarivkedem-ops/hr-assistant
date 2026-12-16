import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { buildApp } from '../../apps/api/src/app';
import { checkDatabaseReadiness, createPool } from '@hr/database';
import { runMigrations } from '@hr/database/migrate';
import { authFixture } from '../helpers/auth';
import { LogCapture } from '../helpers/log-capture';
import { testConfig } from '../helpers/test-config';
import { appUrl, migratorUrl } from './db-env';

describe('API readiness against PostgreSQL', () => {
  let pool: pg.Pool;

  beforeAll(async () => {
    await runMigrations({ databaseUrl: migratorUrl(), direction: 'up' });
    const config = testConfig({ DATABASE_URL: appUrl().reveal() });
    pool = createPool(config.database);
  });

  afterAll(async () => {
    await runMigrations({ databaseUrl: migratorUrl(), direction: 'up' });
    await pool.end();
  });

  it('is ready on a migrated MOCK database (as runtime role)', async () => {
    const config = testConfig({ DATABASE_URL: appUrl().reveal() });
    const app = await buildApp({
      ...(await authFixture()),
      config,
      readiness: () => checkDatabaseReadiness(pool, 'MOCK'),
      logStream: new LogCapture(),
    });
    try {
      const res = await app.inject({ method: 'GET', url: '/readyz' });
      expect(res.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('is not ready when migrations are missing', async () => {
    await runMigrations({ databaseUrl: migratorUrl(), direction: 'down', count: Infinity });
    expect(await checkDatabaseReadiness(pool, 'MOCK')).toEqual({
      ready: false,
      reason: 'not-migrated',
    });
  });

  it('is not ready when the database is unreachable', async () => {
    const config = testConfig({ DATABASE_URL: 'postgres://nobody:nothing@127.0.0.1:1/none' });
    const dead = createPool(config.database);
    try {
      expect(await checkDatabaseReadiness(dead, 'MOCK')).toEqual({
        ready: false,
        reason: 'unreachable',
      });
    } finally {
      await dead.end();
    }
  });
});
