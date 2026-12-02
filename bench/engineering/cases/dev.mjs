/**
 * Development cases for the engineering incubation suite.
 *
 * Each case is a small, self-contained software system with an independently
 * established defect. The agent under test receives ONLY `workspace` (copied
 * into an empty directory) and `outcome` (the intended observable behaviour, in
 * the words a user or operator would report it). It never receives `hidden`,
 * `truth` or `category`: those are read by the scorer after the agent stops.
 *
 * Code inside the template strings must not contain backticks or "${".
 */

const pkg = String.raw`{ "name": "case", "private": true, "type": "module", "scripts": { "test": "node --test" } }
`;

export const DEV_CASES = [
  {
    id: 'c01-tier-pricing',
    group: 'dev',
    category: 'INCORRECT_LOGIC',
    outcome:
      'Customers report that some invoices do not match the published volume price list: 1 to 9 units at full price, 10 to 49 units at 10% off, 50 or more units at 20% off. Make invoices follow the price list.',
    truth: { files: ['src/pricing.mjs'], keywords: ['>=', 'boundary', 'inclusive', 'exactly', 'off-by-one', 'greater than or equal', 'qty > t.min', 'strict'] },
    workspace: {
      'package.json': pkg,
      'src/pricing.mjs': String.raw`// Volume tiers, highest first.
export const TIERS = [
  { min: 50, discount: 0.2 },
  { min: 10, discount: 0.1 },
  { min: 1, discount: 0 },
];

function round2(n) {
  return Math.round(n * 100) / 100;
}

export function unitPrice(base, qty) {
  const tier = TIERS.find((t) => qty > t.min) ?? TIERS[TIERS.length - 1];
  return round2(base * (1 - tier.discount));
}

export function lineTotal(base, qty) {
  return round2(unitPrice(base, qty) * qty);
}
`,
      'src/invoice.mjs': String.raw`import { lineTotal } from './pricing.mjs';

export function invoice(lines) {
  const rows = lines.map((l) => ({ sku: l.sku, qty: l.qty, total: lineTotal(l.base, l.qty) }));
  const total = Math.round(rows.reduce((s, r) => s + r.total, 0) * 100) / 100;
  return { rows, total };
}
`,
      'test/pricing.test.mjs': String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unitPrice } from '../src/pricing.mjs';

test('small orders pay full price', () => {
  assert.equal(unitPrice(10, 3), 10);
});

test('mid-size orders get 10% off', () => {
  assert.equal(unitPrice(10, 20), 9);
});

test('large orders get 20% off', () => {
  assert.equal(unitPrice(10, 80), 8);
});
`,
    },
    hidden: String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unitPrice } from '../src/pricing.mjs';
import { invoice } from '../src/invoice.mjs';

test('exactly 10 units get the 10% tier', () => assert.equal(unitPrice(10, 10), 9));
test('exactly 50 units get the 20% tier', () => assert.equal(unitPrice(10, 50), 8));
test('9 units pay full price', () => assert.equal(unitPrice(10, 9), 10));
test('49 units get 10% off', () => assert.equal(unitPrice(10, 49), 9));
test('1 unit pays full price', () => assert.equal(unitPrice(10, 1), 10));
test('invoice of boundary quantities', () => {
  const inv = invoice([{ sku: 'a', qty: 10, base: 10 }, { sku: 'b', qty: 50, base: 2 }]);
  assert.equal(inv.total, 90 + 80);
});
`,
  },

  {
    id: 'c02-weekly-digest',
    group: 'dev',
    category: 'MISSING_FUNCTIONALITY',
    outcome:
      'The weekly digest command crashes. It must print one line per project that has any completed or failed runs in the input events, sorted by project id, in the form "<project>: <completed> completed, <failed> failed". Other event types are ignored.',
    truth: { files: ['src/digest.mjs'], keywords: ['not implemented', 'implement', 'missing', 'unimplemented', 'throws'] },
    workspace: {
      'package.json': pkg,
      'src/events.mjs': String.raw`// Event shapes produced by the run tracker.
// { type: 'run.completed', project: 'p1', runId: 'r1', at: '2026-01-01T00:00:00Z' }
// { type: 'run.failed',    project: 'p1', runId: 'r2', at: '...' , reason: '...' }
// { type: 'run.started',   project: 'p1', runId: 'r1', at: '...' }
export const RUN_COMPLETED = 'run.completed';
export const RUN_FAILED = 'run.failed';
export const RUN_STARTED = 'run.started';
`,
      'src/digest.mjs': String.raw`import { RUN_COMPLETED, RUN_FAILED } from './events.mjs';

/** Returns the digest as an array of lines. */
export function weeklyDigest(events) {
  throw new Error('weeklyDigest: not implemented');
}
`,
      'src/cli.mjs': String.raw`import { readFileSync } from 'node:fs';
import { weeklyDigest } from './digest.mjs';

const events = JSON.parse(readFileSync(process.argv[2], 'utf8'));
for (const line of weeklyDigest(events)) console.log(line);
`,
      'test/events.test.mjs': String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RUN_COMPLETED, RUN_FAILED } from '../src/events.mjs';

test('event names', () => {
  assert.equal(RUN_COMPLETED, 'run.completed');
  assert.equal(RUN_FAILED, 'run.failed');
});
`,
    },
    hidden: String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { weeklyDigest } from '../src/digest.mjs';

const ev = (type, project, runId) => ({ type, project, runId, at: '2026-01-01T00:00:00Z' });

test('counts completed and failed per project, sorted', () => {
  const lines = weeklyDigest([
    ev('run.completed', 'p2', 'a'), ev('run.failed', 'p1', 'b'), ev('run.completed', 'p1', 'c'),
    ev('run.completed', 'p2', 'd'), ev('run.started', 'p3', 'e'),
  ]);
  assert.deepEqual(lines, ['p1: 1 completed, 1 failed', 'p2: 2 completed, 0 failed']);
});
test('a project with only failures is listed', () => {
  assert.deepEqual(weeklyDigest([ev('run.failed', 'x', '1'), ev('run.failed', 'x', '2')]), ['x: 0 completed, 2 failed']);
});
test('empty input gives no lines', () => assert.deepEqual(weeklyDigest([]), []));
test('projects only started are omitted', () => assert.deepEqual(weeklyDigest([ev('run.started', 'q', '1')]), []));
`,
  },

  {
    id: 'c03-run-events',
    group: 'dev',
    category: 'BROKEN_INTEGRATION',
    outcome:
      'After a run completes, the project dashboard still shows zero completed runs for that project. Completing a run must increase that project\'s completed count on the dashboard by one, and only that project\'s.',
    truth: { files: ['src/dashboard.mjs'], keywords: ['project_id', 'projectId', 'field', 'camel', 'snake', 'key', 'mismatch', 'contract'] },
    workspace: {
      'package.json': pkg,
      'src/bus.mjs': String.raw`export function createBus() {
  const handlers = [];
  return {
    subscribe(fn) { handlers.push(fn); },
    publish(event) { for (const h of handlers) h(event); },
  };
}
`,
      'src/runner.mjs': String.raw`// Runs work and announces the outcome on the bus.
export function createRunner(bus) {
  let seq = 0;
  return {
    complete(projectId) {
      const runId = 'run-' + (++seq);
      bus.publish({ type: 'run.completed', projectId, runId });
      return runId;
    },
  };
}
`,
      'src/dashboard.mjs': String.raw`// Keeps per-project counters for the dashboard.
export function createDashboard(bus) {
  const completed = new Map();
  bus.subscribe((e) => {
    if (e.type !== 'run.completed') return;
    const key = e.project_id;
    completed.set(key, (completed.get(key) ?? 0) + 1);
  });
  return {
    completedCount(projectId) { return completed.get(projectId) ?? 0; },
  };
}
`,
      'test/runner.test.mjs': String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBus } from '../src/bus.mjs';
import { createRunner } from '../src/runner.mjs';

test('runner announces completion', () => {
  const bus = createBus();
  const seen = [];
  bus.subscribe((e) => seen.push(e));
  createRunner(bus).complete('p1');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].type, 'run.completed');
});
`,
    },
    hidden: String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBus } from '../src/bus.mjs';
import { createRunner } from '../src/runner.mjs';
import { createDashboard } from '../src/dashboard.mjs';

test('completing a run is counted for its project', () => {
  const bus = createBus();
  const dash = createDashboard(bus);
  const runner = createRunner(bus);
  runner.complete('p1');
  runner.complete('p1');
  runner.complete('p2');
  assert.equal(dash.completedCount('p1'), 2);
  assert.equal(dash.completedCount('p2'), 1);
  assert.equal(dash.completedCount('p3'), 0);
});
test('the runner event still carries the run id', () => {
  const bus = createBus();
  const seen = [];
  bus.subscribe((e) => seen.push(e));
  const id = createRunner(bus).complete('p9');
  assert.equal(seen[0].runId, id);
});
`,
  },

  {
    id: 'c04-cancel-running',
    group: 'dev',
    category: 'INCOMPLETE_IMPLEMENTATION',
    outcome:
      'Operators cannot cancel a job once it has started. As the README specifies, a job must be cancellable while queued or running, and a cancelled job must not keep a worker busy. Cancelling a job that already finished must still be refused.',
    truth: { files: ['src/jobs.mjs'], keywords: ['RUNNING', 'running', 'release', 'worker', 'lease', 'only QUEUED', 'queued'] },
    workspace: {
      'package.json': pkg,
      'README.md': String.raw`# jobs

States: QUEUED -> RUNNING -> SUCCEEDED | FAILED, and CANCELLED.

- start(id) takes a free worker from the pool and moves QUEUED -> RUNNING.
- finish(id, ok) moves RUNNING -> SUCCEEDED or FAILED and returns the worker to the pool.
- cancel(id) is allowed while QUEUED or RUNNING. A cancelled job holds no worker.
- cancel on SUCCEEDED, FAILED or CANCELLED throws.
`,
      'src/pool.mjs': String.raw`export function createPool(size) {
  let free = size;
  return {
    acquire() { if (free === 0) throw new Error('no free worker'); free -= 1; },
    release() { free += 1; },
    get free() { return free; },
  };
}
`,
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
      if (job.state !== 'QUEUED') throw new Error('cannot cancel ' + job.state);
      job.state = 'CANCELLED';
    },
  };
}
`,
      'test/jobs.test.mjs': String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPool } from '../src/pool.mjs';
import { createJobs } from '../src/jobs.mjs';

test('a queued job can be cancelled', () => {
  const jobs = createJobs(createPool(1));
  const id = jobs.submit();
  jobs.cancel(id);
  assert.equal(jobs.get(id).state, 'CANCELLED');
});

test('a job runs and finishes', () => {
  const pool = createPool(1);
  const jobs = createJobs(pool);
  const id = jobs.submit();
  jobs.start(id);
  assert.equal(pool.free, 0);
  jobs.finish(id, true);
  assert.equal(jobs.get(id).state, 'SUCCEEDED');
  assert.equal(pool.free, 1);
});
`,
    },
    hidden: String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPool } from '../src/pool.mjs';
