import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AuditReader } from '@hr/audit';
import {
  AppError,
  decodeCursor,
  encodeCursor,
  paginationQuerySchema,
  parseOrThrow,
} from '@hr/shared';

const eventSchema = {
  type: 'object',
  additionalProperties: false,
  required: [
    'id',
    'occurredAt',
    'actorId',
    'actorType',
    'action',
    'entityType',
    'entityId',
    'result',
    'correlationId',
    'metadata',
  ],
  properties: {
    id: { type: 'string' },
    occurredAt: { type: 'string' },
    actorId: { type: ['string', 'null'] },
    actorType: { type: 'string' },
    action: { type: 'string' },
    entityType: { type: 'string' },
    entityId: { type: ['string', 'null'] },
    result: { type: 'string' },
    correlationId: { type: 'string' },
    metadata: {
      type: 'object',
      additionalProperties: { type: ['string', 'number', 'boolean'] },
    },
  },
} as const;

const cursorSchema = z.object({ s: z.number().int().positive() });

/** GET /api/v1/audit/events — Auditor only, read-only, newest first. Every read is audited. */
export function registerAuditRoutes(app: FastifyInstance, reader: AuditReader): void {
  app.get(
    '/audit/events',
    {
      config: { access: { action: 'audit.read', resource: () => ({ type: 'audit_log' }) } },
      schema: {
        response: {
          200: {
            type: 'object',
            additionalProperties: false,
            required: ['items', 'nextCursor'],
            properties: {
              items: { type: 'array', items: eventSchema },
              nextCursor: { type: ['string', 'null'] },
            },
          },
        },
      },
    },
    async (request) => {
      const query = parseOrThrow(paginationQuerySchema, request.query);
      let beforeSeq: number | undefined;
      if (query.cursor !== undefined) {
        const parsed = cursorSchema.safeParse(decodeCursor(query.cursor));
        if (!parsed.success) {
          throw new AppError('VALIDATION_FAILED', {
            errors: [{ path: 'cursor', message: 'invalid cursor' }],
          });
        }
        beforeSeq = parsed.data.s;
      }
      const page = await reader.list({
        limit: query.limit,
        ...(beforeSeq === undefined ? {} : { beforeSeq }),
      });
      return {
        items: page.events,
        nextCursor: page.nextBeforeSeq === null ? null : encodeCursor({ s: page.nextBeforeSeq }),
      };
    },
  );
}
