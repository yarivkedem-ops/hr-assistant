# QA Report — M4 Leave MVP (API level)

Date: 2026-12-16 · Scope: M4 only (PRD §5.1, §9, §14; ADR-009 idempotency; ADR-012)
Environment: Node 22.23, PostgreSQL 16 (local server), Mock HRIS. All people and leave data are synthetic; leave policy values are samples (B6).

## 1. Results

| Gate                                            | Command                                                                | Result                                                                                                              |
| ----------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Formatting, lint (0 warnings), typecheck, build | `npm run format:check`, `lint`, `typecheck`, `build`                   | Pass                                                                                                                |
| Unit + contract tests                           | `npm run test:coverage`                                                | **367 / 367 pass** (M3: 296), 16 files. Coverage: statements 95.72%, branches 90.46%, functions 95.8%, lines 97.27% |
| Migrations: apply, status, rollback, re-apply   | `npm run db:*`                                                         | Pass (3 migrations, 0 pending)                                                                                      |
| Integration tests (real PostgreSQL)             | `npm run test:integration`                                             | **41 / 41 pass** (M3: 25)                                                                                           |
| Production dependency audit                     | `npm audit --omit=dev --audit-level=high`                              | 0 vulnerabilities (no new dependency)                                                                               |
| Secret scan, history and tree (gitleaks 8.30.1) | `gitleaks git` / `gitleaks dir`                                        | No leaks                                                                                                            |
| CI rehearsal                                    | Every `ci.yml` step on a freshly created database, with `.env` removed | Pass                                                                                                                |
| Server smoke test                               | Built server, PostgreSQL stores, outbox dispatcher, `dev:token` people | See below                                                                                                           |

**Smoke test on the built server (real clock):** E-1011 created a draft for three vacation days (route `manager`), confirmed it with a comment, and got `LR-0011` with status `pending_approval`. The head of Operations' queue listed `LR-0011` with the employee's demo name, alongside the seeded pending requests, and the manager approved it. Within one poll the dispatcher logged `leave.submitted`, `leave.approval_requested` and `leave.approved`. The comment appeared nowhere in the log, and the server shut down cleanly.

**GitHub Actions:** run [49796457343](https://github.com/yarivkedem-ops/hr-assistant/actions/runs/49796457343) on commit `a54b7f3` **passed**, with both jobs green: "Build, lint, test" (including 3 migrations round-tripped and 41 PostgreSQL integration tests) and "Secret scan (gitleaks)".

## 2. Plan items

| Plan item                                                                          | Evidence                                                                                                                                                                                                                     |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Leave service and business rules (dates, overlap, balance; calendar from the HRIS) | `tests/unit/leave-rules.test.ts` (24): working days on the HRIS calendar (another calendar gives another count), half-day eves, partial days, notice, maximum length, horizon, backdating, overlap including halves, balance |
| Endpoints per PRD §9                                                               | `tests/unit/leave-api.test.ts` (34) covers every endpoint over HTTP                                                                                                                                                          |
| Idempotency                                                                        | Required key, replay with the same body, 409 on reuse, per-caller scope, release after failure, two confirmations → one HRIS record, concurrent first use (PostgreSQL)                                                       |
| Status machine and history preservation                                            | Decided twice → 409; a past approved request cannot be cancelled; drafts expire; history append-only (contract)                                                                                                              |
| Over-balance → HR                                                                  | Over-balance and retroactive → HR review; HR without scope sees nothing; HR in scope approves → HRIS → manager; HR rejects → closed; the system never approves                                                               |
| Outbox notifications (test sink)                                                   | Same-transaction enqueue; dispatcher with the recording sink; retry with backoff; SKIP LOCKED with two dispatchers (PostgreSQL)                                                                                              |
| **E2E: request → confirm → pending → manager decision → employee notified**        | The first test in `leave-api.test.ts` (memory stores) and in `leave-workflow.test.ts` (PostgreSQL stores, through the API)                                                                                                   |

## 3. Negative cases covered

IDOR (read, cancel or decide a peer's request → 404, audited, HRIS unchanged); a manager acting on a non-report or a skip-level report (404) or deciding their own request (403); confirming or reading someone else's draft (404); ITAdmin and Auditor reaching others' records (404, empty queues); non-HR roles on the HR queue (403, audited); an unlinked tenant member filing leave (403); HRIS link outage (503); HRIS outage on a write (503, no draft, key released); rule violations (422 with codes, nothing stored); bad input shape, including an attempt to set `employeeId` (400); a missing or short Idempotency-Key (400); key reuse (409); an expired draft (409, discarded); a draft that became invalid before confirmation (422, discarded); requesting information without a note (422); the HRIS requiring a human (501 with deep link, nothing changed).

## 4. Defects found and fixed during M4

- When a draft expired, or was invalid at confirmation, it was marked `discarded` inside the transaction and an error was then thrown, which rolled the marking back. Found by the API tests. The transaction now returns the refusal and raises it after the commit, in both the memory and PostgreSQL stores.

## 5. Gaps and known limitations

- **Teams UX is not built yet** (M5). The confirmation step and notifications exist at API level only; the log sink stands in for Teams messages.
- **HR has no record scopes by default** (M2-4), so in a non-demo setup the HR exception queue is empty and exceptions wait. `HR_SCOPES_DEMO` exists for dev/test only (M4-7).
- An approved `no_approver` exception (for example, the chief executive's own leave) stays pending in the Mock HRIS, which has nobody to route it to. A real HRIS must define this (B5/B6).
- The confirm transaction holds a row lock while it calls the HRIS. That is fine for the mock; with a real HRIS, timeouts must stay short (M8).
- No retention or cleanup for drafts, idempotency keys and dispatched outbox rows (B9).
- Balance periods are sample calendar years. A request spanning two periods is charged to the start date's period (M4-4).
- Delivery is at least once, so the Teams sink (M5) must de-duplicate by `eventId`.

## 6. Decisions needed

M4-1 to M4-9 in [decisions-and-blockers.md §E](../m0/decisions-and-blockers.md#e-m4-decisions--resolved-2026-12-16). None blocks M5.