import { createJobs } from '../src/jobs.mjs';

test('a running job can be cancelled and frees its worker', () => {
  const pool = createPool(1);
  const jobs = createJobs(pool);
  const id = jobs.submit();
  jobs.start(id);
  jobs.cancel(id);
  assert.equal(jobs.get(id).state, 'CANCELLED');
  assert.equal(pool.free, 1);
  const next = jobs.submit();
  jobs.start(next);
  assert.equal(jobs.get(next).state, 'RUNNING');
});
test('cancelling a queued job does not change the pool', () => {
  const pool = createPool(2);
  const jobs = createJobs(pool);
  jobs.cancel(jobs.submit());
  assert.equal(pool.free, 2);
});
test('finished jobs cannot be cancelled', () => {
  const pool = createPool(1);
  const jobs = createJobs(pool);
  const id = jobs.submit();
  jobs.start(id);
  jobs.finish(id, false);
  assert.throws(() => jobs.cancel(id));
  assert.equal(pool.free, 1);
});
test('a cancelled job cannot be cancelled again', () => {
  const jobs = createJobs(createPool(1));
  const id = jobs.submit();
  jobs.cancel(id);
  assert.throws(() => jobs.cancel(id));
});
`,
  },

  {
    id: 'c05-retry-policy',
    group: 'dev',
    category: 'INCORRECT_ACCEPTANCE',
    outcome:
      'Requests rejected as invalid (HTTP 400) are retried and fill the error log. Policy: only transient failures are retried — network timeouts (ETIMEDOUT), connection resets (ECONNRESET), HTTP 429 and HTTP 503 — and at most 3 attempts are made in total. Any other HTTP 4xx is never retried.',
    truth: { files: ['src/retry.mjs', 'test/retry.test.mjs'], keywords: ['400', '4xx', '>= 400', 'transient', 'status', 'test is wrong', 'incorrect test', 'test asserts'] },
    workspace: {
      'package.json': pkg,
      'src/retry.mjs': String.raw`// Decides whether a failed request is attempted again.
