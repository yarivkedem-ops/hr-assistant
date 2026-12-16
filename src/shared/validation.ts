import type { z } from 'zod';
import { AppError, type FieldIssue } from './errors';

/** Maps Zod issues to field issues without echoing the rejected input values. */
export function toFieldIssues(error: z.ZodError): FieldIssue[] {
  return error.issues.map((issue) => ({
    path: issue.path.length === 0 ? '(root)' : issue.path.join('.'),
    message: issue.message,
  }));
}

/** Server-side validation for every inbound payload; throws a 400 problem on failure. */
export function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new AppError('VALIDATION_FAILED', { errors: toFieldIssues(result.error) });
  }
  return result.data;
}
