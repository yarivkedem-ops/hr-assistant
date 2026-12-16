# QA Report — M6 Approved HR Knowledge

Date: 2026-12-16 · Scope: M6 only (PRD §5.3, §14; ADR-005, ADR-011)
Environment: Node 22.23, PostgreSQL 16 (local server), Mock AI, **SAMPLE knowledge corpus** (synthetic; not company policy; B10 open).

## 1. Results

| Gate                                            | Command                                                                | Result                                                                                                                                                                                                                  |
| ----------------------------------------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Formatting, lint (0 warnings), typecheck, build | `npm run format:check`, `lint`, `typecheck`, `build`                   | Pass. The bundled server includes the sample corpus                                                                                                                                                                     |
| Unit, contract, card and emulation tests        | `npm run test:coverage`                                                | **523 / 523 pass** (M5: 451), 21 files. Coverage: statements 95.85%, branches 88.63%, functions 96.9%, lines 97.11%                                                                                                     |
| Migrations: apply, status, rollback, re-apply   | `npm run db:*`                                                         | Pass (3 migrations; M6 adds none, since knowledge is read from the source and nothing is stored)                                                                                                                        |
| Integration tests (real PostgreSQL)             | `npm run test:integration`                                             | **41 / 41 pass**                                                                                                                                                                                                        |
| Production dependency audit                     | `npm audit --omit=dev --audit-level=high`                              | 0 vulnerabilities (no new dependency)                                                                                                                                                                                   |
| Secret scan, history and tree (gitleaks 8.30.1) | `gitleaks git` / `gitleaks dir`                                        | No leaks                                                                                                                                                                                                                |
| CI rehearsal                                    | Every `ci.yml` step on a freshly created database, with `.env` removed | Pass                                                                                                                                                                                                                    |
| Server smoke test                               | Built server, `dev:token`                                              | `GET /knowledge/items` returns KB-001, KB-002, KB-003, KB-009. `POST /knowledge/answers` ("can I work from home?") returns an answer citing KB-003@v3#p2. The question's marker word appeared nowhere in the server log |
| Emulator smoke test                             | `npm run teams:emulate`                                                | EN: cited answer card with the SAMPLE notice. "parental leave policy": refusal and "contact HR directly"; the draft's 52 weeks is not shown. HE: Hebrew cited answer with Hebrew dates, right-to-left                   |

**GitHub Actions:** run [49816673076](https://github.com/yarivkedem-ops/hr-assistant/actions/runs/49816673076) on commit `3743188` **passed**, with both jobs green: "Build, lint, test" and "Secret scan (gitleaks)".

## 2. Plan items

| Plan item                                               | Evidence                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Knowledge item model (approved, published, valid dates) | `src/knowledge/model.ts`. Every exclusion reason is tested; strict fixture validation (an email as approver or an unknown field is refused)                                                                                                                                     |
| Local fixture corpus (synthetic, marked as samples)     | `src/knowledge/fixtures/sample-corpus.json`, 9 items in he and en, covering every eligibility case and one injection case. "SAMPLE" in titles, body and answers. See [knowledge.md](../architecture/knowledge.md)                                                               |
| Search                                                  | Deterministic BM25 with a coverage floor. Expected top passages for 6 he/en questions; no answer for 7 unrelated or unapproved questions                                                                                                                                        |
| Grounded answer with citations                          | Item, version, approval and effective dates in the API and on the card. Citations are validated against the provided passages                                                                                                                                                   |
| Refusal + HR offer                                      | 8 refusal paths (no source, invalid or absent citation, empty answer, instruction-like answer, low confidence, provider refusal, error, timeout), each with `offerHrContact`                                                                                                    |
| Injection suite                                         | The injected paragraph in approved KB-009 is quarantined and never sent to the provider (spy); searching for injected text gives no injected answer; a model echoing an instruction is refused; detector true and false cases in he/en; redaction of personal data in questions |

## 3. Defects found and fixed during M6

- **Version selection:** the index first took the highest version of each item even when it was a draft, so a new draft would have hidden the published version. It now uses the highest _eligible_ version. Tests cover both a newer draft and a newer published version.
- **Hebrew marker paragraphs** were not skipped, because `\b` does not apply to Hebrew letters. This was fixed with a Unicode-aware pattern.
- **Mock AI intent order:** "what is the parental leave policy?" was classified as a leave request. Knowledge cues now come before leave keywords.

## 4. Gaps and known limitations

- **Sample content only.** A real source (for example SharePoint, B10) needs an approved Graph permission (Guide §13), an ingestion and approval workflow, and a re-index schedule. `knowledge.manage` (HRAdmin) has no endpoint yet.
- The Mock AI is extractive: it returns the top passage. A real provider must pass the same output checks and the versioned prompt regression tests before use (ADR-005).
- Lexical search misses paraphrases with no shared words. That is acceptable for the MVP: the cost is a refusal plus "contact HR", never a wrong answer.
- A refusal does not open an HR case (CS-01 not scheduled, M6-6).
- The index is rebuilt per business date in memory. With a real source, a change notification or a scheduled refresh is needed (M8).

## 5. Decisions needed

M6-1 to M6-7 in [decisions-and-blockers.md §G](../m0/decisions-and-blockers.md#g-m6-decisions--resolved-2026-12-16). None blocks M7.
