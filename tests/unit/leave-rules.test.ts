import { beforeAll, describe, expect, it } from 'vitest';
import {
  createHRISProvider,
  type EmployeeId,
  type LeaveBalance,
  type LeaveCalendar,
  type LeaveRequest,
  type LeaveType,
} from '@hr/hris';
import {
  addDays,
  businessDate,
  daysBetween,
  evaluateLeaveRequest,
  workingDays,
  type LeaveRuleInput,
} from '@hr/leave';

const TODAY = '2026-12-16'; // Wednesday
const ctx = { correlationId: 'corr-rules-0001' };
let types: readonly LeaveType[];
let calendar: LeaveCalendar;

beforeAll(async () => {
  const hris = createHRISProvider('mock', { now: () => new Date('2026-12-16T10:00:00Z') });
  const t = await hris.getLeavePolicies(ctx);
  const c = await hris.getLeaveCalendar({ from: '2026-06-01', to: '2027-05-31' }, ctx);
  if (!t.ok || !c.ok) throw new Error('mock reference data unavailable');
  types = t.data;
  calendar = c.data;
});

const type = (id: string): LeaveType => {
  const found = types.find((t) => t.leaveTypeId === id);
  if (found === undefined) throw new Error(id);
  return found;
};

const balance = (available: number): LeaveBalance => ({
  externalSystemId: 'mock-hris',
  externalRecordId: 'b',
  isMock: true,
  employeeId: 'E-1' as EmployeeId,
  leaveTypeId: 'vacation',
  unit: 'day',
  entitlement: available,
  used: 0,
  pending: 0,
  available,
  periodStart: '2027-01-01',
  periodEnd: '2027-12-31',
  asOf: '2026-12-16T10:00:00.000Z',
});

const existing = (
  startDate: string,
  endDate: string,
  status: LeaveRequest['status'] = 'approved',
  partialDay: LeaveRequest['partialDay'] = 'none',
): LeaveRequest => ({
  externalSystemId: 'mock-hris',
  externalRecordId: 'r',
  isMock: true,
  leaveRequestId: 'LR-X',
  employeeId: 'E-1' as EmployeeId,
  leaveTypeId: 'vacation',
  startDate,
  endDate,
  partialDay,
  quantity: 1,
  unit: 'day',
  status,
  approverId: null,
  comment: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  history: [],
});

function run(
  request: Partial<LeaveRuleInput['request']>,
  extra: Partial<Omit<LeaveRuleInput, 'request'>> = {},
) {
  const r = {
    leaveTypeId: 'vacation',
    startDate: '2027-01-03',
    endDate: '2027-01-05',
    partialDay: 'none' as const,
    ...request,
  };
  return evaluateLeaveRequest({
    request: r,
    today: TODAY,
    leaveType: types.find((t) => t.leaveTypeId === r.leaveTypeId),
    calendar,
    balance: balance(10),
    existing: [],
    hasApprover: true,
    ...extra,
  });
}

describe('calendar helpers', () => {
  it('counts working days from the HRIS calendar, not a hard-coded week', () => {
    expect(workingDays(calendar, '2027-01-10', '2027-01-16', 'none')).toBe(4); // holiday on the 14th
    expect(workingDays(calendar, '2026-12-31', '2026-12-31', 'none')).toBe(0.5); // half-day eve
    expect(workingDays(calendar, '2027-01-03', '2027-01-03', 'second_half')).toBe(0.5);
    const monToFri = { workingWeekdays: [1, 2, 3, 4, 5], holidays: [] };
    expect(workingDays(monToFri, '2027-01-03', '2027-01-09', 'none')).toBe(5); // same dates, other calendar
  });

  it('computes business dates in the configured time zone', () => {
    const lateUtc = new Date('2026-12-16T22:30:00Z');
    expect(businessDate(lateUtc, 'Asia/Jerusalem')).toBe('2026-12-17');
    expect(businessDate(lateUtc, 'UTC')).toBe('2026-12-16');
    expect(daysBetween('2026-12-16', '2027-01-03')).toBe(18);
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });
});

