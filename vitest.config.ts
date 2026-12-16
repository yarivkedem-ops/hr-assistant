import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const r = (p: string): string => fileURLToPath(new URL(p, import.meta.url));

// Keep in sync with tsconfig.json "paths".
const aliasMap: Record<string, string> = {
  '@hr/config': './src/config/index.ts',
  '@hr/observability': './src/observability/index.ts',
  '@hr/shared': './src/shared/index.ts',
  '@hr/database': './src/database/index.ts',
  '@hr/database/migrate': './src/database/migrate.ts',
  '@hr/ai-providers': './src/ai-providers/index.ts',
  '@hr/hris': './src/hris/index.ts',
  '@hr/identity': './src/identity/index.ts',
  '@hr/identity/testing': './src/identity/testing/synthetic-tokens.ts',
  '@hr/authorization': './src/authorization/index.ts',
  '@hr/audit': './src/audit/index.ts',
  '@hr/leave': './src/leave/index.ts',
  '@hr/idempotency': './src/idempotency/index.ts',
  '@hr/notifications': './src/notifications/index.ts',
  '@hr/access': './src/access/index.ts',
  '@hr/knowledge': './src/knowledge/index.ts',
  '@hr/onboarding': './src/onboarding/index.ts',
  '@hr/orchestrator': './src/agent-orchestrator/index.ts',
  '@hr/teams-app': './apps/teams-app/src/index.ts',
};
// Exact-match aliases: a plain string key would also prefix-match '@hr/database/migrate'.
const alias = Object.entries(aliasMap).map(([key, path]) => ({
  find: new RegExp(`^${key.replaceAll('/', '\\/')}$`),
  replacement: r(path),
}));

export default defineConfig({
  resolve: { alias },
  test: {
    coverage: {
      provider: 'v8',
      include: ['apps/**/src/**/*.ts', 'src/**/*.ts'],
      // migrate.ts is exercised by the integration suite, not the unit suite.
      exclude: [
        '**/index.ts',
        'apps/api/src/server.ts',
        'src/database/migrate.ts',
        // Test-only token minting; exercised by every auth test but not product code.
        'src/identity/testing/**',
        // PostgreSQL adapters are exercised by the integration suite against a real database.
        'src/**/postgres-*.ts',
      ],
      thresholds: { statements: 90, branches: 75, functions: 85, lines: 90 },
    },
    projects: [
      {
        resolve: { alias },
        test: {
          name: 'unit',
          // Contract suites run against in-process providers (the mock): no database needed.
          include: ['tests/unit/**/*.test.ts', 'tests/contract/**/*.test.ts'],
          environment: 'node',
        },
      },
      {
        resolve: { alias },
        test: {
          name: 'integration',
          include: ['tests/integration/**/*.test.ts'],
          environment: 'node',
          fileParallelism: false,
          testTimeout: 20_000,
          hookTimeout: 20_000,
        },
      },
    ],
  },
});
