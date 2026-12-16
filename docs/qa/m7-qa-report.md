# QA Report — M7 Onboarding

Date: 2026-12-16 · Scope: M7 only (Guide §9; PRD §14 onboarding scenario; traceability ON-01 to ON-05)
Environment: Node 22.23, PostgreSQL 16 (local server), Mock HRIS. **SAMPLE templates** (B7). Notifications go to log and test sinks only (test environment).

## 1. Results

| Gate                                            | Command                                                                | Result                                                                                                               |
| ----------------------------------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Formatting, lint (0 warnings), typecheck, build | `npm run format:check`, `lint`, `typecheck`, `build`                   | Pass                                                                                                                 |
| Unit, contract, card and emulation tests        | `npm run test:coverage`                                                | **549 / 549 pass** (M6: 523), 22 files. Coverage: statements 95.39%, branches 87.42%, functions 96.64%, lines 96.72% |
| Migrations: apply, status, rollback, re-apply   | `npm run db:*`                                                         | Pass (4 migrations, 0 pending)                                                                                       |
| Integration tests (real PostgreSQL)             | `npm run test:integration`                                             | **49 / 49 pass** (M6: 41)                                                                                            |
| Production dependency audit                     | `npm audit --omit=dev --audit-level=high`                              | 0 vulnerabilities (no new dependency)                                                                                |
| Secret scan, history and tree (gitleaks 8.30.1) | `gitleaks git` / `gitleaks dir`                                        | No leaks                                                                                                             |
| CI rehearsal                                    | Every `ci.yml` step on a freshly created database, with `.env` removed | Pass                                                                                                                 |
| Server smoke test                               | Built server with `HR_SCOPES_DEMO=dept-ops`, `dev:token` people        | See below                                                                                                            |

**Smoke test on the built server:**

- HR (Maya) opened a case for E-1015 starting 2026-12-20. It used the `operations-supervisor` template: 10 tasks, 1 already overdue.
- The new hire's view showed only `all` tasks. Completing "code of conduct" returned `done`, with progress 1/7 of the tasks visible to them.
- Within one 10-second scan the server logged "onboarding reminders queued" with reminded 2 and overdue 1.
- The dispatcher delivered 2 `case_opened`, 2 `task_due_soon` and 1 `task_overdue` notifications.

**GitHub Actions:** run [49822348047](https://github.com/yarivkedem-ops/hr-assistant/actions/runs/49822348047) on commit `b7d240b` **passed**, with both jobs green: "Build, lint, test" (4 migrations round-tripped, 49 PostgreSQL integration tests) and "Secret scan (gitleaks)".

## 2. Plan items

| Plan item                                                  | Evidence                                                                                                                                                                                                                                                                                                                                         |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Templates (sample data)                                    | 4 sample templates; selection by department and job title (4 cases); every template and task marked as a sample in he/en; unique task keys                                                                                                                                                                                                       |
| Case creation by HR (ON-01)                                | HR in scope → 201 with tasks, owners and due dates, plus notifications. Refused: out-of-scope HR, HR without scopes, the manager, HRAdmin, ITAdmin (403, audited); unknown person (404); terminated person or out-of-range start date (422); malformed input (400). One open case per person, including under 4 concurrent requests (PostgreSQL) |
| Tasks with owner, due date and visibility (ON-02/03)       | The new hire sees `all` only, the manager `all` + `manager_hr`, HR everything. Peers, other managers, ITAdmin, Auditor and out-of-scope HR get 404. Completion by owner kind is enforced (wrong owner 403, hidden task 404); repeats are idempotent; the last task closes the case and tells HR                                                  |
| Reminders to a test sink, overdue detection (ON-04)        | One due-soon and one overdue notice per task, to the owner and the HR queue; a second scan sends nothing; delivered through the outbox and dispatcher (PostgreSQL); the HR dashboard shows overdue tasks; HR only, limited to scope                                                                                                              |
| No M365 user creation, licensing or external sends (ON-05) | A static review test over `src/onboarding` bans network, Graph, mail and account APIs; template tasks have only key, title, owner, offset and visibility                                                                                                                                                                                         |
| Teams                                                      | "show my onboarding tasks" → card with "mark done" only on tasks the person owns; HR-only tasks never shown; the manager's Hebrew view lists the team member. 2 new snapshots                                                                                                                                                                    |

## 3. Changes to earlier code

- `RecordGate` now resolves with the relation that granted access (self, directReport, hrScope). Onboarding uses it to filter visibility. Earlier callers are unaffected.
- The outbox gained onboarding event types and `case_id`/`task_id` subjects. The insert logic is shared (`enqueueOutboxEvents`).
- Orchestrator: onboarding questions now open the onboarding view (read only). Only HR cases remain "not available".

## 4. Gaps and known limitations

- **Templates are samples** (B7). Location-based templates need a location field in the HRIS canonical model.
- **There is no HR screen in Teams for opening cases**; HR uses the API. An HR card or admin UI is a later item.
- **HR scopes are empty by default** (M2-4). Without `HR_SCOPES_DEMO`, no HR person can open cases or see the dashboard.
- Reminders go to the outbox and then the log or Teams sink. The Teams adapter (B4) is needed for real delivery.
- The owner of a manager task is resolved at creation for reminders, while completion follows the live reporting line. After a manager change, reminders still go to the previous manager until the case is reopened.
- No case cancellation endpoint yet. No retention policy for closed cases (B9).

## 5. Decisions needed

M7-1 to M7-7 in [decisions-and-blockers.md §H](../m0/decisions-and-blockers.md#h-m7-decisions--resolved-2026-12-16). None blocks M8.
