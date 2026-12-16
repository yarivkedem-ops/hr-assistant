import type { z } from 'zod';
import type { RedactedText } from './redacted-text';

/**
 * Vendor-neutral AI provider contract (ADR-005).
 *
 * Invariants for every implementation:
 * - Receives only redacted text (type-enforced via RedactedText) and no user identity.
 * - Returns proposals/data only. It never executes business actions, never has
 *   database access, and its output is untrusted input to the orchestrator.
 * - Model/vendor names never appear in business code; selection is by configuration.
 */
export const supportedIntents = [
  'leave.request',
  'leave.balance',
  'leave.my_requests',
  'onboarding.my_tasks',
  'knowledge.question',
  'hr_case.open',
  'out_of_scope',
  'unknown',
] as const;
export type Intent = (typeof supportedIntents)[number];

export interface AIRequestContext {
  readonly correlationId: string;
  readonly locale: 'he' | 'en';
  readonly signal?: AbortSignal;
}

export interface IntentResult {
  readonly intent: Intent;
  /** 0..1. Callers fall back to structured forms below their threshold. */
  readonly confidence: number;
}

export type ExtractionResult<T> =
  { readonly status: 'extracted'; readonly fields: T } | { readonly status: 'no_extraction' };

export interface GroundingPassage {
  /** ID of an approved, published knowledge item. */
  readonly sourceId: string;
  readonly title: string;
  readonly text: RedactedText;
}

export type GroundedAnswer =
  | {
      readonly status: 'answered';
      readonly answer: string;
      readonly citations: readonly string[];
      readonly confidence: number;
    }
  | {
      readonly status: 'refused';
      readonly reason: 'no_approved_source' | 'low_confidence' | 'conflicting_sources';
    };

export interface AIProvider {
  readonly name: string;
  classifyIntent(input: RedactedText, ctx: AIRequestContext): Promise<IntentResult>;
  extractStructuredFields<T>(
    input: RedactedText,
    schema: z.ZodType<T>,
    ctx: AIRequestContext,
  ): Promise<ExtractionResult<T>>;
  generateGroundedAnswer(
    question: RedactedText,
    passages: readonly GroundingPassage[],
    ctx: AIRequestContext,
  ): Promise<GroundedAnswer>;
}

export class AIProviderError extends Error {
  readonly kind: 'timeout' | 'unavailable' | 'invalid_response';

  constructor(kind: 'timeout' | 'unavailable' | 'invalid_response', message: string) {
    super(message);
    this.name = 'AIProviderError';
    this.kind = kind;
  }
}
