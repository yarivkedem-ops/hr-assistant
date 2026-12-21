import type { EmployeeId } from '@hr/hris';

export const outboxEventTypes = [
  'leave.approval_requested',
  'leave.submitted',
  'leave.auto_approved',
  'leave.approved',
  'leave.rejected',
  'leave.information_requested',
  'leave.cancelled',
  'leave.exception_raised',
  'leave.exception_rejected',
  /** The HRIS cancelled a request (not the employee); sent to the employee. */
  'leave.cancelled_in_hris',
  'onboarding.case_opened',
  'onboarding.task_due_soon',
  'onboarding.task_overdue',
  'onboarding.case_completed',
  'onboarding.case_cancelled',
] as const;
export type OutboxEventType = (typeof outboxEventTypes)[number];

export type Recipient =
  | { readonly kind: 'employee'; readonly employeeId: EmployeeId }
  /** The HR team responsible for a scope (department). */
  | { readonly kind: 'hr_queue'; readonly scope: string };

/** A notification to deliver. IDs and an event type only — the sink renders the content. */
export interface OutboxEventInput {
  readonly eventType: OutboxEventType;
  readonly recipient: Recipient;
  readonly leaveRequestId?: string;
  readonly draftId?: string;
  readonly caseId?: string;
  readonly taskId?: string;
  readonly correlationId: string;
}

export interface PendingNotification extends OutboxEventInput {
  readonly eventId: string;
  readonly attempts: number;
}

/**
 * Delivers one notification (Teams in M5). Throws on failure; the dispatcher retries with
 * backoff. Implementations look up any display content themselves, under authorization.
 */
export interface NotificationSink {
  readonly name: string;
  deliver(notification: PendingNotification): Promise<void>;
}

export interface OutboxStore {
  /**
   * Claims up to `limit` due notifications (skipping rows other workers hold), calls
   * `handle` for each and records success or a retry with backoff, in one transaction.
   */
  processBatch(
    limit: number,
    handle: (n: PendingNotification) => Promise<'delivered' | { readonly error: string }>,
  ): Promise<number>;
}
