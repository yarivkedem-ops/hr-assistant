import type { NotificationSink, OutboxStore, PendingNotification } from './types';

export interface DispatcherLog {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

/** Retry delay after `attempts` failures: 5 s, 10 s, 20 s … capped at 1 h. */
export function backoffSeconds(attempts: number): number {
  return Math.min(5 * 2 ** Math.max(attempts - 1, 0), 3_600);
}
export const MAX_ATTEMPTS = 10;

/**
 * Delivers outbox notifications. At-least-once: a crash after delivery but before the
 * commit re-delivers, so sinks must tolerate duplicates (event IDs are stable).
 */
export class OutboxDispatcher {
  readonly #store: OutboxStore;
  readonly #sink: NotificationSink;
  readonly #log: DispatcherLog;
  readonly #pollMs: number;
  readonly #batchSize: number;
  #timer: NodeJS.Timeout | undefined;
  #running: Promise<number> | undefined;

  constructor(options: {
    store: OutboxStore;
    sink: NotificationSink;
    log: DispatcherLog;
    pollMs: number;
    batchSize?: number;
  }) {
    this.#store = options.store;
    this.#sink = options.sink;
    this.#log = options.log;
    this.#pollMs = options.pollMs;
    this.#batchSize = options.batchSize ?? 25;
  }

  /** One pass; returns how many notifications were handled. Never overlaps itself. */
  async runOnce(): Promise<number> {
    if (this.#running !== undefined) return this.#running;
    this.#running = this.#store
      .processBatch(this.#batchSize, async (n: PendingNotification) => {
        try {
          await this.#sink.deliver(n);
          return 'delivered';
        } catch (err) {
          const code =
            err instanceof Error && /^[a-z][a-z0-9_]{0,63}$/.test(err.message)
              ? err.message
              : 'delivery_failed';
          this.#log.warn(
            { eventId: n.eventId, eventType: n.eventType, attempts: n.attempts + 1, code },
            'notification delivery failed',
          );
          return { error: code };
        }
      })
      .finally(() => {
        this.#running = undefined;
      });
    return this.#running;
  }

  start(): void {
    if (this.#timer !== undefined) return;
    this.#timer = setInterval(() => {
      this.runOnce().catch((err: unknown) => {
        this.#log.error({ err }, 'outbox dispatch failed');
      });
    }, this.#pollMs);
    this.#timer.unref();
  }

  async stop(): Promise<void> {
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
    await this.#running;
  }
}

/** Keeps delivered notifications in memory: tests and local development (test sink). */
export class RecordingNotificationSink implements NotificationSink {
  readonly name = 'recording';
  readonly delivered: PendingNotification[] = [];
  /** Fail the next N deliveries (tests). */
  failNext = 0;

  deliver(n: PendingNotification): Promise<void> {
    if (this.failNext > 0) {
      this.failNext -= 1;
      return Promise.reject(new Error('sink_unavailable'));
    }
    this.delivered.push(n);
    return Promise.resolve();
  }
}

/** Logs IDs and the event type only (no content). Used until the Teams sink exists (M5). */
export class LoggingNotificationSink implements NotificationSink {
  readonly name = 'log';
  readonly #log: DispatcherLog;

  constructor(log: DispatcherLog) {
    this.#log = log;
  }

  deliver(n: PendingNotification): Promise<void> {
    this.#log.info(
      {
        eventId: n.eventId,
        eventType: n.eventType,
        recipientKind: n.recipient.kind,
        leaveRequestId: n.leaveRequestId,
        draftId: n.draftId,
        correlationId: n.correlationId,
      },
      'notification (log sink)',
    );
    return Promise.resolve();
  }
}
