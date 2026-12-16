import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AppError,
  codeForStatus,
  decodeCursor,
  encodeCursor,
  paginationQuerySchema,
  parseOrThrow,
  toProblem,
} from '@hr/shared';

describe('AppError / problem details', () => {
  it('renders RFC 9457 problem details with correlation ID', () => {
    const p = toProblem(new AppError('FORBIDDEN'), 'corr-12345678');
    expect(p).toEqual({
      type: 'urn:hr-assistant:problem:forbidden',
      title: 'Access denied',
      status: 403,
      code: 'FORBIDDEN',
      correlationId: 'corr-12345678',
    });
  });

  it('includes safe detail and field issues only when provided', () => {
    const p = toProblem(
      new AppError('VALIDATION_FAILED', {
        detail: 'Check the dates',
        errors: [{ path: 'startDate', message: 'Required' }],
      }),
      'c-12345678',
    );
    expect(p.detail).toBe('Check the dates');
    expect(p.errors).toEqual([{ path: 'startDate', message: 'Required' }]);
  });

  it('maps HTTP statuses to codes', () => {
    expect(codeForStatus(413)).toBe('PAYLOAD_TOO_LARGE');
    expect(codeForStatus(415)).toBe('UNSUPPORTED_MEDIA_TYPE');
    expect(codeForStatus(418)).toBe('VALIDATION_FAILED');
    expect(codeForStatus(502)).toBe('INTERNAL');
  });
});

describe('parseOrThrow', () => {
  const schema = z.object({ days: z.number().int().positive() });

  it('returns parsed data', () => {
    expect(parseOrThrow(schema, { days: 2 })).toEqual({ days: 2 });
  });

  it('throws a 400 AppError listing paths but not the rejected values', () => {
    try {
      parseOrThrow(schema, { days: -999_123 });
      expect.fail('should throw');
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      const e = err as AppError;
      expect(e.status).toBe(400);
      expect(e.fieldIssues?.[0]?.path).toBe('days');
      expect(JSON.stringify(e.fieldIssues)).not.toContain('999123');
    }
  });
});

describe('pagination', () => {
  it('applies defaults and bounds', () => {
    expect(paginationQuerySchema.parse({})).toEqual({ limit: 25 });
    expect(paginationQuerySchema.parse({ limit: '100' }).limit).toBe(100);
    expect(paginationQuerySchema.safeParse({ limit: '101' }).success).toBe(false);
    expect(paginationQuerySchema.safeParse({ limit: '0' }).success).toBe(false);
    expect(paginationQuerySchema.safeParse({ cursor: "x' OR 1=1" }).success).toBe(false);
  });

  it('round-trips opaque cursors and rejects garbage', () => {
    const c = encodeCursor({ after: '2026-12-16', id: 7 });
    expect(paginationQuerySchema.parse({ cursor: c }).cursor).toBe(c);
    expect(decodeCursor(c)).toEqual({ after: '2026-12-16', id: 7 });
    expect(decodeCursor('not-json')).toBeNull();
    expect(decodeCursor(Buffer.from('[1,2]').toString('base64url'))).toBeNull();
  });
});