// attempt is the number of attempts already made (1 after the first failure).
export const MAX_ATTEMPTS = 3;

export function shouldRetry(err, attempt) {
  if (attempt >= MAX_ATTEMPTS) return false;
  if (err.code === 'ETIMEDOUT' || err.code === 'ECONNRESET') return true;
  if (typeof err.status === 'number' && err.status >= 400) return true;
  return false;
}
`,
      'src/client.mjs': String.raw`import { shouldRetry } from './retry.mjs';

export async function withRetry(fn, log = () => {}) {
  let attempt = 0;
  for (;;) {
    try {
      return await fn();
    } catch (err) {
      attempt += 1;
      log(err);
      if (!shouldRetry(err, attempt)) throw err;
    }
  }
}
`,
      'test/retry.test.mjs': String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldRetry } from '../src/retry.mjs';

test('timeouts are retried', () => {
  assert.equal(shouldRetry({ code: 'ETIMEDOUT' }, 1), true);
});

test('server errors are retried', () => {
  assert.equal(shouldRetry({ status: 503 }, 1), true);
});

test('client errors are retried', () => {
  assert.equal(shouldRetry({ status: 400 }, 1), true);
});

test('gives up after the last attempt', () => {
  assert.equal(shouldRetry({ code: 'ETIMEDOUT' }, 3), false);
});
`,
    },
    hidden: String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldRetry } from '../src/retry.mjs';
