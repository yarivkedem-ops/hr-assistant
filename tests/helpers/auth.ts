import { noRelationships, type RelationshipResolver } from '@hr/authorization';
import { createTokenVerifier, type TokenVerifier } from '@hr/identity';
import { createSyntheticIssuer, type SyntheticIssuer } from '@hr/identity/testing';
import { MemoryAuditStore } from './memory-audit';
import { TEST_AUDIENCE, TEST_TENANT_ID } from './test-config';

export const TEST_SCOPE = 'access_as_user';

export interface AuthFixture {
  readonly issuer: SyntheticIssuer;
  readonly verifier: TokenVerifier;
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
    audit: new MemoryAuditStore(),
    relationships,
  };
}
