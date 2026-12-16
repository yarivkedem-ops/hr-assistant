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
