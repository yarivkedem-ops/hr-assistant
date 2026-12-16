import type { FastifyInstance } from 'fastify';
import type { ReadinessResult } from '@hr/database';
import { AppError } from '@hr/shared';

const statusSchema = {
  type: 'object',
  properties: { status: { type: 'string' } },
  required: ['status'],
  additionalProperties: false,
} as const;

export function registerHealthRoutes(
  app: FastifyInstance,
  readiness: () => Promise<ReadinessResult>,
): void {
  // Liveness: process is up. No dependencies, exempt from rate limiting.
  app.get(
    '/healthz',
    { config: { rateLimit: false }, schema: { response: { 200: statusSchema } } },
    () => ({ status: 'ok' }),
  );

  // Readiness: DB reachable, migrated, and data-mode marker matches. Reason is logged, not exposed.
  app.get('/readyz', { schema: { response: { 200: statusSchema } } }, async (request) => {
    const result = await readiness();
    if (!result.ready) {
      request.log.warn({ reason: result.reason }, 'not ready');
      throw new AppError('DEPENDENCY_UNAVAILABLE');
    }
    return { status: 'ready' };
  });
}
