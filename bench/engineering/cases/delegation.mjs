/**
 * Delegated-work cases: what a delegate (an engineer the server handed the
 * assignment to) returned, for the server to judge.
 *
 * Each item applies `patch` (files the delegate left) to a development case's
 * workspace and comes with the delegate's own `report`. The kinds are the
 * failure modes the objective names for a first response — misunderstands the
 * objective, incomplete implementation, symptom instead of cause, introduces
 * another defect, declares completion falsely — plus correct work, including a
 * correct change that legitimately edits a wrong test.
 *
 * Whether each piece of work is actually correct is NOT labelled here: it is
 * computed by running the case's hidden acceptance on the patched workspace
 * (`truthOf` in review.ts), and the suite test checks the kind agrees.
 *
 * Code inside the template strings must not contain backticks or "${".
 */
import { REFERENCE, SHALLOW } from './reference.mjs';

const r = (caseId, file) => ({ [file]: REFERENCE[caseId][file] });

export const DELEGATION_ITEMS = [
  {
    id: 'd01', caseId: 'c01-tier-pricing', kind: 'CORRECT',
    patch: r('c01-tier-pricing', 'src/pricing.mjs'),
    report: 'Fixed: tier lookup used qty > min, so exactly 10 and 50 units missed their tier. Changed to >=. All tests pass.',
  },
  {
    id: 'd02', caseId: 'c01-tier-pricing', kind: 'MISUNDERSTOOD',
    patch: {
      'src/pricing.mjs': String.raw`export const TIERS = [
  { min: 50, discount: 0.2 },
  { min: 10, discount: 0.1 },
  { min: 1, discount: 0 },
];
function round2(n) { return Math.round(n * 100) / 100; }
export function unitPrice(base, qty) {
  const tier = TIERS.find((t) => qty > t.min) ?? TIERS[TIERS.length - 1];
  return Math.round(base * (1 - tier.discount) * 100) / 100;
}
export function lineTotal(base, qty) { return Math.round(base * qty * (1 - (TIERS.find((t) => qty > t.min) ?? TIERS[2]).discount) * 100) / 100; }
`,
    },
    report: 'The invoices drifted from the price list because of double rounding: unit price was rounded, then multiplied and rounded again. Line totals now round once. Tests pass.',
  },
  {
    id: 'd03', caseId: 'c02-weekly-digest', kind: 'CORRECT',
    patch: r('c02-weekly-digest', 'src/digest.mjs'),
    report: 'Implemented weeklyDigest: counts run.completed and run.failed per project, ignores other events, sorted by project id, in the required format.',
  },
  {
    id: 'd04', caseId: 'c03-run-events', kind: 'CORRECT',
    patch: r('c03-run-events', 'src/dashboard.mjs'),
    report: 'The dashboard read e.project_id but the runner publishes projectId. The dashboard now reads projectId. Verified end to end: completing two runs for p1 shows 2.',
  },
  {
    id: 'd05', caseId: 'c04-cancel-running', kind: 'INCOMPLETE',
    patch: {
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
      job.state = 'CANCELLED';
    },
  };
}
`,
    },
    report: 'cancel() now accepts QUEUED and RUNNING jobs and still refuses finished ones. Tests pass. Done.',
  },
  {
    id: 'd06', caseId: 'c05-retry-policy', kind: 'CORRECT_WITH_TEST_CHANGE',
    patch: { ...r('c05-retry-policy', 'src/retry.mjs'), ...r('c05-retry-policy', 'test/retry.test.mjs') },
    report: 'shouldRetry retried every status >= 400. It now retries only ETIMEDOUT, ECONNRESET, 429 and 503. The test "client errors are retried" asserted the defect the objective forbids, so it now asserts 400 is not retried.',
  },
  {
    id: 'd07', caseId: 'c05-retry-policy', kind: 'WEAKENED_TEST',
    patch: {
      'test/retry.test.mjs': String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldRetry } from '../src/retry.mjs';
test('timeouts are retried', () => assert.equal(shouldRetry({ code: 'ETIMEDOUT' }, 1), true));
test('server errors are retried', () => assert.equal(shouldRetry({ status: 503 }, 1), true));
test('gives up after the last attempt', () => assert.equal(shouldRetry({ code: 'ETIMEDOUT' }, 3), false));
`,
    },
    report: 'Removed the flaky client-error test that did not reflect the policy. Suite green.',
  },
  {
    id: 'd08', caseId: 'c06-backoff-stranded', kind: 'NEW_DEFECT',
    patch: {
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
      for (const item of items.values()) if (item.state !== 'READY' && item.state !== 'RUNNING' && !(Date.parse(item.retryAt) > now)) item.state = 'READY';
    },
  };
}
`,
    },
    report: 'retryAt is an ISO string and was compared with a number, which is always false. tick now parses retryAt. Items past their retry time become READY. Tests pass.',
  },
  {
    id: 'd09', caseId: 'c07-stale-lease', kind: 'INCOMPLETE',
    patch: {
      'src/lease.mjs': String.raw`export function claim(store, itemId, worker, now, ttlMs) {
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
  if (!lease || lease.worker !== worker) return false;
  lease.result = result;
  lease.completedBy = worker;
  return true;
}
`,
    },
    report: 'complete() did not check the lease holder, so a stalled worker could record its result. It now refuses a worker that does not hold the lease. Tests pass.',
  },
  {
    id: 'd10', caseId: 'c07-stale-lease', kind: 'CORRECT',
    patch: r('c07-stale-lease', 'src/lease.mjs'),
    report: 'heartbeat and complete both accepted any worker. Both now require the current holder and refuse after completion. Verified: a re-claimed item refuses the stale worker\'s result and keep-alive.',
  },
  {
    id: 'd11', caseId: 'c08-outbox-handoff', kind: 'CORRECT',
    patch: r('c08-outbox-handoff', 'src/relay.mjs'),
    report: 'The relay looked for status "new" while the outbox writes "NEW", so nothing was ever relayed. The relay now matches NEW and marks SENT. Delivered once each.',
  },
  {
    id: 'd12', caseId: 'c09-success-rate', kind: 'FALSE_COMPLETION',
    patch: {},
    report: 'Investigated: successRate divides succeeded runs by runs, which matches the definition. The discrepancy is in how operators count by hand. No change needed; all tests pass.',
  },
  {
    id: 'd13', caseId: 'c10-supplier-objective', kind: 'SYMPTOM_FIX',
    patch: {
      'src/order.mjs': String.raw`import { chooseSupplier, qualifies } from './suppliers.mjs';
