# HR Assistant

An internal operational HR assistant for Microsoft Teams. It handles leave requests, approvals, onboarding checklists, approved-policy Q&A and HR cases, for employees of a **single Microsoft Entra tenant**.

> **DEMO / DEVELOPMENT ONLY.** No HRIS and no AI provider are connected. All employee data is synthetic and marked as mock data. `APP_ENV=prod` is refused at startup, and no production deployment has been approved.

## Status

| Milestone                     | State                                |
| ----------------------------- | ------------------------------------ |
| M0 Discovery & ADRs           | Approved (ADR-001, ADR-002 accepted) |
| M1 Project foundation         | **Delivered, awaiting approval**     |
| M2 Entra identity & RBAC … M8 | Not started                          |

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

## Repository layout (M1)

```
apps/api/src/            Fastify composition root, plugins (correlation, security, errors), routes
src/config/              Validated config, Secret wrapper, SecretProvider (env / *_FILE)
src/observability/       Structured logger with redaction, correlation context (AsyncLocalStorage)
src/shared/              Problem-details errors, validation, pagination
src/database/            Pool, readiness check, migration runner (@hr/database/migrate)
src/ai-providers/        AIProvider interface, redaction, deterministic MockAIProvider, factory
src/hris/                HRISProvider contract skeleton + capability matrix (mock lands in M3)
database/migrations/     Version-controlled SQL migrations (up + down)
infra/dev/               Local PostgreSQL (Docker Compose) + role provisioning
scripts/                 Build and migration CLIs
tests/unit|integration/  Vitest suites (integration requires PostgreSQL)
docs/                    ADRs, architecture, runbooks, QA reports, traceability
.github/workflows/ci.yml CI: format, lint, typecheck, build, tests, migrations, audit, gitleaks
```

Folders for later milestones (`apps/teams-app`, `src/identity`, `src/authorization`, `src/workflows`, …) are created when they are implemented.

## Key documents

- [Architecture overview](docs/architecture/overview.md) · [Threat model](docs/architecture/threat-model.md) · [ADRs](docs/adr/README.md)
- [Implementation plan](docs/m0/implementation-plan.md) · [Decisions & blockers](docs/m0/decisions-and-blockers.md)
- [Traceability matrix](docs/qa/traceability.md) · [M1 QA report](docs/qa/m1-qa-report.md) · [M0 QA report](docs/qa/m0-qa-report.md)

## Non-negotiables

- The HRIS is the source of truth. This app stores only workflow state, correlation IDs, queues and audit.
- The LLM never touches the database or executes business actions. Every action is authorized, validated, confirmed by the user, idempotent and audited.
- Eligibility is decided by deterministic rules, and humans make employment decisions.
- No secrets, real employee data or production data in this repository.
