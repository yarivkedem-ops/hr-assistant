import { z } from 'zod';
import type { Action, Relation, Resource } from '@hr/authorization';
import type { EmployeeId, HRISProvider, HrisResult } from '@hr/hris';
import type { AuthenticatedActor } from '@hr/identity';
import { addDays, businessDate, daysBetween } from '@hr/leave';
import type { OutboxEventInput, Recipient } from '@hr/notifications';
import { currentCorrelationId } from '@hr/observability';
import { AppError, parseOrThrow } from '@hr/shared';
import {
  cancelReasons,
  OpenCaseExistsError,
  type OnboardingCase,
  type OnboardingStore,
  type OnboardingTask,
} from './store';
import { findTemplate, selectTemplate, type OwnerKind, type Visibility } from './templates';

/** Authorizes one action on one record (audited) and resolves with the granting relation. */
export type Gate = (
  action: Action,
  resource: Resource,
  options?: { denyAs?: 403 | 404 },
) => Promise<Relation>;

export interface TaskView {
  readonly taskId: string;
  readonly taskKey: string;
  readonly title: { readonly he: string; readonly en: string };
  readonly ownerKind: OwnerKind;
  readonly ownerEmployeeId: EmployeeId | null;
  readonly visibility: Visibility;
  readonly dueDate: string;
  readonly status: 'open' | 'done';
  readonly overdue: boolean;
  readonly completedAt: string | null;
}

export interface CaseView {
  readonly caseId: string;
  readonly employeeId: EmployeeId;
  readonly startDate: string;
  readonly status: OnboardingCase['status'];
  readonly templateId: string;
  readonly templateVersion: number;
  readonly progress: { readonly done: number; readonly total: number; readonly overdue: number };
  readonly tasks: readonly TaskView[];
  readonly isSample: true;
}

export interface DashboardRow {
  readonly caseId: string;
  readonly employeeId: EmployeeId;
  readonly employeeDisplayName: string;
  readonly startDate: string;
  readonly templateId: string;
  readonly progress: CaseView['progress'];
  readonly overdueTasks: readonly TaskView[];
}

export const cancelCaseInputSchema = z.strictObject({ reason: z.enum(cancelReasons) });

export const openCaseInputSchema = z.strictObject({
  employeeId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/),
  startDate: z.iso.date().optional(),
});

/** Which tasks each relation may see (ON-03). */
const VISIBLE: Readonly<Record<Relation, ReadonlySet<Visibility>>> = {
  self: new Set(['all']),
  directReport: new Set(['all', 'manager_hr']),
  hrScope: new Set(['all', 'manager_hr', 'hr_only']),
  any: new Set(),
};

/** Who may complete a task, by owner kind. */
const COMPLETE_ACTION: Readonly<Record<OwnerKind, Action>> = {
  new_hire: 'onboarding.task.complete_own',
  manager: 'onboarding.task.complete_as_manager',
  hr: 'onboarding.task.complete_hr',
  it: 'onboarding.task.complete_hr',
};

export interface OnboardingServiceDeps {
  readonly hris: HRISProvider;
  readonly store: OnboardingStore;
  readonly now: () => Date;
  readonly timeZone: string;
}

function unwrap<T>(res: HrisResult<T>): T {
  if (res.ok) return res.data;
  if (res.error === 'not_found') throw new AppError('NOT_FOUND');
  if (res.error === 'unavailable' || res.error === 'timeout') {
    throw new AppError('DEPENDENCY_UNAVAILABLE', { reason: 'hris_unavailable' });
  }
  throw new AppError('CONFLICT', { reason: res.code ?? res.error });
}

/**
 * Onboarding (Guide §9): HR opens a case for a (synthetic) new hire from a sample template;
 * tasks have an owner, a due date and a visibility; owners complete them; reminders and
 * overdue notices go to the outbox. This application's own workflow — the HRIS has no
 * onboarding module (capability `onboarding.*` = not_supported).
 */
export class OnboardingService {
  readonly #d: OnboardingServiceDeps;

  constructor(deps: OnboardingServiceDeps) {
    this.#d = deps;
  }

  #today(): string {
    return businessDate(this.#d.now(), this.#d.timeZone);
  }

