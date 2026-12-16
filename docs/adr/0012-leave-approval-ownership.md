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
