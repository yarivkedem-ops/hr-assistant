/**
 * HRIS PROVIDER CONTRACT (ADR-006). Every HRISProvider implementation — the mock today, a
 * real adapter later — must pass this suite unchanged. Only the fixture (which records exist
 * in that system's test data) differs per provider.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  employeeRefSchema,
  employeeSchema,
  employmentStatusInfoSchema,
  hrisCapabilities,
  leaveBalanceSchema,
  leaveCalendarSchema,
  leaveRequestSchema,
  leaveTypeSchema,
  managerRelationSchema,
  type EmployeeId,
  type EntraObjectId,
  type HRISProvider,
  type HrisCallContext,
  type HrisCapability,
  type HrisResult,
} from '@hr/hris';

export interface HrisContractFixture {
  /** An active employee with an Entra account and a direct manager. */
  readonly employee: { readonly oid: EntraObjectId; readonly employeeId: EmployeeId };
  /** The employee's direct manager. */
  readonly managerId: EmployeeId;
  /** Someone with no manager (top of the hierarchy). */
  readonly topLevelId: EmployeeId;
  /** Someone outside the employee's reporting line (not their manager). */
  readonly unrelatedId: EmployeeId;
  readonly unknownOid: EntraObjectId;
  readonly unknownEmployeeId: EmployeeId;
  /** A leave type that tracks a balance and requires approval. */
  readonly leaveTypeId: string;
  /** Future working days the employee can book (no overlap with existing records). */
  readonly bookable: { readonly startDate: string; readonly endDate: string };
  readonly calendarRange: { readonly from: string; readonly to: string };
}

export interface ContractSetup {
  readonly provider: HRISProvider;
  readonly fixture: HrisContractFixture;
  /** Whether this provider's data is synthetic (results must say so consistently). */
  readonly expectMock: boolean;
}

let counter = 0;
const ctx = (idempotencyKey?: string): HrisCallContext => ({
  correlationId: 'corr-contract-0001',
  ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
});
const key = (): string => `contract-key-${String(++counter).padStart(6, '0')}`;

function ok<T>(res: HrisResult<T>): T {
  if (!res.ok) throw new Error(`expected ok, got ${res.error}${res.code ? `/${res.code}` : ''}`);
  return res.data;
}

function parses(schema: z.ZodType, value: unknown): void {
  const r = schema.safeParse(value);
  expect(r.success, r.success ? '' : JSON.stringify(r.error.issues)).toBe(true);
}

/** One call per capability, used to prove an unsupported capability is never faked. */
const probes: Readonly<
  Record<
    Exclude<HrisCapability, 'onboarding.read' | 'onboarding.write'>,
    (p: HRISProvider, f: HrisContractFixture) => Promise<HrisResult<unknown>>
  >
> = {
  'identity.resolve': (p, f) => p.getEmployeeByIdentity(f.employee.oid, ctx()),
  'employee.read': (p, f) => p.getEmployee(f.employee.employeeId, ctx()),
  'manager.read': (p, f) => p.getManager(f.employee.employeeId, ctx()),
  'employmentStatus.read': (p, f) => p.getEmploymentStatus(f.employee.employeeId, ctx()),
  'leave.balances.read': (p, f) => p.getLeaveBalances(f.employee.employeeId, ctx()),
  'leave.policies.read': (p) => p.getLeavePolicies(ctx()),
  'leave.calendar.read': (p, f) => p.getLeaveCalendar(f.calendarRange, ctx()),
  'leave.request.create': (p, f) =>
    p.createLeaveRequest(
      { employeeId: f.employee.employeeId, leaveTypeId: f.leaveTypeId, ...f.bookable },
      ctx(key()),
    ),
  'leave.request.read': (p, f) =>
    p.listLeaveRequests({ employeeIds: [f.employee.employeeId] }, ctx()),
  'leave.request.cancel': (p, f) =>
    p.cancelLeaveRequest('LR-DOES-NOT-EXIST', { cancelledBy: f.employee.employeeId }, ctx(key())),
  'leave.request.decide': (p, f) =>
    p.decideLeaveRequest(
      'LR-DOES-NOT-EXIST',
      { decision: 'approve', deciderId: f.managerId },
      ctx(key()),
    ),
};

