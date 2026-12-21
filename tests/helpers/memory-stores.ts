import { randomUUID } from 'node:crypto';
import type {
  BeginResult,
  IdempotencyOutcome,
  IdempotencyScope,
  IdempotencyStore,
} from '@hr/idempotency';
import type {
  DraftPatch,
  DraftStatus,
  LeaveDraft,
  LeaveWorkflowStore,
  LeaveWorkflowTx,
  NewLeaveDraft,
  StatusWatch,
  WatchStatus,
} from '@hr/leave';
import type { OutboxEventInput, OutboxStore, PendingNotification } from '@hr/notifications';
import type { EmployeeId } from '@hr/hris';

interface StoredEvent extends OutboxEventInput {
  readonly eventId: string;
  attempts: number;
  dispatched: boolean;
  lastError: string | null;
}

/**
 * In-memory leave workflow + outbox for unit tests. A transaction works on copies and
 * commits only if the work succeeds, mirroring PostgreSQL rollback semantics.
 */
export class MemoryWorkflowStore implements LeaveWorkflowStore, OutboxStore {
  drafts = new Map<string, LeaveDraft>();
  events: StoredEvent[] = [];
  /** Status watches (leave status sync). `nextCheckAt` in ms; 0 = due now. */
  watches = new Map<string, StatusWatch & { nextCheckAt: number; closed: boolean }>();

  /** Makes every open watch due now (a later run in a test). */
  makeWatchesDue(): void {
    for (const w of this.watches.values()) w.nextCheckAt = 0;
  }
  #queue: Promise<unknown> = Promise.resolve();

  transaction<T>(work: (tx: LeaveWorkflowTx) => Promise<T>): Promise<T> {
    // Serialize transactions (row locks in PostgreSQL).
    const run = this.#queue.then(async () => {
      const drafts = new Map(this.drafts);
      const watches = new Map([...this.watches].map(([k, v]) => [k, { ...v }]));
      const events: StoredEvent[] = [];
      const open = (st: WatchStatus) => st === 'pending_approval' || st === 'needs_information';
      const now = () => new Date().toISOString();
      const tx: LeaveWorkflowTx = {
        insertDraft: (d: NewLeaveDraft) => {
          const draft: LeaveDraft = {
            ...d,
            draftId: randomUUID(),
            status: 'draft',
            hrScope: null,
            comment: null,
            hrisRequestId: null,
            decidedByOid: null,
            createdAt: now(),
            updatedAt: now(),
          };
          drafts.set(draft.draftId, draft);
          return Promise.resolve(draft);
        },
        getDraft: (id: string) => Promise.resolve(drafts.get(id) ?? null),
        updateDraft: (id: string, patch: DraftPatch) => {
          const cur = drafts.get(id);
          if (cur === undefined) return Promise.reject(new Error('draft not found'));
          const next = { ...cur, ...patch, updatedAt: now() };
          if (next.comment !== null && next.status !== 'hr_review') {
            return Promise.reject(new Error('check violation: comment only in review'));
          }
          drafts.set(id, next);
          return Promise.resolve(next);
        },
        listHrReview: (scopes: readonly string[], limit: number) =>
          Promise.resolve(
            [...drafts.values()]
              .filter(
                (d) => d.status === 'hr_review' && d.hrScope !== null && scopes.includes(d.hrScope),
              )
              .slice(0, limit),
          ),
        listByOwner: (employeeId: EmployeeId, statuses: readonly DraftStatus[], limit: number) =>
          Promise.resolve(
            [...drafts.values()]
              .filter((d) => d.employeeId === employeeId && statuses.includes(d.status))
              .slice(0, limit),
          ),
        enqueue: (es: readonly OutboxEventInput[]) => {
          for (const e of es)
            events.push({
              ...e,
              eventId: randomUUID(),
              attempts: 0,
              dispatched: false,
              lastError: null,
            });
          return Promise.resolve();
        },
        watchStatus: (w) => {
          if (!watches.has(w.leaveRequestId))
            watches.set(w.leaveRequestId, {
              leaveRequestId: w.leaveRequestId,
              employeeId: w.employeeId,
              lastStatus: w.status,
              createdAt: now(),
              nextCheckAt: 0,
              closed: !open(w.status),
            });
          return Promise.resolve();
        },
        recordStatus: (id, to, from) => {
          const w = watches.get(id);
          if (
            w === undefined ||
            w.lastStatus === to ||
            (from !== undefined && w.lastStatus !== from)
          )
            return Promise.resolve(false);
          watches.set(id, { ...w, lastStatus: to, closed: !open(to) ? true : false });
          return Promise.resolve(true);
        },
        claimStatusChecks: (limit, leaseMs) => {
          const due = [...watches.values()]
            .filter((w) => !w.closed && w.nextCheckAt <= Date.now())
            .slice(0, limit);
          for (const w of due) w.nextCheckAt = Date.now() + leaseMs;
          return Promise.resolve(
            due.map(({ leaveRequestId, employeeId, lastStatus, createdAt }) => ({
              leaveRequestId,
              employeeId,
              lastStatus,
              createdAt,
            })),
          );
        },
        closeWatch: (id) => {
          const w = watches.get(id);
          if (w !== undefined) w.closed = true;
          return Promise.resolve();
        },
      };
      const result = await work(tx);
      this.drafts = drafts;
      this.watches = watches;
      this.events.push(...events);
      return result;
    });
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async processBatch(
    limit: number,
    handle: (n: PendingNotification) => Promise<'delivered' | { readonly error: string }>,
  ): Promise<number> {
    const due = this.events.filter((e) => !e.dispatched).slice(0, limit);
    for (const e of due) {
      const { attempts, dispatched: _d, lastError: _l, ...rest } = e;
      const outcome = await handle({ ...rest, attempts });
      if (outcome === 'delivered') e.dispatched = true;
      else {
        e.attempts += 1;
        e.lastError = outcome.error;
      }
    }
    return due.length;
  }

  pending(): StoredEvent[] {
    return this.events.filter((e) => !e.dispatched);
  }
}

export class MemoryIdempotencyStore implements IdempotencyStore {
  readonly records = new Map<
    string,
    { scope: IdempotencyScope; state: 'in_progress' | 'completed'; outcome?: IdempotencyOutcome }
  >();

  #id(s: IdempotencyScope): string {
    return `${s.actorOid}\u0000${s.key}`;
  }

  begin(s: IdempotencyScope): Promise<BeginResult> {
    const existing = this.records.get(this.#id(s));
    if (existing === undefined) {
      this.records.set(this.#id(s), { scope: s, state: 'in_progress' });
      return Promise.resolve({ kind: 'started' });
    }
    if (existing.scope.operation !== s.operation || existing.scope.requestHash !== s.requestHash) {
      return Promise.resolve({ kind: 'mismatch' });
    }
    if (existing.state === 'in_progress' || existing.outcome === undefined) {
      return Promise.resolve({ kind: 'in_progress' });
    }
    return Promise.resolve({ kind: 'replay', outcome: existing.outcome });
  }

  complete(s: IdempotencyScope, outcome: IdempotencyOutcome): Promise<void> {
    this.records.set(this.#id(s), { scope: s, state: 'completed', outcome });
    return Promise.resolve();
  }

  release(s: IdempotencyScope): Promise<void> {
    const r = this.records.get(this.#id(s));
    if (r?.state === 'in_progress') this.records.delete(this.#id(s));
    return Promise.resolve();
  }
}
