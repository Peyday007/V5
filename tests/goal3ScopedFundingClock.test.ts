import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '../server/db/database.ts';
import { scopedGoalMoneyTotals, totalsByKind } from '../server/repos/cashLedger.ts';
import type { CashMoneyKind } from '../server/domain/types.ts';
import { freshProject } from './helpers.ts';

const start = '2026-12-29T06:00:00.000Z';
const earlier = '2026-12-29T08:00:00.000Z';
const first = '2026-12-29T10:00:00.000Z';
const later = '2026-12-29T12:00:00.000Z';
let projectId: string;
let seq: number;
beforeEach(async () => {
  projectId = (await freshProject()).project.id;
  seq = 0;
});

/** Controlled durable rows, including legacy offset and delayed receipt
 * shapes. No provider, live grant, or actual business action. */
async function record(kind: CashMoneyKind, amount: number, occurred: string, known: string, opening = 'controlled-opening', currency = 'USD') {
  await getDb().run(
    `INSERT INTO cash_money_entries
       (id, project_id, opportunity_id, kind, amount_cents, currency, occurred_at, created_at, recorded_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'controlled-test')`,
    [projectId + '-controlled-' + ++seq, projectId, opening, kind, amount, currency, occurred, known],
  );
}
async function totals(asOf: string) {
  return (await scopedGoalMoneyTotals({
    projectId, currency: 'USD', opportunityIds: ['controlled-opening', 'controlled-opening'],
    goalSince: start, proofSince: start, asOf,
  })).get('controlled-opening')!;
}

describe('Goal 3 scoped funding uses the exact target decision clock', () => {
  it('keeps future-known scoped payment and refund outside a prior known decision', async () => {
    await record('CUSTOMER_PAYMENT', 300, earlier, earlier, 'unrelated-opening');
    await record('CUSTOMER_PAYMENT', 80, earlier, later);
    expect((await totalsByKind({ projectId, currency: 'USD', since: start, asOf: first })).CUSTOMER_PAYMENT).toBe(300);
    expect((await totals(first)).proof.CUSTOMER_PAYMENT ?? 0).toBe(0);
    expect((await totals(later)).proof.CUSTOMER_PAYMENT).toBe(80);
    await record('REFUND', 80, earlier, '2026-12-29T13:00:00.000Z');
    expect((await totals(later)).proof.REFUND ?? 0).toBe(0);
    expect((await totals('2026-12-29T13:00:00.000Z')).proof.REFUND).toBe(80);
    expect((await totals(later)).proof.REFUND ?? 0).toBe(0);
  });

  it('does not remove a real obligation for a future occurrence, or mix scope/currency', async () => {
    await record('UNPAID_COMMITMENT', 240, earlier, earlier);
    await record('COMMITMENT_RELEASED', 240, later, earlier);
    await record('COMMITMENT_RELEASED', 100, earlier, earlier, 'other');
    await record('COMMITMENT_RELEASED', 100, earlier, earlier, 'controlled-opening', 'EUR');
    const before = (await totals(first)).all;
    expect(before.UNPAID_COMMITMENT).toBe(240);
    expect(before.COMMITMENT_RELEASED ?? 0).toBe(0);
    expect((await totals(later)).all.COMMITMENT_RELEASED).toBe(240);
  });

  it('normalizes a valid historical offset against the true start/cutoff and holds malformed known records', async () => {
    await record('CUSTOMER_PAYMENT', 80, '2026-12-29T03:00:00-05:00', earlier);
    await record('COST', 10, '2026-12-29T07:00:00+02:00', earlier);
    const held = await totals(first);
    expect(held.proof.CUSTOMER_PAYMENT).toBe(80);
    expect(held.all.COST).toBe(10);
    expect(held.goal.COST ?? 0).toBe(0);
    await record('COST', 10, 'invalid', later);
    expect((await totals(first)).all.COST).toBe(10);
    await expect(totals(later)).rejects.toThrow(/occurrence timestamp/);
  });
});
