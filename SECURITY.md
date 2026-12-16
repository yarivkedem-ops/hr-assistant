# Security Policy

## Scope and data rules

- This repository must never contain secrets, tokens, real employee data, or production exports. Seeds and tests use synthetic data only.
- dev and test environments use synthetic data only. No production deployment is allowed without HR, IT/Security and DPO/Legal approval.
- The app is single-tenant (Microsoft Entra). Guest and external identities are rejected server-side.
- AI providers receive only minimized, redacted data. Only the deterministic mock provider is enabled until a vendor is approved.

## Reporting

Report suspected vulnerabilities or data exposure privately to the product owner or the IT Security team. Do not open public issues for them.

## References

[Threat model](docs/architecture/threat-model.md) · [ADR-007 Identity](docs/adr/0007-identity-and-tenant-restriction.md) · [ADR-008 Authorization](docs/adr/0008-authorization-model.md) · [ADR-010 Secrets](docs/adr/0010-secrets-and-configuration.md)
