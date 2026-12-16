import Fastify, { LogController, type FastifyInstance } from 'fastify';
import type { DestinationStream } from 'pino';
import type { AppConfig } from '@hr/config';
import type { ReadinessResult } from '@hr/database';
import { CORRELATION_HEADER, createLoggerOptions, resolveCorrelationId } from '@hr/observability';
import { registerCorrelation } from './plugins/correlation';
import { registerErrorHandling } from './plugins/errors';
import { registerSecurity } from './plugins/security';
import { registerHealthRoutes } from './routes/health';
import { registerSystemRoutes } from './routes/system';

export interface AppDependencies {
  readonly config: AppConfig;
  readonly readiness: () => Promise<ReadinessResult>;
  /** Test hook: capture log output. Defaults to stdout. */
  readonly logStream?: DestinationStream;
}

export const API_PREFIX = '/api/v1';

/** Composition root for the HTTP API. All dependencies are injected (no globals). */
export async function buildApp(deps: AppDependencies): Promise<FastifyInstance> {
  const { config } = deps;
  const app = Fastify({
    logger: {
      ...createLoggerOptions(config.logLevel),
      ...(deps.logStream === undefined ? {} : { stream: deps.logStream }),
    },
    genReqId: (req) => resolveCorrelationId(req.headers[CORRELATION_HEADER]),
    logController: new LogController({ requestIdLogLabel: 'correlationId' }),
    bodyLimit: config.server.bodyLimitBytes,
    trustProxy: config.server.trustProxy,
    return503OnClosing: true,
    routerOptions: { ignoreTrailingSlash: false, caseSensitive: true },
  });

  registerCorrelation(app);
  registerErrorHandling(app);
  await registerSecurity(app, config);

  registerHealthRoutes(app, deps.readiness);
  await app.register(
    (v1, _opts, done) => {
      registerSystemRoutes(v1, config);
      done();
    },
    { prefix: API_PREFIX },
  );

  return app;
}
