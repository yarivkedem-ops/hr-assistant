import corpus from './fixtures/sample-corpus.json' with { type: 'json' };
import { knowledgeItemSchema, type KnowledgeItem, type KnowledgeSource } from './model';

/**
 * The SAMPLE corpus shipped with the repository (synthetic content, `isSample: true`).
 * Every item is validated on load; an invalid fixture fails loudly instead of being indexed.
 */
export class LocalFixtureKnowledgeSource implements KnowledgeSource {
  readonly name = 'local_fixture';
  readonly #items: readonly KnowledgeItem[];

  constructor(items: unknown = corpus) {
    this.#items = Object.freeze(knowledgeItemSchema.array().parse(items));
  }

  listItems(): Promise<readonly KnowledgeItem[]> {
    return Promise.resolve(this.#items);
  }
}
