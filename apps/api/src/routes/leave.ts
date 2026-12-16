import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { leaveRequestStatuses } from '@hr/hris';
import type { IdempotencyStore } from '@hr/idempotency';
import type { LeaveService } from '@hr/leave';
import { AppError, parseOrThrow } from '@hr/shared';
import { actorOf, gateOf } from '../plugins/access-control';
import { idempotent, idempotencyKeyOf } from '../plugins/idempotency';

const DRAFT_ID = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
const REQUEST_ID = '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$';
const draftParams = {
  type: 'object',
  required: ['draftId'],
  properties: { draftId: { type: 'string', pattern: DRAFT_ID } },
} as const;
const requestParams = {
  type: 'object',
  required: ['leaveRequestId'],
  properties: { leaveRequestId: { type: 'string', pattern: REQUEST_ID } },
} as const;

const listQuerySchema = z.strictObject({
  status: z
    .string()
    .optional()
    .transform((v, ctx) => {
      if (v === undefined) return undefined;
      const parts = v.split(',');
      for (const p of parts) {
        if (!(leaveRequestStatuses as readonly string[]).includes(p)) {
          ctx.addIssue({ code: 'custom', message: `unknown status ${p.slice(0, 32)}` });
          return z.NEVER;
        }
      }
      return parts as (typeof leaveRequestStatuses)[number][];
    }),
  from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  to: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
});

interface DraftParams {
  draftId: string;
}
interface RequestParams {
  leaveRequestId: string;
}

/**
 * Leave endpoints (PRD §9). Every write takes an Idempotency-Key; every record is
 * authorized by the service through the request gate (default deny, audited denials).
 */
