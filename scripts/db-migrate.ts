/**
 * Migration CLI. Uses MIGRATION_DATABASE_URL (schema-owner role), never the runtime
 * DATABASE_URL (DML-only role). Supports *_FILE secret files.
 *
 *   npm run db:migrate            apply all pending migrations
 *   npm run db:rollback [-- N]    roll back the last N (default 1)
 *   npm run db:status             list applied / pending migrations
 */
import { readdirSync } from 'node:fs';
import pg from 'pg';
import { EnvSecretProvider } from '@hr/config';
import {
  MIGRATIONS_DIR,
  MIGRATIONS_SCHEMA,
  MIGRATIONS_TABLE,
  runMigrations,
} from '@hr/database/migrate';

const out = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

async function status(url: string): Promise<void> {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .map((f) => f.replace(/\.sql$/, ''))
    .sort();
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const exists = await client.query<{ t: string | null }>('SELECT to_regclass($1) AS t', [
      `${MIGRATIONS_SCHEMA}.${MIGRATIONS_TABLE}`,
    ]);
    const applied = new Set<string>();
    const table = exists.rows[0]?.t;
    if (table !== undefined && table !== null) {
      const res = await client.query<{ name: string }>(
        `SELECT name FROM ${MIGRATIONS_SCHEMA}.${MIGRATIONS_TABLE} ORDER BY run_on, id`,
      );
      for (const r of res.rows) applied.add(r.name);
    }
    for (const f of files) out(`${applied.has(f) ? '[applied]' : '[pending]'} ${f}`);
    out(`${applied.size} applied, ${files.length - applied.size} pending`);
  } finally {
    await client.end();
  }
}

async function main(): Promise<void> {
  const [command = 'up', countArg] = process.argv.slice(2);
  const secret = new EnvSecretProvider().get('MIGRATION_DATABASE_URL');
  if (secret === undefined) {
    process.stderr.write('MIGRATION_DATABASE_URL (or MIGRATION_DATABASE_URL_FILE) is required\n');
    process.exit(1);
  }
  if (command === 'status') return status(secret.reveal());
  if (command !== 'up' && command !== 'down') {
    process.stderr.write(`Unknown command "${command}". Use up | down | status.\n`);
    process.exit(1);
  }
  const count = countArg === undefined ? undefined : Number.parseInt(countArg, 10);
  if (count !== undefined && (!Number.isInteger(count) || count < 1)) {
    process.stderr.write('Count must be a positive integer\n');
    process.exit(1);
  }
  const ran = await runMigrations({
    databaseUrl: secret,
    direction: command,
    ...(count === undefined ? {} : { count }),
  });
  out(
    ran.length === 0 ? 'No migrations to run.' : `${command}: ${ran.map((m) => m.name).join(', ')}`,
  );
}

main().catch((err: unknown) => {
  // Driver errors can include connection details; print only the class and SQLSTATE.
  const code = (err as { code?: unknown }).code;
  process.stderr.write(
    `Migration failed: ${err instanceof Error ? err.name : 'unknown'}${typeof code === 'string' ? ` (${code})` : ''}\n`,
  );
  process.exit(1);
});
