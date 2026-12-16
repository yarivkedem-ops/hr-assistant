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
