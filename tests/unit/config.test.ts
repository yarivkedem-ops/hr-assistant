import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { ConfigError, EnvSecretProvider, loadConfig, Secret, SecretConfigError } from '@hr/config';
import { baseEnv, FAKE_DB_URL } from '../helpers/test-config';

function problemsOf(env: NodeJS.ProcessEnv): string[] {
  try {
    loadConfig(env);
  } catch (err) {
    if (err instanceof ConfigError) return [...err.problems];
    throw err;
  }
  throw new Error('expected ConfigError');
}

describe('loadConfig', () => {
  it('loads a valid configuration with safe defaults', () => {
    const cfg = loadConfig(baseEnv());
    expect(cfg.appEnv).toBe('test');
    expect(cfg.providers).toEqual({ hris: 'mock', ai: 'mock' });
    expect(cfg.dataMode).toBe('MOCK');
    expect(cfg.server).toMatchObject({ host: '127.0.0.1', port: 3000, trustProxy: false });
    expect(cfg.database.ssl).toBe('disable');
    expect(Object.isFrozen(cfg)).toBe(true);
    expect(Object.isFrozen(cfg.database)).toBe(true);
  });

  it('never serializes or inspects the database secret', () => {
    const cfg = loadConfig(baseEnv());
    expect(JSON.stringify(cfg)).not.toContain('unit-not-a-real-password');
    expect(inspect(cfg, { depth: 10 })).not.toContain('unit-not-a-real-password');
    expect(cfg.database.url.reveal()).toBe(FAKE_DB_URL);
  });

  it.each([
    ['HRIS_PROVIDER', 'workday'],
    ['HRIS_PROVIDER', 'real'],
    ['AI_PROVIDER', 'openai'],
    ['AI_PROVIDER', 'azure-openai'],
  ])('rejects %s=%s — only mock providers are allowed', (name, value) => {
    const problems = problemsOf(baseEnv({ [name]: value }));
    expect(problems.some((p) => p.startsWith(`${name}:`) && p.includes('Only "mock"'))).toBe(true);
  });

  it('requires provider selection explicitly (no silent default)', () => {
    const problems = problemsOf(baseEnv({ HRIS_PROVIDER: undefined, AI_PROVIDER: undefined }));
    expect(problems.filter((p) => /^(HRIS|AI)_PROVIDER:/.test(p))).toHaveLength(2);
  });

  it('refuses APP_ENV=prod (no production without approval)', () => {
    const problems = problemsOf(baseEnv({ APP_ENV: 'prod' }));
    expect(problems.join()).toMatch(/APP_ENV: "prod" is not permitted/);
  });

  it('requires APP_ENV and DATABASE_URL', () => {
    const problems = problemsOf(baseEnv({ APP_ENV: undefined, DATABASE_URL: undefined }));
    expect(problems.some((p) => p.startsWith('APP_ENV:'))).toBe(true);
    expect(problems).toContain('DATABASE_URL: required secret is not set');
  });

  it('rejects a non-postgres DATABASE_URL without echoing it', () => {
    const problems = problemsOf(baseEnv({ DATABASE_URL: 'mysql://u:CHANGE_ME_fake_pw@h/db' }));
    expect(problems).toContain('DATABASE_URL: must be a postgres:// connection string');
    expect(problems.join()).not.toContain('CHANGE_ME_fake_pw');
  });

  it('does not echo invalid values in error messages', () => {
    const err = (() => {
      try {
        loadConfig(
          baseEnv({ PORT: 'not-a-port-xyz', LOG_LEVEL: 'loud-xyz', HRIS_PROVIDER: 'vendor-xyz' }),
        );
      } catch (e) {
        return e as Error;
      }
      return undefined;
    })();
    expect(err).toBeInstanceOf(ConfigError);
    expect(err?.message).not.toContain('xyz');
  });

  it('rejects the insecure "require" TLS mode and accepts verify-full', () => {
    expect(problemsOf(baseEnv({ DB_SSL: 'require' })).some((p) => p.startsWith('DB_SSL:'))).toBe(
      true,
    );
    expect(loadConfig(baseEnv({ DB_SSL: 'verify-full' })).database.ssl).toBe('verify-full');
  });

  it('bounds numeric settings', () => {
    expect(problemsOf(baseEnv({ PORT: '70000' })).some((p) => p.startsWith('PORT:'))).toBe(true);
    expect(
      problemsOf(baseEnv({ BODY_LIMIT_BYTES: '99999999' })).some((p) =>
        p.startsWith('BODY_LIMIT_BYTES:'),
      ),
    ).toBe(true);
  });
});

