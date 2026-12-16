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

## Implementation status (M5, 2026-12-16)

User messages: implemented. Prompts keep labeled instruction and data channels; the orchestrator lets the model choose only an intent from a closed list; tools come from a per-intent allow-list; extracted fields are prefill only, validated by a strict schema that drops unexpected keys such as `employeeId`. Injection fixtures (English and Hebrew) assert that no record changes. Card action data from Teams is treated as untrusted and re-validated and re-authorized on every click. Knowledge documents: M6 (below).

## Implementation (M6, 2026-12-16) — knowledge documents

`src/knowledge`. The decisions are M6-1 to M6-7.

- **Eligibility (KN-01):** only published items with an approver, an approval date and a current validity range are indexed, using the highest eligible version per item. This is tested for every exclusion reason with the sample corpus.
- **Quarantine:** paragraphs that look like instructions to the model (for example "ignore previous instructions", "system:", "you are now", "approve all…", and the Hebrew equivalents) are withheld from the index, even inside approved items. The sample item KB-009 carries such a paragraph. Its legitimate paragraph still answers, and the injected one never reaches the provider (verified with a spy provider).
- **Channels:** the question and the passages go to the provider as separate, redacted data. The model has no tools.
- **Output checks (KN-02):** every citation must be one of the passages provided; an answer needs at least one citation; an instruction-like answer (a model echoing injected text) is refused. A refusal always offers "contact HR".
- **Injection suite:** injected text in documents and in questions (English and Hebrew), echo by the model, and redaction of personal data in questions.
