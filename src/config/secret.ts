import { inspect } from 'node:util';

const REDACTED = '[REDACTED]';

/**
 * Wraps a secret value so it cannot leak through logging, JSON serialization,
 * string interpolation or util.inspect. The only way to read it is `reveal()`,
 * which makes every use site explicit and greppable (ADR-010).
 */
export class Secret {
  readonly #value: string;

  constructor(value: string) {
    if (value.length === 0) throw new Error('Secret value must not be empty');
    this.#value = value;
  }

  reveal(): string {
    return this.#value;
  }

  toString(): string {
    return REDACTED;
  }

  toJSON(): string {
    return REDACTED;
  }

  [inspect.custom](): string {
    return REDACTED;
  }
}
