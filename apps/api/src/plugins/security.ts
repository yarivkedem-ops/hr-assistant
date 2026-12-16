import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import type { FastifyInstance } from 'fastify';
import type { AppConfig } from '@hr/config';
import { AppError } from '@hr/shared';

export const DATA_ENV_HEADER = 'x-data-environment';

export async function registerSecurity(app: FastifyInstance, config: AppConfig): Promise<void> {
  // JSON API: no scripts, no framing, no referrer, no caching of HR responses.
  await app.register(helmet, {
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    crossOriginResourcePolicy: { policy: 'same-origin' },
    referrerPolicy: { policy: 'no-referrer' },
    hsts: { maxAge: 31_536_000, includeSubDomains: true },
  });

  // Rate limit by client IP for now; M2 switches the key to the authenticated user (oid).
  await app.register(rateLimit, {
    global: true,
    max: config.rateLimit.max,
    timeWindow: config.rateLimit.windowMs,
    errorResponseBuilder: () => new AppError('RATE_LIMITED'),
  });

  app.addHook('onSend', (_request, reply, payload, done) => {
    void reply.header('cache-control', 'no-store');
    // Synthetic-data marker on every response (ADR-006, Guide §5).
    void reply.header(DATA_ENV_HEADER, config.dataMode);
    done(null, payload);
  });

  // No CORS plugin is registered: cross-origin browser calls are refused by default.
}
