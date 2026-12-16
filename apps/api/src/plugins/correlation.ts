import type { FastifyInstance } from 'fastify';
import { CORRELATION_HEADER, runWithCorrelation } from '@hr/observability';

/**
 * request.id is the correlation ID (see genReqId in app.ts). Echo it on every response
 * and expose it to deeper layers via AsyncLocalStorage.
 */
export function registerCorrelation(app: FastifyInstance): void {
  app.addHook('onRequest', (request, reply, done) => {
    void reply.header(CORRELATION_HEADER, request.id);
    runWithCorrelation(request.id, done);
  });
}
