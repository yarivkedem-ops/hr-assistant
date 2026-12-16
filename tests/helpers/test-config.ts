import { loadConfig, type AppConfig } from '@hr/config';

/** Synthetic, non-functional credentials — used only by unit tests that never connect. */
export const FAKE_DB_URL = 'postgres://unit_user:unit-not-a-real-password@127.0.0.1:1/unit_db';

export function baseEnv(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    APP_ENV: 'test',
    NODE_ENV: 'test',
    HRIS_PROVIDER: 'mock',
    AI_PROVIDER: 'mock',
    LOG_LEVEL: 'silent',
    DATABASE_URL: FAKE_DB_URL,
    ...overrides,
  };
}

export function testConfig(overrides: Record<string, string | undefined> = {}): AppConfig {
  return loadConfig(baseEnv(overrides));
}
