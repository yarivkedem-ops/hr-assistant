import { describe, expect, it } from 'vitest';
import {
  createHRISProvider,
  employeeSchema,
  leaveRequestSchema,
  type EmployeeId,
  type EntraObjectId,
  type HrisCallContext,
  type HrisResult,
} from '@hr/hris';
import { SYNTHETIC_OIDS } from '@hr/identity/testing';
import { EMPLOYEES, MOCK_OIDS } from '../../src/hris/mock/seed';

const NOW = new Date('2026-12-16T10:00:00Z');
const ctx = (idempotencyKey?: string): HrisCallContext => ({
  correlationId: 'corr-mock-0001',
  ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
});
let n = 0;
const k = (): string => `mock-key-${String(++n).padStart(6, '0')}`;
const id = (x: string): EmployeeId => x as EmployeeId;
const make = (opts: Parameters<typeof createHRISProvider>[1] = {}) =>
  createHRISProvider('mock', { now: () => NOW, ...opts });

function ok<T>(res: HrisResult<T>): T {
  if (!res.ok) throw new Error(`expected ok, got ${res.error}/${res.code ?? ''}`);
  return res.data;
}

describe('Mock HRIS synthetic seed', () => {
  const hris = make();
  const all = EMPLOYEES.map((e) => e.employeeId);

  it('has about 20 fictional people in three levels, all visibly marked as demo', async () => {
    expect(EMPLOYEES.length).toBeGreaterThanOrEqual(20);
    const levelOf = (e: (typeof EMPLOYEES)[number]): number => {
      let level = 1;
      let cur = e;
      while (cur.managerId !== null) {
        const next = EMPLOYEES.find((x) => x.employeeId === cur.managerId);
        if (next === undefined) throw new Error('dangling manager');
        cur = next;
        level += 1;
      }
      return level;
    };
    expect(new Set(EMPLOYEES.map(levelOf))).toEqual(new Set([1, 2, 3]));
    for (const e of all) {
      const emp = ok(await hris.getEmployee(e, ctx()));
      expect(employeeSchema.safeParse(emp).success).toBe(true);
      expect(emp.displayName).toMatch(/\(demo\)$/);
      expect(emp.isMock).toBe(true);
      expect(JSON.stringify(emp)).not.toMatch(/@/);
    }
  });

  it('keeps test identities in sync with the identity test helpers', () => {
    for (const [name, oid] of Object.entries(MOCK_OIDS)) {
      expect(SYNTHETIC_OIDS[name as keyof typeof SYNTHETIC_OIDS], name).toBe(oid);
    }
    expect(Object.values(MOCK_OIDS)).not.toContain(SYNTHETIC_OIDS.guest);
  });

  it('every seeded leave request is canonical, marked, and has a positive quantity', async () => {
    const list = ok(await hris.listLeaveRequests({ employeeIds: all }, ctx()));
    expect(list.length).toBeGreaterThanOrEqual(10);
    expect(new Set(list.map((r) => r.status))).toEqual(
      new Set(['approved', 'pending_approval', 'needs_information', 'rejected', 'cancelled']),
    );
    for (const r of list) {
      expect(leaveRequestSchema.safeParse(r).success, r.leaveRequestId).toBe(true);
      expect(r.isMock).toBe(true);
      expect(r.quantity).toBeGreaterThan(0);
    }
  });

  it('marks leave types and the calendar as samples, not policy', async () => {
    for (const t of ok(await hris.getLeavePolicies(ctx()))) {
      expect(t.isSample).toBe(true);
      expect(t.name.en).toMatch(/\(sample\)/);
    }
    expect(
      ok(await hris.getLeaveCalendar({ from: '2026-01-01', to: '2026-12-31' }, ctx())).isSample,
    ).toBe(true);
  });

  it('derives balances from requests in the current period', async () => {
    const balances = ok(await hris.getLeaveBalances(id('E-1011'), ctx()));
    expect(balances.find((b) => b.leaveTypeId === 'vacation')).toMatchObject({
      entitlement: 16,
      used: 5,
      pending: 0,
      available: 11,
      periodStart: '2026-01-01',
    });
    expect(balances.find((b) => b.leaveTypeId === 'sick')).toMatchObject({
      used: 1,
      entitlement: 18,
    });
    expect(balances.some((b) => b.leaveTypeId === 'unpaid')).toBe(false);
  });

  it('managers see their team; heads report to the chief executive', async () => {
    expect(ok(await hris.listDirectReports(id('E-1002'), ctx()))).toEqual([
      'E-1011',
      'E-1012',
      'E-1013',
      'E-1014',
      'E-1015',
      'E-1016',
      'E-1051',
    ]);
    expect(ok(await hris.listDirectReports(id('E-1001'), ctx()))).toEqual([
      'E-1002',
      'E-1003',
      'E-1004',
      'E-1005',
    ]);
    expect(ok(await hris.listDirectReports(id('E-1003'), ctx()))).not.toContain('E-1052'); // terminated
    expect(ok(await hris.listDirectReports(id('E-1011'), ctx()))).toEqual([]);
  });

  it('resolves lifecycle edge cases by status, never by email', async () => {
    expect(ok(await hris.getEmployeeByIdentity(MOCK_OIDS.terminated, ctx()))).toMatchObject({
      employeeId: 'E-1052',
      employmentStatus: 'terminated',
    });
    expect(
      ok(
        await hris.getEmployeeByIdentity(
          '11111111-1111-4111-8111-111111111111'.toUpperCase() as EntraObjectId,
          ctx(),
        ),
      ),
    ).toMatchObject({ employeeId: 'E-1011' });
    expect(ok(await hris.getEmploymentStatus(id('E-1051'), ctx()))).toMatchObject({
      status: 'pre_hire',
    });
  });
});