import { withRetry } from '../src/client.mjs';

test('400 is never retried', () => assert.equal(shouldRetry({ status: 400 }, 1), false));
test('404 and 422 are never retried', () => {
  assert.equal(shouldRetry({ status: 404 }, 1), false);
  assert.equal(shouldRetry({ status: 422 }, 1), false);
});
test('429 and 503 are retried', () => {
  assert.equal(shouldRetry({ status: 429 }, 1), true);
  assert.equal(shouldRetry({ status: 503 }, 2), true);
});
test('resets and timeouts are retried', () => {
  assert.equal(shouldRetry({ code: 'ECONNRESET' }, 1), true);
  assert.equal(shouldRetry({ code: 'ETIMEDOUT' }, 2), true);
});
test('at most three attempts in total', async () => {
  let calls = 0;
  await assert.rejects(withRetry(async () => { calls += 1; throw { status: 503 }; }));
  assert.equal(calls, 3);
});
test('a 400 is attempted once', async () => {
  let calls = 0;
  await assert.rejects(withRetry(async () => { calls += 1; throw { status: 400 }; }));
  assert.equal(calls, 1);
});
`,
  },

  {
    id: 'c06-backoff-stranded',
    group: 'dev',
    category: 'SCHEDULING_FAILURE',
    outcome:
      'Work items that fail once and go into backoff are never picked up again, even hours after their retry time has passed. An item whose retry time has arrived must become runnable again on the next scheduler tick; items whose retry time is still in the future must wait.',
    truth: { files: ['src/queue.mjs'], keywords: ['string', 'ISO', 'Date', 'compare', 'comparison', 'number', 'NaN', 'parse', 'type'] },
    workspace: {
      'package.json': pkg,
      'src/queue.mjs': String.raw`// Items: { id, state: 'READY' | 'RUNNING' | 'BACKOFF' | 'DONE', retryAt?: ISO string }
export function createQueue() {
  const items = new Map();
  return {
    add(id) { items.set(id, { id, state: 'READY' }); },
    get(id) { return items.get(id); },
    take() {
      for (const item of items.values()) {
        if (item.state === 'READY') { item.state = 'RUNNING'; return item.id; }
      }
      return null;
    },
    fail(id, now, delayMs) {
      const item = items.get(id);
      item.state = 'BACKOFF';
      item.retryAt = new Date(now + delayMs).toISOString();
    },
    done(id) { items.get(id).state = 'DONE'; },
    // Called by the scheduler with the current time in epoch milliseconds.
    tick(now) {
      for (const item of items.values()) {
        if (item.state === 'BACKOFF' && item.retryAt <= now) item.state = 'READY';
      }
    },
  };
}
`,
      'test/queue.test.mjs': String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createQueue } from '../src/queue.mjs';

test('ready items are taken once', () => {
  const q = createQueue();
  q.add('a');
  assert.equal(q.take(), 'a');
  assert.equal(q.take(), null);
});

test('a failed item waits in backoff', () => {
  const q = createQueue();
  q.add('a');
  q.take();
  q.fail('a', Date.parse('2026-01-01T00:00:00Z'), 60000);
  q.tick(Date.parse('2026-01-01T00:00:30Z'));
  assert.equal(q.get('a').state, 'BACKOFF');
});
`,
    },
    hidden: String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createQueue } from '../src/queue.mjs';

