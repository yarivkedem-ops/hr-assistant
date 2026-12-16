# ADR-0003: Hosting and environments

- Status: Proposed (decision deferred until Azure subscription is confirmed)
- Date: 2026-12-16
- Approver: —

## Context

The Azure subscription, region, networking and data-residency requirements are unknown.

## Decision (proposed)

- Package the API as a container image, so the hosting target can be chosen later.
- Candidate target: **Azure Container Apps** (alternative: App Service). Use Key Vault for secrets, Application Insights for telemetry with content logging disabled, and private networking if required.
- Keep three environments, `dev`, `test` and `prod`, with separate app registrations, databases and secrets. dev and test use synthetic data only.
- Make **no deployment of any kind** until an approved ADR revision. **Production requires HR, IT/Security and DPO sign-off** (Guide §13).
- IaC (Bicep or Terraform) is scaffolded in `infra/` without credentials. It is **not applied**.

## Open items

Subscription, region, VNet/Private Endpoint need, RPO/RTO, egress allow-list (Graph, HRIS, AI vendor, Key Vault, telemetry).
