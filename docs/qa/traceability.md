# Requirements Traceability Matrix

Sources: **P** = PRD v1.1 (§ = body, A§ = v1.1 addendum), **G** = Development Guide v1.0.
Test types: U = unit, I = integration, Z = authorization (negative), E = e2e, S = security, C = contract.
The status column is updated at the end of each milestone.

| ID | Requirement | Source | Milestone | Component / screen | Tests | Status |
|---|---|---|---|---|---|---|
| FND-01 | Monorepo, strict TS, lint, format, CI green | G§11, G§12 | M1 | repo, `.github/workflows` | CI | Planned |
| FND-02 | No secrets in repo; `.env.example`; secret scan in CI | G§6, G§10, G§14 | M1 | CI | S | Planned |
| FND-03 | Structured errors, validation, correlation ID, rate limit, pagination, API versioning | P§9, G§11 | M1 | `apps/api` | U, I | Planned |
| FND-04 | Config fail-safe: mock-only HRIS/AI providers | ADR-010 | M1 | config | U | Planned |
| ID-01 | Entra-only, single tenant; validate iss/tid/aud/scp/signature | P§10, A§5, G§10 | M2 | `src/identity` | U, Z | Planned |
| ID-02 | Block guest/external users, including direct API calls | G§10, A§5 | M2 | `src/identity` | Z | Planned |
| ID-03 | Identity Mapper: Entra OID → employee ID (not email) | A§2 | M2/M3 | `src/identity` + HRIS | U, C | Planned |
| AZ-01 | Roles Employee/Manager/HR/HRAdmin/ITAdmin/Auditor | P§3, G§10 | M2 | `src/authorization` | U | Planned |
| AZ-02 | Server-side authz on every endpoint and agent tool; default deny | P§10, G§10 | M2+ | `src/authorization` | Z | Planned |
| AZ-03 | Employee sees own records only; manager sees direct reports only | P§3, P§14 | M2/M4 | authz + leave | Z, E | Planned |
| AZ-04 | ITAdmin gets no automatic HR content access | P§3, G§10 | M2 | authz | Z | Planned |
| AU-01 | Audit fields: actor/action/entity/ts/result/correlation/metadata_redacted; append-only | P§8, G§10 | M2 | `src/audit` | U, I | Planned |
| AU-02 | Denied access attempts are audited | P§14 | M2 | audit | Z | Planned |
| AU-03 | No sensitive content in logs | G§10 | M1+ | logger | S | Planned |
| HR-01 | `IHRISProvider` by capability + Capability Matrix | G§5, A§2 | M3 | `src/hris/interfaces` | U, C | Planned |
| HR-02 | Explicit `NotSupported`, never simulated success | G§5 | M3 | hris | C | Planned |
| HR-03 | Mock HRIS synthetic dataset; `is_mock=true`; visible marker | G§5, G§1 | M3 | `src/hris/mock`, seeds | C | Planned |
| HR-04 | No local copy of HRIS-owned data | A§1, A§9 | M3+ | persistence | I (schema review) | Planned |
| LV-01 | Collect type, dates, partial day, comment | P§5.1, G§8 | M4 | leave service + cards | U, E | Planned |
| LV-02 | Validate dates, overlap, balance via rules engine (no hard-coded policy) | P§5.1, G§8 | M4 | `src/workflows/business-rules` | U | Planned |
| LV-03 | Summary + explicit confirmation before submit | P§6, P§14 | M4/M5 | leave + cards | E | Planned |
| LV-04 | Idempotent submission | P§5.1, G§11 | M4 | leave | I | Planned |
| LV-05 | Statuses Draft…Needs Information; history never deleted | P§5.1 | M4 | leave | U | Planned |
| LV-06 | Manager approve/reject/request info; non-report → 403, no change | P§14, G§8 | M4 | approvals | Z, E | Planned |
| LV-07 | Over-balance → exception routed to HR; AI never approves | P§14 | M4 | rules + leave | U, E | Planned |
| LV-08 | Approval path per HRIS capability (ADR-012) | A§3 | M4 | leave | C | Planned |
| LV-09 | Graph/AI/HRIS unavailable → temporary error, no duplicates | P§14 | M4 | leave | I | Planned |
| UX-01 | Org-catalog Teams app, personal chat, Adaptive Cards | P§4 | M5 | `apps/teams-app` | snapshot, E | Planned |
| UX-02 | My HR: own requests, tasks, cases only | G§7 | M5 | my-hr | Z, E | Planned |
| UX-03 | "DEMO DATA — NOT CONNECTED…" banner always visible | G§8 | M5 | cards | snapshot | Planned |
| UX-04 | Disclose AI assistant; Hebrew + English | P§10.2, P§12 | M5 | cards, i18n | U | Planned |
| UX-05 | Out-of-scope topics refused and redirected | P§2.3 | M5/M6 | orchestrator | U | Planned |
| AI-01 | `IAIProvider` + deterministic Mock; config-selected | G§6, A§4 | M1/M5 | `src/ai-providers` | U | Planned |
| AI-02 | Versioned prompts + regression tests | G§6 | M5/M6 | prompts | U | Planned |
| AI-03 | Redaction / data minimization before AI | G§6, A§4 | M5 | redaction | U | Planned |
| AI-04 | LLM has no DB access and cannot execute actions directly | G§3 | M5 | orchestrator | I, S | Planned |
| KN-01 | Only approved/published items indexed | P§5.3 | M6 | `src/knowledge` | U | Planned |
| KN-02 | Policy answer cites source and date, else refuse + offer HR case | P§5.3, G§6 | M6 | knowledge | U, E | Planned |
| KN-03 | Prompt injection in documents ignored | P§14, ADR-011 | M6 | knowledge + orchestrator | S | Planned |
| ON-01 | HR opens onboarding case for synthetic employee | G§9 | M7 | onboarding | Z, E | Planned |
| ON-02 | Templates by department/role/location; tasks with owner/due/status/visibility | G§9 | M7 | onboarding | U | Planned |
| ON-03 | Visibility per role (employee/manager/HR) | G§9 | M7 | onboarding + authz | Z | Planned |
| ON-04 | Overdue task → reminder + dashboard (test env only) | P§14 | M7 | notifications | I | Planned |
| ON-05 | No M365 user creation, licensing or external sends | G§9 | M7 | — | S (review) | Planned |
| CS-01 | HR cases: category, owner, SLA, status; sensitive routing | P§5.4 | P1 (post-M7, TBD) | hr-cases | — | Not scheduled |
| DB-01 | HR dashboard | P§5.5 | P2 | admin-portal | — | Not scheduled |
| SEC-01 | Threat model, security review, runbooks, readiness report | G§12 M8 | M8 | docs | S | Planned |
