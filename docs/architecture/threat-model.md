# Threat Model — Initial (M0)

Method: STRIDE over the trust boundaries in [overview.md](overview.md#3-trust-boundaries). This version will be revised in M2, M6 and M8.

| #   | Threat                                                             | STRIDE | Boundary | Mitigation (ADR)                                               | Verified in                            |
| --- | ------------------------------------------------------------------ | ------ | -------- | -------------------------------------------------------------- | -------------------------------------- |
| T1  | Token from another tenant or a guest accepted                      | S      | TB1      | tid/iss allow-list, guest claim check (007)                    | M2 Z-tests                             |
| T2  | Forged or expired token                                            | S      | TB1      | JWKS signature, exp/nbf, aud (007)                             | M2                                     |
| T3  | Employee reads a peer's request by ID (IDOR)                       | I      | API      | per-record authorize() (008)                                   | M2/M4                                  |
| T4  | Manager approves a non-report or their own request                 | E      | API      | relation check from HRIS, self-approval block (008, 012)       | M4                                     |
| T5  | Prompt injection via a document or user message triggers an action | E/T    | TB2, TB4 | tool allow-list, confirmation, channel separation (005, 011)   | M5/M6                                  |
| T6  | PII sent to an AI vendor                                           | I      | TB2      | redaction, mock-only config (005, 010)                         | M5                                     |
| T7  | Duplicate submissions on retry                                     | T      | API→HRIS | idempotency keys (009)                                         | M4                                     |
| T8  | Audit tampering                                                    | R/T    | TB5      | append-only grants (009)                                       | M2                                     |
| T9  | Secrets leaked in repo or logs                                     | I      | —        | gitleaks, log redaction (010)                                  | M1 ✔ verified                          |
| T10 | Sensitive data shown in group or channel context                   | I      | Teams    | personal scope only (004)                                      | M5                                     |
| T11 | ITAdmin reads HR content                                           | E      | API      | no implicit role grant (008)                                   | M2                                     |
| T12 | Mock data mistaken for real data                                   | —      | UI       | is_mock, banner, header (006); DB marker + readiness gate (M1) | M1 partial, M3/M5                      |
| T13 | Request flooding or abuse                                          | D      | TB1      | rate limiting (FND-03)                                         | M1 ✔ verified (per IP; per user in M2) |
| T14 | Hallucinated policy answer                                         | —      | TB2      | mandatory citation or refusal (011)                            | M6                                     |
