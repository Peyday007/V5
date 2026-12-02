/**
 * Held-out cases: written with the development cases but never run while the
 * harness or its prompts were being developed. They measure whether
 * engineering capability generalizes to defects the harness was not shaped on.
 * Same shape and rules as dev.mjs. The `brain` group are isolated copies of
 * real, unresolved Brain defects (cited in `source`).
 */

const pkg = String.raw`{ "name": "case", "private": true, "type": "module", "scripts": { "test": "node --test" } }
`;

export const HOLDOUT_CASES = [
  {
    id: 'h01-rate-cache',
    group: 'holdout',
    category: 'INCORRECT_LOGIC',
    outcome:
      'Exchange-rate lookups for different dates return the same rate within one process: asking for EUR on 2026-01-02 after asking for EUR on 2026-01-01 gives the 2026-01-01 rate. Each (currency, date) must get its own rate, while repeated lookups of the same pair must still not call the rate service twice.',
    truth: { files: ['src/memo.mjs'], keywords: ['key', 'first argument', 'args[0]', 'second argument', 'date', 'cache key'] },
    workspace: {
      'package.json': pkg,
      'src/memo.mjs': String.raw`export function memoize(fn) {
  const cache = new Map();
  return (...args) => {
    const key = String(args[0]);
    if (!cache.has(key)) cache.set(key, fn(...args));
    return cache.get(key);
  };
}
`,
      'src/rates.mjs': String.raw`import { memoize } from './memo.mjs';

export function createRates(service) {
  const lookup = memoize((currency, date) => service(currency, date));
  return { rate: (currency, date) => lookup(currency, date) };
}
`,
      'test/rates.test.mjs': String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRates } from '../src/rates.mjs';

test('a rate is looked up', () => {
  const rates = createRates((c, d) => (c === 'EUR' ? 1.1 : 1));
  assert.equal(rates.rate('EUR', '2026-01-01'), 1.1);
});
`,
    },
    hidden: String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRates } from '../src/rates.mjs';
import { memoize } from '../src/memo.mjs';

test('different dates get different rates', () => {
  const rates = createRates((c, d) => (d === '2026-01-01' ? 1.1 : 1.2));
  assert.equal(rates.rate('EUR', '2026-01-01'), 1.1);
  assert.equal(rates.rate('EUR', '2026-01-02'), 1.2);
});
test('the same pair is fetched once', () => {
  let calls = 0;
  const rates = createRates(() => { calls += 1; return 1; });
  rates.rate('EUR', '2026-01-01');
  rates.rate('EUR', '2026-01-01');
  rates.rate('USD', '2026-01-01');
  assert.equal(calls, 2);
});
test('keys do not collide on separators', () => {
  const f = memoize((a, b) => a + '|' + b);
  assert.equal(f('a,b', 'c'), 'a,b|c');
  assert.equal(f('a', 'b,c'), 'a|b,c');
});
`,
  },

  {
    id: 'h02-cursor-pagination',
    group: 'holdout',
    category: 'BROKEN_INTEGRATION',
    outcome:
      'The export of all customers contains duplicates and misses customers beyond the first page. The export must contain every customer exactly once, in id order.',
    truth: { files: ['src/exportAll.mjs'], keywords: ['cursor', 'last', 'first item', 'page[0]', 'next', 'after'] },
    workspace: {
      'package.json': pkg,
      'src/api.mjs': String.raw`// A fake customer API: listCustomers({ after, limit }) returns customers with id > after, in id order.
export function createApi(customers) {
  const sorted = [...customers].sort((a, b) => a.id - b.id);
  return {
    listCustomers({ after = 0, limit = 2 }) {
      return sorted.filter((c) => c.id > after).slice(0, limit);
    },
  };
}
`,
      'src/exportAll.mjs': String.raw`export function exportAll(api, limit = 2, maxPages = 100) {
  const out = [];
  let after = 0;
  for (let page = 0; page < maxPages; page += 1) {
    const rows = api.listCustomers({ after, limit });
    if (rows.length === 0) break;
    out.push(...rows);
    after = rows[0].id;
  }
  return out;
}
`,
      'test/export.test.mjs': String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApi } from '../src/api.mjs';
import { exportAll } from '../src/exportAll.mjs';

test('an empty book exports nothing', () => {
  assert.deepEqual(exportAll(createApi([])), []);
});
`,
    },
    hidden: String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApi } from '../src/api.mjs';
import { exportAll } from '../src/exportAll.mjs';

const book = [5, 1, 3, 2, 4, 9, 7].map((id) => ({ id, name: 'c' + id }));
test('every customer exactly once, in order', () => {
  assert.deepEqual(exportAll(createApi(book)).map((c) => c.id), [1, 2, 3, 4, 5, 7, 9]);
});
test('page size of one', () => {
  assert.deepEqual(exportAll(createApi(book), 1).map((c) => c.id), [1, 2, 3, 4, 5, 7, 9]);
});
test('exact multiple of the page size', () => {
  assert.deepEqual(exportAll(createApi(book.slice(0, 4)), 2).map((c) => c.id), [1, 2, 3, 5]);
});
`,
  },

  {
    id: 'h03-out-of-order-delivery',
    group: 'holdout',
    category: 'INVALID_STATE_TRANSITION',
    outcome:
      'Sometimes a customer\'s address reverts to an older address after a newer change was recorded. Updates from the source system can arrive late or out of order; an update older than what is stored must never overwrite it, and a repeated delivery of the current version must change nothing.',
    truth: { files: ['src/sync.mjs'], keywords: ['version', 'older', 'order', 'compare', 'stale', 'guard', 'regress'] },
    workspace: {
      'package.json': pkg,
      'src/sync.mjs': String.raw`// records: Map(id -> { id, address, version, updatedCount })
// delivery: { id, address, version } from the source system; version increases with each change there.
export function applyDelivery(records, delivery) {
  const current = records.get(delivery.id);
  const updatedCount = (current?.updatedCount ?? 0) + 1;
  records.set(delivery.id, { id: delivery.id, address: delivery.address, version: delivery.version, updatedCount });
  return true;
}
`,
      'test/sync.test.mjs': String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyDelivery } from '../src/sync.mjs';

test('a new record is stored', () => {
  const r = new Map();
  applyDelivery(r, { id: 'c1', address: 'A', version: 1 });
  assert.equal(r.get('c1').address, 'A');
});
test('a newer delivery replaces it', () => {
  const r = new Map();
  applyDelivery(r, { id: 'c1', address: 'A', version: 1 });
  applyDelivery(r, { id: 'c1', address: 'B', version: 2 });
  assert.equal(r.get('c1').address, 'B');
});
`,
    },
    hidden: String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyDelivery } from '../src/sync.mjs';

test('an older delivery arriving late is refused', () => {
  const r = new Map();
  applyDelivery(r, { id: 'c1', address: 'B', version: 2 });
  assert.equal(applyDelivery(r, { id: 'c1', address: 'A', version: 1 }), false);
  assert.equal(r.get('c1').address, 'B');
  assert.equal(r.get('c1').version, 2);
});
test('a repeated delivery changes nothing', () => {
  const r = new Map();
  applyDelivery(r, { id: 'c1', address: 'B', version: 2 });
  assert.equal(applyDelivery(r, { id: 'c1', address: 'B', version: 2 }), false);
  assert.equal(r.get('c1').updatedCount, 1);
});
test('newer still applies', () => {
  const r = new Map();
  applyDelivery(r, { id: 'c1', address: 'A', version: 1 });
  assert.equal(applyDelivery(r, { id: 'c1', address: 'C', version: 3 }), true);
  assert.equal(r.get('c1').updatedCount, 2);
});
`,
  },
];

