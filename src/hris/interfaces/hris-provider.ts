/**
 * Vendor-neutral HRIS contract (ADR-006).
 *
 * The HRIS is the system of record. Callers must consult getCapabilities() before acting,
 * and every unsupported call returns `{ ok: false, error: 'not_supported' }` — never a
 * simulated success. Methods never throw for expected outcomes: errors are results. The
 * shared contract suite (tests/contract) runs against every implementation.
 */
import type {
  Employee,
  EmployeeRef,
  EmploymentStatusInfo,
  LeaveBalance,
  LeaveCalendar,
  LeaveDecisionInput,
  LeaveRequest,
  LeaveRequestStatus,
  LeaveType,
  ManagerRelation,
  NewLeaveRequest,
} from '../model/canonical';
import type { EmployeeId, EntraObjectId } from './ids';

export type { EmployeeId, EntraObjectId } from './ids';

export const hrisCapabilities = [
  'identity.resolve',
  'employee.read',
  'manager.read',
  'employmentStatus.read',
  'leave.balances.read',
  'leave.policies.read',
  'leave.calendar.read',
  'leave.request.create',
  'leave.request.read',
  'leave.request.cancel',
  'leave.request.decide',
  'onboarding.read',
  'onboarding.write',
] as const;
export type HrisCapability = (typeof hrisCapabilities)[number];

export type CapabilitySupport =
  | { readonly status: 'supported' }
  | { readonly status: 'not_supported' }
  /** The HRIS requires a human to act in its own UI; Teams shows a deep link instead. */
  | { readonly status: 'requires_human_in_hris'; readonly deepLink?: string };

export type CapabilityMatrix = Readonly<Record<HrisCapability, CapabilitySupport>>;

export type HrisErrorKind =
  'not_supported' | 'not_found' | 'conflict' | 'rejected' | 'unavailable' | 'timeout';

/** Machine-readable reasons for `rejected` and `conflict` (never free text). */
export type HrisErrorCode =
  | 'idempotency_key_required'
  | 'idempotency_key_reused'
  | 'invalid_input'
  | 'unknown_employee'
  | 'unknown_leave_type'
  | 'employee_inactive'
  | 'invalid_transition'
  | 'not_the_approver'
  | 'self_decision'
  | 'requires_human_in_hris';

export type HrisResult<T> =
  | { readonly ok: true; readonly data: T; readonly isMock: boolean }
  | {
      readonly ok: false;
      readonly error: HrisErrorKind;
      readonly retryable: boolean;
      readonly code?: HrisErrorCode;
      /** For `requires_human_in_hris`: where the person completes the action. */
      readonly deepLink?: string;
    };

export interface HrisCallContext {
  readonly correlationId: string;
  /** Required for every write; the adapter forwards it if the vendor supports idempotency. */
  readonly idempotencyKey?: string;
  readonly signal?: AbortSignal;
}

export interface LeaveRequestFilter {
  /** Owners whose requests to list (1–100). */
  readonly employeeIds: readonly EmployeeId[];
  readonly statuses?: readonly LeaveRequestStatus[];
  /** Only requests whose dates overlap [from, to] (YYYY-MM-DD). */
  readonly from?: string;
  readonly to?: string;
}

export interface OnboardingCapabilities {
  readonly read: CapabilitySupport;
  readonly write: CapabilitySupport;
}

export interface HRISProvider {
  readonly name: string;
  getCapabilities(): Promise<CapabilityMatrix>;

  /** Identity Mapper source: Entra object ID → employee. Email is never a key. */
  getEmployeeByIdentity(oid: EntraObjectId, ctx: HrisCallContext): Promise<HrisResult<EmployeeRef>>;
  getEmployee(employeeId: EmployeeId, ctx: HrisCallContext): Promise<HrisResult<Employee>>;
  /** The direct manager, or null when the employee has none. */
  getManager(
    employeeId: EmployeeId,
    ctx: HrisCallContext,
  ): Promise<HrisResult<ManagerRelation | null>>;
  listDirectReports(
    managerId: EmployeeId,
    ctx: HrisCallContext,
  ): Promise<HrisResult<readonly EmployeeId[]>>;
  getEmploymentStatus(
    employeeId: EmployeeId,
    ctx: HrisCallContext,
  ): Promise<HrisResult<EmploymentStatusInfo>>;

  /**
   * Balances for the balance period containing `options.asOf` (YYYY-MM-DD), or the current
   * period when omitted. An invalid date is `rejected`.
   */
  getLeaveBalances(
    employeeId: EmployeeId,
    ctx: HrisCallContext,
    options?: { readonly asOf?: string },
  ): Promise<HrisResult<readonly LeaveBalance[]>>;
  getLeavePolicies(ctx: HrisCallContext): Promise<HrisResult<readonly LeaveType[]>>;
  getLeaveCalendar(
    range: { readonly from: string; readonly to: string },
    ctx: HrisCallContext,
  ): Promise<HrisResult<LeaveCalendar>>;

  /** Write. Requires `ctx.idempotencyKey`; a retry with the same key returns the same record. */
  createLeaveRequest(
    request: NewLeaveRequest,
    ctx: HrisCallContext,
  ): Promise<HrisResult<LeaveRequest>>;
  getLeaveRequest(leaveRequestId: string, ctx: HrisCallContext): Promise<HrisResult<LeaveRequest>>;
  listLeaveRequests(
    filter: LeaveRequestFilter,
    ctx: HrisCallContext,
  ): Promise<HrisResult<readonly LeaveRequest[]>>;
  /** Write. Only the owner's own pending or future approved requests can be cancelled. */
  cancelLeaveRequest(
    leaveRequestId: string,
    input: { readonly cancelledBy: EmployeeId },
    ctx: HrisCallContext,
  ): Promise<HrisResult<LeaveRequest>>;
  /** Write (ADR-012 case 1). Only the routed approver may decide; never the owner. */
  decideLeaveRequest(
    leaveRequestId: string,
    input: LeaveDecisionInput,
    ctx: HrisCallContext,
  ): Promise<HrisResult<LeaveRequest>>;

  getOnboardingCapabilities(): Promise<OnboardingCapabilities>;
}

/** Helper for adapters: the one correct way to report an unsupported operation. */
export function notSupported<T>(): HrisResult<T> {
  return { ok: false, error: 'not_supported', retryable: false };
}
