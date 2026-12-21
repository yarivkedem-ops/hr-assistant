import type { EmployeeId } from '@hr/hris';
import type { OutboxEventInput } from '@hr/notifications';
import type { OwnerKind, Visibility } from './templates';

/** Why HR cancelled a case: a fixed code, never free text. */
export const cancelReasons = ['opened_by_mistake', 'hire_withdrawn', 'duplicate', 'other'] as const;
export type CancelReason = (typeof cancelReasons)[number];

export interface OnboardingCase {
  readonly caseId: string;
  readonly employeeId: EmployeeId;
  readonly hrScope: string;
  readonly templateId: string;
  readonly templateVersion: number;
  readonly startDate: string;
  readonly status: 'open' | 'completed' | 'cancelled';
  readonly createdByOid: string;
  readonly createdAt: string;
  readonly completedAt: string | null;
  readonly cancelledAt: string | null;
  readonly cancelReason: CancelReason | null;
}

export interface OnboardingTask {
  readonly taskId: string;
  readonly caseId: string;
  readonly taskKey: string;
  readonly ownerKind: OwnerKind;
  readonly ownerEmployeeId: EmployeeId | null;
  readonly visibility: Visibility;
  readonly dueDate: string;
  readonly status: 'open' | 'done';
  readonly completedByOid: string | null;
  readonly completedAt: string | null;
  readonly reminderSentAt: string | null;
  readonly overdueNotifiedAt: string | null;
}

export type NewOnboardingTask = Pick<
  OnboardingTask,
  'taskKey' | 'ownerKind' | 'ownerEmployeeId' | 'visibility' | 'dueDate'
>;

/** Raised by `insertCase` when the person already has an open case. */
export class OpenCaseExistsError extends Error {
  constructor() {
    super('open onboarding case exists');
    this.name = 'OpenCaseExistsError';
  }
}

export interface OnboardingTx {
  insertCase(
    c: Pick<
      OnboardingCase,
      'employeeId' | 'hrScope' | 'templateId' | 'templateVersion' | 'startDate' | 'createdByOid'
    >,
  ): Promise<OnboardingCase>;
  insertTasks(caseId: string, tasks: readonly NewOnboardingTask[]): Promise<OnboardingTask[]>;
  getCase(caseId: string, options?: { readonly lock?: boolean }): Promise<OnboardingCase | null>;
  getTask(taskId: string, options?: { readonly lock?: boolean }): Promise<OnboardingTask | null>;
  listTasks(caseId: string): Promise<OnboardingTask[]>;
  listCases(
    filter: {
      readonly scopes?: readonly string[];
      readonly employeeIds?: readonly EmployeeId[];
      readonly status: OnboardingCase['status'];
    },
    limit: number,
  ): Promise<OnboardingCase[]>;
  completeTask(taskId: string, byOid: string): Promise<OnboardingTask>;
  completeCase(caseId: string): Promise<OnboardingCase>;
  /** Cancels an open case. Its tasks stay as they are and get no more reminders. */
  cancelCase(caseId: string, byOid: string, reason: CancelReason): Promise<OnboardingCase>;
  /** Open tasks of open cases due on or before `until` that still need a reminder or overdue notice. */
  tasksNeedingNotice(
    today: string,
    until: string,
  ): Promise<{ task: OnboardingTask; case: OnboardingCase }[]>;
  markReminded(taskId: string): Promise<void>;
  /** Points a manager task at the employee's current manager (null = none). */
  setTaskOwner(taskId: string, ownerEmployeeId: EmployeeId | null): Promise<void>;
  markOverdueNotified(taskId: string): Promise<void>;
  enqueue(events: readonly OutboxEventInput[]): Promise<void>;
}

export interface OnboardingStore {
  transaction<T>(work: (tx: OnboardingTx) => Promise<T>): Promise<T>;
}
