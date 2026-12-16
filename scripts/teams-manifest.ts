/**
 * Renders the Teams app manifest (apps/teams-app/manifest) with real identifiers into
 * dist/teams-app/. It never invents IDs: every placeholder must come from the environment
 * and is validated. Zip the output folder to sideload or to publish to the org catalog
 * (blocker B4: Teams admin).
 *
 *   TEAMS_APP_ID=… BOT_ID=… AAD_APP_CLIENT_ID=… API_DOMAIN=… DEVELOPER_NAME=… \
 *   DEVELOPER_WEBSITE_URL=https://… DEVELOPER_PRIVACY_URL=https://… DEVELOPER_TERMS_URL=https://… \
 *   npm run teams:manifest
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { renderManifest } from '../apps/teams-app/src/manifest';

const SRC = 'apps/teams-app/manifest';
const OUT = 'dist/teams-app';

try {
  const rendered = renderManifest(
    readFileSync(`${SRC}/manifest.template.json`, 'utf8'),
    process.env,
  );
  mkdirSync(OUT, { recursive: true });
  writeFileSync(`${OUT}/manifest.json`, rendered);
  for (const f of ['he-il.json', 'color.png', 'outline.png'])
    copyFileSync(`${SRC}/${f}`, `${OUT}/${f}`);
  process.stdout.write(
    `Wrote ${OUT}/ (manifest.json, he-il.json, icons). Zip its contents to upload.\n`,
  );
} catch (err) {
  process.stderr.write(`${err instanceof Error ? err.message : 'failed'}\n`);
  process.exit(1);
}
