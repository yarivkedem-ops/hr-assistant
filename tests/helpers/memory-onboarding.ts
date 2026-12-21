import { randomUUID } from 'node:crypto';
import type { OutboxEventInput } from '@hr/notifications';
import {
  OpenCaseExistsError,
  type NewOnboardingTask,
  type OnboardingCase,
  type OnboardingStore,
  type OnboardingTask,
  type OnboardingTx,
} from '@hr/onboarding';

/** In-memory onboarding store for unit tests (commit on success, rollback on error). */
export class MemoryOnboardingStore implements OnboardingStore {
  cases = new Map<string, OnboardingCase>();
  tasks = new Map<string, OnboardingTask>();
  events: OutboxEventInput[] = [];
  #queue: Promise<unknown> = Promise.resolve();

  transaction<T>(work: (tx: OnboardingTx) => Promise<T>): Promise<T> {
    const run = this.#queue.then(async () => {
      const cases = new Map(this.cases);
      const tasks = new Map(this.tasks);
      const events: OutboxEventInput[] = [];
      const now = () => new Date().toISOString();
      const tx: OnboardingTx = {
        insertCase: (c) => {
          if (
            [...cases.values()].some((x) => x.employeeId === c.employeeId && x.status === 'open')
          ) {
            return Promise.reject(new OpenCaseExistsError());
          }
          const row: OnboardingCase = {
            ...c,
            caseId: randomUUID(),
            status: 'open',
            createdAt: now(),
            completedAt: null,
            cancelledAt: null,
            cancelReason: null,
          };
          cases.set(row.caseId, row);
          return Promise.resolve(row);
        },
        insertTasks: (caseId: string, list: readonly NewOnboardingTask[]) => {
          const rows = list.map((t): OnboardingTask => ({
            ...t,
            taskId: randomUUID(),
            caseId,
            status: 'open',
            completedByOid: null,
            completedAt: null,
            reminderSentAt: null,
            overdueNotifiedAt: null,
          }));
          for (const r of rows) tasks.set(r.taskId, r);
          return Promise.resolve(rows);
        },
        getCase: (id) => Promise.resolve(cases.get(id) ?? null),
        getTask: (id) => Promise.resolve(tasks.get(id) ?? null),
        listTasks: (caseId) =>
          Promise.resolve(
            [...tasks.values()]
              .filter((t) => t.caseId === caseId)
              .sort(
                (a, b) => a.dueDate.localeCompare(b.dueDate) || a.taskKey.localeCompare(b.taskKey),
              ),
          ),
        listCases: (f, limit) =>
          Promise.resolve(
            [...cases.values()]
              .filter((c) => c.status === f.status)
              .filter((c) => f.scopes === undefined || f.scopes.includes(c.hrScope))
              .filter((c) => f.employeeIds === undefined || f.employeeIds.includes(c.employeeId))
              .slice(0, limit),
          ),
        completeTask: (id, byOid) => {
          const t = {
            ...(tasks.get(id) as OnboardingTask),
            status: 'done' as const,
            completedByOid: byOid,
            completedAt: now(),
          };
          tasks.set(id, t);
          return Promise.resolve(t);
        },
        completeCase: (id) => {
          const c = {
            ...(cases.get(id) as OnboardingCase),
            status: 'completed' as const,
            completedAt: now(),
          };
          cases.set(id, c);
          return Promise.resolve(c);
        },
        cancelCase: (id, _byOid, reason) => {
          const cur = cases.get(id);
          if (cur?.status !== 'open') return Promise.reject(new Error('case not open'));
          const c = {
            ...cur,
            status: 'cancelled' as const,
            cancelledAt: now(),
            cancelReason: reason,
          };
          cases.set(id, c);
          return Promise.resolve(c);
        },
        tasksNeedingNotice: (today, until) =>
          Promise.resolve(
            [...tasks.values()]
              .filter(
                (t) =>
                  t.status === 'open' &&
                  cases.get(t.caseId)?.status === 'open' &&
                  t.dueDate <= until,
              )
              .filter((t) =>
                t.dueDate < today ? t.overdueNotifiedAt === null : t.reminderSentAt === null,
              )
              .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
              .map((task) => ({ task, case: cases.get(task.caseId) as OnboardingCase })),
          ),
        markReminded: (id) => {
          tasks.set(id, { ...(tasks.get(id) as OnboardingTask), reminderSentAt: now() });
          return Promise.resolve();
        },
        setTaskOwner: (id, ownerEmployeeId) => {
          tasks.set(id, { ...(tasks.get(id) as OnboardingTask), ownerEmployeeId });
          return Promise.resolve();
        },
        markOverdueNotified: (id) => {
          tasks.set(id, { ...(tasks.get(id) as OnboardingTask), overdueNotifiedAt: now() });
          return Promise.resolve();
        },
        enqueue: (es) => {
          events.push(...es);
          return Promise.resolve();
        },
      };
      const result = await work(tx);
      this.cases = cases;
      this.tasks = tasks;
      this.events.push(...events);
      return result;
    });
    this.#queue = run.catch(() => undefined);
    return run;
  }
}
