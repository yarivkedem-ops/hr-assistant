import type {
  AIProvider,
  AIRequestContext,
  ExtractionResult,
  GroundedAnswer,
  GroundingPassage,
  Intent,
  IntentResult,
} from '../interfaces/ai-provider';
import type { RedactedText } from '../interfaces/redacted-text';
import type { z } from 'zod';

/** Ordered keyword rules (Hebrew + English). First match wins; fully deterministic. */
const INTENT_RULES: readonly (readonly [Intent, RegExp])[] = [
  [
    'out_of_scope',
    /salary|raise|promotion|performance review|fire|layoff|recruit|hiring|שכר|העלאה|קידום|הערכת ביצועים|פיטור|גיוס/i,
  ],
  ['leave.balance', /balance|how many (vacation|leave) days|יתרה|כמה ימי/i],
  ['leave.my_requests', /my requests|status of my|הבקשות שלי|סטטוס/i],
  // Questions about rules come before the leave keywords: "what is the leave policy?" is a
  // knowledge question, not a leave request.
  ['knowledge.question', /policy|procedure|how do i|what is the|נוהל|מדיניות|איך/i],
  ['leave.request', /vacation|leave|sick|day off|time off|מחלה|חופש|חופשה|היעדרות|יום חופש/i],
  ['onboarding.my_tasks', /onboarding|my tasks|new employee|קליטה|משימות|עובד חדש/i],
  ['hr_case.open', /open (a )?(case|ticket)|contact hr|פנייה|לפנות ל/i],
];

const LEAVE_TYPE_RULES: readonly (readonly [string, RegExp])[] = [
  ['sick', /\bsick\b|מחלה/i],
  ['unpaid', /unpaid|ללא תשלום|חל"ת/i],
  ['vacation', /vacation|holiday|day off|time off|חופש|חופשה/i],
];

/** ISO (2027-01-03) or day-first (3/1/2027, 3.1.2027) dates, in order of appearance. */
function findDates(text: string): string[] {
  const out: string[] = [];
  const re = /\b(\d{4})-(\d{2})-(\d{2})\b|\b(\d{1,2})[./](\d{1,2})[./](\d{4})\b/g;
  for (const m of text.matchAll(re)) {
    const [y, mo, d] =
      m[1] !== undefined ? [m[1], m[2] ?? '', m[3] ?? ''] : [m[6] ?? '', m[5] ?? '', m[4] ?? ''];
    out.push(`${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`);
  }
  return out;
}

/**
 * Rule-based leave-field candidate (only stated values; never guesses). The caller's schema
 * decides whether it is usable, so other schemas simply get `no_extraction`.
 */
function leaveCandidate(text: string): Record<string, string> | undefined {
  const candidate: Record<string, string> = {};
  const type = LEAVE_TYPE_RULES.find(([, re]) => re.test(text));
  if (type) candidate['leaveTypeId'] = type[0];
  const dates = findDates(text);
  if (dates[0] !== undefined) {
    candidate['startDate'] = dates[0];
    candidate['endDate'] = dates[1] ?? dates[0];
  }
  if (/half[- ]day|חצי יום/i.test(text)) candidate['partialDay'] = 'first_half';
  return Object.keys(candidate).length === 0 ? undefined : candidate;
}

/**
 * Deterministic AI stand-in for dev/test (ADR-005). No network, no model.
 * - classifyIntent: keyword rules.
 * - extractStructuredFields: registered fixtures, else rule-based leave fields (stated
 *   values only), always validated by the caller's schema.
 * - generateGroundedAnswer: extractive; refuses without an approved source.
 */
export class MockAIProvider implements AIProvider {
  readonly name = 'mock';
  readonly #fixtures: ReadonlyMap<string, unknown>;

  constructor(extractionFixtures: ReadonlyMap<string, unknown> = new Map()) {
    this.#fixtures = extractionFixtures;
  }

  classifyIntent(input: RedactedText, _ctx: AIRequestContext): Promise<IntentResult> {
    const match = INTENT_RULES.find(([, re]) => re.test(input));
    return Promise.resolve(
      match ? { intent: match[0], confidence: 0.9 } : { intent: 'unknown', confidence: 0 },
    );
  }

  extractStructuredFields<T>(
    input: RedactedText,
    schema: z.ZodType<T>,
    _ctx: AIRequestContext,
  ): Promise<ExtractionResult<T>> {
    const fixture = this.#fixtures.get(input) ?? leaveCandidate(input);
    if (fixture === undefined) return Promise.resolve({ status: 'no_extraction' });
    const parsed = schema.safeParse(fixture);
    return Promise.resolve(
      parsed.success ? { status: 'extracted', fields: parsed.data } : { status: 'no_extraction' },
    );
  }

  generateGroundedAnswer(
    _question: RedactedText,
    passages: readonly GroundingPassage[],
    _ctx: AIRequestContext,
  ): Promise<GroundedAnswer> {
    const first = passages[0];
    if (first === undefined)
      return Promise.resolve({ status: 'refused', reason: 'no_approved_source' });
    return Promise.resolve({
      status: 'answered',
      answer: first.text.slice(0, 500),
      citations: [first.sourceId],
      confidence: 0.8,
    });
  }
}
