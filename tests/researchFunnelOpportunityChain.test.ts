/**
 * The opportunity chain's three selection and handoff defects found on production on 2026-12-02 (research-system
 * assessment A1, A2, F5; `objectives/programs/brain-final-investigation/14-operation/opportunity-chain-defects.md`):
 *
 *  - A1: every opening outside the plan's allocation was charged the whole set's spread as regret, so with one median
 *    cost per question every such question tied (3,480,133.724 on every listed Detroit question).
 *  - A2: an opening whose closing date had passed stayed live and was funded first ("closes soonest").
 *  - F5: an opening whose core chain is established by evidence, with nothing left to ask, was deferred as "no open
 *    question can move it across the cut" — its missing lower bound is one only a plan supplies — so it never reached
 *    planning.
 *
 * Synthetic rows stand in for the world: this is test evidence, not a production observation.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { runFunnel, type FunnelCandidate, type FunnelCapacity } from '../server/domain/researchFunnel.ts';
import { freshProject } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { getCashMode } from '../server/repos/cashMode.ts';
import { createOpportunity } from '../server/repos/cashPortfolio.ts';
import { createWorkstream, getWorkstream, workstreamEventsOfKind } from '../server/repos/register.ts';
import { setTarget } from '../server/services/goals/target.ts';
import { getDb } from '../server/db/database.ts';
import { FUNNEL_EVENT, funnelInputs, runResearchFunnel } from '../server/services/research/researchOperation.ts';
import * as gate from '../server/services/intent/gate.ts';

const cand = (id: string, over: Partial<FunnelCandidate> = {}): FunnelCandidate => ({
  id,
  signature: `buyer-${id}|offer-${id}|BROKERAGE|`,
  title: id,
  mechanisms: ['BROKERAGE'],
  markets: [],
  value: { low: null, high: null },
  fit: 'UNKNOWN',
  evidence: 'NONE',
  questions: [{ id: `${id}-q`, text: `Payer for "${id}"`, costMinutes: null, resolves: 'VALUE', reusedBy: 0 }],
  closesInDays: null,
  familiar: true,
  method: 'ROUTE',
  stage: 'INVESTIGATING',
  ...over,
});
const cap = (over: Partial<FunnelCapacity> = {}): FunnelCapacity => ({ minutes: 60, planningSlots: 0, medianQuestionMinutes: 12, unfamiliarUsefulShare: null, ...over });
const valueOf = (pass: ReturnType<typeof runFunnel>, id: string) => {
  const d = pass.entries.find((e) => e.candidate.id === id)!.decision;
  return d.kind === 'ADVANCE' || d.kind === 'WAIT' ? d.decisionValue : null;
};

describe('A1: decision value distinguishes openings of different consequence', () => {
  it('an opening with a known upper bound is valued by that bound, not by the whole set’s spread', () => {
    // Openings outside the plan's allocation: value {low: null, high: price}, one median cost, the same template.
    const pass = runFunnel(
      [cand('big', { value: { low: null, high: 900_000 } }), cand('mid', { value: { low: null, high: 300_000 } }), cand('small', { value: { low: null, high: 20_000 } }), cand('unpriced')],
      cap({ minutes: 1000 }),
    );
    const big = valueOf(pass, 'big')!;
    const mid = valueOf(pass, 'mid')!;
    const small = valueOf(pass, 'small')!;
    // Before the repair all three equalled the unpriced one (spread 900,000 / 12 minutes = 75,000).
    expect(new Set([big, mid, small]).size).toBe(3);
    expect(big).toBeGreaterThan(mid);
    expect(mid).toBeGreaterThan(small);
    expect(small).toBeCloseTo(20_000 / 12, 6);
    // A wholly unbounded opening still carries the set's spread: never zero, never infinite.
    expect(valueOf(pass, 'unpriced')).toBeCloseTo(900_000 / 12, 6);
  });

  it('capacity funds the opening an answer could matter most for, not the lowest id among ties', () => {
    const pass = runFunnel([cand('a-small', { value: { low: null, high: 10_000 } }), cand('z-large', { value: { low: null, high: 800_000 } })], cap({ minutes: 12 }));
    expect(pass.entries.find((e) => e.candidate.id === 'z-large')!.decision.kind).toBe('ADVANCE');
    expect(pass.entries.find((e) => e.candidate.id === 'a-small')!.decision.kind).toBe('WAIT');
  });
});

describe('A2: a closed window is rejected, never funded first', () => {
  it('rejects an opening whose closing date has passed and funds a still-open one, soonest first', () => {
    const pass = runFunnel(
      [cand('expired', { closesInDays: -34, value: { low: null, high: 900_000 } }), cand('closing', { closesInDays: 0.5, value: { low: null, high: 50_000 } }), cand('open', { value: { low: null, high: 400_000 } })],
      cap({ minutes: 12 }),
    );
    const by = Object.fromEntries(pass.entries.map((e) => [e.candidate.id, e.decision]));
    expect(by.expired).toMatchObject({ kind: 'REJECT', reason: 'EXPIRED' });
    expect(by.closing!.kind).toBe('ADVANCE');
    expect(by.open!.kind).toBe('WAIT');
    expect(pass.shape.REJECT).toBe(1);
  });
});

describe('F5: an evidence-supported opening with nothing left to ask goes to planning', () => {
  it('is READY when its core chain is SUPPORTED; an exploratory one with nothing to ask is still deferred', () => {
    const pass = runFunnel(
      [cand('supported', { value: { low: null, high: 500_000 }, questions: [], core: 'SUPPORTED', stage: 'MODELED', evidence: 'MODERATE' }), cand('exploratory', { value: { low: null, high: 500_000 }, questions: [], core: 'EXPLORATORY', stage: 'MODELED' })],
      cap(),
    );
    const by = Object.fromEntries(pass.entries.map((e) => [e.candidate.id, e.decision]));
    expect(by.supported).toMatchObject({ kind: 'READY', verify: false });
    expect(by.exploratory).toMatchObject({ kind: 'DEFER', potential: 'NO_DECISIVE_QUESTION' });
  });

  it('a SUPPORTED opening that still has a decisive open question keeps being researched', () => {
    const pass = runFunnel([cand('supported', { value: { low: null, high: 500_000 }, core: 'SUPPORTED' })], cap());
    expect(pass.entries[0]!.decision.kind).toBe('ADVANCE');
  });
});

describe('the chain on real services: rows in, handoff out', () => {
  let projectId = '';
  let userId = '';
  let cashModeId = '';

  beforeEach(async () => {
    projectId = (await freshProject()).project.id;
    userId = (await createUser({ email: `oc-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
    expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Find fast cash with little capital.' })).ok).toBe(true);
    cashModeId = (await getCashMode(projectId))!.id;
    gate.forgetIntentCache();
  });

  async function goal(): Promise<string> {
    const g = await createWorkstream({ projectId, title: 'Cash', intent: 'Collect cash.', purpose: 'REVENUE_DIRECT', createdByUserId: userId });
    expect((await setTarget({ goal: (await getWorkstream(g.id))!, metric: 'SETTLED_CASH', amountCents: 500_000, currency: 'USD', projectId, now: new Date(Date.now() - 60_000) })).ok).toBe(true);
    return g.id;
  }

  async function opening(title: string, cols: Record<string, string | number | null> = {}): Promise<string> {
    const o = await createOpportunity({ projectId, cashModeId, ownerUserId: userId, title, mechanism: 'BROKERAGE' as never, currency: 'USD', sourceClaimId: null, source: 'INDEX_SCREEN' });
    for (const [k, v] of Object.entries(cols)) await getDb().run(`UPDATE cash_opportunities SET ${k} = ? WHERE id = ?`, [v, o.id]);
    return o.id;
  }

  async function fact(opportunityId: string, field: string, kind: 'EVIDENCE' | 'RECOMMENDATION' | 'PERSON', value: string): Promise<void> {
    const at = new Date().toISOString();
    await getDb().run(
      `INSERT INTO cash_card_facts (id, project_id, opportunity_id, field, kind, value, claim_id, need_id, basis, assumptions, uncertainty, decided_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, 'test', ?, ?)`,
      [`ccf_${Math.random().toString(36).slice(2, 12)}`, projectId, opportunityId, field, kind, value, kind === 'RECOMMENDATION' ? 'b' : null, kind === 'RECOMMENDATION' ? 'a' : null, kind === 'RECOMMENDATION' ? 'u' : null, at, at],
    );
  }

  async function coreChain(id: string, priceKind: 'EVIDENCE' | 'RECOMMENDATION'): Promise<void> {
    await fact(id, 'payer', 'EVIDENCE', 'Philadelphia landlords with pre-1978 rentals');
    await fact(id, 'price', priceKind, '$225 per inspection');
    await fact(id, 'fulfillment', 'EVIDENCE', 'A city-certified lead inspector');
    await fact(id, 'cashDates', 'EVIDENCE', 'Paid at booking; payout in 2 business days');
  }

  it('hands over an opening whose core chain rests on evidence (payer only in a card fact); withholds an estimated one; rejects an expired one', async () => {
    const g = await goal();
    // Core chain established by evidence; the payer column is blank (a gated claim fills the fact, not the column).
    const supported = await opening('Lead-safe certification booking for Philadelphia landlords', { state: 'EVIDENCE_CARD', offer_scope: 'Book a certified inspection', price_cents: 22_500 });
    await coreChain(supported, 'EVIDENCE');
    // The same chain with the price resting on Brain's own estimate: exploratory, not handed over by this rule.
    const estimated = await opening('Mold-clearance booking for Baltimore landlords', { state: 'EVIDENCE_CARD', offer_scope: 'Book a clearance test', price_cents: 30_000 });
    await coreChain(estimated, 'RECOMMENDATION');
    // An ISO date that has passed: the auction closed.
    const expired = await opening('Texas surplus jewellery lot J12', { price_cents: 400_000, payer: 'Jewellery resellers', expires_at: '2026-10-29' });

    const inputs = (await funnelInputs(g))!;
    expect(inputs.candidates.find((c) => c.id === supported)!.core).toBe('SUPPORTED');
    expect(inputs.candidates.find((c) => c.id === estimated)!.core).toBe('EXPLORATORY');
    expect(inputs.candidates.find((c) => c.id === expired)!.closesInDays).toBeLessThan(0);

    const r = await runResearchFunnel(g, new Date(), { reconsider: async () => true });
    expect(r.handedOver).toContain(supported);
    expect(r.handedOver).not.toContain(estimated);
    expect(r.handoff!.find((h) => h.opportunityId === supported)!.stage).toBe('SUPPORTED');
    expect(r.withheld ?? []).not.toContainEqual(expect.objectContaining({ id: supported }));
    const latest = (await workstreamEventsOfKind(g, FUNNEL_EVENT, '1970-01-01T00:00:00.000Z', 1))[0]!.detail as { rejected: { id: string; why: string }[]; advanced: { id: string }[] };
    expect(latest.rejected.find((x) => x.id === expired)?.why).toMatch(/window closed/);
    expect(latest.advanced.map((x) => x.id)).not.toContain(expired);
  }, 120_000);

  it('an ISO date closes at the end of its UTC day, as the screen reads it', async () => {
    const g = await goal();
    const today = new Date().toISOString().slice(0, 10);
    const closingToday = await opening('Same-day bid', { price_cents: 10_000, expires_at: today });
    const c = (await funnelInputs(g))!.candidates.find((x) => x.id === closingToday)!;
    expect(c.closesInDays).toBeGreaterThanOrEqual(0);
  }, 120_000);
});
