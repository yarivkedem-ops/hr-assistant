import { readFileSync } from 'node:fs';
import {
  createLocalJWKSet,
  createRemoteJWKSet,
  errors,
  jwtVerify,
  type JSONWebKeySet,
  type JWTPayload,
  type JWTVerifyGetKey,
} from 'jose';
import { rolesFromClaim, type AuthenticatedActor } from './actor';

/**
 * Why a token was refused. Logged and audited server-side; never sent to the client
 * (the client only sees 401/403/503 and a generic problem title).
 */
export type TokenRejectReason =
  | 'malformed'
  | 'unsupported_algorithm'
  | 'bad_signature'
  | 'expired'
  | 'not_yet_valid'
  | 'wrong_issuer'
  | 'wrong_audience'
  | 'wrong_tenant'
  | 'wrong_version'
  | 'missing_claims'
  | 'app_only_token'
  | 'guest_account'
  | 'external_identity_provider'
  | 'missing_scope'
  | 'key_source_unavailable';

export type TokenVerification =
  | { readonly ok: true; readonly actor: AuthenticatedActor }
  | {
      readonly ok: false;
      readonly reason: TokenRejectReason;
      /** 401: not a valid token for this API. 403: valid but not allowed. 503: keys unreachable. */
      readonly status: 401 | 403 | 503;
      /** The verified `oid`, only when the signature and issuer were valid; otherwise null. */
      readonly subjectOid: string | null;
    };

export interface TokenVerifier {
  verify(token: string): Promise<TokenVerification>;
}

export interface TokenVerifierOptions {
  readonly tenantId: string;
  readonly audience: string;
  readonly requiredScope: string;
  readonly clockSkewSeconds: number;
  /** Signing keys. Use {@link entraKeySource} in deployed environments. */
  readonly keys: JWTVerifyGetKey;
  /** Test hook for deterministic expiry checks. */
  readonly now?: () => Date;
}

/** Only RSA-SHA256, which Entra uses. `none`, HMAC and everything else are refused. */
export const ALLOWED_ALGORITHMS = ['RS256'] as const;
/** Upper bound on token age, as a guard against tokens with a far-future `exp`. */
export const MAX_TOKEN_AGE_SECONDS = 24 * 60 * 60;

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const entraIssuer = (tenantId: string): string =>
  `https://login.microsoftonline.com/${tenantId}/v2.0`;

/**
 * The tenant's Entra signing keys. The URL is derived from the tenant ID, never configured,
 * so a configuration change cannot point validation at an attacker's key set.
 */
export function entraKeySource(tenantId: string): JWTVerifyGetKey {
  if (!GUID.test(tenantId)) throw new Error('tenantId must be a GUID');
  return createRemoteJWKSet(
    new URL(`https://login.microsoftonline.com/${tenantId}/discovery/v2.0/keys`),
    { timeoutDuration: 5_000, cooldownDuration: 30_000, cacheMaxAge: 10 * 60_000 },
  );
}

/** A local key set (synthetic tokens in tests and local development only). */
export function localKeySource(jwks: JSONWebKeySet): JWTVerifyGetKey {
  if (jwks.keys.some((k) => 'd' in k || 'k' in k)) {
    throw new Error('The verification key set must contain public keys only');
  }
  return createLocalJWKSet(jwks);
}

export function localKeySourceFromFile(path: string): JWTVerifyGetKey {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new Error('AUTH_JWKS_FILE could not be read as JSON');
  }
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !Array.isArray((parsed as { keys?: unknown }).keys)
  ) {
    throw new Error('AUTH_JWKS_FILE is not a JSON Web Key Set');
  }
  return localKeySource(parsed as JSONWebKeySet);
}

/** Marks a failure to obtain keys (network, timeout), as opposed to a bad token. */
class KeySourceUnavailable extends Error {}

function guardKeySource(keys: JWTVerifyGetKey): JWTVerifyGetKey {
  return async (header, token) => {
    try {
      return await keys(header, token);
    } catch (err) {
      // Failures caused by the token itself (unknown kid, unsupported alg) stay token errors;
      // everything else (network, timeout, bad HTTP response, bad key set) is unavailability.
      if (
        err instanceof errors.JWKSNoMatchingKey ||
        err instanceof errors.JWKSMultipleMatchingKeys ||
        err instanceof errors.JOSENotSupported ||
        err instanceof errors.JOSEAlgNotAllowed
      )
        throw err;
      throw new KeySourceUnavailable('signing keys unavailable', { cause: err });
    }
  };
}

