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
});

export type EnvInput = z.input<typeof envSchema>;
