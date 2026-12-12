/**
 * RESEARCH_FRAGMENT items reached ATTEMPTS_EXHAUSTED (1,292 in seven days,
 * OPERATOR:RECURRING_OPERATIONAL_FAILURE:277b2c293c9a2745) on failures the free
 * lane itself says are not the item's.
 *
 * The cause, reproduced here against real queue rows: the free lane's durable
 * refund ceiling (`MAX_REFUNDED_RELEASES`) was read as
 * `leaseGeneration - attemptNumber` (`refundedReleasesSoFar`), which counts
 * every refunded hand-back the item has ever had — including the provider
 * outages and Brain-database outages `refundsFailure` refunds without bound
 * because "the route's breaker bounds those", and the hand-backs a shutdown
 * makes on every deploy. So an item that sat through six of those had spent
 * its ceiling without one failure of its own; its next ordinary transient miss
 * (a reply with no JSON, a search outage) was charged at once, and so was the
 * one after it: two charged attempts, ATTEMPTS_EXHAUSTED.
 *
 * The ceiling now counts only the hand-backs that were the item's own, read
 * from the lease rows the queue already keeps (`itemRefundsSoFar`). The queue's
 * attempt accounting — a claim spends one, a release refunds it, a failure
 * keeps it — is unchanged, and so is the ceiling for the item's own failures.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { createWorker } from '../server/repos/identity.ts';
import { claimWork, enqueueWork, failWork, getWorkItem, releaseWork } from '../server/repos/workQueue.ts';
import {
  MAX_REFUNDED_RELEASES,
  chargedFailureDetail,
  classifyItemFailure,
  itemRefundsSoFar,
  itemStrikes,
  modelCallFailure,
  refundedReleasesSoFar,
  refundsFailedItem,
  releaseChargedToItem,
  releaseDetail,
} from '../server/services/freeLane/worker.ts';

const WORK_TYPE = 'RESEARCH_FRAGMENT';

async function setup() {
  const project = await freshProject();
  const workerId = (
    await createWorker({ name: `wkr-attempts-${Math.random().toString(36).slice(2, 8)}`, createdByType: 'SYSTEM', createdById: 't' })
  ).id;
  const scopes = [{ projectId: project.project.id, scopes: ['queue:claim' as const] }];
  const item = await enqueueWork({
    projectId: project.project.id,
    workType: WORK_TYPE,
    requiredScopes: ['queue:claim'],
    maxAttempts: 2,
    createdByType: 'SYSTEM',
  });
  const claim = async () => {
    // A retryable failure waits out the queue's backoff; the test does not.
    await getDb().run(`UPDATE work_items SET available_at = ? WHERE id = ?`, ['2000-01-01T00:00:00.000Z', item.id]);
    const [one] = await claimWork({ workerId, scopes, workTypes: [WORK_TYPE], limit: 1 });
    expect(one?.workItemId).toBe(item.id);
    return one!;
  };
  const proofOf = (c: Awaited<ReturnType<typeof claim>>) => ({
    workItemId: c.workItemId,
    workerId,
    leaseId: c.leaseId,
    leaseGeneration: c.leaseGeneration,
  });
  /** What the free lane's item loop decides for a failed item, and the queue call it then makes. */
  const settleFailure = async (c: Awaited<ReturnType<typeof claim>>, why: string, strikes: number, opts: { webSearchRefusing?: boolean } = {}) => {
    const k = classifyItemFailure({ ok: false, why, workType: WORK_TYPE, touched: true, webSearchRefusing: opts.webSearchRefusing ?? false, searchStarved: false });
    // The loop's own decision (`refundsFailedItem`, what takeOneWith calls), not a copy of it.
    const refund = await refundsFailedItem(c, { ...k, strikes });
    if (refund) expect((await releaseWork(proofOf(c), releaseDetail(why, k.providerFailure))).ok).toBe(true);
    else expect((await failWork(proofOf(c), { category: 'WORKER_ERROR', retryable: true, detail: chargedFailureDetail('m', WORK_TYPE, why) })).ok).toBe(true);
    return refund;
  };
  const leases = () =>
    getDb().all<{ attempt_number: number; lease_generation: number; outcome: string | null }>(
      `SELECT attempt_number, lease_generation, outcome FROM work_leases WHERE work_item_id = ? ORDER BY lease_generation`,
      [item.id],
    );
  return { item, claim, proofOf, settleFailure, leases };
}