function reasonForError(err: unknown): TokenRejectReason {
  if (err instanceof KeySourceUnavailable) return 'key_source_unavailable';
  if (err instanceof errors.JWTExpired) return 'expired';
  if (err instanceof errors.JWTClaimValidationFailed) {
    if (err.reason === 'missing') return 'missing_claims';
    switch (err.claim) {
      case 'iss':
        return 'wrong_issuer';
      case 'aud':
        return 'wrong_audience';
      case 'nbf':
        return 'not_yet_valid';
      default:
        return 'malformed';
    }
  }
  if (err instanceof errors.JOSEAlgNotAllowed || err instanceof errors.JOSENotSupported)
    return 'unsupported_algorithm';
  if (
    err instanceof errors.JWSSignatureVerificationFailed ||
    err instanceof errors.JWKSNoMatchingKey ||
    err instanceof errors.JWKSMultipleMatchingKeys
  )
    return 'bad_signature';
  return 'malformed';
}

const statusFor = (reason: TokenRejectReason): 401 | 403 | 503 => {
  switch (reason) {
    case 'key_source_unavailable':
      return 503;
    case 'app_only_token':
    case 'guest_account':
    case 'external_identity_provider':
    case 'missing_scope':
      return 403;
    default:
      return 401;
  }
};

/**
 * Validates Entra ID v2 access tokens for a single tenant (ADR-007): signature via JWKS
 * (RS256 only), `iss`, `tid`, `aud`, `ver`, `exp`/`nbf` with bounded clock skew, the
 * required delegated scope, and blocks guests, external identities and app-only tokens.
 */
export function createTokenVerifier(options: TokenVerifierOptions): TokenVerifier {
  const tenantId = options.tenantId.toLowerCase();
  if (!GUID.test(tenantId)) throw new Error('tenantId must be a GUID');
  const issuer = entraIssuer(tenantId);
  const sameTenantIdps = new Set([issuer, `https://sts.windows.net/${tenantId}/`]);
  const keys = guardKeySource(options.keys);
  const now = options.now ?? (() => new Date());

  const reject = (reason: TokenRejectReason, subjectOid: string | null): TokenVerification => ({
    ok: false,
    reason,
    status: statusFor(reason),
    subjectOid,
  });

  return {
    async verify(token: string): Promise<TokenVerification> {
      let payload: JWTPayload;
      try {
        ({ payload } = await jwtVerify(token, keys, {
          algorithms: [...ALLOWED_ALGORITHMS],
          issuer,
          audience: options.audience,
          clockTolerance: options.clockSkewSeconds,
          currentDate: now(),
          maxTokenAge: MAX_TOKEN_AGE_SECONDS,
          requiredClaims: ['exp', 'nbf', 'iat', 'tid', 'oid', 'ver'],
        }));
      } catch (err) {
        return reject(reasonForError(err), null);
      }

      const claims = payload as Record<string, unknown>;
      const oid = typeof claims['oid'] === 'string' ? claims['oid'].toLowerCase() : '';
      if (!GUID.test(oid)) return reject('missing_claims', null);

      if (claims['ver'] !== '2.0') return reject('wrong_version', null);
      const tid = typeof claims['tid'] === 'string' ? claims['tid'].toLowerCase() : '';
      if (tid !== tenantId) return reject('wrong_tenant', null);

      // App-only (client credentials) tokens carry `roles` but no `scp`; this API serves people.
      const scp = claims['scp'];
      if (claims['idtyp'] === 'app' || (scp === undefined && claims['roles'] !== undefined)) {
        return reject('app_only_token', oid);
      }

      // Guests: `acct` = 1 (optional claim), or an identity provider other than this tenant.
      if (claims['acct'] === 1 || claims['acct'] === '1') return reject('guest_account', oid);
      const idp = claims['idp'];
      if (idp !== undefined && (typeof idp !== 'string' || !sameTenantIdps.has(idp))) {
        return reject('external_identity_provider', oid);
      }

      const scopes = typeof scp === 'string' ? scp.split(' ').filter(Boolean) : [];
      if (!scopes.includes(options.requiredScope)) return reject('missing_scope', oid);

      return {
        ok: true,
        actor: Object.freeze({
          kind: 'user',
          oid,
          tenantId,
          roles: Object.freeze(rolesFromClaim(claims['roles'])),
          scopes: Object.freeze(scopes),
          employeeId: null,
          employeeLink: 'not_checked',
          hrScopes: Object.freeze([]),
        }),
      };
    },
  };
}