export function registerLeaveRoutes(
  app: FastifyInstance,
  service: LeaveService,
  idempotency: IdempotencyStore,
): void {
  app.get(
    '/leave-types',
    { config: { access: { perRecord: 'leave.policy.read' } } },
    async (request) => ({
      items: await service.leaveTypes(gateOf(request)),
    }),
  );

  app.get(
    '/me/leave-balances',
    { config: { access: { perRecord: 'leave.balance.read', requiresEmployee: true } } },
    async (request) => ({ items: await service.myBalances(actorOf(request), gateOf(request)) }),
  );

  app.get(
    '/me/leave-requests',
    { config: { access: { perRecord: 'leave.request.read', requiresEmployee: true } } },
    async (request) => {
      const q = parseOrThrow(listQuerySchema, request.query);
      return service.myRequests(
        actorOf(request),
        {
          ...(q.status === undefined ? {} : { statuses: q.status }),
          ...(q.from === undefined ? {} : { from: q.from }),
          ...(q.to === undefined ? {} : { to: q.to }),
        },
        gateOf(request),
      );
    },
  );

  // 1) Validate and summarize (draft). Nothing reaches the HRIS until step 2.
  app.post(
    '/leave-requests',
    { config: { access: { perRecord: 'leave.request.create', requiresEmployee: true } } },
    async (request, reply) => {
      const actor = actorOf(request);
      const gate = gateOf(request);
      return idempotent(
        request,
        reply,
        idempotency,
        'leave.draft.create',
        request.body,
        async () => {
          const created = await service.createDraft(actor, request.body, gate);
          return {
            status: 201,
            body: created,
            ref: { type: 'leave_draft', id: created.draft.draftId },
          };
        },
        async (ref) => ({
          draft: await service.getDraft(actor, ref.id, gate),
          balanceAfter: null,
          unit: 'day' as const,
        }),
      );
    },
  );

  app.get<{ Params: DraftParams }>(
    '/leave-requests/drafts/:draftId',
    {
      schema: { params: draftParams },
      config: { access: { perRecord: 'leave.request.read', requiresEmployee: true } },
    },
    async (request) => ({
      draft: await service.getDraft(actorOf(request), request.params.draftId, gateOf(request)),
    }),
  );

  // 2) Explicit confirmation → HRIS (manager / auto-approve) or HR review (exceptions).
  app.post<{ Params: DraftParams }>(
    '/leave-requests/drafts/:draftId/confirm',
    {
      schema: { params: draftParams },
      config: { access: { perRecord: 'leave.request.create', requiresEmployee: true } },
    },
    async (request, reply) => {
      const actor = actorOf(request);
      const gate = gateOf(request);
      const { draftId } = request.params;
      const confirm = () => service.confirmDraft(actor, draftId, request.body, gate);
      return idempotent(
        request,
        reply,
        idempotency,
        'leave.draft.confirm',
        { draftId, body: request.body ?? {} },
        async () => {
          const result = await confirm();
          return {
            status: result.outcome === 'submitted' ? 201 : 202,
            body: result,
            ref: { type: 'leave_draft', id: draftId },
          };
        },
        // The draft's own state makes confirm idempotent: re-running it reports the result.
        () => confirm(),
      );
    },
  );

  app.get<{ Params: RequestParams }>(
    '/leave-requests/:leaveRequestId',
    { schema: { params: requestParams }, config: { access: { perRecord: 'leave.request.read' } } },
    async (request) => ({
      leaveRequest: await service.getRequest(
        actorOf(request),
        request.params.leaveRequestId,
        gateOf(request),
      ),
    }),
  );

  app.post<{ Params: RequestParams }>(
    '/leave-requests/:leaveRequestId/cancel',
    {
      schema: { params: requestParams },
      config: { access: { perRecord: 'leave.request.cancel', requiresEmployee: true } },
    },
    async (request, reply) => {
      const actor = actorOf(request);
      const gate = gateOf(request);
      const { leaveRequestId } = request.params;
      const key = idempotencyKeyOf(request);
      return idempotent(
        request,
        reply,
        idempotency,
        'leave.request.cancel',
        { leaveRequestId },
        async () => ({
          status: 200,
          body: { leaveRequest: await service.cancel(actor, leaveRequestId, key, gate) },
          ref: { type: 'leave_request', id: leaveRequestId },
        }),
        async (ref) => ({ leaveRequest: await service.getRequest(actor, ref.id, gate) }),
      );
    },
  );

  app.get(
    '/manager/approvals',
    { config: { access: { perRecord: 'leave.request.decide', requiresEmployee: true } } },
    async (request) => service.approvalQueue(actorOf(request), gateOf(request)),
  );

  app.post<{ Params: RequestParams }>(
    '/approvals/:leaveRequestId/decision',
    {
      schema: { params: requestParams },
      config: { access: { perRecord: 'leave.request.decide', requiresEmployee: true } },
    },
    async (request, reply) => {
      const actor = actorOf(request);
      const gate = gateOf(request);
      const { leaveRequestId } = request.params;
      const key = idempotencyKeyOf(request);
      return idempotent(
        request,
        reply,
        idempotency,
        'leave.request.decide',
        { leaveRequestId, body: request.body },
        async () => ({
          status: 200,
          body: {
            leaveRequest: await service.decide(actor, leaveRequestId, request.body, key, gate),
          },
          ref: { type: 'leave_request', id: leaveRequestId },
        }),
        async (ref) => ({ leaveRequest: await service.getRequest(actor, ref.id, gate) }),
      );
    },
  );

  app.get(
    '/hr/leave-exceptions',
    { config: { access: { perRecord: 'leave.exception.read' } } },
    async (request) => {
      const actor = actorOf(request);
      if (!actor.roles.includes('HR')) {
        // Make the denial explicit and audited even when the queue would be empty.
        await gateOf(request)('leave.exception.read', { type: 'leave_exception' });
        throw new AppError('FORBIDDEN');
      }
      return service.hrExceptions(actor, gateOf(request));
    },
  );

  app.post<{ Params: DraftParams }>(
    '/hr/leave-exceptions/:draftId/decision',
    {
      schema: { params: draftParams },
      config: { access: { perRecord: 'leave.exception.decide' } },
    },
    async (request, reply) => {
      const actor = actorOf(request);
      const gate = gateOf(request);
      const { draftId } = request.params;
      const decide = () => service.decideHrException(actor, draftId, request.body, gate);
      return idempotent(
        request,
        reply,
        idempotency,
        'leave.exception.decide',
        { draftId, body: request.body },
        async () => ({
          status: 200,
          body: await decide(),
          ref: { type: 'leave_draft', id: draftId },
        }),
        () => decide(),
      );
    },
  );
}
