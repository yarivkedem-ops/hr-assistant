# Runbook — Local Development

Synthetic data only. Never point a local build at a shared or production database.

## Prerequisites

- Node.js 22 (`.nvmrc`), npm 10
- PostgreSQL 16: either Docker (recommended) or a local server

## 1. Configure

```bash
cp .env.example .env
```

Replace every `CHANGE_ME_*` value with a locally generated password, for example from `openssl rand -hex 16`. `.env` is git-ignored. Secrets can also be supplied as files with `NAME_FILE=/path/to/secret`.

## 2. Start PostgreSQL

With Docker, the init script creates the `hr_app` runtime role and the test database:

```bash
docker compose --env-file .env -f infra/dev/docker-compose.yml up -d --wait
```

Without Docker, create the roles `hr_migrator` (database owner) and `hr_app` (login, CONNECT only) and the databases `hr_assistant_dev` and `hr_assistant_test`. `infra/dev/postgres-init/01-roles.sh` lists the exact statements.

## 3. Install, migrate, run

```bash
npm ci
```

```bash
npm run db:migrate
```

```bash
npm run dev
```

The dev server listens on `http://127.0.0.1:3000`. Check it with `GET /healthz`, `GET /readyz` and `GET /api/v1/system/info`.

## Commands

| Command                    | Purpose                                                                     |
| -------------------------- | --------------------------------------------------------------------------- |
| `npm run ci`               | Everything CI runs except the secret scan and audit                         |
| `npm test`                 | Unit tests (no database)                                                    |
| `npm run test:coverage`    | Unit tests with coverage thresholds                                         |
| `npm run test:integration` | PostgreSQL tests (needs `TEST_DATABASE_URL`, `TEST_MIGRATION_DATABASE_URL`) |
| `npm run db:migrate`       | Apply pending migrations (uses `MIGRATION_DATABASE_URL`)                    |
| `npm run db:rollback`      | Roll back the last migration (`-- N` for N)                                 |
| `npm run db:status`        | Applied / pending migrations                                                |
| `npm run build`            | Bundle the API to `dist/`                                                   |

## Adding a migration

1. Create `database/migrations/<YYYYMMDDHHMMSSmmm>_<name>.sql` (17-digit UTC timestamp).
2. Write both `-- Up Migration` and `-- Down Migration` sections. The down section must fully reverse the up section.
3. Grant `hr_app` only the privileges it needs, per table. Audit tables get `INSERT` and `SELECT` only.
4. Never store HRIS-owned data (ADR-002).
5. Run `npm run db:migrate && npm run db:rollback && npm run db:migrate && npm run test:integration`.

## Secret scanning locally (optional)

```bash
go install github.com/zricethezav/gitleaks/v8@v8.30.1
```

```bash
~/go/bin/gitleaks git . --config .gitleaks.toml --redact
```

`gitleaks dir .` also scans your untracked `.env`, so expect it to report the local credentials there. That is expected, and `.env` is never committed.
