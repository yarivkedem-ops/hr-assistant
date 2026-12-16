import { z } from 'zod';
import { AIProviderError, redactForAI, type AIProvider, type Intent } from '@hr/ai-providers';

/**
 * Agent orchestrator (ADR-005, ADR-011). The model only classifies the message and suggests
 * form values. The orchestrator picks the tool from a fixed allow-list per intent; tools
 * open forms or read views — none performs a write. Every write still needs the user's
 * explicit confirmation on a summary card and is authorized and audited server-side.
 */
export const tools = [
  'leave.form',
  'leave.balances',
  'my_hr',
  'manager.approvals',
  'knowledge.answer',
  'onboarding.tasks',
  'menu',
] as const;
export type ToolName = (typeof tools)[number];

/** The only tools an intent may lead to. Anything else falls back to the menu. */
export const TOOL_ALLOW_LIST: Readonly<Record<Intent, readonly ToolName[]>> = {
  'leave.request': ['leave.form'],
  'leave.balance': ['leave.balances'],
  'leave.my_requests': ['my_hr'],
  'onboarding.my_tasks': ['onboarding.tasks'],
  'knowledge.question': ['knowledge.answer'],
  'hr_case.open': [],
  out_of_scope: [],
  unknown: ['menu'],
};

/** Suggested form values. Never trusted: the form shows them and the rules re-check them. */
export const leavePrefillSchema = z
  .object({
    leaveTypeId: z.enum(['vacation', 'sick', 'unpaid']).optional(),
    startDate: z.iso.date().optional(),
    endDate: z.iso.date().optional(),
    partialDay: z.enum(['none', 'first_half', 'second_half']).optional(),
  })
  .strict();
export type LeavePrefill = z.infer<typeof leavePrefillSchema>;

export type Proposal =
  | {
      readonly kind: 'tool';
      readonly tool: Exclude<ToolName, 'menu'>;
      readonly prefill?: LeavePrefill;
    }
  | {
      readonly kind: 'refusal';
      /** out_of_scope: not an HR-operations topic. not_available: planned, not built yet. */
      readonly reason: 'out_of_scope' | 'not_available';
      readonly topic: Intent;
    }
  | {
      readonly kind: 'menu';
      readonly reason: 'unknown' | 'low_confidence' | 'ai_unavailable' | 'empty';
    };

/** Topics that exist in the product plan but are not built yet (honest "not yet"). */
const NOT_AVAILABLE: ReadonlySet<Intent> = new Set(['hr_case.open']);

export const MAX_MESSAGE_LENGTH = 1_000;

export interface OrchestratorOptions {
  /** Below this confidence the user gets the structured menu (ADR-005 fallback). */
  readonly confidenceThreshold?: number;
  readonly timeoutMs?: number;
}

export class Orchestrator {
  readonly #ai: AIProvider;
  readonly #threshold: number;
  readonly #timeoutMs: number;

  constructor(ai: AIProvider, options: OrchestratorOptions = {}) {
    this.#ai = ai;
    this.#threshold = options.confidenceThreshold ?? 0.6;
    this.#timeoutMs = options.timeoutMs ?? 3_000;
  }

  async route(
    message: string,
    ctx: { locale: 'he' | 'en'; correlationId: string },
  ): Promise<Proposal> {
    const text = message.trim().slice(0, MAX_MESSAGE_LENGTH);
    if (text === '') return { kind: 'menu', reason: 'empty' };
    // Redaction runs before anything reaches a provider (ADR-005, AI-03).
    const redacted = redactForAI(text);
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, this.#timeoutMs);
    try {
      const aiCtx = { ...ctx, signal: controller.signal };
      const { intent, confidence } = await raceAbort(
        this.#ai.classifyIntent(redacted, aiCtx),
        controller.signal,
      );
      if (confidence < this.#threshold)
        return { kind: 'menu', reason: intent === 'unknown' ? 'unknown' : 'low_confidence' };
      if (intent === 'out_of_scope')
        return { kind: 'refusal', reason: 'out_of_scope', topic: intent };
      if (NOT_AVAILABLE.has(intent))
        return { kind: 'refusal', reason: 'not_available', topic: intent };

      const tool = TOOL_ALLOW_LIST[intent][0];
      if (tool === undefined || tool === 'menu') return { kind: 'menu', reason: 'unknown' };
      if (tool !== 'leave.form') return { kind: 'tool', tool };

      const extraction = await raceAbort(
        this.#ai.extractStructuredFields(redacted, leavePrefillSchema, aiCtx),
        controller.signal,
      );
      return extraction.status === 'extracted'
        ? { kind: 'tool', tool, prefill: extraction.fields }
        : { kind: 'tool', tool };
    } catch (err) {
      // AI unavailable, slow or malformed → structured menu. Workflows never depend on it.
      if (err instanceof AIProviderError || controller.signal.aborted)
        return { kind: 'menu', reason: 'ai_unavailable' };
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
}

function raceAbort<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(new AIProviderError('timeout', 'AI call timed out'));
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    p.then(resolve, reject).finally(() => {
      signal.removeEventListener('abort', onAbort);
    });
  });
}
