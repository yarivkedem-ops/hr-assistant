# HRIS Canonical Model, Capability Matrix and Mock Dataset (ADR-006)

Code: [`src/hris`](../../src/hris). Contract suite: [`tests/contract/hris-contract.ts`](../../tests/contract/hris-contract.ts). Last update: **M3, 2026-12-16**.

> **DEMO DATA ONLY.** No real HRIS is connected. Every record below is fictional and carries `isMock: true`. Leave types, entitlements and the calendar are **samples, not company policy** (blocker B6).

## 1. Canonical model

Every object carries `externalSystemId`, `externalRecordId` and `isMock`. These objects are read from the HRIS on demand and are **never stored** by this application (ADR-002). The Zod schemas in `src/hris/model/canonical.ts` are the source of truth.

| Object                 | Key fields                                                                                                                                                                 |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Employee`             | `employeeId`, `entraObjectId` (nullable for pre-hires), `displayName`, `jobTitle`, `departmentId`, `departmentName` (he/en), `managerId`, `employmentStatus`, `hireDate`   |
| `EmployeeRef`          | `employeeId`, `employmentStatus`. This is the Identity Mapper's answer                                                                                                     |
| `ManagerRelation`      | `employeeId`, `managerId`, `relation: direct`                                                                                                                              |
| `EmploymentStatusInfo` | `status` (`pre_hire`, `active`, `on_leave`, `terminated`), `effectiveFrom`                                                                                                 |
| `LeaveType`            | `leaveTypeId`, `name` (he/en), `unit`, `allowsPartialDay`, `tracksBalance`, `minNoticeDays`, `maxConsecutiveDays`, `allowsNegativeBalance`, `requiresApproval`, `isSample` |
| `LeaveBalance`         | `entitlement`, `used`, `pending`, `available` (= entitlement − used − pending), `periodStart`/`periodEnd`, `asOf`                                                          |
| `LeaveCalendar`        | `workingWeekdays` (ISO 1–7), `holidays` (date, name, `halfDay`), `isSample`                                                                                                |
| `LeaveRequest`         | `leaveRequestId`, `employeeId`, `leaveTypeId`, `startDate`, `endDate`, `partialDay`, `quantity` (computed by the HRIS), `status`, `approverId`, `comment`, `history[]`     |

Leave statuses: `draft` (this application only, before confirmation), `pending_approval`, `needs_information`, `approved`, `rejected`, `cancelled`. History is append-only. Each entry records `at`, `actorEmployeeId`, `action`, `toStatus` and an optional `comment`.

**Deliberately absent:** email (never an identity key), national ID, salary, address, personal phone, date of birth, and any health detail of sick leave. Free-text comments are passed through to the HRIS. The logger redacts them (`*.comment`), and they are never stored or audited.

Onboarding objects (`OnboardingCase`/`Task`) are defined in M7, where onboarding is this application's own workflow.

## 2. Provider interface and capabilities

| Capability              | Operations                                      | Mock                          |
| ----------------------- | ----------------------------------------------- | ----------------------------- |
| `identity.resolve`      | `getEmployeeByIdentity(oid)`                    | ✔                             |
| `employee.read`         | `getEmployee`                                   | ✔                             |
| `manager.read`          | `getManager`, `listDirectReports`               | ✔                             |
| `employmentStatus.read` | `getEmploymentStatus`                           | ✔                             |
| `leave.balances.read`   | `getLeaveBalances`                              | ✔                             |
| `leave.policies.read`   | `getLeavePolicies`                              | ✔                             |
| `leave.calendar.read`   | `getLeaveCalendar`                              | ✔                             |
| `leave.request.create`  | `createLeaveRequest` (idempotency key required) | ✔                             |
| `leave.request.read`    | `getLeaveRequest`, `listLeaveRequests`          | ✔                             |
| `leave.request.cancel`  | `cancelLeaveRequest` (idempotency key required) | ✔                             |
| `leave.request.decide`  | `decideLeaveRequest` (idempotency key required) | ✔ (ADR-012 case 1, simulated) |
| `onboarding.read/write` | `getOnboardingCapabilities`                     | ✘ `not_supported`             |

Rules every provider follows, enforced by the contract suite:

- An unsupported capability returns `not_supported` and **never** simulates success. `requires_human_in_hris` returns `not_supported` with code `requires_human_in_hris` and a `deepLink` (ADR-012 case 2).
- Methods do not throw for expected outcomes. They return `not_found`, `conflict`, `rejected` (with a code), `unavailable` or `timeout` (both retryable).
- Writes require an idempotency key. A retry with the same key returns the original result, and the same key with a different body returns `conflict` / `idempotency_key_reused`.
- Only the routed approver may decide, and never the request's owner. Only the owner may cancel a pending request, or an approved one that has not started yet.
- Results are copies: callers cannot change the system of record by mutating them.

## 3. Mock dataset

Three hierarchy levels and 22 fictional people. Every name ends in "(demo)". Object IDs marked † are the ones `npm run dev:token -- mint --oid …` and the tests use.

| Employee       | Name (demo)  | Title                  | Department  | Manager | Status     | Entra oid            |
| -------------- | ------------ | ---------------------- | ----------- | ------- | ---------- | -------------------- |
| E-1001         | Ronit Avidan | Chief Executive        | Management  | —       | active     | generated            |
| E-1002         | Eitan Barak  | Head of Operations     | Operations  | E-1001  | active     | `7777…` † (Manager)  |
| E-1003         | Michal Dror  | Head of Finance        | Finance     | E-1001  | active     | generated            |
| E-1004         | Yael Hadar   | Head of People & HR    | People & HR | E-1001  | active     | `3333…` † (HRAdmin)  |
| E-1005         | Omer Kedar   | Head of IT             | IT          | E-1001  | active     | generated            |
| E-1011         | Noa Levin    | Operations Coordinator | Operations  | E-1002  | active     | `1111…` † (Employee) |
| E-1012…1015    | four staff   | Operations roles       | Operations  | E-1002  | active     | generated            |
| E-1016         | Tamar Ronen  | Operations Planner     | Operations  | E-1002  | on_leave   | generated            |
| E-1021, E-1023 | two staff    | Finance roles          | Finance     | E-1003  | active     | generated            |
| E-1022         | Hila Tal     | Internal Controller    | Finance     | E-1003  | active     | `5555…` † (Auditor)  |
| E-1031         | Maya Vardi   | HR Business Partner    | People & HR | E-1004  | active     | `2222…` † (HR)       |
| E-1032, E-1033 | two staff    | HR roles               | People & HR | E-1004  | active     | generated            |
| E-1041         | Ben Zohar    | Systems Administrator  | IT          | E-1005  | active     | `4444…` † (ITAdmin)  |
| E-1042, E-1043 | two staff    | IT roles               | IT          | E-1005  | active     | generated            |
| E-1051         | Keren Dagan  | Operations Coordinator | Operations  | E-1002  | pre_hire   | none                 |
| E-1052         | Asaf Eliav   | Financial Analyst      | Finance     | E-1003  | terminated | `8888…` † (refused)  |

`6666…` is the guest identity, which the Mock HRIS does not know. Assigned app roles (HR, HRAdmin, ITAdmin, Auditor) still come from the token, never from the HRIS (ADR-008).

**Sample leave types:** `vacation` (requires approval, half days allowed, 3 days' notice, at most 21 days), `sick` (auto-approved, no health detail), `unpaid` (requires approval, no balance, 14 days' notice).
**Sample calendar:** Sunday–Thursday working week. The holidays are made-up dates named "Sample holiday A–D", and 31 Dec 2026 is a half-day eve.
**Seed requests:** LR-0001 to LR-0010, covering every status. Examples: pending requests for E-1012 and E-1013 (approver E-1002), a request needing information for E-1014, and E-1002's own request routed to E-1001.

Test hooks (the mock only): `now` (clock), `capabilities` (switch a capability to `not_supported` or `requires_human_in_hris`), and `faults` (`unavailable`/`timeout` per operation).
