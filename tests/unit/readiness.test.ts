import { describe, expect, it } from 'vitest';
import { checkDatabaseReadiness } from '@hr/database';

const db = (impl: () => Promise<{ rows: unknown[] }>) => ({ query: impl });

describe('checkDatabaseReadiness', () => {
  it('is ready when the marker matches', async () => {
    expect(
      await checkDatabaseReadiness(
        db(() => Promise.resolve({ rows: [{ data_mode: 'MOCK' }] })),
        'MOCK',
      ),
    ).toEqual({ ready: true });
  });

  it('detects a data-mode mismatch', async () => {
    expect(
      await checkDatabaseReadiness(
        db(() => Promise.resolve({ rows: [{ data_mode: 'REAL' }] })),
        'MOCK',
      ),
    ).toEqual({
      ready: false,
      reason: 'data-mode-mismatch',
    });
  });

  it.each(['42P01', '3F000'])('reports not-migrated for SQLSTATE %s', async (code) => {
    const failing = db(() => Promise.reject(Object.assign(new Error('missing'), { code })));
    expect(await checkDatabaseReadiness(failing, 'MOCK')).toEqual({
      ready: false,
      reason: 'not-migrated',
    });
  });

  it('reports not-migrated when the marker row is absent', async () => {
    expect(
      await checkDatabaseReadiness(
        db(() => Promise.resolve({ rows: [] })),
        'MOCK',
      ),
    ).toEqual({ ready: false, reason: 'not-migrated' });
  });

  it('reports unreachable on connection errors', async () => {
    const failing = db(() =>
      Promise.reject(Object.assign(new Error('ECONNREFUSED'), { code: 'ECONNREFUSED' })),
    );
    expect(await checkDatabaseReadiness(failing, 'MOCK')).toEqual({
      ready: false,
      reason: 'unreachable',
    });
  });
});
