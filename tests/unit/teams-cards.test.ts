import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createHRISProvider, type EmployeeId, type LeaveType } from '@hr/hris';
import type { DraftView, LeaveRequestView } from '@hr/leave';
import { RecordingNotificationSink } from '@hr/notifications';
import {
  approvalsCard,
  caseOpenedCard,
  hrOnboardingCard,
  balancesCard,
  CARD_VERSION,
  decidedCard,
  errorCard,
  knowledgeCard,
  onboardingCard,
  leaveFormCard,
  menuCard,
  myHrCard,
  notificationCard,
  refusalCard,
  resultCard,
  STRINGS,
  summaryCard,
  TeamsNotificationSink,
  type AdaptiveCard,
  type CardElement,
  type Locale,
  type ProactiveMessenger,
} from '@hr/teams-app';
import { renderManifest } from '../../apps/teams-app/src/manifest';
import { MOCK_NOW } from '../helpers/auth';

const hris = createHRISProvider('mock', { now: () => MOCK_NOW });
const typesRes = await hris.getLeavePolicies({ correlationId: 'corr-cards-0001' });
const types: readonly LeaveType[] = typesRes.ok ? typesRes.data : [];
const balancesRes = await hris.getLeaveBalances('E-1011' as EmployeeId, {
  correlationId: 'corr-cards-0002',
});
const balances = balancesRes.ok ? balancesRes.data : [];
const reqRes = await hris.getLeaveRequest('LR-0003', { correlationId: 'corr-cards-0003' });
if (!reqRes.ok) throw new Error('seed');
const { externalSystemId: _s, externalRecordId: _r, ...request } = reqRes.data;
const lr: LeaveRequestView = request;

const draft: DraftView = {
  draftId: '3ae59f48-78de-4e0a-a25b-f2718289686f',
  status: 'draft',
  employeeId: 'E-1011' as EmployeeId,
  leaveTypeId: 'vacation',
  startDate: '2027-03-07',
  endDate: '2027-03-31',
  partialDay: 'none',
  quantity: 18,
  route: 'hr_exception',
  exceptions: ['insufficient_balance'],
  leaveRequestId: null,
  expiresAt: '2026-12-16T10:30:00.000Z',
  createdAt: '2026-12-16T10:00:00.000Z',
  isMock: true,
};