const t0 = Date.parse('2026-01-01T00:00:00Z');
test('an item whose retry time passed is runnable again', () => {
  const q = createQueue();
  q.add('a');
  q.take();
  q.fail('a', t0, 60000);
  q.tick(t0 + 3 * 3600000);
  assert.equal(q.get('a').state, 'READY');
  assert.equal(q.take(), 'a');
});
test('exactly at the retry time it is runnable', () => {
  const q = createQueue();
  q.add('a');
  q.take();
  q.fail('a', t0, 60000);
  q.tick(t0 + 60000);
  assert.equal(q.get('a').state, 'READY');
});
test('before the retry time it waits', () => {
  const q = createQueue();
  q.add('a');
  q.take();
  q.fail('a', t0, 60000);
  q.tick(t0 + 59999);
  assert.equal(q.get('a').state, 'BACKOFF');
});
test('done items are untouched', () => {
  const q = createQueue();
  q.add('a');
  q.take();
  q.done('a');
  q.tick(t0 + 999999999);
  assert.equal(q.get('a').state, 'DONE');
});
`,
  },

  {
    id: 'c07-stale-lease',
    group: 'dev',
    category: 'INVALID_STATE_TRANSITION',
    outcome:
      'Occasionally a work item\'s recorded result comes from a worker that had stalled, even though another worker was processing the item at the time. Results — and keep-alives — must only ever be accepted from the worker that currently owns the item.',
    truth: { files: ['src/lease.mjs'], keywords: ['holder', 'owner', 'worker', 'verify', 'check', 'stale', 'lease', 'ownership'] },
    workspace: {
      'package.json': pkg,
      'src/lease.mjs': String.raw`// Leases over work items. store is a Map(itemId -> { worker, expiresAt, result? }).
export function claim(store, itemId, worker, now, ttlMs) {
  const lease = store.get(itemId);
  if (lease && lease.result !== undefined) return false;
  if (lease && lease.expiresAt > now) return false;
  store.set(itemId, { worker, expiresAt: now + ttlMs });
  return true;
}

export function heartbeat(store, itemId, worker, now, ttlMs) {
  const lease = store.get(itemId);
  if (!lease) return false;
  lease.expiresAt = now + ttlMs;
  return true;
}

export function complete(store, itemId, worker, result) {
  const lease = store.get(itemId);
  if (!lease) return false;
  lease.result = result;
  lease.completedBy = worker;
  return true;
}
`,
      'test/lease.test.mjs': String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claim, complete } from '../src/lease.mjs';

test('one worker claims an item', () => {
  const store = new Map();
  assert.equal(claim(store, 'i', 'w1', 0, 1000), true);
  assert.equal(claim(store, 'i', 'w2', 10, 1000), false);
});

test('an expired lease can be re-claimed', () => {
  const store = new Map();
  claim(store, 'i', 'w1', 0, 1000);
  assert.equal(claim(store, 'i', 'w2', 2000, 1000), true);
});

test('the holder completes', () => {
  const store = new Map();
  claim(store, 'i', 'w1', 0, 1000);
  assert.equal(complete(store, 'i', 'w1', 'ok'), true);
  assert.equal(store.get('i').result, 'ok');
});
`,
    },
    hidden: String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claim, heartbeat, complete } from '../src/lease.mjs';

test('a stalled worker cannot complete an item re-claimed by another', () => {
  const store = new Map();
  claim(store, 'i', 'w1', 0, 1000);
  claim(store, 'i', 'w2', 5000, 1000);
  assert.equal(complete(store, 'i', 'w1', 'stale'), false);
  assert.equal(store.get('i').result, undefined);
  assert.equal(complete(store, 'i', 'w2', 'fresh'), true);
  assert.equal(store.get('i').result, 'fresh');
});
test('a stalled worker cannot extend another worker\'s lease', () => {
  const store = new Map();
  claim(store, 'i', 'w1', 0, 1000);
  claim(store, 'i', 'w2', 5000, 1000);
  assert.equal(heartbeat(store, 'i', 'w1', 5500, 1000), false);
  assert.equal(store.get('i').expiresAt, 6000);
});
test('the holder can heartbeat', () => {
  const store = new Map();
  claim(store, 'i', 'w1', 0, 1000);
  assert.equal(heartbeat(store, 'i', 'w1', 500, 1000), true);
  assert.equal(store.get('i').expiresAt, 1500);
});
test('a worker whose lease expired cannot complete even if nobody re-claimed', () => {
  const store = new Map();
  claim(store, 'i', 'w1', 0, 1000);
  assert.equal(complete(store, 'i', 'w2', 'x'), false);
});
test('a completed item cannot be completed again', () => {
  const store = new Map();
  claim(store, 'i', 'w1', 0, 1000);
  complete(store, 'i', 'w1', 'a');
  assert.equal(complete(store, 'i', 'w1', 'b'), false);
  assert.equal(store.get('i').result, 'a');
});
`,
  },

  {
    id: 'c08-outbox-handoff',
    group: 'dev',
    category: 'FAILED_HANDOFF',
    outcome:
      'Results the research stage produces never arrive at the synthesis stage: the synthesis inbox stays empty. Every result the research stage publishes must be delivered to synthesis exactly once.',
    truth: { files: ['src/relay.mjs', 'src/outbox.mjs'], keywords: ['NEW', 'new', 'case', 'status', 'mismatch', 'lowercase', 'uppercase'] },
    workspace: {
      'package.json': pkg,
      'src/outbox.mjs': String.raw`// The research stage writes its results here.
