import { generateKeyPair, SignJWT } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  createTokenVerifier,
  entraKeySource,
  localKeySource,
  localKeySourceFromFile,
  parseBearer,
  rolesFromClaim,
  type TokenVerifier,
} from '@hr/identity';
import { createSyntheticIssuer, SYNTHETIC_OIDS, type SyntheticIssuer } from '@hr/identity/testing';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TEST_AUDIENCE, TEST_TENANT_ID } from '../helpers/test-config';

const OTHER_TENANT = '00000000-0000-4000-8000-00000000b002';
const SCOPE = 'access_as_user';
const NOW = new Date('2026-12-16T12:00:00Z');

let issuer: SyntheticIssuer;
let verifier: TokenVerifier;

beforeAll(async () => {
  issuer = await createSyntheticIssuer({
    tenantId: TEST_TENANT_ID,
    audience: TEST_AUDIENCE,
    scope: SCOPE,
    now: () => NOW,
  });
  verifier = createTokenVerifier({
    tenantId: TEST_TENANT_ID,
    audience: TEST_AUDIENCE,
    requiredScope: SCOPE,
    clockSkewSeconds: 120,
    keys: issuer.keys,
    now: () => NOW,
  });
});

const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64url');

describe('parseBearer', () => {
  it.each([
    [undefined, 'missing'],
    ['', 'missing'],
    ['Basic dXNlcjpwYXNz', 'malformed'],
    ['Bearer', 'malformed'],
    ['Bearer a.b', 'malformed'],
    ['Bearer a.b.c d.e.f', 'malformed'],
    ['Bearer a.b.c\n', 'malformed'],
    ['Bearer a.b.$', 'malformed'],
    [`Bearer ${'a'.repeat(9000)}.b.c`, 'malformed'],
    [['Bearer a.b.c', 'Bearer d.e.f'], 'malformed'],
  ])('%j → %s', (header, kind) => {
    expect(parseBearer(header).kind).toBe(kind);
  });

  it('accepts a single compact JWS, case-insensitive scheme', () => {
    expect(parseBearer('bearer aa.bb.cc')).toEqual({ kind: 'token', token: 'aa.bb.cc' });
  });
});

describe('rolesFromClaim', () => {
  it('grants Employee to everyone and only known assignable roles', () => {
    expect(rolesFromClaim(undefined)).toEqual(['Employee']);
    expect(rolesFromClaim('HR')).toEqual(['Employee']);
    expect(rolesFromClaim(['Auditor', 'HR', 'HR', 'GlobalAdmin', 7])).toEqual([
      'Employee',
      'Auditor',
      'HR',
    ]);
  });

  it('never accepts Manager from the token (it is derived from the HRIS)', () => {
    expect(rolesFromClaim(['Manager', 'Employee'])).toEqual(['Employee']);
  });
});

describe('token verification — accepted', () => {
  it('accepts an internal member token and builds a fresh actor', async () => {
    const res = await verifier.verify(await issuer.mint({ roles: ['HR'] }));
    expect(res).toEqual({
      ok: true,
      actor: {
        kind: 'user',
        oid: SYNTHETIC_OIDS.employee,
        tenantId: TEST_TENANT_ID,
        roles: ['Employee', 'HR'],
        scopes: [SCOPE],
        employeeId: null,
        employeeLink: 'not_checked',
        hrScopes: [],
      },
    });
    if (res.ok) expect(Object.isFrozen(res.actor)).toBe(true);
  });

  it('accepts members with acct=0 or a same-tenant idp claim', async () => {
    for (const extra of [
      { acct: 0 },
      { idp: `https://sts.windows.net/${TEST_TENANT_ID}/` },
      { idp: `https://login.microsoftonline.com/${TEST_TENANT_ID}/v2.0` },
    ]) {
      expect((await verifier.verify(await issuer.mint(extra))).ok).toBe(true);
    }
  });

  it('tolerates clock skew within the configured bound', async () => {
    const token = await issuer.mint({}, { expiresIn: -60, notBefore: -3600, issuedAt: -3600 });
    expect((await verifier.verify(token)).ok).toBe(true);
    const early = await issuer.mint({}, { notBefore: 60 });
    expect((await verifier.verify(early)).ok).toBe(true);
  });

  it('accepts the scope among several delegated scopes', async () => {
    expect((await verifier.verify(await issuer.mint({ scp: `User.Read ${SCOPE}` }))).ok).toBe(true);
  });
});