export function describeHrisContract(name: string, setup: () => ContractSetup): void {
  describe(`HRIS provider contract — ${name}`, () => {
    let p: HRISProvider;
    let f: HrisContractFixture;
    let expectMock: boolean;

    beforeEach(() => {
      ({ provider: p, fixture: f, expectMock } = setup());
    });

    const create = (k = key(), overrides: Record<string, unknown> = {}) =>
      p.createLeaveRequest(
        {
          employeeId: f.employee.employeeId,
          leaveTypeId: f.leaveTypeId,
          ...f.bookable,
          ...overrides,
        },
        ctx(k),
      );

    describe('capabilities', () => {
      it('declares every capability with a valid support status', async () => {
        const caps = await p.getCapabilities();
        expect(Object.keys(caps).sort()).toEqual([...hrisCapabilities].sort());
        for (const c of hrisCapabilities) {
          expect(['supported', 'not_supported', 'requires_human_in_hris']).toContain(
            caps[c].status,
          );
        }
        const onboarding = await p.getOnboardingCapabilities();
        expect(onboarding).toEqual({
          read: caps['onboarding.read'],
          write: caps['onboarding.write'],
        });
      });

      it('never simulates success for a capability it does not support', async () => {
        const caps = await p.getCapabilities();
        for (const [cap, probe] of Object.entries(probes) as [
          keyof typeof probes,
          (typeof probes)[keyof typeof probes],
        ][]) {
          if (caps[cap].status === 'supported') continue;
          const res = await probe(p, f);
          expect(res, cap).toMatchObject({ ok: false, error: 'not_supported' });
        }
      });

      it('marks synthetic data consistently on every successful result', async () => {
        for (const probe of Object.values(probes)) {
          const res = await probe(p, f);
          if (res.ok) expect(res.isMock).toBe(expectMock);
        }
      });
    });

    describe('identity and people', () => {
      it('maps an Entra object ID to the employee (identity mapper source)', async () => {
        const ref = ok(await p.getEmployeeByIdentity(f.employee.oid, ctx()));
        parses(employeeRefSchema, ref);
        expect(ref.employeeId).toBe(f.employee.employeeId);
        expect(ref.isMock).toBe(expectMock);
      });

      it('never resolves an unknown object ID or an email address', async () => {
        expect(await p.getEmployeeByIdentity(f.unknownOid, ctx())).toMatchObject({
          ok: false,
          error: 'not_found',
        });
        const byEmail = await p.getEmployeeByIdentity(
          'someone@example.test' as EntraObjectId,
          ctx(),
        );
        expect(byEmail.ok).toBe(false);
      });

      it('returns canonical employees and not_found for unknown IDs', async () => {
        parses(employeeSchema, ok(await p.getEmployee(f.employee.employeeId, ctx())));
        expect(await p.getEmployee(f.unknownEmployeeId, ctx())).toMatchObject({
          ok: false,
          error: 'not_found',
        });
      });

      it('reports the direct manager, and null at the top of the hierarchy', async () => {
        const rel = ok(await p.getManager(f.employee.employeeId, ctx()));
        parses(managerRelationSchema, rel);
        expect(rel?.managerId).toBe(f.managerId);
        expect(ok(await p.getManager(f.topLevelId, ctx()))).toBeNull();
        expect(await p.getManager(f.unknownEmployeeId, ctx())).toMatchObject({
          ok: false,
          error: 'not_found',
        });
      });

      it('lists direct reports consistently with getManager', async () => {
        const reports = ok(await p.listDirectReports(f.managerId, ctx()));
        expect(reports).toContain(f.employee.employeeId);
        expect(ok(await p.listDirectReports(f.unrelatedId, ctx()))).not.toContain(
          f.employee.employeeId,
        );
        expect(await p.listDirectReports(f.unknownEmployeeId, ctx())).toMatchObject({
          ok: false,
          error: 'not_found',
        });
      });

      it('returns employment status', async () => {
        parses(
          employmentStatusInfoSchema,
          ok(await p.getEmploymentStatus(f.employee.employeeId, ctx())),
        );
      });
    });

    describe('leave reference data', () => {
      it('returns policies, balances and a calendar in canonical form', async () => {
        const types = ok(await p.getLeavePolicies(ctx()));
        for (const t of types) parses(leaveTypeSchema, t);
        expect(types.map((t) => t.leaveTypeId)).toContain(f.leaveTypeId);

        const balances = ok(await p.getLeaveBalances(f.employee.employeeId, ctx()));
        expect(balances.length).toBeGreaterThan(0);
        for (const b of balances) {
          parses(leaveBalanceSchema, b);
          expect(b.available).toBeCloseTo(b.entitlement - b.used - b.pending);
        }
        parses(leaveCalendarSchema, ok(await p.getLeaveCalendar(f.calendarRange, ctx())));
      });

      it('returns balances for the period containing a given date, and rejects a bad date', async () => {
        const later = ok(
          await p.getLeaveBalances(f.employee.employeeId, ctx(), { asOf: f.bookable.startDate }),
        );
        for (const b of later) {
          parses(leaveBalanceSchema, b);
          expect(b.periodStart <= f.bookable.startDate && f.bookable.startDate <= b.periodEnd).toBe(
            true,
          );
        }
        expect(
          await p.getLeaveBalances(f.employee.employeeId, ctx(), { asOf: '2027-13-01' }),
        ).toMatchObject({
          ok: false,
          error: 'rejected',
        });
      });

      it('rejects an inverted calendar range', async () => {
        const res = await p.getLeaveCalendar(
          { from: f.calendarRange.to, to: f.calendarRange.from },
          ctx(),
        );
        expect(res).toMatchObject({ ok: false, error: 'rejected' });
      });
    });

    describe('leave requests — writes', () => {
      it('requires an idempotency key for every write', async () => {
        for (const res of [
          await p.createLeaveRequest(
            { employeeId: f.employee.employeeId, leaveTypeId: f.leaveTypeId, ...f.bookable },
            ctx(),
          ),
          await p.cancelLeaveRequest('LR-X', { cancelledBy: f.employee.employeeId }, ctx()),
          await p.decideLeaveRequest(
            'LR-X',
            { decision: 'approve', deciderId: f.managerId },
            ctx(),
          ),
        ]) {
          expect(res).toMatchObject({
            ok: false,
            error: 'rejected',
            code: 'idempotency_key_required',
          });
        }
      });

      it('creates a pending request routed to the direct manager, visible in the list and balance', async () => {
        const before = ok(await p.getLeaveBalances(f.employee.employeeId, ctx())).find(
          (b) => b.leaveTypeId === f.leaveTypeId,
        );
        const created = ok(await create());
        parses(leaveRequestSchema, created);
        expect(created).toMatchObject({
          employeeId: f.employee.employeeId,
          status: 'pending_approval',
          approverId: f.managerId,
          isMock: expectMock,
        });
        expect(created.quantity).toBeGreaterThan(0);
        expect(created.history).toHaveLength(1);
        const listed = ok(
          await p.listLeaveRequests({ employeeIds: [f.employee.employeeId] }, ctx()),
        );
        expect(listed.map((r) => r.leaveRequestId)).toContain(created.leaveRequestId);
        const after = ok(await p.getLeaveBalances(f.employee.employeeId, ctx())).find(
          (b) => b.leaveTypeId === f.leaveTypeId,
        );
        if (
          before !== undefined &&
          after !== undefined &&
          created.startDate.slice(0, 4) === before.periodStart.slice(0, 4)
        ) {
          expect(after.pending).toBeCloseTo(before.pending + created.quantity);
        }
      });

      it('is idempotent: a retry returns the same record; a reused key with a new body conflicts', async () => {
        const k = key();
        const first = ok(await create(k));
        const retry = ok(await create(k));
        expect(retry.leaveRequestId).toBe(first.leaveRequestId);
        const all = ok(await p.listLeaveRequests({ employeeIds: [f.employee.employeeId] }, ctx()));
        expect(all.filter((r) => r.leaveRequestId === first.leaveRequestId)).toHaveLength(1);
        expect(await create(k, { endDate: f.bookable.startDate })).toMatchObject({
          ok: false,
          error: 'conflict',
          code: 'idempotency_key_reused',
        });
      });

      it.each([
        ['end before start', { startDate: '2027-06-10', endDate: '2027-06-09' }, 'invalid_input'],
        ['malformed date', { startDate: '2027-02-30', endDate: '2027-02-30' }, 'invalid_input'],
        ['unknown leave type', { leaveTypeId: 'sabbatical_forever' }, 'unknown_leave_type'],
        ['unknown employee', { employeeId: 'E-NOPE' }, 'unknown_employee'],
      ])('rejects %s', async (_n, overrides, code) => {
        expect(await create(key(), overrides)).toMatchObject({
          ok: false,
          error: 'rejected',
          code,
        });
      });

      it('lets only the routed approver decide, never the owner, and only once', async () => {
        const r = ok(await create());
        const decide = (deciderId: EmployeeId, decision: 'approve' | 'reject' = 'approve') =>
          p.decideLeaveRequest(r.leaveRequestId, { decision, deciderId }, ctx(key()));
        expect(await decide(f.employee.employeeId)).toMatchObject({
          ok: false,
          error: 'rejected',
          code: 'self_decision',
        });
        expect(await decide(f.unrelatedId)).toMatchObject({
          ok: false,
          error: 'rejected',
          code: 'not_the_approver',
        });
        const approved = ok(await decide(f.managerId));
        expect(approved.status).toBe('approved');
        expect(approved.history.map((h) => h.action)).toEqual(['submitted', 'approved']);
        expect(await decide(f.managerId, 'reject')).toMatchObject({
          ok: false,
          error: 'conflict',
          code: 'invalid_transition',
        });
        expect(
          await p.decideLeaveRequest(
            'LR-NOPE',
            { decision: 'approve', deciderId: f.managerId },
            ctx(key()),
          ),
        ).toMatchObject({
          ok: false,
          error: 'not_found',
        });
      });

      it('requires a note when asking for more information, then allows a final decision', async () => {
        const r = ok(await create());
        expect(
          await p.decideLeaveRequest(
            r.leaveRequestId,
            { decision: 'request_information', deciderId: f.managerId },
            ctx(key()),
          ),
        ).toMatchObject({ ok: false, error: 'rejected', code: 'invalid_input' });
        const asked = ok(
          await p.decideLeaveRequest(
            r.leaveRequestId,
            {
              decision: 'request_information',
              deciderId: f.managerId,
              comment: 'Which dates exactly?',
            },
            ctx(key()),
          ),
        );
        expect(asked.status).toBe('needs_information');
        const rejected = ok(
          await p.decideLeaveRequest(
            r.leaveRequestId,
            { decision: 'reject', deciderId: f.managerId },
            ctx(key()),
          ),
        );
        expect(rejected.status).toBe('rejected');
        expect(rejected.history.map((h) => h.toStatus)).toEqual([
          'pending_approval',
          'needs_information',
          'rejected',
        ]);
      });

      it('lets only the owner cancel a pending request, once; history is append-only', async () => {
        const r = ok(await create());
        expect(
          await p.cancelLeaveRequest(r.leaveRequestId, { cancelledBy: f.managerId }, ctx(key())),
        ).toMatchObject({ ok: false });
        const cancelled = ok(
          await p.cancelLeaveRequest(
            r.leaveRequestId,
            { cancelledBy: f.employee.employeeId },
            ctx(key()),
          ),
        );
        expect(cancelled.status).toBe('cancelled');
        expect(cancelled.history.slice(0, r.history.length)).toEqual(r.history);
        expect(
          await p.cancelLeaveRequest(
            r.leaveRequestId,
            { cancelledBy: f.employee.employeeId },
            ctx(key()),
          ),
        ).toMatchObject({
          ok: false,
          error: 'conflict',
          code: 'invalid_transition',
        });
        expect(ok(await p.getLeaveRequest(r.leaveRequestId, ctx())).status).toBe('cancelled');
      });
    });

    describe('robustness', () => {
      it('returns copies: mutating a result does not change the system of record', async () => {
        const emp = ok(await p.getEmployee(f.employee.employeeId, ctx()));
        (emp as { displayName: string }).displayName = 'Changed by caller';
        expect(ok(await p.getEmployee(f.employee.employeeId, ctx())).displayName).not.toBe(
          'Changed by caller',
        );
      });

      it('reports a cancelled call as a retryable timeout instead of throwing', async () => {
        const controller = new AbortController();
        controller.abort();
        const res = await p.getEmployee(f.employee.employeeId, {
          correlationId: 'corr-abort-0001',
          signal: controller.signal,
        });
        expect(res).toMatchObject({ ok: false, error: 'timeout', retryable: true });
      });

      it('rejects unbounded or empty list queries', async () => {
        expect(await p.listLeaveRequests({ employeeIds: [] }, ctx())).toMatchObject({
          ok: false,
          error: 'rejected',
        });
        const many = Array.from({ length: 101 }, (_, i) => `E-${i}` as EmployeeId);
        expect(await p.listLeaveRequests({ employeeIds: many }, ctx())).toMatchObject({
          ok: false,
          error: 'rejected',
        });
      });
    });
  });
}
