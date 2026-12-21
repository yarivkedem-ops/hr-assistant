import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  authenticateToken,
  createRecordGate,
  type AccessLog,
  type AuthenticateDeps,
  type RecordGate,
} from '@hr/access';
import type { RelationshipResolver } from '@hr/authorization';
import type { IdempotencyStore } from '@hr/idempotency';
import type { AuthenticatedActor } from '@hr/identity';
import type { KnowledgeService } from '@hr/knowledge';
import type { OnboardingService } from '@hr/onboarding';
import { businessDate, type LeaveService } from '@hr/leave';
import { runWithCorrelation } from '@hr/observability';
import type { Orchestrator } from '@hr/orchestrator';
import { AppError } from '@hr/shared';
import {
  approvalsCard,
  balancesCard,
  decidedCard,
  errorCard,
  knowledgeCard,
  caseCancelledCard,
  caseOpenedCard,
  hrOnboardingCard,
  onboardingCard,
  onboardingDoneCard,
  leaveFormCard,
  menuCard,
  myHrCard,
  refusalCard,
  resultCard,
  summaryCard,
  type AdaptiveCard,
  type CardContext,
} from './cards';
import { localeOf, type Locale } from './i18n';

/**
 * Teams bot core (ADR-004): SDK-agnostic. A thin adapter (Teams SDK, once the bot
 * registration exists — blocker B4) validates the incoming Bot Framework request, obtains
 * the user's SSO access token for this API, and passes both here. This layer translates
 * activities to service calls and renders cards. It holds no business logic: identity,
 * authorization, audit, rules and idempotency are the same code paths as the HTTP API.
 */
export interface InboundActivity {
  readonly type: 'message' | 'invoke';
  /** Teams locale, e.g. "he-IL". */
  readonly locale?: string | undefined;
  /** Only "personal" is served (no group or channel contexts — ADR-004, T10). */
  readonly conversationType: string;
  readonly text?: string | undefined;
  /** For invokes: "adaptiveCard/action" (Universal Actions). */
  readonly name?: string | undefined;
  readonly action?: { readonly verb: string; readonly data: unknown } | undefined;
}

export interface BotRequest {
  readonly activity: InboundActivity;
  /** The user's Entra access token for this API (Teams SSO), or null if not signed in. */
  readonly userToken: string | null;
  readonly correlationId: string;
}

export interface BotResponse {
  /** For an invoke, the first card replaces the clicked card (Universal Actions). */
  readonly cards: readonly AdaptiveCard[];
}

export interface TeamsBotDeps extends AuthenticateDeps {
  readonly relationships: RelationshipResolver;
  readonly leave: LeaveService;
  readonly knowledge: KnowledgeService;
  readonly onboarding: OnboardingService;
  readonly idempotency: IdempotencyStore;
  readonly orchestrator: Orchestrator;
  readonly log: AccessLog;
  readonly now: () => Date;
  readonly timeZone: string;
  /** Unique ID per rendered card; it becomes the Idempotency-Key of that card's clicks. */
  readonly newActionId?: () => string;
}

const actionIdSchema = z.string().regex(/^[A-Za-z0-9_.:-]{8,128}$/);
const verbs = {
  'menu.show': z.object({ actionId: actionIdSchema }),
  'menu.leave': z.object({ actionId: actionIdSchema }),
  'menu.balances': z.object({ actionId: actionIdSchema }),
  'menu.myhr': z.object({ actionId: actionIdSchema }),
  'menu.approvals': z.object({ actionId: actionIdSchema }),
  'menu.onboarding': z.object({ actionId: actionIdSchema }),
  'menu.hrOnboarding': z.object({ actionId: actionIdSchema }),
  'onboarding.open': z.object({
    actionId: actionIdSchema,
    employeeId: z.string().max(64),
    startDate: z.string().max(10).optional(),
  }),
  'onboarding.complete': z.object({ actionId: actionIdSchema, taskId: z.uuid() }),
  // The reason arrives as the card input `reason_<caseId>`.
  'onboarding.cancel': z
    .object({ actionId: actionIdSchema, caseId: z.uuid() })
    .catchall(z.unknown()),
  'leave.draft': z.object({
    actionId: actionIdSchema,
    leaveTypeId: z.string().max(32),
    startDate: z.string().max(10),
    endDate: z.string().max(10),
    partialDay: z.enum(['none', 'first_half', 'second_half']).default('none'),
  }),
  'leave.confirm': z.object({
    actionId: actionIdSchema,
    draftId: z.uuid(),
    comment: z.string().max(500).optional(),
  }),
  'leave.discard': z.object({ actionId: actionIdSchema }),
  'leave.cancel': z.object({
    actionId: actionIdSchema,
    leaveRequestId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/),
  }),
  'approval.decide': z
    .object({
      actionId: actionIdSchema,
      leaveRequestId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/),
      decision: z.enum(['approve', 'reject', 'request_information']),
    })
    .catchall(z.unknown()),
} as const;
type Verb = keyof typeof verbs;
const isVerb = (v: string): v is Verb => Object.hasOwn(verbs, v);

