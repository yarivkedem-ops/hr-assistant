import type { FastifyInstance } from 'fastify';
import { capabilitiesOf, type RelationshipResolver } from '@hr/authorization';
import type { AppConfig } from '@hr/config';
import { actorOf } from '../plugins/access-control';
import { DEMO_NOTICE } from './system';

/**
 * GET /api/v1/me — who the caller is and what they may do: identity, HRIS link and
 * capabilities. No HR data (no name, email, department, manager or balances); those come
 * from the My HR endpoints in M4/M5.
 */
export function registerMeRoutes(
  app: FastifyInstance,
  config: AppConfig,
  relationships: RelationshipResolver,
): void {
  app.get(
    '/me',
    {
      config: {
        access: {
          action: 'profile.read',
          resource: (_req, actor) => ({ type: 'profile', ownerOid: actor.oid }),
        },
      },
      schema: {
        response: {
          200: {
            type: 'object',
            additionalProperties: false,
            required: ['user', 'roles', 'capabilities', 'dataMode', 'notice'],
            properties: {
              user: {
                type: 'object',
                additionalProperties: false,
                required: ['oid', 'employeeId', 'employeeLinked', 'employeeLink'],
                properties: {
                  oid: { type: 'string' },
                  employeeId: { type: ['string', 'null'] },
                  employeeLinked: { type: 'boolean' },
                  employeeLink: { type: 'string' },
                },
              },
              roles: { type: 'array', items: { type: 'string' } },
              capabilities: {
                type: 'array',
                items: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['action', 'scopes'],
                  properties: {
                    action: { type: 'string' },
                    scopes: { type: 'array', items: { type: 'string' } },
                  },
                },
              },
              dataMode: { type: 'string' },
              notice: { type: 'string' },
            },
          },
        },
      },
    },
    async (request) => {
      const actor = actorOf(request);
      const { isManager, capabilities } = await capabilitiesOf(actor, { relationships });
      return {
        user: {
          oid: actor.oid,
          employeeId: actor.employeeId,
          employeeLinked: actor.employeeId !== null,
          employeeLink: actor.employeeLink,
        },
        roles: isManager ? [...actor.roles, 'Manager'] : actor.roles,
        capabilities,
        dataMode: config.dataMode,
        notice: DEMO_NOTICE,
      };
    },
  );
}
