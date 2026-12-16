# ADR-0007: Identity and tenant restriction

- Status: Proposed
- Date: 2026-12-16
- Approver: —

## Decision (proposed)

- Entra ID is the only identity provider. A single-tenant app registration (to be created by a tenant admin, not by us).
- The backend validates the signature through JWKS, `iss` (for the configured tenant only), `tid` equal to the configured tenant ID, `aud`, the required `scp`/`roles`, `exp`/`nbf` (with clock skew), and the token version.
- **Guest/external block:** reject a token when the `acct` claim marks a guest (`acct` = 1) or when `idp` is present and differs from the tenant issuer. Optionally also check `userType` through Graph later, behind an ADR.
- No local accounts and no anonymous access. Each request gets a fresh authorization context, with nothing cached longer than the token lifetime.
- **Testing:** a local test JWKS signs synthetic tokens for internal, guest, wrong-tenant, wrong-audience, expired and tampered cases. **Validation against a real tenant is a gated later step.**

## Open items

Tenant ID, app registration, required scopes, whether Conditional Access/MFA is enforced at the tenant, and the claim used to detect guests (confirm with the tenant admin).

## Implementation (M2, 2026-12-16)

Implemented in `src/identity` and enforced for every `/api/v1` route by `apps/api/src/plugins/access-control.ts`. The status stays **Proposed** until IT/Security approve; open choices are listed in [decisions M2-1…M2-9](../m0/decisions-and-blockers.md#c-m2-decisions--resolved-2026-12-16).

- Library: `jose` (pinned). RS256 only; `none`, HMAC and other algorithms are refused.
- Checks: signature against the tenant's JWKS, `iss` = `https://login.microsoftonline.com/{tid}/v2.0`, `tid`, `aud`, `ver` = `2.0`, `exp`/`nbf` with configurable skew (default 120 s, max 300 s), `iat` no older than 24 h, `oid` is a GUID, and the required delegated scope in `scp`.
- Rejected outright: guests (`acct=1`), external identities (`idp` other than this tenant), app-only tokens (`idtyp=app`, or `roles` without `scp`).
- The JWKS URL is **derived** from the tenant ID, not configured. A local JWKS file (`AUTH_JWKS_FILE`) is accepted only when `APP_ENV` is `dev` or `test`, for synthetic tokens.
- Tokens are read only from the `Authorization: Bearer` header (never a query string or cookie) and are never logged.
- Responses: 401 for invalid tokens, 403 for guest/external/app-only/missing scope, 503 if keys are unreachable. The reason is logged and audited, never returned to the client.
- Tests: `tests/unit/identity.test.ts` and `tests/unit/api-auth.test.ts` (wrong tenant, guest, wrong audience, expired, not yet valid, tampered, forged, unknown key, algorithm confusion, missing claims, missing scope, app-only).
- Not yet validated against a real tenant (blocked on B1/B2).
