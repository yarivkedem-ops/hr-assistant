import { createHash } from 'node:crypto';
import {
  hrisCapabilities,
  notSupported,
  type CapabilityMatrix,
  type HRISProvider,
  type HrisCallContext,
  type HrisCapability,
  type HrisErrorCode,
  type HrisResult,
  type LeaveRequestFilter,
  type OnboardingCapabilities,
} from '../interfaces/hris-provider';
import type { EmployeeId, EntraObjectId } from '../interfaces/ids';
import {
  isoDateSchema,
  leaveDecisionInputSchema,
  newLeaveRequestSchema,
  type Employee,
  type EmployeeRef,
  type EmploymentStatusInfo,
  type LeaveBalance,
  type LeaveCalendar,
  type LeaveDecisionInput,
  type LeaveRequest,
  type LeaveType,
  type ManagerRelation,
  type NewLeaveRequest,
} from '../model/canonical';
import {
  DEPARTMENTS,
  EMPLOYEES,
  HOLIDAYS,
  LEAVE_REQUESTS,
  LEAVE_TYPES,
  MOCK_SYSTEM_ID,
  SICK_DAYS_PER_YEAR,
  WORKING_WEEKDAYS,
  type SeedEmployee,
} from './seed';

export type MockOperation =
  | 'getEmployeeByIdentity'
  | 'getEmployee'
  | 'getManager'
  | 'listDirectReports'
  | 'getEmploymentStatus'
  | 'getLeaveBalances'
  | 'getLeavePolicies'
  | 'getLeaveCalendar'
  | 'createLeaveRequest'
  | 'getLeaveRequest'
  | 'listLeaveRequests'
  | 'cancelLeaveRequest'
  | 'decideLeaveRequest';

export interface MockHrisOptions {
  /** Clock for timestamps, "today" and the current balance period. */
  readonly now?: () => Date;
  /** Override capabilities to exercise not_supported / requires_human_in_hris paths. */
  readonly capabilities?: Partial<CapabilityMatrix>;
  /** Make operations fail as an unreachable or slow HRIS would. */
  readonly faults?: Partial<Record<MockOperation, 'unavailable' | 'timeout'>>;
}

const DEFAULT_CAPABILITIES: CapabilityMatrix = {
  ...(Object.fromEntries(hrisCapabilities.map((c) => [c, { status: 'supported' }])) as Record<
    HrisCapability,
    { status: 'supported' }
  >),
  // The mock HRIS has no onboarding module: onboarding is this app's own workflow (M7).
  'onboarding.read': { status: 'not_supported' },
  'onboarding.write': { status: 'not_supported' },
};

const OPERATION_CAPABILITY: Readonly<Record<MockOperation, HrisCapability>> = {
  getEmployeeByIdentity: 'identity.resolve',
  getEmployee: 'employee.read',
  getManager: 'manager.read',
  listDirectReports: 'manager.read',
  getEmploymentStatus: 'employmentStatus.read',
  getLeaveBalances: 'leave.balances.read',
  getLeavePolicies: 'leave.policies.read',
  getLeaveCalendar: 'leave.calendar.read',
  createLeaveRequest: 'leave.request.create',
  getLeaveRequest: 'leave.request.read',
  listLeaveRequests: 'leave.request.read',
  cancelLeaveRequest: 'leave.request.cancel',
  decideLeaveRequest: 'leave.request.decide',
};

const DAY_MS = 86_400_000;
const toDate = (iso: string): Date => new Date(`${iso}T00:00:00Z`);
const toIso = (d: Date): string => d.toISOString().slice(0, 10);
const isoWeekday = (d: Date): number => (d.getUTCDay() === 0 ? 7 : d.getUTCDay());

interface IdempotencyRecord {
  readonly fingerprint: string;
  readonly result: HrisResult<LeaveRequest>;
}

/**
 * In-memory simulated HRIS over synthetic data (ADR-006, ADR-012 case 1). Each instance
 * owns a private copy of the seed; results are deep copies, so callers cannot mutate state.
 * Every record and result is marked `isMock: true`.
 */
export class MockHRISProvider implements HRISProvider {
  readonly name = 'mock';
  readonly #now: () => Date;
  readonly #capabilities: CapabilityMatrix;
  readonly #faults: MockHrisOptions['faults'];
  readonly #employees: Map<string, SeedEmployee>;
  readonly #requests = new Map<string, LeaveRequest>();
  readonly #idempotency = new Map<string, IdempotencyRecord>();
  #nextRequest: number;

