/**
 * Resilience around any HRISProvider (threat model R6). The application builds its provider
 * with `buildHRISProvider`, which always wraps it, so a real adapter gets the same guarantees
 * as the mock:
 *
 * - a time limit on every call, enforced even if the adapter ignores its abort signal;
 * - retries with backoff for reads only (writes are never repeated here: a timed-out write
 *   has an unknown outcome, and the caller retries it with the same idempotency key);
 * - a circuit breaker that fails fast while the HRIS is down, then lets one probe through;
 * - an adapter that throws is reported as `unavailable`, never as a crash.
 *
 * Callers inside a database transaction hold row locks while they wait, so the time limit
 * also bounds how long a lock is held.
 */
import type {
  CapabilityMatrix,
  EmployeeId,
  EntraObjectId,
  HRISProvider,
  HrisCallContext,
  HrisResult,
  LeaveRequestFilter,
  OnboardingCapabilities,
} from '../interfaces/hris-provider';
import type {
  Employee,
  EmployeeRef,
  EmploymentStatusInfo,
  LeaveBalance,
  LeaveCalendar,
  LeaveDecisionInput,
  LeaveRequest,
  LeaveType,
  ManagerRelation,
  NewLeaveRequest,
} from '../model/canonical';

export interface HrisResilienceOptions {
  /** Time limit for one attempt of one call. */
  readonly timeoutMs: number;
  /** Total attempts for a read (1 = no retry). Writes always get one attempt. */
  readonly readAttempts: number;
  /** First retry delay; doubles each retry, with full jitter. */
  readonly retryBaseDelayMs: number;
  /** Consecutive failed calls (unavailable or timeout) that open the breaker. */
  readonly breakerThreshold: number;
  /** How long the breaker stays open before one probe call is let through. */
  readonly breakerCooldownMs: number;
}

export const defaultHrisResilience: HrisResilienceOptions = Object.freeze({
  timeoutMs: 5_000,
  readAttempts: 2,
  retryBaseDelayMs: 200,
  breakerThreshold: 5,
  breakerCooldownMs: 30_000,
});

/**
 * The longest one call can take through this layer: every attempt timing out, plus the
 * longest backoff between them. Transactions that wait on the HRIS size their guards from it.
 */
export function hrisCallBudgetMs(o: HrisResilienceOptions): number {
  let backoff = 0;
  for (let k = 1; k < o.readAttempts; k += 1) backoff += o.retryBaseDelayMs * 2 ** (k - 1);
  return o.readAttempts * o.timeoutMs + backoff;
}

export type BreakerState = 'closed' | 'open' | 'half_open';

/** One finished call. Carries no arguments and no data: safe to log. */
export interface HrisCallEvent {
  readonly operation: string;
  readonly kind: 'read' | 'write';
  readonly outcome: 'ok' | 'error' | 'timeout' | 'threw' | 'short_circuited';
  readonly error?: string;
  readonly attempts: number;
  readonly durationMs: number;
  readonly breaker: BreakerState;
  readonly correlationId: string;
}

export interface HrisResilienceHooks {
  readonly onCall?: (event: HrisCallEvent) => void;
  /** Test seams. */
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly random?: () => number;
}

type Failure = Extract<HrisResult<unknown>, { ok: false }>;

const timeoutResult: Failure = { ok: false, error: 'timeout', retryable: true };
const unavailableResult: Failure = { ok: false, error: 'unavailable', retryable: true };

const isOutage = (r: HrisResult<unknown>): boolean =>
  !r.ok && (r.error === 'unavailable' || r.error === 'timeout');

export class ResilientHRISProvider implements HRISProvider {
  readonly #inner: HRISProvider;
  readonly #o: HrisResilienceOptions;
  readonly #onCall: ((event: HrisCallEvent) => void) | undefined;
  readonly #now: () => number;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #random: () => number;
  #failures = 0;
  #openedAt: number | null = null;
  #probing = false;

  constructor(
    inner: HRISProvider,
    options: HrisResilienceOptions = defaultHrisResilience,
    hooks: HrisResilienceHooks = {},
  ) {
    if (options.timeoutMs < 1 || options.readAttempts < 1 || options.breakerThreshold < 1)
      throw new RangeError('invalid HRIS resilience options');
    this.#inner = inner;
    this.#o = options;
    this.#onCall = hooks.onCall;
    this.#now = hooks.now ?? Date.now;
    this.#sleep = hooks.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.#random = hooks.random ?? Math.random;
  }

