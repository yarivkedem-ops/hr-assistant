# Runbook — Operations

For the API (`dist/api/server.js`) in a **test** environment. Production is not approved (`APP_ENV=prod` is refused at startup). Local development is covered in [local-development.md](local-development.md).

## 1. Start, stop, health

| Item           | How                                                                                                                                                                                                                                              |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Start          | `node --env-file=<env> dist/api/server.js`. On a configuration error it exits 1, naming the variable but never the value                                                                                                                         |
| Stop           | SIGTERM or SIGINT: stops the outbox dispatcher and the onboarding scan, finishes in-flight requests, closes the DB pool. Forced exit after 10 s                                                                                                  |
| Liveness       | `GET /healthz` → 200 `{"status":"ok"}` (no dependencies, not rate limited)                                                                                                                                                                       |
| Readiness      | `GET /readyz` → 200 when PostgreSQL is reachable, migrated, and its data-mode marker is `MOCK`. Otherwise 503; the log line `not ready` names the reason (`unreachable`, `not-migrated`, `data-mode-mismatch`)                                   |
| Migrations     | `npm run db:migrate` / `db:status` with `MIGRATION_DATABASE_URL` (schema-owner role). Never roll back `…m2-audit-event`, `…m4-leave-workflow` or `…m7-onboarding` outside development: the down migrations drop audit history and workflow state |
| Startup banner | A WARN line "DEMO DATA ONLY"; extra WARN lines if `AUTH_JWKS_FILE` or `HR_SCOPES_DEMO` are set (both dev/test only)                                                                                                                              |

## 2. Logs and correlation

- Logs are structured JSON (pino). Every request has a `correlationId`, echoed in the `x-correlation-id` response header and in every error body. The Teams bot uses the activity's correlation ID.
- To investigate a user report, ask for the "Reference" on the error card, or the `correlationId` from the API error, then filter the logs and the audit table by it.
- The logs never contain tokens, cookies, query strings, names, emails, comments, job titles or questions. The security sweep test enforces this. Do not turn on debug logging of request bodies.

## 3. Audit queries (Auditor role, or the DBA with the owner role)

```sql
-- Everything that happened in one request
SELECT occurred_at, actor_id, action, entity_type, entity_id, result, metadata_redacted
  FROM hr.audit_event WHERE correlation_id = '<id>' ORDER BY seq;
```

```sql
-- Denials and rejections in the last 24 h, by reason
SELECT action, result, metadata_redacted->>'reason' AS reason, count(*)
  FROM hr.audit_event
 WHERE occurred_at > now() - interval '24 hours' AND result IN ('denied', 'rejected')
 GROUP BY 1, 2, 3 ORDER BY 4 DESC;
```

The API equivalent is `GET /api/v1/audit/events` (Auditor only; each read is itself audited).

## 4. Background work

| Job                      | Interval                                | Healthy when                                                                                                                                                                         | If not                                                                                                                                                                                                                                                     |
| ------------------------ | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Outbox dispatcher        | `OUTBOX_POLL_MS` (5 s)                  | `SELECT count(*) FROM hr.outbox_event WHERE dispatched_at IS NULL` stays low                                                                                                         | Check `last_error` codes and `attempts`. Rows stop retrying after 10 attempts (backoff capped at 1 h). After fixing the cause: `UPDATE hr.outbox_event SET attempts = 0, available_at = now() WHERE dispatched_at IS NULL AND attempts >= 10` (owner role) |
| Onboarding reminder scan | `ONBOARDING_REMINDER_INTERVAL_MS` (1 h) | Log "onboarding reminders queued" when there is something to send                                                                                                                    | Log "onboarding reminder scan failed" names the error. The scan is idempotent: it is safe to wait for the next run or restart                                                                                                                              |
| Leave status sync        | `LEAVE_STATUS_SYNC_INTERVAL_MS` (5 min) | Log "leave status sync" when a status changed or a check failed; `SELECT count(*) FROM hr.leave_status_watch WHERE closed_at IS NULL` matches the requests still awaiting a decision | `failed` counts checks the HRIS did not answer; they are retried on the next run. Log "leave status sync failed" names the error. Safe to restart at any time                                                                                              |

## 5. Dependency outages (expected behavior)

| Outage             | What users see                                                                                                                                                                                                                                                                                                                                                                  | Data safety                                                                                                                                                                                                                         |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HRIS               | 503 `hris_unavailable` / "HR system temporarily unavailable"; `/me` still answers with `employeeLink: unavailable`. Log lines `HRIS call degraded` (component `hris`) show each timeout, retry or short-circuit, with `operation`, `outcome`, `attempts` and `breaker`. While the breaker is `open`, calls fail at once for `HRIS_BREAKER_COOLDOWN_MS`, then one probe is tried | Record access is denied rather than guessed; writes are not half-done (keys released, derived HRIS keys) and are never retried automatically. A transaction idle longer than the HRIS budget is ended by PostgreSQL and rolled back |
| AI provider        | Teams shows the structured menu; knowledge answers refuse with "contact HR"                                                                                                                                                                                                                                                                                                     | Workflows never depend on the AI                                                                                                                                                                                                    |
| Entra signing keys | 503 on authenticated routes                                                                                                                                                                                                                                                                                                                                                     | No token is accepted without verification                                                                                                                                                                                           |
| PostgreSQL         | `/readyz` 503; writes fail with 500/503                                                                                                                                                                                                                                                                                                                                         | Transactions roll back; the outbox keeps undelivered events                                                                                                                                                                         |

## 6. Configuration changes

Deployment uses the container image: build, migrations and run flags are in [container.md](container.md).

Everything is in environment variables, validated at startup ([`.env.example`](../../.env.example)). Secrets (`DATABASE_URL`, `MIGRATION_DATABASE_URL`) can be given as `*_FILE` paths. A restart is needed for any change. Only `mock` providers are accepted; enabling a real HRIS or AI provider is a code change behind an approved ADR. `HRIS_APPROVAL_URL` moves every leave decision to the HRIS's own UI (ADR-012 case 2); managers then see their queue in Teams with a link instead of decision buttons.

## 7. Known operational limits (see the readiness report)

- Rate-limit counters are in memory and per instance. With more than one instance, the effective limit multiplies.
- Mock HRIS state is in memory and resets on restart. Drafts, cases and outbox rows in PostgreSQL remain.
- There is no retention cleanup yet for audit events, drafts, idempotency keys, closed cases or dispatched outbox rows (B9).

## 8. Load smoke test

Against a running test instance that uses the dev key set (`AUTH_JWKS_FILE`), with the rate limits raised for the run (every virtual user comes from one IP):

```bash
LOAD_BASE_URL=http://127.0.0.1:3000 LOAD_CONCURRENCY=20 LOAD_SECONDS=20 npm run load:smoke
```

It prints p50, p95 and p99 per operation, writes `load-smoke-result.json`, and exits 1 on any 5xx or network failure. The M8 result is in the [readiness report](../m8/readiness-report.md#6-load-smoke-result-m8).
