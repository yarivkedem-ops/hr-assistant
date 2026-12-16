/**
 * Vendor-neutral HRIS contract (ADR-006) — M1 skeleton.
 *
 * Status: DRAFT. Operation signatures are fixed here so business modules can be designed
 * against them; the canonical model fields and the Mock HRIS implementation land in M3.
 * No method may assume a vendor capability: callers must consult getCapabilities() and
 * every unsupported call must return { ok: false, error: 'not_supported' } — never fake success.
 */

declare const employeeIdBrand: unique symbol;
declare const entraObjectIdBrand: unique symbol;

/** Stable HRIS-side employee identifier. Never an email address. */
export type EmployeeId = string & { readonly [employeeIdBrand]: true };
/** Microsoft Entra object ID (oid claim) of a tenant member. */
export type EntraObjectId = string & { readonly [entraObjectIdBrand]: true };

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

export type HrisResult<T> =
  | { readonly ok: true; readonly data: T; readonly isMock: boolean }
  | { readonly ok: false; readonly error: HrisErrorKind; readonly retryable: boolean };

export interface HrisCallContext {
  readonly correlationId: string;
  /** Required for every write; the adapter forwards it if the vendor supports idempotency. */
  readonly idempotencyKey?: string;
  readonly signal?: AbortSignal;
}

/** Canonical model placeholders — finalized in M3 (docs/adr/0006). */
export interface CanonicalEmployeeRef {
  readonly employeeId: EmployeeId;
  readonly externalSystemId: string;
  readonly externalRecordId: string;
}

export interface HRISProvider {
  readonly name: string;
  getCapabilities(): Promise<CapabilityMatrix>;
  getEmployeeByIdentity(
    oid: EntraObjectId,
    ctx: HrisCallContext,
  ): Promise<HrisResult<CanonicalEmployeeRef>>;
  // Remaining operations (Guide §5) are added with their canonical types in M3:
  // getEmployee, getManager, getEmploymentStatus, getLeaveBalances, getLeavePolicies,
  // getLeaveCalendar, createLeaveRequest, getLeaveRequest, cancelLeaveRequest,
  // getOnboardingCapabilities.
}

/** Helper for adapters: the one correct way to report an unsupported operation. */
export function notSupported<T>(): HrisResult<T> {
  return { ok: false, error: 'not_supported', retryable: false };
}
