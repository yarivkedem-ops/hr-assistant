import { envSchema, type AppEnvironment } from './schema';
import type { Secret } from './secret';
import { EnvSecretProvider, SecretConfigError, type SecretProvider } from './secret-provider';

export interface AppConfig {
  readonly appEnv: AppEnvironment;
  readonly nodeEnv: 'development' | 'test' | 'production';
  readonly server: {
    readonly host: string;
    readonly port: number;
    readonly trustProxy: boolean;
    readonly bodyLimitBytes: number;
    /** Port for GET /metrics, apart from the API; undefined = metrics off. */
    readonly metricsPort: number | undefined;
  };
  readonly logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';
  readonly rateLimit: {
    readonly max: number;
    readonly windowMs: number;
    /** Per authenticated user (oid), in addition to the per-IP limit. */
    readonly userMax: number;
  };
  readonly providers: { readonly hris: 'mock'; readonly ai: 'mock' };
  /** Applied to every HRIS provider (threat model R6). */
  readonly hrisResilience: {
    readonly timeoutMs: number;
    readonly readAttempts: number;
    readonly retryBaseDelayMs: number;
    readonly breakerThreshold: number;
    readonly breakerCooldownMs: number;
  };
  /** Always true in M1–M8: every HR record is synthetic and must be visibly marked. */
  readonly dataMode: 'MOCK';
  readonly database: {
    readonly url: Secret;
    readonly poolMax: number;
    readonly statementTimeoutMs: number;
    readonly ssl: 'disable' | 'verify-full';
  };
  readonly auth: {
    readonly tenantId: string;
    readonly audience: string;
    readonly requiredScope: string;
    readonly clockSkewSeconds: number;
    /** Local JWKS file (dev/test only). Undefined → Entra discovery keys for the tenant. */
    readonly jwksFile: string | undefined;
  };
  readonly leave: {
    readonly businessTimeZone: string;
    readonly draftTtlMinutes: number;
    readonly outboxPollMs: number;
    /** How often requests awaiting an HRIS decision are re-checked. */
    readonly statusSyncIntervalMs: number;
    /** ADR-012 case 2: managers decide in the HRIS at this address. */
    readonly approvalUrl: string | undefined;
    /** Demo-only HR scopes (dev/test); empty means HR has no record access (M2-4). */
    readonly hrScopesDemo: readonly string[];
  };
  readonly onboarding: { readonly reminderIntervalMs: number };
}

export class ConfigError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`Invalid configuration:\n  - ${problems.join('\n  - ')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

const SECRET_NAMES = ['DATABASE_URL'] as const;

/**
 * Loads and validates configuration. Fails fast with a message that names the
 * offending variables but never echoes values (secret or otherwise).
 */
export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  secrets: SecretProvider = new EnvSecretProvider(env),
): AppConfig {
  const problems: string[] = [];

  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      problems.push(`${issue.path.join('.') || '(root)'}: ${issue.message}`);
    }
  }

  const resolved: Partial<Record<(typeof SECRET_NAMES)[number], Secret>> = {};
  for (const name of SECRET_NAMES) {
    try {
      const secret = secrets.get(name);
      if (secret === undefined) problems.push(`${name}: required secret is not set`);
      else resolved[name] = secret;
    } catch (err) {
      problems.push(
        err instanceof SecretConfigError ? err.message : `${name}: could not be resolved`,
      );
    }
  }

  const dbUrl = resolved.DATABASE_URL;
  if (dbUrl !== undefined && !/^postgres(ql)?:\/\//.test(dbUrl.reveal())) {
    problems.push('DATABASE_URL: must be a postgres:// connection string');
  }

  if (parsed.success && parsed.data.APP_ENV === 'prod') {
    problems.push(
      'APP_ENV: "prod" is not permitted — production requires HR, IT/Security and DPO approval ' +
        '(Development Guide §13) and only mock providers exist',
    );
  }

  if (parsed.success && parsed.data.AUTH_JWKS_FILE !== undefined) {
    if (parsed.data.APP_ENV !== 'dev' && parsed.data.APP_ENV !== 'test') {
      problems.push('AUTH_JWKS_FILE: a local signing key set is permitted only in dev and test');
    }
  }

  if (parsed.success && parsed.data.METRICS_PORT === parsed.data.PORT) {
    problems.push('METRICS_PORT: must differ from PORT (metrics stay off the API port)');
  }

  if (parsed.success && parsed.data.HR_SCOPES_DEMO !== undefined) {
    if (parsed.data.APP_ENV !== 'dev' && parsed.data.APP_ENV !== 'test') {
      problems.push('HR_SCOPES_DEMO: demo HR scopes are permitted only in dev and test');
    }
  }

  if (problems.length > 0 || !parsed.success || dbUrl === undefined) {
    throw new ConfigError(problems);
  }

  const e = parsed.data;
  return Object.freeze({
    appEnv: e.APP_ENV,
    nodeEnv: e.NODE_ENV,
    server: Object.freeze({
      host: e.HOST,
      port: e.PORT,
      trustProxy: e.TRUST_PROXY,
      bodyLimitBytes: e.BODY_LIMIT_BYTES,
      metricsPort: e.METRICS_PORT,
    }),
    logLevel: e.LOG_LEVEL,
    rateLimit: Object.freeze({
      max: e.RATE_LIMIT_MAX,
      windowMs: e.RATE_LIMIT_WINDOW_MS,
      userMax: e.RATE_LIMIT_USER_MAX,
    }),
    providers: Object.freeze({ hris: e.HRIS_PROVIDER, ai: e.AI_PROVIDER }),
    hrisResilience: Object.freeze({
      timeoutMs: e.HRIS_TIMEOUT_MS,
      readAttempts: e.HRIS_READ_ATTEMPTS,
      retryBaseDelayMs: e.HRIS_RETRY_BASE_DELAY_MS,
      breakerThreshold: e.HRIS_BREAKER_THRESHOLD,
      breakerCooldownMs: e.HRIS_BREAKER_COOLDOWN_MS,
    }),
    dataMode: 'MOCK',
    database: Object.freeze({
      url: dbUrl,
      poolMax: e.DB_POOL_MAX,
      statementTimeoutMs: e.DB_STATEMENT_TIMEOUT_MS,
      ssl: e.DB_SSL,
    }),
    auth: Object.freeze({
      tenantId: e.AUTH_TENANT_ID,
      audience: e.AUTH_AUDIENCE,
      requiredScope: e.AUTH_REQUIRED_SCOPE,
      clockSkewSeconds: e.AUTH_CLOCK_SKEW_SECONDS,
      jwksFile: e.AUTH_JWKS_FILE,
    }),
    leave: Object.freeze({
      businessTimeZone: e.BUSINESS_TIME_ZONE,
      draftTtlMinutes: e.LEAVE_DRAFT_TTL_MINUTES,
      outboxPollMs: e.OUTBOX_POLL_MS,
      approvalUrl: e.HRIS_APPROVAL_URL,
      statusSyncIntervalMs: e.LEAVE_STATUS_SYNC_INTERVAL_MS,
      hrScopesDemo: Object.freeze(
        e.HR_SCOPES_DEMO === undefined ? [] : e.HR_SCOPES_DEMO.split(','),
      ),
    }),
    onboarding: Object.freeze({ reminderIntervalMs: e.ONBOARDING_REMINDER_INTERVAL_MS }),
  });
}
