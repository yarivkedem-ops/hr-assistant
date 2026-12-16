# Decisions Requiring Human Approval & Blockers

## A. Needed before M1 — RESOLVED 2026-12-16 (all approved by product owner)

| #   | Decision                       | Recommendation                  | Owner              |
| --- | ------------------------------ | ------------------------------- | ------------------ |
| D1  | Backend stack (ADR-001)        | TypeScript / Node 22 / Fastify  | Product owner + IT |
| D2  | Workflow persistence (ADR-002) | PostgreSQL, workflow/audit only | Product owner + IT |
| D3  | Approve M0 plan and start M1   | —                               | Product owner      |

## B. Needed later (not blocking M1–M5 with mocks)

| #   | Item                                                                                 | Blocks                           | Owner               |
| --- | ------------------------------------------------------------------------------------ | -------------------------------- | ------------------- |
| B1  | Entra tenant ID, single-tenant app registration, scopes, app roles                   | Real-tenant auth test (after M2) | Tenant admin        |
| B2  | Guest-detection claim confirmation, Conditional Access/MFA policy                    | M2 finalization                  | IT/Security         |
| B3  | Azure subscription, region, networking, egress allow-list (ADR-003)                  | Any deployment                   | IT                  |
| B4  | Teams custom-app policy and org-catalog publishing                                   | Real Teams test (after M5)       | Teams admin         |
| B5  | HRIS vendor, API docs, sandbox, service account, modules (leave/approval/onboarding) | Real adapter                     | HRIS owner          |
| B6  | Approved leave types, accrual, holidays, approval routes                             | Real rules (mock uses samples)   | HR                  |
| B7  | Approved onboarding templates and task owners                                        | Real templates                   | HR                  |
| B8  | AI vendor selection (privacy, region, retention, cost)                               | Real AI provider                 | IT/Security/Privacy |
| B9  | Data retention periods, DPIA                                                         | Production                       | DPO/Legal           |
| B10 | Sources of approved HR knowledge (SharePoint site/library)                           | M6 real content                  | HR + IT             |

## C. Never without explicit approval (Guide §13)

Selecting an AI vendor · requesting broad Graph permissions · connecting a real HRIS · writing to an HRIS · inventing leave policy · handling sensitive data · any deployment, especially production.
