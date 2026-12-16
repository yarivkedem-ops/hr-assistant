import type { LeaveBalance, LeaveCalendar, LeaveRequest, LeaveType } from '@hr/hris';
import { daysBetween, workingDays } from './calendar';

/**
 * Leave rules engine (PRD §5.1, Guide §8). Pure and deterministic: every input — leave type
 * parameters, calendar, balance, existing requests, "today" — comes from the caller, which
 * reads it from the HRIS. No policy value is hard-coded here; app-level parameters below are
 * SAMPLES pending HR (blocker B6).
 */
export interface LeaveRuleParams {
  /** Furthest start date accepted, in calendar days from today. */
  readonly maxDaysAhead: number;
  /** How far back a leave type without approval (e.g. sick) may be reported. */
  readonly noApprovalBackdateDays: number;
}

export const SAMPLE_RULE_PARAMS: LeaveRuleParams = Object.freeze({
  maxDaysAhead: 365,
  noApprovalBackdateDays: 14,
});

export type RuleViolationCode =
  | 'unknown_leave_type'
  | 'end_before_start'
  | 'partial_day_not_allowed'
  | 'partial_day_multi_day'
  | 'no_working_days'
  | 'too_far_ahead'
  | 'exceeds_max_consecutive_days'
  | 'insufficient_notice'
  | 'backdated_too_far'
  | 'overlaps_existing_request';

/** Conditions that do not make a request invalid but take it out of the manager's hands. */
export type ExceptionReason = 'insufficient_balance' | 'retroactive' | 'no_approver';

export type LeaveRoute = 'invalid' | 'hr_exception' | 'manager' | 'auto_approved';

export interface LeaveRuleInput {
  readonly request: {
    readonly leaveTypeId: string;
    readonly startDate: string;
    readonly endDate: string;
    readonly partialDay: 'none' | 'first_half' | 'second_half';
  };
  readonly today: string;
  readonly leaveType: LeaveType | undefined;
  readonly calendar: Pick<LeaveCalendar, 'workingWeekdays' | 'holidays'>;
  /** The owner's balance for this type, for the period containing the start date. */
  readonly balance: LeaveBalance | undefined;
  /** The owner's existing requests (any status; only active ones count for overlap). */
  readonly existing: readonly LeaveRequest[];
  /** Whether the HRIS has an approver (direct manager) for the owner. */
  readonly hasApprover: boolean;
  readonly params?: LeaveRuleParams;
}

export interface LeaveEvaluation {
  readonly route: LeaveRoute;
  readonly violations: readonly { readonly code: RuleViolationCode; readonly path?: string }[];
  readonly exceptions: readonly ExceptionReason[];
  readonly quantity: number;
  /** Available balance after this request (null when the type tracks no balance). */
  readonly balanceAfter: number | null;
}

const ACTIVE = new Set(['pending_approval', 'needs_information', 'approved']);

function overlaps(a: LeaveRuleInput['request'], b: LeaveRequest): boolean {
  if (!ACTIVE.has(b.status)) return false;
  if (a.endDate < b.startDate || b.endDate < a.startDate) return false;
  // Two different halves of the same single day do not overlap.
  const sameSingleDay =
    a.startDate === a.endDate && b.startDate === b.endDate && a.startDate === b.startDate;
  if (sameSingleDay && a.partialDay !== 'none' && b.partialDay !== 'none') {
    return a.partialDay === b.partialDay;
  }
  return true;
}

export function evaluateLeaveRequest(input: LeaveRuleInput): LeaveEvaluation {
  const params = input.params ?? SAMPLE_RULE_PARAMS;
  const { request: r, leaveType: type, today } = input;
  const violations: { code: RuleViolationCode; path?: string }[] = [];
  const exceptions: ExceptionReason[] = [];

  if (type === undefined) {
    return {
      route: 'invalid',
      violations: [{ code: 'unknown_leave_type', path: 'leaveTypeId' }],
      exceptions,
      quantity: 0,
      balanceAfter: null,
    };
  }
  if (r.endDate < r.startDate) violations.push({ code: 'end_before_start', path: 'endDate' });
  if (r.partialDay !== 'none') {
    if (!type.allowsPartialDay)
      violations.push({ code: 'partial_day_not_allowed', path: 'partialDay' });
    if (r.startDate !== r.endDate)
      violations.push({ code: 'partial_day_multi_day', path: 'partialDay' });
  }

  const quantity =
    r.endDate < r.startDate ? 0 : workingDays(input.calendar, r.startDate, r.endDate, r.partialDay);
  if (r.endDate >= r.startDate && quantity === 0) {
    violations.push({ code: 'no_working_days', path: 'startDate' });
  }
  if (type.maxConsecutiveDays !== null && quantity > type.maxConsecutiveDays) {
    violations.push({ code: 'exceeds_max_consecutive_days', path: 'endDate' });
  }

  const lead = daysBetween(today, r.startDate);
  if (lead > params.maxDaysAhead) violations.push({ code: 'too_far_ahead', path: 'startDate' });
  if (lead < 0) {
    if (type.requiresApproval) exceptions.push('retroactive');
    else if (-lead > params.noApprovalBackdateDays) {
      violations.push({ code: 'backdated_too_far', path: 'startDate' });
    }
  } else if (lead < type.minNoticeDays) {
    violations.push({ code: 'insufficient_notice', path: 'startDate' });
  }

  if (input.existing.some((x) => overlaps(r, x))) {
    violations.push({ code: 'overlaps_existing_request', path: 'startDate' });
  }

  let balanceAfter: number | null = null;
  if (type.tracksBalance) {
    if (input.balance === undefined) {
      // The HRIS could not give a balance for that period: do not guess, let HR check.
      exceptions.push('insufficient_balance');
    } else {
      balanceAfter = input.balance.available - quantity;
      if (balanceAfter < 0) exceptions.push('insufficient_balance');
    }
  }
  if (type.requiresApproval && !input.hasApprover) exceptions.push('no_approver');

  const route: LeaveRoute =
    violations.length > 0
      ? 'invalid'
      : exceptions.length > 0
        ? 'hr_exception'
        : type.requiresApproval
          ? 'manager'
          : 'auto_approved';
  return { route, violations, exceptions, quantity, balanceAfter };
}
