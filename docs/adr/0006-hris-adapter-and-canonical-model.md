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

## Implementation (M3, 2026-12-16)

Implemented in `src/hris`. The model, capability matrix and mock dataset are documented in [hris-canonical-model.md](../architecture/hris-canonical-model.md). The status stays **Proposed** until the product owner approves; decisions M3-1 to M3-5 are in [decisions-and-blockers.md §D](../m0/decisions-and-blockers.md#d-m3-decisions--resolved-2026-12-16).

- The canonical model is defined as Zod schemas. Email is not a field, let alone a key.
- `HRISProvider` covers the Guide §5 operations, plus `listDirectReports` (needed to derive Manager) and `decideLeaveRequest` (ADR-012 case 1). Failures are results with machine codes; nothing is thrown for expected outcomes.
- `MockHRISProvider` holds in-memory synthetic data: a private copy per instance, deep-copied results, `isMock: true` everywhere, writes that require idempotency keys, an append-only history, a state machine, and the quantity of working days computed from the sample calendar. Test hooks: clock, capability overrides, fault injection.
- `createHRISProvider` is the only place that knows concrete providers. Configuration accepts `mock` only.
- **Identity Mapper** (`src/identity/identity-mapper.ts`) maps oid → employee on every request, with no cache. An HRIS outage leaves the actor unlinked (`unavailable`), so record access is denied rather than guessed. A terminated person is refused (decision M3-1).
- **Derived Manager:** `hrisRelationships()` answers `directReport` from `getManager` and `listDirectReports`. `unavailable` or `timeout` makes `authorize()` deny; `not_found` or `not_supported` means "no relation".
- **Contract suite** (`tests/contract/hris-contract.ts`) is provider-agnostic. A real adapter supplies a fixture and must pass the same suite. Mutation checks confirmed that it catches broken idempotency and self-approval.

## Resilience layer (2026-12-21)

`buildHRISProvider` wraps the configured adapter in `ResilientHRISProvider` (`src/hris/resilience`): a per-attempt time limit, retries with backoff for reads only, a circuit breaker, and thrown errors reported as `unavailable`. Adapters do not implement these themselves and cannot opt out. `createHRISProvider` still returns the raw adapter, for tests of adapter behaviour. The contract suite runs on both the raw mock and the wrapped mock. Details and defaults: [threat model, HRIS call resilience](../architecture/threat-model.md#hris-call-resilience-r6-partly-closed-2026-12-21).