describe('token verification — rejected (negative cases)', () => {
  const cases: [string, () => Promise<string>, string, number][] = [
    [
      'wrong tenant (other issuer)',
      () => issuer.mint({ iss: `https://login.microsoftonline.com/${OTHER_TENANT}/v2.0` }),
      'wrong_issuer',
      401,
    ],
    ['wrong tenant (tid only)', () => issuer.mint({ tid: OTHER_TENANT }), 'wrong_tenant', 401],
    [
      'v1 issuer',
      () => issuer.mint({ iss: `https://sts.windows.net/${TEST_TENANT_ID}/` }),
      'wrong_issuer',
      401,
    ],
    ['v1 token version', () => issuer.mint({ ver: '1.0' }), 'wrong_version', 401],
    ['wrong audience', () => issuer.mint({ aud: 'api://another-app' }), 'wrong_audience', 401],
    ['expired beyond skew', () => issuer.mint({}, { expiresIn: -121 }), 'expired', 401],
    ['not yet valid beyond skew', () => issuer.mint({}, { notBefore: 121 }), 'not_yet_valid', 401],
    [
      'issued too long ago',
      () => issuer.mint({}, { issuedAt: -25 * 3600, notBefore: -25 * 3600, expiresIn: 3600 }),
      'expired',
      401,
    ],
    [
      'forged with an untrusted key',
      () => issuer.mint({}, { untrustedKey: true }),
      'bad_signature',
      401,
    ],
    ['unknown key ID', () => issuer.mint({}, { kid: 'unknown-kid' }), 'bad_signature', 401],
    ['missing oid', () => issuer.mint({ oid: undefined }), 'missing_claims', 401],
    ['non-GUID oid', () => issuer.mint({ oid: 'someone@example.test' }), 'missing_claims', 401],
    ['missing tid', () => issuer.mint({ tid: undefined }), 'missing_claims', 401],
    ['missing exp', () => issuer.mint({ exp: undefined }), 'missing_claims', 401],
    [
      'guest (acct=1)',
      () => issuer.mint({ acct: 1, oid: SYNTHETIC_OIDS.guest }),
      'guest_account',
      403,
    ],
    [
      'guest from another Entra tenant (idp)',
      () => issuer.mint({ idp: `https://sts.windows.net/${OTHER_TENANT}/` }),
      'external_identity_provider',
      403,
    ],
    [
      'consumer account (idp)',
      () => issuer.mint({ idp: 'live.com' }),
      'external_identity_provider',
      403,
    ],
    ['missing scope', () => issuer.mint({ scp: 'User.Read' }), 'missing_scope', 403],
    ['no scp, no roles', () => issuer.mint({ scp: undefined }), 'missing_scope', 403],
    [
      'app-only token (roles, no scp)',
      () => issuer.mint({ scp: undefined, roles: ['HR'] }),
      'app_only_token',
      403,
    ],
    ['app-only token (idtyp=app)', () => issuer.mint({ idtyp: 'app' }), 'app_only_token', 403],
  ];

  it.each(cases)('%s → %s', async (_name, make, reason, status) => {
    const res = await verifier.verify(await make());
    expect(res).toMatchObject({ ok: false, reason, status });
  });

  it('only reports the subject oid once the signature and issuer were verified', async () => {
    const guest = await verifier.verify(await issuer.mint({ acct: 1, oid: SYNTHETIC_OIDS.guest }));
    expect(guest).toMatchObject({ subjectOid: SYNTHETIC_OIDS.guest });
    const forged = await verifier.verify(await issuer.mint({}, { untrustedKey: true }));
    expect(forged).toMatchObject({ subjectOid: null });
  });

  it('rejects a tampered payload (role escalation after signing)', async () => {
    const [h, , s] = (await issuer.mint()).split('.');
    const escalated = b64({
      iss: `https://login.microsoftonline.com/${TEST_TENANT_ID}/v2.0`,
      aud: TEST_AUDIENCE,
      tid: TEST_TENANT_ID,
      oid: SYNTHETIC_OIDS.employee,
      ver: '2.0',
      scp: SCOPE,
      roles: ['HRAdmin'],
      iat: NOW.getTime() / 1000 - 60,
      nbf: NOW.getTime() / 1000 - 60,
      exp: NOW.getTime() / 1000 + 3600,
    });
    expect(await verifier.verify(`${h}.${escalated}.${s}`)).toMatchObject({
      ok: false,
      reason: 'bad_signature',
    });
  });

  it('rejects alg=none', async () => {
    const [, p] = (await issuer.mint()).split('.');
    const res = await verifier.verify(`${b64({ alg: 'none', typ: 'JWT' })}.${p}.`);
    expect(res).toMatchObject({ ok: false, status: 401 });
  });

  it('rejects HMAC algorithm confusion (HS256)', async () => {
    const token = await new SignJWT({ tid: TEST_TENANT_ID, oid: SYNTHETIC_OIDS.employee })
      .setProtectedHeader({ alg: 'HS256', kid: 'synthetic-test-key-1' })
      .sign(new TextEncoder().encode('x'.repeat(32)));
    expect(await verifier.verify(token)).toMatchObject({
      ok: false,
      reason: 'unsupported_algorithm',
    });
  });

  it('rejects RS512 even when signed by a trusted-looking key', async () => {
    const { privateKey } = await generateKeyPair('RS512');
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: 'RS512', kid: 'synthetic-test-key-1' })
      .sign(privateKey);
    expect(await verifier.verify(token)).toMatchObject({ reason: 'unsupported_algorithm' });
  });

  it.each(['not-a-token', 'a.b.c'])('rejects garbage %j as malformed', async (token) => {
    expect(await verifier.verify(token)).toMatchObject({ ok: false, reason: 'malformed' });
  });

  it('rejects an unparseable payload with a 401 (signature is checked first)', async () => {
    expect(await verifier.verify(`${b64({ alg: 'RS256' })}.%%%.sig`)).toMatchObject({
      ok: false,
      status: 401,
    });
  });
});

