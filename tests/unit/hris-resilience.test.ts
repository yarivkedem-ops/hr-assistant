import { describe, expect, it } from 'vitest';
import {
  createHRISProvider,
  defaultHrisResilience,
  hrisCallBudgetMs,
  ResilientHRISProvider,
  type EmployeeId,
  type HRISProvider,
  type HrisCallContext,
  type HrisCallEvent,
  type HrisResilienceOptions,
  type HrisResult,
  type NewLeaveRequest,
} from '@hr/hris';

const NOW = new Date('2026-12-16T10:00:00Z');
const E = 'E-1011' as EmployeeId;
const ctx: HrisCallContext = { correlationId: 'corr-1' };

type Step = 'ok' | 'unavailable' | 'timeout' | 'not_found' | 'throw' | 'hang';

/** The mock, with getEmployee and createLeaveRequest following a script, one step per call. */
class ScriptedHris {
  readonly script: Step[] = [];
  calls = 0;
  lastSignal: AbortSignal | undefined;
  readonly provider: HRISProvider;

  constructor() {
    const base = createHRISProvider('mock', { now: () => NOW });
    const step = <T>(
      real: () => Promise<HrisResult<T>>,
      c: HrisCallContext,
    ): Promise<HrisResult<T>> => {
      this.calls += 1;
      this.lastSignal = c.signal;
      const next = this.script.shift() ?? 'ok';
      switch (next) {
        case 'ok':
          return real();
        case 'throw':
          return Promise.reject(new Error('socket hang up'));
        case 'hang':
          return new Promise(() => undefined);
        default:
          return Promise.resolve({ ok: false, error: next, retryable: next !== 'not_found' });
      }
    };
    const overrides: Partial<HRISProvider> = {
      getEmployee: (id: EmployeeId, c: HrisCallContext) => step(() => base.getEmployee(id, c), c),
      createLeaveRequest: (r: NewLeaveRequest, c: HrisCallContext) =>
        step(() => base.createLeaveRequest(r, c), c),
    };
    this.provider = new Proxy(base, {
      get: (target, prop, receiver) => {
        if (typeof prop === 'string' && prop in overrides)
          return overrides[prop as keyof HRISProvider];
        const value: unknown = Reflect.get(target, prop, receiver);
        return typeof value === 'function'
          ? (value as (...a: unknown[]) => unknown).bind(target)
          : value;
      },
    });
  }
}

const options: HrisResilienceOptions = {
  timeoutMs: 30,
  readAttempts: 3,
  retryBaseDelayMs: 100,
  breakerThreshold: 3,
  breakerCooldownMs: 1_000,
};