describe('Secret', () => {
  it('redacts in every textual form', () => {
    const s = new Secret('s3cr3t-value');
    expect(String(s)).toBe('[REDACTED]');
    expect(s.toString()).toBe('[REDACTED]');
    expect(JSON.stringify({ s })).toBe('{"s":"[REDACTED]"}');
    expect(inspect({ s })).not.toContain('s3cr3t');
    expect(s.reveal()).toBe('s3cr3t-value');
  });

  it('rejects empty values', () => {
    expect(() => new Secret('')).toThrow();
  });
});

describe('EnvSecretProvider', () => {
  const files: Record<string, string> = {
    '/run/secrets/db': '  postgres://from-file  \n',
    '/run/secrets/empty': '\n',
  };
  const readFile = (p: string): string => {
    const v = files[p];
    if (v === undefined) throw new Error(`ENOENT ${p}`);
    return v;
  };

  it('reads NAME_FILE (trimmed) in preference to plain env', () => {
    const p = new EnvSecretProvider({ DATABASE_URL_FILE: '/run/secrets/db' }, readFile);
    expect(p.get('DATABASE_URL')?.reveal()).toBe('postgres://from-file');
  });

  it('reads plain env vars and treats empty as unset', () => {
    expect(new EnvSecretProvider({ X: 'v' }).get('X')?.reveal()).toBe('v');
    expect(new EnvSecretProvider({ X: '' }).get('X')).toBeUndefined();
    expect(new EnvSecretProvider({}).get('X')).toBeUndefined();
  });

  it('rejects ambiguous, unreadable or empty secret sources without leaking paths', () => {
    expect(() =>
      new EnvSecretProvider({ X: 'a', X_FILE: '/run/secrets/db' }, readFile).get('X'),
    ).toThrow(SecretConfigError);
    expect(() => new EnvSecretProvider({ X_FILE: '/nope/secret-path' }, readFile).get('X')).toThrow(
      /^Could not read secret file for X$/,
    );
    expect(() =>
      new EnvSecretProvider({ X_FILE: '/run/secrets/empty' }, readFile).get('X'),
    ).toThrow(/empty/);
  });

  it('surfaces secret-file problems through loadConfig', () => {
    expect(() =>
      loadConfig(baseEnv({ DATABASE_URL: undefined, DATABASE_URL_FILE: '/definitely/missing' })),
    ).toThrow(/Could not read secret file for DATABASE_URL/);
  });
});

describe('identity configuration (ADR-007)', () => {
  it('loads tenant, audience, scope and skew with safe defaults', () => {
    const cfg = loadConfig(baseEnv({ AUTH_TENANT_ID: '00000000-0000-4000-8000-00000000A001' }));
    expect(cfg.auth).toEqual({
      tenantId: '00000000-0000-4000-8000-00000000a001',
      audience: 'api://hr-assistant-test',
      requiredScope: 'access_as_user',
      clockSkewSeconds: 120,
      jwksFile: undefined,
    });
    expect(cfg.rateLimit.userMax).toBe(60);
    expect(Object.isFrozen(cfg.auth)).toBe(true);
  });

  it('requires the tenant and audience explicitly (no multi-tenant fallback)', () => {
    const problems = problemsOf(baseEnv({ AUTH_TENANT_ID: undefined, AUTH_AUDIENCE: undefined }));
    expect(problems.filter((p) => /^AUTH_(TENANT_ID|AUDIENCE):/.test(p))).toHaveLength(2);
  });

  it.each([
    ['AUTH_TENANT_ID', 'common'],
    ['AUTH_TENANT_ID', 'organizations'],
    ['AUTH_TENANT_ID', 'contoso.onmicrosoft.com'],
    ['AUTH_AUDIENCE', 'https://evil.example/api'],
    ['AUTH_AUDIENCE', 'api://'],
    ['AUTH_REQUIRED_SCOPE', 'a b'],
    ['AUTH_CLOCK_SKEW_SECONDS', '301'],
    ['AUTH_CLOCK_SKEW_SECONDS', '-1'],
    ['RATE_LIMIT_USER_MAX', '0'],
  ])('rejects %s=%s', (name, value) => {
    const problems = problemsOf(baseEnv({ [name]: value }));
    expect(problems.some((p) => p.startsWith(`${name}:`))).toBe(true);
    expect(problems.join(' ')).not.toContain(value === 'api://' ? 'api:///' : value);
  });

  it('accepts a client-ID (GUID) audience', () => {
    const cfg = loadConfig(baseEnv({ AUTH_AUDIENCE: '0f0f0f0f-1111-4222-8333-444444444444' }));
    expect(cfg.auth.audience).toBe('0f0f0f0f-1111-4222-8333-444444444444');
  });

  it('accepts a local JWKS file only in dev and test', () => {
    for (const env of ['dev', 'test']) {
      expect(
        loadConfig(baseEnv({ APP_ENV: env, AUTH_JWKS_FILE: '.local/dev-jwks.json' })).auth.jwksFile,
      ).toBe('.local/dev-jwks.json');
    }
    const problems = problemsOf(
      baseEnv({ APP_ENV: 'prod', AUTH_JWKS_FILE: '.local/dev-jwks.json' }),
    );
    expect(problems.some((p) => p.startsWith('AUTH_JWKS_FILE:'))).toBe(true);
  });
});

