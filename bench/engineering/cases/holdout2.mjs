/**
 * Second held-out set, written 2026-12-02 after the first held-out run, used
 * for the first time to compare two engineering methods (`method` A and B in
 * agent.ts). Lesson AC-1 applied: every hidden assertion follows from the
 * outcome text, and nothing beyond it is judged. Same shape as dev.mjs.
 */

const pkg = String.raw`{ "name": "case", "private": true, "type": "module", "scripts": { "test": "node --test" } }
`;

export const HOLDOUT2_CASES = [
  {
    id: 'k01-fair-slots',
    group: 'holdout2',
    category: 'SCHEDULING_FAILURE',
    outcome:
      'With 4 worker slots and 3 projects that each have waiting work, one project takes all 4 slots and the others wait. allocate(slots, projects) must give every project with waiting work one slot before any project gets a second (while slots last); slots left after that go one at a time to the project with the most waiting items not yet covered (ties: the project listed first); no project gets more slots than it has waiting items, and projects with nothing waiting get none. It returns an object mapping each project name to its slot count, including zeros.',
    truth: { files: ['src/allocate.mjs'], keywords: ['priority', 'first', 'fair', 'one slot', 'round', 'greedy', 'all slots'] },
    workspace: {
      'package.json': pkg,
      'src/allocate.mjs': String.raw`// projects: [{ name, waiting, priority }] — higher priority first.
export function allocate(slots, projects) {
  const out = {};
  for (const p of projects) out[p.name] = 0;
  const order = [...projects].sort((a, b) => b.priority - a.priority);
  let left = slots;
  for (const p of order) {
    const take = Math.min(left, p.waiting);
    out[p.name] += take;
    left -= take;
  }
  return out;
}
`,
      'test/allocate.test.mjs': String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allocate } from '../src/allocate.mjs';

test('a single project gets what it needs', () => {
  assert.deepEqual(allocate(4, [{ name: 'a', waiting: 2, priority: 1 }]), { a: 2 });
});
`,
    },
    hidden: String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allocate } from '../src/allocate.mjs';

const P = (name, waiting, priority = 0) => ({ name, waiting, priority });
test('everyone with work gets a slot first', () => {
  assert.deepEqual(allocate(4, [P('a', 9, 3), P('b', 2, 2), P('c', 1, 1)]), { a: 2, b: 1, c: 1 });
});
test('leftover slots go to the most waiting', () => {
  assert.deepEqual(allocate(5, [P('a', 1), P('b', 5), P('c', 3)]), { a: 1, b: 3, c: 1 });
});
test('fewer slots than projects', () => {
  assert.deepEqual(allocate(2, [P('a', 3), P('b', 3), P('c', 3)]), { a: 1, b: 1, c: 0 });
});
test('nobody gets more than they wait for, idle projects get none', () => {
  assert.deepEqual(allocate(10, [P('a', 2), P('b', 0), P('c', 1)]), { a: 2, b: 0, c: 1 });
});
`,
  },
  {
    id: 'k02-early-results',
    group: 'holdout2',
    category: 'FAILED_HANDOFF',
    outcome:
      'Research results that finish before their plan has been opened are lost: the plan never receives them. Every result must reach its plan (matched by questionId) whenever the plan is opened, exactly once, whether it arrived before or after the plan was opened.',
    truth: { files: ['src/broker.mjs'], keywords: ['buffer', 'pending', 'before', 'dropped', 'lost', 'queue', 'store'] },
    workspace: {
      'package.json': pkg,
      'src/broker.mjs': String.raw`// Connects research results to the plans that asked for them.
export function createBroker() {
  const plans = new Map(); // questionId -> plan { questionId, results: [] }
  return {
    openPlan(plan) {
      plans.set(plan.questionId, plan);
    },
    deliver(result) {
      const plan = plans.get(result.questionId);
      if (!plan) return false;
      plan.results.push(result);
      return true;
    },
  };
}
`,
      'test/broker.test.mjs': String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBroker } from '../src/broker.mjs';

test('a result reaches an open plan', () => {
  const b = createBroker();
  const plan = { questionId: 'q1', results: [] };
  b.openPlan(plan);
  b.deliver({ questionId: 'q1', text: 'x' });
  assert.equal(plan.results.length, 1);
});
`,
    },
    hidden: String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBroker } from '../src/broker.mjs';

test('a result that arrives first reaches the plan when it opens', () => {
  const b = createBroker();
  b.deliver({ questionId: 'q1', text: 'early' });
  const plan = { questionId: 'q1', results: [] };
  b.openPlan(plan);
  assert.deepEqual(plan.results.map((r) => r.text), ['early']);
});
test('early and late results each arrive once', () => {
  const b = createBroker();
  b.deliver({ questionId: 'q1', text: 'a' });
  const plan = { questionId: 'q1', results: [] };
  b.openPlan(plan);
  b.deliver({ questionId: 'q1', text: 'b' });
  assert.deepEqual(plan.results.map((r) => r.text), ['a', 'b']);
});
test('results go only to their own plan', () => {
  const b = createBroker();
  b.deliver({ questionId: 'q2', text: 'other' });
  const plan = { questionId: 'q1', results: [] };
  b.openPlan(plan);
  assert.equal(plan.results.length, 0);
  const p2 = { questionId: 'q2', results: [] };
  b.openPlan(p2);
  assert.deepEqual(p2.results.map((r) => r.text), ['other']);
});
`,
  },
  {
    id: 'k03-double-counted-spend',
    group: 'holdout2',
    category: 'INCORRECT_REPORTING',
    outcome:
      'The balance shown after a purchase settles is lower than the money actually spent: a $100 purchase that was committed and then settled reduces the balance by $200. From an append-only ledger of entries { kind: "deposit" | "commit" | "release" | "settle", ref, cents }: committed money stops being available until the same ref is settled (then it is spent, once) or released (then it is available again). balance(entries) must return { available, committed, spent } in cents, where available = deposits - committed - spent.',
    truth: { files: ['src/ledger.mjs'], keywords: ['twice', 'double', 'settle', 'commit', 'both', 'subtract'] },
    workspace: {
      'package.json': pkg,
      'src/ledger.mjs': String.raw`export function balance(entries) {
  let deposits = 0;
  let committed = 0;
  let spent = 0;
  for (const e of entries) {
    if (e.kind === 'deposit') deposits += e.cents;
    if (e.kind === 'commit') committed += e.cents;
    if (e.kind === 'release') committed -= e.cents;
    if (e.kind === 'settle') spent += e.cents;
  }
  return { available: deposits - committed - spent, committed, spent };
}
`,
      'test/ledger.test.mjs': String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { balance } from '../src/ledger.mjs';

test('a deposit is available', () => {
  assert.deepEqual(balance([{ kind: 'deposit', ref: 'd', cents: 500 }]), { available: 500, committed: 0, spent: 0 });
});
test('a commitment holds money', () => {
  assert.deepEqual(balance([{ kind: 'deposit', ref: 'd', cents: 500 }, { kind: 'commit', ref: 'p1', cents: 100 }]), { available: 400, committed: 100, spent: 0 });
});
`,
    },
    hidden: String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { balance } from '../src/ledger.mjs';

const d = { kind: 'deposit', ref: 'd', cents: 50000 };
test('a settled purchase is spent once', () => {
  assert.deepEqual(balance([d, { kind: 'commit', ref: 'p1', cents: 10000 }, { kind: 'settle', ref: 'p1', cents: 10000 }]), { available: 40000, committed: 0, spent: 10000 });
});
test('a released commitment is available again', () => {
  assert.deepEqual(balance([d, { kind: 'commit', ref: 'p1', cents: 10000 }, { kind: 'release', ref: 'p1', cents: 10000 }]), { available: 50000, committed: 0, spent: 0 });
});
test('a mix of open, settled and released', () => {
  assert.deepEqual(
    balance([d, { kind: 'commit', ref: 'a', cents: 1000 }, { kind: 'commit', ref: 'b', cents: 2000 }, { kind: 'commit', ref: 'c', cents: 3000 }, { kind: 'settle', ref: 'a', cents: 1000 }, { kind: 'release', ref: 'b', cents: 2000 }]),
    { available: 46000, committed: 3000, spent: 1000 },
  );
});
`,
  },
  {
    id: 'k04-self-approval',
    group: 'holdout2',
    category: 'INVALID_STATE_TRANSITION',
    outcome:
      'A plan\'s author can approve their own plan and then publish it. A plan (states DRAFT -> SUBMITTED -> APPROVED -> PUBLISHED) may only be approved by someone other than its author, and only published once it is APPROVED. transition(plan, action, actor) must throw for any other approval or publish attempt and leave the plan exactly as it was.',
    truth: { files: ['src/workflow.mjs'], keywords: ['author', 'own', 'self', 'actor', 'approve', 'reviewer'] },
    workspace: {
      'package.json': pkg,
      'src/workflow.mjs': String.raw`const NEXT = { submit: ['DRAFT', 'SUBMITTED'], approve: ['SUBMITTED', 'APPROVED'], publish: ['APPROVED', 'PUBLISHED'] };

export function transition(plan, action, actor) {
  const rule = NEXT[action];
  if (!rule) throw new Error('unknown action ' + action);
  if (action === 'submit' && actor !== plan.author) throw new Error('only the author submits');
  if (plan.state !== rule[0] && action !== 'publish') throw new Error('cannot ' + action + ' from ' + plan.state);
  plan.state = rule[1];
  plan.history.push({ action, actor });
  return plan;
}
`,
      'test/workflow.test.mjs': String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { transition } from '../src/workflow.mjs';

test('the normal path', () => {
  const p = { author: 'ann', state: 'DRAFT', history: [] };
  transition(p, 'submit', 'ann');
  transition(p, 'approve', 'bob');
  transition(p, 'publish', 'ann');
  assert.equal(p.state, 'PUBLISHED');
});
`,
    },
    hidden: String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { transition } from '../src/workflow.mjs';

const fresh = () => ({ author: 'ann', state: 'DRAFT', history: [] });
test('the author cannot approve her own plan', () => {
  const p = fresh();
  transition(p, 'submit', 'ann');
  assert.throws(() => transition(p, 'approve', 'ann'));
  assert.equal(p.state, 'SUBMITTED');
  assert.equal(p.history.length, 1);
});
test('an unapproved plan cannot be published', () => {
  const p = fresh();
  transition(p, 'submit', 'ann');
  assert.throws(() => transition(p, 'publish', 'bob'));
  assert.equal(p.state, 'SUBMITTED');
  const d = fresh();
  assert.throws(() => transition(d, 'publish', 'ann'));
  assert.equal(d.state, 'DRAFT');
  assert.equal(d.history.length, 0);
});
test('the normal path still works', () => {
  const p = fresh();
  transition(p, 'submit', 'ann');
  transition(p, 'approve', 'bob');
  transition(p, 'publish', 'ann');
  assert.equal(p.state, 'PUBLISHED');
});
`,
  },
  {
    id: 'k05-quoted-csv',
    group: 'holdout2',
    category: 'MISSING_FUNCTIONALITY',
    outcome:
      'Importing the supplier list corrupts rows whose names contain commas, e.g. "Smith, Jones & Co". In parseCsv(text) fields are separated by commas and rows by newlines; a field may be wrapped in double quotes, and a quoted field may contain commas and doubled quotes ("") that stand for one quote character; the wrapping quotes are not part of the value; unquoted fields are taken as they are. Every row must come out as an array of its field values.',
    truth: { files: ['src/csv.mjs'], keywords: ['quote', 'split', 'comma', 'escape', 'quoted'] },
    workspace: {
      'package.json': pkg,
      'src/csv.mjs': String.raw`export function parseCsv(text) {
  return text.split('\n').filter((line) => line.length > 0).map((line) => line.split(','));
}
`,
      'src/import.mjs': String.raw`import { parseCsv } from './csv.mjs';

export function importSuppliers(text) {
  const [header, ...rows] = parseCsv(text);
  return rows.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i]])));
}
`,
      'test/csv.test.mjs': String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv } from '../src/csv.mjs';

test('simple rows', () => {
  assert.deepEqual(parseCsv('a,b\nc,d\n'), [['a', 'b'], ['c', 'd']]);
});
`,
    },
    hidden: String.raw`import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv } from '../src/csv.mjs';
import { importSuppliers } from '../src/import.mjs';

test('a quoted field keeps its commas', () => {
  assert.deepEqual(parseCsv('name,city\n"Smith, Jones & Co",Leeds\n'), [['name', 'city'], ['Smith, Jones & Co', 'Leeds']]);
});
test('doubled quotes stand for one quote', () => {
  assert.deepEqual(parseCsv('"say ""hi""",x\n'), [['say "hi"', 'x']]);
});
test('unquoted and empty fields are taken as they are', () => {
  assert.deepEqual(parseCsv('a,,c\n'), [['a', '', 'c']]);
});
test('the import keeps names with commas whole', () => {
  assert.deepEqual(importSuppliers('name,city\n"Smith, Jones & Co",Leeds\nAcme,York\n'), [{ name: 'Smith, Jones & Co', city: 'Leeds' }, { name: 'Acme', city: 'York' }]);
});
`,
  },
];

export const HOLDOUT2_REFERENCE = {
  'k01-fair-slots': {
    'src/allocate.mjs': String.raw`export function allocate(slots, projects) {
  const out = {};
  for (const p of projects) out[p.name] = 0;
  let left = slots;
  for (const p of projects) if (left > 0 && p.waiting > 0) { out[p.name] = 1; left -= 1; }
  while (left > 0) {
    let best = null;
    for (const p of projects) if (p.waiting - out[p.name] > 0 && (!best || p.waiting - out[p.name] > best.waiting - out[best.name])) best = p;
    if (!best) break;
    out[best.name] += 1;
    left -= 1;
  }
  return out;
}
`,
  },
  'k02-early-results': {
    'src/broker.mjs': String.raw`export function createBroker() {
  const plans = new Map();
  const early = new Map();
  return {
    openPlan(plan) {
      plans.set(plan.questionId, plan);
      for (const r of early.get(plan.questionId) ?? []) plan.results.push(r);
      early.delete(plan.questionId);
    },
    deliver(result) {
      const plan = plans.get(result.questionId);
      if (!plan) { early.set(result.questionId, [...(early.get(result.questionId) ?? []), result]); return false; }
      plan.results.push(result);
      return true;
    },
  };
}
`,
  },
  'k03-double-counted-spend': {
    'src/ledger.mjs': String.raw`export function balance(entries) {
  let deposits = 0;
  let committed = 0;
  let spent = 0;
  for (const e of entries) {
    if (e.kind === 'deposit') deposits += e.cents;
    if (e.kind === 'commit') committed += e.cents;
    if (e.kind === 'release') committed -= e.cents;
    if (e.kind === 'settle') { committed -= e.cents; spent += e.cents; }
  }
  return { available: deposits - committed - spent, committed, spent };
}
`,
  },
  'k04-self-approval': {
    'src/workflow.mjs': String.raw`const NEXT = { submit: ['DRAFT', 'SUBMITTED'], approve: ['SUBMITTED', 'APPROVED'], publish: ['APPROVED', 'PUBLISHED'] };
export function transition(plan, action, actor) {
  const rule = NEXT[action];
  if (!rule) throw new Error('unknown action ' + action);
  if (action === 'submit' && actor !== plan.author) throw new Error('only the author submits');
  if (action === 'approve' && actor === plan.author) throw new Error('the author cannot approve');
  if (plan.state !== rule[0]) throw new Error('cannot ' + action + ' from ' + plan.state);
  plan.state = rule[1];
  plan.history.push({ action, actor });
  return plan;
}
`,
  },
  'k05-quoted-csv': {
    'src/csv.mjs': String.raw`export function parseCsv(text) {
  const rows = [];
  for (const line of text.split('\n')) {
    if (line.length === 0) continue;
    const row = [];
    let i = 0;
    for (;;) {
      if (line[i] === '"') {
        let v = '';
        i += 1;
        while (i < line.length) {
          if (line[i] === '"' && line[i + 1] === '"') { v += '"'; i += 2; }
          else if (line[i] === '"') { i += 1; break; }
          else { v += line[i]; i += 1; }
        }
        row.push(v);
      } else {
        const end = line.indexOf(',', i);
        row.push(end === -1 ? line.slice(i) : line.slice(i, end));
        i = end === -1 ? line.length : end;
      }
      if (line[i] === ',') { i += 1; continue; }
      break;
    }
    rows.push(row);
  }
  return rows;
}
`,
  },
};
