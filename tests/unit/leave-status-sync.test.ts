import { describe, expect, it } from 'vitest';
import { createHRISProvider, type EmployeeId, type HRISProvider } from '@hr/hris';
import { LeaveStatusSync, type WatchStatus } from '@hr/leave';
import { MOCK_NOW } from '../helpers/auth';
import { MemoryWorkflowStore } from '../helpers/memory-stores';

const ctx = (key?: string) => ({
  correlationId: 'corr-sync-0001',
  ...(key === undefined ? {} : { idempotencyKey: key }),
});
const DANIEL = 'E-1012' as EmployeeId;
const EITAN = 'E-1002' as EmployeeId;

function setup(options: { hris?: HRISProvider; now?: Date; maxAgeDays?: number } = {}): {
  hris: HRISProvider;
  store: MemoryWorkflowStore;
  sync: LeaveStatusSync;
} {
  const hris = options.hris ?? createHRISProvider('mock', { now: () => MOCK_NOW });
  const store = new MemoryWorkflowStore();
  const sync = new LeaveStatusSync({
    hris,
    store,
    now: () => options.now ?? MOCK_NOW,
    intervalMs: 60_000,
    ...(options.maxAgeDays === undefined ? {} : { maxAgeDays: options.maxAgeDays }),
  });
  return { hris, store, sync };
}

async function follow(
  store: MemoryWorkflowStore,
  leaveRequestId: string,
  employeeId: EmployeeId,
  status: WatchStatus,
): Promise<void> {
  await store.transaction((tx) => tx.watchStatus({ leaveRequestId, employeeId, status }));
}

const eventsOf = (store: MemoryWorkflowStore) =>
  store.events.map((e) => ({
    eventType: e.eventType,
    recipient: e.recipient,
    leaveRequestId: e.leaveRequestId,
  }));

describe('LeaveStatusSync (ADR-012 case 2)', () => {
  it('nothing changed in the HRIS → no notification, and the request is checked again later', async () => {
    const { store, sync } = setup();
    await follow(store, 'LR-0003', DANIEL, 'pending_approval');
    expect(await sync.run()).toEqual({ checked: 1, changed: 0, closed: 0, failed: 0 });
    expect(store.events).toEqual([]);
    // Leased: not due again until the interval has passed.
    expect(await sync.run()).toMatchObject({ checked: 0 });
  });

  it('a manager approves in the HRIS → the employee is told once, and the request is no longer followed', async () => {
    const { hris, store, sync } = setup();
    await follow(store, 'LR-0003', DANIEL, 'pending_approval');
    await hris.decideLeaveRequest(
      'LR-0003',
      { decision: 'approve', deciderId: EITAN },
      ctx('k-approve-0001'),
    );
    expect(await sync.run()).toEqual({ checked: 1, changed: 1, closed: 1, failed: 0 });
    expect(eventsOf(store)).toEqual([
      {
        eventType: 'leave.approved',
        recipient: { kind: 'employee', employeeId: DANIEL },
        leaveRequestId: 'LR-0003',
      },
    ]);
    store.makeWatchesDue();
    expect(await sync.run()).toMatchObject({ checked: 0 });
    expect(store.events).toHaveLength(1);
  });

  it('a rejection, then a request for information followed by approval, each notify', async () => {
    const { hris, store, sync } = setup();
    await follow(store, 'LR-0003', DANIEL, 'pending_approval');
    await follow(store, 'LR-0004', 'E-1013' as EmployeeId, 'pending_approval');
    await hris.decideLeaveRequest(
      'LR-0003',
      { decision: 'request_information', deciderId: EITAN, comment: 'Which shift? (demo)' },
      ctx('k-info-0001'),
    );
    await hris.decideLeaveRequest(
      'LR-0004',
      { decision: 'reject', deciderId: EITAN, comment: 'Peak week (demo)' },
      ctx('k-reject-0001'),
    );
    expect(await sync.run()).toMatchObject({ checked: 2, changed: 2, closed: 1 });
    expect(eventsOf(store).map((e) => [e.leaveRequestId, e.eventType])).toEqual([
      ['LR-0003', 'leave.information_requested'],
      ['LR-0004', 'leave.rejected'],
    ]);

    // Still followed while it needs information.
    await hris.decideLeaveRequest(
      'LR-0003',
      { decision: 'approve', deciderId: EITAN },
      ctx('k-approve-0002'),
    );
    store.makeWatchesDue();
    expect(await sync.run()).toMatchObject({ checked: 1, changed: 1, closed: 1 });
    expect(store.events.at(-1)?.eventType).toBe('leave.approved');
  });

  it('a request cancelled in the HRIS → "cancelled in the HR system" for the employee', async () => {
    const { hris, store, sync } = setup();
    await follow(store, 'LR-0003', DANIEL, 'pending_approval');
    await hris.cancelLeaveRequest('LR-0003', { cancelledBy: DANIEL }, ctx('k-cancel-0001'));
    await sync.run();
    expect(eventsOf(store)).toEqual([
      {
        eventType: 'leave.cancelled_in_hris',
        recipient: { kind: 'employee', employeeId: DANIEL },
        leaveRequestId: 'LR-0003',
      },
    ]);
  });

  it('HRIS unavailable → counted as failed, nothing recorded, checked again on a later run', async () => {
    const down = createHRISProvider('mock', {
      now: () => MOCK_NOW,
      faults: { getLeaveRequest: 'unavailable' },
    });
    const { store, sync } = setup({ hris: down });
    await follow(store, 'LR-0003', DANIEL, 'pending_approval');
    expect(await sync.run()).toEqual({ checked: 1, changed: 0, closed: 0, failed: 1 });
    expect(store.events).toEqual([]);
    expect(store.watches.get('LR-0003')).toMatchObject({ closed: false });
  });

  it('a request the HRIS no longer knows is no longer followed, silently', async () => {
    const { store, sync } = setup();
    await follow(store, 'LR-9999', DANIEL, 'pending_approval');
    expect(await sync.run()).toMatchObject({ checked: 1, closed: 1 });
    expect(store.events).toEqual([]);
  });

  it('a request still undecided after maxAgeDays is no longer followed', async () => {
    const { store, sync } = setup({ now: new Date(Date.now() + 2 * 86_400_000), maxAgeDays: 1 });
    await follow(store, 'LR-0003', DANIEL, 'pending_approval');
    expect(await sync.run()).toMatchObject({ checked: 1, changed: 0, closed: 1 });
  });

  it('a change already recorded (by an in-app decision) is not notified again', async () => {
    const { hris, store, sync } = setup();
    await follow(store, 'LR-0003', DANIEL, 'pending_approval');
    await hris.decideLeaveRequest(
      'LR-0003',
      { decision: 'approve', deciderId: EITAN },
      ctx('k-approve-0003'),
    );
    await store.transaction((tx) => tx.recordStatus('LR-0003', 'approved'));
    await sync.run();
    expect(store.events).toEqual([]);
  });

  it('a final status is never followed in the first place', async () => {
    const { store, sync } = setup();
    await follow(store, 'LR-0003', DANIEL, 'approved');
    expect(await sync.run()).toMatchObject({ checked: 0 });
  });
});
