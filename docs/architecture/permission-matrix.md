# Permission Matrix (ADR-008)

Source of truth: [`src/authorization/policy.ts`](../../src/authorization/policy.ts). A unit test fails if any action in the code is missing here. Last update: **M2, 2026-12-16**.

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

| Action                   | Employee | Manager (derived) | HR           | HRAdmin   | ITAdmin   | Auditor   | Write | HR content | Audited on allow |
| ------------------------ | -------- | ----------------- | ------------ | --------- | --------- | --------- | ----- | ---------- | ---------------- |
| `profile.read`           | ✔ (self) | ✔ (self)          | ✔ (self)     | ✔ (self)  | ✔ (self)  | ✔ (self)  | no    | no         | no               |
| `leave.balance.read`     | ✔ (self) | ✔ (self)          | ✔ (hrScope)  | self only | self only | self only | no    | yes        | no               |
| `leave.request.read`     | ✔ (self) | ✔ (directReport)  | ✔ (hrScope)  | self only | self only | self only | no    | yes        | no               |
| `leave.request.create`   | ✔ (self) | ✔ (self)          | self only    | self only | self only | self only | yes   | yes        | yes              |
| `leave.request.cancel`   | ✔ (self) | ✔ (self)          | self only    | self only | self only | self only | yes   | yes        | yes              |
| `leave.request.decide`   | —        | ✔ (directReport)¹ | —            | —         | —         | —         | yes   | yes        | yes              |
| `leave.exception.decide` | —        | —                 | ✔ (hrScope)¹ | —         | —         | —         | yes   | yes        | yes              |
| `knowledge.read`         | ✔ (any)  | ✔ (any)           | ✔ (any)      | ✔ (any)   | ✔ (any)   | ✔ (any)   | no    | yes        | no               |
| `knowledge.manage`       | —        | —                 | —            | ✔ (any)   | —         | —         | yes   | yes        | yes              |
| `onboarding.case.manage` | —        | —                 | ✔ (hrScope)  | —         | —         | —         | yes   | yes        | yes              |
| `onboarding.task.read`   | ✔ (self) | ✔ (directReport)  | ✔ (hrScope)  | self only | self only | self only | no    | yes        | no               |
| `admin.config.manage`    | —        | —                 | —            | ✔ (any)   | —         | —         | yes   | no         | yes              |
| `audit.read`             | —        | —                 | —            | —         | —         | ✔ (any)   | no    | no         | yes              |
| `ops.status.read`        | —        | —                 | —            | —         | ✔ (any)   | —         | no    | no         | no               |

"Self only" means the person can act on their own records because they are also an `Employee`, but the role itself adds nothing.

¹ Self-decision is blocked whatever the HRIS says: nobody decides on their own request.

`knowledge.read` covers approved, published HR policy content only (M6). It contains no personal records, so every employee may read it, ITAdmin included.

## Structural invariants (enforced by tests)

1. ITAdmin holds no grant on any HR-content action.
2. Auditor and ITAdmin hold no grant on any write action.
3. `Manager` is never a grant role. It exists only as the `directReport` relation.
4. Personal HR records (`leave.*`, `onboarding.*`) are never granted with relation `any`.
5. Every write action, and `audit.read`, is audited when allowed.

## Endpoints (M2)

| Endpoint                   | Access                                             | Deny as | Notes                                                                                                                                         |
| -------------------------- | -------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /healthz`, `/readyz`  | outside `/api/v1`, no authentication               | —       | Liveness and readiness only                                                                                                                   |
| `GET /api/v1/system/info`  | `public`                                           | —       | Service metadata and the demo notice. No HR data                                                                                              |
| `GET /api/v1/me`           | `profile.read` on `{type: profile, ownerOid: oid}` | 403     | Returns the `oid`, whether it is linked to an HRIS employee, roles (with `Manager` when derived) and capabilities. No name, email or HR data. |
| `GET /api/v1/audit/events` | `audit.read` on `{type: audit_log}`                | 403     | Auditor only, newest first, cursor pagination. Each read is itself audited. No write method exists.                                           |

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