describe('Mock HRIS leave behaviour', () => {
  it('auto-approves leave types that need no approval (sample sick leave)', async () => {
    const r = ok(
      await make().createLeaveRequest(
        {
          employeeId: id('E-1011'),
          leaveTypeId: 'sick',
          startDate: '2026-12-17',
          endDate: '2026-12-17',
        },
        ctx(k()),
      ),
    );
    expect(r).toMatchObject({ status: 'approved', approverId: null, quantity: 1 });
  });

  it('computes working days from the sample calendar (weekend, holiday, half-day eve, partial day)', async () => {
    const hris = make();
    const q = async (startDate: string, endDate: string, partialDay?: 'first_half') =>
      ok(
        await hris.createLeaveRequest(
          {
            employeeId: id('E-1012'),
            leaveTypeId: 'vacation',
            startDate,
            endDate,
            ...(partialDay ? { partialDay } : {}),
          },
          ctx(k()),
        ),
      ).quantity;
    expect(await q('2027-01-10', '2027-01-16')).toBe(4); // Sun–Sat, sample holiday on Thu 14th
    expect(await q('2026-12-31', '2026-12-31')).toBe(0.5); // sample half-day eve
    expect(await q('2027-03-01', '2027-03-01', 'first_half')).toBe(0.5);
  });

  it.each([
    [
      'a request on non-working days only',
      { startDate: '2027-01-15', endDate: '2027-01-16' },
      'invalid_input',
    ],
    [
      'a partial day on a multi-day request',
      { startDate: '2027-03-01', endDate: '2027-03-02', partialDay: 'first_half' },
      'invalid_input',
    ],
    [
      'a partial day on a type that disallows it',
      {
        leaveTypeId: 'unpaid',
        startDate: '2027-03-01',
        endDate: '2027-03-01',
        partialDay: 'first_half',
      },
      'invalid_input',
    ],
    ['a pre-hire', { employeeId: 'E-1051' }, 'employee_inactive'],
    ['a terminated employee', { employeeId: 'E-1052' }, 'employee_inactive'],
  ])('rejects %s', async (_n, overrides, code) => {
    const res = await make().createLeaveRequest(
      {
        employeeId: id('E-1011'),
        leaveTypeId: 'vacation',
        startDate: '2027-03-01',
        endDate: '2027-03-01',
        ...overrides,
      } as never,
      ctx(k()),
    );
    expect(res).toMatchObject({ ok: false, error: 'rejected', code });
  });

  it('cancels a future approved request but not a past one', async () => {
    const hris = make();
    expect(
      ok(await hris.cancelLeaveRequest('LR-0009', { cancelledBy: id('E-1031') }, ctx(k()))).status,
    ).toBe('cancelled');
    expect(
      await hris.cancelLeaveRequest('LR-0001', { cancelledBy: id('E-1011') }, ctx(k())),
    ).toMatchObject({
      ok: false,
      error: 'conflict',
      code: 'invalid_transition',
    });
  });

  it("routes a department head's request to the chief executive, who can approve it", async () => {
    const hris = make();
    expect(ok(await hris.getLeaveRequest('LR-0008', ctx())).approverId).toBe('E-1001');
    expect(
      ok(
        await hris.decideLeaveRequest(
          'LR-0008',
          { decision: 'approve', deciderId: id('E-1001') },
          ctx(k()),
        ),
      ).status,
    ).toBe('approved');
  });

  it('filters lists by status and date overlap; rejects malformed ranges', async () => {
    const hris = make();
    const team = ['E-1011', 'E-1012', 'E-1013', 'E-1014'].map(id);
    const pending = ok(
      await hris.listLeaveRequests({ employeeIds: team, statuses: ['pending_approval'] }, ctx()),
    );
    expect(pending.map((r) => r.leaveRequestId)).toEqual(['LR-0004', 'LR-0003']);
    const january = ok(
      await hris.listLeaveRequests(
        { employeeIds: team, from: '2027-01-01', to: '2027-01-31' },
        ctx(),
      ),
    );
    expect(january.map((r) => r.leaveRequestId)).toEqual(['LR-0004']);
    expect(
      await hris.listLeaveRequests({ employeeIds: team, from: 'tomorrow' }, ctx()),
    ).toMatchObject({ ok: false });
  });

  it('each instance owns its state', async () => {
    const a = make();
    const b = make();
    ok(await a.cancelLeaveRequest('LR-0003', { cancelledBy: id('E-1012') }, ctx(k())));
    expect(ok(await b.getLeaveRequest('LR-0003', ctx())).status).toBe('pending_approval');
  });
});

