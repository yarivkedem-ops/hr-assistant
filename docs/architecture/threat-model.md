# Threat Model — Revised (M7)

Method: STRIDE over the trust boundaries in [overview.md](overview.md#3-trust-boundaries). Revised in M2 (identity, authorization, audit), M3 (HRIS seam), M4 (leave workflow), M5 (Teams surface, orchestrator), M6 (knowledge) and M7 (onboarding). Next revisions: M6 and M8.

| #   | Threat                                                             | STRIDE | Boundary | Mitigation (ADR)                                               | Verified in                                                                  |
| --- | ------------------------------------------------------------------ | ------ | -------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| T1  | Token from another tenant or a guest accepted                      | S      | TB1      | tid/iss allow-list, guest claim check (007)                    | M2 ✔ verified (synthetic tenant; real tenant pending B1)                     |
| T2  | Forged or expired token                                            | S      | TB1      | JWKS signature, exp/nbf, aud (007)                             | M2 ✔ verified                                                                |
| T3  | Employee reads a peer's request by ID (IDOR)                       | I      | API      | per-record authorize() (008)                                   | M4 ✔ per-record gate on every leave endpoint; IDOR tests                     |
| T4  | Manager approves a non-report or their own request                 | E      | API      | relation check from HRIS, self-approval block (008, 012)       | M4 ✔ HTTP tests: non-report 404, skip-level 404, self 403                    |
| T5  | Prompt injection via a document or user message triggers an action | E/T    | TB2, TB4 | tool allow-list, confirmation, channel separation (005, 011)   | M6 ✔ documents too: quarantine, data channels, output check, injection suite |
| T6  | PII sent to an AI vendor                                           | I      | TB2      | redaction, mock-only config (005, 010)                         | M5 ✔ redaction before every provider call; mock-only config                  |
| T7  | Duplicate submissions on retry                                     | T      | API→HRIS | idempotency keys (009)                                         | M4 ✔ Idempotency-Key + derived HRIS keys; replay/conflict/concurrency tests  |
| T8  | Audit tampering                                                    | R/T    | TB5      | append-only grants (009)                                       | M2 ✔ verified (grants + triggers; external store M8)                         |
| T9  | Secrets leaked in repo or logs                                     | I      | —        | gitleaks, log redaction (010)                                  | M1 ✔ verified                                                                |
| T10 | Sensitive data shown in group or channel context                   | I      | Teams    | personal scope only (004)                                      | M5 ✔ personal scope only (manifest + bot refuses group/channel)              |
| T11 | ITAdmin reads HR content                                           | E      | API      | no implicit role grant (008)                                   | M2 ✔ verified                                                                |
| T12 | Mock data mistaken for real data                                   | —      | UI       | is_mock, banner, header (006); DB marker + readiness gate (M1) | M5 ✔ banner on every card, DEMO in app name, `isMock`, "(demo)" names        |
| T13 | Request flooding or abuse                                          | D      | TB1      | rate limiting (FND-03)                                         | M2 ✔ verified (per IP before auth, per user after)                           |
| T14 | Hallucinated policy answer                                         | —      | TB2      | mandatory citation or refusal (011)                            | M6 ✔ citations validated against provided passages, or refusal + contact HR  |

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
