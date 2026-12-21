import type { LeaveBalance, LeaveType } from '@hr/hris';
import type { KnowledgeAnswer } from '@hr/knowledge';
import type { ApprovalMode, DraftView, LeaveRequestView } from '@hr/leave';
import type { CaseView, DashboardRow, TaskView } from '@hr/onboarding';
import type { LeavePrefill } from '@hr/orchestrator';
import { formatDate, formatRange, STRINGS, t, type Locale, type StringKey } from './i18n';

/**
 * Adaptive Card templates (schema 1.5, Universal Actions via Action.Execute). Pure
 * functions of their inputs, so they are snapshot-tested. Every card starts with the DEMO
 * banner; Hebrew cards are right-to-left. Cards carry IDs and codes in action data — never
 * names or free text — and all action data is re-validated by the bot (untrusted).
 */
export const CARD_SCHEMA = 'http://adaptivecards.io/schemas/adaptive-card.json';
export const CARD_VERSION = '1.5';

export type CardElement = Readonly<Record<string, unknown>>;
export interface AdaptiveCard {
  readonly type: 'AdaptiveCard';
  readonly $schema: string;
  readonly version: string;
  readonly rtl: boolean;
  readonly body: readonly CardElement[];
  readonly actions?: readonly CardElement[];
  readonly msteams: { readonly width: 'Full' };
}

/** `actionId` makes each rendered action unique: it is the Idempotency-Key of the click. */
export interface CardContext {
  readonly locale: Locale;
  readonly actionId: string;
}

const text = (value: string, extra: Record<string, unknown> = {}): CardElement => ({
  type: 'TextBlock',
  text: value,
  wrap: true,
  ...extra,
});

const execute = (
  title: string,
  verb: string,
  data: Record<string, unknown>,
  style?: 'positive' | 'destructive',
): CardElement => ({
  type: 'Action.Execute',
  title,
  verb,
  data,
  ...(style === undefined ? {} : { style }),
});

export function demoBanner(locale: Locale): CardElement {
  return {
    type: 'Container',
    style: 'attention',
    bleed: true,
    items: [text(t(locale, 'banner.demo'), { weight: 'Bolder', size: 'Small' })],
  };
}

function card(
  locale: Locale,
  body: readonly CardElement[],
  actions?: readonly CardElement[],
): AdaptiveCard {
  return {
    type: 'AdaptiveCard',
    $schema: CARD_SCHEMA,
    version: CARD_VERSION,
    rtl: locale === 'he',
    body: [demoBanner(locale), ...body],
    ...(actions === undefined || actions.length === 0 ? {} : { actions }),
    msteams: { width: 'Full' },
  };
}

const typeName = (types: readonly LeaveType[], id: string, locale: Locale): string =>
  types.find((x) => x.leaveTypeId === id)?.name[locale] ?? id;

const statusText = (locale: Locale, status: string): string =>
  t(locale, `status.${status}` as StringKey);

// --- menu, refusal, error -----------------------------------------------------------

export function menuCard(
  c: CardContext,
  options: {
    readonly isManager: boolean;
    /** HR role holders get the HR onboarding view. */
    readonly isHr?: boolean;
    readonly reason?: 'unknown' | 'low_confidence' | 'ai_unavailable' | 'empty';
  },
): AdaptiveCard {
  const intro =
    options.reason === 'ai_unavailable'
      ? t(c.locale, 'menu.aiUnavailable')
      : options.reason === 'unknown' || options.reason === 'low_confidence'
        ? t(c.locale, 'menu.notUnderstood')
        : t(c.locale, 'menu.intro');
  const actions = [
    execute(t(c.locale, 'menu.leave'), 'menu.leave', { actionId: c.actionId }),
    execute(t(c.locale, 'menu.balances'), 'menu.balances', { actionId: c.actionId }),
    execute(t(c.locale, 'menu.myhr'), 'menu.myhr', { actionId: c.actionId }),
    ...(options.isManager
      ? [execute(t(c.locale, 'menu.approvals'), 'menu.approvals', { actionId: c.actionId })]
      : []),
    ...(options.isHr === true
      ? [execute(t(c.locale, 'menu.hrOnboarding'), 'menu.hrOnboarding', { actionId: c.actionId })]
      : []),
  ];
  return card(
    c.locale,
    [
      text(t(c.locale, 'menu.title'), { size: 'Large', weight: 'Bolder' }),
      text(t(c.locale, 'ai.disclosure'), { isSubtle: true, size: 'Small' }),
      text(intro),
    ],
    actions,
  );
}