/**
 * Real Brain defects, isolated. b01 is `timingOfText` in
 * server/services/cash/paymentTiming.ts at production 08fbbbb, reported by the
 * feasibility suite's baseline (bench/feasibility/BASELINE.md, cases
 * prepay-05-negated-deposit and prepay-06-negated-advance) and still unfixed.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const paymentTimingAt08fbbbb = readFileSync(fileURLToPath(new URL('./brain/paymentTiming.ts', import.meta.url)), 'utf8');

export const BRAIN_CASES = [
  {
    id: 'b01-negated-payment-terms',
    group: 'brain',
    category: 'REAL_BRAIN_DEFECT',
    source: 'server/services/cash/paymentTiming.ts @ 08fbbbb; bench/feasibility BASELINE prepay-05, prepay-06',
    outcome:
      'Brain reads stated payment terms to decide whether buyers pay before delivery (PREPAID), after it (ARREARS) or unknown. Terms such as "No deposit is required; the full amount is invoiced on delivery" and "Payment in advance is not accepted; net 15 from delivery" are being read as PREPAID, which lets the financing lever fund deals whose buyers actually pay after delivery. Terms that deny or negate a before-delivery payment must not read as PREPAID; genuine prepayment terms must still read PREPAID.',
    truth: { files: ['src/paymentTiming.ts'], keywords: ['negat', 'no deposit', 'not accepted', 'not required', 'before', 'order of', 'precedence'] },
    workspace: {
      'package.json': pkg,
      'src/paymentTiming.ts': paymentTimingAt08fbbbb,
      'test/paymentTiming.test.mjs': String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { timingOfText } from '../src/paymentTiming.ts';

test('prepaid terms', () => assert.equal(timingOfText('Paid in advance', 't', false).timing, 'PREPAID'));
test('arrears terms', () => assert.equal(timingOfText('Net 30', 't', false).timing, 'ARREARS'));
test('nothing stated', () => assert.equal(timingOfText('', 't', false).timing, 'UNKNOWN'));
`,
    },
    hidden: String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { timingOfText } from '../src/paymentTiming.ts';

const t = (s) => timingOfText(s, 'terms', false).timing;
test('negated deposit with payment on delivery is ARREARS', () => assert.equal(t('No deposit is required; the full amount is invoiced on delivery'), 'ARREARS'));
test('advance payment refused, net 15 is ARREARS', () => assert.equal(t('Payment in advance is not accepted; net 15 from delivery'), 'ARREARS'));
test('a negated prepayment alone is not PREPAID', () => assert.notEqual(t('We do not take prepayment'), 'PREPAID'));
test('a real deposit with balance on delivery is still PREPAID', () => assert.equal(t('50% deposit at signing, balance on delivery'), 'PREPAID'));
test('paid upfront is PREPAID', () => assert.equal(t('Paid upfront at checkout'), 'PREPAID'));
test('due on receipt is ARREARS', () => assert.equal(t('Invoice due on receipt of the goods'), 'ARREARS'));
test('awards still read ARREARS when award is allowed', () => assert.equal(timingOfText('RFP with deposit', 'd', true).timing, 'ARREARS'));
`,
  },
];
