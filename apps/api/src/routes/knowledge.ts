import type { FastifyInstance } from 'fastify';
import type { KnowledgeService } from '@hr/knowledge';
import { gateOf } from '../plugins/access-control';

/**
 * Approved HR knowledge (PRD §5.3). Answers cite item, version and dates, or refuse and
 * point to HR. Questions are free text: never logged, audited or stored.
 */
export function registerKnowledgeRoutes(app: FastifyInstance, knowledge: KnowledgeService): void {
  app.get(
    '/knowledge/items',
    { config: { access: { perRecord: 'knowledge.read' } } },
    async (request) => ({
      items: await knowledge.listItems(gateOf(request)),
    }),
  );

  // POST because the question travels in the body; it changes nothing (no Idempotency-Key).
  app.post(
    '/knowledge/answers',
    { config: { access: { perRecord: 'knowledge.read' } } },
    async (request) => knowledge.ask(request.body, gateOf(request)),
  );
}
