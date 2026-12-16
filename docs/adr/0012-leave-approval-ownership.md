# ADR-0012: Leave approval ownership

- Status: Proposed
- Date: 2026-12-16
- Approver: —

## Context

Guide §8 describes a simulated manager approval in the MVP. Addendum §3.8 forbids a competing approval system once a real HRIS handles approvals.

## Decision (proposed)

- The approval path is selected by **HRIS capability**:
  1. The HRIS supports approve/reject through the API: Teams cards call the adapter, the HRIS records the decision, and HR Assistant audits it.
  2. The HRIS requires human action in its own UI: Teams shows a **deep link** and stores no local decision.
  3. The HRIS has no leave module (unlikely): a local workflow is used **only with HR/IT approval** and a defined sync.
- In the MVP, the Mock HRIS implements case 1 in simulation.
- The bot never approves on behalf of a person. A manager cannot approve their own request, and exception cases (insufficient balance, retroactive dates) route to HR.

## Implementation (M4, 2026-12-16)

Implemented in `src/leave` and `apps/api/src/routes/leave.ts`, with the Mock HRIS simulating case 1. Decisions M4-1, M4-2 and M4-9 apply.

- **Case 1 (HRIS decides through its API):** `POST /approvals/{id}/decision` → `decideLeaveRequest`. The HRIS records the decision and this app audits it and notifies the employee.
- **Case 2 (requires a human in the HRIS):** when the HRIS reports `requires_human_in_hris`, the API returns 501 `NOT_SUPPORTED` with the HRIS `deepLink` and changes nothing. Tested with a capability override.
- **Case 3 (no leave module):** not implemented. It needs HR/IT approval.
- **Exceptions to HR:** over-balance, retroactive, unknown-balance and no-approver requests wait in a local HR review queue before reaching the HRIS (M4-2). HR approval releases the request to the normal manager approval and never approves the leave itself.
- **No self-decision:** blocked in `authorize()` (403) and again by the HRIS contract. A skip-level manager cannot decide.
- **Known limitation:** an approved `no_approver` exception reaches the Mock HRIS with no approver and stays pending. A real HRIS must route it (B5/B6).
