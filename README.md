# HR Assistant

An internal operational HR assistant for Microsoft Teams. It handles leave requests, approvals, onboarding checklists, approved-policy Q&A and HR cases, for employees of a **single Microsoft Entra tenant**.

> **DEMO / DEVELOPMENT ONLY.** No HRIS and no AI provider are connected. All employee data is synthetic and marked `is_mock=true`. No production deployment has been approved.

## Status

| Milestone | State |
|---|---|
| M0 Discovery & ADRs | **Delivered, awaiting approval** |
| M1–M8 | Not started |

## Key documents

- [Discovery findings](docs/m0/findings-report.md)
- [Architecture overview](docs/architecture/overview.md) · [Threat model](docs/architecture/threat-model.md)
- [ADRs](docs/adr/README.md)
- [Implementation plan](docs/m0/implementation-plan.md)
- [Decisions & blockers](docs/m0/decisions-and-blockers.md)
- [Traceability matrix](docs/qa/traceability.md) · [QA reports](docs/qa/)

## Non-negotiables

- The HRIS is the source of truth. This app stores only workflow state, correlation IDs, queues and audit.
- The LLM never touches the database or executes business actions. Every action is authorized, validated, confirmed by the user, idempotent and audited.
- Eligibility is decided by deterministic rules, and humans make employment decisions.
- No secrets, real employee data or production data in this repository.

Build and run instructions will be added in M1.
