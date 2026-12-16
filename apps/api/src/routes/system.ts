import type { FastifyInstance } from 'fastify';
import type { AppConfig } from '@hr/config';

export const DEMO_NOTICE = 'DEMO DATA — NOT CONNECTED TO COMPANY HR SYSTEM';

/** Non-sensitive service metadata. Contains no HR data, so it is public by declaration. */
export function registerSystemRoutes(app: FastifyInstance, config: AppConfig): void {
  app.get(
    '/system/info',
    {
      config: { access: { public: true } },
      schema: {
        response: {
          200: {
            type: 'object',
            properties: {
              service: { type: 'string' },
              apiVersion: { type: 'string' },
              environment: { type: 'string' },
              dataMode: { type: 'string' },
              notice: { type: 'string' },
            },
            required: ['service', 'apiVersion', 'environment', 'dataMode', 'notice'],
            additionalProperties: false,
          },
        },
      },
    },
    () => ({
      service: 'hr-assistant-api',
      apiVersion: 'v1',
      environment: config.appEnv,
      dataMode: config.dataMode,
      notice: DEMO_NOTICE,
    }),
  );
}