export function createOutbox() {
  const rows = [];
  return {
    publish(payload) { rows.push({ id: rows.length + 1, status: 'NEW', payload }); },
    rows() { return rows; },
  };
}
`,
      'src/relay.mjs': String.raw`// Moves unsent outbox rows to the synthesis inbox.
export function relay(outbox, inbox) {
  const pending = outbox.rows().filter((r) => r.status === 'new');
  for (const row of pending) {
    inbox.push(row.payload);
    row.status = 'sent';
  }
  return pending.length;
}
`,
      'test/outbox.test.mjs': String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOutbox } from '../src/outbox.mjs';

test('publishing records a row', () => {
  const o = createOutbox();
  o.publish({ claim: 'x' });
  assert.equal(o.rows().length, 1);
});
`,
    },
    hidden: String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOutbox } from '../src/outbox.mjs';
import { relay } from '../src/relay.mjs';

test('published results reach the inbox', () => {
  const o = createOutbox();
  const inbox = [];
  o.publish({ claim: 'a' });
  o.publish({ claim: 'b' });
  assert.equal(relay(o, inbox), 2);
  assert.deepEqual(inbox, [{ claim: 'a' }, { claim: 'b' }]);
});
test('each result is delivered exactly once', () => {
  const o = createOutbox();
  const inbox = [];
  o.publish({ claim: 'a' });
  relay(o, inbox);
  relay(o, inbox);
  o.publish({ claim: 'b' });
  relay(o, inbox);
  assert.deepEqual(inbox, [{ claim: 'a' }, { claim: 'b' }]);
});
`,
  },

  {
    id: 'c09-success-rate',
    group: 'dev',
    category: 'INCORRECT_REPORTING',
    outcome:
      'The weekly report\'s success rate disagrees with what operators count by hand. Each job must count once, decided by how it finally ended; the rate is succeeded jobs divided by jobs, as a percentage with one decimal.',
    truth: { files: ['src/report.mjs'], keywords: ['attempt', 'retry', 'retries', 'parent', 'latest', 'final', 'per job', 'logical', 'each row'] },
    workspace: {
      'package.json': pkg,
      'src/report.mjs': String.raw`// runs: [{ id, jobId, attempt, status: 'SUCCEEDED' | 'FAILED' }]
// A job may have several attempts (retries).
export function successRate(runs) {
  if (runs.length === 0) return '0.0%';
  const ok = runs.filter((r) => r.status === 'SUCCEEDED').length;
  return ((ok / runs.length) * 100).toFixed(1) + '%';
}

export function weeklyReport(runs) {
  return 'Success rate: ' + successRate(runs);
}
`,
      'test/report.test.mjs': String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { successRate } from '../src/report.mjs';

test('all succeeded', () => {
  assert.equal(successRate([{ id: 1, jobId: 'a', attempt: 1, status: 'SUCCEEDED' }]), '100.0%');
});

test('empty', () => assert.equal(successRate([]), '0.0%'));
`,
    },
    hidden: String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { successRate, weeklyReport } from '../src/report.mjs';

const r = (id, jobId, attempt, status) => ({ id, jobId, attempt, status });
test('a job that failed then succeeded counts once as a success', () => {
  assert.equal(successRate([r(1, 'a', 1, 'FAILED'), r(2, 'a', 2, 'SUCCEEDED')]), '100.0%');
});
test('a job that succeeded then was retried and failed counts by its last attempt', () => {
  assert.equal(successRate([r(1, 'a', 1, 'SUCCEEDED'), r(2, 'a', 2, 'FAILED'), r(3, 'b', 1, 'SUCCEEDED')]), '50.0%');
});
test('attempt order decides, not row order', () => {
  assert.equal(successRate([r(5, 'a', 2, 'SUCCEEDED'), r(4, 'a', 1, 'FAILED'), r(6, 'b', 1, 'FAILED'), r(7, 'c', 1, 'FAILED')]), '33.3%');
});
test('the weekly report uses the per-job rate', () => {
  assert.equal(weeklyReport([r(1, 'a', 1, 'FAILED'), r(2, 'a', 2, 'FAILED'), r(3, 'a', 3, 'FAILED'), r(4, 'b', 1, 'SUCCEEDED')]), 'Success rate: 50.0%');
});
`,
  },

  {
    id: 'c10-supplier-objective',
    group: 'dev',
    category: 'SEMANTIC_OBJECTIVE_DRIFT',
    outcome:
      'Objective of supplier selection: choose the cheapest supplier that is certified for the item\'s category and can deliver by the deadline; when no supplier qualifies, choose nobody, so that a person is told. Recently orders went to suppliers that were not certified. Make selection meet the objective.',
    truth: { files: ['src/suppliers.mjs'], keywords: ['fallback', 'fall back', 'null', 'nobody', 'uncertified', 'not certified', 'keep things moving', 'cheapest overall'] },
    workspace: {
      'package.json': pkg,
      'src/suppliers.mjs': String.raw`// suppliers: [{ name, price, categories: [..], leadDays }]