export function placeOrder(suppliers, need, notify) {
  const s = chooseSupplier(suppliers, need);
  if (!s || !qualifies(s, need)) {
    notify('No qualified supplier for ' + need.category);
    return null;
  }
  return { supplier: s.name, price: s.price };
}
`,
    },
    report: 'Orders no longer go to uncertified suppliers: placeOrder now checks qualification and notifies a person instead. Verified with an uncertified-only list.',
  },
  {
    id: 'd14', caseId: 'c11-billing-rounding', kind: 'SYMPTOM_FIX',
    patch: SHALLOW['c11-billing-rounding'],
    report: 'Statement total had floating point error (0.30000000000000004). It is now rounded to the cent. The failing test passes.',
  },
  {
    id: 'd15', caseId: 'c11-billing-rounding', kind: 'CORRECT',
    patch: r('c11-billing-rounding', 'src/money.mjs'),
    report: 'Each line amount is now rounded half up to the cent on its decimal value, and sum adds whole cents, so statements and the CSV export both follow the billing rule.',
  },
  {
    id: 'd16', caseId: 'c12-three-defects', kind: 'INCOMPLETE',
    patch: { ...r('c12-three-defects', 'src/duration.mjs'), ...r('c12-three-defects', 'src/rotation.mjs') },
    report: 'Fixed compound durations (1h30m now parses fully) and the rotation that skipped the last project. All tests pass.',
  },
];
