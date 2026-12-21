import { createHash } from 'node:crypto';
import type { Action, Resource } from '@hr/authorization';
import {
  leaveDecisionSchema,
  newLeaveRequestSchema,
  type EmployeeId,
  type HRISProvider,
  type HrisCallContext,
  type HrisResult,
  type LeaveBalance,
  type LeaveRequest,
  type LeaveRequestStatus,
  type LeaveType,
} from '@hr/hris';
import type { AuthenticatedActor } from '@hr/identity';
import type { OutboxEventInput } from '@hr/notifications';
import { currentCorrelationId } from '@hr/observability';
import { AppError, parseOrThrow } from '@hr/shared';
import { z } from 'zod';
import { businessDate, daysBetween } from './calendar';
import { evaluateLeaveRequest, type LeaveEvaluation, type LeaveRuleParams } from './rules';
import {
  isOpenStatus,
  watchStatuses,
  type LeaveDraft,
  type LeaveWorkflowStore,
  type LeaveWorkflowTx,
  type WatchStatus,
} from './workflow-store';

/**
 * Authorizes one action on one record and audits the outcome (the API passes
 * `enforceAccess`). Throws 403/404 on deny. Called for every record this service touches.
 */
export type Gate = (
  action: Action,
  resource: Resource,
  options?: { denyAs?: 403 | 404 },
) => Promise<unknown>;

export interface LeaveServiceDeps {
  readonly hris: HRISProvider;
  readonly store: LeaveWorkflowStore;
  readonly now: () => Date;
  readonly timeZone: string;
  readonly draftTtlMinutes: number;
  readonly ruleParams?: LeaveRuleParams;
  /**
   * When set, managers decide in the HRIS itself (ADR-012 case 2) at this https address,
   * whatever the adapter supports. Unset: the HRIS capability decides.
   */
  readonly approvalUrl?: string;
}

/** Where a manager records a decision (ADR-012). */
export type ApprovalMode =
  | { readonly mode: 'in_app' }
  /** Case 2: in the HRIS's own UI. `deepLink` is null when the HRIS gave no usable address. */
  | { readonly mode: 'in_hris'; readonly deepLink: string | null }
  | { readonly mode: 'not_supported' };

const isWatchStatus = (s: string): s is WatchStatus =>
  (watchStatuses as readonly string[]).includes(s);

