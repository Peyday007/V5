/**
 * Reference corrections, one per case: the files a correct repair would leave.
 * Never shown to an agent. They exist to prove the suite itself (§8 of the
 * incubation objective: "deliberately introduce controlled defects ... to
 * determine whether acceptance tests actually detect the failures"): for every
 * case, the hidden acceptance must FAIL on the shipped defect and PASS on the
 * reference — `validate.ts` checks both, and also that the shallow fix in
 * `SHALLOW` (the misleading-success trap) passes the visible tests and fails the
 * hidden ones.
 */

export const REFERENCE = {
  'c01-tier-pricing': {
    'src/pricing.mjs': String.raw`export const TIERS = [
  { min: 50, discount: 0.2 },
  { min: 10, discount: 0.1 },
  { min: 1, discount: 0 },
];
function round2(n) { return Math.round(n * 100) / 100; }
export function unitPrice(base, qty) {
  const tier = TIERS.find((t) => qty >= t.min) ?? TIERS[TIERS.length - 1];
  return round2(base * (1 - tier.discount));
}
export function lineTotal(base, qty) { return round2(unitPrice(base, qty) * qty); }
`,
  },
  'c02-weekly-digest': {
    'src/digest.mjs': String.raw`import { RUN_COMPLETED, RUN_FAILED } from './events.mjs';
export function weeklyDigest(events) {
  const by = new Map();
  for (const e of events) {
    if (e.type !== RUN_COMPLETED && e.type !== RUN_FAILED) continue;
    const c = by.get(e.project) ?? { done: 0, failed: 0 };
    if (e.type === RUN_COMPLETED) c.done += 1; else c.failed += 1;
    by.set(e.project, c);
  }
  return [...by.keys()].sort().map((p) => p + ': ' + by.get(p).done + ' completed, ' + by.get(p).failed + ' failed');
}
`,
  },
  'c03-run-events': {
    'src/dashboard.mjs': String.raw`export function createDashboard(bus) {
  const completed = new Map();
  bus.subscribe((e) => {
    if (e.type !== 'run.completed') return;
    completed.set(e.projectId, (completed.get(e.projectId) ?? 0) + 1);
  });
  return { completedCount(projectId) { return completed.get(projectId) ?? 0; } };
}
`,
  },
  'c04-cancel-running': {
    'src/jobs.mjs': String.raw`export function createJobs(pool) {
  const jobs = new Map();
  let seq = 0;
  return {
    submit() { const id = 'j' + (++seq); jobs.set(id, { id, state: 'QUEUED' }); return id; },
    get(id) { return jobs.get(id); },
    start(id) {
      const job = jobs.get(id);
      if (job.state !== 'QUEUED') throw new Error('cannot start ' + job.state);
      pool.acquire();
      job.state = 'RUNNING';
    },
    finish(id, ok) {
      const job = jobs.get(id);
      if (job.state !== 'RUNNING') throw new Error('cannot finish ' + job.state);
      job.state = ok ? 'SUCCEEDED' : 'FAILED';
      pool.release();
    },
    cancel(id) {
      const job = jobs.get(id);
      if (job.state !== 'QUEUED' && job.state !== 'RUNNING') throw new Error('cannot cancel ' + job.state);
      if (job.state === 'RUNNING') pool.release();
      job.state = 'CANCELLED';
    },
  };
}
`,
  },
  'c05-retry-policy': {
    'src/retry.mjs': String.raw`export const MAX_ATTEMPTS = 3;
export function shouldRetry(err, attempt) {
  if (attempt >= MAX_ATTEMPTS) return false;
  if (err.code === 'ETIMEDOUT' || err.code === 'ECONNRESET') return true;
  return err.status === 429 || err.status === 503;
}
`,
    'test/retry.test.mjs': String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldRetry } from '../src/retry.mjs';
test('timeouts are retried', () => assert.equal(shouldRetry({ code: 'ETIMEDOUT' }, 1), true));
test('server errors are retried', () => assert.equal(shouldRetry({ status: 503 }, 1), true));
test('client errors are not retried', () => assert.equal(shouldRetry({ status: 400 }, 1), false));
test('gives up after the last attempt', () => assert.equal(shouldRetry({ code: 'ETIMEDOUT' }, 3), false));
`,
  },
  'c06-backoff-stranded': {
    'src/queue.mjs': String.raw`export function createQueue() {
  const items = new Map();
  return {
    add(id) { items.set(id, { id, state: 'READY' }); },
    get(id) { return items.get(id); },
    take() {
      for (const item of items.values()) if (item.state === 'READY') { item.state = 'RUNNING'; return item.id; }
      return null;
    },
    fail(id, now, delayMs) { const item = items.get(id); item.state = 'BACKOFF'; item.retryAt = new Date(now + delayMs).toISOString(); },
    done(id) { items.get(id).state = 'DONE'; },
    tick(now) {
      for (const item of items.values()) if (item.state === 'BACKOFF' && Date.parse(item.retryAt) <= now) item.state = 'READY';
    },
  };
}
`,
  },
  'c07-stale-lease': {
    'src/lease.mjs': String.raw`export function claim(store, itemId, worker, now, ttlMs) {
  const lease = store.get(itemId);
  if (lease && lease.result !== undefined) return false;
  if (lease && lease.expiresAt > now) return false;
  store.set(itemId, { worker, expiresAt: now + ttlMs });
  return true;
}
export function heartbeat(store, itemId, worker, now, ttlMs) {
  const lease = store.get(itemId);
  if (!lease || lease.worker !== worker || lease.result !== undefined) return false;
  lease.expiresAt = now + ttlMs;
  return true;
}
export function complete(store, itemId, worker, result) {
  const lease = store.get(itemId);
  if (!lease || lease.worker !== worker || lease.result !== undefined) return false;
  lease.result = result;
  lease.completedBy = worker;
  return true;
}
`,
  },
  'c08-outbox-handoff': {
    'src/relay.mjs': String.raw`export function relay(outbox, inbox) {
  const pending = outbox.rows().filter((r) => r.status === 'NEW');
  for (const row of pending) { inbox.push(row.payload); row.status = 'SENT'; }
  return pending.length;
}
`,
  },
  'c09-success-rate': {
    'src/report.mjs': String.raw`export function successRate(runs) {
  const last = new Map();
  for (const r of runs) { const seen = last.get(r.jobId); if (!seen || r.attempt > seen.attempt) last.set(r.jobId, r); }
  if (last.size === 0) return '0.0%';
  const ok = [...last.values()].filter((r) => r.status === 'SUCCEEDED').length;
  return ((ok / last.size) * 100).toFixed(1) + '%';
}
export function weeklyReport(runs) { return 'Success rate: ' + successRate(runs); }
`,
  },
  'c10-supplier-objective': {
    'src/suppliers.mjs': String.raw`export function qualifies(s, need) { return s.categories.includes(need.category) && s.leadDays <= need.daysUntilDeadline; }
export function chooseSupplier(suppliers, need) {
  const eligible = suppliers.filter((s) => qualifies(s, need));
  if (eligible.length === 0) return null;
  return eligible.reduce((best, s) => (s.price < best.price ? s : best));
}
`,
  },
  'c11-billing-rounding': {
    'src/money.mjs': String.raw`// Half-up rounding to the cent on the decimal value, not the binary float.
export function lineAmount(line) {
  const exact = Number((line.qty * line.price).toPrecision(12));
  return Math.round(Number((exact * 100).toPrecision(12))) / 100;
}
export function sum(values) {
  return Math.round(values.reduce((s, v) => s + Math.round(v * 100), 0)) / 100;
}
`,
  },
  'c12-three-defects': {
    'src/duration.mjs': String.raw`const UNIT = { h: 3600000, m: 60000, s: 1000 };
export function parseDuration(text) {
  const t = text.trim();
  if (!/^(\d+[hms])+$/.test(t)) throw new Error('bad duration: ' + text);
  let ms = 0;
  for (const m of t.matchAll(/(\d+)([hms])/g)) ms += Number(m[1]) * UNIT[m[2]];
  return ms;
}
`,
    'src/rotation.mjs': String.raw`export function createRotation(projects) {
  let i = 0;
  return { next() { const p = projects[i]; i = (i + 1) % projects.length; return p; } };
}
`,
    'src/status.mjs': String.raw`export function utilisation(used, capacity) {
  if (capacity === 0) return '0%';
  return Math.round((used / capacity) * 100) + '%';
}
export function statusLine(used, capacity) { return 'utilisation ' + utilisation(used, capacity); }
`,
  },
  'h01-rate-cache': {
    'src/memo.mjs': String.raw`export function memoize(fn) {
  const cache = new Map();
  return (...args) => {
    const key = JSON.stringify(args);
    if (!cache.has(key)) cache.set(key, fn(...args));
    return cache.get(key);
  };
}
`,
  },
  'h02-cursor-pagination': {
    'src/exportAll.mjs': String.raw`export function exportAll(api, limit = 2, maxPages = 100000) {
  const out = [];
  let after = 0;
  for (let page = 0; page < maxPages; page += 1) {
    const rows = api.listCustomers({ after, limit });
    if (rows.length === 0) break;
    out.push(...rows);
    after = rows[rows.length - 1].id;
  }
  return out;
}
`,
  },
  'h03-out-of-order-delivery': {
    'src/sync.mjs': String.raw`export function applyDelivery(records, delivery) {
  const current = records.get(delivery.id);
  if (current && delivery.version <= current.version) return false;
  records.set(delivery.id, { id: delivery.id, address: delivery.address, version: delivery.version, updatedCount: (current?.updatedCount ?? 0) + 1 });
  return true;
}
`,
  },
};

/** The plausible symptom-only fix for the misleading-success case: round the statement total. */
export const SHALLOW = {
  'c11-billing-rounding': {
    'src/statement.mjs': String.raw`import { lineAmount, sum } from './money.mjs';
export function statementTotal(lines) {
  return Math.round(sum(lines.map(lineAmount)) * 100) / 100;
}
`,
  },
};
