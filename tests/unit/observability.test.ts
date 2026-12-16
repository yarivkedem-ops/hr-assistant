import { describe, expect, it } from 'vitest';
import pino from 'pino';
import {
  createLoggerOptions,
  currentCorrelationId,
  isValidCorrelationId,
  resolveCorrelationId,
  runWithCorrelation,
  stripQuery,
} from '@hr/observability';
import { LogCapture } from '../helpers/log-capture';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('correlation IDs', () => {
  it('accepts well-formed inbound IDs', () => {
    expect(resolveCorrelationId('teams-msg-12345678')).toBe('teams-msg-12345678');
    expect(resolveCorrelationId(['abcdef12-first', 'second-12345678'])).toBe('abcdef12-first');
  });

  it.each([
    undefined,
    '',
    'short',
    'has space 12345',
    'a'.repeat(200),
    '<script>alert(1)</script>',
    'line\nbreak-1234',
    42,
  ])('replaces invalid inbound value %j with a UUID', (value) => {
    expect(isValidCorrelationId(value)).toBe(false);
    expect(resolveCorrelationId(value)).toMatch(UUID);
  });

  it('propagates through async boundaries', async () => {
    expect(currentCorrelationId()).toBeUndefined();
    const seen = await runWithCorrelation('corr-abcdef-123', async () => {
      await new Promise((r) => setTimeout(r, 1));
      return currentCorrelationId();
    });
    expect(seen).toBe('corr-abcdef-123');
  });
});

describe('logger', () => {
  it('redacts credentials and personal fields', () => {
    const sink = new LogCapture();
    const log = pino(createLoggerOptions('info'), sink);
    log.info(
      {
        req: { method: 'GET', url: '/x?email=a', headers: { authorization: 'Bearer abc.def.ghi' } },
        user: {
          email: 'synthetic.user@example.test',
          displayName: 'Synthetic User',
          token: 'tok-123',
        },
        leaveRequest: { comment: 'my private medical note', jobTitle: 'Synthetic Title' },
        db: { databaseUrl: 'postgres://u:p@h/d', password: 'pw-123' },
      },
      'hello',
    );
    const text = sink.text;
    for (const leaked of [
      'abc.def.ghi',
      'synthetic.user@',
      'Synthetic User',
      'tok-123',
      'postgres://u:p',
      'pw-123',
      'email=a',
      'private medical note',
      'Synthetic Title',
    ]) {
      expect(text).not.toContain(leaked);
    }
    expect(text).toContain('[REDACTED]');
    const rec = sink.records()[0];
    expect(rec).toMatchObject({ service: 'hr-assistant-api', msg: 'hello', level: 30 });
    expect(rec?.['time']).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('strips query strings', () => {
    expect(stripQuery('/a/b?x=1')).toBe('/a/b');
    expect(stripQuery('/a/b')).toBe('/a/b');
    expect(stripQuery(undefined)).toBeUndefined();
  });
});
