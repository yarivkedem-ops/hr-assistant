# Onboarding (M7)

Code: [`src/onboarding`](../../src/onboarding). Decisions: M7-1 to M7-7 in [decisions-and-blockers.md](../m0/decisions-and-blockers.md#h-m7-decisions--resolved-2026-12-16).

> **SAMPLE TEMPLATES ONLY** (blocker B7). This is the application's own workflow; the HRIS reports onboarding as not supported. Tasks are checklist items: nothing creates accounts, assigns licences or sends anything outside the organization (ON-05).

## Flow

1. **HR opens a case** (`POST /api/v1/onboarding/cases`, with an Idempotency-Key, or in Teams: menu → "Onboarding (HR)") for a pre-hire or active employee in HR's scope. The template is the most specific match by department and job title, and the start date defaults to the HRIS hire date.
2. **Tasks are created** from the template. Each has an owner kind (`new_hire`, `manager`, `hr`, `it`), an owner resolved from the HRIS (the new hire, the current manager, or none for HR/IT queue tasks), a due date (start date + offset), and a visibility.
3. **Owners complete tasks** (`POST /onboarding/tasks/{id}/complete`). Completion uses a different action per owner kind: `complete_own` (the new hire or HR), `complete_as_manager` (the direct manager from the HRIS, or HR), and `complete_hr` (HR only, also for IT checklist steps). The last task closes the case.
4. **Reminders and overdue notices** come from a scan every hour. Manager tasks go to the employee's manager as the HRIS reports it at scan time, not the manager at opening: if it changed, every open manager task of the case moves to the new manager, and with no manager the notice goes to the HR queue. The HRIS is asked before the scan's transaction (threat model R6); if it does not answer for someone, their manager tasks wait for the next scan. Each task gets one "due soon" reminder (within 2 days) and one overdue notice, through the outbox. The HR dashboard (`GET /onboarding/cases`) lists open cases in scope, with progress and overdue tasks.

## Cancelling a case

HR in the case's scope can cancel an open case (`POST /api/v1/onboarding/cases/{id}/cancel`, or the "Cancel case" button on each row of the HR card in Teams), with a reason code: `opened_by_mistake`, `hire_withdrawn`, `duplicate` or `other`. There is no free-text field, so no personal detail is stored with it.

- The case records who cancelled it, when and why (`cancelled_by_oid`, `cancelled_at`, `cancel_reason`); the database refuses a cancelled case without all three.
- Its tasks stay as they were. They get no more reminders or overdue notices, and they can no longer be completed (409 `case_closed`).
- The new hire and their manager receive "An onboarding plan was cancelled by HR".
- The case leaves the dashboard and "my onboarding", and a new case can then be opened for the same person.
- Anyone else, including HR outside the scope, gets 404 and nothing changes. A second cancel gets 409.

## In Teams (HR)

HR role holders see "Onboarding (HR)" in the menu (Hebrew: "קליטה (משאבי אנוש)"). The card lists the open cases in their scope, with progress and the number of overdue tasks, and has a form with the employee's HRIS ID and an optional start date (empty = the HRIS hire date).

- The form calls the same `openCase` as the API, so the same rules and authorization apply: HR outside the employee's scope, and anyone without the HR role, get "You do not have access to this", even with forged card data.
- Each click carries its own action ID, which is the idempotency key: a repeated delivery of the same click opens one case. A second submission for the same employee is refused because a case is already open.
- Rule violations (start date out of range, employee not eligible) come back as plain-language messages in the user's language.

## Visibility (ON-03)

| Task visibility | New hire (self) | Direct manager | HR in scope |
| --------------- | --------------- | -------------- | ----------- |
| `all`           | ✔               | ✔              | ✔           |
| `manager_hr`    | —               | ✔              | ✔           |
| `hr_only`       | —               | —              | ✔           |

Hidden tasks behave as if they did not exist (404), including on completion.

## Sample templates

| Template                | Applies to                        | Tasks                                                                                                                                                                                                                                                      |
| ----------------------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `general`               | everyone (fallback)               | 7: verify documents (HR, hr_only, −5), first-week plan (manager, −3), prepare equipment (IT checklist, manager_hr, −2), welcome meeting (manager, 0), assign buddy (manager, manager_hr, 0), code of conduct (new hire, +3), review details (new hire, +5) |
| `operations`            | `dept-ops`                        | general + site tour (manager, +1) + safety training (new hire, +7)                                                                                                                                                                                         |
| `operations-supervisor` | `dept-ops` and "Shift Supervisor" | operations + shift-lead course (new hire, +14)                                                                                                                                                                                                             |
| `it`                    | `dept-it`                         | general + security briefing (new hire, +2)                                                                                                                                                                                                                 |

## Data

`hr.onboarding_case` (who, scope, template ID and version, start date, status) and `hr.onboarding_task` (task key, owner kind and owner, visibility, due date, status, who completed it and when, reminder and overdue timestamps). There is one open case per person (partial unique index). The runtime role has no DELETE.
