import { randomUUID } from 'node:crypto';
import type { HRISProvider } from '@hr/hris';
import type { OutboxEventInput } from '@hr/notifications';
import {
  isOpenStatus,
  watchStatuses,
  type LeaveWorkflowStore,
  type StatusWatch,
  type WatchStatus,
} from './workflow-store';

export interface LeaveStatusSyncDeps {
  readonly hris: HRISProvider;
  readonly store: LeaveWorkflowStore;
  readonly now: () => Date;
  /** How long a checked request waits before its next check. */
  readonly intervalMs: number;
  /** Requests checked per run. */
  readonly batchSize?: number;
  /** A request still undecided after this many days is no longer followed. */
  readonly maxAgeDays?: number;
}

export interface StatusSyncResult {
  readonly checked: number;
  /** Status changes recorded (each notifies the employee, except a return to pending). */
  readonly changed: number;
  /** Requests no longer followed (final status, gone from the HRIS, or too old). */
  readonly closed: number;
  /** Checks that failed (HRIS unavailable); they are retried on a later run. */
  readonly failed: number;
}

/** What the employee is told when the HRIS reports a new status. */
const EVENT_FOR: Readonly<Record<WatchStatus, OutboxEventInput['eventType'] | null>> = {
  pending_approval: null,
  needs_information: 'leave.information_requested',
  approved: 'leave.approved',
  rejected: 'leave.rejected',
  cancelled: 'leave.cancelled_in_hris',
};

const isWatchStatus = (s: string): s is WatchStatus =>
  (watchStatuses as readonly string[]).includes(s);

/**
 * Follows leave requests that wait for a decision in the HRIS (ADR-012 case 2, where the
 * manager decides in the HRIS's own UI) and notifies the employee when the status changes.
 * The HRIS stays the system of record: this reads it and never writes to it.
 *
 * HRIS calls happen outside any database transaction (threat model R6). A status is recorded
 * with compare-and-set, so two workers, or an in-app decision that already recorded the
 * same change, never notify twice.
 */
export class LeaveStatusSync {
  readonly #d: LeaveStatusSyncDeps;

  constructor(deps: LeaveStatusSyncDeps) {
    this.#d = deps;
  }

  async run(): Promise<StatusSyncResult> {
    const correlationId = `status-sync-${randomUUID()}`;
    const due = await this.#d.store.transaction((tx) =>
      tx.claimStatusChecks(this.#d.batchSize ?? 50, this.#d.intervalMs),
    );
    let changed = 0;
    let closed = 0;
    let failed = 0;
    for (const watch of due) {
      const outcome = await this.#check(watch, correlationId);
      if (outcome === 'changed' || outcome === 'changed_closed') changed += 1;
      if (outcome === 'closed' || outcome === 'changed_closed') closed += 1;
      if (outcome === 'failed') failed += 1;
    }
    return { checked: due.length, changed, closed, failed };
  }

  async #check(
    watch: StatusWatch,
    correlationId: string,
  ): Promise<'unchanged' | 'changed' | 'changed_closed' | 'closed' | 'failed'> {
    const res = await this.#d.hris.getLeaveRequest(watch.leaveRequestId, { correlationId });
    if (!res.ok) {
      if (res.error === 'not_found') {
        await this.#d.store.transaction((tx) => tx.closeWatch(watch.leaveRequestId));
        return 'closed';
      }
      return 'failed';
    }
    const status = res.data.status;
    if (!isWatchStatus(status) || status === watch.lastStatus) {
      if (this.#tooOld(watch)) {
        await this.#d.store.transaction((tx) => tx.closeWatch(watch.leaveRequestId));
        return 'closed';
      }
      return 'unchanged';
    }
    const recorded = await this.#d.store.transaction(async (tx) => {
      // Compare-and-set: if someone recorded a change first, they also notified.
      if (!(await tx.recordStatus(watch.leaveRequestId, status, watch.lastStatus))) return false;
      const eventType = EVENT_FOR[status];
      if (eventType !== null)
        await tx.enqueue([
          {
            eventType,
            recipient: { kind: 'employee', employeeId: watch.employeeId },
            leaveRequestId: watch.leaveRequestId,
            correlationId,
          },
        ]);
      return true;
    });
    if (!recorded) return 'unchanged';
    return isOpenStatus(status) ? 'changed' : 'changed_closed';
  }

  #tooOld(watch: StatusWatch): boolean {
    const maxAgeMs = (this.#d.maxAgeDays ?? 180) * 86_400_000;
    return this.#d.now().getTime() - Date.parse(watch.createdAt) > maxAgeMs;
  }
}
