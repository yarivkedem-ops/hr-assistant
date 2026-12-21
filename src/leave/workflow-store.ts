import type { EmployeeId, LeaveRequestStatus } from '@hr/hris';
import type { OutboxEventInput } from '@hr/notifications';
import type { ExceptionReason } from './rules';

/**
 * Local workflow state for leave (ADR-002): a request before it reaches the HRIS.
 *
 *   draft ──confirm──▶ submitted        (sent to the HRIS; hrisRequestId set)
 *     │      └───────▶ hr_review ──HR approve──▶ submitted
 *     │                    └──────HR reject───▶ hr_rejected
 *     └──discard / expiry──▶ discarded
 */
export const draftStatuses = [
  'draft',
  'submitted',
  'hr_review',
  'hr_rejected',
  'discarded',
] as const;
export type DraftStatus = (typeof draftStatuses)[number];

export interface LeaveDraft {
  readonly draftId: string;
  readonly ownerOid: string;
  readonly employeeId: EmployeeId;
  readonly leaveTypeId: string;
  readonly startDate: string;
  readonly endDate: string;
  readonly partialDay: 'none' | 'first_half' | 'second_half';
  readonly quantity: number;
  readonly route: 'manager' | 'hr_exception' | 'auto_approved';
  readonly exceptions: readonly ExceptionReason[];
  readonly status: DraftStatus;
  /** Department the HR review belongs to (set when routed to HR). */
  readonly hrScope: string | null;
  /** The employee's comment, held only while in HR review (decision M4-3). */
  readonly comment: string | null;
  readonly hrisRequestId: string | null;
  readonly decidedByOid: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly expiresAt: string;
}

export type NewLeaveDraft = Pick<
  LeaveDraft,
  | 'ownerOid'
  | 'employeeId'
  | 'leaveTypeId'
  | 'startDate'
  | 'endDate'
  | 'partialDay'
  | 'quantity'
  | 'route'
  | 'exceptions'
  | 'expiresAt'
>;

export type DraftPatch = Partial<
  Pick<LeaveDraft, 'status' | 'hrScope' | 'comment' | 'hrisRequestId' | 'decidedByOid'>
>;

/** HRIS statuses a watch can hold; the first two are still waiting for a decision. */
export const watchStatuses = [
  'pending_approval',
  'needs_information',
  'approved',
  'rejected',
  'cancelled',
] as const satisfies readonly LeaveRequestStatus[];
export type WatchStatus = (typeof watchStatuses)[number];
export const isOpenStatus = (s: WatchStatus): boolean =>
  s === 'pending_approval' || s === 'needs_information';

/** A request this app sent to the HRIS and still follows (status sync, ADR-012 case 2). */
export interface StatusWatch {
  readonly leaveRequestId: string;
  readonly employeeId: EmployeeId;
  readonly lastStatus: WatchStatus;
  readonly createdAt: string;
}

/** Operations inside one database transaction. */
export interface LeaveWorkflowTx {
  insertDraft(draft: NewLeaveDraft): Promise<LeaveDraft>;
  /** `lock` takes a row lock until the transaction ends (serializes confirm/decide). */
  getDraft(draftId: string, options?: { readonly lock?: boolean }): Promise<LeaveDraft | null>;
  updateDraft(draftId: string, patch: DraftPatch): Promise<LeaveDraft>;
  listHrReview(scopes: readonly string[], limit: number): Promise<LeaveDraft[]>;
  /** The owner's drafts in the given statuses, newest first. */
  listByOwner(
    employeeId: EmployeeId,
    statuses: readonly DraftStatus[],
    limit: number,
  ): Promise<LeaveDraft[]>;
  enqueue(events: readonly OutboxEventInput[]): Promise<void>;

  /** Starts following a request (no-op if already followed). A final status closes it. */
  watchStatus(w: {
    readonly leaveRequestId: string;
    readonly employeeId: EmployeeId;
    readonly status: WatchStatus;
  }): Promise<void>;
  /**
   * Records a status this app now knows. With `from`, only if the stored status is still
   * `from` (compare-and-set). Returns false when nothing was updated. A final status closes it.
   */
  recordStatus(leaveRequestId: string, to: WatchStatus, from?: WatchStatus): Promise<boolean>;
  /**
   * Open watches due for a check, skipping rows other workers hold. Each is pushed back by
   * `leaseMs`, so a crash mid-check only delays it.
   */
  claimStatusChecks(limit: number, leaseMs: number): Promise<StatusWatch[]>;
  /** Stops following a request (gone from the HRIS, or too old). */
  closeWatch(leaveRequestId: string): Promise<void>;
}

export interface LeaveWorkflowStore {
  transaction<T>(work: (tx: LeaveWorkflowTx) => Promise<T>): Promise<T>;
}