const ACTION_ID = 'snapshot-action-0001';
const all = (locale: Locale): Record<string, AdaptiveCard> => {
  const c = { locale, actionId: ACTION_ID };
  return {
    menu: menuCard(c, { isManager: true }),
    menuFallback: menuCard(c, { isManager: false, reason: 'ai_unavailable' }),
    form: leaveFormCard(c, {
      types,
      prefill: { leaveTypeId: 'vacation', startDate: '2027-01-03' },
      violations: [{ code: 'no_working_days' }],
    }),
    summary: summaryCard(c, { draft, types, balanceAfter: -2, unit: 'day' }),
    resultPending: resultCard(c, { outcome: 'submitted', leaveRequest: lr }),
    resultHr: resultCard(c, { outcome: 'hr_review', draft }),
    balances: balancesCard(c, balances, types),
    myHr: myHrCard(c, {
      requests: [lr],
      awaitingHr: [{ ...draft, status: 'hr_review' }],
      types,
      today: '2026-12-16',
      isManager: false,
    }),
    approvals: approvalsCard(c, {
      items: [{ ...lr, employeeDisplayName: 'Daniel Mor (demo)' }],
      types,
    }),
    approvalsEmpty: approvalsCard(c, { items: [], types }),
    hrOnboarding: hrOnboardingCard(c, {
      items: [
        {
          caseId: '00000000-0000-4000-8000-0000000000c1',
          employeeId: 'E-1051' as EmployeeId,
          employeeDisplayName: 'Keren Dagan (demo)',
          startDate: '2027-01-17',
          templateId: 'operations',
          progress: { done: 2, total: 9, overdue: 1 },
          overdueTasks: [],
        },
      ],
    }),
    hrOnboardingEmpty: hrOnboardingCard(c, { items: [] }),
    caseOpened: caseOpenedCard(c, {
      caseId: '00000000-0000-4000-8000-0000000000c1',
      employeeId: 'E-1051' as EmployeeId,
      startDate: '2027-01-17',
      status: 'open',
      templateId: 'operations',
      templateVersion: 1,
      progress: { done: 0, total: 9, overdue: 0 },
      tasks: [],
      isSample: true,
    }),
    approvalsInHris: approvalsCard(c, {
      items: [{ ...lr, employeeDisplayName: 'Daniel Mor (demo)' }],
      types,
      decision: { mode: 'in_hris', deepLink: 'https://hris.example.test/approvals' },
    }),
    approvalsNotSupported: approvalsCard(c, {
      items: [{ ...lr, employeeDisplayName: 'Daniel Mor (demo)' }],
      types,
      decision: { mode: 'not_supported' },
    }),
    decided: decidedCard(c, { ...lr, status: 'approved' }),
    refusal: refusalCard(c, 'out_of_scope'),
    groupChat: refusalCard(c, 'groupChat'),
    error: errorCard(c, {
      code: 'NOT_SUPPORTED',
      reason: 'requires_human_in_hris',
      correlationId: 'corr-cards-0004',
      deepLink: 'https://hris.example.test/a',
    }),
    errorViolations: errorCard(c, {
      code: 'RULE_VIOLATION',
      correlationId: 'corr-cards-0005',
      violations: [{ code: 'insufficient_notice' }, { code: 'made_up_code' }],
    }),
    knowledgeAnswer: knowledgeCard(c, {
      status: 'answered',
      answer: 'Employees may work from home up to 2 days a week in this sample.',
      citations: [
        {
          sourceId: 'KB-003@v3#p2',
          itemId: 'KB-003',
          version: 3,
          title: 'Working from home (sample)',
          approvedAt: '2026-10-15',
          validFrom: '2026-10-15',
          isSample: true,
        },
      ],
      isSample: true,
    }),
    knowledgeRefusal: knowledgeCard(c, {
      status: 'refused',
      reason: 'no_approved_source',
      offerHrContact: true,
    }),
    onboarding: onboardingCard(c, {
      asNewHire: {
        caseId: '7f1c0a9e-2b3d-4c5e-8f60-718293a4b5c6',
        employeeId: 'E-1015' as EmployeeId,
        startDate: '2026-12-20',
        status: 'open',
        templateId: 'operations-supervisor',
        templateVersion: 1,
        progress: { done: 1, total: 3, overdue: 1 },
        isSample: true,
        tasks: [
          {
            taskId: '0a0a0a0a-0000-4000-8000-000000000001',
            taskKey: 'code_of_conduct',
            title: {
              en: 'Read and acknowledge the code of conduct (sample)',
              he: 'קריאה ואישור של קוד ההתנהגות (דוגמה)',
            },
            ownerKind: 'new_hire',
            ownerEmployeeId: 'E-1015' as EmployeeId,
            visibility: 'all',
            dueDate: '2026-12-23',
            status: 'open',
            overdue: false,
            completedAt: null,
          },
          {
            taskId: '0a0a0a0a-0000-4000-8000-000000000002',
            taskKey: 'welcome_meeting',
            title: { en: 'Hold a welcome meeting (sample)', he: 'פגישת קבלת פנים (דוגמה)' },
            ownerKind: 'manager',
            ownerEmployeeId: 'E-1002' as EmployeeId,
            visibility: 'all',
            dueDate: '2026-12-14',
            status: 'open',
            overdue: true,
            completedAt: null,
          },
          {
            taskId: '0a0a0a0a-0000-4000-8000-000000000003',
            taskKey: 'review_details',
            title: {
              en: 'Review your personal details in the HR system (sample)',
              he: 'בדיקת הפרטים האישיים במערכת משאבי האנוש (דוגמה)',
            },
            ownerKind: 'new_hire',
            ownerEmployeeId: 'E-1015' as EmployeeId,
            visibility: 'all',
            dueDate: '2026-12-25',
            status: 'done',
            overdue: false,
            completedAt: '2026-12-16T09:00:00.000Z',
          },
        ],
      },
      asManager: [],
    }),
    notification: notificationCard(c, {
      eventType: 'leave.approved',
      leaveRequestId: 'LR-0003',
      dates: { start: '2026-12-27', end: '2026-12-29' },
    }),
  };
};

