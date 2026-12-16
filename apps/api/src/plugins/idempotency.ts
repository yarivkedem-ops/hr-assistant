import { createHash } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { IdempotencyScope, IdempotencyStore } from '@hr/idempotency';
import { AppError } from '@hr/shared';
import { actorOf } from './access-control';

export const IDEMPOTENCY_HEADER = 'idempotency-key';
const KEY = /^[A-Za-z0-9_.:-]{8,128}$/;

export interface ResultRef {
  readonly type: string;
  readonly id: string;
}

/** Stable JSON: object keys sorted, so equal inputs always hash equally. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return value === undefined ? 'null' : JSON.stringify(value);
}

export function idempotencyKeyOf(request: FastifyRequest): string {
  const raw = request.headers[IDEMPOTENCY_HEADER];
  if (typeof raw !== 'string' || !KEY.test(raw)) {
    throw new AppError('VALIDATION_FAILED', {
      reason: 'idempotency_key_required',
      errors: [{ path: 'Idempotency-Key', message: 'required: 8–128 characters [A-Za-z0-9_.:-]' }],
    });
  }
  return raw;
}

/**
 * Runs a write at most once per (caller, Idempotency-Key) — ADR-009. The first run stores a
 * reference to its result; a retry with the same key and body re-reads that resource and
 * returns its current state; the same key with a different body is a 409. Failed runs are
 * released, so the client can retry: the operations underneath are idempotent by state and
 * by HRIS idempotency keys, so a retry never creates a duplicate.
 */
export async function idempotent<T>(
  request: FastifyRequest,
  reply: FastifyReply,
  store: IdempotencyStore,
  operation: string,
  input: unknown,
  run: () => Promise<{ readonly status: number; readonly body: T; readonly ref: ResultRef }>,
  replay: (ref: ResultRef) => Promise<T>,
): Promise<T> {
  const key = idempotencyKeyOf(request);
  const scope: IdempotencyScope = {
    actorOid: actorOf(request).oid,
    key,
    operation,
    requestHash: createHash('sha256').update(canonical({ operation, input })).digest('hex'),
  };

  const begun = await store.begin(scope);
  if (begun.kind === 'mismatch')
    throw new AppError('CONFLICT', { reason: 'idempotency_key_reused' });
  if (begun.kind === 'in_progress')
    throw new AppError('CONFLICT', { reason: 'request_in_progress' });
  if (begun.kind === 'replay') {
    const { outcome } = begun;
    if (outcome.resultType === undefined || outcome.resultId === undefined) {
      throw new AppError('CONFLICT', { reason: 'idempotency_key_reused' });
    }
    const body = await replay({ type: outcome.resultType, id: outcome.resultId });
    void reply.code(outcome.statusCode).header('idempotent-replayed', 'true');
    return body;
  }

  let result: Awaited<ReturnType<typeof run>>;
  try {
    result = await run();
  } catch (err) {
    await store.release(scope).catch((releaseErr: unknown) => {
      request.log.error({ err: releaseErr }, 'idempotency key release failed');
    });
    throw err;
  }
  await store.complete(scope, {
    statusCode: result.status,
    resultType: result.ref.type,
    resultId: result.ref.id,
  });
  void reply.code(result.status);
  return result.body;
}
