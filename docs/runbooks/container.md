# Container image

The API ships as one image, built from the [`Dockerfile`](../../Dockerfile). It works on any container host, so it does not decide ADR-003 (hosting, blocker B3). **Synthetic data only** until the production gates in the [readiness report](../m8/readiness-report.md) are met.

## What is in the image

| Property     | Value                                                                                                     |
| ------------ | --------------------------------------------------------------------------------------------------------- |
| Base         | `node:22-bookworm-slim`, pinned by digest (update it deliberately, then rebuild)                          |
| Contents     | `dist/` (bundled API and migration CLI), production `node_modules`, `database/migrations`, `package.json` |
| Not included | Sources, tests, dev dependencies (tsx, vitest, esbuild), `.env`, `.local`, git history                    |
| User         | `node` (uid 1000). App files belong to root and are not writable by it                                    |
| Listens on   | `0.0.0.0:3000` (`PORT` to change)                                                                         |
| Health       | Docker `HEALTHCHECK` on `/healthz`; use `/readyz` for the load balancer (database reachable and migrated) |
| Size         | About 380 MB                                                                                              |

CI builds the image on every pull request and checks the points above (non-root, read-only app files, no dev tools or sources). It then starts PostgreSQL, runs the migrations and the API with the compose profile below, and checks `/readyz`, `/healthz`, the health status and that an unauthenticated call is refused.

## Build

```bash
docker build -t hr-assistant:<version> .
```

Behind a TLS-inspecting proxy, give its CA as a build secret. It is used only by `npm ci` and is not stored in any layer:

```bash
docker build --secret id=npm_ca,src=/path/to/proxy-ca.pem -t hr-assistant:<version> .
```

## Run

1. **Migrations first**, as a one-shot container with the schema-owner role. The API never runs DDL.

   ```bash
   docker run --rm -e MIGRATION_DATABASE_URL_FILE=/run/secrets/migration_db_url \
     -v <secret file>:/run/secrets/migration_db_url:ro hr-assistant:<version> \
     node dist/scripts/db-migrate.js up
   ```

2. **The API**, with the runtime role, a read-only root filesystem and no capabilities:

   ```bash
   docker run -d --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges \
     --env-file api.env -v <secret file>:/run/secrets/db_url:ro -p 3000:3000 hr-assistant:<version>
   ```

   `api.env` holds the non-secret settings from [`.env.example`](../../.env.example). Secrets are files (`DATABASE_URL_FILE=/run/secrets/db_url`), never environment values, as in ADR-010.

`node dist/scripts/db-migrate.js status` lists applied and pending migrations; `down` rolls back the last one.

## Local stack with compose

```bash
docker compose --env-file .env -f infra/dev/docker-compose.yml --profile app up -d --build
```

It starts PostgreSQL (loopback port only), runs the migrations once, and then starts the API on `127.0.0.1:${API_PORT:-3000}`, read-only, non-root and without capabilities. It uses the local signing keys from `npm run dev:token -- init` and mock providers. Without `--profile app`, only PostgreSQL starts, as before.
