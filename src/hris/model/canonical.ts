import { z } from 'zod';
import type { EmployeeId, EntraObjectId } from '../interfaces/ids';

/**
 * Canonical HR model (ADR-006). The minimum fields the assistant needs, independent of any
 * HRIS vendor. Every record carries where it came from (`externalSystemId`,
 * `externalRecordId`) and whether it is synthetic (`isMock`). These objects are read from
 * the HRIS on demand and are never persisted by this application (ADR-002).
 *
 * Deliberately absent: email (never an identity key), national ID, salary, address,
 * personal phone, date of birth, and any health detail of sick leave. Free-text comments
 * (PRD §5.1) belong to the HRIS record; they are passed through, never logged or stored here.
 */

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ISO_DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

export const employeeIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/, 'invalid employee ID')
  .transform((v) => v as EmployeeId);
export const entraObjectIdSchema = z
  .string()
  .regex(GUID, 'must be a lowercase Entra object ID (GUID)')
  .transform((v) => v as EntraObjectId);
/** Calendar date without time zone, `YYYY-MM-DD`. */
export const isoDateSchema = z
  .string()
  .regex(ISO_DATE, 'must be a YYYY-MM-DD date')
  .refine(
    (v) =>
      !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) &&
      new Date(`${v}T00:00:00Z`).toISOString().startsWith(v),
    'not a real calendar date',
  );
export const timestampSchema = z.iso.datetime({ offset: false });

/** Provenance carried by every canonical record. */
const sourced = {
  externalSystemId: z.string().min(1).max(64),
  externalRecordId: z.string().min(1).max(128),
  isMock: z.boolean(),
};

/** Localized display text (Hebrew and English UI, PRD §12). */
export const localizedTextSchema = z.object({
  he: z.string().min(1).max(200),
  en: z.string().min(1).max(200),
});

// --- People -------------------------------------------------------------------

export const employmentStatuses = ['pre_hire', 'active', 'on_leave', 'terminated'] as const;
export const employmentStatusSchema = z.enum(employmentStatuses);
export type EmploymentStatus = z.infer<typeof employmentStatusSchema>;

export const employeeSchema = z.object({
  ...sourced,
  employeeId: employeeIdSchema,
  /** Null for people who have no Entra account yet (e.g. pre-hires). */
  entraObjectId: entraObjectIdSchema.nullable(),
  displayName: z.string().min(1).max(200),
  jobTitle: z.string().min(1).max(200),
  departmentId: z.string().min(1).max(64),
  departmentName: localizedTextSchema,
  managerId: employeeIdSchema.nullable(),
  employmentStatus: employmentStatusSchema,
  hireDate: isoDateSchema,
});
export type Employee = z.infer<typeof employeeSchema>;

export const managerRelationSchema = z.object({
  ...sourced,
  employeeId: employeeIdSchema,
  managerId: employeeIdSchema,
  relation: z.literal('direct'),
});
export type ManagerRelation = z.infer<typeof managerRelationSchema>;

export const employmentStatusInfoSchema = z.object({
  ...sourced,
  employeeId: employeeIdSchema,
  status: employmentStatusSchema,
  effectiveFrom: isoDateSchema,
});
export type EmploymentStatusInfo = z.infer<typeof employmentStatusInfoSchema>;

/** The identity-mapping answer: who an Entra user is in the HRIS. */
export const employeeRefSchema = z.object({
  ...sourced,
  employeeId: employeeIdSchema,
  employmentStatus: employmentStatusSchema,
});
export type EmployeeRef = z.infer<typeof employeeRefSchema>;

// --- Leave --------------------------------------------------------------------

export const leaveUnits = ['day', 'hour'] as const;
export const leaveUnitSchema = z.enum(leaveUnits);

/**
 * A leave type together with its policy parameters. In the mock these are SAMPLE values
 * (`isSample: true`), not company policy (blocker B6).
 */
export const leaveTypeSchema = z.object({
  ...sourced,
  leaveTypeId: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/),
  name: localizedTextSchema,
  unit: leaveUnitSchema,
  allowsPartialDay: z.boolean(),
  tracksBalance: z.boolean(),
  /** Minimum notice in calendar days (0 = none). */
  minNoticeDays: z.number().int().min(0).max(365),
  /** Longest single request in working days (null = no limit). */
  maxConsecutiveDays: z.number().int().min(1).max(366).nullable(),
  /** Whether the HRIS lets a balance go below zero (the assistant still routes that to HR). */
  allowsNegativeBalance: z.boolean(),
  requiresApproval: z.boolean(),
  isSample: z.boolean(),
});
export type LeaveType = z.infer<typeof leaveTypeSchema>;

