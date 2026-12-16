/**
 * LOCAL DEVELOPMENT ONLY — synthetic Entra-shaped tokens for a fictional tenant.
 *
 *   npm run dev:token -- init                 create .local/dev-jwks.json (+ private key)
 *   npm run dev:token -- mint [--role HR] [--oid <guid>] [--guest]
 *
 * Point the API at the public key set with AUTH_JWKS_FILE=.local/dev-jwks.json
 * (refused outside APP_ENV=dev|test). `.local/` is git-ignored; never commit it.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import type { JWK } from 'jose';
import { assignableRoles } from '@hr/identity';
import { createSyntheticIssuer, SYNTHETIC_OIDS } from '@hr/identity/testing';

const DIR = '.local';
const PRIVATE = `${DIR}/dev-signing-key.jwk.json`;
const PUBLIC = `${DIR}/dev-jwks.json`;

const need = (name: string): string => {
  const v = process.env[name];
  if (v === undefined || v === '') throw new Error(`${name} must be set (see .env.example)`);
  return v;
};

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      role: { type: 'string', multiple: true, default: [] },
      oid: { type: 'string', default: SYNTHETIC_OIDS.employee },
      guest: { type: 'boolean', default: false },
      force: { type: 'boolean', default: false },
    },
  });
  if (process.env['APP_ENV'] !== 'dev' && process.env['APP_ENV'] !== 'test') {
    throw new Error('dev-token runs only with APP_ENV=dev or test');
  }
  const options = {
    tenantId: need('AUTH_TENANT_ID'),
    audience: need('AUTH_AUDIENCE'),
    scope: process.env['AUTH_REQUIRED_SCOPE'] ?? 'access_as_user',
  };

  if (positionals[0] === 'init') {
    if (existsSync(PRIVATE) && !values.force) throw new Error(`${PRIVATE} exists (use --force)`);
    const issuer = await createSyntheticIssuer(options);
    mkdirSync(DIR, { recursive: true, mode: 0o700 });
    writeFileSync(PRIVATE, JSON.stringify(await issuer.exportPrivateJwk()), { mode: 0o600 });
    chmodSync(PRIVATE, 0o600);
    writeFileSync(PUBLIC, JSON.stringify(issuer.jwks, null, 2));
    process.stdout.write(`Wrote ${PUBLIC} (public) and ${PRIVATE} (private, 0600).\n`);
    process.stdout.write(`Set AUTH_JWKS_FILE=${PUBLIC} in .env, then restart the API.\n`);
    return;
  }

  if (positionals[0] === 'mint') {
    const roles = values.role;
    const unknown = roles.filter((r) => !(assignableRoles as readonly string[]).includes(r));
    if (unknown.length > 0) throw new Error(`unknown role(s): ${unknown.join(', ')}`);
    const key = JSON.parse(readFileSync(PRIVATE, 'utf8')) as JWK;
    const issuer = await createSyntheticIssuer(options, key);
    const token = await issuer.mint({
      oid: values.oid,
      ...(roles.length > 0 ? { roles } : {}),
      ...(values.guest ? { acct: 1 } : {}),
    });
    process.stdout.write(`${token}\n`);
    return;
  }

  throw new Error('usage: dev-token init | mint [--role R] [--oid GUID] [--guest]');
}

main().catch((err: unknown) => {
  process.stderr.write(`${err instanceof Error ? err.message : 'failed'}\n`);
  process.exit(1);
});
