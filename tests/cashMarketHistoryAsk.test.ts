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
import { afterAll, describe, expect, it } from 'vitest';
import { freshProject, teardown } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { capture } from '../server/services/cash/opportunities.ts';
import { getOpportunity, listNeeds } from '../server/repos/cashPortfolio.ts';
import { getCandidate, transitionCandidate } from '../server/repos/russellCandidates.ts';
import { forgetKnowledge, loadCashKnowledge } from '../server/services/quant/knowledge.ts';
import { acquireMarketHistory, requestMarketHistory } from '../server/services/quant/history.ts';
import { acquisitionAsk, marketHistoryAsk, startNeedWork, statedMarket } from '../server/services/cash/operate.ts';
import type { CashMechanism, CashOpportunity } from '../server/domain/types.ts';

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
    expect(asked!.nextStep).toBe('How many transactions does Agricultural grants actually make?');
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
 * The same failure through the real entry points, against a real database.
 *
 * The pure helpers above cannot see what research is actually asked: a
 * market-history need is raised, and its first idea captured, by
 * `requestMarketHistory`, and re-asked by `startNeedWork` once that idea is
 * dead. Both must name the market the opening states — the recorded failure is
 * the mechanism enum reaching the stored need or the research brief.
 */
describe('a market-history need raised for an opening with no industry (real entry points)', () => {
  afterAll(async () => {
    await teardown();
  });

  const openingWithoutIndustry = async (title: string): Promise<{ projectId: string; userId: string; opening: CashOpportunity }> => {
    forgetKnowledge();
    const fixture = await freshProject();
    const projectId = fixture.project.id;
    const user = await createUser({
      email: `market-ask-${Math.random().toString(36).slice(2, 10)}@example.test`,
      displayName: 'The owner',
      password: 'correct horse battery staple',
    });
    const activated = await activate({ projectId, ownerUserId: user.id, actorUserId: user.id, objective: 'Maximize additional usable cash over the next few weeks.' });
    expect(activated.ok).toBe(true);
    const captured = await capture({ projectId, actorRef: user.id, ownerUserId: user.id, title, mechanism: 'EXPLICIT_PAID_REQUEST', currency: 'USD' });
    if (!captured.ok) throw new Error(captured.reason);
    const opening = (await getOpportunity(captured.value.id))!;
    expect(opening.industry ?? null).toBeNull();
    return { projectId, userId: user.id, opening };
  };

  it('requestMarketHistory stores needs and research ideas that name Pennsylvania, never the mechanism enum', async () => {
    const { projectId, userId, opening } = await openingWithoutIndustry(farmVitality.title);
    const history = acquireMarketHistory(await loadCashKnowledge(projectId), opening);
    expect(history.gaps.map((g) => g.kind)).toContain('BID_WIN');

    const sent = await requestMarketHistory({ projectId, actorRef: userId, opportunity: opening, history });
    expect(sent.refused).toEqual([]);
    expect(sent.requested.length).toBeGreaterThan(0);

    for (const one of sent.requested) {
      expect(one.question).toContain('Pennsylvania');
      expect(one.question).not.toContain('EXPLICIT_PAID_REQUEST');
      expect(one.candidateId).toBeTruthy();
      const candidate = await getCandidate(one.candidateId!);
      expect(candidate?.statement).toContain('Pennsylvania');
      expect(candidate?.statement).not.toContain('EXPLICIT_PAID_REQUEST');
    }
    const needs = (await listNeeds({ projectId })).filter((n) => n.requestKey?.startsWith(`market-history:${opening.id}:`));
    expect(needs).toHaveLength(sent.requested.length);
    for (const one of needs) {
      expect(one.nextStep).toContain('Pennsylvania');
      expect(one.recommendedPath).toContain('Pennsylvania');
      expect(`${one.nextStep} ${one.recommendedPath}`).not.toContain('EXPLICIT_PAID_REQUEST');
    }
  });

  it('startNeedWork re-asks a need whose idea died about Pennsylvania, never the mechanism enum', async () => {
    const { projectId, userId, opening } = await openingWithoutIndustry(farmVitality.title);
    const history = acquireMarketHistory(await loadCashKnowledge(projectId), opening);
    const sent = await requestMarketHistory({ projectId, actorRef: userId, opportunity: opening, history });
    const bidWin = sent.requested.find((one) => one.kind === 'BID_WIN');
    expect(bidWin?.candidateId).toBeTruthy();
    expect(await transitionCandidate({ candidateId: bidWin!.candidateId!, from: 'CAPTURED', to: 'REJECTED' })).toBe(true);

    const need = (await listNeeds({ projectId, states: ['OPEN'] })).find((n) => n.id === bidWin!.needId)!;
    const started = await startNeedWork(need, 'RESEARCH');
    expect(started.kind).toBe('ALLOCATED');
    if (started.kind !== 'ALLOCATED') return;
    expect(started.reused).toBe(false);
    const candidate = await getCandidate(started.candidateId);
    expect(candidate?.statement).toContain('Pennsylvania');
    expect(candidate?.statement).not.toContain('EXPLICIT_PAID_REQUEST');
    expect(candidate?.statement).toContain(`It is settled when: ${need.completionCondition}`);
  });
});
