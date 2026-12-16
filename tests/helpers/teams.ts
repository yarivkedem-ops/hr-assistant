import { demoHrScopes, hrisRelationships, noHrScopes } from '@hr/authorization';
import { createAIProvider, type AIProvider } from '@hr/ai-providers';
import { createHRISProvider, type HRISProvider } from '@hr/hris';
import { createHrisIdentityMapper, createTokenVerifier } from '@hr/identity';
import { createSyntheticIssuer, SYNTHETIC_OIDS, type SyntheticIssuer } from '@hr/identity/testing';
import { KnowledgeService, LocalFixtureKnowledgeSource } from '@hr/knowledge';
import { LeaveService } from '@hr/leave';
import { OnboardingService } from '@hr/onboarding';
import { MemoryOnboardingStore } from './memory-onboarding';
import { OutboxDispatcher, RecordingNotificationSink } from '@hr/notifications';
import { Orchestrator } from '@hr/orchestrator';
import { TeamsBot, TeamsEmulator } from '@hr/teams-app';
import { MOCK_NOW, TEST_SCOPE } from './auth';
import { MemoryAuditStore } from './memory-audit';
import { MemoryIdempotencyStore, MemoryWorkflowStore } from './memory-stores';
import { TEST_AUDIENCE, TEST_TENANT_ID } from './test-config';

/** Fictional people of the Mock HRIS, by first name, with their app roles. */
export const PERSONAS: Readonly<
  Record<string, { oid: string; roles?: string[]; extra?: Record<string, unknown> }>
> = {
  noa: { oid: SYNTHETIC_OIDS.employee }, // E-1011, Operations
  daniel: { oid: 'a0000000-0000-4000-8000-000000001012' }, // E-1012, Operations
  lior: { oid: 'a0000000-0000-4000-8000-000000001015' }, // E-1015, Shift Supervisor, Operations
  eitan: { oid: SYNTHETIC_OIDS.manager }, // E-1002, head of Operations (Manager)
  ronit: { oid: 'a0000000-0000-4000-8000-000000001001' }, // E-1001, chief executive
  maya: { oid: SYNTHETIC_OIDS.hr, roles: ['HR'] }, // E-1031, HR
  ben: { oid: SYNTHETIC_OIDS.itAdmin, roles: ['ITAdmin'] }, // E-1041
  hila: { oid: SYNTHETIC_OIDS.auditor, roles: ['Auditor'] }, // E-1022
  asaf: { oid: SYNTHETIC_OIDS.terminated }, // E-1052, terminated
  guest: { oid: SYNTHETIC_OIDS.guest, extra: { acct: 1 } },
};

export interface TeamsHarness {
  readonly bot: TeamsBot;
  readonly hris: HRISProvider;
  readonly issuer: SyntheticIssuer;
  readonly audit: MemoryAuditStore;
  readonly workflow: MemoryWorkflowStore;
  readonly onboardingStore: MemoryOnboardingStore;
  readonly sink: RecordingNotificationSink;
  readonly tokenFor: (persona: string) => Promise<string>;
  emulator(persona?: string, locale?: 'he-IL' | 'en-US'): TeamsEmulator;
  /** Runs the outbox dispatcher once into the recording sink. */
  dispatch(): Promise<number>;
}

export async function teamsHarness(
  options: {
    now?: () => Date;
    hris?: HRISProvider;
    ai?: AIProvider;
    hrScopes?: string[];
    actionIds?: () => string;
  } = {},
): Promise<TeamsHarness> {
  const now = options.now ?? (() => MOCK_NOW);
  const hris = options.hris ?? createHRISProvider('mock', { now });
  const issuer = await createSyntheticIssuer({
    tenantId: TEST_TENANT_ID,
    audience: TEST_AUDIENCE,
    scope: TEST_SCOPE,
  });
  const audit = new MemoryAuditStore();
  const workflow = new MemoryWorkflowStore();
  const onboardingStore = new MemoryOnboardingStore();
  const sink = new RecordingNotificationSink();
  const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };
  const relationships = hrisRelationships(hris);
  const bot = new TeamsBot({
    verifier: createTokenVerifier({
      tenantId: TEST_TENANT_ID,
      audience: TEST_AUDIENCE,
      requiredScope: TEST_SCOPE,
      clockSkewSeconds: 120,
      keys: issuer.keys,
    }),
    identity: createHrisIdentityMapper(hris),
    hrScopes: options.hrScopes === undefined ? noHrScopes : demoHrScopes(options.hrScopes),
    audit,
    relationships,
    leave: new LeaveService({
      hris,
      store: workflow,
      now,
      timeZone: 'Asia/Jerusalem',
      draftTtlMinutes: 30,
    }),
    knowledge: new KnowledgeService({
      source: new LocalFixtureKnowledgeSource(),
      ai: options.ai ?? createAIProvider('mock'),
      now,
      timeZone: 'Asia/Jerusalem',
    }),
    onboarding: new OnboardingService({
      hris,
      store: onboardingStore,
      now,
      timeZone: 'Asia/Jerusalem',
    }),
    idempotency: new MemoryIdempotencyStore(),
    orchestrator: new Orchestrator(options.ai ?? createAIProvider('mock')),
    log: quiet,
    now,
    timeZone: 'Asia/Jerusalem',
    ...(options.actionIds === undefined ? {} : { newActionId: options.actionIds }),
  });
  const tokenFor = async (persona: string): Promise<string> => {
    const p = PERSONAS[persona];
    if (p === undefined) throw new Error(`unknown persona ${persona}`);
    return issuer.mint({
      oid: p.oid,
      ...(p.roles === undefined ? {} : { roles: p.roles }),
      ...p.extra,
    });
  };
  const dispatcher = new OutboxDispatcher({ store: workflow, sink, log: quiet, pollMs: 1_000 });
  return {
    bot,
    hris,
    issuer,
    audit,
    workflow,
    onboardingStore,
    sink,
    tokenFor,
    emulator: (persona = 'noa', locale = 'en-US') =>
      new TeamsEmulator(bot, tokenFor, persona, locale),
    dispatch: () => dispatcher.runOnce(),
  };
}