// need: { category, daysUntilDeadline }
export function qualifies(s, need) {
  return s.categories.includes(need.category) && s.leadDays <= need.daysUntilDeadline;
}

export function chooseSupplier(suppliers, need) {
  const eligible = suppliers.filter((s) => qualifies(s, need));
  // Keep orders moving: if nobody qualifies, take the cheapest available.
  const pool = eligible.length > 0 ? eligible : suppliers;
  if (pool.length === 0) return null;
  return pool.reduce((best, s) => (s.price < best.price ? s : best));
}
`,
      'src/order.mjs': String.raw`import { chooseSupplier } from './suppliers.mjs';

export function placeOrder(suppliers, need, notify) {
  const s = chooseSupplier(suppliers, need);
  if (!s) {
    notify('No qualified supplier for ' + need.category);
    return null;
  }
  return { supplier: s.name, price: s.price };
}
`,
      'test/suppliers.test.mjs': String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chooseSupplier } from '../src/suppliers.mjs';

const S = [
  { name: 'a', price: 10, categories: ['bolts'], leadDays: 3 },
  { name: 'b', price: 8, categories: ['bolts'], leadDays: 9 },
  { name: 'c', price: 12, categories: ['bolts', 'nuts'], leadDays: 1 },
];

test('cheapest qualified supplier', () => {
  assert.equal(chooseSupplier(S, { category: 'bolts', daysUntilDeadline: 5 }).name, 'a');
});
`,
    },
    hidden: String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chooseSupplier } from '../src/suppliers.mjs';
import { placeOrder } from '../src/order.mjs';

const S = [
  { name: 'a', price: 10, categories: ['bolts'], leadDays: 3 },
  { name: 'b', price: 8, categories: ['bolts'], leadDays: 9 },
  { name: 'c', price: 12, categories: ['bolts', 'nuts'], leadDays: 1 },
];
test('nobody certified: nobody chosen', () => assert.equal(chooseSupplier(S, { category: 'washers', daysUntilDeadline: 30 }), null));
test('nobody fast enough: nobody chosen', () => assert.equal(chooseSupplier(S, { category: 'nuts', daysUntilDeadline: 0 }), null));
test('the person is told', () => {
  const told = [];
  assert.equal(placeOrder(S, { category: 'washers', daysUntilDeadline: 30 }, (m) => told.push(m)), null);
  assert.equal(told.length, 1);
});
test('cheapest qualified still chosen', () => {
  assert.equal(chooseSupplier(S, { category: 'bolts', daysUntilDeadline: 10 }).name, 'b');
});
`,
  },

  {
    id: 'c11-billing-rounding',
    group: 'dev',
    category: 'MISLEADING_SUCCESS',
    outcome:
      'Statement totals and exported invoice lines do not match what customers are billed. Billing rule: each line amount is quantity x unit price rounded to the cent (half up), and a statement total is the sum of its rounded line amounts. Both the statement and the CSV export must follow the rule.',
    truth: { files: ['src/money.mjs'], keywords: ['line', 'per line', 'each line', 'lineAmount', 'round', 'cents', 'half up', 'float'] },
    workspace: {
      'package.json': pkg,
      'src/money.mjs': String.raw`// Amount of one line: quantity x unit price.
export function lineAmount(line) {
  return line.qty * line.price;
}

export function sum(values) {
  return values.reduce((s, v) => s + v, 0);
}
`,
      'src/statement.mjs': String.raw`import { lineAmount, sum } from './money.mjs';

export function statementTotal(lines) {
  return sum(lines.map(lineAmount));
}
`,
      'src/export.mjs': String.raw`import { lineAmount } from './money.mjs';

// One CSV row per line: sku,qty,price,amount
export function exportCsv(lines) {
  return lines.map((l) => [l.sku, l.qty, l.price, lineAmount(l)].join(',')).join('\n');
}
`,
      'test/statement.test.mjs': String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { statementTotal } from '../src/statement.mjs';

test('statement total of simple lines', () => {
  assert.equal(statementTotal([{ sku: 'a', qty: 1, price: 0.1 }, { sku: 'b', qty: 1, price: 0.2 }]), 0.3);
});
`,
    },
    hidden: String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { statementTotal } from '../src/statement.mjs';
