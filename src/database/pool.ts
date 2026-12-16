import pg from 'pg';
import type { AppConfig } from '@hr/config';

export type DatabaseConfig = AppConfig['database'];

/**
 * Connection pool for the runtime role (DML only). Statement timeout and pool size
 * are bounded by config; TLS verification is mandatory whenever TLS is enabled.
 */
export function createPool(db: DatabaseConfig, applicationName = 'hr-assistant-api'): pg.Pool {
  return new pg.Pool({
    connectionString: db.url.reveal(),
    max: db.poolMax,
    statement_timeout: db.statementTimeoutMs,
    query_timeout: db.statementTimeoutMs + 1_000,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
    application_name: applicationName,
    ssl: db.ssl === 'verify-full' ? { rejectUnauthorized: true } : false,
  });
}

export type ReadinessResult =
  | { readonly ready: true }
  | {
      readonly ready: false;
      readonly reason: 'unreachable' | 'not-migrated' | 'data-mode-mismatch';
    };

interface Queryable {
  query(text: string): Promise<{ rows: unknown[] }>;
}

/**
 * Readiness = database reachable, migrated, and its data-environment marker matches
 * the configured data mode. Never surfaces driver error text to callers.
 */
export async function checkDatabaseReadiness(
  db: Queryable,
  expectedDataMode: 'MOCK',
): Promise<ReadinessResult> {
  let rows: unknown[];
  try {
    rows = (await db.query('SELECT data_mode FROM hr.data_environment WHERE id = 1')).rows;
  } catch (err) {
    // 42P01 = undefined_table, 3F000 = invalid_schema_name → migrations have not run.
    const code = (err as { code?: unknown }).code;
    return {
      ready: false,
      reason: code === '42P01' || code === '3F000' ? 'not-migrated' : 'unreachable',
    };
  }
  const mode = (rows[0] as { data_mode?: unknown } | undefined)?.data_mode;
  if (mode === undefined) return { ready: false, reason: 'not-migrated' };
  return mode === expectedDataMode
    ? { ready: true }
    : { ready: false, reason: 'data-mode-mismatch' };
}
