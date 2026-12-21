import type { FastifyInstance } from 'fastify';
import type { IdempotencyStore } from '@hr/idempotency';
import type { OnboardingService } from '@hr/onboarding';
import { actorOf, gateOf } from '../plugins/access-control';
import { idempotent } from '../plugins/idempotency';

const UUID = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
const caseParams = {
  type: 'object',
  required: ['caseId'],
  properties: { caseId: { type: 'string', pattern: UUID } },
} as const;
const taskParams = {
  type: 'object',
  required: ['taskId'],
  properties: { taskId: { type: 'string', pattern: UUID } },
} as const;

/** Onboarding (Guide §9). Every record is authorized per record; writes are idempotent. */
export function registerOnboardingRoutes(
  app: FastifyInstance,
  onboarding: OnboardingService,
  idempotency: IdempotencyStore,
): void {
  // ON-01: HR opens a case for a new hire (sample template chosen by department / role).
  app.post(
    '/onboarding/cases',
    { config: { access: { perRecord: 'onboarding.case.manage' } } },
    async (request, reply) => {
      const actor = actorOf(request);
      const gate = gateOf(request);
      return idempotent(
        request,
        reply,
        idempotency,
        'onboarding.case.open',
        request.body,
        async () => {
          const created = await onboarding.openCase(actor, request.body, gate);
          return {
            status: 201,
            body: { case: created },
            ref: { type: 'onboarding_case', id: created.caseId },
          };
        },
        async (ref) => ({ case: await onboarding.getCase(actor, ref.id, gate) }),
      );
    },
  );

  // HR cancels an open case (reason code only). Same scope rule as opening one.
  app.post<{ Params: { caseId: string } }>(
    '/onboarding/cases/:caseId/cancel',
    { schema: { params: caseParams }, config: { access: { perRecord: 'onboarding.case.manage' } } },
    async (request, reply) => {
      const actor = actorOf(request);
      const gate = gateOf(request);
      const { caseId } = request.params;
      return idempotent(
        request,
        reply,
        idempotency,
        'onboarding.case.cancel',
        { caseId, body: request.body },
        async () => ({
          status: 200,
          body: { case: await onboarding.cancelCase(actor, caseId, request.body, gate) },
          ref: { type: 'onboarding_case', id: caseId },
        }),
        async (ref) => ({ case: await onboarding.getCase(actor, ref.id, gate) }),
      );
    },
  );

  // HR dashboard: open cases in scope with progress and overdue tasks (ON-04).
  app.get(
    '/onboarding/cases',
    { config: { access: { perRecord: 'onboarding.case.manage' } } },
    async (request) => onboarding.dashboard(actorOf(request), gateOf(request)),
  );

  app.get<{ Params: { caseId: string } }>(
    '/onboarding/cases/:caseId',
    { schema: { params: caseParams }, config: { access: { perRecord: 'onboarding.task.read' } } },
    async (request) => ({
      case: await onboarding.getCase(actorOf(request), request.params.caseId, gateOf(request)),
    }),
  );

  app.get(
    '/me/onboarding',
    { config: { access: { perRecord: 'onboarding.task.read', requiresEmployee: true } } },
    async (request) => onboarding.myOnboarding(actorOf(request), gateOf(request)),
  );

  app.post<{ Params: { taskId: string } }>(
    '/onboarding/tasks/:taskId/complete',
    { schema: { params: taskParams }, config: { access: { perRecord: 'onboarding.task.read' } } },
    async (request, reply) => {
      const actor = actorOf(request);
      const gate = gateOf(request);
      const { taskId } = request.params;
      const complete = () => onboarding.completeTask(actor, taskId, gate);
      return idempotent(
        request,
        reply,
        idempotency,
        'onboarding.task.complete',
        { taskId },
        async () => ({
          status: 200,
          body: await complete(),
          ref: { type: 'onboarding_task', id: taskId },
        }),
        // Completing is idempotent by state: a repeat returns the task as it is now.
        () => complete(),
      );
    },
  );
}
