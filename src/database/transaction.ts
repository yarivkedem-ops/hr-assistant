import type pg from 'pg';

export interface TransactionGuards {
  /**
   * How long the session may sit idle inside the transaction (for example while the
   * application waits on the HRIS) before PostgreSQL ends it and releases its locks.
   * A backstop for threat model R6: the HRIS resilience layer already bounds each call.
   */
  readonly idleInTransactionTimeoutMs?: number;
}

/**
 * Runs `work` in one transaction on its own pooled connection. A connection that the server
 * ended (or that failed to roll back) is destroyed, never returned to the pool.
 */
export async function inTransaction<T>(
  pool: pg.Pool,
  work: (client: pg.PoolClient) => Promise<T>,
  guards: TransactionGuards = {},
): Promise<T> {
  const client = await pool.connect();
  let broken: Error | undefined;
  // If the server ends the session (for example on the idle limit) the client emits 'error';
  // without a listener that would crash the process. Mark the connection broken instead.
  const onError = (err: Error): void => {
    broken = err;
  };
  client.on('error', onError);
  try {
    await client.query('BEGIN');
    if (guards.idleInTransactionTimeoutMs !== undefined) {
      // Local to this transaction; parameterized, so no value is spliced into SQL.
      await client.query("SELECT set_config('idle_in_transaction_session_timeout', $1, true)", [
        `${String(Math.max(1, Math.floor(guards.idleInTransactionTimeoutMs)))}ms`,
      ]);
    }
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch((rollbackErr: unknown) => {
      broken = rollbackErr instanceof Error ? rollbackErr : new Error('rollback failed');
    });
    throw err;
  } finally {
    client.off('error', onError);
    client.release(broken);
  }
}