  #ctx() {
    return { correlationId: currentCorrelationId() ?? 'onboarding' };
  }

  #event(
    eventType: OutboxEventInput['eventType'],
    recipient: Recipient,
    ids: { caseId: string; taskId?: string },
  ): OutboxEventInput {
    return { eventType, recipient, ...ids, correlationId: currentCorrelationId() ?? 'onboarding' };
  }

  #taskView(c: OnboardingCase, t: OnboardingTask): TaskView {
    const template = findTemplate(c.templateId, c.templateVersion);
    const title = template?.tasks.find((x) => x.key === t.taskKey)?.title ?? {
      he: t.taskKey,
      en: t.taskKey,
    };
    return {
      taskId: t.taskId,
      taskKey: t.taskKey,
      title,
      ownerKind: t.ownerKind,
      ownerEmployeeId: t.ownerEmployeeId,
      visibility: t.visibility,
      dueDate: t.dueDate,
      status: t.status,
      overdue: t.status === 'open' && t.dueDate < this.#today(),
      completedAt: t.completedAt,
    };
  }

  #caseView(c: OnboardingCase, tasks: readonly OnboardingTask[], relation: Relation): CaseView {
    const visible = tasks
      .filter((t) => VISIBLE[relation].has(t.visibility))
      .map((t) => this.#taskView(c, t));
    return {
      caseId: c.caseId,
      employeeId: c.employeeId,
      startDate: c.startDate,
      status: c.status,
      templateId: c.templateId,
      templateVersion: c.templateVersion,
      progress: {
        done: visible.filter((t) => t.status === 'done').length,
        total: visible.length,
        overdue: visible.filter((t) => t.overdue).length,
      },
      tasks: [...visible].sort(
        (a, b) => a.dueDate.localeCompare(b.dueDate) || a.taskKey.localeCompare(b.taskKey),
      ),
      isSample: true,
    };
  }

  static #caseResource(c: Pick<OnboardingCase, 'caseId' | 'employeeId' | 'hrScope'>): Resource {
    return {
      type: 'onboarding_case',
      id: c.caseId,
      ownerEmployeeId: c.employeeId,
      hrScope: c.hrScope,
    };
  }

  /** ON-01: HR opens a case for a new hire from the matching sample template. */
  async openCase(actor: AuthenticatedActor, input: unknown, gate: Gate): Promise<CaseView> {
    const body = parseOrThrow(openCaseInputSchema, input);
    const res = await this.#d.hris.getEmployee(body.employeeId as EmployeeId, this.#ctx());
    if (!res.ok && res.error === 'not_found') {
      await gate('onboarding.case.manage', { type: 'onboarding_case' }, { denyAs: 404 });
      throw new AppError('NOT_FOUND');
    }
    const employee = unwrap(res);
    await gate('onboarding.case.manage', {
      type: 'onboarding_case',
      ownerEmployeeId: employee.employeeId,
      hrScope: employee.departmentId,
    });
    if (employee.employmentStatus !== 'pre_hire' && employee.employmentStatus !== 'active') {
      throw new AppError('RULE_VIOLATION', {
        violations: [{ code: 'employee_not_eligible', path: 'employeeId' }],
      });
    }
    const startDate = body.startDate ?? employee.hireDate;
    const offset = daysBetween(this.#today(), startDate);
    if (offset < -30 || offset > 180) {
      throw new AppError('RULE_VIOLATION', {
        violations: [{ code: 'start_date_out_of_range', path: 'startDate' }],
      });
    }
    const managerId =
      unwrap(await this.#d.hris.getManager(employee.employeeId, this.#ctx()))?.managerId ?? null;
    const template = selectTemplate(employee);

    try {
      return await this.#d.store.transaction(async (tx) => {
        const c = await tx.insertCase({
          employeeId: employee.employeeId,
          hrScope: employee.departmentId,
          templateId: template.templateId,
          templateVersion: template.version,
          startDate,
          createdByOid: actor.oid,
        });
        const owner = (kind: OwnerKind): EmployeeId | null =>
          kind === 'new_hire' ? employee.employeeId : kind === 'manager' ? managerId : null;
        const tasks = await tx.insertTasks(
          c.caseId,
          template.tasks.map((t) => ({
            taskKey: t.key,
            ownerKind: t.ownerKind,
            ownerEmployeeId: owner(t.ownerKind),
            visibility: t.visibility,
            dueDate: addDays(startDate, t.dueOffsetDays),
          })),
        );
        await tx.enqueue([
          this.#event(
            'onboarding.case_opened',
            { kind: 'employee', employeeId: employee.employeeId },
            { caseId: c.caseId },
          ),
          ...(managerId === null
            ? []
            : [
                this.#event(
                  'onboarding.case_opened',
                  { kind: 'employee', employeeId: managerId },
                  { caseId: c.caseId },
                ),
              ]),
        ]);
        return this.#caseView(c, tasks, 'hrScope');
      });
    } catch (err) {
      if (err instanceof OpenCaseExistsError)
        throw new AppError('CONFLICT', { reason: 'case_already_open' });
      throw err;
    }
  }

  /** A case as the caller may see it: new hire, manager or HR in scope (ON-03). 404 otherwise. */
  async getCase(_actor: AuthenticatedActor, caseId: string, gate: Gate): Promise<CaseView> {
    const loaded = await this.#d.store.transaction(async (tx) => {
      const c = await tx.getCase(caseId);
      return c === null ? null : { c, tasks: await tx.listTasks(caseId) };
    });
    const relation = await gate(
      'onboarding.task.read',
      loaded === null
        ? { type: 'onboarding_case', id: caseId }
        : OnboardingService.#caseResource(loaded.c),
      { denyAs: 404 },
    );
    if (loaded === null) throw new AppError('NOT_FOUND');
    return this.#caseView(loaded.c, loaded.tasks, relation);
  }

  /**
   * HR cancels an open case (opened by mistake, hire withdrawn, duplicate, other). The
   * reason is a code, never free text. Tasks stay as they are and get no more reminders;
   * the new hire and their manager are told. A case HR may not manage is 404.
   */
  async cancelCase(
    actor: AuthenticatedActor,
    caseId: string,
    input: unknown,
    gate: Gate,
  ): Promise<CaseView> {
    const { reason } = parseOrThrow(cancelCaseInputSchema, input);
    // The manager to tell is the current one (HRIS, before the transaction: R6).
    const known = await this.#d.store.transaction((tx) => tx.getCase(caseId));
    const current =
      known === null
        ? new Map<EmployeeId, EmployeeId | null>()
        : await this.#currentManagers([known.employeeId]);
    return this.#d.store.transaction(async (tx) => {
      const c = await tx.getCase(caseId, { lock: true });
      await gate(
        'onboarding.case.manage',
        c === null ? { type: 'onboarding_case', id: caseId } : OnboardingService.#caseResource(c),
        { denyAs: 404 },
      );
      if (c === null) throw new AppError('NOT_FOUND');
      if (c.status !== 'open') throw new AppError('CONFLICT', { reason: 'case_closed' });
      const cancelled = await tx.cancelCase(caseId, actor.oid, reason);
      const tasks = await tx.listTasks(caseId);
      // Current manager from the HRIS; if it was unavailable, the one on the manager tasks.
      const managers = new Set(
        current.has(c.employeeId)
          ? [current.get(c.employeeId)].filter(
              (m): m is EmployeeId => m !== null && m !== undefined,
            )
          : tasks
              .filter((t) => t.ownerKind === 'manager' && t.ownerEmployeeId !== null)
              .map((t) => t.ownerEmployeeId as EmployeeId),
      );
      await tx.enqueue(
        [c.employeeId, ...managers].map((employeeId) =>
          this.#event('onboarding.case_cancelled', { kind: 'employee', employeeId }, { caseId }),
        ),
      );
      return this.#caseView(cancelled, tasks, 'hrScope');
    });
  }

  /** "My onboarding": my own case as a new hire, and my direct reports' cases as a manager. */
  async myOnboarding(
    actor: AuthenticatedActor,
    gate: Gate,
  ): Promise<{
    asNewHire: CaseView | null;
    asManager: (CaseView & { readonly employeeDisplayName: string })[];
  }> {
    await gate('onboarding.task.read', {
      type: 'onboarding_case',
      ...(actor.employeeId === null ? {} : { ownerEmployeeId: actor.employeeId }),
    });
    if (actor.employeeId === null) return { asNewHire: null, asManager: [] };
    const me = actor.employeeId;
    const reports = unwrap(await this.#d.hris.listDirectReports(me, this.#ctx()));
    const { mine, team } = await this.#d.store.transaction(async (tx) => {
      const own = (await tx.listCases({ employeeIds: [me], status: 'open' }, 1))[0];
      const teamCases =
        reports.length === 0
          ? []
          : await tx.listCases({ employeeIds: reports, status: 'open' }, 50);
      const withTasks = async (c: OnboardingCase) => ({ c, tasks: await tx.listTasks(c.caseId) });
      return {
        mine: own === undefined ? null : await withTasks(own),
        team: await Promise.all(teamCases.map(withTasks)),
      };
    });
    const asManager: (CaseView & { readonly employeeDisplayName: string })[] = [];
    for (const { c, tasks } of team) {
      const relation = await gate('onboarding.task.read', OnboardingService.#caseResource(c));
      const person = await this.#d.hris.getEmployee(c.employeeId, this.#ctx());
      asManager.push({
        ...this.#caseView(c, tasks, relation),
        employeeDisplayName: person.ok ? person.data.displayName : c.employeeId,
      });
    }
    return {
      asNewHire:
        mine === null
          ? null
          : this.#caseView(
              mine.c,
              mine.tasks,
              await gate('onboarding.task.read', OnboardingService.#caseResource(mine.c)),
            ),
      asManager,
    };
  }

  /** HR dashboard (ON-04): open cases in the caller's scopes, with progress and overdue tasks. */
  async dashboard(actor: AuthenticatedActor, gate: Gate): Promise<{ items: DashboardRow[] }> {
    if (!actor.roles.includes('HR')) {
      await gate('onboarding.case.manage', { type: 'onboarding_case' });
    }
    const cases = await this.#d.store.transaction(async (tx) => {
      const list =
        actor.hrScopes.length === 0
          ? []
          : await tx.listCases({ scopes: actor.hrScopes, status: 'open' }, 100);
      return Promise.all(list.map(async (c) => ({ c, tasks: await tx.listTasks(c.caseId) })));
    });
    const items: DashboardRow[] = [];
    for (const { c, tasks } of cases) {
      const view = this.#caseView(
        c,
        tasks,
        await gate('onboarding.task.read', OnboardingService.#caseResource(c)),
      );
      const person = await this.#d.hris.getEmployee(c.employeeId, this.#ctx());
      items.push({
        caseId: c.caseId,
        employeeId: c.employeeId,
        employeeDisplayName: person.ok ? person.data.displayName : c.employeeId,
        startDate: c.startDate,
        templateId: c.templateId,
        progress: view.progress,
        overdueTasks: view.tasks.filter((t) => t.overdue),
      });
    }
    return {
      items: items.sort(
        (a, b) => b.progress.overdue - a.progress.overdue || a.startDate.localeCompare(b.startDate),
      ),
    };
  }

  /**
   * Completes a task. The task must be visible to the caller (else 404) and the caller must
   * be allowed to complete tasks of that owner kind (else 403). Idempotent: done stays done.
   * Completing the last task closes the case.
   */
  async completeTask(
    actor: AuthenticatedActor,
    taskId: string,
    gate: Gate,
  ): Promise<{ task: TaskView; case: CaseView }> {
    return this.#d.store.transaction(async (tx) => {
      const task = await tx.getTask(taskId, { lock: true });
      const c = task === null ? null : await tx.getCase(task.caseId, { lock: true });
      const relation = await gate(
        'onboarding.task.read',
        c === null
          ? { type: 'onboarding_task', id: taskId }
          : { ...OnboardingService.#caseResource(c), type: 'onboarding_task', id: taskId },
        { denyAs: 404 },
      );
      if (task === null || c === null || !VISIBLE[relation].has(task.visibility))
        throw new AppError('NOT_FOUND');
      await gate(COMPLETE_ACTION[task.ownerKind], {
        ...OnboardingService.#caseResource(c),
        type: 'onboarding_task',
        id: taskId,
      });
      if (c.status !== 'open') throw new AppError('CONFLICT', { reason: 'case_closed' });

      let current = task;
      let currentCase = c;
      if (task.status === 'open') {
        current = await tx.completeTask(taskId, actor.oid);
        const all = await tx.listTasks(c.caseId);
        if (all.every((t) => t.status === 'done')) {
          currentCase = await tx.completeCase(c.caseId);
          await tx.enqueue([
            this.#event(
              'onboarding.case_completed',
              { kind: 'hr_queue', scope: c.hrScope },
              { caseId: c.caseId },
            ),
          ]);
        }
      }
      const tasks = await tx.listTasks(c.caseId);
      return {
        task: this.#taskView(currentCase, current),
        case: this.#caseView(currentCase, tasks, relation),
      };
    });
  }

  /**
   * Reminder and overdue scan (ON-04). Idempotent: each task gets at most one "due soon"
   * reminder and one overdue notice. Notices go to the outbox (log / test sink; Teams later).
   */
  async runReminders(
    options: { dueSoonDays?: number } = {},
  ): Promise<{ reminded: number; overdue: number }> {
    const today = this.#today();
    const until = addDays(today, options.dueSoonDays ?? 2);
    // Manager tasks go to the employee's manager as the HRIS says now, not the one at
    // opening. Looked up before the transaction, so no HRIS call holds a lock (R6).
    const pending = await this.#d.store.transaction((tx) => tx.tasksNeedingNotice(today, until));
    const managers = await this.#currentManagers(
      pending.filter((p) => p.task.ownerKind === 'manager').map((p) => p.case.employeeId),
    );
    return this.#d.store.transaction(async (tx) => {
      let reminded = 0;
      let overdue = 0;
      const reassigned = new Set<string>();
      for (const { task, case: c } of await tx.tasksNeedingNotice(today, until)) {
        let ownerId = task.ownerEmployeeId;
        if (task.ownerKind === 'manager') {
          // HRIS unavailable for this person: no notice now, the next scan tries again.
          if (!managers.has(c.employeeId)) continue;
          ownerId = managers.get(c.employeeId) ?? null;
          // A manager change moves every open manager task of the case, not just this one.
          if (ownerId !== task.ownerEmployeeId && !reassigned.has(c.caseId)) {
            reassigned.add(c.caseId);
            for (const t of await tx.listTasks(c.caseId))
              if (t.ownerKind === 'manager' && t.status === 'open' && t.ownerEmployeeId !== ownerId)
                await tx.setTaskOwner(t.taskId, ownerId);
          }
        }
        const ownerRecipient: Recipient =
          ownerId === null
            ? { kind: 'hr_queue', scope: c.hrScope }
            : { kind: 'employee', employeeId: ownerId };
        const ids = { caseId: c.caseId, taskId: task.taskId };
        if (task.dueDate < today) {
          if (task.overdueNotifiedAt !== null) continue;
          const events = [this.#event('onboarding.task_overdue', ownerRecipient, ids)];
          if (ownerRecipient.kind === 'employee')
            events.push(
              this.#event('onboarding.task_overdue', { kind: 'hr_queue', scope: c.hrScope }, ids),
            );
          await tx.enqueue(events);
          await tx.markOverdueNotified(task.taskId);
          overdue += 1;
        } else if (task.reminderSentAt === null) {
          await tx.enqueue([this.#event('onboarding.task_due_soon', ownerRecipient, ids)]);
          await tx.markReminded(task.taskId);
          reminded += 1;
        }
      }
      return { reminded, overdue };
    });
  }

  /**
   * Each employee's current direct manager from the HRIS (null = none). An employee whose
   * lookup failed is left out of the map, so callers can tell "no manager" from "unknown".
   */
  async #currentManagers(
    employeeIds: readonly EmployeeId[],
  ): Promise<Map<EmployeeId, EmployeeId | null>> {
    const managers = new Map<EmployeeId, EmployeeId | null>();
    for (const employeeId of new Set(employeeIds)) {
      const res = await this.#d.hris.getManager(employeeId, this.#ctx());
      if (res.ok) managers.set(employeeId, res.data?.managerId ?? null);
    }
    return managers;
  }
}
