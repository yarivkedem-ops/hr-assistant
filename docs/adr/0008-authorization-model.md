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
