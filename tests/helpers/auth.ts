import { hrisRelationships, noRelationships, type RelationshipResolver } from '@hr/authorization';
import { createHRISProvider, type HRISProvider } from '@hr/hris';
import {
  createHrisIdentityMapper,
  createTokenVerifier,
  noIdentityLink,
  type IdentityMapper,
  type TokenVerifier,
} from '@hr/identity';
import { createSyntheticIssuer, type SyntheticIssuer } from '@hr/identity/testing';
import { MemoryAuditStore } from './memory-audit';
import { TEST_AUDIENCE, TEST_TENANT_ID } from './test-config';

export const TEST_SCOPE = 'access_as_user';

export interface AuthFixture {
  readonly issuer: SyntheticIssuer;
  readonly verifier: TokenVerifier;
  readonly identity: IdentityMapper;
  readonly audit: MemoryAuditStore;
  readonly relationships: RelationshipResolver;
}

let shared: SyntheticIssuer | undefined;

/** Synthetic tenant, issuer and verifier. The RSA key is generated once per test file. */
export async function authFixture(
  relationships: RelationshipResolver = noRelationships,
): Promise<AuthFixture> {
  shared ??= await createSyntheticIssuer({
    tenantId: TEST_TENANT_ID,
    audience: TEST_AUDIENCE,
    scope: TEST_SCOPE,
  });
  return {
    issuer: shared,
    verifier: createTokenVerifier({
      tenantId: TEST_TENANT_ID,
      audience: TEST_AUDIENCE,
      requiredScope: TEST_SCOPE,
      clockSkewSeconds: 120,
      keys: shared.keys,
    }),
    identity: noIdentityLink,
    audit: new MemoryAuditStore(),
    relationships,
  };
}

/** The test date the Mock HRIS seed is written against. */
export const MOCK_NOW = new Date('2026-12-16T10:00:00Z');

/** Auth fixture wired to a fresh Mock HRIS: real identity mapping and reporting lines. */
export async function hrisAuthFixture(
  hris: HRISProvider = createHRISProvider('mock', { now: () => MOCK_NOW }),
): Promise<AuthFixture & { readonly hris: HRISProvider }> {
  const base = await authFixture();
  return {
    ...base,
    hris,
    identity: createHrisIdentityMapper(hris),
    relationships: hrisRelationships(hris),
  };
}
