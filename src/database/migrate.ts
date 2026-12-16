import { fileURLToPath } from 'node:url';
import { runner } from 'node-pg-migrate';
import type { Secret } from '@hr/config';

export const MIGRATIONS_DIR = fileURLToPath(new URL('../../database/migrations', import.meta.url));
export const MIGRATIONS_SCHEMA = 'hr_meta';
export const MIGRATIONS_TABLE = 'pgmigrations';

/** A migration applied or rolled back by a run. */
export type AppliedMigration = Awaited<ReturnType<typeof runner>>[number];

export interface MigrateOptions {
  readonly databaseUrl: Secret;
  readonly direction: 'up' | 'down';
  /** Number of migrations to apply/roll back. Default: all for up, 1 for down. */
  readonly count?: number;
  readonly dryRun?: boolean;
  readonly dir?: string;
  readonly log?: (msg: string) => void;
}

/**
 * Applies version-controlled SQL migrations (database/migrations/*.sql) in a single
 * transaction under an advisory lock. Each file has `-- Up Migration` and
 * `-- Down Migration` sections, so every change is reversible.
 */
export async function runMigrations(options: MigrateOptions): Promise<AppliedMigration[]> {
  return runner({
    databaseUrl: options.databaseUrl.reveal(),
    dir: options.dir ?? MIGRATIONS_DIR,
    direction: options.direction,
    count: options.count ?? (options.direction === 'up' ? Infinity : 1),
    migrationsTable: MIGRATIONS_TABLE,
    migrationsSchema: MIGRATIONS_SCHEMA,
    createMigrationsSchema: true,
    checkOrder: true,
    singleTransaction: true,
    dryRun: options.dryRun ?? false,
    verbose: false,
    log: options.log ?? (() => undefined),
  });
}
