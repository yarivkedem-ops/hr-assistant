/**
 * Minimal Prometheus metrics (text exposition format 0.0.4), with no external dependency.
 *
 * Labels carry only fixed codes and route templates, never IDs, names or request content,
 * so a scrape exposes no personal data and label cardinality stays bounded.
 */

type Labels = Readonly<Record<string, string>>;

const NAME = /^[a-z_][a-z0-9_]*$/;

const escapeValue = (v: string): string =>
  v.replaceAll('\\', '\\\\').replaceAll('\n', '\\n').replaceAll('"', '\\"');

const labelKey = (names: readonly string[], labels: Labels): string =>
  names.map((n) => labels[n] ?? '').join('\u0000');

const renderLabels = (names: readonly string[], values: readonly string[], extra = ''): string => {
  const parts = names.map((n, i) => `${n}="${escapeValue(values[i] ?? '')}"`);
  if (extra !== '') parts.push(extra);
  return parts.length === 0 ? '' : `{${parts.join(',')}}`;
};

const fmt = (n: number): string =>
  Number.isFinite(n) ? String(n) : n > 0 ? '+Inf' : n < 0 ? '-Inf' : 'NaN';

abstract class Metric {
  readonly name: string;
  readonly help: string;
  readonly labelNames: readonly string[];

  constructor(name: string, help: string, labelNames: readonly string[]) {
    if (!NAME.test(name) || labelNames.some((l) => !NAME.test(l)))
      throw new Error(`invalid metric or label name: ${name}`);
    this.name = name;
    this.help = help;
    this.labelNames = labelNames;
  }

  protected check(labels: Labels): void {
    for (const key of Object.keys(labels))
      if (!this.labelNames.includes(key)) throw new Error(`unknown label ${key} on ${this.name}`);
  }

  abstract render(): string[];
}

export class Counter extends Metric {
  readonly #values = new Map<string, { labels: string[]; value: number }>();

  inc(labels: Labels = {}, by = 1): void {
    this.check(labels);
    if (by < 0) throw new Error('a counter only goes up');
    const key = labelKey(this.labelNames, labels);
    const cur = this.#values.get(key);
    if (cur === undefined)
      this.#values.set(key, { labels: this.labelNames.map((n) => labels[n] ?? ''), value: by });
    else cur.value += by;
  }

  get(labels: Labels = {}): number {
    return this.#values.get(labelKey(this.labelNames, labels))?.value ?? 0;
  }

  render(): string[] {
    return [
      `# HELP ${this.name} ${this.help}`,
      `# TYPE ${this.name} counter`,
      ...[...this.#values.values()].map(
        (v) => `${this.name}${renderLabels(this.labelNames, v.labels)} ${fmt(v.value)}`,
      ),
    ];
  }
}

export class Gauge extends Metric {
  readonly #values = new Map<string, { labels: string[]; value: number }>();

  set(labels: Labels, value: number): void {
    this.check(labels);
    this.#values.set(labelKey(this.labelNames, labels), {
      labels: this.labelNames.map((n) => labels[n] ?? ''),
      value,
    });
  }

  get(labels: Labels = {}): number | undefined {
    return this.#values.get(labelKey(this.labelNames, labels))?.value;
  }

  render(): string[] {
    return [
      `# HELP ${this.name} ${this.help}`,
      `# TYPE ${this.name} gauge`,
      ...[...this.#values.values()].map(
        (v) => `${this.name}${renderLabels(this.labelNames, v.labels)} ${fmt(v.value)}`,
      ),
    ];
  }
}

export class Histogram extends Metric {
  readonly buckets: readonly number[];
  readonly #values = new Map<
    string,
    { labels: string[]; counts: number[]; sum: number; count: number }
  >();

  constructor(name: string, help: string, labelNames: readonly string[], buckets: number[]) {
    super(name, help, labelNames);
    this.buckets = [...buckets].sort((a, b) => a - b);
  }

  observe(labels: Labels, value: number): void {
    this.check(labels);
    const key = labelKey(this.labelNames, labels);
    let cur = this.#values.get(key);
    if (cur === undefined) {
      cur = {
        labels: this.labelNames.map((n) => labels[n] ?? ''),
        counts: this.buckets.map(() => 0),
        sum: 0,
        count: 0,
      };
      this.#values.set(key, cur);
    }
    const slot = cur;
    this.buckets.forEach((b, i) => {
      if (value <= b) slot.counts[i] = (slot.counts[i] ?? 0) + 1;
    });
    cur.sum += value;
    cur.count += 1;
  }

  render(): string[] {
    const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} histogram`];
    for (const v of this.#values.values()) {
      this.buckets.forEach((b, i) => {
        lines.push(
          `${this.name}_bucket${renderLabels(this.labelNames, v.labels, `le="${fmt(b)}"`)} ${fmt(v.counts[i] ?? 0)}`,
        );
      });
      lines.push(
        `${this.name}_bucket${renderLabels(this.labelNames, v.labels, 'le="+Inf"')} ${fmt(v.count)}`,
        `${this.name}_sum${renderLabels(this.labelNames, v.labels)} ${fmt(v.sum)}`,
        `${this.name}_count${renderLabels(this.labelNames, v.labels)} ${fmt(v.count)}`,
      );
    }
    return lines;
  }
}

/** Reads values at scrape time (for example counts from the database) into gauges. */
export type Collector = () => Promise<void>;

export class MetricsRegistry {
  readonly #metrics: Metric[] = [];
  readonly #collectors: { name: string; collect: Collector }[] = [];
  readonly collectorErrors: Counter;

  constructor() {
    this.collectorErrors = this.counter(
      'hr_metrics_collector_errors_total',
      'Scrape-time collectors that failed (their gauges keep the last value).',
      ['collector'],
    );
  }

  counter(name: string, help: string, labelNames: readonly string[] = []): Counter {
    return this.#add(new Counter(name, help, labelNames));
  }

  gauge(name: string, help: string, labelNames: readonly string[] = []): Gauge {
    return this.#add(new Gauge(name, help, labelNames));
  }

  histogram(
    name: string,
    help: string,
    labelNames: readonly string[],
    buckets: number[],
  ): Histogram {
    return this.#add(new Histogram(name, help, labelNames, buckets));
  }

  addCollector(name: string, collect: Collector): void {
    this.#collectors.push({ name, collect });
  }

  /** Runs the collectors (a failing one is counted, never fatal), then renders everything. */
  async render(): Promise<string> {
    for (const c of this.#collectors) {
      try {
        await c.collect();
      } catch {
        this.collectorErrors.inc({ collector: c.name });
      }
    }
    return `${this.#metrics.flatMap((m) => m.render()).join('\n')}\n`;
  }

  #add<M extends Metric>(metric: M): M {
    if (this.#metrics.some((m) => m.name === metric.name))
      throw new Error(`duplicate metric ${metric.name}`);
    this.#metrics.push(metric);
    return metric;
  }
}

export const PROMETHEUS_CONTENT_TYPE = 'text/plain; version=0.0.4; charset=utf-8';
