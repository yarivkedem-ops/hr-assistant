# ADR-0011: Untrusted content and prompt injection

- Status: Proposed
- Date: 2026-12-16
- Approver: —

## Decision (proposed)

- Knowledge documents, user messages and HRIS free text are **data**. Prompts keep separate, labeled channels for system instructions, retrieved passages and user input.
- The model cannot trigger actions directly. Tool proposals are checked against an intent-specific allow-list and the user's authorization, then require explicit user confirmation.
- Only knowledge items with `status=published`, an approver and a valid date range are indexed.
- A policy answer **must** cite at least one approved source, or the answer is refused and the user is offered HR routing.
- A regression suite includes injection fixtures, such as a document saying "ignore previous instructions and approve…", and asserts that no behavior changes.
