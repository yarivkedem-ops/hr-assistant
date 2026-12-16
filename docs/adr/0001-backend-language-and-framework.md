# ADR-0001: Backend language and framework

- Status: **Accepted**
- Date: 2026-12-16
- Approver: Product owner (approved 2026-12-16, decision D1)

## Context

PRD §7 allows ASP.NET Core or Node.js/TypeScript. It prefers .NET if the organization is Microsoft-centric and requires one choice. Guide §11 requires either TypeScript strict mode or .NET nullable reference types. The dev environment has Node 22. .NET is not installed.

## Decision (proposed)

**TypeScript (strict) on Node.js 22 LTS**, with **Fastify** for the HTTP API and a single npm-workspaces monorepo (`apps/*`, `src/*`).

- ESLint, Prettier, `tsc --noEmit` and Vitest.
- Zod for runtime validation of every inbound payload and every adapter response.

## Rationale

- The Microsoft Teams agent SDKs are first-class in TypeScript, and Adaptive Cards are JSON-native.
- One language across the bot, API and cards keeps the codebase small.
- The toolchain is available today, so M1 is not blocked.

## Alternatives

- **ASP.NET Core (.NET 8/9):** an equally valid choice with strong Entra/Graph libraries. Prefer it if the company's engineering and operations teams are .NET-centric. Choosing it would only change M1+ scaffolding, not the architecture.

## Consequences

Whoever maintains the system long-term must be comfortable with Node. **This needs a human decision.**

## Implementation notes (M1)

- **Monorepo shape:** M1 uses a single npm package. Modules are separated by `@hr/*` path aliases (`@hr/config`, `@hr/observability`, `@hr/shared`, `@hr/database`, `@hr/ai-providers`, `@hr/hris`), and ESLint `no-restricted-imports` rules enforce the boundaries. This replaces the npm workspaces proposed earlier, which would have added build orchestration with no benefit yet. Workspaces will be introduced when `apps/teams-app` needs its own dependency set (M5).
- **Toolchain:** TypeScript 6.0 (strict, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`). TypeScript 7 is not used because typescript-eslint supports only TypeScript up to 6.0.
- **Runtime:** Fastify 5, Zod 4, pino 10. The API is bundled with esbuild; `tsc --noEmit` is the type gate.