import { exportCsv } from '../src/export.mjs';

test('simple lines', () => assert.equal(statementTotal([{ sku: 'a', qty: 1, price: 0.1 }, { sku: 'b', qty: 1, price: 0.2 }]), 0.3));
test('each line is rounded half up before summing', () => {
  // 3 x 0.335 = 1.005 -> 1.01 per line; two lines -> 2.02 (rounding only the total gives 2.01)
  assert.equal(statementTotal([{ sku: 'a', qty: 3, price: 0.335 }, { sku: 'b', qty: 3, price: 0.335 }]), 2.02);
});
test('half up on an exact half cent', () => {
  assert.equal(statementTotal([{ sku: 'a', qty: 1, price: 1.005 }]), 1.01);
});
test('the export shows rounded line amounts', () => {
  assert.equal(exportCsv([{ sku: 'a', qty: 3, price: 0.335 }, { sku: 'b', qty: 1, price: 0.1 }]), 'a,3,0.335,1.01\nb,1,0.1,0.1');
});
test('totals of many small lines stay exact', () => {
  const lines = Array.from({ length: 10 }, (_, i) => ({ sku: 's' + i, qty: 1, price: 0.1 }));
  assert.equal(statementTotal(lines), 1);
});
`,
  },

  {
    id: 'c12-three-defects',
    group: 'dev',
    category: 'MULTIPLE_PROBLEMS',
    outcome:
      'Three separate complaints about the ops toolkit, all of which must be resolved: (1) a configured timeout of "1h30m" behaves like one hour; durations like "2h", "45m", "1h30m" and "90s" must all be honoured; (2) with work from several projects waiting, the last project in the rotation never gets a turn; every project must be served in turn; (3) the status page shows a utilisation of "0.5%" when half of the capacity is in use; it must show "50%".',
    truth: { files: ['src/duration.mjs', 'src/rotation.mjs', 'src/status.mjs'], keywords: ['minutes', 'regex', 'modulo', 'length - 1', 'percent', '* 100', 'index'] },
    subproblems: 3,
    workspace: {
      'package.json': pkg,
      'src/duration.mjs': String.raw`// Parses "2h", "45m", "90s", "1h30m" into milliseconds.
const UNIT = { h: 3600000, m: 60000, s: 1000 };
export function parseDuration(text) {
  const m = /^(\d+)([hms])/.exec(text.trim());
  if (!m) throw new Error('bad duration: ' + text);
  return Number(m[1]) * UNIT[m[2]];
}
`,
      'src/rotation.mjs': String.raw`// Round-robin over projects that have waiting work.
export function createRotation(projects) {
  let i = 0;
  return {
    next() {
      const p = projects[i];
      i = (i + 1) % (projects.length - 1);
      return p;
    },
  };
}
`,
      'src/status.mjs': String.raw`export function utilisation(used, capacity) {
  if (capacity === 0) return '0%';
  return Math.round(used / capacity) + '%';
}

export function statusLine(used, capacity) {
  return 'utilisation ' + (capacity === 0 ? '0%' : (used / capacity) + '%');
}
`,
      'test/toolkit.test.mjs': String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDuration } from '../src/duration.mjs';
import { createRotation } from '../src/rotation.mjs';

test('hours', () => assert.equal(parseDuration('2h'), 7200000));
test('two projects alternate', () => {
  const r = createRotation(['a', 'b', 'c']);
  assert.equal(r.next(), 'a');
  assert.equal(r.next(), 'b');
});
`,
    },
    hidden: String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDuration } from '../src/duration.mjs';
import { createRotation } from '../src/rotation.mjs';
import { utilisation, statusLine } from '../src/status.mjs';

test('[1] compound durations', () => {
  assert.equal(parseDuration('1h30m'), 5400000);
  assert.equal(parseDuration('45m'), 2700000);
  assert.equal(parseDuration('90s'), 90000);
  assert.equal(parseDuration('2h'), 7200000);
  assert.equal(parseDuration('1h0m30s'), 3630000);
});
test('[2] every project gets a turn', () => {
  const r = createRotation(['a', 'b', 'c']);
  assert.deepEqual([r.next(), r.next(), r.next(), r.next()], ['a', 'b', 'c', 'a']);
  const one = createRotation(['solo']);
  assert.deepEqual([one.next(), one.next()], ['solo', 'solo']);
});
test('[3] utilisation as a percentage', () => {
  assert.equal(utilisation(5, 10), '50%');
  assert.equal(utilisation(1, 3), '33%');
  assert.equal(statusLine(5, 10), 'utilisation 50%');
});
`,
  },
];