describe('leave rules — routes', () => {
  it('a valid vacation within balance goes to the manager', () => {
    expect(run({})).toEqual({
      route: 'manager',
      violations: [],
      exceptions: [],
      quantity: 3,
      balanceAfter: 7,
    });
  });

  it('a type that needs no approval is auto-approved (sample sick leave), even backdated a little', () => {
    expect(
      run({ leaveTypeId: 'sick', startDate: '2026-12-14', endDate: '2026-12-14' }),
    ).toMatchObject({
      route: 'auto_approved',
      quantity: 1,
    });
  });

  it('over balance → HR exception, never rejected and never approved by the system', () => {
    expect(run({}, { balance: balance(2) })).toMatchObject({
      route: 'hr_exception',
      exceptions: ['insufficient_balance'],
      balanceAfter: -1,
    });
  });

  it('unknown balance for the period → HR exception (no guessing)', () => {
    expect(run({}, { balance: undefined })).toMatchObject({
      route: 'hr_exception',
      exceptions: ['insufficient_balance'],
      balanceAfter: null,
    });
  });

  it('retroactive dates for a type needing approval → HR exception', () => {
    expect(run({ startDate: '2026-12-13', endDate: '2026-12-14' })).toMatchObject({
      route: 'hr_exception',
      exceptions: ['retroactive'],
    });
  });

  it('nobody to approve (top of hierarchy) → HR exception', () => {
    expect(run({}, { hasApprover: false })).toMatchObject({
      route: 'hr_exception',
      exceptions: ['no_approver'],
    });
  });

  it('a type without a balance skips the balance check (sample unpaid leave)', () => {
    expect(
      run(
        { leaveTypeId: 'unpaid', startDate: '2027-02-14', endDate: '2027-02-15' },
        { balance: undefined },
      ),
    ).toMatchObject({
      route: 'manager',
      balanceAfter: null,
    });
  });
});

describe('leave rules — violations (negative cases)', () => {
  it.each([
    ['unknown type', { leaveTypeId: 'sabbatical' }, 'unknown_leave_type'],
    ['end before start', { startDate: '2027-01-05', endDate: '2027-01-03' }, 'end_before_start'],
    [
      'partial day on a multi-day request',
      { partialDay: 'first_half' as const },
      'partial_day_multi_day',
    ],
    [
      'partial day on a type that disallows it',
      {
        leaveTypeId: 'unpaid',
        startDate: '2027-02-14',
        endDate: '2027-02-14',
        partialDay: 'first_half' as const,
      },
      'partial_day_not_allowed',
    ],
    [
      'only non-working days',
      { startDate: '2027-01-08', endDate: '2027-01-09' },
      'no_working_days',
    ],
    ['only a holiday', { startDate: '2027-01-14', endDate: '2027-01-14' }, 'no_working_days'],
    [
      'longer than the maximum',
      { startDate: '2027-03-01', endDate: '2027-04-15' },
      'exceeds_max_consecutive_days',
    ],
    [
      'too little notice',
      { startDate: '2026-12-17', endDate: '2026-12-17' },
      'insufficient_notice',
    ],
    [
      'unpaid leave without 14 days notice',
      { leaveTypeId: 'unpaid', startDate: '2026-12-27', endDate: '2026-12-28' },
      'insufficient_notice',
    ],
    ['too far ahead', { startDate: '2028-01-02', endDate: '2028-01-02' }, 'too_far_ahead'],
    [
      'sick leave reported too late',
      { leaveTypeId: 'sick', startDate: '2026-11-01', endDate: '2026-11-02' },
      'backdated_too_far',
    ],
  ])('%s → %s', (_n, request, code) => {
    const res = run(request);
    expect(res.route).toBe('invalid');
    expect(res.violations.map((v) => v.code)).toContain(code);
  });

  it('overlap with an active request is refused; cancelled or rejected ones do not count', () => {
    for (const status of ['approved', 'pending_approval', 'needs_information'] as const) {
      expect(
        run({}, { existing: [existing('2027-01-05', '2027-01-06', status)] }).violations,
      ).toContainEqual({
        code: 'overlaps_existing_request',
        path: 'startDate',
      });
    }
    for (const status of ['cancelled', 'rejected'] as const) {
      expect(run({}, { existing: [existing('2027-01-05', '2027-01-06', status)] }).route).toBe(
        'manager',
      );
    }
    expect(run({}, { existing: [existing('2027-01-06', '2027-01-07')] }).route).toBe('manager');
  });

  it('different halves of the same day do not overlap; the same half does', () => {
    const am = existing('2027-01-04', '2027-01-04', 'approved', 'first_half');
    const req = { startDate: '2027-01-04', endDate: '2027-01-04' };
    expect(run({ ...req, partialDay: 'second_half' }, { existing: [am] }).route).toBe('manager');
    expect(run({ ...req, partialDay: 'first_half' }, { existing: [am] }).route).toBe('invalid');
    expect(run(req, { existing: [am] }).route).toBe('invalid');
  });

  it('violations win over exceptions (an invalid request is never routed to HR)', () => {
    expect(
      run({ startDate: '2027-01-08', endDate: '2027-01-09' }, { balance: balance(0) }).route,
    ).toBe('invalid');
  });

  it("uses each leave type's own parameters", () => {
    expect(type('vacation').minNoticeDays).toBe(3);
    expect(run({ startDate: '2026-12-20', endDate: '2026-12-20' }).route).toBe('manager'); // 4 days notice
  });
});