function setup(over: Partial<HrisResilienceOptions> = {}) {
  const inner = new ScriptedHris();
  const events: HrisCallEvent[] = [];
  const sleeps: number[] = [];
  let clock = 0;
  const hris = new ResilientHRISProvider(
    inner.provider,
    { ...options, ...over },
    {
      onCall: (e) => events.push(e),
      now: () => clock,
      sleep: (ms) => {
        sleeps.push(ms);
        return Promise.resolve();
      },
      random: () => 0.5,
    },
  );
  return {
    inner,
    hris,
    events,
    sleeps,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

const newRequest: NewLeaveRequest = {
  employeeId: E,
  leaveTypeId: 'vacation',
  startDate: '2027-06-06',
  endDate: '2027-06-08',
};

describe('ResilientHRISProvider', () => {
  it('passes a successful result through unchanged, with one attempt', async () => {
    const { inner, hris, events } = setup();
    const direct = await createHRISProvider('mock', { now: () => NOW }).getEmployee(E, ctx);
    const res = await hris.getEmployee(E, ctx);
    expect(res).toEqual(direct);
    expect(inner.calls).toBe(1);
    expect(events).toEqual([
      expect.objectContaining({
        operation: 'getEmployee',
        kind: 'read',
        outcome: 'ok',
        attempts: 1,
      }),
    ]);
  });

  it('retries a read after an outage, with growing jittered backoff', async () => {
    const { inner, hris, sleeps } = setup();
    inner.script.push('unavailable', 'timeout');
    const res = await hris.getEmployee(E, ctx);
    expect(res.ok).toBe(true);
    expect(inner.calls).toBe(3);
    expect(sleeps).toEqual([50, 100]);
  });

  it('stops after the configured attempts and returns the last outage', async () => {
    const { inner, hris, events } = setup();
    inner.script.push('unavailable', 'unavailable', 'unavailable', 'ok');
    const res = await hris.getEmployee(E, ctx);
    expect(res).toEqual({ ok: false, error: 'unavailable', retryable: true });
    expect(inner.calls).toBe(3);
    expect(events.at(-1)).toMatchObject({ outcome: 'error', error: 'unavailable', attempts: 3 });
  });

  it('does not retry an answer that is not an outage', async () => {
    const { inner, hris } = setup();
    inner.script.push('not_found');
    const res = await hris.getEmployee(E, ctx);
    expect(res).toMatchObject({ ok: false, error: 'not_found' });
    expect(inner.calls).toBe(1);
  });

  it('never retries a write: a timed-out write is left to the caller and its idempotency key', async () => {
    const { inner, hris, events } = setup();
    inner.script.push('unavailable');
    const res = await hris.createLeaveRequest(newRequest, { ...ctx, idempotencyKey: 'k-1' });
    expect(res).toMatchObject({ ok: false, error: 'unavailable' });
    expect(inner.calls).toBe(1);
    expect(events.at(-1)).toMatchObject({ kind: 'write', attempts: 1 });
  });

  it('times out an attempt even when the adapter ignores its abort signal', async () => {
    const { inner, hris, events } = setup({ readAttempts: 1 });
    inner.script.push('hang');
    const res = await hris.getEmployee(E, ctx);
    expect(res).toEqual({ ok: false, error: 'timeout', retryable: true });
    expect(inner.lastSignal?.aborted).toBe(true);
    expect(events.at(-1)).toMatchObject({ outcome: 'timeout' });
  });

  it('reports an adapter that throws as unavailable, without the error text', async () => {
    const { inner, hris, events } = setup({ readAttempts: 1 });
    inner.script.push('throw');
    const res = await hris.getEmployee(E, ctx);
    expect(res).toEqual({ ok: false, error: 'unavailable', retryable: true });
    expect(events.at(-1)).toMatchObject({ outcome: 'threw', error: 'unavailable' });
    expect(JSON.stringify(events)).not.toContain('socket');
  });

  it("honours the caller's own abort signal", async () => {
    const { inner, hris } = setup();
    const controller = new AbortController();
    controller.abort();
    const res = await hris.getEmployee(E, { ...ctx, signal: controller.signal });
    expect(res).toMatchObject({ ok: false, error: 'timeout' });
    expect(inner.calls).toBe(0);
  });

  describe('circuit breaker', () => {
    async function trip(s: ReturnType<typeof setup>): Promise<void> {
      s.inner.script.push(...Array<Step>(9).fill('unavailable'));
      for (let i = 0; i < 3; i += 1) await s.hris.getEmployee(E, ctx);
    }

    it('opens after the threshold of failed calls and then fails fast', async () => {
      const s = setup();
      await trip(s);
      expect(s.hris.breakerState).toBe('open');
      const callsBefore = s.inner.calls;
      const res = await s.hris.getEmployee(E, ctx);
      expect(res).toEqual({ ok: false, error: 'unavailable', retryable: true });
      expect(s.inner.calls).toBe(callsBefore);
      expect(s.events.at(-1)).toMatchObject({ outcome: 'short_circuited', attempts: 0 });
    });

    it('closes again when the probe after the cooldown succeeds', async () => {
      const s = setup();
      await trip(s);
      s.advance(1_000);
      expect(s.hris.breakerState).toBe('half_open');
      const res = await s.hris.getEmployee(E, ctx);
      expect(res.ok).toBe(true);
      expect(s.hris.breakerState).toBe('closed');
    });

    it('re-opens at once when the probe fails', async () => {
      const s = setup({ readAttempts: 1 });
      s.inner.script.push('unavailable', 'unavailable', 'unavailable', 'unavailable');
      for (let i = 0; i < 3; i += 1) await s.hris.getEmployee(E, ctx);
      s.advance(1_000);
      await s.hris.getEmployee(E, ctx);
      expect(s.hris.breakerState).toBe('open');
    });

    it('lets only one probe through while half-open', async () => {
      const s = setup({ readAttempts: 1 });
      s.inner.script.push('unavailable', 'unavailable', 'unavailable', 'hang');
      for (let i = 0; i < 3; i += 1) await s.hris.getEmployee(E, ctx);
      s.advance(1_000);
      const probe = s.hris.getEmployee(E, ctx);
      const second = await s.hris.getEmployee(E, ctx);
      expect(second).toMatchObject({ ok: false, error: 'unavailable' });
      expect(s.events.at(-1)).toMatchObject({ outcome: 'short_circuited' });
      await probe;
    });

    it('is not tripped by answers such as not_found', async () => {
      const s = setup();
      s.inner.script.push('not_found', 'not_found', 'not_found', 'not_found');
      for (let i = 0; i < 4; i += 1) await s.hris.getEmployee(E, ctx);
      expect(s.hris.breakerState).toBe('closed');
    });
  });

  it('keeps the provider name and capabilities of the wrapped adapter', async () => {
    const { inner, hris } = setup();
    expect(hris.name).toBe(inner.provider.name);
    expect(await hris.getCapabilities()).toEqual(await inner.provider.getCapabilities());
    expect(await hris.getOnboardingCapabilities()).toEqual(
      await inner.provider.getOnboardingCapabilities(),
    );
  });

  it('refuses invalid options', () => {
    expect(
      () => new ResilientHRISProvider(new ScriptedHris().provider, { ...options, timeoutMs: 0 }),
    ).toThrow(RangeError);
  });

  it('computes the longest time one call can take', () => {
    // 2 attempts × 5 s + one 200 ms backoff.
    expect(hrisCallBudgetMs(defaultHrisResilience)).toBe(10_200);
    expect(hrisCallBudgetMs({ ...options, readAttempts: 3 })).toBe(3 * 30 + 100 + 200);
  });
});
