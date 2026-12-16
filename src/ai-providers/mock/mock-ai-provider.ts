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
  ['leave.request', /vacation|leave|day off|time off|חופש|חופשה|היעדרות|יום חופש/i],
  ['onboarding.my_tasks', /onboarding|my tasks|new employee|קליטה|משימות|עובד חדש/i],
  ['hr_case.open', /open (a )?(case|ticket)|contact hr|פנייה|לפנות ל/i],
  ['knowledge.question', /policy|procedure|how do i|what is the|נוהל|מדיניות|איך/i],
];

/**
 * Deterministic AI stand-in for dev/test (ADR-005). No network, no model.
 * - classifyIntent: keyword rules.
 * - extractStructuredFields: returns registered fixtures (validated by the caller's schema).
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
    const fixture = this.#fixtures.get(input);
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
