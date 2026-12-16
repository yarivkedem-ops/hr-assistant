# ADR-0009: Audit, correlation, idempotency

- Status: Proposed
- Date: 2026-12-16
- Approver: —

## Decision (proposed)

- **Correlation ID:** accepted from the `x-correlation-id` header or generated, then propagated to logs, adapter calls and audit.
- **Audit event fields:** `actor_id`, `action`, `entity_type`, `entity_id`, `timestamp (UTC)`, `correlation_id`, `result`, `metadata_redacted`. The table is append-only: the app role has INSERT and SELECT only, with no UPDATE or DELETE.
- **Idempotency:** every creating call requires an `Idempotency-Key`. The key, request hash and stored response are kept, so a retry returns the original result and a key reused with a different body gets 409.
- **Logging:** structured JSON logs. Comments, free-text messages, names and tokens are never logged.
- **Retention:** not set. It needs DPO/Legal input.

## Implementation (M2, 2026-12-16) — audit part

Implemented in `src/audit` and migration `20261216130000000_m2-audit-event.sql`. Idempotency is implemented in M4. The status stays **Proposed** until Security/DPO approve; retention is still open (B9).

- Table `hr.audit_event` with the fields above, plus `actor_type` and a sequence column for stable ordering. CHECK constraints refuse free text in `action`, `entity_type` and `entity_id`, require a GUID-shaped `actor_id`, and limit `metadata_redacted` to a JSON object of at most 2 KB.
- Append-only: `hr_app` holds INSERT and SELECT only, and triggers refuse UPDATE, DELETE and TRUNCATE for every role, including the owner. An owner could still remove the triggers with DDL, so shipping events to an external immutable store remains an M8 item.
- Metadata is allow-listed by key, and any value that is not code-like is replaced with `[REDACTED]` before storage.
- Rolling back the migration drops the audit history. The runbook forbids rolling it back outside local development.
