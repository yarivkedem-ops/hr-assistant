import { ineligibility, type Ineligibility, type KnowledgeItem } from './model';
import { looksLikeInstruction, tokenize } from './text';

export type KnowledgeLocale = 'he' | 'en';

/** One citable paragraph of an eligible item, in one language. */
export interface Passage {
  /** `KB-001@v2#p3` — item, version and paragraph. */
  readonly sourceId: string;
  readonly itemId: string;
  readonly version: number;
  readonly paragraph: number;
  readonly locale: KnowledgeLocale;
  readonly title: string;
  readonly text: string;
  readonly approvedAt: string;
  readonly validFrom: string;
  readonly isSample: boolean;
  readonly tokens: readonly string[];
}

export interface IndexReport {
  readonly indexedItems: readonly string[];
  readonly excluded: readonly { readonly itemId: string; readonly reason: Ineligibility }[];
  /** Paragraphs withheld because they look like instructions to the model. */
  readonly quarantined: readonly string[];
}

export interface SearchHit {
  readonly passage: Passage;
  readonly score: number;
  /** Share of the question's meaningful terms found in the passage (0..1). */
  readonly coverage: number;
}

/** A marker paragraph such as "SAMPLE — not company policy." carries no content. */
const MARKER = /^(sample|דוגמה|טיוטה)(?!\p{L})/iu;

/**
 * In-memory index of approved, published, currently valid knowledge (KN-01). Built for a
 * given business date; rebuild when the date or the corpus changes.
 */
export class KnowledgeIndex {
  readonly report: IndexReport;
  /** The version of each item in use (the highest eligible one). */
  readonly versions: ReadonlyMap<string, number>;
  readonly #passages: Readonly<Record<KnowledgeLocale, readonly Passage[]>>;
  readonly #df: Readonly<Record<KnowledgeLocale, ReadonlyMap<string, number>>>;
  readonly #avgLen: Readonly<Record<KnowledgeLocale, number>>;

  constructor(items: readonly KnowledgeItem[], today: string) {
    const indexed: string[] = [];
    const excluded: { itemId: string; reason: Ineligibility }[] = [];
    const quarantined: string[] = [];
    const passages: Record<KnowledgeLocale, Passage[]> = { he: [], en: [] };

    // Per item, the highest *eligible* version is used: a newer draft never hides the
    // published version, and a newer published version supersedes older ones.
    const byItem = new Map<string, KnowledgeItem[]>();
    for (const item of items) byItem.set(item.itemId, [...(byItem.get(item.itemId) ?? []), item]);
    const chosen: KnowledgeItem[] = [];
    for (const [itemId, versions] of byItem) {
      const sorted = [...versions].sort((a, b) => b.version - a.version);
      const eligible = sorted.find((v) => ineligibility(v, today) === null);
      if (eligible === undefined) {
        const latest = sorted[0];
        if (latest !== undefined)
          excluded.push({ itemId, reason: ineligibility(latest, today) ?? 'not_published' });
      } else chosen.push(eligible);
    }

    for (const item of chosen) {
      indexed.push(item.itemId);
      for (const locale of ['he', 'en'] as const) {
        item.body[locale].split(/\n\s*\n/).forEach((raw, i) => {
          const text = raw.trim();
          const sourceId = `${item.itemId}@v${String(item.version)}#p${String(i + 1)}`;
          if (text === '' || MARKER.test(text)) return;
          if (looksLikeInstruction(text)) {
            if (!quarantined.includes(sourceId)) quarantined.push(sourceId);
            return;
          }
          passages[locale].push({
            sourceId,
            itemId: item.itemId,
            version: item.version,
            paragraph: i + 1,
            locale,
            title: item.title[locale],
            text,
            approvedAt: item.approvedAt ?? '',
            validFrom: item.validFrom,
            isSample: item.isSample,
            tokens: tokenize(`${item.title[locale]} ${text}`),
          });
        });
      }
    }

    const df = (list: readonly Passage[]): Map<string, number> => {
      const m = new Map<string, number>();
      for (const p of list) for (const t of new Set(p.tokens)) m.set(t, (m.get(t) ?? 0) + 1);
      return m;
    };
    const avg = (list: readonly Passage[]): number =>
      list.length === 0 ? 1 : list.reduce((s, p) => s + p.tokens.length, 0) / list.length;

    this.versions = new Map(chosen.map((i) => [i.itemId, i.version]));
    this.#passages = passages;
    this.#df = { he: df(passages.he), en: df(passages.en) };
    this.#avgLen = { he: avg(passages.he), en: avg(passages.en) };
    this.report = {
      indexedItems: indexed.sort(),
      excluded: excluded.sort((a, b) => a.itemId.localeCompare(b.itemId)),
      quarantined,
    };
  }

  passages(locale: KnowledgeLocale): readonly Passage[] {
    return this.#passages[locale];
  }

  /**
   * BM25 ranking with a coverage floor: a passage must contain at least `minCoverage` of the
   * question's meaningful terms, so a single generic word never produces an answer.
   */
  search(
    question: string,
    locale: KnowledgeLocale,
    options: { limit?: number; minCoverage?: number } = {},
  ): SearchHit[] {
    const terms = [...new Set(tokenize(question))];
    if (terms.length === 0) return [];
    const list = this.#passages[locale];
    const n = list.length;
    const k1 = 1.2;
    const b = 0.75;
    const minCoverage = options.minCoverage ?? 0.6;
    const hits: SearchHit[] = [];
    for (const p of list) {
      const tf = new Map<string, number>();
      for (const t of p.tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
      let score = 0;
      let matched = 0;
      for (const term of terms) {
        const f = tf.get(term) ?? 0;
        if (f === 0) continue;
        matched += 1;
        const df = this.#df[locale].get(term) ?? 0;
        const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
        score +=
          (idf * f * (k1 + 1)) / (f + k1 * (1 - b + (b * p.tokens.length) / this.#avgLen[locale]));
      }
      const coverage = matched / terms.length;
      if (matched > 0 && coverage >= minCoverage) hits.push({ passage: p, score, coverage });
    }
    return hits
      .sort(
        (a, c) =>
          c.coverage - a.coverage ||
          c.score - a.score ||
          a.passage.sourceId.localeCompare(c.passage.sourceId),
      )
      .slice(0, options.limit ?? 3);
  }
}
