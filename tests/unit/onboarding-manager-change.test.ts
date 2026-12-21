import { describe, expect, it } from 'vitest';
import {
  createHRISProvider,
  type EmployeeId,
  type HRISProvider,
  type HrisResult,
  type ManagerRelation,
} from '@hr/hris';
import { SYNTHETIC_OIDS } from '@hr/identity/testing';
import { OnboardingService } from '@hr/onboarding';
import { MOCK_NOW } from '../helpers/auth';
import { MemoryOnboardingStore } from '../helpers/memory-onboarding';

const LIOR = 'E-1015' as EmployeeId; // manager at opening: E-1002
const hrActor = {
  kind: 'user' as const,
  oid: SYNTHETIC_OIDS.hr,
  tenantId: 't',
  roles: ['Employee', 'HR'] as ('Employee' | 'HR')[],
  scopes: [],
  employeeId: null,
  employeeLink: 'not_checked' as const,
  hrScopes: ['dept-ops'],
};
const allow = () => Promise.resolve('hrScope' as const);

/** The mock HRIS, with Lior's manager switchable after the case is opened. */
function setup() {
  const base = createHRISProvider('mock', { now: () => MOCK_NOW });
  const state: { manager: EmployeeId | null | 'unavailable' | 'real' } = { manager: 'real' };
  const hris = new Proxy(base, {
    get(target, prop, receiver) {
      if (prop === 'getManager')
        return (id: EmployeeId, ctx: Parameters<HRISProvider['getManager']>[1]) => {
          if (id !== LIOR || state.manager === 'real') return target.getManager(id, ctx);
          if (state.manager === 'unavailable')
            return Promise.resolve<HrisResult<ManagerRelation | null>>({
              ok: false,
              error: 'unavailable',
              retryable: true,
            });
          return Promise.resolve<HrisResult<ManagerRelation | null>>({
            ok: true,
            isMock: true,
            data:
              state.manager === null
                ? null
                : ({ employeeId: LIOR, managerId: state.manager } as ManagerRelation),
          });
        };
      const value: unknown = Reflect.get(target, prop, receiver);
      return typeof value === 'function'
        ? (value as (...a: unknown[]) => unknown).bind(target)
        : value;
    },
  });
  const store = new MemoryOnboardingStore();
  const service = new OnboardingService({
    hris,
    store,
    now: () => MOCK_NOW,
    timeZone: 'Asia/Jerusalem',
  });
  return { service, store, state };
}

const managerEvents = (store: MemoryOnboardingStore) =>
  store.events
    .filter((e) => e.eventType === 'onboarding.task_due_soon')
    .map((e) =>
      e.recipient.kind === 'employee' ? e.recipient.employeeId : `hr:${e.recipient.scope}`,
    );

async function openForLior(service: OnboardingService, store: MemoryOnboardingStore) {
  // Start 12-20: first_week_plan (manager) is due 12-17, within the 2-day reminder window.
  const c = await service.openCase(hrActor, { employeeId: LIOR, startDate: '2026-12-20' }, allow);
  store.events.length = 0;
  return c;
}

describe('onboarding follows the current manager', () => {
  it('a manager change after opening: the reminder goes to the new manager, and the task follows', async () => {
    const { service, store, state } = setup();
    const c = await openForLior(service, store);
    state.manager = 'E-1003' as EmployeeId;
    await service.runReminders();
    expect(managerEvents(store)).toContain('E-1003');
    expect(managerEvents(store)).not.toContain('E-1002');
    const managerTasks = [...store.tasks.values()].filter(
      (t) => t.caseId === c.caseId && t.ownerKind === 'manager',
    );
    expect(managerTasks.length).toBeGreaterThan(0);
    for (const t of managerTasks) expect(t.ownerEmployeeId).toBe('E-1003');
  });

  it('no manager any more: the reminder goes to the HR queue', async () => {
    const { service, store, state } = setup();
    await openForLior(service, store);
    state.manager = null;
    await service.runReminders();
    expect(managerEvents(store)).not.toContain('E-1002');
    expect(managerEvents(store).filter((r) => r === 'hr:dept-ops').length).toBeGreaterThan(0);
  });

  it('HRIS unavailable: manager tasks wait for the next scan, the others are sent now', async () => {
    const { service, store, state } = setup();
    await openForLior(service, store);
    state.manager = 'unavailable';
    const first = await service.runReminders();
    expect(managerEvents(store)).not.toContain('E-1002');
    state.manager = 'E-1003' as EmployeeId;
    const second = await service.runReminders();
    expect(second.reminded).toBeGreaterThan(0);
    expect(managerEvents(store)).toContain('E-1003');
    expect(first.reminded + second.reminded).toBe(2);
  });

  it('cancelling a case tells the current manager, not the one at opening', async () => {
    const { service, store, state } = setup();
    const c = await openForLior(service, store);
    state.manager = 'E-1003' as EmployeeId;
    await service.cancelCase(hrActor, c.caseId, { reason: 'hire_withdrawn' }, allow);
    expect(
      store.events.map((e) => (e.recipient.kind === 'employee' ? e.recipient.employeeId : '')),
    ).toEqual(['E-1015', 'E-1003']);
  });
});
