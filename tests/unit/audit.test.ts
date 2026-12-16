import { describe, expect, it } from 'vitest';
import {
  normalizeEvent,
  PostgresAuditStore,
  REDACTED,
  redactMetadata,
  type AuditEvent,
} from '@hr/audit';

const base: AuditEvent = {
  actorId: '11111111-1111-4111-8111-111111111111',
  actorType: 'user',
  action: 'leave.request.read',
  entityType: 'leave_request',
  entityId: 'LR-1',
  result: 'denied',
  correlationId: 'corr-1234567',
};

describe('redactMetadata', () => {
  it('keeps allow-listed code-like values and primitives', () => {
    expect(
      redactMetadata({
        reason: 'no_grant_for_role',
        route: '/api/v1/leave-requests/:id',
        status: 403,
        count: 2,
      }),
    ).toEqual({
      reason: 'no_grant_for_role',
      route: '/api/v1/leave-requests/:id',
      status: 403,
      count: 2,
    });
  });

  it('drops unknown keys and non-primitive values', () => {
    expect(
      redactMetadata({
        comment: 'free text',
        email: 'x@example.test',
        reason: { nested: 1 },
        count: Number.NaN,
      }),
    ).toEqual({});
  });

  it('redacts free text, emails and names that reach an allowed key', () => {
    expect(
      redactMetadata({
        reason: 'Synthetic Person asked for leave',
        route: 'someone@example.test',
        relation: 'a'.repeat(200),
      }),
    ).toEqual({ reason: REDACTED, route: REDACTED, relation: REDACTED });
  });

  it('ignores inherited properties', () => {
    const proto = { reason: 'inherited' };
    expect(redactMetadata(Object.create(proto) as Record<string, unknown>)).toEqual({});
    expect(redactMetadata(undefined)).toEqual({});
  });
});

describe('normalizeEvent', () => {
  it.each([
    [{ action: 'Leave Read' }, /action/],
    [{ entityType: 'Leave Request' }, /entityType/],
    [{ entityId: 'id with spaces' }, /entityId/],
    [{ entityId: 'someone@example.test' }, /entityId/],
  ])('refuses %j', (patch, err) => {
    expect(() => normalizeEvent({ ...base, ...patch })).toThrow(err);
  });

  it('redacts metadata on the way in', () => {
    expect(
      normalizeEvent({ ...base, metadata: { reason: 'free text here', x: 1 } }).metadata,
    ).toEqual({
      reason: REDACTED,
    });
  });
});

describe('PostgresAuditStore (SQL shape, no database)', () => {
  it('inserts with bound parameters only', async () => {
    const calls: { text: string; values?: unknown[] }[] = [];
    const store = new PostgresAuditStore({
      query: (text, values) => {
        calls.push({ text, ...(values === undefined ? {} : { values }) });
        return Promise.resolve({ rows: [] });
      },
    });
    await store.record({ ...base, metadata: { reason: "x'); DROP TABLE hr.audit_event;--" } });
    expect(calls[0]?.text).toContain('VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)');
    expect(calls[0]?.text).not.toContain('DROP');
    expect(calls[0]?.values?.[7]).toBe(JSON.stringify({ reason: REDACTED }));
  });

  it('pages with limit+1 and clamps the limit', async () => {
    const row = (seq: number) => ({
      seq: String(seq),
      id: `id-${seq}`,
      occurred_at: new Date('2026-12-16T00:00:00Z'),
      actor_id: null,
      actor_type: 'anonymous',
      action: 'auth.token.validate',
      entity_type: 'api_route',
      entity_id: null,
      result: 'rejected',
      correlation_id: 'c-12345678',
      metadata_redacted: { reason: 'malformed' },
    });
    const seen: unknown[][] = [];
    const store = new PostgresAuditStore({
      query: (_t, values) => {
        seen.push(values ?? []);
        return Promise.resolve({ rows: [row(9), row(8), row(7)] });
      },
    });
    const page = await store.list({ limit: 2, beforeSeq: 10 });
    expect(seen[0]).toEqual([10, 3]);
    expect(page.events.map((e) => e.id)).toEqual(['id-9', 'id-8']);
    expect(page.events[0]?.occurredAt).toBe('2026-12-16T00:00:00.000Z');
    expect(page.nextBeforeSeq).toBe(8);
    await store.list({ limit: 1_000 });
    expect(seen[1]).toEqual([null, 101]);
  });
});
