# ADR-0005: AI provider abstraction

- Status: Proposed
- Date: 2026-12-16
- Approver: —

## Context

No AI vendor is selected (PRD v1.1). Vendor selection needs IT, Security and Privacy approval (Guide §13).

## Decision (proposed)

An `IAIProvider` interface:

- `classifyIntent(input, ctx)` → `{ intent, confidence }` from a closed enum of supported intents (out-of-scope intents included).
- `extractStructuredFields(input, schema, ctx)` → a typed, Zod-validated object.
- `generateGroundedAnswer(question, passages[], ctx)` → `{ answer, citations[], confidence }`, or `{ refusal }`.
- `proposeToolCall(input, allowedTools[], ctx)` (optional): returns a _proposal_ only. Execution happens in the Orchestrator after authorization and user confirmation.

Every call has a timeout, cancellation and structured errors. Provider and model are chosen by **per-environment configuration**, with no model names in business code.

**MockAIProvider** is deterministic (rule and keyword based, with fixtures) and is the only provider until a vendor ADR is approved.

Prompts are versioned files under `src/agent-orchestrator/prompts/` and covered by regression tests.

A **redaction layer** runs before any provider call and passes internal IDs instead of names and email addresses.

If AI is unavailable or uncertain, the system falls back to structured forms or HR routing. Workflows never depend on the LLM.

## Consequences

The system can run end-to-end with no LLM, which also satisfies the PRD §15 note on launching without an LLM.

## Implementation (M5, 2026-12-16)

`src/agent-orchestrator`: `Orchestrator.route(message)` redacts the text, asks the provider for an intent (3 s timeout) and, for leave, for form prefill validated by a strict schema. It then picks the tool from a fixed **allow-list per intent**. No tool writes: tools open a form or a read view, and every write needs the user's confirmation on a summary card. A confidence below 0.6, a timeout or an error → the structured menu. Out-of-scope → a refusal with an HR redirect. Not-yet-built topics → an honest "not available".

Prompts are versioned files (`prompts/<id>.v<n>.md`) with separate instruction and data channels, pinned by SHA-256 in `prompts/registry.ts`. A test fails if a prompt changes without a new version. The Mock AI does not use them yet.

MockAIProvider gained deterministic leave-field extraction (only stated values: type keywords, ISO or day-first dates, half day). Its output is still validated by the caller's schema.
