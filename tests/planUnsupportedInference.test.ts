/**
 * A plan's ECONOMICS link may not rest on a figure nobody established
 * (OPERATOR:CAPABILITY_BELOW_TARGET:2ed92bc1a87b1c5b — "detect and reject
 * plans with unsupported inference").
 *
 * `economicsState` held a stated cost to evidence but accepted any stated
 * money-tied-up figure. A capital figure from a bare card column, or an
 * assumption below the established direct cost ("nothing goes out before the
 * buyer pays"), established the link, and the conservative reading then
 * measured the plan against the ceiling with that unestablished figure. A
 * figure read from the established cost itself — what answers.ts proposes, the
 * highest published direct cost — still rests on evidence and still counts.
 */
import { describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { getCashMode } from '../server/repos/cashMode.ts';
import { createOpportunity, getOpportunity, updateOpportunity } from '../server/repos/cashPortfolio.ts';
import { recordCardFact } from '../server/repos/cashCardFacts.ts';
import { modelOpportunity, type ModelInput, type ModelledOpportunity } from '../server/services/cash/goalScenario.ts';
import { economicsState } from '../server/services/goals/plan.ts';
import { CAPTURE_KEY } from '../server/services/cash/tier.ts';
import { applyProposal, proposeTerms } from '../server/services/cash/answers.ts';

const fixed = (value: number, provenance: ModelInput['provenance'] = 'EVIDENCE'): ModelInput => ({ value, low: value, high: value, provenance, source: null, note: '' });

function opening(over: Partial<ModelledOpportunity> = {}): ModelledOpportunity {
  return {
    opportunity: { id: 'cop_x', title: 'Opening x' } as ModelledOpportunity['opportunity'],
    index: 1,
    tier: 'QUALIFIED',
    repeatable: false,
    price: fixed(2000),
    capital: fixed(500),
    hours: fixed(0),
    daysToCash: fixed(7),
    close: fixed(0.1, 'HISTORICAL'),
    respond: fixed(1),
    directCost: fixed(500),
    volume: fixed(1),
    agreed: false,
    agreedValue: 0,
    agreedDeals: 0,
    fulfilledBy: null,
    competitiveAward: false,
    ...over,
  };
}

describe('ECONOMICS rests only on established figures', () => {
  it('an evidenced cost and an evidenced money-tied-up establish the link', () => {
    expect(economicsState(opening(), { capitalBeforeProofCents: null }).ok).toBe(true);
    expect(economicsState(opening({ capital: fixed(500, 'HISTORICAL') }), { capitalBeforeProofCents: null }).ok).toBe(true);
  });

  it('an assumed money-tied-up does not establish the link, though the cost is evidenced', () => {
    for (const provenance of ['ASSUMPTION', 'HYPOTHETICAL'] as const) {
      const state = economicsState(opening({ capital: fixed(0, provenance) }), { capitalBeforeProofCents: null });
      expect(state.ok).toBe(false);
      expect(state.basis).toMatch(/not established/);
    }
  });

  it('an assumed money-tied-up read from the established cost (at least that cost) still establishes the link', () => {
    expect(economicsState(opening({ capital: fixed(500, 'ASSUMPTION') }), { capitalBeforeProofCents: null }).ok).toBe(true);
    expect(economicsState(opening({ capital: fixed(800, 'ASSUMPTION') }), { capitalBeforeProofCents: null }).ok).toBe(true);
  });

  it('an assumed cost still does not establish the link (unchanged)', () => {
    expect(economicsState(opening({ directCost: fixed(500, 'ASSUMPTION') }), { capitalBeforeProofCents: null }).ok).toBe(false);
  });

  it('a negative unit margin still fails whatever the provenance (unchanged)', () => {
    expect(economicsState(opening({ directCost: fixed(2300), capital: fixed(0, 'ASSUMPTION') }), { capitalBeforeProofCents: null }).basis).toMatch(/loses money/);
  });

  it('a card whose money tied up is a bare column, or Brain’s proposal left below a risen established cost, does not establish ECONOMICS; a sourced one, or the proposer’s reading of the current cost, does', async () => {
    const projectId = (await freshProject()).project.id;
    const userId = (await createUser({ email: `unsupported-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
    expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Maximize usable cash over the next few weeks.' })).ok).toBe(true);
    const cashModeId = (await getCashMode(projectId))!.id;

    const card = async (title: string, exposure: 'NONE' | 'EVIDENCE') => {
      const o = await createOpportunity({
        projectId, cashModeId, ownerUserId: userId, title, mechanism: 'RESALE_OR_ASSET', currency: 'USD',
        sourceClaimId: `clm_src_${title.length}`, opportunitySignal: 'RECURRING_OUTSOURCED_WORK', source: 'A publisher', requiredCapabilities: [],
      });
      await recordCardFact({ projectId, opportunityId: o.id, field: CAPTURE_KEY, kind: 'EVIDENCE', value: 'Sell one lot to each shop.', claimId: `clm_c_${o.id}`, decidedBy: 'BRAIN' });
      await updateOpportunity(o.id, { price_cents: 114_000, offer_scope: 'One lot', payer: 'Gift shops', peak_funding_cents: 10_000 });
      await recordCardFact({ projectId, opportunityId: o.id, field: 'price', kind: 'EVIDENCE', value: '$1140', claimId: `clm_p_${o.id}`, decidedBy: 'BRAIN' });
      await recordCardFact({ projectId, opportunityId: o.id, field: 'directCosts', kind: 'EVIDENCE', value: '$600', claimId: `clm_d_${o.id}`, decidedBy: 'BRAIN' });
      if (exposure === 'EVIDENCE') await recordCardFact({ projectId, opportunityId: o.id, field: 'exposure', kind: 'EVIDENCE', value: '$100', claimId: `clm_e_${o.id}`, decidedBy: 'BRAIN' });
      const modelled = await modelOpportunity((await getOpportunity(o.id))!, 0, 'QUALIFIED', 'USD', [], null, new Date(), 60);
      if ('reason' in modelled) throw new Error(modelled.reason);
      return modelled;
    };

    const bare = await card('Lanterns, money tied up only on the card', 'NONE');
    expect(bare.directCost.provenance).toBe('EVIDENCE');
    expect(bare.capital.value).toBe(100);
    expect(bare.capital.provenance).toBe('ASSUMPTION');
    expect(economicsState(bare, { capitalBeforeProofCents: null }).ok).toBe(false);

    /*
     * Brain's own proposal, written by the production proposer (answers.ts proposeTerms → applyProposal), never by
     * hand. It reads the exposure from the evidenced direct cost, so it rests on that evidence and establishes the
     * link. When the evidenced cost then rises, the proposal stays below it: applyProposal writes a term only where
     * `mayReplace(existing, 'RECOMMENDATION')` (server/repos/cashCardFacts.ts), which refuses to replace an existing
     * RECOMMENDATION, so a later proposal pass leaves the stale figure in place. That below-cost proposal is a state
     * production keeps, and ECONOMICS refuses it on every pass.
     */
    const reproposed = async (id: string) => {
      const o = (await getOpportunity(id))!;
      await applyProposal({ opportunity: o, proposal: await proposeTerms(o) });
      const m = await modelOpportunity((await getOpportunity(id))!, 0, 'QUALIFIED', 'USD', [], null, new Date(), 60);
      if ('reason' in m) throw new Error(m.reason);
      return m;
    };
    const p = await createOpportunity({
      projectId, cashModeId, ownerUserId: userId, title: 'Lanterns, money tied up proposed by Brain', mechanism: 'RESALE_OR_ASSET', currency: 'USD',
      sourceClaimId: 'clm_src_proposed', opportunitySignal: 'RECURRING_OUTSOURCED_WORK', source: 'A publisher', requiredCapabilities: [],
    });
    await recordCardFact({ projectId, opportunityId: p.id, field: CAPTURE_KEY, kind: 'EVIDENCE', value: 'Sell one lot to each shop.', claimId: `clm_c_${p.id}`, decidedBy: 'BRAIN' });
    await updateOpportunity(p.id, { price_cents: 114_000, offer_scope: 'One lot', payer: 'Gift shops' });
    await recordCardFact({ projectId, opportunityId: p.id, field: 'price', kind: 'EVIDENCE', value: '$1140', claimId: `clm_p_${p.id}`, decidedBy: 'BRAIN' });
    await recordCardFact({ projectId, opportunityId: p.id, field: 'buyingEvidence', kind: 'EVIDENCE', value: 'Gift shops ask for one lot of lanterns each season.', claimId: `clm_b_${p.id}`, decidedBy: 'BRAIN' });
    await recordCardFact({ projectId, opportunityId: p.id, field: 'directCosts', kind: 'EVIDENCE', value: '$100', claimId: `clm_d1_${p.id}`, decidedBy: 'BRAIN' });

    const proposed = await reproposed(p.id);
    expect(proposed.capital.value).toBe(100);
    expect(proposed.capital.provenance).toBe('ASSUMPTION');
    expect(economicsState(proposed, { capitalBeforeProofCents: null })).toEqual({ ok: true, basis: 'cost 100, tied up 100' });

    await recordCardFact({ projectId, opportunityId: p.id, field: 'directCosts', kind: 'EVIDENCE', value: '$600', claimId: `clm_d2_${p.id}`, decidedBy: 'BRAIN' });
    const stale = await modelOpportunity((await getOpportunity(p.id))!, 0, 'QUALIFIED', 'USD', [], null, new Date(), 60);
    if ('reason' in stale) throw new Error(stale.reason);
    expect(stale.directCost.value).toBe(600);
    expect(stale.capital.value).toBe(100);
    expect(stale.capital.provenance).toBe('ASSUMPTION');
    const refused = economicsState(stale, { capitalBeforeProofCents: null });
    expect(refused.ok).toBe(false);
    expect(refused.basis).toMatch(/below the established cost of 600/);

    const reread = await reproposed(p.id);
    expect(reread.capital.value).toBe(100);
    expect(reread.capital.provenance).toBe('ASSUMPTION');
    expect(economicsState(reread, { capitalBeforeProofCents: null }).ok).toBe(false);

    const sourced = await card('Lanterns, money tied up from a source', 'EVIDENCE');
    expect(sourced.capital.provenance).toBe('EVIDENCE');
    expect(economicsState(sourced, { capitalBeforeProofCents: null })).toEqual({ ok: true, basis: 'cost 600, tied up 100' });
  });
});

/*
 * Review R2-F1 on e9d5a1e: a repair (0b8f4ff) made a stated, evidenced money-tied-up figure over the before-proof limit
 * fail ECONOMICS. That limit is a constraint on the strategy — it needs one step that starts inside it, and the rest
 * waits for that proof ("no step can start with … tied up", plan.ts; tests/goalPlan.test.ts 'refuses a plan where no step
 * can start inside the test budget'). As a link failure it turned a staged plan NEEDS_EVIDENCE and named ECONOMICS
 * missing, which no evidence can clear. The evidence bar is unchanged: an ungrounded figure still fails, whatever the limit.
 */
describe('the before-proof limit is a strategy constraint, not missing ECONOMICS evidence (review R2-F1)', () => {
  it('an established figure over the limit establishes the link, as it does with no limit, before and after proof', () => {
    const over = opening({ capital: fixed(900), directCost: fixed(500) });
    expect(economicsState(over, { capitalBeforeProofCents: 30_000 })).toEqual({ ok: true, basis: 'cost 500, tied up 900' });
    expect(economicsState(over, { capitalBeforeProofCents: 30_000, proven: true } as Parameters<typeof economicsState>[1])).toEqual({ ok: true, basis: 'cost 500, tied up 900' });
    expect(economicsState(over, { capitalBeforeProofCents: null })).toEqual({ ok: true, basis: 'cost 500, tied up 900' });
    expect(economicsState(opening({ capital: fixed(300) }), { capitalBeforeProofCents: 30_000 }).ok).toBe(true);
  });

  it('the limit never lets an unsupported figure through: ungrounded capital still fails, inside or over it', () => {
    const below = economicsState(opening({ directCost: fixed(600), capital: fixed(100, 'ASSUMPTION') }), { capitalBeforeProofCents: 30_000 });
    expect(below.ok).toBe(false);
    expect(below.basis).toMatch(/below the established cost of 600/);
    expect(economicsState(opening({ directCost: fixed(500, 'ASSUMPTION'), capital: fixed(900) }), { capitalBeforeProofCents: 30_000 }).ok).toBe(false);
  });
});
