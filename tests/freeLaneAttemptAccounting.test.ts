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
  modelCallFailure,
  RELEASE_DETAIL_MAX,
  refundedReleasesSoFar,
  refundsFailure,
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
    const refund = refundsFailure({ ...k, strikes, releasesSoFar: await itemRefundsSoFar(c) });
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

  it('re-reads a refunded route outage as the live loop classified it, even when its marker falls past the stored cut', async () => {
    // A tool refusal whose cause — Brain's own pool — is named only after a long message (repair F3).
    const longOutage = `brain_submit_claims refused: ${'x'.repeat(RELEASE_DETAIL_MAX)} The database pool had no free connection`;
    const live = classifyItemFailure({ ok: false, why: longOutage, workType: WORK_TYPE, touched: true, webSearchRefusing: false, searchStarved: false });
    expect(live.providerFailure).toBe(true);
    // The old stored text lost the marker and was re-read as the item's own failure.
    expect(releaseChargedToItem(`free lane: ${longOutage}`.slice(0, 300))).toBe(true);
    const stored = releaseDetail(longOutage, live.providerFailure);
    expect(stored.length).toBeLessThanOrEqual(RELEASE_DETAIL_MAX);
    expect(releaseChargedToItem(stored)).toBe(false);
    // Words that already read the same are stored exactly as before, and an item's own miss stays charged.
    expect(releaseDetail(providerOutage, true)).toBe(`free lane: ${providerOutage}`);
    expect(releaseChargedToItem(releaseDetail(noJson, false))).toBe(true);
    const longOwn = `no JSON in the reply ${'y'.repeat(RELEASE_DETAIL_MAX)}`;
    expect(releaseChargedToItem(releaseDetail(longOwn, false))).toBe(true);

    // Against real queue rows: those outages do not spend the item's ceiling.
    const { item, claim, settleFailure } = await setup();
    for (let i = 0; i < MAX_REFUNDED_RELEASES; i += 1) {
      expect(await settleFailure(await claim(), longOutage, i + 1)).toBe(true);
    }
    const first = await claim();
    expect(await itemRefundsSoFar(first)).toBe(0);
    expect(await settleFailure(first, noJson, 1)).toBe(true);
    const row = await getWorkItem(item.id);
    expect(row?.state).toBe('QUEUED');
    expect(row?.attemptCount).toBe(0);
  });
});
