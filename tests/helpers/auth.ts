import { hrisRelationships, noRelationships, type RelationshipResolver } from '@hr/authorization';
import { createHRISProvider, type HRISProvider } from '@hr/hris';
import { createAIProvider } from '@hr/ai-providers';
import { KnowledgeService, LocalFixtureKnowledgeSource } from '@hr/knowledge';
import { LeaveService } from '@hr/leave';
import { OnboardingService } from '@hr/onboarding';
import { MemoryOnboardingStore } from './memory-onboarding';
import { MemoryIdempotencyStore, MemoryWorkflowStore } from './memory-stores';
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

/** The test date the Mock HRIS seed is written against. */
export const MOCK_NOW = new Date('2026-12-16T10:00:00Z');

export interface AuthFixture {
  readonly issuer: SyntheticIssuer;
  readonly verifier: TokenVerifier;
  readonly identity: IdentityMapper;
  readonly audit: MemoryAuditStore;
  readonly relationships: RelationshipResolver;
  readonly leave: { readonly service: LeaveService; readonly idempotency: MemoryIdempotencyStore };
  readonly workflow: MemoryWorkflowStore;
  readonly knowledge: KnowledgeService;
  readonly onboarding: OnboardingService;
  readonly onboardingStore: MemoryOnboardingStore;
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
    ...leaveDeps(createHRISProvider('mock', { now: () => MOCK_NOW })),
  };
}

/** Leave service over the given HRIS with in-memory workflow and idempotency stores. */
export function leaveDeps(hris: HRISProvider, now: () => Date = () => MOCK_NOW) {
  const workflow = new MemoryWorkflowStore();
  const onboardingStore = new MemoryOnboardingStore();
  return {
    workflow,
    leave: {
      service: new LeaveService({
        hris,
        store: workflow,
        now,
        timeZone: 'Asia/Jerusalem',
        draftTtlMinutes: 30,
      }),
      idempotency: new MemoryIdempotencyStore(),
    },
    knowledge: new KnowledgeService({
      source: new LocalFixtureKnowledgeSource(),
      ai: createAIProvider('mock'),
      now,
      timeZone: 'Asia/Jerusalem',
    }),
    onboardingStore,
    onboarding: new OnboardingService({
      hris,
      store: onboardingStore,
      now,
      timeZone: 'Asia/Jerusalem',
    }),
  };
}

/** Auth fixture wired to a fresh Mock HRIS: real identity mapping and reporting lines. */
export async function hrisAuthFixture(
  hris: HRISProvider = createHRISProvider('mock', { now: () => MOCK_NOW }),
): Promise<AuthFixture & { readonly hris: HRISProvider }> {
  const base = await authFixture();
  return {
    ...base,
    ...leaveDeps(hris),
    hris,
    identity: createHrisIdentityMapper(hris),
    relationships: hrisRelationships(hris),
  };
}
