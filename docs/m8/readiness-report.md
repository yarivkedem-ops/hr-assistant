# Readiness Report — HR Assistant MVP (after M8)

Date: 2026-12-16 · Branch `claude/sleepy-wright-0efthy` · Scope: milestones M0–M8 of the [implementation plan](../m0/implementation-plan.md)

## 1. Recommendation

| Question                                                        | Answer                                                                                                                                                                                |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Is the MVP feature-complete against the plan with mock systems? | **Yes.** Leave (request, confirm, approve, HR exceptions), My HR, approved-knowledge Q&A and onboarding work end to end over the API and in the Teams emulator, in Hebrew and English |
| Is it ready for **production**?                                 | **No.** Production is out of scope (Guide §13) and refused by configuration. The blockers in §4 and the residual risks in §5 are open                                                 |
| What is the next safe step?                                     | A **pilot in a test tenant with synthetic data**, after B1 (app registration), B3 (hosting) and B4 (Teams app). Mock HRIS, mock AI, sample content and the DEMO banner stay on        |

## 2. What exists (evidence)

| Area                 | Delivered                                                                                                                                | Evidence                                                                                  |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Foundation (M1)      | TypeScript/Fastify API, validated configuration, secrets, structured redacted logs, correlation IDs, problem+json errors, migrations, CI | [M1 QA](../qa/m1-qa-report.md)                                                            |
| Identity & RBAC (M2) | Entra v2 validation (single tenant, guests blocked), permission matrix, default deny, append-only audit                                  | [M2 QA](../qa/m2-qa-report.md), [permission matrix](../architecture/permission-matrix.md) |
| HRIS seam (M3)       | Canonical model, capability matrix, Mock HRIS, provider contract suite, identity mapper, derived manager                                 | [M3 QA](../qa/m3-qa-report.md), [model](../architecture/hris-canonical-model.md)          |
| Leave (M4)           | Rules engine, draft → confirm, approvals, HR exceptions, idempotency, outbox                                                             | [M4 QA](../qa/m4-qa-report.md)                                                            |
| Teams (M5)           | SDK-agnostic bot core, Adaptive Cards (he/en, RTL, DEMO banner), orchestrator, manifest, emulator                                        | [M5 QA](../qa/m5-qa-report.md)                                                            |
| Knowledge (M6)       | Approved-only, cited answers or refusal; injection defenses                                                                              | [M6 QA](../qa/m6-qa-report.md), [knowledge](../architecture/knowledge.md)                 |
| Onboarding (M7)      | Sample templates, HR-opened cases, owned tasks, visibility, reminders and overdue notices                                                | [M7 QA](../qa/m7-qa-report.md), [onboarding](../architecture/onboarding.md)               |
| Hardening (M8)       | Route-catalog security sweep, load smoke, dependency audit, CI hardening, runbooks, threat model revision                                | [M8 QA](../qa/m8-qa-report.md), [threat model](../architecture/threat-model.md)           |

Totals at M8: 560 unit/contract/emulation tests and 49 PostgreSQL integration tests, all passing in CI; statement coverage above 95%.

## 3. Approvals

| Item                                   | Status                                                                                                       |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| ADR-001 (stack), ADR-002 (persistence) | Accepted                                                                                                     |
| ADR-003 … ADR-012                      | **Proposed**. Each has an implementation note; they need the named approvers ([ADR index](../adr/README.md)) |
| Milestone decisions M2-1 … M7-7        | Approved by the product owner as implemented                                                                 |

## 4. Blockers before any real-system use

| #   | Blocker                                                  | Blocks                                             | Owner                   |
| --- | -------------------------------------------------------- | -------------------------------------------------- | ----------------------- |
| B1  | Entra app registration, scopes, app roles                | Real sign-in; real-tenant tests                    | Tenant admin            |
| B2  | Guest claim confirmation; Conditional Access/MFA         | Finalizing identity                                | IT / Security           |
| B3  | Hosting: subscription, region, network, egress (ADR-003) | Any deployment                                     | IT                      |
| B4  | Teams bot registration, custom-app policy, org catalog   | The Teams adapter; a real Teams test               | Teams admin             |
| B5  | HRIS is Talexio; API docs, sandbox, service account      | A real HRIS adapter (must pass the contract suite) | HRIS owner              |
| B6  | Leave policy (types, accrual, holidays, routes)          | Real leave rules                                   | HR                      |
| B7  | Onboarding templates and owners                          | Real templates                                     | HR                      |
| B8  | AI vendor (privacy, region, retention)                   | A real AI provider                                 | IT / Security / Privacy |
| B9  | Retention periods and a DPIA                             | Production                                         | DPO / Legal             |
| B10 | Approved knowledge source                                | Real knowledge content                             | HR + IT                 |

## 5. Before production (in addition to §4)

1. Close residual risks R1–R8 in the [threat model](../architecture/threat-model.md#residual-risks-accepted-for-the-mvp-open-before-production): real-tenant and real-Teams tests, external immutable audit, a shared rate-limit store, retention jobs, the remaining HRIS adapter work (R6: timeouts, retries, breaker and transaction guards are in place), AI suites on the chosen provider, and SHA-pinned CI actions.
2. Decide the HR scope source (M2-4); today HR has no record access outside demo configuration.
3. Run a penetration test and a load test on the target hosting, with real latency to the HRIS.
4. Wire the metrics (`METRICS_PORT`, [operations runbook §9](../runbooks/operations.md#9-metrics-and-alerts)) to the chosen monitoring system, create the suggested alerts and assign on-call ownership.
5. Replace every sample (leave types, calendar, templates, knowledge) with HR-approved content, and remove the DEMO markers only once real systems are connected.
6. Collect formal approvals from HR, IT/Security and the DPO (Guide §13).

## 6. Load smoke result (M8)

Built server, local PostgreSQL 16, 4 vCPU and 16 GB RAM, 20 concurrent synthetic users for 20 s, rate limits raised for the run: **42,700 requests (about 2,100 req/s), 0 server errors**. p99 was 13 ms for simple reads, 30 ms for list reads, 46 ms for creating a draft (which reads several HRIS facts and writes to PostgreSQL). `/readyz` stayed 200, and the server used about 380 MB RSS. With the default limits the same load was answered with 429 and no 5xx. This is a smoke test, not a capacity test: the Mock HRIS answers in-process.
