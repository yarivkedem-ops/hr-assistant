# QA Report — M2 Identity & RBAC

Date: 2026-12-16 · Scope: M2 only (ADR-007 identity, ADR-008 authorization, ADR-009 audit part)
Environment: Node 22.23, PostgreSQL 16 (local server), jose 6.3.1. All identities are synthetic: a fictional tenant and fictional object IDs, with tokens signed by an ephemeral key generated during the test run.

## 1. Results

| Gate                                            | Command                                                                                               | Result                                                                                                                             |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Formatting                                      | `npm run format:check`                                                                                | Pass                                                                                                                               |
| Lint (strict-type-checked, 0 warnings)          | `npm run lint`                                                                                        | Pass                                                                                                                               |
| Typecheck                                       | `npm run typecheck`                                                                                   | Pass                                                                                                                               |
| Build                                           | `npm run build`                                                                                       | Pass                                                                                                                               |
| Unit tests                                      | `npm run test:coverage`                                                                               | **235 / 235 pass** (M1: 82). Coverage: statements 96.84%, branches 91.81%, functions 96.39%, lines 97.88% (thresholds 90/75/85/90) |
| Migrations: apply, status, rollback, re-apply   | `npm run db:*`                                                                                        | Pass (2 migrations, 0 pending)                                                                                                     |
| Integration tests (real PostgreSQL)             | `npm run test:integration`                                                                            | **25 / 25 pass** (M1: 9)                                                                                                           |
| Production dependency audit                     | `npm audit --omit=dev --audit-level=high`                                                             | 0 vulnerabilities                                                                                                                  |
| Secret scan, history and tree (gitleaks 8.30.1) | `gitleaks git` / `gitleaks dir`                                                                       | No leaks                                                                                                                           |
| CI rehearsal                                    | Every `ci.yml` step on a freshly created database, with `.env` removed                                | Pass                                                                                                                               |
| Server smoke test                               | `node dist/api/server.js` with `AUTH_JWKS_FILE` and `dev:token` tokens                                | See below                                                                                                                          |
| Module-boundary lint rules                      | Probe files importing `@hr/identity/testing` from `apps/` and `@hr/database` from `src/authorization` | Both rejected by ESLint (probe files deleted)                                                                                      |

**Smoke test on the built server:** no token → 401 with `WWW-Authenticate: Bearer realm="hr-assistant"`. Employee token → 200 `/me` with identity and capabilities only. Guest token → 403. ITAdmin on `/audit/events` → 403. Auditor on `/audit/events` → 200, showing the guest rejection, the ITAdmin denial and the read itself. `/healthz`, `/readyz` and `/system/info` → 200. The startup log warns that a local key set is in use. No token appeared in the server log, and SIGTERM shut the server down cleanly.

**GitHub Actions:** run [49787900535](https://github.com/yarivkedem-ops/hr-assistant/actions/runs/49787900535) on commit `8f0f899` **passed**. The job "Build, lint, test" took 47s, with all 18 steps green, including the migration round-trip and the PostgreSQL integration tests. The job "Secret scan (gitleaks)" took 36s, with all 9 steps green.

## 2. Negative tests required by the plan

| Plan item         | Where                                                                                                        | Result                                                           |
| ----------------- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| Wrong tenant      | identity (`iss` and `tid` separately) + HTTP                                                                 | 401, audited `wrong_issuer` / `wrong_tenant`                     |
| Guest             | identity (`acct=1`, foreign-tenant `idp`, consumer `idp`) + HTTP                                             | 403, audited with the verified `oid`                             |
| Wrong `aud`       | identity + HTTP                                                                                              | 401                                                              |
| Expired           | identity (beyond skew, `iat` older than 24 h) + HTTP                                                         | 401. Within the skew bound it is accepted                        |
| Tampered          | identity (role escalation after signing) + HTTP                                                              | 401 `bad_signature`                                              |
| Missing scope     | identity + HTTP                                                                                              | 403 with `error="insufficient_scope"`                            |
| ITAdmin → HR data | policy invariant over every HR-content action, `authorize()` cases, HTTP `/audit/events`, `/me` capabilities | Denied everywhere, and the denial is audited                     |
| Auditor write     | policy invariant over every write action, `authorize()` cases, HTTP POST/PUT/PATCH/DELETE on `/audit/events` | Denied. No write route exists, and nothing is audited as allowed |

Additional cases: `alg=none`, HS256 algorithm confusion, RS512, forged key, unknown `kid`, missing `oid`/`tid`/`exp`, non-GUID `oid`, v1 issuer and version, app-only tokens (both forms), tokens in the query string or a cookie, duplicate `Authorization` headers, oversized tokens, HEAD requests, IDOR (an employee reading a peer's record), a manager acting on a non-report, a manager deciding on their own request, HR outside scope or without any scope, an unlinked actor, a relationship lookup that fails, and an unknown action.

## 3. What the tests cover

| Area          | Covered behaviour                                                                                                                                                                                                                                                                  |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Identity      | Strict bearer parsing; RS256 only; `iss`/`tid`/`aud`/`ver`/`exp`/`nbf`/`iat`/`oid`/`scp`; guests, external identities and app-only tokens; skew bounds; key source unreachable → 503; local JWKS refuses private keys; JWKS URL derived from a GUID tenant only                    |
| Authorization | Every matrix row allowed and denied; structural invariants (ITAdmin, Auditor, Manager, `any` on personal records, audited writes); docs stay in sync with code; capabilities per role; fail-closed relationship lookups                                                            |
| API           | Startup fails for a route without an access policy; `/me` contains no HR data; per-user rate limit; per-IP limit runs before token validation (a flood of bad tokens is not audited); a denial stays denied when the audit store is down; an audited read fails closed             |
| Audit         | Metadata allow-list and redaction; identifier validation; bound SQL parameters; keyset pagination; `hr_app` cannot UPDATE/DELETE/TRUNCATE/DROP/ALTER; the owner cannot UPDATE/DELETE/TRUNCATE (trigger); CHECK constraints; denial → persisted → readable by an Auditor end to end |
| Config        | Tenant and audience required (no `common`/`organizations`); audience format; scope, skew and user-limit bounds; a local JWKS only in dev/test; no value echo                                                                                                                       |

## 4. Gaps and known limitations

- **Not validated against a real Entra tenant.** Every token is synthetic. Real-tenant validation is blocked on B1 (app registration) and B2 (guest claim, Conditional Access/MFA).
- **The Identity Mapper is not wired** (M3). `actor.employeeId` is always null, so record-level `self`, `directReport` and `hrScope` grants cannot be satisfied for employee records yet. Only identity-level resources (`/me`) and `any` grants work today. This is the intended fail-safe.
- **Nobody is a manager** until the HRIS-backed `RelationshipResolver` exists (M3).
- **HR staff have no record access** until a source for HR scopes is approved (decision M2-4).
- Audit immutability relies on grants and triggers. The schema owner could still drop the triggers with DDL, so shipping events to an external store is planned for M8. Audit retention is undefined (B9).
- No `azp` (client application) allow-list yet (decision M2-9). It is planned with the Teams app registration in M5.
- The rate-limit stores are in-memory and per instance (unchanged from M1, M8 item).

## 5. Decisions needed

See [decisions-and-blockers.md §C](../m0/decisions-and-blockers.md#c-m2-decisions--resolved-2026-12-16): M2-1 to M2-9. None of them blocks M3.
