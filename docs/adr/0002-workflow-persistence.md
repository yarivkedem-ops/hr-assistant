# ADR-0002: Workflow persistence

- Status: **Accepted**
- Date: 2026-12-16
- Approver: Product owner (approved 2026-12-16, decision D2)

## Context

PRD v1.1 addendum: the HRIS is the source of truth, and the local store keeps only workflow state, external IDs, correlation IDs, queues, reminders and audit. Guide §11 requires migrations with rollback.

## Decision (proposed)

**PostgreSQL** (Docker for dev/test, a managed Postgres or Azure SQL equivalent later, per ADR-003). SQL migrations have explicit `up`/`down` files, run through a migration tool chosen in M1 (candidates: Kysely migrator, node-pg-migrate).

Tables are limited to: `workflow_instance`, `workflow_step`, `idempotency_key`, `outbox` (notifications/integration queue), `audit_event` (append-only) and `external_ref` (internal ID ↔ ExternalSystemId/ExternalRecordId).

**Not stored:** employee profile, balances, manager hierarchy. They are read live through `IHRISProvider`, with at most a short-lived in-memory cache.

The Mock HRIS keeps its _own_ synthetic state, separate from the workflow store. That reproduces the future real boundary.

## Alternatives

- Dataverse: viable if licensed. It ties dev/test to a tenant, which is unavailable now.
- SharePoint Lists: weak for transactions, idempotency and audit integrity.
- SQLite: fine for unit tests, not for concurrency or locking.

## Consequences

Hosting must provide Postgres (or another approved RDBMS). The persistence layer sits behind repository interfaces, so swapping engines is localized.

## Implementation notes (M1)

- **Migration tool:** node-pg-migrate 9 with plain SQL files in `database/migrations/`. Each file has `-- Up Migration` and `-- Down Migration` sections, and runs in a single transaction under an advisory lock. Bookkeeping is kept in `hr_meta.pgmigrations`, separate from the `hr` schema.
- **Two roles:**
  - `hr_migrator` owns the schema and runs DDL, through `MIGRATION_DATABASE_URL` only.
  - `hr_app` is the runtime role, with **no DDL** and explicit per-table grants written in each migration. Roles are provisioned outside migrations (`infra/dev/postgres-init`, CI step, or the platform later).
- **Data-environment marker:** `hr.data_environment` is a single row constrained to `MOCK` by a CHECK. The API is not ready (`/readyz` returns 503) unless the marker matches its configured data mode, so a mock build cannot run against a non-mock database.