describe('key sources', () => {
  it('reports unreachable keys as 503, not as a bad token', async () => {
    const down = createTokenVerifier({
      tenantId: TEST_TENANT_ID,
      audience: TEST_AUDIENCE,
      requiredScope: SCOPE,
      clockSkewSeconds: 0,
      keys: () => Promise.reject(new TypeError('fetch failed')),
      now: () => NOW,
    });
    expect(await down.verify(await issuer.mint())).toEqual({
      ok: false,
      reason: 'key_source_unavailable',
      status: 503,
      subjectOid: null,
    });
  });

  it('refuses a local key set that contains private key material', async () => {
    const priv = await issuer.exportPrivateJwk();
    expect(() => localKeySource({ keys: [priv] })).toThrow(/public keys only/);
  });

  it('loads a public JWKS file and refuses unreadable or non-JWKS files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jwks-'));
    const good = join(dir, 'jwks.json');
    writeFileSync(good, JSON.stringify(issuer.jwks));
    expect(typeof localKeySourceFromFile(good)).toBe('function');
    const bad = join(dir, 'bad.json');
    writeFileSync(bad, '{"not":"a jwks"}');
    expect(() => localKeySourceFromFile(bad)).toThrow(/not a JSON Web Key Set/);
    expect(() => localKeySourceFromFile(join(dir, 'missing.json'))).toThrow(/could not be read/);
  });

  it('derives the Entra key URL from a GUID tenant only', () => {
    expect(typeof entraKeySource(TEST_TENANT_ID)).toBe('function');
    expect(() => entraKeySource('evil.example/x')).toThrow(/GUID/);
    expect(() =>
      createTokenVerifier({
        tenantId: 'common',
        audience: TEST_AUDIENCE,
        requiredScope: SCOPE,
        clockSkewSeconds: 0,
        keys: issuer.keys,
      }),
    ).toThrow(/GUID/);
  });

  it('re-imports an exported signing key (dev-token script round-trip)', async () => {
    const again = await createSyntheticIssuer(
      { tenantId: TEST_TENANT_ID, audience: TEST_AUDIENCE, scope: SCOPE, now: () => NOW },
      await issuer.exportPrivateJwk(),
    );
    expect((await verifier.verify(await again.mint())).ok).toBe(true);
  });
});
