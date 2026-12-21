import { z } from 'zod';

/**
 * Non-secret configuration. Secrets are resolved separately via SecretProvider
 * and never appear in this schema or in validation error messages.
 */
export const appEnvironments = ['dev', 'test', 'prod'] as const;
export type AppEnvironment = (typeof appEnvironments)[number];

/**
 * Only the mock providers exist. Adding a real provider requires an approved ADR
 * (Guide §13) and a code change here — it cannot be switched on by configuration alone.
 */
export const allowedHrisProviders = ['mock'] as const;
export const allowedAiProviders = ['mock'] as const;

const booleanFromEnv = z.enum(['true', 'false']).transform((v) => v === 'true');

export const envSchema = z.object({
  APP_ENV: z.enum(appEnvironments),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  TRUST_PROXY: booleanFromEnv.default(false),
  BODY_LIMIT_BYTES: z.coerce.number().int().min(1_024).max(1_048_576).default(102_400),
  RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(100),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1_000).default(60_000),
  HRIS_PROVIDER: z.enum(allowedHrisProviders, {
    error: 'Only "mock" is allowed until a real HRIS adapter is approved (ADR-006)',
  }),
  AI_PROVIDER: z.enum(allowedAiProviders, {
    error: 'Only "mock" is allowed until an AI vendor is approved (ADR-005)',
  }),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(100).max(120_000).default(5_000),
  DB_SSL: z.enum(['disable', 'verify-full']).default('disable'),
  RATE_LIMIT_USER_MAX: z.coerce.number().int().min(1).default(60),
  /**
   * Prometheus metrics on their own port (GET /metrics), apart from the API. Unset: off.
   * Keep this port internal (not behind the public load balancer).
   */
  METRICS_PORT: z.coerce.number().int().min(1).max(65_535).optional(),

  // --- Identity (ADR-007). Non-secret: identifiers, not credentials. ---------------
  /** Entra tenant (directory) ID. Only tokens issued by this tenant are accepted. */
  AUTH_TENANT_ID: z.guid('must be the Entra tenant ID (GUID)').transform((v) => v.toLowerCase()),
  /** Expected `aud`: the API app registration's client ID (GUID) or its `api://` URI. */
  AUTH_AUDIENCE: z
    .string()
    .regex(
      /^(?:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|api:\/\/[A-Za-z0-9._/-]{1,200})$/,
      'must be a client ID (GUID) or an api:// application ID URI',
    ),
  /** Delegated scope every user token must carry (`scp`). */
  AUTH_REQUIRED_SCOPE: z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9._-]{0,63}$/, 'must be a single scope name')
    .default('access_as_user'),
  AUTH_CLOCK_SKEW_SECONDS: z.coerce.number().int().min(0).max(300).default(120),
  /**
   * Local/dev only: a JSON Web Key Set file whose keys sign synthetic tokens. When unset,
   * keys come from the tenant's Entra discovery endpoint (derived, not configurable).
   */
  AUTH_JWKS_FILE: z.string().min(1).optional(),

  // --- HRIS call resilience (threat model R6) -----------------------------------------
  /** Time limit for one attempt of one HRIS call. */
  HRIS_TIMEOUT_MS: z.coerce.number().int().min(100).max(60_000).default(5_000),
  /** Total attempts for an HRIS read (1 = no retry). Writes are never retried automatically. */
  HRIS_READ_ATTEMPTS: z.coerce.number().int().min(1).max(5).default(2),
  /** First retry delay for a read; doubles each retry, with full jitter. */
  HRIS_RETRY_BASE_DELAY_MS: z.coerce.number().int().min(0).max(5_000).default(200),
  /** Consecutive failed HRIS calls that open the circuit breaker. */
  HRIS_BREAKER_THRESHOLD: z.coerce.number().int().min(1).max(100).default(5),
  /** How long the breaker stays open before one probe call is let through. */
  HRIS_BREAKER_COOLDOWN_MS: z.coerce.number().int().min(1_000).max(600_000).default(30_000),

  // --- Leave workflow (M4) -----------------------------------------------------------
  /** Time zone that defines "today" for notice and retroactive-date rules. */
  BUSINESS_TIME_ZONE: z
    .string()
    .refine((tz) => {
      try {
        new Intl.DateTimeFormat('en-CA', { timeZone: tz });
        return true;
      } catch {
        return false;
      }
    }, 'must be an IANA time zone')
    .default('Asia/Jerusalem'),
  /** How long an unconfirmed leave draft stays confirmable. */
  LEAVE_DRAFT_TTL_MINUTES: z.coerce.number().int().min(1).max(1_440).default(30),
  /**
   * ADR-012 case 2: when set, managers decide leave in the HRIS itself, at this https
   * address (for example the Talexio approvals page). Unset: the HRIS adapter's capability
   * decides where approval happens.
   */
  HRIS_APPROVAL_URL: z
    .string()
    .regex(/^https:\/\/[^\s"<>]{1,2040}$/, 'must be an https:// address')
    .optional(),
  /**
   * How often requests waiting for a decision in the HRIS are re-checked, so the employee
   * hears about a decision made in the HRIS's own UI (ADR-012 case 2).
   */
  LEAVE_STATUS_SYNC_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(10_000)
    .max(86_400_000)
    .default(300_000),
  /** Outbox dispatcher poll interval. */
  OUTBOX_POLL_MS: z.coerce.number().int().min(200).max(60_000).default(5_000),
  /** How often the onboarding reminder / overdue scan runs (M7). */
  ONBOARDING_REMINDER_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(10_000)
    .max(86_400_000)
    .default(3_600_000),
  /**
   * DEMO ONLY (dev/test): department IDs granted to every HR-role holder, so the HR
   * exception queue can be exercised with synthetic data. Approved default (M2-4) is none.
   */
  HR_SCOPES_DEMO: z
    .string()
    .regex(/^[a-z0-9-]+(,[a-z0-9-]+)*$/, 'must be a comma-separated list of department IDs')
    .optional(),
});

export type EnvInput = z.input<typeof envSchema>;