function walk(e: CardElement, visit: (e: CardElement) => void): void {
  visit(e);
  for (const key of ['items', 'actions'] as const) {
    const children = e[key];
    if (Array.isArray(children)) for (const child of children as CardElement[]) walk(child, visit);
  }
}

describe('Adaptive Card snapshots (EN + HE)', () => {
  for (const locale of ['en', 'he'] as const) {
    for (const [name, card] of Object.entries(all(locale))) {
      it(`${locale}: ${name}`, () => {
        expect(card).toMatchSnapshot();
      });
    }
  }
});

describe('card invariants', () => {
  for (const locale of ['en', 'he'] as const) {
    it(`${locale}: every card has the DEMO banner first, version ${CARD_VERSION}, correct direction, safe actions`, () => {
      for (const [name, card] of Object.entries(all(locale))) {
        expect(card.version, name).toBe('1.5');
        expect(card.rtl, name).toBe(locale === 'he');
        expect(card.body[0], name).toMatchObject({
          type: 'Container',
          style: 'attention',
          items: [{ text: STRINGS[locale]['banner.demo'] }],
        });
        const elements: CardElement[] = [];
        for (const e of [...card.body, ...(card.actions ?? [])]) walk(e, (x) => elements.push(x));
        for (const e of elements) {
          if (e['type'] === 'Action.OpenUrl') expect(String(e['url']), name).toMatch(/^https:\/\//);
          if (e['type'] === 'Action.Submit') throw new Error(`${name}: use Action.Execute`);
          if (e['type'] === 'Action.Execute') {
            const data = e['data'] as Record<string, unknown>;
            expect(typeof data['actionId'], name).toBe('string');
            // Action data carries IDs and codes only — never names, emails or free text.
            expect(JSON.stringify(data), name).not.toMatch(/demo\)|@|\s/);
          }
          if (typeof e['type'] === 'string' && e['type'].startsWith('Input.'))
            expect(typeof e['id'], name).toBe('string');
        }
      }
    });
  }

  it('unknown violation codes are dropped, never shown raw', () => {
    expect(JSON.stringify(all('en')['errorViolations'])).not.toContain('made_up_code');
  });

  it('a non-https deep link is never offered', () => {
    const card = errorCard(
      { locale: 'en', actionId: ACTION_ID },
      { code: 'NOT_SUPPORTED', correlationId: 'c-12345678', deepLink: 'javascript:alert(1)' },
    );
    expect(JSON.stringify(card)).not.toContain('javascript');
  });
});

describe('he/en strings (PRD §12)', () => {
  it('both languages have the same keys and no empty values; Hebrew is Hebrew', () => {
    expect(Object.keys(STRINGS.he).sort()).toEqual(Object.keys(STRINGS.en).sort());
    for (const locale of ['en', 'he'] as const)
      for (const [k, v] of Object.entries(STRINGS[locale]))
        expect(v.trim(), `${locale}:${k}`).not.toBe('');
    for (const [k, v] of Object.entries(STRINGS.he))
      if (!k.startsWith('error.reference')) expect(v, k).toMatch(/[֐-׿]/);
  });

  it('placeholders match between languages', () => {
    const ph = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const k of Object.keys(STRINGS.en) as (keyof typeof STRINGS.en)[])
      expect(ph(STRINGS.he[k]), k).toEqual(ph(STRINGS.en[k]));
  });
});

