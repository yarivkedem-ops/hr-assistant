# Milestone Implementation Plan

Every milestone ends with: tests run, a QA report in `docs/qa/`, an updated README, an updated traceability matrix, a list of risks and open questions, and **a stop for approval**.

## M0 — Discovery & ADRs (this delivery)

Files: `docs/m0/*`, `docs/adr/*`, `docs/architecture/{overview,threat-model}.md`, `docs/qa/traceability.md`, `README.md`, `SECURITY.md`, `.gitignore`.
Exit: ADR-001, 002 and 012 approved, and the plan approved.

## M1 — Project foundation

- npm workspaces, TS strict, ESLint, Prettier, Vitest; `apps/api` (Fastify) with `/healthz` and a versioned `/api/v1` prefix.
- Config schema with fail-safe provider flags (ADR-010); `.env.example`.
- Structured logger with a redaction allow-list; correlation-ID middleware; uniform error shape; rate limiting.
- `src/ai-providers/interfaces` and `mock` skeleton; `src/hris/interfaces` skeleton (types only).
- Docker Compose for Postgres (dev); migration tooling with a first empty migration plus rollback.
- GitHub Actions: install → lint → typecheck → test → gitleaks.
- Tests: config validation, error format, correlation propagation, log redaction.
  Exit: CI green, `npm test` green.

## M2 — Identity & RBAC

- `src/identity`: JWT validation (ADR-007), test JWKS, synthetic-token factory.
- `src/authorization`: roles, `authorize()`, permission matrix doc.
- `src/audit`: append-only table + migration; denial auditing.
- `GET /api/v1/me` (identity + allowed capabilities only, no HR data yet).
- Negative tests: wrong tenant, guest, wrong aud, expired, tampered, missing scope, ITAdmin → HR data, Auditor write.
  Exit: all authz tests green.

## M3 — Mock HRIS & canonical model

- Canonical model + Zod schemas; `IHRISProvider` + Capability Matrix + `NotSupported`.
- `MockHRISProvider` with synthetic seed (≈20 fictional employees, 3 levels of hierarchy, leave types, balances, requests), `is_mock=true`.
- Provider contract test suite; Identity Mapper wired to the mock.
  Exit: contract tests green; data marked.

## M4 — Leave MVP (API level)

- Leave service, business rules (date validity, overlap, balance; working days and holidays from mock calendar, not hard-coded).
- Endpoints per PRD §9 (me/leave-balances, me/leave-requests, leave-requests, cancel, manager/approvals, approvals/{id}/decision).
- Idempotency, status machine, history preservation, over-balance → HR route, outbox notifications (test sink).
- E2E: request → confirm → pending → manager decision → employee notified; plus all negative cases.

## M5 — Teams UX

- Teams manifest (single tenant, personal scope), bot handlers, Adaptive Cards (leave form, summary/confirm, manager approval, My HR), DEMO banner, he/en strings.
- Orchestrator with Mock AI intent/field extraction, tool registry, redaction, out-of-scope refusal.
- Local emulation tests; card snapshots.

## M6 — Approved HR knowledge

- Knowledge item model (approved/published/valid dates), local fixture corpus (synthetic policies, clearly marked as samples), search, grounded answer with citations, refusal + HR case offer, injection suite.

## M7 — Onboarding

- Templates (sample data), case creation by HR, tasks with owner/due/visibility, reminders to a test sink, overdue detection.

## M8 — Hardening

- Threat model revision, dependency audit, authz sweep, load smoke test, runbooks, readiness report. **No production deployment.**

## Risks

| Risk                                                        | Impact                 | Mitigation                                    |
| ----------------------------------------------------------- | ---------------------- | --------------------------------------------- |
| HRIS turns out to own approvals / lack APIs                 | M4 rework              | Capability matrix + ADR-012 branching         |
| Real Entra claims differ from assumptions (guest detection) | M2 rework              | Isolated validator; confirm with tenant admin |
| Teams SDK churn                                             | M5 rework              | Thin bot layer (ADR-004)                      |
| Stack choice reversed (.NET) after M1                       | M1 redo                | Decide ADR-001 before M1                      |
| Leave rules unknown                                         | Incorrect calculations | Rules are config/data, sample-only, flagged   |
