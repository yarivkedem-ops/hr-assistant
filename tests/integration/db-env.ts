import { Secret } from '@hr/config';

/**
 * Integration tests require a real PostgreSQL. They FAIL (not skip) when it is missing,
 * so CI can never report green without exercising the database.
 */
function required(name: string): Secret {
  const v = process.env[name];
  if (v === undefined || v === '') {
    throw new Error(
      `${name} must be set for integration tests (see docs/runbooks/local-development.md)`,
    );
  }
  return new Secret(v);
}

export const migratorUrl = (): Secret => required('TEST_MIGRATION_DATABASE_URL');
export const appUrl = (): Secret => required('TEST_DATABASE_URL');
