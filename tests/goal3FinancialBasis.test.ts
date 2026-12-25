/** Controlled repository regressions; receipts here are synthetic, not market outcomes. */
import { beforeEach, expect, it, vi } from 'vitest';
import * as ledger from '../server/repos/cashLedger.ts';

type Entry = { project: string; currency: string; kind: string; amount: number; key: string };
const held = vi.hoisted(() => ({ rows: [] as Entry[], all: vi.fn(async (sql: string, params: unknown[]) => {
  expect(sql).toMatch(/project_id\s*=\s*\?\s+AND\s+currency\s*=\s*\?/);
  expect(sql).toMatch(/kind NOT IN \('PIPELINE_AGREED', 'PIPELINE_RELEASED'\)/);
  expect(sql).toMatch(/COUNT\(\*\)/);
  expect(sql).toMatch(/SUM\(amount_cents\)/);
  expect(sql).not.toMatch(/LIMIT/i);
  const groups = new Map<string, { kind: string; entry_count: number; total_cents: number }>();
  for (const row of held.rows) {
    if (row.project !== params[0] || row.currency !== params[1] || row.kind.startsWith('PIPELINE_')) continue;
    const group = groups.get(row.kind) ?? { kind: row.kind, entry_count: 0, total_cents: 0 };
    group.entry_count++;
    group.total_cents += row.amount;
    groups.set(row.kind, group);
  }
  return [...groups.values()].sort((a, b) => a.kind.localeCompare(b.kind));
}) }));
vi.mock('../server/db/database.ts', () => ({getDb: () => ({all: held.all})}));
vi.mock('../server/repos/util.ts', () => ({newId: () => 'test-only', nowIso: () => '2026-12-24T23:00:00Z'}));

const basis = () => ledger.cashPlanningBasis({projectId: 'p', currency: 'USD'});
function add(kind: string, amount: number, key: string, project = 'p', currency = 'USD') {
  // Fixture for the ledger's existing project-scoped idempotent append contract.
  if (!held.rows.some((r) => r.project === project && r.key === key)) held.rows.push({project, currency, kind, amount, key});
}
beforeEach(() => { held.rows.length = 0; held.all.mockClear(); });
it('binds all same-currency financial events, including old/reversed/zero-net changes, never just the newest 2,000', async () => {
  for (let i = 0; i < 2001; i++) add('COST', 1, 'cost-' + i);
  let prior = await basis();
  for (const [kind, cents] of [['CUSTOMER_PAYMENT', 500], ['SETTLEMENT', 500], ['REFUND', 500], ['CAPITAL_OUT', 100], ['UNPAID_COMMITMENT', 250], ['COMMITMENT_RELEASED', 250], ['RESERVE', 100], ['RESERVE_RELEASE', 100]] as const) {
    add(kind, cents, 'late-' + kind);
    const changed = await basis();
    expect(changed).not.toBe(prior);
    expect(await basis()).toBe(changed);
    prior = changed;
  }
  // A late append with the same aggregate balances as before still changes history.
  add('COST', 0, 'zero-correction');
  expect(await basis()).not.toBe(prior);
  expect(held.all).toHaveBeenCalledTimes(18);
});
it('does not invalidate for replay, unrelated project, different currency or non-money pipeline churn', async () => {
  add('CAPITAL_IN', 700, 'capital');
  const prior = await basis();
  add('CAPITAL_IN', 700, 'capital');
  add('COST', 123, 'elsewhere', 'q');
  add('COST', 123, 'foreign', 'p', 'EUR');
  add('PIPELINE_AGREED', 100000, 'quote');
  add('PIPELINE_RELEASED', 100000, 'quote-release');
  expect(await basis()).toBe(prior);
  expect(await ledger.cashPlanningBasis({projectId: 'q', currency: 'USD'})).not.toBe(prior);
  expect(await ledger.cashPlanningBasis({projectId: 'p', currency: 'EUR'})).not.toBe(prior);
});
it('propagates an unreadable ledger instead of certifying unchanged assumptions', async () => {
  held.all.mockRejectedValueOnce(new Error('ledger not readable'));
  await expect(basis()).rejects.toThrow('ledger not readable');
});
