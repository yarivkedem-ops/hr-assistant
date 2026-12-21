# Decisions Requiring Human Approval & Blockers

## A. Needed before M1 — RESOLVED 2026-12-16 (all approved by product owner; go-ahead for M2 given the same day)

| #   | Decision                       | Recommendation                  | Owner              |
| --- | ------------------------------ | ------------------------------- | ------------------ |
| D1  | Backend stack (ADR-001)        | TypeScript / Node 22 / Fastify  | Product owner + IT |
| D2  | Workflow persistence (ADR-002) | PostgreSQL, workflow/audit only | Product owner + IT |
| D3  | Approve M0 plan and start M1   | —                               | Product owner      |

## B. Needed later (not blocking M1–M5 with mocks)

| #   | Item                                                                                                                                                                   | Blocks                           | Owner               |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- | ------------------- |
| B1  | Entra tenant ID, single-tenant app registration, scopes, app roles                                                                                                     | Real-tenant auth test (after M2) | Tenant admin        |
| B2  | Guest-detection claim confirmation, Conditional Access/MFA policy                                                                                                      | M2 finalization                  | IT/Security         |
| B3  | Azure subscription, region, networking, egress allow-list (ADR-003)                                                                                                    | Any deployment                   | IT                  |
| B4  | Teams custom-app policy and org-catalog publishing                                                                                                                     | Real Teams test (after M5)       | Teams admin         |
| B5  | HRIS: **Talexio** (identified 2026-12-18, see [§J](#j-b5--hris-vendor-talexio)). Still needed: API docs, sandbox, service account, modules (leave/approval/onboarding) | Real adapter                     | HRIS owner          |
| B6  | Approved leave types, accrual, holidays, approval routes                                                                                                               | Real rules (mock uses samples)   | HR                  |
| B7  | Approved onboarding templates and task owners                                                                                                                          | Real templates                   | HR                  |
| B8  | AI vendor selection (privacy, region, retention, cost)                                                                                                                 | Real AI provider                 | IT/Security/Privacy |
| B9  | Data retention periods, DPIA                                                                                                                                           | Production                       | DPO/Legal           |
| B10 | Sources of approved HR knowledge (SharePoint site/library)                                                                                                             | M6 real content                  | HR + IT             |

## C. M2 decisions — RESOLVED 2026-12-16

The product owner approved the defaults below together with M2. M2 implemented each with the most restrictive reasonable default. Each can still be changed in one place (`src/authorization/policy.ts` or `src/identity`). M2-2, M2-3 and M2-6 still need the tenant admin to configure Entra to match (B1/B2).

| #      | Decision                                                                                                                                         | M2 default (implemented)                                                                                                  | Owner          |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- | -------------- |
| M2-1 ✔ | Is every validated internal tenant member an `Employee`, or only users assigned an app role (Entra "assignment required")?                       | Every member is `Employee` (self-service on own records only). We recommend also enabling assignment in Entra.            | IT + HR        |
| M2-2 ✔ | App-role values in the Entra app registration                                                                                                    | `HR`, `HRAdmin`, `ITAdmin`, `Auditor`. Any other value is ignored, and `Manager` is never read from the token             | Tenant admin   |
| M2-3 ✔ | Guest detection: the `acct` optional claim (requires token configuration) and/or `idp`                                                           | Both are checked. A token is rejected if `acct=1` or `idp` names another issuer (part of B2)                              | IT / Security  |
| M2-4 ✔ | Source of HR record scopes (`hrScope`: department, sensitivity level…)                                                                           | None, so HR staff have **no record access** until a source is approved                                                    | HR + Security  |
| M2-5 ✔ | Does `HRAdmin` get record access?                                                                                                                | No. Configuration and knowledge only; a person needing both holds `HR` as well                                            | HR             |
| M2-6 ✔ | Delegated scope name and token version                                                                                                           | `access_as_user`, v2.0 tokens only (`accessTokenAcceptedVersion: 2`)                                                      | Tenant admin   |
| M2-7 ✔ | Audit failure behaviour                                                                                                                          | A denial stays denied even if the audit write fails (the failure is logged). Audited allowed actions fail closed with 503 | Security / DPO |
| M2-8 ✔ | Unauthenticated requests (no header) are logged but not audited, to keep floods out of the audit table; presented-but-invalid tokens are audited | As stated                                                                                                                 | Security       |
| M2-9 ✔ | Allow-list of client applications (`azp`), e.g. only the Teams clients                                                                           | Not enforced yet. Recommended once the Teams app registration exists (M5)                                                 | IT / Security  |

## D. M3 decisions — RESOLVED 2026-12-16

The product owner approved the defaults below together with M3.

| #      | Decision                                                                  | M3 default (implemented)                                                                                                                              | Owner         |
| ------ | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| M3-1 ✔ | A person the HRIS reports as `terminated` still holds a valid Entra token | Refused with 403 at authentication and audited (`auth.identity.link`, `employee_terminated`). Disabling the Entra account remains the primary control | HR + Security |
| M3-2 ✔ | Pre-hires who already have an Entra account                               | Linked (they need their own onboarding tasks in M7). The HRIS refuses leave requests for them (`employee_inactive`)                                   | HR            |
| M3-3 ✔ | Balance period                                                            | Calendar year (sample). The real period comes from the HRIS (B6)                                                                                      | HR            |
| M3-4 ✔ | Employee free-text comments on leave requests                             | Passed through to the HRIS (max 500 characters), redacted from logs, never stored or audited here                                                     | Privacy / DPO |
| M3-5 ✔ | HRIS unavailable while resolving identity                                 | The request continues with the actor unlinked (`employeeLink: unavailable`), so every record check denies. `/me` still answers                        | IT / Security |

## E. M4 decisions — RESOLVED 2026-12-16

The product owner approved the defaults below together with M4.

| #      | Decision                                 | M4 default (implemented)                                                                                                                                                                                                                                      | Owner          |
| ------ | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| M4-1 ✔ | Confirmation step (PRD §6, LV-03)        | Two calls: `POST /leave-requests` validates and returns a **draft** with its summary; `POST …/drafts/{id}/confirm` submits it. Drafts expire after 30 minutes (`LEAVE_DRAFT_TTL_MINUTES`)                                                                     | Product owner  |
| M4-2 ✔ | Where exceptions go (LV-07, ADR-012)     | Over-balance, retroactive, unknown-balance and no-approver requests go to **HR review before the HRIS**. HR approval only releases the request into the normal manager approval; HR rejection closes it locally. Neither HR nor the system approves the leave | HR             |
| M4-3 ✔ | Employee comment on an exception         | Held in the workflow table only while the request waits for HR, then cleared when it is submitted or rejected (refines M3-4)                                                                                                                                  | Privacy / DPO  |
| M4-4 ✔ | Sample rule parameters                   | Notice and maximum length come from the HRIS leave type. App-level samples: start at most 365 days ahead; leave without approval (sick) may be reported up to 14 days back. A request spanning two balance periods is charged to the start date's period      | HR (B6)        |
| M4-5 ✔ | Idempotency record content and retention | A reference to the result plus a request hash (no response body). A replay returns the resource's **current** state. A failed write releases the key. Keys are per caller. No cleanup job yet (retention B9)                                                  | Security / DPO |
| M4-6 ✔ | Notifications                            | Transactional outbox, delivered at least once, with IDs and event type only. A log sink until the Teams sink (M5)                                                                                                                                             | IT             |
| M4-7 ✔ | Demo HR scopes                           | `HR_SCOPES_DEMO` (dev/test only) grants listed departments to HR-role holders, so the HR queue can be demonstrated. The production default stays "none" (M2-4)                                                                                                | HR + Security  |
| M4-8 ✔ | 403 vs 404 on records                    | 404 when the caller may not read the record (no existence leak); 403 when they may read it but not act on it (for example, a manager deciding on their own request)                                                                                           | Security       |
| M4-9 ✔ | Re-validation at confirmation            | Rules are re-checked against the HRIS at confirm time. A draft that became invalid is discarded and the caller gets the 422                                                                                                                                   | Product owner  |

## F. M5 decisions — RESOLVED 2026-12-16

The product owner approved the defaults below together with M5. Items marked B4 still need the Teams admin before a real Teams test.

| #      | Decision                           | M5 default (implemented)                                                                                                                                                                                                                                                                                               | Owner            |
| ------ | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| M5-1 ✔ | Teams SDK (ADR-004)                | **Teams SDK** (`@microsoft/teams.apps`), per Microsoft Learn on 2026-12-16 ("Teams AI library v1 is deprecated. We recommend that you upgrade your agents to use the updated Teams SDK"). It is not installed yet: the bot core is SDK-agnostic, and the thin adapter is added together with the bot registration (B4) | IT               |
| M5-2 ✔ | How the bot learns who the user is | The adapter passes the user's Teams **SSO access token for this API**. The bot validates it with the same verifier as the API (tenant, guest, scope) and maps it with the same Identity Mapper. It never trusts `from.aadObjectId` alone                                                                               | IT / Security    |
| M5-3 ✔ | Conversation scope                 | Personal chat only. In a group chat or channel the bot answers with a privacy notice and nothing else, not even the menu                                                                                                                                                                                               | Security / HR    |
| M5-4 ✔ | Manifest                           | Schema v1.31, a single bot, `personal` scope only, no tabs, message extensions, RSC or file access; `webApplicationInfo` for single-tenant SSO; DEMO in the app name; Hebrew localization                                                                                                                              | IT / Teams admin |
| M5-5 ✔ | AI use in M5                       | Mock AI only: intent classification and form prefill. A confidence below 0.6, a timeout (3 s) or an error falls back to the structured menu. Knowledge, onboarding and HR cases answer "not available yet"                                                                                                             | Product owner    |
| M5-6 ✔ | Notifications in Teams             | The Teams sink renders cards from IDs and HRIS dates in the recipient's locale. The adapter must store conversation references and de-duplicate by `eventId`. A person who never opened the app is retried with backoff                                                                                                | IT               |
| M5-7 ✔ | Card language and direction        | From the Teams locale (`he*` → Hebrew, right-to-left; otherwise English). Dates appear as 17/01/2027 in Hebrew and 17 Jan 2027 in English                                                                                                                                                                              | HR               |

## G. M6 decisions — RESOLVED 2026-12-16

The product owner approved the defaults below together with M6.

| #      | Decision                        | M6 default (implemented)                                                                                                                                                                                                             | Owner         |
| ------ | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------- |
| M6-1 ✔ | Knowledge source                | A **sample corpus in the repository** (`src/knowledge/fixtures`), with every item marked `isSample`. A real source (for example, a SharePoint library) needs B10 and an approved Graph permission (Guide §13)                        | HR + IT       |
| M6-2 ✔ | What counts as answerable       | `status = published`, a named approver (an employee ID) and an approval date, today within `validFrom`…`validTo`, and per item the highest such version. Drafts, retired, unapproved, expired and not-yet-valid items are never used | HR            |
| M6-3 ✔ | Retrieval                       | Deterministic lexical search (BM25 with light Hebrew and English stemming). At least 60% of the question's meaningful words must appear in the passage, otherwise the answer is a refusal. No embeddings and no external service     | Product owner |
| M6-4 ✔ | What the model receives         | The redacted question plus at most 3 redacted passages as data. Paragraphs that look like instructions to a model are quarantined at indexing, even in approved documents                                                            | Security      |
| M6-5 ✔ | When to refuse                  | No passage found; provider refusal or confidence below 0.5; a citation the provider was not given; no citation; an empty or instruction-like answer; AI unavailable or slow (5 s). Every refusal offers "contact HR"                 | HR + Security |
| M6-6 ✔ | HR case from a refused question | Not built (CS-01 is not scheduled): the refusal tells the person to contact HR directly                                                                                                                                              | Product owner |
| M6-7 ✔ | Privacy of questions            | Questions are free text: they are not logged, audited or stored. Answers are not stored                                                                                                                                              | DPO           |

## H. M7 decisions — RESOLVED 2026-12-16

The product owner approved the defaults below together with M7.

| #      | Decision                      | M7 default (implemented)                                                                                                                                                                                                                                                     | Owner         |
| ------ | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| M7-1 ✔ | Where onboarding lives        | This application's own workflow (`hr.onboarding_case`/`_task`), because the HRIS reports onboarding as not supported. Case and task state only; titles come from the versioned template                                                                                      | Product owner |
| M7-2 ✔ | Templates                     | **SAMPLE** templates in code (`src/onboarding/templates.ts`, blocker B7), chosen by department and job title (most specific wins, general as fallback). Location is not in the HRIS model, so templates cannot use it yet                                                    | HR            |
| M7-3 ✔ | Who opens a case              | HR within scope (`onboarding.case.manage`, hrScope). One open case per person. Eligible people: pre-hire or active. Start date (default: the HRIS hire date) between 30 days ago and 180 days ahead                                                                          | HR            |
| M7-4 ✔ | Task owners and who completes | `new_hire` → the new hire or HR; `manager` → the current direct manager (live from the HRIS) or HR; `hr` and `it` → HR only. ITAdmin gets no access, and IT steps are a checklist that HR ticks after coordinating with IT                                                   | HR + IT       |
| M7-5 ✔ | Visibility                    | `all` (new hire, manager, HR), `manager_hr`, `hr_only`. Hidden tasks are 404 to anyone outside their audience. A person who is both manager and HR sees the manager view of their own reports' cases                                                                         | HR + Privacy  |
| M7-6 ✔ | Reminders and overdue         | A scan every hour (`ONBOARDING_REMINDER_INTERVAL_MS`). One "due soon" reminder (within 2 days) and one overdue notice per task. Recipient: the owner, or the HR queue for HR/IT tasks; overdue notices also go to the HR queue. Delivered through the outbox (log/test sink) | HR            |
| M7-7 ✔ | No external effects (ON-05)   | No Microsoft 365 account creation, licensing, email or external sends. Enforced by a static review test over `src/onboarding`                                                                                                                                                | IT / Security |

## I. Never without explicit approval (Guide §13)

Selecting an AI vendor · requesting broad Graph permissions · connecting a real HRIS · writing to an HRIS · inventing leave policy · handling sensitive data · any deployment, especially production.

## J. B5 — HRIS vendor: Talexio

The product owner stated on 2026-12-18 that the organization's HR system is **Talexio**. No integration work has started. Connecting a real HRIS still needs explicit approval (§I).

### What public sources say (not verified against technical docs)

- Talexio's [integrations page](https://talexio.com/talexio-integrations) says it has an API that is open and at no extra cost. No public API reference, base URL or authentication method was found.
- A [Zapier app](https://zapier.com/apps/talexio/integrations) exists, with a "New Employee Added" trigger. The Zapier connection uses the Talexio domain and a user sign-in ([support article](https://support.talexio.com/hc/en-us/articles/4404067494546-Zapier-API-Integration)).
- Talexio supports [Azure AD (Entra) single sign-on](https://support.talexio.com/hc/en-us/articles/360013635659-Azure-Active-Directory-Single-Sign-On-SSO-integration-setup), so employees may already sign in to it with their organizational account.
- Leave in Talexio is booked by the employee and approved by the responsible person, who is notified by email ([support article](https://support.talexio.com/hc/en-us/articles/360011408500)).
- A web search also returned a GraphQL leave API at `developer.roubler.com`. Its link to Talexio is **not confirmed**; do not rely on it.

The session that recorded this could not open Talexio's or Roubler's sites (blocked by its network policy), so every point above comes from search results only.

### How it fits the design

A Talexio adapter is one more implementation of `HRISProvider` (ADR-006). It must pass the same provider contract suite as the mock, and its capability matrix decides where leave approval lives (ADR-012: in the app if the API can approve, otherwise a deep link into Talexio). Case 2 already works without the adapter: setting `HRIS_APPROVAL_URL` to the Talexio approvals page sends every decision there (ADR-012, "Case 2 in full"). Nothing else in the code changes.

### Questions for Talexio (owner: HRIS owner)

| #    | Question                                                                                                 | Why it matters                                                                                                 |
| ---- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| T-1  | API reference: REST or GraphQL, base URL, versioning, rate limits                                        | Adapter design                                                                                                 |
| T-2  | Authentication: API key, OAuth client credentials or service account; can it be scoped and rotated?      | Least privilege; secrets via `*_FILE` (ADR-010)                                                                |
| T-3  | A sandbox tenant with synthetic data                                                                     | Contract suite and pilot without real employee data                                                            |
| T-4  | Leave: read balances, leave types and the holiday calendar; create a request; cancel a request           | Methods `getLeaveBalances`, `getLeavePolicies`, `getLeaveCalendar`, `createLeaveRequest`, `cancelLeaveRequest` |
| T-5  | Can a manager's approve/reject be done through the API, or only in Talexio?                              | `decideLeaveRequest`; ADR-012 case 1 (in app) or case 2 (deep link)                                            |
| T-6  | Org structure: each employee's direct manager, department, job title, employment status, start date      | Derived `Manager` relation, onboarding templates, terminated-user check                                        |
| T-7  | Does Talexio store each employee's Entra object ID (`oid`)? If not, which stable ID can be mapped to it? | Identity mapping is by `oid` only, never by email (M3)                                                         |
| T-8  | Change notifications (webhooks) for leave status and new employees                                       | Notifications without polling                                                                                  |
| T-9  | Does Talexio have an onboarding module with an API?                                                      | Whether onboarding stays in the app (M7-1)                                                                     |
| T-10 | Where is the data hosted, and what does the API log or retain?                                           | DPIA (B9)                                                                                                      |
