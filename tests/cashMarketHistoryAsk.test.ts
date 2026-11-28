/**
 * ORIGINATED:UNMET_NEED:calibrate-the-probability-for-v-from-its-market.
 *
 * Four openings with no industry each raised a market-history need whose
 * question asked how many bids were won "in EXPLICIT_PAID_REQUEST" — the
 * mechanism enum, because `requestMarketHistory` names the market as
 * `[industry, mechanism].join(' / ')`. Research was launched at a question no
 * source answers. The ask must name the market the opening states, and an
 * opening that states none must not be launched at all.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { freshProject, teardown } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { capture } from '../server/services/cash/opportunities.ts';
import { raiseNeed } from '../server/services/cash/needs.ts';
import { getNeed, getOpportunity, listNeeds } from '../server/repos/cashPortfolio.ts';
import { getCandidate, transitionCandidate } from '../server/repos/russellCandidates.ts';
import { forgetKnowledge, loadCashKnowledge } from '../server/services/quant/knowledge.ts';
import { acquireMarketHistory, historyQuestion, requestMarketHistory } from '../server/services/quant/history.ts';
import { acquisitionAsk, marketHistoryAsk, startNeedWork, statedMarket } from '../server/services/cash/operate.ts';
import type { CashMechanism, CashOpportunity } from '../server/domain/types.ts';

/** Retire an idea so the need has to be given new work. */
const rejectCandidate = async (candidateId: string): Promise<void> => {
  await transitionCandidate({ candidateId, from: 'CAPTURED', to: 'REJECTED' });
};

const RECORDED_QUESTION =
  'How many bids, tenders, quotes or offers were made in EXPLICIT_PAID_REQUEST, and how many of them were won? ' +
  'State both counts (e.g. "won 14 of 60 bids") and the source.';
const COMPLETION = 'The opening holds a sourced evidence fact that the market-history reader parses as a bid/win record (wins of bids).';

const farmVitality = {
  industry: null,
  mechanism: 'EXPLICIT_PAID_REQUEST' as CashMechanism,
  title:
    "Market: Pennsylvania. The PA Department of Agriculture's Farm Vitality grant gives a farm $15,000 covering 75% of project costs",
  buyingSignal: null,
};

const need = (requestKey: string | null, nextStep = RECORDED_QUESTION) => ({
  requestKey,
  nextStep,
  recommendedPath: nextStep,
  blockedAction: `Calibrate the probability for "${farmVitality.title}" from its market's historical record`,
  completionCondition: COMPLETION,
});

describe('a market-history need is asked about the opening\'s market', () => {
  it('reproduces the recorded failure: the verbatim ask names the mechanism enum and no market', () => {
    const before = acquisitionAsk(need('market-history:opp_1:BID_WIN'), 'RESEARCH');
    expect(before).toContain('in EXPLICIT_PAID_REQUEST');
    expect(before).not.toContain('Pennsylvania');
  });

  it('names the stated market instead, and keeps the completion condition word for word', () => {
    const one = need('market-history:opp_1:BID_WIN');
    const asked = marketHistoryAsk(farmVitality, one);
    expect(asked).not.toBeNull();
    const ask = acquisitionAsk({ ...one, ...asked! }, 'RESEARCH');
    expect(ask).toContain('made in Pennsylvania,');
    expect(ask).not.toContain('EXPLICIT_PAID_REQUEST');
    expect(ask).toContain(`It is settled when: ${COMPLETION}`);
  });

  it('reads the market from each recorded opening\'s "Market:" lead, or from its industry', () => {
    expect(statedMarket({ industry: null, title: 'Market: US residential home improvement (Mechanicsburg, PA). Renewal by Andersen has a live recruitment page', buyingSignal: null }))
      .toBe('US residential home improvement (Mechanicsburg, PA)');
    expect(statedMarket({ industry: null, title: "Market: Pennsylvania (Philadelphia). The School District of Philadelphia's Office", buyingSignal: null }))
      .toBe('Pennsylvania (Philadelphia)');
    expect(statedMarket({ industry: null, title: 'An opening', buyingSignal: "Market: United States. NEH's Collections Stewardship program" }))
      .toBe('United States');
    expect(statedMarket({ industry: 'Agricultural grants', title: 'Market: Pennsylvania. x', buyingSignal: null })).toBe('Agricultural grants');
  });

  it('replaces the "industry / mechanism" label when the opening has an industry', () => {
    const opening = { ...farmVitality, industry: 'Agricultural grants' };
    const asked = marketHistoryAsk(opening, need('market-history:opp_1:TRANSACTIONS', 'How many transactions does Agricultural grants / EXPLICIT_PAID_REQUEST actually make?'));
    expect(asked!.nextStep).toBe(historyQuestion('TRANSACTIONS', 'Agricultural grants'));
    expect(asked!.nextStep).toContain('does Agricultural grants actually make');
    expect(asked!.nextStep).not.toContain('EXPLICIT_PAID_REQUEST');
  });

  it('refuses to launch when the opening states no market', () => {
    const opening = { industry: null, mechanism: 'EXPLICIT_PAID_REQUEST' as CashMechanism, title: 'A paid request', buyingSignal: null };
    expect(marketHistoryAsk(opening, need('market-history:opp_2:BID_WIN'))).toBeNull();
  });

  it('leaves every other need exactly as it was', () => {
    const other = need('question:opp_1:payer', 'Name the person who approves payment in EXPLICIT_PAID_REQUEST.');
    expect(marketHistoryAsk(farmVitality, other)).toEqual({ nextStep: other.nextStep, recommendedPath: other.recommendedPath });
    expect(marketHistoryAsk({ ...farmVitality, title: 'No market' }, need(null))).toEqual({ nextStep: RECORDED_QUESTION, recommendedPath: RECORDED_QUESTION });
  });
});

