import { ConfigError, loadConfig } from '@hr/config';
import { checkDatabaseReadiness, createPool } from '@hr/database';
import { buildApp } from './app';

async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`${err.message}\n`);
      process.exit(1);
    }
    throw err;
  }

  const pool = createPool(config.database);
  const app = await buildApp({
    config,
    readiness: () => checkDatabaseReadiness(pool, config.dataMode),
  });

  app.log.warn(
    { appEnv: config.appEnv, dataMode: config.dataMode, providers: config.providers },
    'Starting HR Assistant API — DEMO DATA ONLY, not connected to any company HR system',
  );

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, 'shutting down');
    const timer = setTimeout(() => process.exit(1), 10_000);
    timer.unref();
    void app
      .close()
      .then(() => pool.end())
      .then(() => process.exit(0))
      .catch((closeErr: unknown) => {
        app.log.error({ err: closeErr }, 'shutdown failed');
        process.exit(1);
      });
  };
  process.once('SIGTERM', () => {
    shutdown('SIGTERM');
  });
  process.once('SIGINT', () => {
    shutdown('SIGINT');
  });

  await app.listen({ host: config.server.host, port: config.server.port });
}

main().catch((err: unknown) => {
  process.stderr.write(`Fatal startup error: ${err instanceof Error ? err.name : 'unknown'}\n`);
  process.exit(1);
});
