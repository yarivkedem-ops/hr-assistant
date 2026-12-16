import { describe, expect, it, vi } from 'vitest';
import type { EmployeeId } from '@hr/hris';
import {
  backoffSeconds,
  LoggingNotificationSink,
  OutboxDispatcher,
  RecordingNotificationSink,
} from '@hr/notifications';
import { MemoryWorkflowStore } from '../helpers/memory-stores';

const quietLog = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });

async function seed(store: MemoryWorkflowStore, n: number): Promise<void> {
  await store.transaction((tx) =>
    tx.enqueue(
      Array.from({ length: n }, (_, i) => ({
        eventType: 'leave.approved' as const,
        recipient: { kind: 'employee' as const, employeeId: 'E-1011' as EmployeeId },
        leaveRequestId: `LR-${String(i + 1).padStart(4, '0')}`,
        correlationId: 'corr-outbox-0001',
      })),
    ),
  );
}

describe('outbox dispatcher', () => {
  it('delivers due notifications once', async () => {
    const store = new MemoryWorkflowStore();
    await seed(store, 3);
    const sink = new RecordingNotificationSink();
    const d = new OutboxDispatcher({ store, sink, log: quietLog(), pollMs: 1_000 });
    expect(await d.runOnce()).toBe(3);
    expect(await d.runOnce()).toBe(0);
    expect(sink.delivered.map((n) => n.leaveRequestId)).toEqual(['LR-0001', 'LR-0002', 'LR-0003']);
  });

  it('retries a failed delivery later and logs only codes', async () => {
    const store = new MemoryWorkflowStore();
    await seed(store, 1);
    const sink = new RecordingNotificationSink();
    sink.failNext = 1;
    const log = quietLog();
    const d = new OutboxDispatcher({ store, sink, log, pollMs: 1_000 });
    await d.runOnce();
    expect(sink.delivered).toHaveLength(0);
    expect(store.events[0]).toMatchObject({
      attempts: 1,
      lastError: 'sink_unavailable',
      dispatched: false,
    });
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'sink_unavailable', attempts: 1 }),
      expect.any(String),
    );
    await d.runOnce();
    expect(sink.delivered).toHaveLength(1);
  });

  it('classifies unexpected sink errors without leaking their text', async () => {
    const store = new MemoryWorkflowStore();
    await seed(store, 1);
    const d = new OutboxDispatcher({
      store,
      sink: {
        name: 'boom',
        deliver: () => Promise.reject(new Error('Noa Levin (demo) at host 10.0.0.7')),
      },
      log: quietLog(),
      pollMs: 1_000,
    });
    await d.runOnce();
    expect(store.events[0]?.lastError).toBe('delivery_failed');
  });

  it('never overlaps itself and stops cleanly', async () => {
    const store = new MemoryWorkflowStore();
    await seed(store, 2);
    let release: () => void = () => undefined;
    const slow = { name: 'slow', deliver: () => new Promise<void>((r) => (release = r)) };
    const d = new OutboxDispatcher({ store, sink: slow, log: quietLog(), pollMs: 10 });
    const first = d.runOnce();
    const second = d.runOnce();
    release();
    await new Promise((r) => setTimeout(r, 0));
    release();
    expect(await first).toBe(await second);
    d.start();
    d.start();
    await d.stop();
  });

  it('backs off exponentially, capped at one hour', () => {
    expect([1, 2, 3, 4].map(backoffSeconds)).toEqual([5, 10, 20, 40]);
    expect(backoffSeconds(30)).toBe(3_600);
    expect(backoffSeconds(0)).toBe(5);
  });

  it('the log sink records IDs and the event type only', async () => {
    const log = quietLog();
    await new LoggingNotificationSink(log).deliver({
      eventId: 'e-1',
      eventType: 'leave.approved',
      recipient: { kind: 'employee', employeeId: 'E-1011' as EmployeeId },
      leaveRequestId: 'LR-0001',
      correlationId: 'corr-1',
      attempts: 0,
    });
    expect(log.info).toHaveBeenCalledWith(
      {
        eventId: 'e-1',
        eventType: 'leave.approved',
        recipientKind: 'employee',
        leaveRequestId: 'LR-0001',
        draftId: undefined,
        correlationId: 'corr-1',
      },
      'notification (log sink)',
    );
  });
});