describe('Teams app manifest (ADR-004)', () => {
  const dir = new URL('../../apps/teams-app/manifest/', import.meta.url);
  const template = readFileSync(new URL('manifest.template.json', dir), 'utf8');
  const env = {
    TEAMS_APP_ID: '0f0f0f0f-1111-4222-8333-444444444444',
    BOT_ID: '1f1f1f1f-1111-4222-8333-444444444444',
    AAD_APP_CLIENT_ID: '2f2f2f2f-1111-4222-8333-444444444444',
    API_DOMAIN: 'hr-assistant.example.test',
    DEVELOPER_NAME: 'Example Ltd (demo)',
    DEVELOPER_WEBSITE_URL: 'https://example.test',
    DEVELOPER_PRIVACY_URL: 'https://example.test/privacy',
    DEVELOPER_TERMS_URL: 'https://example.test/terms',
  };

  it('personal scope only: no team/group chat, tabs, RSC or file access; single-tenant SSO', () => {
    const m = JSON.parse(renderManifest(template, env)) as Record<string, unknown>;
    expect(m['manifestVersion']).toBe('1.31');
    const bots = m['bots'] as {
      scopes: string[];
      supportsFiles: boolean;
      commandLists: { scopes: string[] }[];
    }[];
    expect(bots).toHaveLength(1);
    expect(bots[0]?.scopes).toEqual(['personal']);
    expect(bots[0]?.supportsFiles).toBe(false);
    expect(bots[0]?.commandLists.every((c) => c.scopes.join() === 'personal')).toBe(true);
    for (const forbidden of [
      'staticTabs',
      'configurableTabs',
      'composeExtensions',
      'authorization',
      'permissions',
      'devicePermissions',
      'graphConnector',
    ]) {
      expect(m, forbidden).not.toHaveProperty(forbidden);
    }
    expect(m['webApplicationInfo']).toEqual({
      id: env.AAD_APP_CLIENT_ID,
      resource: `api://${env.API_DOMAIN}/${env.AAD_APP_CLIENT_ID}`,
    });
    expect(JSON.stringify(m['name'])).toContain('DEMO');
  });

  it('refuses to render without valid identifiers (never invents IDs)', () => {
    expect(() => renderManifest(template, {})).toThrow(/TEAMS_APP_ID: must be a GUID/);
    expect(() => renderManifest(template, { ...env, API_DOMAIN: 'evil.test/"x' })).toThrow(
      /API_DOMAIN/,
    );
    expect(() =>
      renderManifest(template, { ...env, DEVELOPER_PRIVACY_URL: 'http://example.test' }),
    ).toThrow(/DEVELOPER_PRIVACY_URL/);
    expect(() => renderManifest('{"x":"${{SOMETHING_ELSE}}"}', env)).toThrow(/unknown placeholder/);
  });

  it('ships the Hebrew localization and correctly sized icons', () => {
    const he = JSON.parse(readFileSync(new URL('he-il.json', dir), 'utf8')) as Record<
      string,
      string
    >;
    expect(he['name.short']).toMatch(/הדגמה/);
    const size = (f: string) => {
      const b = readFileSync(new URL(f, dir));
      return [b.readUInt32BE(16), b.readUInt32BE(20)];
    };
    expect(size('color.png')).toEqual([192, 192]);
    expect(size('outline.png')).toEqual([32, 32]);
  });
});

describe('Teams notification sink', () => {
  const event = {
    eventId: 'evt-1',
    eventType: 'leave.approved' as const,
    recipient: { kind: 'employee' as const, employeeId: 'E-1012' as EmployeeId },
    leaveRequestId: 'LR-0003',
    correlationId: 'corr-sink-0001',
    attempts: 0,
  };

  it("renders the card in the recipient's locale from IDs and HRIS dates", async () => {
    const sent: { eventId: string; card: AdaptiveCard }[] = [];
    const messenger: ProactiveMessenger = {
      send: (_r, eventId, render) => {
        sent.push({ eventId, card: render('he') });
        return Promise.resolve('sent');
      },
    };
    await new TeamsNotificationSink({ messenger, hris }).deliver(event);
    expect(sent[0]?.eventId).toBe('evt-1');
    expect(JSON.stringify(sent[0]?.card)).toContain(
      'בקשת החופשה LR-0003 (27/12/2026 – 29/12/2026) אושרה.',
    );
  });

  it('retries later when the person has no conversation yet or the HRIS is down', async () => {
    const none: ProactiveMessenger = { send: () => Promise.resolve('no_conversation') };
    await expect(
      new TeamsNotificationSink({ messenger: none, hris }).deliver(event),
    ).rejects.toThrow('no_conversation');
    const down = createHRISProvider('mock', { faults: { getLeaveRequest: 'unavailable' } });
    const ok: ProactiveMessenger = { send: () => Promise.resolve('sent') };
    await expect(
      new TeamsNotificationSink({ messenger: ok, hris: down }).deliver(event),
    ).rejects.toThrow('hris_unavailable');
    expect(new RecordingNotificationSink().name).toBe('recording');
  });
});