  get name(): string {
    return this.#inner.name;
  }

  get breakerState(): BreakerState {
    if (this.#openedAt === null) return 'closed';
    return this.#now() - this.#openedAt >= this.#o.breakerCooldownMs ? 'half_open' : 'open';
  }

  getCapabilities(): Promise<CapabilityMatrix> {
    return this.#inner.getCapabilities();
  }

  getOnboardingCapabilities(): Promise<OnboardingCapabilities> {
    return this.#inner.getOnboardingCapabilities();
  }

  getEmployeeByIdentity(
    oid: EntraObjectId,
    ctx: HrisCallContext,
  ): Promise<HrisResult<EmployeeRef>> {
    return this.#read('getEmployeeByIdentity', ctx, (c) =>
      this.#inner.getEmployeeByIdentity(oid, c),
    );
  }

  getEmployee(employeeId: EmployeeId, ctx: HrisCallContext): Promise<HrisResult<Employee>> {
    return this.#read('getEmployee', ctx, (c) => this.#inner.getEmployee(employeeId, c));
  }

  getManager(
    employeeId: EmployeeId,
    ctx: HrisCallContext,
  ): Promise<HrisResult<ManagerRelation | null>> {
    return this.#read('getManager', ctx, (c) => this.#inner.getManager(employeeId, c));
  }

  listDirectReports(
    managerId: EmployeeId,
    ctx: HrisCallContext,
  ): Promise<HrisResult<readonly EmployeeId[]>> {
    return this.#read('listDirectReports', ctx, (c) => this.#inner.listDirectReports(managerId, c));
  }