/*
 * Reviewer finding (repair-string-rewrite-fragile): the ask used to be made by
 * substituting a re-derived "industry / mechanism" label inside stored prose,
 * so any drift in either owner's wording silently stopped the rewrite, and the
 * fallback "this market" was replaced wherever it appeared. The ask is now
 * rebuilt from the need's kind through the producer's own `historyQuestion`.
 */
describe('a market-history ask is rebuilt by the producer, never substituted into prose', () => {
  it('names the stated market even when the stored wording has drifted from the producer', () => {
    const drifted = need('market-history:opp_1:BID_WIN', 'Count the tenders EXPLICIT_PAID_REQUEST put out, and the ones it won.');
    const asked = marketHistoryAsk(farmVitality, drifted)!;
    expect(asked.nextStep).toBe(historyQuestion('BID_WIN', 'Pennsylvania'));
    expect(asked.recommendedPath).toBe(asked.nextStep);
    expect(asked.nextStep).not.toContain('EXPLICIT_PAID_REQUEST');
  });

  it('never rewrites "this market" inside prose it did not produce', () => {
    const stored = need('market-history:opp_1:PRICES', 'What prices were paid in this market? Compare this market with the region.');
    const asked = marketHistoryAsk(farmVitality, stored)!;
    expect(asked.nextStep).toBe(historyQuestion('PRICES', 'Pennsylvania'));
    expect(asked.nextStep).not.toContain('this market');
  });

  it('asks exactly what the producer raises for the same opening', () => {
    for (const kind of ['BID_WIN', 'TRANSACTIONS', 'PRICES'] as const) {
      const asked = marketHistoryAsk(farmVitality, need(`market-history:opp_1:${kind}`))!;
      expect(asked.nextStep).toBe(historyQuestion(kind, 'Pennsylvania'));
    }
  });

  it('leaves a market-history need whose key names no kind as it was', () => {
    const odd = need('market-history:opp_1', 'Something else entirely.');
    expect(marketHistoryAsk(farmVitality, odd)).toEqual({ nextStep: odd.nextStep, recommendedPath: odd.recommendedPath });
  });
});

/*
 * Through the real entry points, against a real database: the need
 * `requestMarketHistory` stores, the idea it captures, and the idea
 * `startNeedWork` launches all name the market the opening states.
 */
