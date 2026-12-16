# ADR-0002: Workflow persistence

- Status: Proposed
- Date: 2026-12-16
- Approver: —

## Context
PRD v1.1 addendum: the HRIS is the source of truth, and the local store keeps only workflow state, external IDs, correlation IDs, queues, reminders and audit. Guide §11 requires migrations with rollback.

## Decision (proposed)
**PostgreSQL** (Docker for dev/test, a managed Postgres or Azure SQL equivalent later, per ADR-003). SQL migrations have explicit `up`/`down` files, run through a migration tool chosen in M1 (candidates: Kysely migrator, node-pg-migrate).

Tables are limited to: `workflow_instance`, `workflow_step`, `idempotency_key`, `outbox` (notifications/integration queue), `audit_event` (append-only) and `external_ref` (internal ID ↔ ExternalSystemId/ExternalRecordId).

**Not stored:** employee profile, balances, manager hierarchy. They are read live through `IHRISProvider`, with at most a short-lived in-memory cache.

The Mock HRIS keeps its *own* synthetic state, separate from the workflow store. That reproduces the future real boundary.

## Alternatives
- Dataverse: viable if licensed. It ties dev/test to a tenant, which is unavailable now.
- SharePoint Lists: weak for transactions, idempotency and audit integrity.
- SQLite: fine for unit tests, not for concurrency or locking.

## Consequences
Hosting must provide Postgres (or another approved RDBMS). The persistence layer sits behind repository interfaces, so swapping engines is localized.