describe('Mock HRIS capability and fault injection', () => {
  it('reports onboarding as not supported by default (an app workflow, M7)', async () => {
    expect(await make().getOnboardingCapabilities()).toEqual({
      read: { status: 'not_supported' },
      write: { status: 'not_supported' },
    });
  });

  it('returns not_supported — never a fake success — for a disabled capability', async () => {
    const hris = make({ capabilities: { 'leave.request.create': { status: 'not_supported' } } });
    const res = await hris.createLeaveRequest(
      {
        employeeId: id('E-1011'),
        leaveTypeId: 'vacation',
        startDate: '2027-03-01',
        endDate: '2027-03-01',
      },
      ctx(k()),
    );
    expect(res).toEqual({ ok: false, error: 'not_supported', retryable: false });
    expect((await hris.getCapabilities())['leave.request.create']).toEqual({
      status: 'not_supported',
    });
  });

  it('returns a deep link when the HRIS requires a human in its own UI (ADR-012 case 2)', async () => {
    const hris = make({
      capabilities: {
        'leave.request.decide': {
          status: 'requires_human_in_hris',
          deepLink: 'https://hris.example.test/approvals',
        },
      },
    });
    expect(
      await hris.decideLeaveRequest(
        'LR-0003',
        { decision: 'approve', deciderId: id('E-1002') },
        ctx(k()),
      ),
    ).toEqual({
      ok: false,
      error: 'not_supported',
      retryable: false,
      code: 'requires_human_in_hris',
      deepLink: 'https://hris.example.test/approvals',
    });
    expect(ok(await hris.getLeaveRequest('LR-0003', ctx())).status).toBe('pending_approval');
  });

  it('simulates an unavailable or slow HRIS without side effects, and the retry still works', async () => {
    const down = make({ faults: { createLeaveRequest: 'unavailable', getEmployee: 'timeout' } });
    const key = k();
    const input = {
      employeeId: id('E-1011'),
      leaveTypeId: 'vacation',
      startDate: '2027-03-01',
      endDate: '2027-03-01',
    };
    expect(await down.createLeaveRequest(input, ctx(key))).toEqual({
      ok: false,
      error: 'unavailable',
      retryable: true,
    });
    expect(await down.getEmployee(id('E-1011'), ctx())).toEqual({
      ok: false,
      error: 'timeout',
      retryable: true,
    });
    const list = ok(
      await down.listLeaveRequests({ employeeIds: [id('E-1011')], from: '2027-03-01' }, ctx()),
    );
    expect(list).toEqual([]);
  });
});