  getEmploymentStatus(
    employeeId: EmployeeId,
    ctx: HrisCallContext,
  ): Promise<HrisResult<EmploymentStatusInfo>> {
    return this.#read('getEmploymentStatus', ctx, (c) =>
      this.#inner.getEmploymentStatus(employeeId, c),
    );
  }

  getLeaveBalances(
    employeeId: EmployeeId,
    ctx: HrisCallContext,
    options?: { readonly asOf?: string },
  ): Promise<HrisResult<readonly LeaveBalance[]>> {
    return this.#read('getLeaveBalances', ctx, (c) =>
      this.#inner.getLeaveBalances(employeeId, c, options),
    );
  }

  getLeavePolicies(ctx: HrisCallContext): Promise<HrisResult<readonly LeaveType[]>> {
    return this.#read('getLeavePolicies', ctx, (c) => this.#inner.getLeavePolicies(c));
  }

  getLeaveCalendar(
    range: { readonly from: string; readonly to: string },
    ctx: HrisCallContext,
  ): Promise<HrisResult<LeaveCalendar>> {
    return this.#read('getLeaveCalendar', ctx, (c) => this.#inner.getLeaveCalendar(range, c));
  }

  getLeaveRequest(leaveRequestId: string, ctx: HrisCallContext): Promise<HrisResult<LeaveRequest>> {
    return this.#read('getLeaveRequest', ctx, (c) =>
      this.#inner.getLeaveRequest(leaveRequestId, c),
    );
  }

  listLeaveRequests(
    filter: LeaveRequestFilter,
    ctx: HrisCallContext,
  ): Promise<HrisResult<readonly LeaveRequest[]>> {
    return this.#read('listLeaveRequests', ctx, (c) => this.#inner.listLeaveRequests(filter, c));
  }

  createLeaveRequest(
    request: NewLeaveRequest,
    ctx: HrisCallContext,
  ): Promise<HrisResult<LeaveRequest>> {
    return this.#write('createLeaveRequest', ctx, (c) =>
      this.#inner.createLeaveRequest(request, c),
    );
  }

  cancelLeaveRequest(
    leaveRequestId: string,
    input: { readonly cancelledBy: EmployeeId },
    ctx: HrisCallContext,
  ): Promise<HrisResult<LeaveRequest>> {
    return this.#write('cancelLeaveRequest', ctx, (c) =>
      this.#inner.cancelLeaveRequest(leaveRequestId, input, c),
    );
  }

  decideLeaveRequest(
    leaveRequestId: string,
    input: LeaveDecisionInput,
    ctx: HrisCallContext,
  ): Promise<HrisResult<LeaveRequest>> {
    return this.#write('decideLeaveRequest', ctx, (c) =>
      this.#inner.decideLeaveRequest(leaveRequestId, input, c),
    );
  }

  #read<T>(
    op: string,
    ctx: HrisCallContext,
    fn: (ctx: HrisCallContext) => Promise<HrisResult<T>>,
  ): Promise<HrisResult<T>> {
    return this.#call(op, 'read', this.#o.readAttempts, ctx, fn);
  }

  #write<T>(
    op: string,
    ctx: HrisCallContext,
    fn: (ctx: HrisCallContext) => Promise<HrisResult<T>>,
  ): Promise<HrisResult<T>> {
    return this.#call(op, 'write', 1, ctx, fn);
  }

  async #call<T>(
    op: string,
    kind: 'read' | 'write',
    maxAttempts: number,
    ctx: HrisCallContext,
    fn: (ctx: HrisCallContext) => Promise<HrisResult<T>>,
  ): Promise<HrisResult<T>> {
    const started = this.#now();
    const report = (
      outcome: HrisCallEvent['outcome'],
      attempts: number,
      result: HrisResult<unknown>,
    ): void => {
      this.#onCall?.({
        operation: op,
        kind,
        outcome,
        ...(result.ok ? {} : { error: result.error }),
        attempts,
        durationMs: this.#now() - started,
        breaker: this.breakerState,
        correlationId: ctx.correlationId,
      });
    };

    if (!this.#admit()) {
      report('short_circuited', 0, unavailableResult);
      return unavailableResult;
    }

    let attempts = 0;
    let result: HrisResult<T> = unavailableResult;
    let outcome: HrisCallEvent['outcome'] = 'error';
    while (attempts < maxAttempts) {
      if (attempts > 0) {
        const cap = this.#o.retryBaseDelayMs * 2 ** (attempts - 1);
        await this.#sleep(Math.floor(this.#random() * cap));
      }
      if (ctx.signal?.aborted === true) {
        result = timeoutResult;
        outcome = 'timeout';
        break;
      }
      attempts += 1;
      ({ result, outcome } = await this.#attempt(ctx, fn));
      if (result.ok || !result.retryable || !isOutage(result)) break;
    }

    this.#record(result);
    report(result.ok ? 'ok' : outcome, attempts, result);
    return result;
  }

  async #attempt<T>(
    ctx: HrisCallContext,
    fn: (ctx: HrisCallContext) => Promise<HrisResult<T>>,
  ): Promise<{ result: HrisResult<T>; outcome: HrisCallEvent['outcome'] }> {
    const limit = new AbortController();
    const signal =
      ctx.signal === undefined ? limit.signal : AbortSignal.any([ctx.signal, limit.signal]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => {
        limit.abort();
        resolve('timeout');
      }, this.#o.timeoutMs);
      signal.addEventListener(
        'abort',
        () => {
          resolve('timeout');
        },
        { once: true },
      );
    });
    try {
      const winner = await Promise.race([
        fn({ ...ctx, signal }).then(
          (r) => ({ r }),
          () => ({ threw: true as const }),
        ),
        expired,
      ]);
      if (winner === 'timeout') return { result: timeoutResult, outcome: 'timeout' };
      if ('threw' in winner) return { result: unavailableResult, outcome: 'threw' };
      return { result: winner.r, outcome: winner.r.ok ? 'ok' : 'error' };
    } finally {
      clearTimeout(timer);
    }
  }

  /** Closed: always. Open: never. Half-open: one probe at a time. */
  #admit(): boolean {
    const state = this.breakerState;
    if (state === 'closed') return true;
    if (state === 'open' || this.#probing) return false;
    this.#probing = true;
    return true;
  }

  #record(result: HrisResult<unknown>): void {
    const wasProbe = this.#probing;
    this.#probing = false;
    if (!isOutage(result)) {
      this.#failures = 0;
      this.#openedAt = null;
      return;
    }
    this.#failures += 1;
    if (wasProbe || this.#failures >= this.#o.breakerThreshold) this.#openedAt = this.#now();
  }
}
