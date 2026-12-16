# QA Report — M8 Hardening

Date: 2026-12-16 · Scope: M8 only (threat model revision, dependency audit, authorization sweep, load smoke test, runbooks, readiness report). **No production deployment.**
Environment: Node 22.23, PostgreSQL 16 (local server, 4 vCPU and 16 GB RAM), Mock HRIS, Mock AI, sample content.

## 1. Results

| Gate                                            | Command                                                                | Result                                                                                                               |
| ----------------------------------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Formatting, lint (0 warnings), typecheck, build | `npm run format:check`, `lint`, `typecheck`, `build`                   | Pass                                                                                                                 |
| Unit, contract, emulation and sweep tests       | `npm run test:coverage`                                                | **560 / 560 pass** (M7: 549), 23 files. Coverage: statements 95.41%, branches 87.52%, functions 96.64%, lines 96.73% |
| Migrations: apply, status, rollback, re-apply   | `npm run db:*`                                                         | Pass (4 migrations)                                                                                                  |
| Integration tests (real PostgreSQL)             | `npm run test:integration`                                             | **49 / 49 pass**                                                                                                     |
| Dependency audit                                | `npm audit --omit=dev` and `npm audit` (all)                           | 0 vulnerabilities in both                                                                                            |
| License inventory (production tree)             | `npm ls --omit=dev --all` + package licenses                           | 66 packages: MIT 51, ISC 6, BlueOak-1.0.0 6, BSD-3-Clause 3. None copyleft or unknown                                |
| Secret scan, history and tree (gitleaks 8.30.1) | `gitleaks git` / `gitleaks dir`                                        | No leaks                                                                                                             |
| CI rehearsal                                    | Every `ci.yml` step on a freshly created database, with `.env` removed | Pass                                                                                                                 |
| Load smoke test                                 | `npm run load:smoke` against the built server                          | See §3                                                                                                               |

**GitHub Actions:** run [49825777492](https://github.com/yarivkedem-ops/hr-assistant/actions/runs/49825777492) on commit `ad7c95d` **passed**, with both jobs green, including the new "all deps, critical only" audit step and checkouts without persisted credentials.

## 2. Security sweep (`tests/unit/security-sweep.test.ts`)

Driven by the **route catalog** that the access-control plugin records for every registered `/api/v1` route (24 routes, one public), so a new endpoint is swept automatically.

| Check                                                                          | Result                                                                                                                                            |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Every route documented in the permission matrix                                | Pass (catalog ↔ doc sync test)                                                                                                                    |
| No token → 401 with a `WWW-Authenticate` challenge; only `system/info` public  | Pass on every route                                                                                                                               |
| Forged token → 401; guest → 403; terminated employee → 403                     | Pass on every route                                                                                                                               |
| Employee, ITAdmin and Auditor call every route aimed at other people's records | No other person's name or comment in any response; every record route ≥ 400; HRIS request, draft, HR-only task and cases unchanged                |
| Error hygiene                                                                  | Every error is problem+json with a correlation ID, and contains no stack, file path, SQL or table names                                           |
| Response headers                                                               | `X-Data-Environment: MOCK`, `no-store`, `nosniff` and no CORS on every response                                                                   |
| Log and audit hygiene                                                          | No names, comments, questions, emails or tokens across the whole sweep                                                                            |
| Mutation check                                                                 | Removing the per-record read check in the leave service made 4 sweep tests fail (all three roles plus error hygiene); restoring it made them pass |

## 3. Load smoke test (`scripts/load-smoke.ts`)

Built server and PostgreSQL. 20 synthetic users (every linked seed person), 20 concurrent workers for 20 s. Rate limits were raised for the run because all users come from one IP.

| Operation                    | Requests | p50 ms | p95 ms | p99 ms | Statuses               | 5xx |
| ---------------------------- | -------- | ------ | ------ | ------ | ---------------------- | --- |
| GET /leave-types             | 4,256    | 5      | 10     | 13     | 200                    | 0   |
| GET /me                      | 10,855   | 5      | 10     | 13     | 200                    | 0   |
| GET /me/leave-balances       | 6,304    | 5      | 10     | 13     | 200                    | 0   |
| GET /me/leave-requests       | 6,360    | 12     | 23     | 30     | 200                    | 0   |
| GET /me/onboarding           | 2,144    | 12     | 23     | 30     | 200                    | 0   |
| POST /knowledge/answers      | 6,474    | 5      | 10     | 14     | 200                    | 0   |
| POST /leave-requests (draft) | 6,307    | 20     | 36     | 46     | 201 (5,383), 422 (924) | 0   |

42,700 requests in 20 s (about 2,100 req/s), **0 server errors**. The 422s come from random dates that are weekends or overlaps. `/readyz` returned 200 afterwards, the server used about 380 MB RSS, and no error-level log line was written. **With default rate limits** (5 s run): 30,936 × 429, 0 × 5xx. The server sheds load cleanly.

## 4. Hardening changes

- Route catalog (`app.routeCatalog`), recorded by the access-control plugin.
- CI: `persist-credentials: false` on both checkouts; an added `npm audit --audit-level=critical` over all dependencies.
- New runbooks: [operations](../runbooks/operations.md) and [security incidents](../runbooks/security-incident.md). `npm run load:smoke` was added.
- Threat model: final MVP revision with the residual-risk register R1–R8. [Readiness report](../m8/readiness-report.md).

## 5. Not done (explicitly out of scope or blocked)

- **No production deployment** (Guide §13). `APP_ENV=prod` is still refused.
- GitHub Actions are not SHA-pinned (R8): the session was limited to this repository and could not read the action repositories to verify commits. Dependabot PRs 1–3 (action major bumps) are still open for the product owner.
- TypeScript 7 (major) was not adopted, and `@types/node` stays on the Node 22 line by design.
- The rate-limit store is still in memory (R4), and there is no retention job (R5, B9).

## 6. Decisions needed

There are no new product decisions. Production needs the blockers B1–B10 and residual risks R1–R8 closed, the Proposed ADRs (003–012) approved, and formal approval from HR, IT/Security and the DPO. See the [readiness report](../m8/readiness-report.md).
