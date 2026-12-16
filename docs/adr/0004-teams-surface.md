# ADR-0004: Teams app / bot framework

- Status: Proposed
- Date: 2026-12-16
- Approver: —

## Context

PRD §4 calls for a custom org-catalog Teams app with a personal chat agent and Adaptive Cards. Microsoft's Teams agent SDK landscape (Teams SDK, formerly the Teams AI Library, and the Microsoft 365 Agents SDK) has been changing.

## Decision (proposed)

- Use the **officially recommended Microsoft TypeScript SDK for Teams agents as of M5**. Confirm it against current Microsoft Learn documentation at the start of M5 and pin its version.
- Keep the bot layer thin. It translates Teams activities to API calls and renders cards. **No business logic lives in the bot.**
- The manifest is single-tenant, uses a personal scope only for the MVP, has no channel or group scopes (to prevent shared-context data leaks), and requests minimal RSC/Graph permissions.
- Adaptive Card templates are versioned JSON with snapshot tests.

## Consequences

The SDK choice is isolated in `apps/teams-app`, so a later SDK change does not affect services.

## Implementation (M5, 2026-12-16)

**SDK check (as this ADR requires):** on 2026-12-16 Microsoft Learn's "Bots in Teams" page states: "Teams AI library is now renamed to Teams SDK. Teams AI library v1 is deprecated. We recommend that you upgrade your agents to use the updated Teams SDK." Teams SDK (npm `@microsoft/teams.apps`, 2.3.0 at the time) handles "request validation, user authentication, and token management, including enterprise single sign-on". The manifest schema is at v1.31. **Recommendation:** Teams SDK (decision M5-1).

What M5 delivers (`apps/teams-app`):

- An **SDK-agnostic bot core** (`TeamsBot.handle({activity, userToken, correlationId})`). The future adapter validates the Bot Framework request and obtains the user's SSO token for this API; the core does the rest through `@hr/access`, the _same_ authentication, identity mapping, authorization gate and audit as the HTTP API. The bot holds no business logic.
- **Adaptive Cards 1.5** with Universal Actions (`Action.Execute`): menu, leave form, summary and confirmation, result, balances, My HR, manager approvals, refusal, error (with an HRIS deep link for ADR-012 case 2) and notifications. Every card opens with the DEMO banner, and Hebrew cards are right-to-left. All cards are snapshot-tested.
- **Card action data** carries IDs and codes only, and is validated per verb. Each rendered card has a unique `actionId`, which is the Idempotency-Key of its clicks.
- The **manifest** is single-tenant SSO (`webApplicationInfo`), `personal` scope only, with nothing else (decision M5-4). `npm run teams:manifest` renders it from validated identifiers and never invents IDs.
- **Teams notification sink**, behind a `ProactiveMessenger` port that the adapter implements.
- **Emulator** (`npm run teams:emulate`) and emulation tests.

Not done until B4 (bot registration and the Teams admin): installing and pinning the SDK, the adapter, conversation-reference storage, and a real Teams test.
