# Architecture Overview

Status: **Proposed (M0)**. See [ADR index](../adr/README.md).

## 1. Principles

- The **HRIS is the source of truth** for employees, managers, employment status, balances and, when it supports them, leave requests and approvals. HR Assistant does not keep a competing copy.
- The **LLM is not a source of truth** and never writes. It classifies intent and extracts fields. Every business action goes through an authenticated business service that runs authorization, validation, explicit user confirmation, idempotency and audit.
- **Deterministic code** decides eligibility. People make decisions that affect employees.
- The system serves **one Entra tenant and internal members only**. Guests and external users are blocked server-side.
- **Synthetic data only** until a real HRIS is connected and approved.

## 2. Component diagram

```mermaid
flowchart TB
  subgraph Teams["Microsoft Teams (org catalog only)"]
    U[Employee / Manager / HR] -->|chat, Adaptive Cards| BOT[Teams app / bot surface]
  end

  BOT -->|Entra SSO token| ID

  subgraph API["HR Assistant API (single tenant)"]
    ID[Identity<br/>issuer · tid · aud · scp · signature · guest block]
    AUTHZ[Authorization<br/>RBAC + ownership + manager scope]
    ORCH[Agent Orchestrator<br/>intent → approved tool registry<br/>NO DB access]
    SVC[Business Services<br/>Leave · Onboarding · HR Cases · Knowledge · Notifications]
    RULES[Business Rules<br/>deterministic]
    AUDIT[Audit + Correlation + Idempotency]
    ID --> AUTHZ --> ORCH
    ORCH -->|tool call w/ user context| SVC
    AUTHZ --> SVC
    SVC --> RULES
    SVC --> AUDIT
  end

  ORCH -->|redacted, minimal data| AIP[[IAIProvider]]
  AIP --> MOCKAI[Mock AI Provider<br/>deterministic]
  AIP -.future, gated.-> REALAI[(Approved AI vendor)]

  SVC --> HRISP[[IHRISProvider<br/>capability matrix · NotSupported]]
  HRISP --> MOCKH[Mock HRIS<br/>synthetic, is_mock=true]
  HRISP -.future, gated.-> REALH[(Company HRIS)]

  SVC --> DB[(PostgreSQL<br/>workflow state · correlation IDs<br/>queues · audit — no HRIS copy)]
  SVC --> KN[[Knowledge source<br/>approved content only<br/>treated as untrusted data]]
  KN -.future.-> SP[(SharePoint)]
```

## 3. Trust boundaries

| #   | Boundary                         | Control                                                                                                                      |
| --- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| TB1 | Teams client → API               | Entra JWT validation; tenant allow-list (exactly one tenant); guest/external block                                           |
| TB2 | API → AI provider                | Data minimization and redaction; no secrets or PII in prompts; output treated as untrusted; tools limited by intent and role |
| TB3 | API → HRIS                       | Adapter is the only caller; service account with least privilege; read-only first                                            |
| TB4 | Knowledge content → Orchestrator | Document text is data, never instructions; only approved and published items are indexed                                     |
| TB5 | API → DB                         | Only business services hold DB access; audit table is append-only for application roles                                      |

## 4. Request flow (leave, MVP)

1. Teams sends the message with the user's Entra token.
2. Identity validates the token, and the Identity Mapper resolves the Entra Object ID to an HRIS employee ID. Email is never used as the key.
3. The Orchestrator uses `IAIProvider.classifyIntent` / `extractStructuredFields` to propose fields.
4. The Leave Service reads the balance and policy through `IHRISProvider`. Business Rules runs the approved complementary checks.
5. The user sees a summary card and explicitly confirms. Submission carries an idempotency key.
6. The Leave Service calls `createLeaveRequest` through the adapter, or `NotSupported` leads to a deep link or HR task.
7. A correlation ID and an Audit Event are recorded, and notifications go to the approver.
8. The approver decides in the HRIS. In the MVP the Mock HRIS simulates this, and the decision is audited.
