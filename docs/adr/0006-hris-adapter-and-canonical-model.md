# ADR-0006: HRIS adapter and canonical model

- Status: Proposed
- Date: 2026-12-16
- Approver: —

## Context

An HRIS exists, but its vendor and API are unknown. Endpoints, field names and capabilities must not be invented (addendum §7).

## Decision (proposed)

- A **canonical model** with the minimum fields needed: `Employee`, `ManagerRelation`, `EmploymentStatus`, `LeaveType`, `LeaveBalance`, `LeaveRequest`, `Approval` and `OnboardingCase/Task`. Each object carries `externalSystemId` and `externalRecordId`.
- An **`IHRISProvider`** grouped by capability. Guide §5 lists the methods: identity mapping, employee, manager, status, balances, policies, calendar, and create, get and cancel for leave requests, plus onboarding.
- **`getCapabilities()`** returns a Capability Matrix (`supported | notSupported | requiresHumanInHRIS`, with an optional `deepLink`). Services check it before acting.
- An unsupported call returns an explicit **`NotSupported`** result and never simulates success.
- The **Identity Mapper** maps Entra Object ID to employee ID. Email is never used as the key.
- **MockHRISProvider** uses synthetic employees, hierarchy, leave types, balances and requests. Every record carries `is_mock: true`, and the API adds an `X-Data-Environment: MOCK` marker.
- A shared **contract test suite** runs against every provider implementation, so a future real adapter must pass the same tests.
- Real-adapter rules for later: retries with backoff, rate-limit handling, pagination, dead-letter handling, reconciliation, read-only first.

## Consequences

Business modules depend only on the interface and the canonical model.