describe('leave workflow configuration (M4)', () => {
  it('has safe defaults', () => {
    expect(loadConfig(baseEnv()).leave).toEqual({
      businessTimeZone: 'Asia/Jerusalem',
      draftTtlMinutes: 30,
      outboxPollMs: 5_000,
      hrScopesDemo: [],
      statusSyncIntervalMs: 300_000,
    });
  });

  it.each([
    ['BUSINESS_TIME_ZONE', 'Mars/Olympus'],
    ['LEAVE_DRAFT_TTL_MINUTES', '0'],
    ['OUTBOX_POLL_MS', '10'],
    ['LEAVE_STATUS_SYNC_INTERVAL_MS', '1000'],
    ['HR_SCOPES_DEMO', 'Dept Ops'],
    ['HRIS_APPROVAL_URL', 'http://talexio.example.test/approvals'],
    ['HRIS_APPROVAL_URL', 'javascript:alert(1)'],
  ])('rejects %s=%s', (name, value) => {
    expect(problemsOf(baseEnv({ [name]: value })).some((p) => p.startsWith(`${name}:`))).toBe(true);
  });

  it('accepts an https approval address for ADR-012 case 2', () => {
    expect(
      loadConfig(baseEnv({ HRIS_APPROVAL_URL: 'https://talexio.example.test/approvals' })).leave
        .approvalUrl,
    ).toBe('https://talexio.example.test/approvals');
  });

  it('accepts demo HR scopes only in dev and test', () => {
    expect(loadConfig(baseEnv({ HR_SCOPES_DEMO: 'dept-ops,dept-fin' })).leave.hrScopesDemo).toEqual(
      ['dept-ops', 'dept-fin'],
    );
    expect(
      problemsOf(baseEnv({ APP_ENV: 'prod', HR_SCOPES_DEMO: 'dept-ops' })).some((p) =>
        p.startsWith('HR_SCOPES_DEMO:'),
      ),
    ).toBe(true);
  });
});

describe('HRIS resilience configuration (R6)', () => {
  it('has bounded defaults', () => {
    expect(loadConfig(baseEnv()).hrisResilience).toEqual({
      timeoutMs: 5_000,
      readAttempts: 2,
      retryBaseDelayMs: 200,
      breakerThreshold: 5,
      breakerCooldownMs: 30_000,
    });
  });

  it.each([
    ['HRIS_TIMEOUT_MS', '50'],
    ['HRIS_TIMEOUT_MS', '120000'],
    ['HRIS_READ_ATTEMPTS', '0'],
    ['HRIS_READ_ATTEMPTS', '6'],
    ['HRIS_RETRY_BASE_DELAY_MS', '-1'],
    ['HRIS_BREAKER_THRESHOLD', '0'],
    ['HRIS_BREAKER_COOLDOWN_MS', '500'],
  ])('rejects %s=%s', (name, value) => {
    expect(problemsOf(baseEnv({ [name]: value })).some((p) => p.startsWith(`${name}:`))).toBe(true);
  });
});

describe('metrics configuration', () => {
  it('is off by default, and its port must differ from the API port', () => {
    expect(loadConfig(baseEnv()).server.metricsPort).toBeUndefined();
    expect(loadConfig(baseEnv({ METRICS_PORT: '9464' })).server.metricsPort).toBe(9464);
    expect(
      problemsOf(baseEnv({ PORT: '3000', METRICS_PORT: '3000' })).some((p) =>
        p.startsWith('METRICS_PORT:'),
      ),
    ).toBe(true);
  });
});
