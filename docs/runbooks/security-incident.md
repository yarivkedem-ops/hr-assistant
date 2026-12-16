# Runbook — Security Incidents

First steps for the test environment. Escalate to IT/Security and, for personal data, the DPO. The system holds **synthetic data only**, but treat every incident as if it held real data: the procedures must already work before production.

## Suspected leaked or stolen user token

1. Tokens are short-lived Entra access tokens. Ask the tenant admin to revoke the user's sessions (B1). This app keeps no sessions of its own.
2. Find what the token was used for: `SELECT * FROM hr.audit_event WHERE actor_id = '<oid>' AND occurred_at > '<since>' ORDER BY seq;`
3. Writes are all audited (leave create, confirm, cancel and decide; exceptions; onboarding). Reads of HR content are not audited individually, except audit-log reads. Use correlation IDs to join to the logs.

## Suspected leaked development signing key (`.local/`)

A local key set is accepted only when `AUTH_JWKS_FILE` is set, and that is refused unless `APP_ENV` is `dev` or `test`. Rotate it with `npm run dev:token -- init --force`, restart the API, and confirm that no shared environment has `AUTH_JWKS_FILE` set.

## Leaked database credentials

Rotate the role password (`hr_app` or `hr_migrator`), update the secret file or variable, and restart. `hr_app` cannot alter the schema or delete audit events; the integration tests verify this.

## Unexpected denials or token rejections spike

Use the "denials by reason" query in [operations.md](operations.md#3-audit-queries-auditor-role-or-the-dba-with-the-owner-role). `bad_signature` or `wrong_issuer` from many anonymous callers means probing: the per-IP rate limit applies before token validation. `key_source_unavailable` points to an Entra or network problem, not an attack.

## Possible data leak through a response

1. Reproduce with the reported correlation ID.
2. Run the security sweep (`npx vitest run tests/unit/security-sweep.test.ts`). It calls every registered route as employee, ITAdmin and Auditor against other people's records.
3. Add a failing case to the sweep before fixing anything.

## Prompt-injection or bad-answer report (knowledge)

1. Check which item and version the answer cited (the card shows them).
2. If an approved item contains instruction-like text, it should have been quarantined. Add the phrase to `looksLikeInstruction` together with a test, then ask HR to correct the item.
3. To withdraw an item, set its status to `retired` or end its validity (`validTo`). It disappears from answers at the next index build (daily).

## Never do during an incident

Turn on body logging, copy production data into a test environment, disable authorization or audit "temporarily", or connect a real HRIS or AI vendor without the approvals in Guide §13.
