import type { FastifyError, FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { AppError, codeForStatus, toFieldIssues, toProblem } from '@hr/shared';

const PROBLEM_JSON = 'application/problem+json; charset=utf-8';

function normalize(error: unknown): AppError {
  if (error instanceof AppError) return error;
  if (error instanceof ZodError)
    return new AppError('VALIDATION_FAILED', { errors: toFieldIssues(error) });

  const fe = error as Partial<FastifyError>;
  if (fe.validation !== undefined) {
    return new AppError('VALIDATION_FAILED', {
      errors: fe.validation.map((v) => ({
        path: v.instancePath === '' ? '(root)' : v.instancePath.slice(1).replaceAll('/', '.'),
        message: v.message ?? 'invalid',
      })),
    });
  }
  // Framework 4xx errors (malformed JSON, body too large, bad media type): safe to classify.
  if (typeof fe.statusCode === 'number' && fe.statusCode >= 400 && fe.statusCode < 500) {
    return new AppError(codeForStatus(fe.statusCode), { cause: error });
  }
  return new AppError('INTERNAL', { cause: error });
}

export function registerErrorHandling(app: FastifyInstance): void {
  app.setErrorHandler((error, request, reply) => {
    const appError = normalize(error);
    if (appError.status >= 500) {
      request.log.error({ err: error }, 'request failed');
    } else {
      request.log.info({ code: appError.code, status: appError.status }, 'request rejected');
    }
    return reply.status(appError.status).type(PROBLEM_JSON).send(toProblem(appError, request.id));
  });

  app.setNotFoundHandler((request, reply) => {
    return reply
      .status(404)
      .type(PROBLEM_JSON)
      .send(toProblem(new AppError('NOT_FOUND'), request.id));
  });
}
