/**
 * SYNTHETIC TOKENS — tests and local development only.
 *
 * Generates an ephemeral RSA key pair in memory (nothing is written or committed) and mints
 * Entra-shaped v2 access tokens for fictional users. Runtime code must never import this
 * module; ESLint enforces that (see eslint.config.js).
 */
import { randomUUID } from 'node:crypto';
import {
  exportJWK,
  generateKeyPair,
  SignJWT,
  type CryptoKey,
  type JSONWebKeySet,
  type JWK,
  type JWTVerifyGetKey,
} from 'jose';
import { entraIssuer, localKeySource } from '../token-verifier';

export interface SyntheticIssuerOptions {
  readonly tenantId: string;
  readonly audience: string;
  readonly scope: string;
  /** Base time for iat/nbf/exp. Defaults to now. */
  readonly now?: () => Date;
}

export interface MintOptions {
  /** Seconds relative to `now`. Defaults: iat/nbf = -60, exp = +3600. */
  readonly expiresIn?: number;
  readonly notBefore?: number;
  readonly issuedAt?: number;
  /** Sign with a key the verifier does not trust (forged token with a known kid). */
  readonly untrustedKey?: boolean;
  /** Header `kid` override (e.g. an unknown key ID). */
  readonly kid?: string;
}

/** Claim overrides; a value of `undefined` removes the claim. */
export type ClaimOverrides = Readonly<Record<string, unknown>>;

export interface SyntheticIssuer {
  /** Public verification keys (no private material). */
  readonly jwks: JSONWebKeySet;
  readonly keys: JWTVerifyGetKey;
  readonly tenantId: string;
  mint(overrides?: ClaimOverrides, options?: MintOptions): Promise<string>;
  /** Exports the private signing key — for the local dev-token script only. */
  exportPrivateJwk(): Promise<JWK>;
}

/**
 * Synthetic object IDs for the fictional people used in tests. All but `guest` exist in the
 * Mock HRIS seed (MOCK_OIDS in src/hris/mock/seed.ts; a unit test keeps them in sync).
 */
export const SYNTHETIC_OIDS = {
  employee: '11111111-1111-4111-8111-111111111111',
  hr: '22222222-2222-4222-8222-222222222222',
  hrAdmin: '33333333-3333-4333-8333-333333333333',
  itAdmin: '44444444-4444-4444-8444-444444444444',
  auditor: '55555555-5555-4555-8555-555555555555',
  guest: '66666666-6666-4666-8666-666666666666',
  manager: '77777777-7777-4777-8777-777777777777',
  terminated: '88888888-8888-4888-8888-888888888888',
} as const;

const KID = 'synthetic-test-key-1';

export async function createSyntheticIssuer(
  options: SyntheticIssuerOptions,
  existingPrivateKey?: JWK,
): Promise<SyntheticIssuer> {
  const trusted = existingPrivateKey
    ? await importPair(existingPrivateKey)
    : await generateKeyPair('RS256', { extractable: true });
  const untrusted = await generateKeyPair('RS256', { extractable: true });

  const publicJwk = { ...(await exportJWK(trusted.publicKey)), kid: KID, alg: 'RS256', use: 'sig' };
  const jwks: JSONWebKeySet = { keys: [publicJwk] };
  const now = options.now ?? (() => new Date());

  return {
    jwks,
    keys: localKeySource(jwks),
    tenantId: options.tenantId,
    async mint(overrides: ClaimOverrides = {}, mintOptions: MintOptions = {}): Promise<string> {
      const t = Math.floor(now().getTime() / 1000);
      const claims: Record<string, unknown> = {
        iss: entraIssuer(options.tenantId),
        aud: options.audience,
        tid: options.tenantId,
        oid: SYNTHETIC_OIDS.employee,
        sub: randomUUID(),
        ver: '2.0',
        scp: options.scope,
        iat: t + (mintOptions.issuedAt ?? -60),
        nbf: t + (mintOptions.notBefore ?? -60),
        exp: t + (mintOptions.expiresIn ?? 3_600),
        uti: randomUUID(),
      };
      for (const [key, value] of Object.entries(overrides)) {
        if (value === undefined) Reflect.deleteProperty(claims, key);
        else claims[key] = value;
      }
      return new SignJWT(claims)
        .setProtectedHeader({ alg: 'RS256', typ: 'JWT', kid: mintOptions.kid ?? KID })
        .sign(mintOptions.untrustedKey === true ? untrusted.privateKey : trusted.privateKey);
    },
    async exportPrivateJwk(): Promise<JWK> {
      return { ...(await exportJWK(trusted.privateKey)), kid: KID, alg: 'RS256' };
    },
  };
}

async function importPair(
  privateJwk: JWK,
): Promise<{ publicKey: CryptoKey; privateKey: CryptoKey }> {
  const { importJWK } = await import('jose');
  const privateKey = (await importJWK(privateJwk, 'RS256', { extractable: true })) as CryptoKey;
  const { d: _d, p: _p, q: _q, dp: _dp, dq: _dq, qi: _qi, ...pub } = privateJwk;
  const publicKey = (await importJWK(pub, 'RS256', { extractable: true })) as CryptoKey;
  return { publicKey, privateKey };
}
