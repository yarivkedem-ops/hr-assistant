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