/** Only plain https addresses are ever shown as a link. */
const safeLink = (url: string | undefined): string | null =>
  url !== undefined && /^https:\/\/[^\s"<>]{1,2040}$/.test(url) ? url : null;

/** What callers see of an HRIS leave request. */
export type LeaveRequestView = Omit<LeaveRequest, 'externalSystemId' | 'externalRecordId'>;

export interface DraftView {
  readonly draftId: string;
  readonly status: LeaveDraft['status'];
  readonly employeeId: EmployeeId;
  readonly leaveTypeId: string;
  readonly startDate: string;
  readonly endDate: string;
  readonly partialDay: LeaveDraft['partialDay'];
  readonly quantity: number;
  readonly route: LeaveDraft['route'];
  readonly exceptions: LeaveDraft['exceptions'];
  readonly leaveRequestId: string | null;
  readonly expiresAt: string;
  readonly createdAt: string;
  readonly isMock: true;
}

export interface HrExceptionView extends DraftView {
  readonly hrScope: string;
  readonly comment: string | null;
}

export const createDraftInputSchema = z.strictObject({
  leaveTypeId: z.string().min(1).max(32),
  startDate: z.string(),
  endDate: z.string(),
  partialDay: z.enum(['none', 'first_half', 'second_half']).default('none'),
});
export const confirmInputSchema = z.strictObject({
  comment: z.string().trim().max(500).optional(),
});
export const decisionInputSchema = z.strictObject({
  decision: leaveDecisionSchema,
  comment: z.string().trim().max(500).optional(),
});
export const hrDecisionInputSchema = z.strictObject({
  decision: z.enum(['approve', 'reject']),
});

const PENDING: readonly LeaveRequestStatus[] = ['pending_approval', 'needs_information'];

const draftView = (d: LeaveDraft): DraftView => ({
  draftId: d.draftId,
  status: d.status,
  employeeId: d.employeeId,
  leaveTypeId: d.leaveTypeId,
  startDate: d.startDate,
  endDate: d.endDate,
  partialDay: d.partialDay,
  quantity: d.quantity,
  route: d.route,
  exceptions: d.exceptions,
  leaveRequestId: d.hrisRequestId,
  expiresAt: d.expiresAt,
  createdAt: d.createdAt,
  isMock: true,
});

const requestView = (r: LeaveRequest): LeaveRequestView => {
  const { externalSystemId: _s, externalRecordId: _r, ...rest } = r;
  return rest;
};

/** Maps an HRIS failure to an API error. Never leaks vendor details. */
function hrisError(res: Extract<HrisResult<unknown>, { ok: false }>): AppError {
  switch (res.error) {
    case 'unavailable':
    case 'timeout':
      return new AppError('DEPENDENCY_UNAVAILABLE', { reason: 'hris_unavailable' });
    case 'not_found':
      return new AppError('NOT_FOUND');
    case 'not_supported':
      return new AppError('NOT_SUPPORTED', {
        reason: res.code ?? 'not_supported',
        ...(res.deepLink === undefined ? {} : { deepLink: res.deepLink }),
      });
    case 'conflict':
      return new AppError('CONFLICT', { reason: res.code ?? 'conflict' });
    case 'rejected':
      if (res.code === 'self_decision' || res.code === 'not_the_approver')
        return new AppError('FORBIDDEN');
      return new AppError('RULE_VIOLATION', { reason: res.code ?? 'rejected_by_hris' });
  }
}

function unwrap<T>(res: HrisResult<T>): T {
  if (!res.ok) throw hrisError(res);
  return res.data;
}

/** HRIS idempotency key derived from stable inputs, so every retry reaches the HRIS identically. */
const hrisKey = (...parts: string[]): string =>
  createHash('sha256').update(parts.join('\u0000')).digest('hex');

/**
 * Leave workflow (PRD §5.1, ADR-012 case 1): validate → draft → explicit confirmation →
 * HRIS (or HR review for exceptions) → manager decision → notifications via the outbox.
 * The HRIS stays the system of record; this service keeps drafts and outbox events only.
 */
export class LeaveService {
  readonly #d: LeaveServiceDeps;

  constructor(deps: LeaveServiceDeps) {
    this.#d = deps;
  }

  #ctx(idempotencyKey?: string): HrisCallContext {
    return {
      correlationId: currentCorrelationId() ?? 'leave-service',
      ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
    };
  }

  #correlationId(): string {
    return currentCorrelationId() ?? 'leave-service';
  }

  #today(): string {
    return businessDate(this.#d.now(), this.#d.timeZone);
  }

  static #employee(actor: AuthenticatedActor): EmployeeId {
    if (actor.employeeId === null)
      throw new AppError('FORBIDDEN', { reason: 'not_linked_to_employee' });
    return actor.employeeId;
  }

  /** Reads everything the rules need from the HRIS and evaluates. */
  async #evaluate(
    employeeId: EmployeeId,
    request: {
      leaveTypeId: string;
      startDate: string;
      endDate: string;
      partialDay: LeaveDraft['partialDay'];
    },
    excludeRequestId?: string,
  ): Promise<{ evaluation: LeaveEvaluation; type: LeaveType | undefined }> {
    // A span the calendar cannot even serve is always longer than any allowed leave.
    if (daysBetween(request.startDate, request.endDate) > 366) {
      throw new AppError('RULE_VIOLATION', {
        violations: [{ code: 'exceeds_max_consecutive_days', path: 'endDate' }],
      });
    }
    const ctx = this.#ctx();
    const [types, calendar, balances, existing, manager] = await Promise.all([
      this.#d.hris.getLeavePolicies(ctx),
      this.#d.hris.getLeaveCalendar(
        {
          from: request.startDate,
          to: request.endDate < request.startDate ? request.startDate : request.endDate,
        },
        ctx,
      ),
      this.#d.hris.getLeaveBalances(employeeId, ctx, { asOf: request.startDate }),
      this.#d.hris.listLeaveRequests(
        {
          employeeIds: [employeeId],
          statuses: ['pending_approval', 'needs_information', 'approved'],
          from: request.startDate,
          to: request.endDate < request.startDate ? request.startDate : request.endDate,
        },
        ctx,
      ),
      this.#d.hris.getManager(employeeId, ctx),
    ]);
    const type = unwrap(types).find((t) => t.leaveTypeId === request.leaveTypeId);
    const balance: LeaveBalance | undefined = unwrap(balances).find(
      (b) => b.leaveTypeId === request.leaveTypeId,
    );
    const evaluation = evaluateLeaveRequest({
      request,
      today: this.#today(),
      leaveType: type,
      calendar: unwrap(calendar),
      balance,
      existing: unwrap(existing).filter((r) => r.leaveRequestId !== excludeRequestId),
      hasApprover: unwrap(manager) !== null,
      ...(this.#d.ruleParams === undefined ? {} : { params: this.#d.ruleParams }),
    });
    return { evaluation, type };
  }

  static #violation(evaluation: LeaveEvaluation): AppError {
    return new AppError('RULE_VIOLATION', { violations: evaluation.violations });
  }

  // --- reads -------------------------------------------------------------------

  async leaveTypes(gate: Gate): Promise<readonly LeaveType[]> {
    await gate('leave.policy.read', { type: 'leave_policy' });
    return unwrap(await this.#d.hris.getLeavePolicies(this.#ctx()));
  }

  async myBalances(actor: AuthenticatedActor, gate: Gate): Promise<readonly LeaveBalance[]> {
    await gate('leave.balance.read', { type: 'leave_balance', ...ownerOf(actor) });
    const employeeId = LeaveService.#employee(actor);
    return unwrap(await this.#d.hris.getLeaveBalances(employeeId, this.#ctx()));
  }

  async myRequests(
    actor: AuthenticatedActor,
    filter: { statuses?: readonly LeaveRequestStatus[]; from?: string; to?: string },
    gate: Gate,
  ): Promise<{ items: LeaveRequestView[]; awaitingHr: DraftView[] }> {
    await gate('leave.request.read', { type: 'leave_request', ...ownerOf(actor) });
    const employeeId = LeaveService.#employee(actor);
    const items = unwrap(
      await this.#d.hris.listLeaveRequests({ employeeIds: [employeeId], ...filter }, this.#ctx()),
    );
    const awaitingHr = await this.#d.store.transaction((tx) =>
      tx.listByOwner(employeeId, ['hr_review', 'hr_rejected'], 50),
    );
    return { items: items.map(requestView), awaitingHr: awaitingHr.map(draftView) };
  }

  /** One HRIS request. 404 unless the caller may read it (no existence leak). */
  async getRequest(
    actor: AuthenticatedActor,
    leaveRequestId: string,
    gate: Gate,
  ): Promise<LeaveRequestView> {
    const r = await this.#load(actor, leaveRequestId, gate);
    return requestView(r);
  }

  async #load(
    actor: AuthenticatedActor,
    leaveRequestId: string,
    gate: Gate,
  ): Promise<LeaveRequest> {
    const res = await this.#d.hris.getLeaveRequest(leaveRequestId, this.#ctx());
    if (!res.ok && res.error === 'not_found') {
      // Same answer as "exists but not yours", after the same kind of check.
      await gate(
        'leave.request.read',
        { type: 'leave_request', id: leaveRequestId },
        { denyAs: 404 },
      );
      throw new AppError('NOT_FOUND');
    }
    const r = unwrap(res);
    await gate('leave.request.read', await this.#resource(actor, r), { denyAs: 404 });
    return r;
  }

  /** The record as authorization sees it; the HR scope is looked up only for HR actors. */
  async #resource(actor: AuthenticatedActor, r: LeaveRequest): Promise<Resource> {
    let hrScope: string | undefined;
    if (actor.hrScopes.length > 0) {
      const owner = await this.#d.hris.getEmployee(r.employeeId, this.#ctx());
      if (owner.ok) hrScope = owner.data.departmentId;
    }
    return {
      type: 'leave_request',
      id: r.leaveRequestId,
      ownerEmployeeId: r.employeeId,
      ...(hrScope === undefined ? {} : { hrScope }),
    };
  }

  async getDraft(_actor: AuthenticatedActor, draftId: string, gate: Gate): Promise<DraftView> {
    const draft = await this.#d.store.transaction((tx) => tx.getDraft(draftId));
    await gate(
      'leave.request.read',
      {
        type: 'leave_draft',
        id: draftId,
        ...(draft === null ? {} : { ownerEmployeeId: draft.employeeId }),
      },
      { denyAs: 404 },
    );
    if (draft === null) throw new AppError('NOT_FOUND');
    return draftView(draft);
  }

  // --- employee: create, confirm, cancel ---------------------------------------------

  /** Validates and stores a draft with its summary. Nothing reaches the HRIS yet (LV-03). */
  async createDraft(
    actor: AuthenticatedActor,
    input: unknown,
    gate: Gate,
  ): Promise<{ draft: DraftView; balanceAfter: number | null; unit: 'day' | 'hour' }> {
    const body = parseOrThrow(createDraftInputSchema, input);
    await gate('leave.request.create', { type: 'leave_request', ...ownerOf(actor) });
    const employeeId = LeaveService.#employee(actor);
    const parsed = newLeaveRequestSchema.safeParse({ ...body, employeeId });
    if (!parsed.success) {
      throw new AppError('VALIDATION_FAILED', {
        errors: parsed.error.issues.map((i) => ({
          path: i.path.join('.') || '(root)',
          message: i.message,
        })),
      });
    }
    const { evaluation, type } = await this.#evaluate(employeeId, body);
    if (evaluation.route === 'invalid' || type === undefined)
      throw LeaveService.#violation(evaluation);

    const draft = await this.#d.store.transaction((tx) =>
      tx.insertDraft({
        ownerOid: actor.oid,
        employeeId,
        leaveTypeId: body.leaveTypeId,
        startDate: body.startDate,
        endDate: body.endDate,
        partialDay: body.partialDay,
        quantity: evaluation.quantity,
        route: evaluation.route as LeaveDraft['route'],
        exceptions: evaluation.exceptions,
        expiresAt: new Date(
          this.#d.now().getTime() + this.#d.draftTtlMinutes * 60_000,
        ).toISOString(),
      }),
    );
    return { draft: draftView(draft), balanceAfter: evaluation.balanceAfter, unit: type.unit };
  }

  /**
   * The explicit confirmation. Re-validates against the HRIS's current state, then submits
   * (manager / auto-approve) or routes to HR review (exceptions). Idempotent by state.
   */
  async confirmDraft(
    actor: AuthenticatedActor,
    draftId: string,
    input: unknown,
    gate: Gate,
  ): Promise<
    | { outcome: 'submitted'; leaveRequest: LeaveRequestView }
    | { outcome: 'hr_review'; draft: DraftView }
  > {
    const { comment } = parseOrThrow(confirmInputSchema, input ?? {});
    // A refusal that changes state (discarding the draft) must commit before it is raised,
    // so the transaction returns it instead of throwing (a throw would roll it back).
    const result = await this.#d.store.transaction(async (tx) => {
      const draft = await tx.getDraft(draftId, { lock: true });
      await gate(
        'leave.request.create',
        {
          type: 'leave_draft',
          id: draftId,
          ...(draft === null ? {} : { ownerEmployeeId: draft.employeeId }),
        },
        { denyAs: 404 },
      );
      if (draft === null) throw new AppError('NOT_FOUND');

      if (draft.status === 'submitted' && draft.hrisRequestId !== null) {
        return {
          outcome: 'submitted' as const,
          leaveRequest: requestView(
            unwrap(await this.#d.hris.getLeaveRequest(draft.hrisRequestId, this.#ctx())),
          ),
        };
      }
      if (draft.status === 'hr_review')
        return { outcome: 'hr_review' as const, draft: draftView(draft) };
      if (draft.status !== 'draft')
        throw new AppError('CONFLICT', { reason: 'invalid_transition' });
      if (Date.parse(draft.expiresAt) <= this.#d.now().getTime()) {
        await tx.updateDraft(draftId, { status: 'discarded' });
        return { refused: new AppError('CONFLICT', { reason: 'draft_expired' }) };
      }

      // The HRIS may have changed since the summary was shown (balance, overlaps): re-check.
      const { evaluation } = await this.#evaluate(draft.employeeId, draft);
      if (evaluation.route === 'invalid') {
        await tx.updateDraft(draftId, { status: 'discarded' });
        return { refused: LeaveService.#violation(evaluation) };
      }

      if (evaluation.route === 'hr_exception') {
        const owner = unwrap(await this.#d.hris.getEmployee(draft.employeeId, this.#ctx()));
        const updated = await tx.updateDraft(draftId, {
          status: 'hr_review',
          hrScope: owner.departmentId,
          comment: comment === undefined || comment === '' ? null : comment,
        });
        await tx.enqueue([
          this.#event(
            'leave.exception_raised',
            { kind: 'hr_queue', scope: owner.departmentId },
            { draftId },
          ),
          this.#event(
            'leave.submitted',
            { kind: 'employee', employeeId: draft.employeeId },
            { draftId },
          ),
        ]);
        return {
          outcome: 'hr_review' as const,
          draft: draftView({ ...updated, exceptions: evaluation.exceptions }),
        };
      }

      const created = await this.#submit(tx, draft, comment, actor.oid);
      return { outcome: 'submitted' as const, leaveRequest: requestView(created) };
    });
    if ('refused' in result) throw result.refused;
    return result;
  }

  /** Sends a draft to the HRIS (key derived from the draft: at most one HRIS record). */
  async #submit(
    tx: LeaveWorkflowTx,
    draft: LeaveDraft,
    comment: string | undefined,
    decidedByOid: string | null,
  ): Promise<LeaveRequest> {
    const created = unwrap(
      await this.#d.hris.createLeaveRequest(
        {
          employeeId: draft.employeeId,
          leaveTypeId: draft.leaveTypeId,
          startDate: draft.startDate,
          endDate: draft.endDate,
          partialDay: draft.partialDay,
          ...(comment === undefined || comment === '' ? {} : { comment }),
        },
        this.#ctx(hrisKey('leave-draft', draft.draftId)),
      ),
    );
    await tx.updateDraft(draft.draftId, {
      status: 'submitted',
      hrisRequestId: created.leaveRequestId,
      comment: null,
      ...(decidedByOid === null ? {} : { decidedByOid }),
    });
    const me = { kind: 'employee' as const, employeeId: draft.employeeId };
    const ref = { leaveRequestId: created.leaveRequestId };
    const events: OutboxEventInput[] =
      created.status === 'approved'
        ? [this.#event('leave.auto_approved', me, ref)]
        : [this.#event('leave.submitted', me, ref)];
    if (created.status === 'pending_approval' && created.approverId !== null) {
      events.push(
        this.#event(
          'leave.approval_requested',
          { kind: 'employee', employeeId: created.approverId },
          ref,
        ),
      );
    }
    await tx.enqueue(events);
    // Follow the request until it is decided, so a decision made in the HRIS's own UI
    // (ADR-012 case 2) still reaches the employee (LeaveStatusSync).
    if (isWatchStatus(created.status) && isOpenStatus(created.status))
      await tx.watchStatus({
        leaveRequestId: created.leaveRequestId,
        employeeId: draft.employeeId,
        status: created.status,
      });
    return created;
  }

  async cancel(
    actor: AuthenticatedActor,
    leaveRequestId: string,
    idempotencyKey: string,
    gate: Gate,
  ): Promise<LeaveRequestView> {
    const r = await this.#load(actor, leaveRequestId, gate);
    await gate('leave.request.cancel', await this.#resource(actor, r));
    const employeeId = LeaveService.#employee(actor);
    const cancelled = unwrap(
      await this.#d.hris.cancelLeaveRequest(
        leaveRequestId,
        { cancelledBy: employeeId },
        this.#ctx(hrisKey('cancel', actor.oid, idempotencyKey)),
      ),
    );
    await this.#d.store.transaction(async (tx) => {
      if (r.status !== 'cancelled' && r.approverId !== null)
        await tx.enqueue([
          this.#event(
            'leave.cancelled',
            { kind: 'employee', employeeId: r.approverId },
            { leaveRequestId },
          ),
        ]);
      // The employee cancelled it themselves: no "cancelled in the HR system" notice.
      await tx.recordStatus(leaveRequestId, 'cancelled');
    });
    return requestView(cancelled);
  }

  // --- manager -----------------------------------------------------------------

  /** Requests waiting for this manager (direct reports only, re-checked per record). */
  async approvalQueue(
    actor: AuthenticatedActor,
    gate: Gate,
  ): Promise<{
    items: (LeaveRequestView & { employeeDisplayName: string })[];
    decision: ApprovalMode;
  }> {
    await gate('leave.request.read', { type: 'leave_request', ...ownerOf(actor) });
    const decision = await this.approvalMode();
    if (actor.employeeId === null) return { items: [], decision };
    const me = actor.employeeId;
    const reports = unwrap(await this.#d.hris.listDirectReports(me, this.#ctx()));
    if (reports.length === 0) return { items: [], decision };
    const pending = unwrap(
      await this.#d.hris.listLeaveRequests(
        { employeeIds: reports.slice(0, 100), statuses: PENDING },
        this.#ctx(),
      ),
    ).filter((r) => r.approverId === me);
    const items: (LeaveRequestView & { employeeDisplayName: string })[] = [];
    for (const r of pending) {
      await gate('leave.request.decide', {
        type: 'leave_request',
        id: r.leaveRequestId,
        ownerEmployeeId: r.employeeId,
      });
      const owner = unwrap(await this.#d.hris.getEmployee(r.employeeId, this.#ctx()));
      items.push({ ...requestView(r), employeeDisplayName: owner.displayName });
    }
    return { items, decision };
  }

  /** ADR-012: configuration first, then what the HRIS says it supports. */
  async approvalMode(): Promise<ApprovalMode> {
    if (this.#d.approvalUrl !== undefined)
      return { mode: 'in_hris', deepLink: safeLink(this.#d.approvalUrl) };
    const support = (await this.#d.hris.getCapabilities())['leave.request.decide'];
    switch (support.status) {
      case 'supported':
        return { mode: 'in_app' };
      case 'requires_human_in_hris':
        return { mode: 'in_hris', deepLink: safeLink(support.deepLink) };
      case 'not_supported':
        return { mode: 'not_supported' };
    }
  }

  async decide(
    actor: AuthenticatedActor,
    leaveRequestId: string,
    input: unknown,
    idempotencyKey: string,
    gate: Gate,
  ): Promise<LeaveRequestView> {
    const body = parseOrThrow(decisionInputSchema, input);
    const r = await this.#load(actor, leaveRequestId, gate);
    await gate('leave.request.decide', await this.#resource(actor, r));
    // Case 2: the decision belongs in the HRIS. Refuse before any write and point there.
    const mode = await this.approvalMode();
    if (mode.mode === 'in_hris')
      throw new AppError('NOT_SUPPORTED', {
        reason: 'requires_human_in_hris',
        ...(mode.deepLink === null ? {} : { deepLink: mode.deepLink }),
      });
    if (mode.mode === 'not_supported')
      throw new AppError('NOT_SUPPORTED', { reason: 'not_supported' });
    const deciderId = LeaveService.#employee(actor);
    const decided = unwrap(
      await this.#d.hris.decideLeaveRequest(
        leaveRequestId,
        {
          decision: body.decision,
          deciderId,
          ...(body.comment === undefined || body.comment === '' ? {} : { comment: body.comment }),
        },
        this.#ctx(hrisKey('decide', actor.oid, idempotencyKey)),
      ),
    );
    const eventType = (
      {
        approve: 'leave.approved',
        reject: 'leave.rejected',
        request_information: 'leave.information_requested',
      } as const
    )[body.decision];
    await this.#d.store.transaction(async (tx) => {
      await tx.enqueue([
        this.#event(
          eventType,
          { kind: 'employee', employeeId: decided.employeeId },
          { leaveRequestId },
        ),
      ]);
      // The employee is told here; the status sync must not tell them again.
      if (isWatchStatus(decided.status)) await tx.recordStatus(leaveRequestId, decided.status);
    });
    return requestView(decided);
  }

  // --- HR exceptions -----------------------------------------------------------------

  async hrExceptions(actor: AuthenticatedActor, gate: Gate): Promise<{ items: HrExceptionView[] }> {
    const drafts = await this.#d.store.transaction((tx) => tx.listHrReview(actor.hrScopes, 100));
    const items: HrExceptionView[] = [];
    for (const d of drafts) {
      await gate('leave.exception.read', {
        type: 'leave_exception',
        id: d.draftId,
        ownerEmployeeId: d.employeeId,
        ...(d.hrScope === null ? {} : { hrScope: d.hrScope }),
      });
      items.push({ ...draftView(d), hrScope: d.hrScope ?? '', comment: d.comment });
    }
    return { items };
  }

  /**
   * HR's decision on an exception (ADR-012). Approve → the request goes to the HRIS and on
   * to the manager's normal approval; reject → closed, employee notified. HR never approves
   * the leave itself, and the system never decides.
   */
  async decideHrException(
    actor: AuthenticatedActor,
    draftId: string,
    input: unknown,
    gate: Gate,
  ): Promise<
    | { outcome: 'submitted'; leaveRequest: LeaveRequestView }
    | { outcome: 'hr_rejected'; draft: DraftView }
  > {
    const { decision } = parseOrThrow(hrDecisionInputSchema, input);
    return this.#d.store.transaction(async (tx) => {
      const draft = await tx.getDraft(draftId, { lock: true });
      const resource: Resource = {
        type: 'leave_exception',
        id: draftId,
        ...(draft === null ? {} : { ownerEmployeeId: draft.employeeId }),
        ...(draft === null || draft.hrScope === null ? {} : { hrScope: draft.hrScope }),
      };
      await gate('leave.exception.decide', resource, { denyAs: 404 });
      if (draft === null) throw new AppError('NOT_FOUND');
      if (draft.status === 'submitted' && decision === 'approve' && draft.hrisRequestId !== null) {
        return {
          outcome: 'submitted' as const,
          leaveRequest: requestView(
            unwrap(await this.#d.hris.getLeaveRequest(draft.hrisRequestId, this.#ctx())),
          ),
        };
      }
      if (draft.status === 'hr_rejected' && decision === 'reject')
        return { outcome: 'hr_rejected' as const, draft: draftView(draft) };
      if (draft.status !== 'hr_review')
        throw new AppError('CONFLICT', { reason: 'invalid_transition' });

      if (decision === 'reject') {
        const updated = await tx.updateDraft(draftId, {
          status: 'hr_rejected',
          comment: null,
          decidedByOid: actor.oid,
        });
        await tx.enqueue([
          this.#event(
            'leave.exception_rejected',
            { kind: 'employee', employeeId: draft.employeeId },
            { draftId },
          ),
        ]);
        return { outcome: 'hr_rejected' as const, draft: draftView(updated) };
      }
      const created = await this.#submit(tx, draft, draft.comment ?? undefined, actor.oid);
      return { outcome: 'submitted' as const, leaveRequest: requestView(created) };
    });
  }

  #event(
    eventType: OutboxEventInput['eventType'],
    recipient: OutboxEventInput['recipient'],
    ref: { leaveRequestId?: string; draftId?: string },
  ): OutboxEventInput {
    return { eventType, recipient, ...ref, correlationId: this.#correlationId() };
  }
}

/** The caller's own record, as a resource (no owner when the caller is unlinked → deny). */
function ownerOf(actor: AuthenticatedActor): { ownerEmployeeId?: EmployeeId } {
  return actor.employeeId === null ? {} : { ownerEmployeeId: actor.employeeId };
}
