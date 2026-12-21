# Permission Matrix (ADR-008)

Source of truth: [`src/authorization/policy.ts`](../../src/authorization/policy.ts). A unit test fails if any action in the code is missing here. Last update: **M7, 2026-12-16**.

## Principles

- **Default deny.** An action, role or relation that is not listed grants nothing. An unknown action is denied.
- **Roles come from Entra only.** `HR`, `HRAdmin`, `ITAdmin` and `Auditor` come from the token's app-role claim (`roles`). Every validated internal tenant member is also an `Employee`. Roles are never taken from chat content, request bodies or model output.
- **Manager is derived, not assigned.** A `Manager` value in the token is ignored. The `directReport` relation holds only when the HRIS reports that the record's owner reports to the caller. Until the HRIS-backed resolver lands in M3, nobody is a manager.
- **Every endpoint declares its access.** A route under `/api/v1` without an `access` declaration makes the API refuse to start. Handlers that load records call `enforceAccess()` again for each record.
- **Denials change nothing and are audited** (`result = denied`, with the reason code). Writes and audit-log reads are also audited when they are allowed.

## Relations

| Relation       | Holds when                                                                                                                  |
| -------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `any`          | Always. Used only for non-personal resources (knowledge, configuration, the audit log, operations status).                  |
| `self`         | The record's owner is the caller: same HRIS employee ID, or the same Entra `oid` for identity-level resources.              |
| `directReport` | The HRIS says the record's owner reports directly to the caller. The caller can never be the owner.                         |
| `hrScope`      | The record carries a scope label (for example, a department) that has been granted to the caller. No label means no access. |

## Matrix

✔ = granted, with the relation in brackets. — = denied.

| Action                                | Employee | Manager (derived) | HR           | HRAdmin   | ITAdmin   | Auditor   | Write | HR content | Audited on allow |
| ------------------------------------- | -------- | ----------------- | ------------ | --------- | --------- | --------- | ----- | ---------- | ---------------- |
| `profile.read`                        | ✔ (self) | ✔ (self)          | ✔ (self)     | ✔ (self)  | ✔ (self)  | ✔ (self)  | no    | no         | no               |
| `leave.balance.read`                  | ✔ (self) | ✔ (self)          | ✔ (hrScope)  | self only | self only | self only | no    | yes        | no               |
| `leave.policy.read`                   | ✔ (any)  | ✔ (any)           | ✔ (any)      | ✔ (any)   | ✔ (any)   | ✔ (any)   | no    | yes        | no               |
| `leave.request.read`                  | ✔ (self) | ✔ (directReport)  | ✔ (hrScope)  | self only | self only | self only | no    | yes        | no               |
| `leave.request.create`                | ✔ (self) | ✔ (self)          | self only    | self only | self only | self only | yes   | yes        | yes              |
| `leave.request.cancel`                | ✔ (self) | ✔ (self)          | self only    | self only | self only | self only | yes   | yes        | yes              |
| `leave.request.decide`                | —        | ✔ (directReport)¹ | —            | —         | —         | —         | yes   | yes        | yes              |
| `leave.exception.read`                | —        | —                 | ✔ (hrScope)  | —         | —         | —         | no    | yes        | yes              |
| `leave.exception.decide`              | —        | —                 | ✔ (hrScope)¹ | —         | —         | —         | yes   | yes        | yes              |
| `knowledge.read`                      | ✔ (any)  | ✔ (any)           | ✔ (any)      | ✔ (any)   | ✔ (any)   | ✔ (any)   | no    | yes        | no               |
| `knowledge.manage`                    | —        | —                 | —            | ✔ (any)   | —         | —         | yes   | yes        | yes              |
| `onboarding.case.manage`              | —        | —                 | ✔ (hrScope)  | —         | —         | —         | yes   | yes        | yes              |
| `onboarding.task.read`                | ✔ (self) | ✔ (directReport)  | ✔ (hrScope)  | self only | self only | self only | no    | yes        | no               |
| `onboarding.task.complete_own`        | ✔ (self) | ✔ (self)          | ✔ (hrScope)  | self only | self only | self only | yes   | yes        | yes              |
| `onboarding.task.complete_as_manager` | —        | ✔ (directReport)  | ✔ (hrScope)  | —         | —         | —         | yes   | yes        | yes              |
| `onboarding.task.complete_hr`         | —        | —                 | ✔ (hrScope)  | —         | —         | —         | yes   | yes        | yes              |
| `admin.config.manage`                 | —        | —                 | —            | ✔ (any)   | —         | —         | yes   | no         | yes              |
| `audit.read`                          | —        | —                 | —            | —         | —         | ✔ (any)   | no    | no         | yes              |
| `ops.status.read`                     | —        | —                 | —            | —         | ✔ (any)   | —         | no    | no         | no               |

