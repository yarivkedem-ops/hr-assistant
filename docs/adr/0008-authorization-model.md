# ADR-0008: Authorization model

- Status: Proposed
- Date: 2026-12-16
- Approver: —

## Decision (proposed)

- Roles: `Employee`, `Manager`, `HR`, `HRAdmin`, `ITAdmin`, `Auditor`. Roles are sourced from Entra app roles or approved groups, never from chat content or model output.
- **Manager is derived, not assigned.** A user is a manager _of a specific employee_ only if the HRIS (Mock HRIS for now) reports that relation. Scope is checked per record.
- A central policy function `authorize(actor, action, resource)` is called by **every endpoint and every agent tool**. Default is deny.
- `ITAdmin` has **no HR content access** by default.
- `Auditor` has read-only access to the audit log.
- `HR` sees records only within explicitly granted scopes (for example sensitivity level or department).
- A denial returns 403 (or 404 where an existence leak matters, decided per endpoint). It is audited and changes no data.
- A permission matrix lives in `docs/architecture/permission-matrix.md`, delivered in M2, with negative tests for each row.

## Implementation (M2, 2026-12-16)

Implemented in `src/authorization` (pure decision functions, no persistence or HTTP). The matrix is in [permission-matrix.md](../architecture/permission-matrix.md). The status stays **Proposed** until HR/Security approve decisions M2-1, M2-4 and M2-5.

- `authorize(actor, action, resource, { relationships })` returns allow (with the grant used) or deny (with a reason code). Default deny; unknown actions are denied; any error while evaluating a relation denies.
- Relations: `any`, `self`, `directReport` (the derived Manager), `hrScope`. Nobody can decide on their own request.
- `RelationshipResolver` is the HRIS seam. Until M3 the fail-safe `noRelationships` is wired, so nobody is a manager.
- Every `/api/v1` route must declare `config.access` (public, or an action plus resource), otherwise startup fails. `enforceAccess()` audits denials and, for writes and audit reads, successes.
- Decision for this ADR's open point: denials return **403** by default; a route may choose 404 (`denyAs`) where existence would leak. Both M2 endpoints use 403.
