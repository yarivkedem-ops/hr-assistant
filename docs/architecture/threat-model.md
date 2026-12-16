# Threat Model — Revised (M2)

Method: STRIDE over the trust boundaries in [overview.md](overview.md#3-trust-boundaries). Revised in M2 (identity, authorization, audit). Next revisions: M6 and M8.

| #   | Threat                                                             | STRIDE | Boundary | Mitigation (ADR)                                               | Verified in                                              |
| --- | ------------------------------------------------------------------ | ------ | -------- | -------------------------------------------------------------- | -------------------------------------------------------- |
| T1  | Token from another tenant or a guest accepted                      | S      | TB1      | tid/iss allow-list, guest claim check (007)                    | M2 ✔ verified (synthetic tenant; real tenant pending B1) |
| T2  | Forged or expired token                                            | S      | TB1      | JWKS signature, exp/nbf, aud (007)                             | M2 ✔ verified                                            |
| T3  | Employee reads a peer's request by ID (IDOR)                       | I      | API      | per-record authorize() (008)                                   | M2 ✔ policy; per-record use in M4                        |
| T4  | Manager approves a non-report or their own request                 | E      | API      | relation check from HRIS, self-approval block (008, 012)       | M4                                                       |
| T5  | Prompt injection via a document or user message triggers an action | E/T    | TB2, TB4 | tool allow-list, confirmation, channel separation (005, 011)   | M5/M6                                                    |
| T6  | PII sent to an AI vendor                                           | I      | TB2      | redaction, mock-only config (005, 010)                         | M5                                                       |
| T7  | Duplicate submissions on retry                                     | T      | API→HRIS | idempotency keys (009)                                         | M4                                                       |
| T8  | Audit tampering                                                    | R/T    | TB5      | append-only grants (009)                                       | M2 ✔ verified (grants + triggers; external store M8)     |
| T9  | Secrets leaked in repo or logs                                     | I      | —        | gitleaks, log redaction (010)                                  | M1 ✔ verified                                            |
| T10 | Sensitive data shown in group or channel context                   | I      | Teams    | personal scope only (004)                                      | M5                                                       |
| T11 | ITAdmin reads HR content                                           | E      | API      | no implicit role grant (008)                                   | M2 ✔ verified                                            |
| T12 | Mock data mistaken for real data                                   | —      | UI       | is_mock, banner, header (006); DB marker + readiness gate (M1) | M1 partial, M3/M5                                        |
| T13 | Request flooding or abuse                                          | D      | TB1      | rate limiting (FND-03)                                         | M2 ✔ verified (per IP before auth, per user after)       |
| T14 | Hallucinated policy answer                                         | —      | TB2      | mandatory citation or refusal (011)                            | M6                                                       |

## M2 additions

| #   | Threat                                                              | STRIDE | Boundary | Mitigation                                                                                | Verified in |
| --- | ------------------------------------------------------------------- | ------ | -------- | ----------------------------------------------------------------------------------------- | ----------- |
| T15 | Algorithm confusion (`alg: none`, HS256 signed with the public key) | S      | TB1      | RS256-only allow-list in the verifier                                                     | M2 ✔        |
| T16 | JWKS endpoint swapped by configuration                              | S      | TB1      | JWKS URL derived from the tenant ID; local key file only in dev/test                      | M2 ✔        |
| T17 | New endpoint shipped without an authorization check                 | E      | API      | Startup fails for a `/api/v1` route without an `access` declaration                       | M2 ✔        |
| T18 | Audit table flooded with bad-token attempts                         | D      | TB1/TB5  | Per-IP limit runs before token validation; requests with no credential are not audited    | M2 ✔        |
| T19 | Personal data written into audit metadata                           | I      | TB5      | Key allow-list, code-like values only, DB CHECKs on identifiers                           | M2 ✔        |
| T20 | Synthetic signing keys reach a deployed build                       | S      | —        | ESLint bars `@hr/identity/testing` from runtime code; `.local/` git-ignored; prod refused | M2 ✔        |