const providerOutage = modelCallFailure('HTTP 503 Service Unavailable');
const noJson = 'no JSON in the reply';
const noSource = 'no readable source among 6 candidate(s): none from web search';

describe('free-lane attempt accounting (RECURRING_OPERATIONAL_FAILURE:277b2c293c9a2745)', () => {
  it('does not exhaust an item on its first own transient misses after provider outages and shutdown hand-backs', async () => {
    const { item, claim, proofOf, settleFailure, leases } = await setup();

    // Six provider outages, each refunded because it says nothing about the item, and a deploy's hand-back.
    for (let i = 0; i < MAX_REFUNDED_RELEASES; i += 1) {
      expect(await settleFailure(await claim(), providerOutage, i + 1)).toBe(true);
    }
    const handed = await claim();
    expect((await releaseWork(proofOf(handed), 'free lane: Brain shut down before this item was answered; handed back unworked')).ok).toBe(true);

    // Now the item's own first miss: a reply with no JSON, strike 1 of the three it is allowed.
    const first = await claim();
    expect(refundedReleasesSoFar(first)).toBe(MAX_REFUNDED_RELEASES + 1); // the old reading: ceiling already spent
    expect(await itemRefundsSoFar(first)).toBe(0); // none of those hand-backs was the item's
    expect(await settleFailure(first, noJson, 1)).toBe(true);
    expect(await settleFailure(await claim(), noJson, 2)).toBe(true);

    const row = await getWorkItem(item.id);
    expect(row?.state).toBe('QUEUED');
    expect(row?.failureCategory ?? null).not.toBe('ATTEMPTS_EXHAUSTED');
    expect(row?.attemptCount).toBe(0);
    // Every lease was a refunded attempt 1 of 2, and generations only ever rise.
    const rows = await leases();
    expect(rows.every((l) => l.attempt_number === 1 && l.outcome === 'RELEASED')).toBe(true);
    expect(rows.map((l) => l.lease_generation)).toEqual(rows.map((_, i) => i + 1));
  });

  it("still charges the item's own repeated failures past the ceiling, attempt 1 of 2 then 2 of 2, then exhausts it", async () => {
    const { item, claim, settleFailure, leases } = await setup();

    // The item's own: fragments that found no readable source while search refused, refunded up to the ceiling.
    for (let i = 0; i < MAX_REFUNDED_RELEASES; i += 1) {
      expect(await settleFailure(await claim(), noSource, i + 1, { webSearchRefusing: true })).toBe(true);
    }
    const first = await claim();
    expect(await itemRefundsSoFar(first)).toBe(MAX_REFUNDED_RELEASES);
    expect(await settleFailure(first, noJson, 1)).toBe(false);
    expect(await settleFailure(await claim(), noJson, 1)).toBe(false);
    await expect(claimWork({ workerId: 'x', scopes: [], workTypes: [WORK_TYPE], limit: 1 })).resolves.toEqual([]);

    const row = await getWorkItem(item.id);
    expect(row?.state).toBe('FAILED');
    expect(row?.failureCategory).toBe('ATTEMPTS_EXHAUSTED');
    const charged = (await leases()).filter((l) => l.outcome === 'FAILED');
    expect(charged.map((l) => l.attempt_number)).toEqual([1, 2]);
    expect(charged.length).toBeLessThanOrEqual(2);
  });

  it('reads a refunded outage back as an outage however long its reason (review F3: the 300-character cut)', async () => {
    const { claim, settleFailure } = await setup();
    // A tool refusal carries up to 300 characters of the error before Brain's database words.
    const dbOutage = `brain_submit_claims refused: ${'while writing claim rows for the fragment '.repeat(7)}The database pool had no free connection`;
    const live = classifyItemFailure({ ok: false, why: dbOutage, workType: WORK_TYPE, touched: true, webSearchRefusing: false, searchStarved: false });
    expect(live.providerFailure).toBe(true);
    expect(`free lane: ${dbOutage}`.length).toBeGreaterThan(300);
    expect(releaseChargedToItem(releaseDetail(dbOutage, true))).toBe(false);

    for (let i = 0; i < MAX_REFUNDED_RELEASES; i += 1) {
      expect(await settleFailure(await claim(), dbOutage, i + 1)).toBe(true);
    }
    // Refunded live as an outage, so none of those may spend the item's own ceiling when read back.
    expect(await itemRefundsSoFar(await claim())).toBe(0);
  });

  it('writes the release detail through releaseDetail in the item loop', () => {
    const source = readFileSync(new URL('../server/services/freeLane/worker.ts', import.meta.url), 'utf8');
    const loop = source.slice(source.indexOf('async function takeOneWith('), source.indexOf('export async function freeLaneTick('));
    expect(loop).toMatch(/brain_release_work', \{ \.\.\.proof\(ctx\), detail: releaseDetail\(ctx\.why, providerFailure\) \}/);
  });

  it("takes the item loop's refund decision from refundsFailedItem, the function the tests above drive", () => {
    // takeOneWith needs a model route and a live lane to run; this pins it to the decision the tests exercise, so the
    // loop cannot go back to reading the ceiling some other way (refundedReleasesSoFar) while these stay green.
    const source = readFileSync(new URL('../server/services/freeLane/worker.ts', import.meta.url), 'utf8');
    const loop = source.slice(source.indexOf('async function takeOneWith('), source.indexOf('export async function freeLaneTick('));
    expect(loop.length).toBeGreaterThan(0);
    expect(loop).toMatch(/const refund = await refundsFailedItem\(one, \{/);
    expect(loop).not.toMatch(/refundsFailure\(|refundedReleasesSoFar\(|itemRefundsSoFar\(/);
  });

  it("does not count a provider outage toward the three-strike limit on the item's own misses (repair F2)", async () => {
    // The loop's in-process strikes, as takeOneWith keeps them: two provider outages, then the item's own misses.
    const { item, claim, proofOf } = await setup();
    let prev = { all: 0, own: 0 };
    const settle = async (why: string) => {
      const c = await claim();
      const k = classifyItemFailure({ ok: false, why, workType: WORK_TYPE, touched: true, webSearchRefusing: false, searchStarved: false });
      const next = itemStrikes(prev, k);
      const refund = await refundsFailedItem(c, { ...k, strikes: next.own });
      if (refund) {
        prev = next;
        expect((await releaseWork(proofOf(c), `free lane: ${why}`.slice(0, 300))).ok).toBe(true);
      } else {
        prev = { all: 0, own: 0 };
        expect((await failWork(proofOf(c), { category: 'WORKER_ERROR', retryable: true, detail: chargedFailureDetail('m', WORK_TYPE, why) })).ok).toBe(true);
      }
      return refund;
    };
    expect(await settle(providerOutage)).toBe(true);
    expect(await settle(providerOutage)).toBe(true);
    expect(prev).toEqual({ all: 2, own: 0 }); // the cooldown still grows through the outage
    // Own misses 1 and 2 of the three the limit allows: refunded, not charged as strikes 3 and 4.
    expect(await settle(noJson)).toBe(true);
    expect(await settle(noJson)).toBe(true);
    let row = await getWorkItem(item.id);
    expect(row?.state).toBe('QUEUED');
    expect(row?.attemptCount).toBe(0);
    // The limit itself is unchanged: the third own miss is charged.
    expect(await settle(noJson)).toBe(false);
    row = await getWorkItem(item.id);
    expect(row?.attemptCount).toBe(1);
  });

  it('keeps the item loop on the own-strike count for its refund decision', () => {
    const source = readFileSync(new URL('../server/services/freeLane/worker.ts', import.meta.url), 'utf8');
    const loop = source.slice(source.indexOf('async function takeOneWith('), source.indexOf('export async function freeLaneTick('));
    expect(loop).toMatch(/const struck = itemStrikes\(/);
    expect(loop).toMatch(/refundsFailedItem\(one, \{[^}]*strikes: struck\.own \}\)/);
  });
});
