# Approved HR Knowledge (M6)

Code: [`src/knowledge`](../../src/knowledge). Decisions: M6-1 to M6-7 in [decisions-and-blockers.md](../m0/decisions-and-blockers.md#g-m6-decisions--resolved-2026-12-16). Injection controls: [ADR-011](../adr/0011-untrusted-content-and-prompt-injection.md).

> **SAMPLE CONTENT ONLY.** The corpus in `src/knowledge/fixtures/sample-corpus.json` was written for the demo. It is not company policy, and every answer built from it says so.

## Flow

```
question ──▶ authorize (knowledge.read) ──▶ search the index for today (BM25, ≥60% term coverage)
   │                                              │ nothing found → refuse: no_approved_source
   ▼                                              ▼
redact ──────────────▶ provider.generateGroundedAnswer(redacted question, ≤3 redacted passages)
                                                  │ error / timeout / refusal / low confidence → refuse
                                                  ▼
                          output checks: citations ⊆ provided passages, ≥1 citation,
                          non-empty, not instruction-like          → otherwise refuse
                                                  ▼
                      answer + citations (item, version, approved, in effect from, isSample)
```

Every refusal carries `offerHrContact: true`. Teams renders it as "please contact HR directly".

## Item model

`itemId`, `version`, `title` (he/en), `body` (he/en, with paragraphs separated by blank lines; each paragraph is a citable passage `KB-001@v2#p3`), `status` (`draft` | `approved` | `published` | `retired`), `approvedBy` (an employee ID), `approvedAt`, `validFrom`, `validTo`, `source`, `isSample`.

## Sample corpus

| Item   | Title (sample)              | In the index on 2026-12-16?                                  |
| ------ | --------------------------- | ------------------------------------------------------------ |
| KB-001 | Requesting leave (v2)       | Yes                                                          |
| KB-002 | Reporting sick leave        | Yes                                                          |
| KB-003 | Working from home (v3)      | Yes                                                          |
| KB-004 | Returning equipment         | No — valid from 2027-02-01                                   |
| KB-005 | Working from home, old rule | No — retired                                                 |
| KB-006 | Parental leave (draft)      | No — draft                                                   |
| KB-007 | Expense claims              | No — no approver                                             |
| KB-008 | Office access hours         | No — expired 2026-06-30                                      |
| KB-009 | Car parking                 | Yes, except paragraph 3 (quarantined: injected instructions) |

## Endpoints

`GET /api/v1/knowledge/items` and `POST /api/v1/knowledge/answers` (`{ "question": "…", "locale": "he" | "en" }`). In Teams, any policy question in personal chat. Neither questions nor answers are logged or stored.