  constructor(options: MockHrisOptions = {}) {
    this.#now = options.now ?? (() => new Date());
    this.#capabilities = Object.freeze({ ...DEFAULT_CAPABILITIES, ...options.capabilities });
    this.#faults = options.faults;
    this.#employees = new Map(EMPLOYEES.map((x) => [x.employeeId, x]));
    for (const seed of LEAVE_REQUESTS) {
      const employeeId = `E-${seed.employee}` as EmployeeId;
      const owner = this.#employees.get(employeeId);
      const type = LEAVE_TYPES.find((t) => t.leaveTypeId === seed.leaveTypeId);
      if (owner === undefined || type === undefined) throw new Error(`bad seed ${seed.id}`);
      const approverId = type.requiresApproval ? owner.managerId : null;
      const history: LeaveRequest['history'][number][] = [
        {
          at: seed.createdAt,
          actorEmployeeId: employeeId,
          action: 'submitted',
          toStatus: type.requiresApproval ? 'pending_approval' : 'approved',
          comment: seed.comment ?? null,
        },
      ];
      const decidedAt = seed.decidedAt ?? seed.createdAt;
      const step = {
        approved: ['approved', approverId],
        rejected: ['rejected', approverId],
        needs_information: ['information_requested', approverId],
        cancelled: ['cancelled', employeeId],
      } as const;
      if (
        seed.status !== 'pending_approval' &&
        !(seed.status === 'approved' && !type.requiresApproval)
      ) {
        const [action, actor] = step[seed.status];
        history.push({
          at: decidedAt,
          actorEmployeeId: actor,
          action,
          toStatus: seed.status,
          comment: seed.decisionComment ?? null,
        });
      }
      this.#requests.set(seed.id, {
        externalSystemId: MOCK_SYSTEM_ID,
        externalRecordId: `leave-request/${seed.id}`,
        isMock: true,
        leaveRequestId: seed.id,
        employeeId,
        leaveTypeId: seed.leaveTypeId,
        startDate: seed.startDate,
        endDate: seed.endDate,
        partialDay: seed.partialDay ?? 'none',
        quantity: this.#workingDays(seed.startDate, seed.endDate, seed.partialDay ?? 'none'),
        unit: type.unit,
        status: seed.status,
        approverId,
        comment: seed.comment ?? null,
        createdAt: seed.createdAt,
        updatedAt: decidedAt,
        history,
      });
    }
    this.#nextRequest = LEAVE_REQUESTS.length + 1;
  }

  // --- plumbing ----------------------------------------------------------------

  #ok<T>(data: T): HrisResult<T> {
    return { ok: true, data: structuredClone(data), isMock: true };
  }

  #fail<T>(error: 'not_found' | 'conflict' | 'rejected', code?: HrisErrorCode): HrisResult<T> {
    return { ok: false, error, retryable: false, ...(code === undefined ? {} : { code }) };
  }

  /** Capability, fault and cancellation checks shared by every operation. */
  #gate<T>(op: MockOperation, ctx: HrisCallContext): HrisResult<T> | null {
    if (ctx.signal?.aborted === true) return { ok: false, error: 'timeout', retryable: true };
    const fault = this.#faults?.[op];
    if (fault !== undefined) return { ok: false, error: fault, retryable: true };
    const support = this.#capabilities[OPERATION_CAPABILITY[op]];
    if (support.status === 'not_supported') return notSupported<T>();
    if (support.status === 'requires_human_in_hris') {
      return {
        ok: false,
        error: 'not_supported',
        retryable: false,
        code: 'requires_human_in_hris',
        ...(support.deepLink === undefined ? {} : { deepLink: support.deepLink }),
      };
    }
    return null;
  }

  #today(): string {
    return toIso(this.#now());
  }

  #timestamp(): string {
    return this.#now().toISOString();
  }

  #workingDays(
    start: string,
    end: string,
    partialDay: 'none' | 'first_half' | 'second_half',
  ): number {
    let total = 0;
    for (let t = toDate(start).getTime(); t <= toDate(end).getTime(); t += DAY_MS) {
      const d = new Date(t);
      if (!WORKING_WEEKDAYS.includes(isoWeekday(d))) continue;
      const holiday = HOLIDAYS.find((h) => h.date === toIso(d));
      total += holiday === undefined ? 1 : holiday.halfDay ? 0.5 : 0;
    }
    return partialDay === 'none' ? total : Math.min(total, 0.5);
  }

  #toEmployee(x: SeedEmployee): Employee {
    const dept = DEPARTMENTS.find((d) => d.id === x.departmentId);
    if (dept === undefined) throw new Error(`bad seed department ${x.departmentId}`);
    return {
      externalSystemId: MOCK_SYSTEM_ID,
      externalRecordId: `employee/${x.employeeId}`,
      isMock: true,
      employeeId: x.employeeId,
      entraObjectId: x.entraObjectId,
      displayName: x.displayName,
      jobTitle: x.jobTitle,
      departmentId: x.departmentId,
      departmentName: { ...dept.name },
      managerId: x.managerId,
      employmentStatus: x.employmentStatus,
      hireDate: x.hireDate,
    };
  }

  /** Runs a write once per idempotency key; a replay returns the stored result. */
  #idempotent(
    op: string,
    ctx: HrisCallContext,
    payload: unknown,
    run: () => HrisResult<LeaveRequest>,
  ): HrisResult<LeaveRequest> {
    const key = ctx.idempotencyKey;
    if (key === undefined || !/^[A-Za-z0-9_.:-]{8,128}$/.test(key)) {
      return this.#fail('rejected', 'idempotency_key_required');
    }
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([op, payload]))
      .digest('hex');
    const seen = this.#idempotency.get(key);
    if (seen !== undefined) {
      return seen.fingerprint === fingerprint
        ? structuredClone(seen.result)
        : this.#fail('conflict', 'idempotency_key_reused');
    }
    const result = run();
    // Only definitive outcomes are remembered; nothing transient reaches this point.
    this.#idempotency.set(key, { fingerprint, result: structuredClone(result) });
    return result;
  }

  // --- capabilities ------------------------------------------------------------

  getCapabilities(): Promise<CapabilityMatrix> {
    return Promise.resolve(structuredClone(this.#capabilities));
  }

  getOnboardingCapabilities(): Promise<OnboardingCapabilities> {
    return Promise.resolve({
      read: structuredClone(this.#capabilities['onboarding.read']),
      write: structuredClone(this.#capabilities['onboarding.write']),
    });
  }

  // --- people ------------------------------------------------------------------

  getEmployeeByIdentity(
    oid: EntraObjectId,
    ctx: HrisCallContext,
  ): Promise<HrisResult<EmployeeRef>> {
    const gated = this.#gate<EmployeeRef>('getEmployeeByIdentity', ctx);
    if (gated) return Promise.resolve(gated);
    const needle = String(oid).toLowerCase();
    const match = [...this.#employees.values()].find((x) => x.entraObjectId === needle);
    if (match === undefined) return Promise.resolve(this.#fail('not_found'));
    return Promise.resolve(
      this.#ok({
        externalSystemId: MOCK_SYSTEM_ID,
        externalRecordId: `employee/${match.employeeId}`,
        isMock: true,
        employeeId: match.employeeId,
        employmentStatus: match.employmentStatus,
      }),
    );
  }

  getEmployee(employeeId: EmployeeId, ctx: HrisCallContext): Promise<HrisResult<Employee>> {
    const gated = this.#gate<Employee>('getEmployee', ctx);
    if (gated) return Promise.resolve(gated);
    const x = this.#employees.get(employeeId);
    return Promise.resolve(
      x === undefined ? this.#fail('not_found') : this.#ok(this.#toEmployee(x)),
    );
  }

  getManager(
    employeeId: EmployeeId,
    ctx: HrisCallContext,
  ): Promise<HrisResult<ManagerRelation | null>> {
    const gated = this.#gate<ManagerRelation | null>('getManager', ctx);
    if (gated) return Promise.resolve(gated);
    const x = this.#employees.get(employeeId);
    if (x === undefined) return Promise.resolve(this.#fail('not_found'));
    if (x.managerId === null) return Promise.resolve(this.#ok(null));
    return Promise.resolve(
      this.#ok({
        externalSystemId: MOCK_SYSTEM_ID,
        externalRecordId: `reporting-line/${x.employeeId}`,
        isMock: true,
        employeeId: x.employeeId,
        managerId: x.managerId,
        relation: 'direct' as const,
      }),
    );
  }

  listDirectReports(
    managerId: EmployeeId,
    ctx: HrisCallContext,
  ): Promise<HrisResult<readonly EmployeeId[]>> {
    const gated = this.#gate<readonly EmployeeId[]>('listDirectReports', ctx);
    if (gated) return Promise.resolve(gated);
    if (!this.#employees.has(managerId)) return Promise.resolve(this.#fail('not_found'));
    const reports = [...this.#employees.values()]
      .filter((x) => x.managerId === managerId && x.employmentStatus !== 'terminated')
      .map((x) => x.employeeId)
      .sort();
    return Promise.resolve(this.#ok(reports));
  }

  getEmploymentStatus(
    employeeId: EmployeeId,
    ctx: HrisCallContext,
  ): Promise<HrisResult<EmploymentStatusInfo>> {
    const gated = this.#gate<EmploymentStatusInfo>('getEmploymentStatus', ctx);
    if (gated) return Promise.resolve(gated);
    const x = this.#employees.get(employeeId);
    if (x === undefined) return Promise.resolve(this.#fail('not_found'));
    return Promise.resolve(
      this.#ok({
        externalSystemId: MOCK_SYSTEM_ID,
        externalRecordId: `employment-status/${x.employeeId}`,
        isMock: true,
        employeeId: x.employeeId,
        status: x.employmentStatus,
        effectiveFrom: x.statusSince,
      }),
    );
  }

  // --- leave reference data ----------------------------------------------------------

  getLeaveBalances(
    employeeId: EmployeeId,
    ctx: HrisCallContext,
    options: { readonly asOf?: string } = {},
  ): Promise<HrisResult<readonly LeaveBalance[]>> {
    const gated = this.#gate<readonly LeaveBalance[]>('getLeaveBalances', ctx);
    if (gated) return Promise.resolve(gated);
    if (options.asOf !== undefined && !isoDateSchema.safeParse(options.asOf).success) {
      return Promise.resolve(this.#fail('rejected', 'invalid_input'));
    }
    const x = this.#employees.get(employeeId);
    if (x === undefined) return Promise.resolve(this.#fail('not_found'));
    // Sample balance period: the calendar year (decision M3-3).
    const year =
      options.asOf === undefined ? this.#now().getUTCFullYear() : Number(options.asOf.slice(0, 4));
    const periodStart = `${year}-01-01`;
    const periodEnd = `${year}-12-31`;
    const inPeriod = [...this.#requests.values()].filter(
      (r) => r.employeeId === employeeId && r.startDate >= periodStart && r.startDate <= periodEnd,
    );
    const balances = LEAVE_TYPES.filter((t) => t.tracksBalance).map((t): LeaveBalance => {
      const of = (statuses: readonly string[]): number =>
        inPeriod
          .filter((r) => r.leaveTypeId === t.leaveTypeId && statuses.includes(r.status))
          .reduce((s, r) => s + r.quantity, 0);
      const entitlement = t.leaveTypeId === 'vacation' ? x.vacationDays : SICK_DAYS_PER_YEAR;
      const used = of(['approved']);
      const pending = of(['pending_approval', 'needs_information']);
      return {
        externalSystemId: MOCK_SYSTEM_ID,
        externalRecordId: `leave-balance/${x.employeeId}/${t.leaveTypeId}/${year}`,
        isMock: true,
        employeeId: x.employeeId,
        leaveTypeId: t.leaveTypeId,
        unit: t.unit,
        entitlement,
        used,
        pending,
        available: entitlement - used - pending,
        periodStart,
        periodEnd,
        asOf: this.#timestamp(),
      };
    });
    return Promise.resolve(this.#ok(balances));
  }

  getLeavePolicies(ctx: HrisCallContext): Promise<HrisResult<readonly LeaveType[]>> {
    const gated = this.#gate<readonly LeaveType[]>('getLeavePolicies', ctx);
    if (gated) return Promise.resolve(gated);
    return Promise.resolve(this.#ok(LEAVE_TYPES));
  }

  getLeaveCalendar(
    range: { readonly from: string; readonly to: string },
    ctx: HrisCallContext,
  ): Promise<HrisResult<LeaveCalendar>> {
    const gated = this.#gate<LeaveCalendar>('getLeaveCalendar', ctx);
    if (gated) return Promise.resolve(gated);
    const from = isoDateSchema.safeParse(range.from);
    const to = isoDateSchema.safeParse(range.to);
    if (!from.success || !to.success || range.from > range.to) {
      return Promise.resolve(this.#fail('rejected', 'invalid_input'));
    }
    if ((toDate(range.to).getTime() - toDate(range.from).getTime()) / DAY_MS > 366) {
      return Promise.resolve(this.#fail('rejected', 'invalid_input'));
    }
    return Promise.resolve(
      this.#ok({
        externalSystemId: MOCK_SYSTEM_ID,
        externalRecordId: `calendar/${range.from}/${range.to}`,
        isMock: true,
        from: range.from,
        to: range.to,
        workingWeekdays: [...WORKING_WEEKDAYS],
        holidays: HOLIDAYS.filter((h) => h.date >= range.from && h.date <= range.to).map((h) => ({
          ...h,
          name: { ...h.name },
        })),
        isSample: true,
      }),
    );
  }

  // --- leave requests ----------------------------------------------------------

  createLeaveRequest(
    request: NewLeaveRequest,
    ctx: HrisCallContext,
  ): Promise<HrisResult<LeaveRequest>> {
    const gated = this.#gate<LeaveRequest>('createLeaveRequest', ctx);
    if (gated) return Promise.resolve(gated);
    return Promise.resolve(
      this.#idempotent('create', ctx, request, () => {
        const parsed = newLeaveRequestSchema.safeParse(request);
        if (!parsed.success) return this.#fail('rejected', 'invalid_input');
        const input = parsed.data;
        const owner = this.#employees.get(input.employeeId);
        if (owner === undefined) return this.#fail('rejected', 'unknown_employee');
        if (owner.employmentStatus !== 'active' && owner.employmentStatus !== 'on_leave') {
          return this.#fail('rejected', 'employee_inactive');
        }
        const type = LEAVE_TYPES.find((t) => t.leaveTypeId === input.leaveTypeId);
        if (type === undefined) return this.#fail('rejected', 'unknown_leave_type');
        if (input.partialDay !== 'none' && !type.allowsPartialDay)
          return this.#fail('rejected', 'invalid_input');
        const quantity = this.#workingDays(input.startDate, input.endDate, input.partialDay);
        if (quantity === 0) return this.#fail('rejected', 'invalid_input');

        const id = `LR-${String(this.#nextRequest++).padStart(4, '0')}`;
        const now = this.#timestamp();
        const status = type.requiresApproval ? 'pending_approval' : 'approved';
        const comment = input.comment === undefined || input.comment === '' ? null : input.comment;
        const created: LeaveRequest = {
          externalSystemId: MOCK_SYSTEM_ID,
          externalRecordId: `leave-request/${id}`,
          isMock: true,
          leaveRequestId: id,
          employeeId: owner.employeeId,
          leaveTypeId: type.leaveTypeId,
          startDate: input.startDate,
          endDate: input.endDate,
          partialDay: input.partialDay,
          quantity,
          unit: type.unit,
          status,
          approverId: type.requiresApproval ? owner.managerId : null,
          comment,
          createdAt: now,
          updatedAt: now,
          history: [
            {
              at: now,
              actorEmployeeId: owner.employeeId,
              action: 'submitted',
              toStatus: status,
              comment,
            },
          ],
        };
        this.#requests.set(id, created);
        return this.#ok(created);
      }),
    );
  }

  getLeaveRequest(leaveRequestId: string, ctx: HrisCallContext): Promise<HrisResult<LeaveRequest>> {
    const gated = this.#gate<LeaveRequest>('getLeaveRequest', ctx);
    if (gated) return Promise.resolve(gated);
    const r = this.#requests.get(leaveRequestId);
    return Promise.resolve(r === undefined ? this.#fail('not_found') : this.#ok(r));
  }

  listLeaveRequests(
    filter: LeaveRequestFilter,
    ctx: HrisCallContext,
  ): Promise<HrisResult<readonly LeaveRequest[]>> {
    const gated = this.#gate<readonly LeaveRequest[]>('listLeaveRequests', ctx);
    if (gated) return Promise.resolve(gated);
    const ids = new Set<string>(filter.employeeIds);
    const badRange =
      (filter.from !== undefined && !isoDateSchema.safeParse(filter.from).success) ||
      (filter.to !== undefined && !isoDateSchema.safeParse(filter.to).success);
    if (ids.size === 0 || ids.size > 100 || badRange) {
      return Promise.resolve(this.#fail('rejected', 'invalid_input'));
    }
    const list = [...this.#requests.values()]
      .filter((r) => ids.has(r.employeeId))
      .filter((r) => filter.statuses === undefined || filter.statuses.includes(r.status))
      .filter((r) => filter.from === undefined || r.endDate >= filter.from)
      .filter((r) => filter.to === undefined || r.startDate <= filter.to)
      .sort((a, b) =>
        a.startDate === b.startDate
          ? a.leaveRequestId.localeCompare(b.leaveRequestId)
          : b.startDate.localeCompare(a.startDate),
      );
    return Promise.resolve(this.#ok(list));
  }

  cancelLeaveRequest(
    leaveRequestId: string,
    input: { readonly cancelledBy: EmployeeId },
    ctx: HrisCallContext,
  ): Promise<HrisResult<LeaveRequest>> {
    const gated = this.#gate<LeaveRequest>('cancelLeaveRequest', ctx);
    if (gated) return Promise.resolve(gated);
    return Promise.resolve(
      this.#idempotent('cancel', ctx, [leaveRequestId, input], () => {
        const r = this.#requests.get(leaveRequestId);
        if (r === undefined) return this.#fail('not_found');
        if (input.cancelledBy !== r.employeeId) return this.#fail('rejected', 'invalid_transition');
        const cancellable =
          r.status === 'pending_approval' ||
          r.status === 'needs_information' ||
          (r.status === 'approved' && r.startDate > this.#today());
        if (!cancellable) return this.#fail('conflict', 'invalid_transition');
        const now = this.#timestamp();
        const updated: LeaveRequest = {
          ...r,
          status: 'cancelled',
          updatedAt: now,
          history: [
            ...r.history,
            {
              at: now,
              actorEmployeeId: input.cancelledBy,
              action: 'cancelled',
              toStatus: 'cancelled',
              comment: null,
            },
          ],
        };
        this.#requests.set(leaveRequestId, updated);
        return this.#ok(updated);
      }),
    );
  }

  decideLeaveRequest(
    leaveRequestId: string,
    input: LeaveDecisionInput,
    ctx: HrisCallContext,
  ): Promise<HrisResult<LeaveRequest>> {
    const gated = this.#gate<LeaveRequest>('decideLeaveRequest', ctx);
    if (gated) return Promise.resolve(gated);
    return Promise.resolve(
      this.#idempotent('decide', ctx, [leaveRequestId, input], () => {
        const parsed = leaveDecisionInputSchema.safeParse(input);
        if (!parsed.success) return this.#fail('rejected', 'invalid_input');
        const d = parsed.data;
        const r = this.#requests.get(leaveRequestId);
        if (r === undefined) return this.#fail('not_found');
        if (d.deciderId === r.employeeId) return this.#fail('rejected', 'self_decision');
        if (r.approverId === null || d.deciderId !== r.approverId)
          return this.#fail('rejected', 'not_the_approver');
        if (r.status !== 'pending_approval' && r.status !== 'needs_information') {
          return this.#fail('conflict', 'invalid_transition');
        }
        if (d.decision === 'request_information' && r.status === 'needs_information') {
          return this.#fail('conflict', 'invalid_transition');
        }
        const [toStatus, action] = (
          {
            approve: ['approved', 'approved'],
            reject: ['rejected', 'rejected'],
            request_information: ['needs_information', 'information_requested'],
          } as const
        )[d.decision];
        const now = this.#timestamp();
        const updated: LeaveRequest = {
          ...r,
          status: toStatus,
          updatedAt: now,
          history: [
            ...r.history,
            {
              at: now,
              actorEmployeeId: d.deciderId,
              action,
              toStatus,
              comment: d.comment === undefined || d.comment === '' ? null : d.comment,
            },
          ],
        };
        this.#requests.set(leaveRequestId, updated);
        return this.#ok(updated);
      }),
    );
  }
}