export class TeamsBot {
  readonly #d: TeamsBotDeps;
  readonly #newActionId: () => string;

  constructor(deps: TeamsBotDeps) {
    this.#d = deps;
    this.#newActionId = deps.newActionId ?? (() => randomUUID());
  }

  handle(req: BotRequest): Promise<BotResponse> {
    return runWithCorrelation(req.correlationId, () => this.#handle(req));
  }

  async #handle(req: BotRequest): Promise<BotResponse> {
    const locale = localeOf(req.activity.locale);
    const c = (): CardContext => ({ locale, actionId: this.#newActionId() });
    // Personal scope only: never answer in a group chat or channel, not even with data-free text.
    if (req.activity.conversationType !== 'personal')
      return { cards: [refusalCard(c(), 'groupChat')] };

    const channel =
      req.activity.type === 'invoke'
        ? `teams:${req.activity.action?.verb ?? 'unknown'}`
        : 'teams:message';
    const ch = {
      correlationId: req.correlationId,
      channel: channel.slice(0, 120),
      log: this.#d.log,
    };
    if (req.userToken === null)
      return {
        cards: [errorCard(c(), { code: 'UNAUTHENTICATED', correlationId: req.correlationId })],
      };
    const auth = await authenticateToken(req.userToken, this.#d, ch);
    if (!auth.ok) {
      const code =
        auth.status === 503
          ? 'DEPENDENCY_UNAVAILABLE'
          : auth.status === 403
            ? 'FORBIDDEN'
            : 'UNAUTHENTICATED';
      return { cards: [errorCard(c(), { code, correlationId: req.correlationId })] };
    }
    const actor = auth.actor;
    const gate = createRecordGate(actor, this.#d, ch);

    try {
      if (req.activity.type === 'message')
        return {
          cards: [
            await this.#onMessage(
              actor,
              gate,
              locale,
              c,
              req.activity.text ?? '',
              req.correlationId,
            ),
          ],
        };
      const action = req.activity.action;
      if (
        req.activity.name !== 'adaptiveCard/action' ||
        action === undefined ||
        !isVerb(action.verb)
      ) {
        throw new AppError('VALIDATION_FAILED', { reason: 'unknown_action' });
      }
      return { cards: [await this.#onAction(actor, gate, c, action.verb, action.data)] };
    } catch (err) {
      if (err instanceof AppError) {
        return {
          cards: [
            errorCard(c(), {
              code: err.code,
              reason: err.reason,
              correlationId: req.correlationId,
              deepLink: err.deepLink,
              violations: err.violations,
            }),
          ],
        };
      }
      this.#d.log.error({ err }, 'teams bot failed');
      return { cards: [errorCard(c(), { code: 'INTERNAL', correlationId: req.correlationId })] };
    }
  }

  async #isManager(actor: AuthenticatedActor): Promise<boolean> {
    try {
      return await this.#d.relationships.hasDirectReports(actor);
    } catch {
      return false;
    }
  }

  async #onMessage(
    actor: AuthenticatedActor,
    gate: RecordGate,
    locale: Locale,
    c: () => CardContext,
    textIn: string,
    correlationId: string,
  ): Promise<AdaptiveCard> {
    // Fixed commands (manifest command list) open views directly, without the AI.
    const command = textIn.trim().toLowerCase();
    if (/^(menu|help|תפריט|עזרה)$/.test(command))
      return menuCard(c(), {
        isManager: await this.#isManager(actor),
        isHr: actor.roles.includes('HR'),
      });
    const p = await this.#d.orchestrator.route(textIn, { locale, correlationId });
    if (p.kind === 'refusal') return refusalCard(c(), p.reason);
    if (p.kind === 'menu')
      return menuCard(c(), {
        isManager: await this.#isManager(actor),
        isHr: actor.roles.includes('HR'),
        reason: p.reason,
      });
    switch (p.tool) {
      case 'leave.form':
        return leaveFormCard(c(), {
          types: await this.#d.leave.leaveTypes(gate),
          prefill: p.prefill,
        });
      case 'leave.balances':
        return this.#balances(actor, gate, c);
      case 'my_hr':
        return this.#myHr(actor, gate, c);
      case 'manager.approvals':
        return this.#approvals(actor, gate, c);
      case 'onboarding.tasks':
        return this.#onboarding(actor, gate, c);
      case 'knowledge.answer':
        // Approved content only, with citations, or a refusal pointing to HR (ADR-011).
        return knowledgeCard(c(), await this.#d.knowledge.ask({ question: textIn, locale }, gate));
    }
  }

  async #onAction(
    actor: AuthenticatedActor,
    gate: RecordGate,
    c: () => CardContext,
    verb: Verb,
    rawData: unknown,
  ): Promise<AdaptiveCard> {
    const parsed = verbs[verb].safeParse(rawData);
    if (!parsed.success) throw new AppError('VALIDATION_FAILED', { reason: 'invalid_action_data' });
    const data = parsed.data as Record<string, unknown> & { actionId: string };

    switch (verb) {
      case 'menu.show':
        return menuCard(c(), {
          isManager: await this.#isManager(actor),
          isHr: actor.roles.includes('HR'),
        });
      case 'menu.leave':
        return leaveFormCard(c(), { types: await this.#d.leave.leaveTypes(gate) });
      case 'menu.balances':
        return this.#balances(actor, gate, c);
      case 'menu.myhr':
        return this.#myHr(actor, gate, c);
      case 'menu.approvals':
        return this.#approvals(actor, gate, c);
      case 'menu.onboarding':
        return this.#onboarding(actor, gate, c);
      case 'menu.hrOnboarding':
        // Authorized server-side: only HR with a scope sees cases (403 for anyone else).
        return hrOnboardingCard(c(), await this.#d.onboarding.dashboard(actor, gate));
      case 'onboarding.open': {
        const startDate = data['startDate'];
        const input = {
          employeeId: data['employeeId'],
          ...(typeof startDate === 'string' && startDate !== '' ? { startDate } : {}),
        };
        const opened = await this.#once(actor, data.actionId, 'teams.onboarding.open', input, () =>
          this.#d.onboarding.openCase(actor, input, gate),
        );
        return caseOpenedCard(c(), opened);
      }
      case 'onboarding.cancel': {
        const caseId = data['caseId'] as string;
        const input = { reason: data[`reason_${caseId}`] };
        const cancelled = await this.#once(
          actor,
          data.actionId,
          'teams.onboarding.cancel',
          { caseId, ...input },
          () => this.#d.onboarding.cancelCase(actor, caseId, input, gate),
        );
        return caseCancelledCard(c(), cancelled);
      }
      case 'onboarding.complete': {
        const taskId = data['taskId'] as string;
        // Idempotent by state (done stays done); every click is re-authorized server-side.
        const done = await this.#d.onboarding.completeTask(actor, taskId, gate);
        return onboardingDoneCard(c(), done.task);
      }
      case 'leave.discard':
        return resultCard(c(), { outcome: 'discarded' });

      case 'leave.draft': {
        const input = {
          leaveTypeId: data['leaveTypeId'],
          startDate: data['startDate'],
          endDate: data['endDate'],
          partialDay: data['partialDay'],
        };
        try {
          const created = await this.#once(actor, data.actionId, 'teams.leave.draft', input, () =>
            this.#d.leave.createDraft(actor, input, gate),
          );
          return summaryCard(c(), { ...created, types: await this.#d.leave.leaveTypes(gate) });
        } catch (err) {
          // Rule violations go back to the form, keeping what the user entered.
          if (
            err instanceof AppError &&
            err.code === 'RULE_VIOLATION' &&
            err.violations !== undefined
          ) {
            const prefill = Object.fromEntries(
              Object.entries(input).filter(([, v]) => typeof v === 'string' && v !== ''),
            );
            return leaveFormCard(c(), {
              types: await this.#d.leave.leaveTypes(gate),
              prefill,
              violations: err.violations,
            });
          }
          throw err;
        }
      }
      case 'leave.confirm': {
        // Idempotent by the draft's own state: a repeated click returns the same outcome.
        const comment = typeof data['comment'] === 'string' ? data['comment'] : undefined;
        const result = await this.#d.leave.confirmDraft(
          actor,
          data['draftId'] as string,
          comment === undefined ? {} : { comment },
          gate,
        );
        return resultCard(c(), result);
      }
      case 'leave.cancel': {
        const id = data['leaveRequestId'] as string;
        const cancelled = await this.#once(actor, data.actionId, 'teams.leave.cancel', { id }, () =>
          this.#d.leave.cancel(actor, id, data.actionId, gate),
        );
        return resultCard(c(), { outcome: 'cancelled', leaveRequest: cancelled });
      }
      case 'approval.decide': {
        const id = data['leaveRequestId'] as string;
        const note = data[`note_${id}`];
        const body = {
          decision: data['decision'],
          ...(typeof note === 'string' && note.trim() !== '' ? { comment: note } : {}),
        };
        const decided = await this.#once(
          actor,
          data.actionId,
          'teams.approval.decide',
          { id, body },
          () => this.#d.leave.decide(actor, id, body, data.actionId, gate),
        );
        return decidedCard(c(), decided);
      }
    }
  }

  /**
   * Teams may deliver a click twice. The card's action ID is the Idempotency-Key: a repeat
   * with the same input re-runs the (idempotent) service call instead of acting twice.
   */
  async #once<T>(
    actor: AuthenticatedActor,
    key: string,
    operation: string,
    input: unknown,
    run: () => Promise<T>,
  ): Promise<T> {
    const scope = {
      actorOid: actor.oid,
      key,
      operation,
      requestHash: createHash('sha256')
        .update(JSON.stringify([operation, input]))
        .digest('hex'),
    };
    const begun = await this.#d.idempotency.begin(scope);
    if (begun.kind === 'mismatch')
      throw new AppError('CONFLICT', { reason: 'idempotency_key_reused' });
    if (begun.kind === 'in_progress')
      throw new AppError('CONFLICT', { reason: 'request_in_progress' });
    try {
      const result = await run();
      if (begun.kind === 'started')
        await this.#d.idempotency.complete(scope, {
          statusCode: 200,
          resultType: 'teams_action',
          resultId: operation.replaceAll('.', '_'),
        });
      return result;
    } catch (err) {
      if (begun.kind === 'started') await this.#d.idempotency.release(scope).catch(() => undefined);
      throw err;
    }
  }

  async #onboarding(
    actor: AuthenticatedActor,
    gate: RecordGate,
    c: () => CardContext,
  ): Promise<AdaptiveCard> {
    return onboardingCard(c(), await this.#d.onboarding.myOnboarding(actor, gate));
  }

  async #balances(
    actor: AuthenticatedActor,
    gate: RecordGate,
    c: () => CardContext,
  ): Promise<AdaptiveCard> {
    const [balances, types] = await Promise.all([
      this.#d.leave.myBalances(actor, gate),
      this.#d.leave.leaveTypes(gate),
    ]);
    return balancesCard(c(), balances, types);
  }

  async #myHr(
    actor: AuthenticatedActor,
    gate: RecordGate,
    c: () => CardContext,
  ): Promise<AdaptiveCard> {
    const [mine, types, isManager] = await Promise.all([
      this.#d.leave.myRequests(actor, {}, gate),
      this.#d.leave.leaveTypes(gate),
      this.#isManager(actor),
    ]);
    return myHrCard(c(), {
      requests: mine.items,
      awaitingHr: mine.awaitingHr,
      types,
      today: businessDate(this.#d.now(), this.#d.timeZone),
      isManager,
    });
  }

  async #approvals(
    actor: AuthenticatedActor,
    gate: RecordGate,
    c: () => CardContext,
  ): Promise<AdaptiveCard> {
    const [queue, types] = await Promise.all([
      this.#d.leave.approvalQueue(actor, gate),
      this.#d.leave.leaveTypes(gate),
    ]);
    return approvalsCard(c(), { items: queue.items, types, decision: queue.decision });
  }
}
