/**
 * The owner's starter plan (goal wst_a5329340d2314da7b898), as Brain published it on 2026-11-30: the exact revision Brain
 * stored, its independent review and its publication, archived in docs/starter-plan-2026-11-30/published-plan.json.
 * Every figure the owner asked for is recomputed here from the revision's own cash lines and steps, against the
 * owner's limits ($2,000 total, $300 before proof, no physical work), so the plan's claims are checked, not restated.
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cashTrace } from '../server/domain/sessionPlanning.ts';
import type { PlanRevision } from '../server/domain/sessionPlanning.ts';

interface Rec {
  revisionId: string; digest: string;
  check: { problems: unknown[]; trace: { totalSpentCents: number; preProofCents: number; netCents: number; collectedCents: number } };
  review: { verdict: string; revisionId: string; revisionDigest: string; reviewerPrincipal: string; authorPrincipal: string };
  published: { qualifies: boolean; staleBecause: string[] };
  contractTerms: { totalSpendCapCents: number; preProofSpendCapCents: number };
  revision: PlanRevision;
}
const rec = JSON.parse(fs.readFileSync('docs/starter-plan-2026-11-30/published-plan.json', 'utf8')) as Rec;
const r = rec.revision;
const text = (s: unknown) => JSON.stringify(s);
const sum = (kind: string) => r.cash.filter((c) => c.kind === kind).reduce((a, c) => a + c.amountCents, 0);

describe('the published starter plan (rev_0bf28cd9d414_853351)', () => {
  it('review: an independent PASS bound to this exact revision and digest, published with no stale basis', () => {
    expect(rec.review.verdict).toBe('PASS');
    expect(rec.review.revisionId).toBe(rec.revisionId);
    expect(rec.review.revisionDigest).toBe(rec.digest);
    expect(rec.review.reviewerPrincipal).not.toBe(rec.review.authorPrincipal);
    expect(rec.check.problems).toEqual([]);
    expect(rec.published.staleBecause).toEqual([]);
    // A conditional test is published as an experiment, never as a qualifying plan (§95).
    expect(r.stance).toBe('CONDITIONAL');
    expect(rec.published.qualifies).toBe(false);
  });

  it('offer, buyer and why: one opening, buyers named from measured interest, delivery by a named provider', () => {
    expect(r.strategy.opportunityIds).toEqual(['cop_85c9191756e74782b107']);
    for (const name of ['Club Pilates', 'IFR Furniture', 'Compass Health Coaching', 'Gameday', 'West Shire Decks']) expect(r.strategy.why).toContain(name);
    expect(r.strategy.why).toMatch(/AI Dispatch, 385 leads\) drew zero genuine interest/);
    const deliver = r.steps.find((s) => s.kind === 'DELIVER')!;
    expect(deliver.performer).toMatch(/^Fulfiller: 9x12 Method/);
    expect(r.steps.filter((s) => s.performer === 'OWNER').every((s) => s.kind === 'OTHER')).toBe(true);
  });

  it('price and its basis: $195 is an ESTIMATE from other operators’ asking prices, marked as not willingness to buy from us', () => {
    const price = r.quantities.find((q) => q.name === 'price')!;
    expect(price.value).toBe(195);
    expect(price.status).toBe('ESTIMATE');
    expect(price.needs).toMatch(/not willingness to buy from us/);
    const comps = r.sources.filter((s) => price.sources.includes(s.id));
    expect(comps.every((s) => s.matchesBuyer === false)).toBe(true);
    expect(r.quantities.find((q) => q.name === 'cellsSold')!.status).toBe('UNKNOWN');
  });

  it('economics recomputed from the cash lines: 12 cells net $619.54, total $1,720.46 within $2,000, $71.46 before proof within $300', () => {
    const t = cashTrace(r, { ...rec.contractTerms, targetCents: 100, currency: 'USD', windowDays: null } as never);
    expect(sum('RECEIPT')).toBe(12 * 19_500);
    expect(sum('FEE')).toBe(7_146);
    expect(sum('SPEND')).toBe(164_900);
    expect(sum('RECEIPT') - sum('FEE') - sum('SPEND')).toBe(61_954);
    expect(t.totalSpentCents).toBe(rec.check.trace.totalSpentCents);
    expect(t.totalSpentCents).toBeLessThanOrEqual(rec.contractTerms.totalSpendCapCents);
    expect(t.preProofCents).toBeLessThanOrEqual(rec.contractTerms.preProofSpendCapCents);
    // The print run is bought only after the threshold day, from collected cash.
    expect(r.cash.find((c) => c.kind === 'SPEND')!.day).toBeGreaterThan(r.proofDay!);
  });

  it('downside: below the threshold every advertiser is refunded and the loss is the unrecovered fees on at most 11 cells', () => {
    const fee = r.quantities.find((q) => q.name === 'refundFees')!.value!;
    expect(Math.ceil(11 * fee)).toBe(r.quantities.find((q) => q.name === 'maxLossIfThresholdMissed')!.value);
    expect(r.quantities.find((q) => q.name === 'maxLossAfterPrintOrder')!.value).toBe(1_721);
    expect(text(r.validation!.stop)).toMatch(/fewer than 12 cells paid -> refund every advertiser/);
  });

  it('owner work and ongoing obligations: 1.75 hours, no physical work, nothing recurring after delivery', () => {
    expect(r.steps.reduce((a, s) => a + (s.ownerHours ?? 0), 0)).toBe(1.75);
    expect(r.cash.filter((c) => c.kind === 'SPEND' || c.kind === 'COMMIT')).toHaveLength(1);
    expect(r.strategy.why).toMatch(/no monthly service, no support contract, no renewal promise/);
  });

  it('acquisition and test design: staged outreach with continue, adjust, pause and abandon rules on delivery, interest and payment', () => {
    expect(r.validation!.decides).toEqual(['CONVERSION']);
    expect(r.validation!.threshold).toEqual({ paid: 12, of: 560, reach: 560 });
    const rules = text([...(r.validation!.continue ?? []), ...r.validation!.stop]);
    for (const m of [/Stage 0, before any send/, /Stage 1, by day 3/, /Day 7/, /Day 12/, /Bounce rate above 3%/, /Complaints after printing are handled by cause/]) expect(rules).toMatch(m);
  });

  it('alternatives: text-back and the nearest others compared on buyers, delivery, loss and obligations; every opening accounted for', () => {
    const alts = text(r.alternatives);
    for (const m of [/Missed-call text-back/, /Google Business Profile/, /Shopify/, /4,944-home/, /Combination/]) expect(alts).toMatch(m);
    expect(r.alternatives![0]!.why).toMatch(/Maximum loss/);
    expect(r.alternatives![0]!.why).toMatch(/Ongoing/);
    expect((r.excluded ?? []).length).toBe(46);
    expect((r.excluded ?? []).every((x) => x.why.length > 40)).toBe(true);
  });

  it('nothing inherited from the ChatGPT proposal, and no outreach, spending or account is authorized by the plan', () => {
    expect(text(r)).not.toMatch(/\$750|20-prospect/);
    expect(r.ownerAction!.kind).toBe('AUTHORIZE_CONTACT');
    expect(r.ownerAction!.gap).toMatch(/None is authorized in this session/);
  });
});