describe('a market-history need raised through requestMarketHistory names the stated market', () => {
  let projectId = '';
  let userId = '';

  beforeEach(async () => {
    forgetKnowledge();
    projectId = (await freshProject()).project.id;
    const user = await createUser({
      email: `market-ask-${Math.random().toString(36).slice(2, 10)}@example.test`,
      displayName: 'The owner',
      password: 'correct horse battery staple',
    });
    userId = user.id;
    const activated = await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Maximize additional usable cash over the next few weeks.' });
    expect(activated.ok).toBe(true);
  });

  afterAll(async () => {
    await teardown();
  });

  const open = async (title: string): Promise<CashOpportunity> => {
    const captured = await capture({ projectId, actorRef: userId, ownerUserId: userId, title, mechanism: 'EXPLICIT_PAID_REQUEST', currency: 'USD' });
    if (!captured.ok) throw new Error(captured.reason);
    return (await getOpportunity(captured.value.id))!;
  };

  it('stores a need and an idea about Pennsylvania, never the mechanism enum', async () => {
    const opening = await open(farmVitality.title);
    expect(opening.industry ?? null).toBeNull();
    const history = acquireMarketHistory(await loadCashKnowledge(projectId), opening);
    expect(history.gaps.map((g) => g.kind)).toContain('BID_WIN');

    const sent = await requestMarketHistory({ projectId, actorRef: userId, opportunity: opening, history });
    expect(sent.refused).toEqual([]);
    const needs = (await listNeeds({ projectId })).filter((n) => n.requestKey?.startsWith(`market-history:${opening.id}:`));
    expect(needs.length).toBe(history.gaps.length);
    for (const one of needs) {
      expect(one.nextStep).toContain('Pennsylvania');
      expect(one.nextStep).not.toContain('EXPLICIT_PAID_REQUEST');
      expect(one.recommendedPath).not.toContain('EXPLICIT_PAID_REQUEST');
      const idea = await getCandidate(one.candidateId!);
      expect(idea?.statement).toContain('Pennsylvania');
      expect(idea?.statement).not.toContain('EXPLICIT_PAID_REQUEST');
    }
    const bidWin = needs.find((n) => n.requestKey === `market-history:${opening.id}:BID_WIN`)!;
    expect(bidWin.nextStep).toContain('were made in Pennsylvania,');

    // The launch path asks the same: the idea startNeedWork captures names the market too.
    await rejectCandidate(bidWin.candidateId!);
    const started = await startNeedWork((await getNeed(bidWin.id))!, 'RESEARCH');
    expect(started.kind).toBe('ALLOCATED');
    if (started.kind !== 'ALLOCATED') return;
    const launched = await getCandidate(started.candidateId);
    expect(launched?.statement).toContain('Pennsylvania');
    expect(launched?.statement).not.toContain('EXPLICIT_PAID_REQUEST');
  });

  it('raises nothing, and launches nothing, for an opening that states no market', async () => {
    const opening = await open('A paid request');
    const history = acquireMarketHistory(await loadCashKnowledge(projectId), opening);
    // No gap is raised, but what is missing is still listed: the probability stays uncalibrated.
    expect(history.gaps).toEqual([]);
    expect(history.winRate).toBeNull();
    expect(history.researchNeeds.join(' | ')).toMatch(/bid\/win history/);
    const sent = await requestMarketHistory({ projectId, actorRef: userId, opportunity: opening, history });
    expect(sent.requested).toEqual([]);
    expect((await listNeeds({ projectId })).filter((n) => n.requestKey?.startsWith(`market-history:${opening.id}:`))).toEqual([]);

    // A caller holding gaps read before the fix still raises nothing.
    const stale = { ...history, gaps: [{ kind: 'BID_WIN' as const, question: historyQuestion('BID_WIN', 'this market') }] };
    const again = await requestMarketHistory({ projectId, actorRef: userId, opportunity: opening, history: stale });
    expect(again.requested).toEqual([]);
    expect(again.refused.map((r) => r.kind)).toEqual(['BID_WIN']);
    expect((await listNeeds({ projectId })).filter((n) => n.requestKey?.startsWith(`market-history:${opening.id}:`))).toEqual([]);
  });

  it('withdraws an open need whose opening states no market, instead of refusing it on every tick', async () => {
    const opening = await open('A paid request');
    // A need raised before the fix, about the mechanism code: the recorded failure class.
    const raised = await raiseNeed({
      projectId,
      opportunityId: opening.id,
      actorRef: userId,
      blockedAction: `Calibrate the probability for "${opening.title}" from its market's historical record`,
      whyItMatters: 'A probability computed from a sample nobody measured is a calculation with invented inputs.',
      recommendedPath: RECORDED_QUESTION,
      setupEffort: 'One bounded look at published or recorded sources.',
      nextStep: RECORDED_QUESTION,
      completionCondition: COMPLETION,
      requestKey: `market-history:${opening.id}:BID_WIN`,
    });
    if (!raised.ok) throw new Error(raised.reason);
    const first = await startNeedWork(raised.value, 'RESEARCH');
    expect(first.kind).toBe('REFUSED');
    const after = (await getNeed(raised.value.id))!;
    expect(after.state).toBe('WITHDRAWN');
    expect(after.candidateId ?? null).toBeNull();
    // It leaves the open review, so the next hand-off skips it rather than failing again.
    expect((await listNeeds({ projectId, states: ['OPEN'] })).map((n) => n.id)).not.toContain(raised.value.id);
  });
});
