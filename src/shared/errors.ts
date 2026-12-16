/**
 * Uniform error model. Every API error is rendered as RFC 9457 problem details
 * (application/problem+json) with a correlation ID. Internal details never leave the server.
 */
export type ErrorCode =
  | 'VALIDATION_FAILED'
  | 'RULE_VIOLATION'
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'PAYLOAD_TOO_LARGE'
  | 'UNSUPPORTED_MEDIA_TYPE'
  | 'METHOD_NOT_ALLOWED'
  | 'RATE_LIMITED'
  | 'NOT_SUPPORTED'
  | 'DEPENDENCY_UNAVAILABLE'
  | 'INTERNAL';

export interface FieldIssue {
  readonly path: string;
  readonly message: string;
}

/** A business rule a request broke (machine code, optional field path). Never free text. */
export interface RuleViolation {
  readonly code: string;
  readonly path?: string;
}

export interface ProblemDetails {
  readonly type: string;
  readonly title: string;
  readonly status: number;
  readonly code: ErrorCode;
  readonly detail?: string;
  readonly correlationId: string;
  readonly errors?: readonly FieldIssue[];
  /** Machine-readable cause for clients (e.g. `draft_expired`, `idempotency_key_reused`). */
  readonly reason?: string;
  readonly violations?: readonly RuleViolation[];
  /** Where to complete the action in the HRIS's own UI (ADR-012 case 2). */
  readonly deepLink?: string;
}

const TITLES: Record<ErrorCode, [status: number, title: string]> = {
  VALIDATION_FAILED: [400, 'Request validation failed'],
  RULE_VIOLATION: [422, 'The request breaks a business rule'],
  UNAUTHENTICATED: [401, 'Authentication required'],
  FORBIDDEN: [403, 'Access denied'],
  NOT_FOUND: [404, 'Resource not found'],
  CONFLICT: [409, 'Conflict'],
  PAYLOAD_TOO_LARGE: [413, 'Payload too large'],
  UNSUPPORTED_MEDIA_TYPE: [415, 'Unsupported media type'],
  METHOD_NOT_ALLOWED: [405, 'Method not allowed'],
  RATE_LIMITED: [429, 'Too many requests'],
  NOT_SUPPORTED: [501, 'Operation not supported by the connected system'],
  DEPENDENCY_UNAVAILABLE: [503, 'A required service is temporarily unavailable'],
  INTERNAL: [500, 'Internal server error'],
};

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly title: string;
  /** Safe, user-facing detail. Must not contain personal data or internals. */
  readonly publicDetail: string | undefined;
  readonly fieldIssues: readonly FieldIssue[] | undefined;
  readonly reason: string | undefined;
  readonly violations: readonly RuleViolation[] | undefined;
  readonly deepLink: string | undefined;

  constructor(
    code: ErrorCode,
    options: {
      detail?: string;
      errors?: readonly FieldIssue[];
      reason?: string;
      violations?: readonly RuleViolation[];
      deepLink?: string;
      cause?: unknown;
    } = {},
  ) {
    const [status, title] = TITLES[code];
    super(
      options.detail ?? title,
      options.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = 'AppError';
    this.code = code;
    this.status = status;
    this.title = title;
    this.publicDetail = options.detail;
    this.fieldIssues = options.errors;
    this.reason = options.reason;
    this.violations = options.violations;
    this.deepLink = options.deepLink;
  }
}

export function toProblem(error: AppError, correlationId: string): ProblemDetails {
  return {
    type: `urn:hr-assistant:problem:${error.code.toLowerCase().replaceAll('_', '-')}`,
    title: error.title,
    status: error.status,
    code: error.code,
    ...(error.publicDetail === undefined ? {} : { detail: error.publicDetail }),
    correlationId,
    ...(error.fieldIssues === undefined ? {} : { errors: error.fieldIssues }),
    ...(error.reason === undefined ? {} : { reason: error.reason }),
    ...(error.violations === undefined ? {} : { violations: error.violations }),
    ...(error.deepLink === undefined ? {} : { deepLink: error.deepLink }),
  };
}

export function codeForStatus(status: number): ErrorCode {
  const match = (Object.entries(TITLES) as [ErrorCode, [number, string]][]).find(
    ([, [s]]) => s === status,
  );
  if (match) return match[0];
  return status >= 500 ? 'INTERNAL' : 'VALIDATION_FAILED';
}
