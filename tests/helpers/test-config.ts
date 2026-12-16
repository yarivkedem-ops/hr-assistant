import { loadConfig, type AppConfig } from '@hr/config';

/** Synthetic, non-functional credentials — used only by unit tests that never connect. */
export const FAKE_DB_URL = 'postgres://unit_user:unit-not-a-real-password@127.0.0.1:1/unit_db';

/** Synthetic identifiers (not a real tenant or app registration). */
export const TEST_TENANT_ID = '00000000-0000-4000-8000-00000000a001';
export const TEST_AUDIENCE = 'api://hr-assistant-test';

export function baseEnv(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    APP_ENV: 'test',
    NODE_ENV: 'test',
    HRIS_PROVIDER: 'mock',
    AI_PROVIDER: 'mock',
    LOG_LEVEL: 'silent',
    DATABASE_URL: FAKE_DB_URL,
    AUTH_TENANT_ID: TEST_TENANT_ID,
    AUTH_AUDIENCE: TEST_AUDIENCE,
    ...overrides,
  };
}

export function testConfig(overrides: Record<string, string | undefined> = {}): AppConfig {
  return loadConfig(baseEnv(overrides));
}
