# Threat Model — Final MVP Revision (M8)

Method: STRIDE over the trust boundaries in [overview.md](overview.md#3-trust-boundaries). Revised in M2 (identity, authorization, audit), M3 (HRIS seam), M4 (leave workflow), M5 (Teams surface, orchestrator), M6 (knowledge), M7 (onboarding) and M8 (hardening review). Revise again before production and whenever a real HRIS, AI vendor or knowledge source is connected.

| #   | Threat                                                             | STRIDE | Boundary | Mitigation (ADR)                                               | Verified in                                                                          |
| --- | ------------------------------------------------------------------ | ------ | -------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| T1  | Token from another tenant or a guest accepted                      | S      | TB1      | tid/iss allow-list, guest claim check (007)                    | M2 ✔ verified (synthetic tenant; real tenant pending B1)                             |
| T2  | Forged or expired token                                            | S      | TB1      | JWKS signature, exp/nbf, aud (007)                             | M2 ✔ verified                                                                        |
| T3  | Employee reads a peer's request by ID (IDOR)                       | I      | API      | per-record authorize() (008)                                   | M8 ✔ route-catalog sweep (every route × employee/ITAdmin/Auditor)                    |
| T4  | Manager approves a non-report or their own request                 | E      | API      | relation check from HRIS, self-approval block (008, 012)       | M4 ✔ HTTP tests: non-report 404, skip-level 404, self 403                            |
| T5  | Prompt injection via a document or user message triggers an action | E/T    | TB2, TB4 | tool allow-list, confirmation, channel separation (005, 011)   | M6 ✔ documents too: quarantine, data channels, output check, injection suite         |
| T6  | PII sent to an AI vendor                                           | I      | TB2      | redaction, mock-only config (005, 010)                         | M5 ✔ redaction before every provider call; mock-only config                          |
| T7  | Duplicate submissions on retry                                     | T      | API→HRIS | idempotency keys (009)                                         | M4 ✔ Idempotency-Key + derived HRIS keys; replay/conflict/concurrency tests          |
| T8  | Audit tampering                                                    | R/T    | TB5      | append-only grants (009)                                       | M2 ✔ grants + triggers; external immutable copy = residual R3                        |
| T9  | Secrets leaked in repo or logs                                     | I      | —        | gitleaks, log redaction (010)                                  | M1 ✔ verified                                                                        |
| T10 | Sensitive data shown in group or channel context                   | I      | Teams    | personal scope only (004)                                      | M5 ✔ personal scope only (manifest + bot refuses group/channel)                      |
| T11 | ITAdmin reads HR content                                           | E      | API      | no implicit role grant (008)                                   | M2 ✔ verified                                                                        |
| T12 | Mock data mistaken for real data                                   | —      | UI       | is_mock, banner, header (006); DB marker + readiness gate (M1) | M5 ✔ banner on every card, DEMO in app name, `isMock`, "(demo)" names                |
| T13 | Request flooding or abuse                                          | D      | TB1      | rate limiting (FND-03)                                         | M8 ✔ load smoke: default limits return 429, no 5xx; per-instance store (residual R4) |
| T14 | Hallucinated policy answer                                         | —      | TB2      | mandatory citation or refusal (011)                            | M6 ✔ citations validated against provided passages, or refusal + contact HR          |

## M2 additions

| #   | Threat                                                              | STRIDE | Boundary | Mitigation                                                                                | Verified in |
| --- | ------------------------------------------------------------------- | ------ | -------- | ----------------------------------------------------------------------------------------- | ----------- |
| T15 | Algorithm confusion (`alg: none`, HS256 signed with the public key) | S      | TB1      | RS256-only allow-list in the verifier                                                     | M2 ✔        |
| T16 | JWKS endpoint swapped by configuration                              | S      | TB1      | JWKS URL derived from the tenant ID; local key file only in dev/test                      | M2 ✔        |
| T17 | New endpoint shipped without an authorization check                 | E      | API      | Startup fails for a `/api/v1` route without an `access` declaration                       | M2 ✔        |
| T18 | Audit table flooded with bad-token attempts                         | D      | TB1/TB5  | Per-IP limit runs before token validation; requests with no credential are not audited    | M2 ✔        |
| T19 | Personal data written into audit metadata                           | I      | TB5      | Key allow-list, code-like values only, DB CHECKs on identifiers                           | M2 ✔        |
| T20 | Synthetic signing keys reach a deployed build                       | S      | —        | ESLint bars `@hr/identity/testing` from runtime code; `.local/` git-ignored; prod refused | M2 ✔        |

## M3 additions

| #   | Threat                                                                     | STRIDE | Boundary   | Mitigation                                                                      | Verified in |
| --- | -------------------------------------------------------------------------- | ------ | ---------- | ------------------------------------------------------------------------------- | ----------- |
| T21 | Identity linked by email or display name (account takeover via look-alike) | S      | API→HRIS   | oid is the only key; contract test refuses email lookups                        | M3 ✔        |
| T22 | Terminated employee keeps access while the Entra account is still enabled  | E      | API→HRIS   | HRIS status checked on every request; terminated refused and audited (M3-1)     | M3 ✔        |
| T23 | HRIS outage makes the app guess relations (fail open)                      | E      | API→HRIS   | `unavailable`/`timeout` → actor unlinked or `relationship_lookup_failed` → deny | M3 ✔        |
| T24 | A provider fakes success for an unsupported operation                      | T      | API→HRIS   | Contract suite: `not_supported` required; mutation-checked                      | M3 ✔        |
| T25 | Caller mutates provider results and corrupts the system of record          | T      | in-process | Providers return deep copies; contract test                                     | M3 ✔        |

## M4 additions

| #   | Threat                                                                          | STRIDE | Boundary | Mitigation                                                                                                 | Verified in |
| --- | ------------------------------------------------------------------------------- | ------ | -------- | ---------------------------------------------------------------------------------------------------------- | ----------- |
| T26 | Client sets the request owner (filing leave for someone else)                   | S/E    | API      | Owner always from the authenticated, HRIS-linked actor; strict body schema refuses `employeeId`            | M4 ✔        |
| T27 | Summary shown, then data changes before confirmation (TOCTOU)                   | T      | API→HRIS | Rules re-checked at confirm against current HRIS state; invalid draft discarded                            | M4 ✔        |
| T28 | Idempotency key reused to replay another body or another user's result          | T/I    | API      | Keys scoped per caller; request hash compared; only a result reference stored, re-read under authorization | M4 ✔        |
| T29 | Notifications leak HR content                                                   | I      | outbox   | Outbox rows hold IDs and event type only; sinks render content later under authorization (M5)              | M4 ✔        |
| T30 | Lost or duplicated notifications                                                | R      | outbox   | Same-transaction outbox; at-least-once with stable event IDs; SKIP LOCKED; retry with backoff              | M4 ✔        |
| T31 | Over-balance or retroactive request approved by the system or the manager alone | E      | API      | Routed to HR review before the HRIS; HR can only release it to the manager                                 | M4 ✔        |

## M5 additions

| #   | Threat                                                                     | STRIDE | Boundary  | Mitigation                                                                                                        | Verified in               |
| --- | -------------------------------------------------------------------------- | ------ | --------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------- |
| T32 | Forged Adaptive Card action data (another user's request ID, extra fields) | T/E    | Teams→bot | Per-verb schema validation; every click re-authenticated and re-authorized through the same gate; 404/403 audited | M5 ✔                      |
| T33 | Bot trusts Teams-provided user ID without validation                       | S      | Teams→bot | Bot requires the user's SSO token for this API and validates it with the API verifier (M5-2)                      | M5 ✔ (adapter pending B4) |
| T34 | Duplicate click / retried invoke acts twice                                | T      | Teams→bot | Per-card actionId as Idempotency-Key; confirm idempotent by draft state; derived HRIS keys                        | M5 ✔                      |
| T35 | Malicious deep link rendered in a card                                     | T      | bot→user  | Only https deep links from the HRIS capability matrix are rendered                                                | M5 ✔                      |
| T36 | Prompt change silently alters model behavior                               | T      | TB2       | Versioned prompt files pinned by SHA-256; test fails on change without new version                                | M5 ✔                      |

## M6 additions

| #   | Threat                                                            | STRIDE | Boundary | Mitigation                                                                        | Verified in |
| --- | ----------------------------------------------------------------- | ------ | -------- | --------------------------------------------------------------------------------- | ----------- |
| T37 | Draft, retired, unapproved or expired content presented as policy | T/I    | TB4      | Eligibility filter at indexing, highest eligible version per item                 | M6 ✔        |
| T38 | Model invents or misattributes a source                           | T      | TB2      | Citations must be among the passages provided; otherwise refusal                  | M6 ✔        |
| T39 | Sample content mistaken for company policy                        | —      | UI       | `isSample` on items and answers; "SAMPLE … not company policy" on the answer card | M6 ✔        |
| T40 | Questions leak personal data to the AI or to logs                 | I      | TB2      | Redaction before the provider; questions never logged, audited or stored (M6-7)   | M6 ✔        |

## M7 additions

| #   | Threat                                                            | STRIDE | Boundary | Mitigation                                                                              | Verified in |
| --- | ----------------------------------------------------------------- | ------ | -------- | --------------------------------------------------------------------------------------- | ----------- |
| T41 | New hire or manager sees HR-only onboarding items (documents)     | I      | API      | Visibility filtered by the granting relation; hidden tasks 404                          | M7 ✔        |
| T42 | Someone completes a task they do not own                          | T/E    | API      | A separate action per owner kind (own / as manager / HR); denials audited               | M7 ✔        |
| T43 | Duplicate onboarding cases or duplicate reminder spam             | T/D    | DB       | Partial unique index (one open case); reminder and overdue timestamps; SKIP LOCKED scan | M7 ✔        |
| T44 | Onboarding triggers real-world actions (accounts, licences, mail) | E      | —        | Checklist only; static review test (ON-05)                                              | M7 ✔        |

## M8 review

- **Systematic authorization sweep** (`tests/unit/security-sweep.test.ts`). It is driven by the catalog of routes actually registered. Every route is called with no token (401), a forged token (401), a guest (403) and a terminated employee (403). Every route is also called by an employee, ITAdmin and Auditor against other people's records: no other person's name, comment or record appears, and nothing changes. All errors are checked to be problem+json with no internals, all responses to carry the security headers and the MOCK marker, and the logs and audit to contain no names, comments, questions, emails or tokens. Removing one per-record check made the sweep fail for all three roles (mutation check).
- **Dependencies:** 0 known vulnerabilities (production and development); production licenses are all permissive (MIT, ISC, BSD-3-Clause, BlueOak-1.0.0); CI audits production at _high_ and everything at _critical_.
- **CI:** checkout without persisted credentials, `contents: read` permissions, and gitleaks over history and tree.

## HRIS call resilience (R6, partly closed 2026-12-21)

Every HRIS call goes through `ResilientHRISProvider`, which the application always builds (`buildHRISProvider`):

- **Time limit** per attempt (`HRIS_TIMEOUT_MS`, default 5 s), enforced even if an adapter ignores its abort signal.
- **Retries for reads only** (`HRIS_READ_ATTEMPTS`, default 2), with jittered exponential backoff. Writes get one attempt: a timed-out write has an unknown outcome and is retried by the caller with the same idempotency key.
- **Circuit breaker:** after `HRIS_BREAKER_THRESHOLD` (5) consecutive outages, calls fail fast with `unavailable` for `HRIS_BREAKER_COOLDOWN_MS` (30 s), then one probe is let through.
- **An adapter that throws** is reported as `unavailable`; the error text is never logged.
- **Row locks:** leave and onboarding transactions set `idle_in_transaction_session_timeout` to the longest one HRIS call can take plus 5 s (15.2 s by default). If a transaction sits idle longer, PostgreSQL ends it, its writes roll back and its locks are released; the connection is destroyed, not reused.

What remains for R6 needs a real adapter: vendor pagination, rate limits and error mapping, and a load test against the vendor sandbox.

## Residual risks (accepted for the MVP, open before production)

| #   | Risk                                                                                                      | Why it remains                                 | Needed before production                                                                                                |
| --- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| R1  | Real Entra tokens, guest claims and Conditional Access never tested                                       | No tenant (B1, B2)                             | Real-tenant tests of T1, T2 and T15–T16                                                                                 |
| R2  | Teams adapter (Bot Framework request validation, SSO token exchange) not built                            | No bot registration (B4)                       | Adapter with the Teams SDK, plus a real Teams test of T32–T35                                                           |
| R3  | The audit log can be altered by a DB owner using DDL                                                      | No external immutable store                    | Ship audit events to WORM or SIEM storage; separate DBA duties                                                          |
| R4  | Rate limiting is per instance                                                                             | In-memory store                                | Shared store, or a gateway-level limit (ADR-003)                                                                        |
| R5  | No retention or deletion of workflow data, keys and audit                                                 | Periods undecided (B9)                         | DPIA, retention jobs, deletion runbook                                                                                  |
| R6  | A real HRIS adapter brings new failure modes (pagination, vendor errors and limits, behaviour under load) | Mock only (B5); vendor is Talexio              | Contract suite green on the adapter (it already runs behind the resilience layer); load test against the vendor sandbox |
| R7  | A real AI provider may behave differently from the mock (paraphrase, injection resistance)                | No vendor (B8)                                 | Run the same injection and grounding suites; prompt regression tests                                                    |
| R8  | GitHub Actions are pinned by major tag, not by commit SHA                                                 | The session could not read action repositories | Pin each action to a reviewed commit SHA                                                                                |