"Self only" means the person can act on their own records because they are also an `Employee`, but the role itself adds nothing.

¹ Self-decision is blocked whatever the HRIS says: nobody decides on their own request.

`leave.policy.read` returns leave types and their (sample) parameters only — no personal data.

`knowledge.read` covers approved, published HR policy content only (M6). It contains no personal records, so every employee may read it, ITAdmin included.

## Structural invariants (enforced by tests)

1. ITAdmin holds no grant on any HR-content action.
2. Auditor and ITAdmin hold no grant on any write action.
3. `Manager` is never a grant role. It exists only as the `directReport` relation.
4. Personal HR records (`leave.*` except `leave.policy.read`, and `onboarding.*`) are never granted with relation `any`.
5. Every write action, and `audit.read`, is audited when allowed.

## Endpoints (M4)

| Endpoint                                          | Access                                                                                                        | Deny as           | Notes                                                                                                                                                                                           |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /healthz`, `/readyz`                         | outside `/api/v1`, no authentication                                                                          | —                 | Liveness and readiness only                                                                                                                                                                     |
| `GET /api/v1/system/info`                         | `public`                                                                                                      | —                 | Service metadata and the demo notice. No HR data                                                                                                                                                |
| `GET /api/v1/me`                                  | `profile.read` on `{type: profile, ownerOid: oid}`                                                            | 403               | Returns the `oid`, whether it is linked to an HRIS employee, roles (with `Manager` when derived) and capabilities. No name, email or HR data.                                                   |
| `GET /api/v1/audit/events`                        | `audit.read` on `{type: audit_log}`                                                                           | 403               | Auditor only, newest first, cursor pagination. Each read is itself audited. No write method exists.                                                                                             |
| `GET /api/v1/leave-types`                         | per record: `leave.policy.read` (any)                                                                         | 403               | Sample leave types and parameters                                                                                                                                                               |
| `GET /api/v1/me/leave-balances`                   | per record: `leave.balance.read` (self)                                                                       | 403               | 503 if the HRIS link is unavailable                                                                                                                                                             |
| `GET /api/v1/me/leave-requests`                   | per record: `leave.request.read` (self)                                                                       | 403               | Own HRIS requests plus own requests waiting for or rejected by HR                                                                                                                               |
| `POST /api/v1/leave-requests`                     | per record: `leave.request.create` (self)                                                                     | 403               | Validates and returns a draft with a summary (422 for rule violations). Idempotency-Key required                                                                                                |
| `GET /api/v1/leave-requests/drafts/{id}`          | `leave.request.read` (self)                                                                                   | 404               | Owner only                                                                                                                                                                                      |
| `POST /api/v1/leave-requests/drafts/{id}/confirm` | `leave.request.create` (self)                                                                                 | 404               | Submits to the HRIS (201) or HR review (202). Rules re-checked                                                                                                                                  |
| `GET /api/v1/leave-requests/{id}`                 | `leave.request.read` (self / directReport / hrScope)                                                          | 404               | —                                                                                                                                                                                               |
| `POST /api/v1/leave-requests/{id}/cancel`         | read (404), then `leave.request.cancel` (self)                                                                | 403               | Owner only. Pending requests, or approved requests that have not started                                                                                                                        |
| `GET /api/v1/manager/approvals`                   | `leave.request.decide` (directReport), per item                                                               | —                 | Pending requests routed to the caller, re-checked per record                                                                                                                                    |
| `POST /api/v1/approvals/{id}/decision`            | read (404), then `leave.request.decide` (directReport)                                                        | 403               | approve / reject / request_information (the last needs a note). No self-decision                                                                                                                |
| `GET /api/v1/hr/leave-exceptions`                 | `leave.exception.read` (hrScope), per item                                                                    | 403               | Only scopes granted to the HR actor (none by default, M2-4)                                                                                                                                     |
| `POST /api/v1/hr/leave-exceptions/{id}/decision`  | `leave.exception.decide` (hrScope)                                                                            | 404               | approve (→ HRIS → manager) / reject (closed locally)                                                                                                                                            |
| `GET /api/v1/knowledge/items`                     | per record: `knowledge.read` (any)                                                                            | 403               | Approved, published, currently valid items (metadata)                                                                                                                                           |
| `POST /api/v1/knowledge/answers`                  | per record: `knowledge.read` (any)                                                                            | 403               | Cited answer or refusal + contact HR. No side effects; the question is not logged or stored                                                                                                     |
| `POST /api/v1/onboarding/cases`                   | `onboarding.case.manage` (hrScope)                                                                            | 403 / 404 unknown | Opens a case from the matching sample template. Idempotency-Key required                                                                                                                        |
| `GET /api/v1/onboarding/cases`                    | `onboarding.case.manage` (HR), per case `onboarding.task.read`                                                | 403               | HR dashboard: open cases in scope, progress, overdue tasks                                                                                                                                      |
| `GET /api/v1/onboarding/cases/{id}`               | `onboarding.task.read` (self / directReport / hrScope)                                                        | 404               | Tasks filtered by visibility for the granting relation                                                                                                                                          |
| `POST /api/v1/onboarding/cases/{id}/cancel`       | `onboarding.case.manage` (hrScope)                                                                            | 404               | Cancels an open case with a reason code (`opened_by_mistake`, `hire_withdrawn`, `duplicate`, `other`); 409 if already closed. Notifies the new hire and their manager. Idempotency-Key required |
| `GET /api/v1/me/onboarding`                       | `onboarding.task.read`                                                                                        | 403               | Own case as a new hire, plus direct reports' cases                                                                                                                                              |
| `POST /api/v1/onboarding/tasks/{id}/complete`     | read (404, including hidden tasks), then `complete_own` / `complete_as_manager` / `complete_hr` by owner kind | 403               | Idempotent; the last task closes the case                                                                                                                                                       |

## Authentication outcomes

| Situation                                                                                                                        | Status | Audited                                            | Client sees                                     |
| -------------------------------------------------------------------------------------------------------------------------------- | ------ | -------------------------------------------------- | ----------------------------------------------- |
| No `Authorization` header                                                                                                        | 401    | No (the per-IP rate limit bounds this path)        | `WWW-Authenticate: Bearer realm="hr-assistant"` |
| Malformed header, bad signature, wrong `iss`/`tid`/`aud`/`ver`, expired or not yet valid, missing claims, `alg` other than RS256 | 401    | Yes, `auth.token.validate` / `rejected`, anonymous | `error="invalid_token"`, no reason              |
| Guest (`acct=1`), external `idp`, app-only token                                                                                 | 403    | Yes, with the verified `oid`                       | Generic 403                                     |
| Required scope missing                                                                                                           | 403    | Yes                                                | `error="insufficient_scope"`                    |
| Entra signing keys unreachable                                                                                                   | 503    | Yes                                                | Generic 503                                     |
| Valid token, action not granted                                                                                                  | 403    | Yes, `<action>` / `denied`                         | Generic 403                                     |

## Approved defaults (decisions M2-2, M2-4, M2-5; see [decisions](../m0/decisions-and-blockers.md#c-m2-decisions--resolved-2026-12-16))

- The source of HR record scopes (`hrScope`). Until it is decided, HR staff have no record access.
- Whether `HRAdmin` should also have record access, or stay configuration and knowledge only (the current setting).
- The app-role values configured in Entra (currently `HR`, `HRAdmin`, `ITAdmin`, `Auditor`).
