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
  };
  readonly logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';
  readonly rateLimit: { readonly max: number; readonly windowMs: number };
  readonly providers: { readonly hris: 'mock'; readonly ai: 'mock' };
  /** Always true in M1–M8: every HR record is synthetic and must be visibly marked. */
  readonly dataMode: 'MOCK';
  readonly database: {
    readonly url: Secret;
    readonly poolMax: number;
    readonly statementTimeoutMs: number;
    readonly ssl: 'disable' | 'verify-full';
  };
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
    }),
    logLevel: e.LOG_LEVEL,
    rateLimit: Object.freeze({ max: e.RATE_LIMIT_MAX, windowMs: e.RATE_LIMIT_WINDOW_MS }),
    providers: Object.freeze({ hris: e.HRIS_PROVIDER, ai: e.AI_PROVIDER }),
    dataMode: 'MOCK',
    database: Object.freeze({
      url: dbUrl,
      poolMax: e.DB_POOL_MAX,
      statementTimeoutMs: e.DB_STATEMENT_TIMEOUT_MS,
      ssl: e.DB_SSL,
    }),
  });
}
