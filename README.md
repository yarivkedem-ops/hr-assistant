# HR Assistant

An internal operational HR assistant for Microsoft Teams. It handles leave requests, approvals, onboarding checklists, approved-policy Q&A and HR cases, for employees of a **single Microsoft Entra tenant**.

> **DEMO / DEVELOPMENT ONLY.** No HRIS and no AI provider are connected. All employee data is synthetic and marked as mock data. `APP_ENV=prod` is refused at startup, and no production deployment has been approved.

## Status

| Milestone                      | State                                                                                      |
| ------------------------------ | ------------------------------------------------------------------------------------------ |
| M0 Discovery & ADRs            | Approved (ADR-001, ADR-002 accepted)                                                       |
| M1 Project foundation          | Approved (go-ahead for M2)                                                                 |
| M2 Entra identity & RBAC       | Approved (decisions M2-1…9 accepted)                                                       |
| M3 Mock HRIS & canonical model | Approved (decisions M3-1…5 accepted)                                                       |
| M4 Leave MVP (API)             | Approved (decisions M4-1…9 accepted)                                                       |
| M5 Teams UX                    | Approved (decisions M5-1…7 accepted)                                                       |
| M6 Approved HR knowledge       | Approved (decisions M6-1…7 accepted)                                                       |
| M7 Onboarding                  | Approved (decisions M7-1…7 accepted)                                                       |
| M8 Hardening                   | **Delivered, awaiting approval** — see the [readiness report](docs/m8/readiness-report.md) |

## Quick start

See [docs/runbooks/local-development.md](docs/runbooks/local-development.md).

```bash
cp .env.example .env
```

```bash
docker compose --env-file .env -f infra/dev/docker-compose.yml up -d --wait
```

```bash
npm ci && npm run db:migrate && npm run dev
```

## Repository layout (M8)

```
apps/api/src/            Fastify composition root, plugins (correlation, security, errors, access, idempotency), routes
apps/teams-app/          Teams bot core (SDK-agnostic), Adaptive Cards, he/en strings, manifest, emulator
src/config/              Validated config, Secret wrapper, SecretProvider (env / *_FILE)
src/observability/       Structured logger with redaction, correlation context (AsyncLocalStorage)
src/shared/              Problem-details errors, validation, pagination
src/database/            Pool, readiness check, migration runner (@hr/database/migrate)
src/ai-providers/        AIProvider interface, redaction, deterministic MockAIProvider, factory
src/hris/                Canonical model (Zod), HRISProvider + capability matrix, Mock HRIS, factory
src/identity/            Entra v2 token validation, Identity Mapper (oid → employee); synthetic tokens in testing/
src/authorization/       Permission matrix, authorize() (default deny), HRIS-derived Manager relation
src/audit/               Append-only audit model, metadata redaction, PostgreSQL store
src/leave/               Leave rules engine, leave service (draft → confirm → HRIS / HR review), workflow store
src/idempotency/         Idempotency-Key store (reference to the result, never the body)
src/notifications/       Transactional outbox, dispatcher, sinks (log, recording; Teams sink in apps/teams-app)
src/access/              Shared authentication + per-record gate (API and bot use the same path)
src/knowledge/           Approved knowledge: model, SAMPLE corpus, eligibility, search, grounded answers
src/onboarding/          Onboarding: SAMPLE templates, cases and tasks, visibility, reminders/overdue scan
src/agent-orchestrator/  Intent routing over the AI provider, tool allow-list, versioned prompts
database/migrations/     Version-controlled SQL migrations (up + down)
infra/dev/               Local PostgreSQL (Docker Compose) + role provisioning
scripts/                 Build, migration and local dev-token CLIs
tests/unit|integration/  Vitest suites (integration requires PostgreSQL)
tests/contract/          Provider-agnostic HRIS contract suite (run against the mock)
docs/                    ADRs, architecture, runbooks, QA reports, traceability
.github/workflows/ci.yml CI: format, lint, typecheck, build, tests, migrations, audit, gitleaks
```

## Try the Teams experience locally

No Teams tenant is needed: `npm run teams:emulate` plays a personal chat with the bot core (synthetic people, Mock HRIS, Mock AI). Type `menu`, or something like `I want vacation from 2027-01-17 to 2027-01-19`; `/as eitan` switches to the manager, and `/lang he` switches to Hebrew.

## API (M7)

| Endpoint                   | Who                        | Returns                                        |
| -------------------------- | -------------------------- | ---------------------------------------------- |
| `GET /healthz`, `/readyz`  | anyone                     | Liveness / readiness                           |
| `GET /api/v1/system/info`  | anyone                     | Service metadata and the demo-data notice      |
| `GET /api/v1/me`           | any internal tenant member | `oid`, roles, capabilities. No HR data         |
| `GET /api/v1/audit/events` | `Auditor` only             | Audit log, newest first (each read is audited) |

| Leave (M4) | employees, managers, HR | `leave-types`, `me/leave-balances`, `me/leave-requests`, `leave-requests` (draft → `drafts/{id}/confirm`), `leave-requests/{id}`, `…/cancel`, `manager/approvals`, `approvals/{id}/decision`, `hr/leave-exceptions` |

| Knowledge (M6) | any internal tenant member | `GET knowledge/items`, `POST knowledge/answers` (cited answer or refusal + contact HR; SAMPLE content) |

Every write requires an `Idempotency-Key` header. All `/api/v1` routes except `system/info` require an Entra v2 access token from the configured tenant. See the [permission matrix](docs/architecture/permission-matrix.md).

## Key documents

- [Architecture overview](docs/architecture/overview.md) · [Threat model](docs/architecture/threat-model.md) · [ADRs](docs/adr/README.md)
- **[Readiness report (M8)](docs/m8/readiness-report.md)** · [Operations runbook](docs/runbooks/operations.md) · [Security incident runbook](docs/runbooks/security-incident.md)
- [Implementation plan](docs/m0/implementation-plan.md) · [Decisions & blockers](docs/m0/decisions-and-blockers.md)
- [Permission matrix](docs/architecture/permission-matrix.md) · [Knowledge (M6)](docs/architecture/knowledge.md) · [Onboarding (M7)](docs/architecture/onboarding.md) · [HRIS canonical model & mock dataset](docs/architecture/hris-canonical-model.md)
- [Traceability matrix](docs/qa/traceability.md) · [M8 QA report](docs/qa/m8-qa-report.md) · [M7 QA report](docs/qa/m7-qa-report.md) · [M6 QA report](docs/qa/m6-qa-report.md) · [M5 QA report](docs/qa/m5-qa-report.md) · [M4 QA report](docs/qa/m4-qa-report.md) · [M3 QA report](docs/qa/m3-qa-report.md) · [M2 QA report](docs/qa/m2-qa-report.md) · [M1 QA report](docs/qa/m1-qa-report.md) · [M0 QA report](docs/qa/m0-qa-report.md)

## Non-negotiables

- The HRIS is the source of truth. This app stores only workflow state, correlation IDs, queues and audit.
- The LLM never touches the database or executes business actions. Every action is authorized, validated, confirmed by the user, idempotent and audited.
- Eligibility is decided by deterministic rules, and humans make employment decisions.
- No secrets, real employee data or production data in this repository.
