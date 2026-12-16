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

## 4. Call authenticated endpoints with synthetic tokens

No real tenant is connected. Locally, the API verifies synthetic tokens against a key set you generate. The private key stays in the git-ignored `.local/` folder.

```bash
npm run dev:token -- init
```

Keep `AUTH_JWKS_FILE=.local/dev-jwks.json` in `.env` (it is refused unless `APP_ENV` is `dev` or `test`), then restart the API.

```bash
TOKEN=$(npm run -s dev:token -- mint) && curl -s -H "Authorization: Bearer $TOKEN" http://127.0.0.1:3000/api/v1/me
```

Options for `mint`: `--role HR|HRAdmin|ITAdmin|Auditor` (repeatable), `--oid <guid>`, `--guest`. The default oid is the Mock HRIS employee E-1011. Other fictional people in the [mock dataset](../architecture/hris-canonical-model.md#3-mock-dataset):

| Who                                  | `--oid`                                                  |
| ------------------------------------ | -------------------------------------------------------- |
| E-1002, head of Operations (Manager) | `77777777-7777-4777-8777-777777777777`                   |
| E-1031, HR business partner          | `22222222-2222-4222-8222-222222222222` (add `--role HR`) |
| E-1052, terminated (refused)         | `88888888-8888-4888-8888-888888888888`                   | For example, an Auditor reading the audit log: |

```bash
TOKEN=$(npm run -s dev:token -- mint --role Auditor) && curl -s -H "Authorization: Bearer $TOKEN" http://127.0.0.1:3000/api/v1/audit/events
```

Never use `AUTH_JWKS_FILE` outside your machine, and never commit `.local/`.

## 5. Try the leave flow (M4)

Every write needs a fresh `Idempotency-Key`. Run these one after another in the same shell:

```bash
NOA=$(npm run -s dev:token -- mint) && EITAN=$(npm run -s dev:token -- mint --oid 77777777-7777-4777-8777-777777777777)
```

```bash
DRAFT=$(curl -s -X POST http://127.0.0.1:3000/api/v1/leave-requests -H "Authorization: Bearer $NOA" -H "Idempotency-Key: $(uuidgen)" -H 'content-type: application/json' -d '{"leaveTypeId":"vacation","startDate":"2027-01-17","endDate":"2027-01-19"}' | python3 -c 'import sys,json; print(json.load(sys.stdin)["draft"]["draftId"])')
```

```bash
curl -s -X POST http://127.0.0.1:3000/api/v1/leave-requests/drafts/$DRAFT/confirm -H "Authorization: Bearer $NOA" -H "Idempotency-Key: $(uuidgen)" -H 'content-type: application/json' -d '{}'
```

```bash
curl -s http://127.0.0.1:3000/api/v1/manager/approvals -H "Authorization: Bearer $EITAN"
```

Then approve it with `POST /api/v1/approvals/<leaveRequestId>/decision` and the body `{"decision":"approve"}`. Notifications appear in the API log as `notification (log sink)`. To try the HR exception queue, set `HR_SCOPES_DEMO=dept-ops` in `.env`, file a request longer than the balance, and mint the HR token with `--oid 22222222-2222-4222-8222-222222222222 --role HR`.

## 6. Try onboarding (M7)

Set `HR_SCOPES_DEMO=dept-ops` in `.env` and restart the API. Then open a case as HR (Maya) for the shift supervisor E-1015, with a start date close to today so that some tasks are due or overdue:

```bash
HR=$(npm run -s dev:token -- mint --oid 22222222-2222-4222-8222-222222222222 --role HR) && curl -s -X POST http://127.0.0.1:3000/api/v1/onboarding/cases -H "Authorization: Bearer $HR" -H "Idempotency-Key: $(uuidgen)" -H 'content-type: application/json' -d '{"employeeId":"E-1015","startDate":"2026-12-20"}'
```

`GET /api/v1/onboarding/cases` is the HR dashboard. The new hire's view is `GET /api/v1/me/onboarding` with `--oid a0000000-0000-4000-8000-000000001015`. Reminders run every `ONBOARDING_REMINDER_INTERVAL_MS` and appear in the log as `notification (log sink)`. In the Teams emulator, `/as lior` then "show my onboarding tasks".

## 7. Try the Teams experience (M5)

No Teams tenant is needed. The emulator plays a personal chat with the bot core in the terminal (synthetic people, Mock HRIS, Mock AI, in-memory stores):

```bash
npm run teams:emulate
```

Type `menu`, or a sentence such as `I want vacation from 2027-01-17 to 2027-01-19`. `/click <n> field=value …` clicks button _n_ of the last card with input values. Other commands: `/as eitan` (manager), `/as maya` (HR, demo scope dept-ops), `/lang he`, `/group` (shows the group-chat refusal), `/notify` (delivers pending notifications), `/quit`.

To render the Teams app manifest for sideloading (only once real IDs exist, blocker B4), set `TEAMS_APP_ID`, `BOT_ID`, `AAD_APP_CLIENT_ID`, `API_DOMAIN` and the `DEVELOPER_*` values, then run `npm run teams:manifest`. It writes `dist/teams-app/`.

The Mock HRIS lives in memory and resets when the API restarts. Drafts and outbox rows in PostgreSQL remain.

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
| `npm run dev:token`        | Local synthetic tokens (`init`, `mint`)                                     |
| `npm run teams:emulate`    | Teams chat emulator in the terminal (synthetic data)                        |
| `npm run teams:manifest`   | Render the Teams manifest to `dist/teams-app/` from real IDs                |
| `npm run load:smoke`       | Load smoke test against a running API (see the operations runbook)          |

## Adding a migration

1. Create `database/migrations/<YYYYMMDDHHMMSSmmm>_<name>.sql` (17-digit UTC timestamp).
2. Write both `-- Up Migration` and `-- Down Migration` sections. The down section must fully reverse the up section.
3. Grant `hr_app` only the privileges it needs, per table. Audit tables get `INSERT` and `SELECT` only.
4. Never store HRIS-owned data (ADR-002).
5. Never roll back `20261216130000000_m2-audit-event` (or `…140000000_m4-leave-workflow`) outside local development: their down migrations drop audit history and workflow state.
6. Run `npm run db:migrate && npm run db:rollback && npm run db:migrate && npm run test:integration`.

## Secret scanning locally (optional)

```bash
go install github.com/zricethezav/gitleaks/v8@v8.30.1
```

```bash
~/go/bin/gitleaks git . --config .gitleaks.toml --redact
```

`gitleaks dir .` also scans your untracked `.env`, so expect it to report the local credentials there. That is expected, and `.env` is never committed.
