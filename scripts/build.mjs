// Bundles the API with esbuild (resolves tsconfig "paths"); type safety comes from `npm run typecheck`.
import { build } from 'esbuild';
import { rm } from 'node:fs/promises';

await rm('dist', { recursive: true, force: true });
await build({
  // The migration CLI is bundled too, so the production image runs it without tsx. Its
  // path keeps `database/migrations` two levels up, as in the source tree.
  entryPoints: {
    'api/server': 'apps/api/src/server.ts',
    'scripts/db-migrate': 'scripts/db-migrate.ts',
  },
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  packages: 'external',
  sourcemap: true,
  tsconfig: 'tsconfig.json',
  logLevel: 'info',
});
