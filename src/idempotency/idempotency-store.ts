/**
 * Idempotency-Key bookkeeping (ADR-009). A record stores the request fingerprint and a
 * *reference* to the result (type + id + status), never the response body, so no HRIS data
 * is copied. A replay re-reads the current state of that resource.
 */
export interface IdempotencyScope {
  readonly actorOid: string;
  readonly key: string;
  readonly operation: string;
  /** SHA-256 of the operation's canonical input. */
  readonly requestHash: string;
}

export interface IdempotencyOutcome {
  readonly statusCode: number;
  readonly resultType?: string;
  readonly resultId?: string;
  /** Machine reason for an error outcome (e.g. `rule_violation`). */
  readonly reason?: string;
}

export type BeginResult =
  | { readonly kind: 'started' }
  | { readonly kind: 'replay'; readonly outcome: IdempotencyOutcome }
  | { readonly kind: 'mismatch' }
  | { readonly kind: 'in_progress' };

export interface IdempotencyStore {
  begin(scope: IdempotencyScope): Promise<BeginResult>;
  complete(scope: IdempotencyScope, outcome: IdempotencyOutcome): Promise<void>;
  /** Forget an in-progress key after a transient failure, so a retry can run again. */
  release(scope: IdempotencyScope): Promise<void>;
}

/** After this long an `in_progress` key is considered abandoned (crash) and can be retaken. */
export const STALE_IN_PROGRESS_SECONDS = 120;
