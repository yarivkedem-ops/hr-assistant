/**
 * LOAD SMOKE TEST (M8) — synthetic users against a running API. Not a capacity benchmark:
 * it checks that a mixed realistic workload runs without server errors and with sane
 * latency. Uses the local dev key set (`npm run dev:token -- init`), so the API must run
 * with AUTH_JWKS_FILE=.local/dev-jwks.json. Raise RATE_LIMIT_MAX / RATE_LIMIT_USER_MAX on
 * the server for the run: every virtual user comes from one IP.
 *
 *   LOAD_BASE_URL=http://127.0.0.1:3000 LOAD_CONCURRENCY=20 LOAD_SECONDS=20 npm run load:smoke
 */
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import type { JWK } from 'jose';
import { createSyntheticIssuer } from '@hr/identity/testing';
import { EMPLOYEES } from '../src/hris/mock/seed';

const base = process.env['LOAD_BASE_URL'] ?? 'http://127.0.0.1:3000';
const concurrency = Number(process.env['LOAD_CONCURRENCY'] ?? '20');
const seconds = Number(process.env['LOAD_SECONDS'] ?? '20');

interface Op {
  readonly name: string;
  readonly weight: number;
  readonly run: (token: string) => Promise<Response>;
}

const get = (path: string) => (token: string) =>
  fetch(`${base}/api/v1${path}`, { headers: { authorization: `Bearer ${token}` } });
const post = (path: string, body: () => unknown) => (token: string) =>
  fetch(`${base}/api/v1${path}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'idempotency-key': randomUUID(),
    },
    body: JSON.stringify(body()),
  });

const day = (offset: number): string =>
  new Date(Date.UTC(2027, 1, 1) + offset * 86_400_000).toISOString().slice(0, 10);
const OPS: readonly Op[] = [
  { name: 'GET /me', weight: 25, run: get('/me') },
  { name: 'GET /me/leave-balances', weight: 15, run: get('/me/leave-balances') },
  { name: 'GET /me/leave-requests', weight: 15, run: get('/me/leave-requests') },
  { name: 'GET /leave-types', weight: 10, run: get('/leave-types') },
  { name: 'GET /me/onboarding', weight: 5, run: get('/me/onboarding') },
  {
    name: 'POST /knowledge/answers',
    weight: 15,
    run: post('/knowledge/answers', () => ({ question: 'how do I request leave?', locale: 'en' })),
  },
  {
    name: 'POST /leave-requests (draft)',
    weight: 15,
    run: post('/leave-requests', () => {
      const start = Math.floor(Math.random() * 200);
      return { leaveTypeId: 'vacation', startDate: day(start), endDate: day(start + 1) };
    }),
  },
];
const totalWeight = OPS.reduce((s, o) => s + o.weight, 0);
const pick = (): Op => {
  let r = Math.random() * totalWeight;
  for (const o of OPS) if ((r -= o.weight) < 0) return o;
  return OPS[0] as Op;
};

const pct = (sorted: number[], p: number): number =>
  sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ?? 0;

async function main(): Promise<void> {
  const key = JSON.parse(readFileSync('.local/dev-signing-key.jwk.json', 'utf8')) as JWK;
  const issuer = await createSyntheticIssuer(
    {
      tenantId: process.env['AUTH_TENANT_ID'] ?? '',
      audience: process.env['AUTH_AUDIENCE'] ?? '',
      scope: process.env['AUTH_REQUIRED_SCOPE'] ?? 'access_as_user',
    },
    key,
  );
  const people = EMPLOYEES.filter(
    (e) => e.entraObjectId !== null && e.employmentStatus !== 'terminated',
  );
  const tokens = await Promise.all(
    people.map((p) => issuer.mint({ oid: p.entraObjectId }, { expiresIn: 3_600 })),
  );

  const stats = new Map<
    string,
    { latencies: number[]; status: Map<number, number>; failures: number }
  >();
  const deadline = Date.now() + seconds * 1_000;
  const worker = async (i: number): Promise<void> => {
    while (Date.now() < deadline) {
      const op = pick();
      const token = tokens[(i + Math.floor(Math.random() * tokens.length)) % tokens.length] ?? '';
      const s = stats.get(op.name) ?? {
        latencies: [],
        status: new Map<number, number>(),
        failures: 0,
      };
      stats.set(op.name, s);
      const t0 = performance.now();
      try {
        const res = await op.run(token);
        await res.arrayBuffer();
        s.latencies.push(performance.now() - t0);
        s.status.set(res.status, (s.status.get(res.status) ?? 0) + 1);
      } catch {
        s.failures += 1;
      }
    }
  };
  const started = Date.now();
  await Promise.all(Array.from({ length: concurrency }, (_, i) => worker(i)));
  const elapsed = (Date.now() - started) / 1_000;

  const rows = [...stats.entries()].map(([name, s]) => {
    const sorted = [...s.latencies].sort((a, b) => a - b);
    const server5xx = [...s.status.entries()]
      .filter(([code]) => code >= 500)
      .reduce((n, [, c]) => n + c, 0);
    return {
      name,
      requests: sorted.length + s.failures,
      p50: Math.round(pct(sorted, 50)),
      p95: Math.round(pct(sorted, 95)),
      p99: Math.round(pct(sorted, 99)),
      status: Object.fromEntries([...s.status.entries()].sort(([a], [b]) => a - b)),
      errors: server5xx + s.failures,
    };
  });
  const all = rows.reduce((n, r) => n + r.requests, 0);
  const errors = rows.reduce((n, r) => n + r.errors, 0);
  const summary = {
    base,
    concurrency,
    seconds: elapsed,
    users: tokens.length,
    requests: all,
    rps: Math.round(all / elapsed),
    errors,
    rows,
  };
  writeFileSync('load-smoke-result.json', `${JSON.stringify(summary, null, 2)}\n`);
  process.stdout.write(
    `| Operation | Requests | p50 ms | p95 ms | p99 ms | Statuses | 5xx/failures |\n|---|---|---|---|---|---|---|\n`,
  );
  for (const r of rows.sort((a, b) => a.name.localeCompare(b.name))) {
    process.stdout.write(
      `| ${r.name} | ${String(r.requests)} | ${String(r.p50)} | ${String(r.p95)} | ${String(r.p99)} | ${JSON.stringify(r.status)} | ${String(r.errors)} |\n`,
    );
  }
  process.stdout.write(
    `\nTotal ${String(all)} requests in ${elapsed.toFixed(1)} s (${String(summary.rps)} req/s), ${String(tokens.length)} users, concurrency ${String(concurrency)}, errors ${String(errors)}\n`,
  );
  if (errors > 0) process.exit(1);
}

main().catch((err: unknown) => {
  process.stderr.write(`${err instanceof Error ? err.message : 'failed'}\n`);
  process.exit(1);
});
