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
- **Case 2 (requires a human in the HRIS):** see "Case 2 in full" below.
- **Case 3 (no leave module):** not implemented. It needs HR/IT approval.
- **Exceptions to HR:** over-balance, retroactive, unknown-balance and no-approver requests wait in a local HR review queue before reaching the HRIS (M4-2). HR approval releases the request to the normal manager approval and never approves the leave itself.
- **No self-decision:** blocked in `authorize()` (403) and again by the HRIS contract. A skip-level manager cannot decide.
- **Known limitation:** an approved `no_approver` exception reaches the Mock HRIS with no approver and stays pending. A real HRIS must route it (B5/B6).

## Case 2 in full (2026-12-21)

Talexio is the HRIS (B5). Its public help pages describe leave being approved in the Talexio interface; whether its API can record a decision is not yet known (question T-5). Case 2 therefore works end to end before the adapter exists.

- **Where the mode comes from:** `HRIS_APPROVAL_URL` (an `https://` address, for example the Talexio approvals page) puts every decision in the HRIS, whatever the adapter supports. When it is unset, the adapter's capability for `leave.request.decide` decides: `supported` → case 1, `requires_human_in_hris` → case 2 with the adapter's link, `not_supported` → no decisions here.
- **API:** `GET /manager/approvals` returns `decision: { mode: 'in_app' | 'in_hris' | 'not_supported', deepLink? }` beside the items, so a client knows before it offers any button. `POST /approvals/{id}/decision` in case 2 returns 501 `requires_human_in_hris` with the link, after the authorization checks (a non-report still gets 404) and before any HRIS write or event.
- **Teams:** the approvals card still lists the pending requests, so the manager sees what is waiting, but shows no note field or decision buttons. It explains that decisions are made in the HR system and offers one "Decide in the HR system" link (Hebrew and English).
- **Links:** only plain `https://` addresses are ever passed on or shown. A link from the adapter that is not https is dropped (`deepLink: null`), and the card then shows the explanation without a button.
- **No local decision is stored** in case 2. The HRIS stays the system of record.
- **Status sync:** every request this app sends to the HRIS while it waits for a decision is followed in `hr.leave_status_watch` (request ID, employee ID and last seen status only). `LeaveStatusSync` re-reads each one every `LEAVE_STATUS_SYNC_INTERVAL_MS` (5 min) and tells the employee when the status changes: approved, not approved, information requested, or cancelled in the HR system. A final status, a request the HRIS no longer knows, or one still undecided after 180 days stops the follow-up.
  - HRIS calls run outside any database transaction (threat model R6); each check leases the row, so a crash only delays it, and `SKIP LOCKED` keeps two instances from checking the same request.
  - The status is recorded with compare-and-set in the same transaction as the notification. A decision or cancellation made in this app records the new status too, so the sync never repeats a notification.
  - Webhooks from the HRIS (question T-8) could replace the polling later; the notification path stays the same.
