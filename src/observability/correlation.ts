import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

export const CORRELATION_HEADER = 'x-correlation-id';

/** Accept caller-supplied IDs only if they are short and contain no injection-prone characters. */
const VALID_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;

export function isValidCorrelationId(value: unknown): value is string {
  return typeof value === 'string' && VALID_ID.test(value);
}

/** Returns the inbound ID when valid, otherwise a fresh UUID. Never trusts arbitrary input. */
export function resolveCorrelationId(inbound: unknown): string {
  const candidate = Array.isArray(inbound) ? (inbound as unknown[])[0] : inbound;
  return isValidCorrelationId(candidate) ? candidate : randomUUID();
}

interface CorrelationContext {
  readonly correlationId: string;
}

const storage = new AsyncLocalStorage<CorrelationContext>();

export function runWithCorrelation<T>(correlationId: string, fn: () => T): T {
  return storage.run({ correlationId }, fn);
}

/** Correlation ID of the current request, for audit events and outbound adapter calls. */
export function currentCorrelationId(): string | undefined {
  return storage.getStore()?.correlationId;
}