export function refusalCard(
  c: CardContext,
  reason: 'out_of_scope' | 'not_available' | 'groupChat',
): AdaptiveCard {
  const key: StringKey = reason === 'groupChat' ? 'refusal.groupChat' : `refusal.${reason}`;
  return card(
    c.locale,
    [text(t(c.locale, key)), text(t(c.locale, 'ai.disclosure'), { isSubtle: true, size: 'Small' })],
    reason === 'groupChat'
      ? []
      : [execute(t(c.locale, 'menu.title'), 'menu.show', { actionId: c.actionId })],
  );
}

export function errorCard(
  c: CardContext,
  e: {
    readonly code: string;
    readonly reason?: string | undefined;
    readonly correlationId: string;
    readonly deepLink?: string | undefined;
    readonly violations?: readonly { readonly code: string }[] | undefined;
  },
): AdaptiveCard {
  const known = (key: string): key is StringKey => Object.hasOwn(STRING_PROBE, key);
  const main = known(`error.${e.reason ?? ''}`)
    ? t(c.locale, `error.${e.reason ?? ''}` as StringKey)
    : known(`error.${e.code}`)
      ? t(c.locale, `error.${e.code}` as StringKey)
      : t(c.locale, 'error.INTERNAL');
  const violations = (e.violations ?? [])
    .map((v) => `violation.${v.code}`)
    .filter(known)
    .map((k) => `• ${t(c.locale, k)}`);
  // Only https deep links from the HRIS capability matrix are offered as buttons.
  const deepLink =
    e.deepLink !== undefined && /^https:\/\/[^\s"<>]+$/.test(e.deepLink) ? e.deepLink : undefined;
  return card(
    c.locale,
    [
      text(t(c.locale, 'error.title'), { weight: 'Bolder' }),
      text(main),
      ...(violations.length > 0 ? [text(violations.join('\n'))] : []),
      text(t(c.locale, 'error.reference', { id: e.correlationId }), {
        isSubtle: true,
        size: 'Small',
      }),
    ],
    [
      ...(deepLink === undefined
        ? []
        : [{ type: 'Action.OpenUrl', title: t(c.locale, 'error.openHris'), url: deepLink }]),
      execute(t(c.locale, 'menu.title'), 'menu.show', { actionId: c.actionId }),
    ],
  );
}

// --- leave form → summary → result -----------------------------------------------------

export function leaveFormCard(
  c: CardContext,
  options: {
    readonly types: readonly LeaveType[];
    readonly prefill?: LeavePrefill | undefined;
    readonly violations?: readonly { readonly code: string }[] | undefined;
  },
): AdaptiveCard {
  const p = options.prefill ?? {};
  const violations = (options.violations ?? []).map(
    (v) => `• ${t(c.locale, `violation.${v.code}` as StringKey)}`,
  );
  const prefilled = options.prefill !== undefined && Object.keys(options.prefill).length > 0;
  return card(
    c.locale,
    [
      text(t(c.locale, 'form.title'), { size: 'Large', weight: 'Bolder' }),
      ...(prefilled ? [text(t(c.locale, 'form.prefilled'), { color: 'Accent' })] : []),
      ...(violations.length > 0
        ? [
            text(t(c.locale, 'form.fix'), { color: 'Attention', weight: 'Bolder' }),
            text(violations.join('\n'), { color: 'Attention' }),
          ]
        : []),
      {
        type: 'Input.ChoiceSet',
        id: 'leaveTypeId',
        label: t(c.locale, 'form.type'),
        isRequired: true,
        style: 'compact',
        ...(p.leaveTypeId === undefined ? {} : { value: p.leaveTypeId }),
        choices: options.types.map((x) => ({ title: x.name[c.locale], value: x.leaveTypeId })),
      },
      {
        type: 'Input.Date',
        id: 'startDate',
        label: t(c.locale, 'form.start'),
        isRequired: true,
        ...(p.startDate === undefined ? {} : { value: p.startDate }),
      },
      {
        type: 'Input.Date',
        id: 'endDate',
        label: t(c.locale, 'form.end'),
        isRequired: true,
        ...(p.endDate === undefined ? {} : { value: p.endDate }),
      },
      {
        type: 'Input.ChoiceSet',
        id: 'partialDay',
        label: t(c.locale, 'form.partial'),
        style: 'compact',
        value: p.partialDay ?? 'none',
        choices: (['none', 'first_half', 'second_half'] as const).map((v) => ({
          title: t(c.locale, `form.partial.${v}`),
          value: v,
        })),
      },
    ],
    [execute(t(c.locale, 'form.continue'), 'leave.draft', { actionId: c.actionId }, 'positive')],
  );
}

export function summaryCard(
  c: CardContext,
  s: {
    readonly draft: DraftView;
    readonly types: readonly LeaveType[];
    readonly balanceAfter: number | null;
    readonly unit: 'day' | 'hour';
  },
): AdaptiveCard {
  const d = s.draft;
  const routeText =
    d.route === 'hr_exception'
      ? t(c.locale, 'summary.route.hr_exception', {
          reasons: d.exceptions.map((x) => t(c.locale, `exception.${x}`)).join(', '),
        })
      : t(c.locale, `summary.route.${d.route}`);
  const facts = [
    { title: t(c.locale, 'summary.type'), value: typeName(s.types, d.leaveTypeId, c.locale) },
    { title: t(c.locale, 'summary.dates'), value: formatRange(d.startDate, d.endDate, c.locale) },
    { title: t(c.locale, 'summary.days'), value: String(d.quantity) },
    ...(s.balanceAfter === null
      ? []
      : [
          {
            title: t(c.locale, 'summary.balanceAfter'),
            value: `${String(s.balanceAfter)} ${t(c.locale, `unit.${s.unit}`)}`,
          },
        ]),
  ];
  return card(
    c.locale,
    [
      text(t(c.locale, 'summary.title'), { size: 'Large', weight: 'Bolder' }),
      { type: 'FactSet', facts },
      text(routeText, { color: d.route === 'hr_exception' ? 'Warning' : 'Default' }),
      {
        type: 'Input.Text',
        id: 'comment',
        label: t(c.locale, 'summary.comment'),
        isMultiline: true,
        maxLength: 500,
      },
      text(t(c.locale, 'summary.expires'), { isSubtle: true, size: 'Small' }),
    ],
    [
      execute(
        t(c.locale, 'summary.confirm'),
        'leave.confirm',
        { actionId: c.actionId, draftId: d.draftId },
        'positive',
      ),
      execute(t(c.locale, 'summary.change'), 'menu.leave', { actionId: c.actionId }),
      execute(
        t(c.locale, 'summary.discard'),
        'leave.discard',
        { actionId: c.actionId },
        'destructive',
      ),
    ],
  );
}

export function resultCard(
  c: CardContext,
  r:
    | { readonly outcome: 'submitted'; readonly leaveRequest: LeaveRequestView }
    | { readonly outcome: 'hr_review'; readonly draft: DraftView }
    | { readonly outcome: 'cancelled'; readonly leaveRequest: LeaveRequestView }
    | { readonly outcome: 'discarded' },
): AdaptiveCard {
  const message =
    r.outcome === 'submitted'
      ? t(c.locale, r.leaveRequest.status === 'approved' ? 'result.approved' : 'result.pending', {
          id: r.leaveRequest.leaveRequestId,
        })
      : r.outcome === 'hr_review'
        ? t(c.locale, 'result.hr_review')
        : r.outcome === 'cancelled'
          ? t(c.locale, 'result.cancelled', { id: r.leaveRequest.leaveRequestId })
          : t(c.locale, 'result.discarded');
  return card(
    c.locale,
    [text(message, { weight: 'Bolder' })],
    [execute(t(c.locale, 'menu.myhr'), 'menu.myhr', { actionId: c.actionId })],
  );
}

// --- views ---------------------------------------------------------------------------

export function balancesCard(
  c: CardContext,
  balances: readonly LeaveBalance[],
  types: readonly LeaveType[],
): AdaptiveCard {
  const facts = balances.map((b) => ({
    title: typeName(types, b.leaveTypeId, c.locale),
    value: t(c.locale, 'balances.row', {
      available: b.available,
      entitlement: b.entitlement,
      unit: t(c.locale, `unit.${b.unit}`),
      used: b.used,
      pending: b.pending,
    }),
  }));
  return card(
    c.locale,
    [
      text(t(c.locale, 'balances.title'), { size: 'Large', weight: 'Bolder' }),
      facts.length > 0 ? { type: 'FactSet', facts } : text(t(c.locale, 'balances.none')),
    ],
    [execute(t(c.locale, 'menu.leave'), 'menu.leave', { actionId: c.actionId })],
  );
}

const CANCELLABLE = new Set(['pending_approval', 'needs_information', 'approved']);

export function myHrCard(
  c: CardContext,
  v: {
    readonly requests: readonly LeaveRequestView[];
    readonly awaitingHr: readonly DraftView[];
    readonly types: readonly LeaveType[];
    readonly today: string;
    readonly isManager: boolean;
  },
): AdaptiveCard {
  const rows: CardElement[] = v.requests.slice(0, 10).map((r) => {
    const cancellable =
      CANCELLABLE.has(r.status) && (r.status !== 'approved' || r.startDate > v.today);
    return {
      type: 'Container',
      separator: true,
      items: [
        text(
          `${r.leaveRequestId} · ${typeName(v.types, r.leaveTypeId, c.locale)} · ${formatRange(r.startDate, r.endDate, c.locale)}`,
          { weight: 'Bolder' },
        ),
        text(statusText(c.locale, r.status), { isSubtle: true }),
        ...(cancellable
          ? [
              {
                type: 'ActionSet',
                actions: [
                  execute(
                    t(c.locale, 'myhr.cancel', { id: r.leaveRequestId }),
                    'leave.cancel',
                    {
                      actionId: `${c.actionId}:${r.leaveRequestId}`,
                      leaveRequestId: r.leaveRequestId,
                    },
                    'destructive',
                  ),
                ],
              },
            ]
          : []),
      ],
    };
  });
  const hr = v.awaitingHr.map((d) =>
    text(
      `${typeName(v.types, d.leaveTypeId, c.locale)} · ${formatRange(d.startDate, d.endDate, c.locale)} · ${statusText(c.locale, d.status)}`,
    ),
  );
  return card(
    c.locale,
    [
      text(t(c.locale, 'myhr.title'), { size: 'Large', weight: 'Bolder' }),
      text(t(c.locale, 'myhr.requests'), { weight: 'Bolder' }),
      ...(rows.length > 0 ? rows : [text(t(c.locale, 'myhr.none'), { isSubtle: true })]),
      ...(hr.length > 0 ? [text(t(c.locale, 'myhr.awaitingHr'), { weight: 'Bolder' }), ...hr] : []),
    ],
    [
      execute(t(c.locale, 'menu.leave'), 'menu.leave', { actionId: c.actionId }),
      execute(t(c.locale, 'menu.balances'), 'menu.balances', { actionId: c.actionId }),
      ...(v.isManager
        ? [execute(t(c.locale, 'menu.approvals'), 'menu.approvals', { actionId: c.actionId })]
        : []),
    ],
  );
}

export function approvalsCard(
  c: CardContext,
  v: {
    readonly items: readonly (LeaveRequestView & { readonly employeeDisplayName: string })[];
    readonly types: readonly LeaveType[];
    /** ADR-012. Omitted = decisions in this app (case 1). */
    readonly decision?: ApprovalMode;
  },
): AdaptiveCard {
  const decision = v.decision ?? { mode: 'in_app' };
  if (v.items.length === 0) {
    return card(c.locale, [
      text(t(c.locale, 'approvals.title'), { size: 'Large', weight: 'Bolder' }),
      text(t(c.locale, 'approvals.none')),
    ]);
  }
  const blocks: CardElement[] = v.items.slice(0, 10).map((r) => {
    const data = (decision: string) => ({
      actionId: `${c.actionId}:${r.leaveRequestId}:${decision}`,
      leaveRequestId: r.leaveRequestId,
      decision,
    });
    return {
      type: 'Container',
      separator: true,
      items: [
        text(r.employeeDisplayName, { weight: 'Bolder' }),
        {
          type: 'FactSet',
          facts: [
            {
              title: t(c.locale, 'summary.type'),
              value: typeName(v.types, r.leaveTypeId, c.locale),
            },
            {
              title: t(c.locale, 'summary.dates'),
              value: formatRange(r.startDate, r.endDate, c.locale),
            },
            { title: t(c.locale, 'summary.days'), value: String(r.quantity) },
            { title: 'ID', value: `${r.leaveRequestId} · ${statusText(c.locale, r.status)}` },
          ],
        },
        ...(r.comment === null
          ? []
          : [
              text(`${t(c.locale, 'approvals.employeeComment')}: ${r.comment}`, { isSubtle: true }),
            ]),
        // Case 2 or no decision support: the request is shown, but no decision is taken here.
        ...(decision.mode !== 'in_app' ? [] : decisionControls(c, r.leaveRequestId, data)),
      ],
    };
  });
  if (decision.mode === 'in_app') {
    return card(c.locale, [
      text(t(c.locale, 'approvals.title'), { size: 'Large', weight: 'Bolder' }),
      ...blocks,
    ]);
  }
  // Only an https address is ever offered as a link (the service has already checked it).
  const link =
    decision.mode === 'in_hris' && decision.deepLink !== null ? decision.deepLink : undefined;
  return card(
    c.locale,
    [
      text(t(c.locale, 'approvals.title'), { size: 'Large', weight: 'Bolder' }),
      text(
        t(c.locale, decision.mode === 'in_hris' ? 'approvals.inHris' : 'approvals.notSupported'),
      ),
      ...blocks,
    ],
    link === undefined
      ? []
      : [{ type: 'Action.OpenUrl', title: t(c.locale, 'approvals.openHris'), url: link }],
  );
}

/** Note field and the three decision buttons for one request (ADR-012 case 1). */
function decisionControls(
  c: CardContext,
  leaveRequestId: string,
  data: (decision: string) => Record<string, string>,
): CardElement[] {
  return [
    {
      type: 'Input.Text',
      id: `note_${leaveRequestId}`,
      label: t(c.locale, 'approvals.note'),
      maxLength: 500,
    },
    {
      type: 'ActionSet',
      actions: [
        execute(t(c.locale, 'approvals.approve'), 'approval.decide', data('approve'), 'positive'),
        execute(t(c.locale, 'approvals.reject'), 'approval.decide', data('reject'), 'destructive'),
        execute(
          t(c.locale, 'approvals.requestInfo'),
          'approval.decide',
          data('request_information'),
        ),
      ],
    },
  ];
}

export function decidedCard(c: CardContext, r: LeaveRequestView): AdaptiveCard {
  return card(
    c.locale,
    [
      text(
        t(c.locale, 'approvals.decided', {
          id: r.leaveRequestId,
          status: statusText(c.locale, r.status),
        }),
        { weight: 'Bolder' },
      ),
    ],
    [execute(t(c.locale, 'menu.approvals'), 'menu.approvals', { actionId: c.actionId })],
  );
}

/** A grounded answer with its citations, or a refusal that points to HR (PRD §5.3). */
export function knowledgeCard(c: CardContext, a: KnowledgeAnswer): AdaptiveCard {
  if (a.status === 'refused') {
    return card(
      c.locale,
      [
        text(t(c.locale, `knowledge.refused.${a.reason}`), { weight: 'Bolder' }),
        text(t(c.locale, 'knowledge.contactHr')),
        text(t(c.locale, 'ai.disclosure'), { isSubtle: true, size: 'Small' }),
      ],
      [execute(t(c.locale, 'menu.title'), 'menu.show', { actionId: c.actionId })],
    );
  }
  const citations = a.citations.map((x) =>
    text(
      `• ${t(c.locale, 'knowledge.citation', {
        title: x.title,
        version: x.version,
        approvedAt: formatDate(x.approvedAt, c.locale),
        validFrom: formatDate(x.validFrom, c.locale),
      })}`,
      { size: 'Small' },
    ),
  );
  return card(c.locale, [
    text(t(c.locale, 'knowledge.title'), { size: 'Medium', weight: 'Bolder' }),
    ...(a.isSample
      ? [text(t(c.locale, 'knowledge.sample'), { color: 'Warning', size: 'Small' })]
      : []),
    text(a.answer),
    text(t(c.locale, 'knowledge.sources'), { weight: 'Bolder', size: 'Small' }),
    ...citations,
    text(t(c.locale, 'knowledge.verify'), { isSubtle: true, size: 'Small' }),
    text(t(c.locale, 'ai.disclosure'), { isSubtle: true, size: 'Small' }),
  ]);
}

/**
 * My onboarding (Guide §9): my own tasks as a new hire, and my team members' cases as a
 * manager. "Mark done" appears only where the caller owns the task kind (the server
 * re-checks every click).
 */
export function onboardingCard(
  c: CardContext,
  v: {
    readonly asNewHire: CaseView | null;
    readonly asManager: readonly (CaseView & { readonly employeeDisplayName: string })[];
  },
): AdaptiveCard {
  const row = (task: TaskView, canComplete: boolean): CardElement => ({
    type: 'Container',
    separator: true,
    items: [
      text(task.title[c.locale], {
        weight: task.status === 'done' ? 'Default' : 'Bolder',
        isSubtle: task.status === 'done',
      }),
      text(
        task.status === 'done'
          ? t(c.locale, 'onboarding.done')
          : task.overdue
            ? t(c.locale, 'onboarding.overdue', { date: formatDate(task.dueDate, c.locale) })
            : t(c.locale, 'onboarding.due', { date: formatDate(task.dueDate, c.locale) }),
        { size: 'Small', color: task.overdue ? 'Attention' : 'Default' },
      ),
      ...(canComplete && task.status === 'open'
        ? [
            {
              type: 'ActionSet',
              actions: [
                execute(
                  t(c.locale, 'onboarding.complete', { title: task.title[c.locale] }),
                  'onboarding.complete',
                  { actionId: `${c.actionId}:${task.taskId}`, taskId: task.taskId },
                  'positive',
                ),
              ],
            },
          ]
        : []),
    ],
  });
  const body: CardElement[] = [
    text(t(c.locale, 'onboarding.title'), { size: 'Large', weight: 'Bolder' }),
    text(t(c.locale, 'onboarding.sample'), { color: 'Warning', size: 'Small' }),
  ];
  if (v.asNewHire !== null) {
    body.push(
      text(
        `${t(c.locale, 'onboarding.mine')} · ${t(c.locale, 'onboarding.progress', { done: v.asNewHire.progress.done, total: v.asNewHire.progress.total })}`,
        { weight: 'Bolder' },
      ),
      ...v.asNewHire.tasks.map((task) => row(task, task.ownerKind === 'new_hire')),
    );
  }
  for (const team of v.asManager) {
    body.push(
      text(
        `${t(c.locale, 'onboarding.team')}: ${team.employeeDisplayName} · ${formatDate(team.startDate, c.locale)} · ${t(c.locale, 'onboarding.progress', { done: team.progress.done, total: team.progress.total })}`,
        { weight: 'Bolder' },
      ),
      ...team.tasks.map((task) => row(task, task.ownerKind === 'manager')),
    );
  }
  if (v.asNewHire === null && v.asManager.length === 0)
    body.push(text(t(c.locale, 'onboarding.none')));
  return card(c.locale, body, [
    execute(t(c.locale, 'menu.myhr'), 'menu.myhr', { actionId: c.actionId }),
  ]);
}

export function onboardingDoneCard(c: CardContext, task: TaskView): AdaptiveCard {
  return card(
    c.locale,
    [
      text(t(c.locale, 'onboarding.completed', { title: task.title[c.locale] }), {
        weight: 'Bolder',
      }),
    ],
    [execute(t(c.locale, 'onboarding.title'), 'menu.onboarding', { actionId: c.actionId })],
  );
}

/** HR view (ON-01): open cases in the HR scope, and a form to open a new case. */
export function hrOnboardingCard(
  c: CardContext,
  v: { readonly items: readonly DashboardRow[] },
): AdaptiveCard {
  const reasons = ['opened_by_mistake', 'hire_withdrawn', 'duplicate', 'other'] as const;
  const rows: CardElement[] =
    v.items.length === 0
      ? [text(t(c.locale, 'hrOnboarding.none'))]
      : v.items.slice(0, 20).map((r) => ({
          type: 'Container',
          separator: true,
          items: [
            text(
              [
                t(c.locale, 'hrOnboarding.row', {
                  name: r.employeeDisplayName,
                  date: formatDate(r.startDate, c.locale),
                  progress: t(c.locale, 'onboarding.progress', {
                    done: r.progress.done,
                    total: r.progress.total,
                  }),
                }),
                ...(r.progress.overdue > 0
                  ? [t(c.locale, 'hrOnboarding.overdueCount', { count: r.progress.overdue })]
                  : []),
              ].join(' · '),
              r.progress.overdue > 0 ? { color: 'Attention' } : {},
            ),
            {
              type: 'Input.ChoiceSet',
              id: `reason_${r.caseId}`,
              label: t(c.locale, 'hrOnboarding.reason'),
              style: 'compact',
              value: 'opened_by_mistake',
              choices: reasons.map((value) => ({
                title: t(c.locale, `hrOnboarding.reason.${value}`),
                value,
              })),
            },
            {
              type: 'ActionSet',
              actions: [
                execute(
                  t(c.locale, 'hrOnboarding.cancel'),
                  'onboarding.cancel',
                  { actionId: `${c.actionId}:${r.caseId}:cancel`, caseId: r.caseId },
                  'destructive',
                ),
              ],
            },
          ],
        }));
  return card(
    c.locale,
    [
      text(t(c.locale, 'hrOnboarding.title'), { size: 'Large', weight: 'Bolder' }),
      text(t(c.locale, 'onboarding.sample'), { isSubtle: true, size: 'Small' }),
      text(t(c.locale, 'hrOnboarding.open'), { weight: 'Bolder' }),
      ...rows,
      text(t(c.locale, 'hrOnboarding.new'), { weight: 'Bolder', separator: true }),
      {
        type: 'Input.Text',
        id: 'employeeId',
        label: t(c.locale, 'hrOnboarding.employeeId'),
        isRequired: true,
        maxLength: 64,
        regex: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$',
      },
      { type: 'Input.Date', id: 'startDate', label: t(c.locale, 'hrOnboarding.startDate') },
    ],
    [
      execute(t(c.locale, 'hrOnboarding.submit'), 'onboarding.open', { actionId: c.actionId }),
      execute(t(c.locale, 'menu.title'), 'menu.show', { actionId: c.actionId }),
    ],
  );
}

export function caseCancelledCard(c: CardContext, v: CaseView): AdaptiveCard {
  return card(
    c.locale,
    [text(t(c.locale, 'hrOnboarding.cancelled', { id: v.employeeId }), { weight: 'Bolder' })],
    [execute(t(c.locale, 'menu.hrOnboarding'), 'menu.hrOnboarding', { actionId: c.actionId })],
  );
}

export function caseOpenedCard(c: CardContext, v: CaseView): AdaptiveCard {
  return card(
    c.locale,
    [
      text(
        t(c.locale, 'hrOnboarding.opened', {
          id: v.employeeId,
          date: formatDate(v.startDate, c.locale),
          total: v.progress.total,
        }),
        { weight: 'Bolder' },
      ),
      text(t(c.locale, 'onboarding.sample'), { isSubtle: true, size: 'Small' }),
    ],
    [execute(t(c.locale, 'menu.hrOnboarding'), 'menu.hrOnboarding', { actionId: c.actionId })],
  );
}

/** Proactive notification (Teams sink). Built from IDs and dates only. */
export function notificationCard(
  c: CardContext,
  n: {
    readonly eventType: string;
    readonly leaveRequestId?: string | undefined;
    readonly dates?: { readonly start: string; readonly end: string } | undefined;
  },
): AdaptiveCard {
  const key = `notify.${n.eventType}` as StringKey;
  const message = t(c.locale, key, {
    id: n.leaveRequestId ?? '',
    idPart: n.leaveRequestId === undefined ? '' : ` (${n.leaveRequestId})`,
    dates: n.dates === undefined ? '' : formatRange(n.dates.start, n.dates.end, c.locale),
  });
  const action = n.eventType.startsWith('onboarding.')
    ? execute(t(c.locale, 'onboarding.title'), 'menu.onboarding', { actionId: c.actionId })
    : n.eventType === 'leave.approval_requested'
      ? execute(t(c.locale, 'menu.approvals'), 'menu.approvals', { actionId: c.actionId })
      : execute(t(c.locale, 'menu.myhr'), 'menu.myhr', { actionId: c.actionId });
  return card(c.locale, [text(message)], n.eventType === 'leave.exception_raised' ? [] : [action]);
}

/** Used to check which string keys exist (error/violation codes come from the server). */
const STRING_PROBE: Readonly<Record<string, string>> = STRINGS.en;
