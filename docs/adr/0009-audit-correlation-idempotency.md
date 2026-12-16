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

## Implementation (M4, 2026-12-16) — idempotency

Implemented in `src/idempotency`, `apps/api/src/plugins/idempotency.ts` and migration `20261216140000000_m4-leave-workflow.sql`. Decisions M4-5 and M4-8 apply.

- Every write endpoint requires an `Idempotency-Key` header (8–128 characters from `[A-Za-z0-9_.:-]`); without it the response is 400 `idempotency_key_required`. Keys are scoped per caller (`oid`).
- `hr.idempotency_key` stores the operation, a SHA-256 hash of the canonical input, and a **reference** to the result (type, id, status). It never stores a response body, so no HRIS data is copied.
- A retry with the same key and body returns the resource's current state, with `Idempotent-Replayed: true`. The same key with a different body gets 409 `idempotency_key_reused`. A concurrent duplicate gets 409 `request_in_progress`. A key left in progress for more than 2 minutes (after a crash) can be retaken.
- A failed write releases its key. Underneath, operations are idempotent by state (a draft is confirmed once) and by **derived HRIS keys** (a draft's HRIS key comes from its ID, and a decision's or cancellation's from the caller plus the client key), so a retry never creates a duplicate.
