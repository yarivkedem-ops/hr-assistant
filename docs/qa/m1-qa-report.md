# QA Report — M1 Project Foundation

Date: 2026-12-16 · Scope: M1 only (approved D1 TypeScript/Node, D2 PostgreSQL, D3 start M1)
Environment: Node 22.23, PostgreSQL 16 (local server, plus a `postgres:16-alpine` container for the CI rehearsal)

## 1. Results

| Gate                                                          | Command                                                                               | Result                                                                                                                  |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Formatting                                                    | `npm run format:check`                                                                | Pass                                                                                                                    |
| Lint (typescript-eslint strict-type-checked, 0 warnings)      | `npm run lint`                                                                        | Pass                                                                                                                    |
| Typecheck (strict + `exactOptionalPropertyTypes`)             | `npm run typecheck`                                                                   | Pass                                                                                                                    |
| Build (esbuild bundle)                                        | `npm run build`                                                                       | Pass                                                                                                                    |
| Unit tests                                                    | `npm run test:coverage`                                                               | **82 / 82 pass**. Coverage: statements 95.97%, branches 88.03%, functions 93.44%, lines 96.23% (thresholds 90/75/85/90) |
| Migrations: apply, status, rollback, re-apply                 | `npm run db:*`                                                                        | Pass (1 migration, 0 pending)                                                                                           |
| Integration tests (real PostgreSQL)                           | `npm run test:integration`                                                            | **9 / 9 pass**                                                                                                          |
| Production dependency audit                                   | `npm audit --omit=dev --audit-level=high`                                             | 0 vulnerabilities                                                                                                       |
| Secret scan, history and tree (gitleaks 8.30.1 + custom rule) | `gitleaks git` / `gitleaks dir`                                                       | No leaks in tracked files. The custom rule was confirmed to detect real credentials in the untracked `.env`             |
| CI rehearsal                                                  | Every `ci.yml` step against a fresh trust-auth container, `.env` removed              | Pass                                                                                                                    |
| Docker Compose dev stack                                      | `up --wait`, migrate, permission probe, `down -v`                                     | Pass                                                                                                                    |
| Server smoke test                                             | `node dist/api/server.js`, curl, SIGTERM                                              | 200 healthz/readyz/info; 404 problem JSON; graceful shutdown                                                            |
| Unsafe startup refused                                        | `APP_ENV=prod`, `AI_PROVIDER=openai`, `HRIS_PROVIDER=workday`, missing `DATABASE_URL` | All exit 1 with a clear message that echoes no value                                                                    |
| Module-boundary lint rules                                    | Probe files importing `@hr/database` from `src/ai-providers`, and a mock from `apps/` | Both rejected by ESLint (probe files deleted)                                                                           |

**GitHub Actions:** run [49784413276](https://github.com/yarivkedem-ops/hr-assistant/actions/runs/49784413276) on commit `e4e204a` **passed**. Job "Build, lint, test" took 44s, with all 12 steps green, including the PostgreSQL service, the migration round-trip and the integration tests. Job "Secret scan (gitleaks)" took 33s, with history and tree scans green.

**Dependabot:** enabling `dependabot.yml` immediately opened PRs #1–#4. #1–#3 move `actions/checkout`, `setup-node` and `setup-go` to v7. #4 moves `@types/node` to v26. #4 conflicts with the Node 22 runtime, so `@types/node` major bumps are now ignored. All four PRs are left open for the product owner, and none were merged.

## 2. What the tests cover

| Area             | Covered behaviour                                                                                                                                                                                                                                                                                                           |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Config & secrets | Valid load and frozen config; only-mock providers (4 cases); providers must be set explicitly; prod refused; required vars; non-postgres URL; no value echo; TLS `require` refused; numeric bounds; `Secret` redaction in all textual forms; `*_FILE` secrets with conflict, unreadable and empty cases, without path leaks |
| HTTP foundation  | Security headers (CSP `default-src 'none'`, HSTS, nosniff, no-referrer, no CORS); `no-store`; `X-Data-Environment: MOCK`; correlation ID echo, replacement and async propagation; problem+json for 404/400/413/415/429/500/503; 500 hides internals; rate limit with `/healthz` exempt; versioned prefix `/api/v1`          |
| Logging          | Authorization, cookie, token, password, email, displayName and DB URL redacted; query strings stripped; route templates logged instead of raw URLs                                                                                                                                                                          |
| Database         | Clean apply, idempotent re-run, single MOCK marker, CHECK constraints hold even for the owner, `hr_app` cannot UPDATE/DELETE/CREATE/DROP, full rollback and re-apply; readiness reports ready, not-migrated and unreachable                                                                                                 |
| AI layer         | Redaction of email, phone (IL and international), 9-digit ID, card, IBAN and JWT; dates preserved; deterministic intent classification in Hebrew and English, including out-of-scope; no answer without an approved source; fixture extraction validated by schema                                                          |
| HRIS contract    | Explicit `not_supported` result; capability set matches Guide §5                                                                                                                                                                                                                                                            |

## 3. Gaps and known limitations

- No authentication yet. Only non-HR endpoints exist (health, readiness, system info). **No HR data or workflow is exposed in M1.** Auth arrives in M2, before any HR endpoint.
- Rate limiting is keyed by client IP. It moves to the authenticated user in M2. Behind a proxy, `TRUST_PROXY` must be set correctly, or every request appears to come from the proxy.
- The rate-limit store is in-memory, so it is per-instance. A shared store is needed before scaling out (M8).
- `redactForAI` is a baseline pattern filter, not full PII detection. It will be extended in M5. No real AI provider exists.
- GitHub Actions are pinned by major tag, not by commit SHA. SHA pinning is recommended in M8.
- `.env` must not be scanned with `gitleaks dir` and then reported as a leak. The runbook documents this.
