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
