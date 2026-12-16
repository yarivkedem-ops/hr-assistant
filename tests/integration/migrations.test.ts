import { readdirSync } from 'node:fs';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MIGRATIONS_DIR, runMigrations } from '@hr/database/migrate';
import { appUrl, migratorUrl } from './db-env';

const totalMigrations = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).length;

async function query<T extends pg.QueryResultRow>(url: string, sql: string): Promise<T[]> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return (await c.query<T>(sql)).rows;
  } finally {
    await c.end();
  }
}

const schemaExists = async (): Promise<boolean> =>
  (
    await query<{ n: string }>(
      migratorUrl().reveal(),
      "SELECT count(*) AS n FROM pg_namespace WHERE nspname = 'hr'",
    )
  )[0]?.n === '1';

describe('version-controlled migrations (PostgreSQL)', () => {
  beforeAll(async () => {
    await runMigrations({ databaseUrl: migratorUrl(), direction: 'down', count: Infinity });
  });

  afterAll(async () => {
    // Leave the test database fully migrated.
    await runMigrations({ databaseUrl: migratorUrl(), direction: 'up' });
  });

  it('applies all migrations from a clean database', async () => {
    expect(await schemaExists()).toBe(false);
    const ran = await runMigrations({ databaseUrl: migratorUrl(), direction: 'up' });
    expect(ran).toHaveLength(totalMigrations);
    expect(await schemaExists()).toBe(true);
  });

  it('is idempotent: re-running applies nothing', async () => {
    expect(await runMigrations({ databaseUrl: migratorUrl(), direction: 'up' })).toHaveLength(0);
  });

  it('seeds the single MOCK data-environment marker', async () => {
    const rows = await query<{ data_mode: string }>(
      migratorUrl().reveal(),
      'SELECT data_mode FROM hr.data_environment',
    );
    expect(rows).toEqual([{ data_mode: 'MOCK' }]);
  });

  it('enforces the marker constraints even for the schema owner', async () => {
    await expect(
      query(migratorUrl().reveal(), "UPDATE hr.data_environment SET data_mode = 'REAL'"),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      query(
        migratorUrl().reveal(),
        "INSERT INTO hr.data_environment (id, data_mode, note) VALUES (2, 'MOCK', 'x')",
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('gives the runtime role least privilege', async () => {
    const app = appUrl().reveal();
    expect(
      await query<{ data_mode: string }>(app, 'SELECT data_mode FROM hr.data_environment'),
    ).toHaveLength(1);
    await expect(query(app, "UPDATE hr.data_environment SET note = 'x'")).rejects.toMatchObject({
      code: '42501',
    });
    await expect(query(app, 'DELETE FROM hr.data_environment')).rejects.toMatchObject({
      code: '42501',
    });
    await expect(query(app, 'CREATE TABLE hr.intruder (i int)')).rejects.toMatchObject({
      code: '42501',
    });
    await expect(query(app, 'DROP TABLE hr.data_environment')).rejects.toMatchObject({
      code: '42501',
    });
  });

  it('rolls back cleanly and can be re-applied (reversible)', async () => {
    const down = await runMigrations({
      databaseUrl: migratorUrl(),
      direction: 'down',
      count: Infinity,
    });
    expect(down).toHaveLength(totalMigrations);
    expect(await schemaExists()).toBe(false);
    const up = await runMigrations({ databaseUrl: migratorUrl(), direction: 'up' });
    expect(up).toHaveLength(totalMigrations);
    expect(await schemaExists()).toBe(true);
  });
});