export const leaveBalanceSchema = z.object({
  ...sourced,
  employeeId: employeeIdSchema,
  leaveTypeId: z.string().min(1),
  unit: leaveUnitSchema,
  /** For the current balance period. Quantities are in `unit`, with halves allowed. */
  entitlement: z.number().min(0),
  used: z.number().min(0),
  pending: z.number().min(0),
  /** entitlement − used − pending; may be negative where the HRIS allows it. */
  available: z.number(),
  periodStart: isoDateSchema,
  periodEnd: isoDateSchema,
  asOf: timestampSchema,
});
export type LeaveBalance = z.infer<typeof leaveBalanceSchema>;

export const holidaySchema = z.object({
  date: isoDateSchema,
  name: localizedTextSchema,
  /** Half working day (e.g. a holiday eve) rather than a day off. */
  halfDay: z.boolean(),
});

export const leaveCalendarSchema = z.object({
  ...sourced,
  from: isoDateSchema,
  to: isoDateSchema,
  /** ISO weekdays that are working days: 1 = Monday … 7 = Sunday. */
  workingWeekdays: z.array(z.number().int().min(1).max(7)).min(1).max(7),
  holidays: z.array(holidaySchema),
  isSample: z.boolean(),
});
export type LeaveCalendar = z.infer<typeof leaveCalendarSchema>;

/**
 * Canonical leave statuses (PRD §5.1). `draft` exists only in this application's own
 * workflow (before confirmation); an HRIS record starts at `pending_approval` (or
 * `approved` when no approval is required).
 */
export const leaveRequestStatuses = [
  'draft',
  'pending_approval',
  'needs_information',
  'approved',
  'rejected',
  'cancelled',
] as const;
export const leaveRequestStatusSchema = z.enum(leaveRequestStatuses);
export type LeaveRequestStatus = z.infer<typeof leaveRequestStatusSchema>;

export const partialDays = ['none', 'first_half', 'second_half'] as const;
export const partialDaySchema = z.enum(partialDays);

export const leaveDecisions = ['approve', 'reject', 'request_information'] as const;
export const leaveDecisionSchema = z.enum(leaveDecisions);
export type LeaveDecision = z.infer<typeof leaveDecisionSchema>;

/** One entry of a request's history. History is append-only and never deleted. */
export const leaveHistoryEntrySchema = z.object({
  at: timestampSchema,
  /** Who acted; null for system transitions. */
  actorEmployeeId: employeeIdSchema.nullable(),
  action: z.enum([
    'submitted',
    'approved',
    'rejected',
    'information_requested',
    'resubmitted',
    'cancelled',
  ]),
  toStatus: leaveRequestStatusSchema,
  /** Optional note entered with this step (e.g. what information is needed). */
  comment: z.string().max(500).nullable(),
});

export const leaveRequestSchema = z.object({
  ...sourced,
  leaveRequestId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/),
  employeeId: employeeIdSchema,
  leaveTypeId: z.string().min(1),
  startDate: isoDateSchema,
  endDate: isoDateSchema,
  /** Applies to single-day requests only. */
  partialDay: partialDaySchema,
  /** Working-day quantity as computed by the HRIS from its calendar. */
  quantity: z.number().min(0),
  unit: leaveUnitSchema,
  status: leaveRequestStatusSchema,
  /** The approver the HRIS routes to (the direct manager); null when none applies. */
  approverId: employeeIdSchema.nullable(),
  /** The employee's optional comment (free text, HRIS-owned). */
  comment: z.string().max(500).nullable(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
  history: z.array(leaveHistoryEntrySchema).min(1),
});
export type LeaveRequest = z.infer<typeof leaveRequestSchema>;

/** Input for creating a request. */
export const newLeaveRequestSchema = z
  .object({
    employeeId: employeeIdSchema,
    leaveTypeId: z.string().min(1).max(32),
    startDate: isoDateSchema,
    endDate: isoDateSchema,
    partialDay: partialDaySchema.default('none'),
    comment: z.string().trim().max(500).optional(),
  })
  .refine((r) => r.startDate <= r.endDate, {
    error: 'endDate must not be before startDate',
    path: ['endDate'],
  })
  .refine((r) => r.partialDay === 'none' || r.startDate === r.endDate, {
    error: 'a partial day applies to single-day requests only',
    path: ['partialDay'],
  });
export type NewLeaveRequest = z.input<typeof newLeaveRequestSchema>;

export const leaveDecisionInputSchema = z
  .object({
    decision: leaveDecisionSchema,
    deciderId: employeeIdSchema,
    comment: z.string().trim().max(500).optional(),
  })
  .refine((d) => d.decision !== 'request_information' || (d.comment ?? '') !== '', {
    error: 'say which information is needed',
    path: ['comment'],
  });
export type LeaveDecisionInput = z.input<typeof leaveDecisionInputSchema>;
