import { z } from 'zod';
import { redactForAI, type AIProvider, type GroundingPassage } from '@hr/ai-providers';
import type { Action, Resource } from '@hr/authorization';
import { businessDate } from '@hr/leave';
import { currentCorrelationId } from '@hr/observability';
import { AppError, parseOrThrow } from '@hr/shared';
import type { KnowledgeSource } from './model';
import { KnowledgeIndex, type KnowledgeLocale, type Passage } from './search-index';
import { looksLikeInstruction } from './text';

export type Gate = (
  action: Action,
  resource: Resource,
  options?: { denyAs?: 403 | 404 },
) => Promise<unknown>;

export interface Citation {
  readonly sourceId: string;
  readonly itemId: string;
  readonly version: number;
  readonly title: string;
  readonly approvedAt: string;
  readonly validFrom: string;
  readonly isSample: boolean;
}

export type RefusalReason =
  | 'no_approved_source'
  | 'low_confidence'
  | 'conflicting_sources'
  | 'invalid_answer'
  | 'ai_unavailable';

export type KnowledgeAnswer =
  | {
      readonly status: 'answered';
      readonly answer: string;
      readonly citations: readonly Citation[];
      /** True when any cited source is sample content (demo). */
      readonly isSample: boolean;
    }
  | {
      readonly status: 'refused';
      readonly reason: RefusalReason;
      /** Always offered: the person can take the question to HR (PRD §5.3). */
      readonly offerHrContact: true;
    };

export interface KnowledgeItemSummary {
  readonly itemId: string;
  readonly version: number;
  readonly title: { readonly he: string; readonly en: string };
  readonly approvedAt: string | null;
  readonly validFrom: string;
  readonly validTo: string | null;
  readonly isSample: boolean;
}

export const askInputSchema = z.strictObject({
  question: z.string().trim().min(1).max(1_000),
  locale: z.enum(['he', 'en']).default('en'),
});

export interface KnowledgeServiceDeps {
  readonly source: KnowledgeSource;
  readonly ai: AIProvider;
  readonly now: () => Date;
  readonly timeZone: string;
  readonly aiTimeoutMs?: number;
  /** Minimum provider confidence for an answer (below it: refuse and offer HR). */
  readonly minConfidence?: number;
}

const refuse = (reason: RefusalReason): KnowledgeAnswer => ({
  status: 'refused',
  reason,
  offerHrContact: true,
});

/**
 * Approved HR knowledge Q&A (PRD §5.3, ADR-011). Answers only from published, approved,
 * currently valid items; every answer cites item, version and dates; anything else is a
 * refusal with an offer to contact HR. Documents and questions are data, never instructions.
 */
export class KnowledgeService {
  readonly #d: KnowledgeServiceDeps;
  #cache: { day: string; index: KnowledgeIndex } | undefined;

  constructor(deps: KnowledgeServiceDeps) {
    this.#d = deps;
  }

  /** The index for today's business date (rebuilt when the date changes). */
  async index(): Promise<KnowledgeIndex> {
    const day = businessDate(this.#d.now(), this.#d.timeZone);
    if (this.#cache?.day !== day) {
      this.#cache = { day, index: new KnowledgeIndex(await this.#d.source.listItems(), day) };
    }
    return this.#cache.index;
  }

  /** Published, approved, currently valid items (metadata only). */
  async listItems(gate: Gate): Promise<KnowledgeItemSummary[]> {
    await gate('knowledge.read', { type: 'knowledge_base' });
    const { versions } = await this.index();
    return (await this.#d.source.listItems())
      .filter((i) => versions.get(i.itemId) === i.version)
      .map((i) => ({
        itemId: i.itemId,
        version: i.version,
        title: i.title,
        approvedAt: i.approvedAt,
        validFrom: i.validFrom,
        validTo: i.validTo,
        isSample: i.isSample,
      }))
      .sort((a, b) => a.itemId.localeCompare(b.itemId));
  }

  async ask(input: unknown, gate: Gate): Promise<KnowledgeAnswer> {
    const { question, locale } = parseOrThrow(askInputSchema, input);
    await gate('knowledge.read', { type: 'knowledge_base' });
    const hits = (await this.index()).search(question, locale);
    if (hits.length === 0) return refuse('no_approved_source');
    return this.#ground(
      question,
      locale,
      hits.map((h) => h.passage),
    );
  }

  async #ground(
    question: string,
    locale: KnowledgeLocale,
    passages: readonly Passage[],
  ): Promise<KnowledgeAnswer> {
    const byId = new Map(passages.map((p) => [p.sourceId, p]));
    // Separate channels: passages and the question go to the provider as data (ADR-011).
    const grounding: GroundingPassage[] = passages.map((p) => ({
      sourceId: p.sourceId,
      title: p.title,
      text: redactForAI(p.text),
    }));
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, this.#d.aiTimeoutMs ?? 5_000);
    let res;
    try {
      res = await Promise.race([
        this.#d.ai.generateGroundedAnswer(redactForAI(question), grounding, {
          correlationId: currentCorrelationId() ?? 'knowledge',
          locale,
          signal: controller.signal,
        }),
        new Promise<never>((_r, reject) => {
          controller.signal.addEventListener('abort', () => {
            reject(new AppError('DEPENDENCY_UNAVAILABLE'));
          });
        }),
      ]);
    } catch {
      return refuse('ai_unavailable');
    } finally {
      clearTimeout(timer);
    }

    if (res.status === 'refused') return refuse(res.reason);
    if (res.confidence < (this.#d.minConfidence ?? 0.5)) return refuse('low_confidence');
    // Output checks: every citation must be a passage we provided; no uncited answers;
    // nothing that reads as an instruction (a model echoing injected text) is shown.
    const cited = [...new Set(res.citations)];
    const answer = res.answer.trim();
    if (
      cited.length === 0 ||
      cited.some((id) => !byId.has(id)) ||
      answer === '' ||
      answer.length > 1_500 ||
      looksLikeInstruction(answer)
    ) {
      return refuse('invalid_answer');
    }
    const citations = cited.map((id) => {
      const p = byId.get(id);
      if (p === undefined) throw new Error('unreachable');
      return {
        sourceId: p.sourceId,
        itemId: p.itemId,
        version: p.version,
        title: p.title,
        approvedAt: p.approvedAt,
        validFrom: p.validFrom,
        isSample: p.isSample,
      };
    });
    return { status: 'answered', answer, citations, isSample: citations.some((c) => c.isSample) };
  }
}
