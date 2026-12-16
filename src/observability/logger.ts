import type { LoggerOptions } from 'pino';

/**
 * Paths removed from every log line (ADR-009/010). Defence in depth: request bodies
 * and query strings are never logged in the first place (see serializers below).
 */
export const REDACT_PATHS: readonly string[] = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["set-cookie"]',
  'req.headers["x-api-key"]',
  'headers.authorization',
  'headers.cookie',
  '*.password',
  '*.secret',
  '*.token',
  '*.accessToken',
  '*.refreshToken',
  '*.idToken',
  '*.apiKey',
  '*.connectionString',
  '*.databaseUrl',
  '*.email',
  '*.displayName',
  '*.comment',
  '*.jobTitle',
  '*.body',
];

interface SerializableRequest {
  method?: string;
  url?: string;
  id?: unknown;
  routeOptions?: { url?: string | undefined };
}

interface SerializableReply {
  statusCode?: number;
}

/** Strips the query string: it may carry personal data or tokens. */
export function stripQuery(url: string | undefined): string | undefined {
  if (url === undefined) return undefined;
  const i = url.indexOf('?');
  return i === -1 ? url : url.slice(0, i);
}

export function createLoggerOptions(
  level: LoggerOptions['level'],
  service = 'hr-assistant-api',
): LoggerOptions {
  return {
    level: level ?? 'info',
    base: { service },
    messageKey: 'msg',
    timestamp: () => `,"time":"${new Date().toISOString()}"`,
    redact: { paths: [...REDACT_PATHS], censor: '[REDACTED]' },
    serializers: {
      req: (req: SerializableRequest) => ({
        method: req.method,
        // Prefer the route template (/api/v1/leave-requests/:id) over the concrete URL.
        route: req.routeOptions?.url ?? stripQuery(req.url),
        correlationId: req.id,
      }),
      res: (res: SerializableReply) => ({ statusCode: res.statusCode }),
      err: (err: Error & { code?: unknown; statusCode?: unknown }) => ({
        type: err.name,
        message: err.message,
        code: err.code,
        statusCode: err.statusCode,
        stack: err.stack,
      }),
    },
  };
}
