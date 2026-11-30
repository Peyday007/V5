/**
 * The research system on real Brain services (objectives/programs/research-system): a goal's discoveries go through
 * the funnel (advanced by decision value, rejected with an auditable reason, sampled for a missed-opportunity audit
 * through the reconsideration owner), the glass-ball report answers from the same rows, a missed opportunity becomes
 * a measured research defect the improvement loop can act on, and the plan's marginal allocation sends its uncovered
 * remainder to research. Synthetic rows stand in for the world here; nothing in this test is commercial evidence.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { getCashMode } from '../server/repos/cashMode.ts';
import { createOpportunity } from '../server/repos/cashPortfolio.ts';
import { createWorkstream, getWorkstream, workstreamEventsOfKind } from '../server/repos/register.ts';
import { setTarget } from '../server/services/goals/target.ts';
import { recordDecision } from '../server/repos/cashDecisions.ts';
import { raiseNeed } from '../server/services/cash/needs.ts';
import { getDb } from '../server/db/database.ts';
import { FUNNEL_EVENT, researchReport, runResearchFunnel } from '../server/services/research/researchOperation.ts';
import { researchDefects } from '../server/services/improvement/scoreboard.ts';
import { researchDefectWeaknesses, METRIC_KEYS } from '../server/domain/improvement.ts';
import { allocationReading, allocationSummary } from '../server/services/goals/allocationReading.ts';
import { sendAllocationNeeds } from '../server/services/goals/portfolioNeeds.ts';
import { PLANNING_TOOLS } from '../server/mcp/planningTools.ts';
import type { GoalPortfolio, PlannedOpening } from '../server/services/goals/portfolio.ts';

let projectId = '';
let userId = '';
let cashModeId = '';
let goalId = '';

beforeEach(async () => {
  projectId = (await freshProject()).project.id;
  userId = (await createUser({ email: `research-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
  expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Find fast cash with little capital.' })).ok).toBe(true);
  cashModeId = (await getCashMode(projectId))!.id;
  const g = await createWorkstream({ projectId, title: 'Cash', intent: 'Collect cash.', purpose: 'REVENUE_DIRECT', createdByUserId: userId });
  expect((await setTarget({ goal: (await getWorkstream(g.id))!, metric: 'SETTLED_CASH', amountCents: 500_000, currency: 'USD', projectId, now: new Date(Date.now() - 60_000) })).ok).toBe(true);
  goalId = g.id;
});

async function opening(title: string, mechanism: string, state = 'DISCOVERED', source = 'INDEX_SCREEN'): Promise<string> {
  const o = await createOpportunity({ projectId, cashModeId, ownerUserId: userId, title, mechanism: mechanism as never, currency: 'USD', sourceClaimId: null, source });
  if (state !== 'DISCOVERED') await getDb().run('UPDATE cash_opportunities SET state = ? WHERE id = ?', [state, o.id]);
  return o.id;
}

async function question(opportunityId: string, what: string): Promise<void> {
  const r = await raiseNeed({
    projectId,
    opportunityId,
    actorRef: 'BRAIN',
    blockedAction: `${what} for the opening`,
    whyItMatters: 'test',
    recommendedPath: 'look it up',
    setupEffort: 'One bounded look.',
    nextStep: 'look it up',
    completionCondition: 'recorded',
    blocksState: 'EXECUTING',
    requestKey: `question:${opportunityId}:${what}`,
  } as never);
  expect(r.ok).toBe(true);
}

describe('the research operation on real Brain services', () => {
  it('runs the funnel over a goal’s discoveries, audits a rejection through reconsideration, and reports it all', async () => {
    const ready = await opening('Pallet resale to regional retailers', 'RESALE', 'READY');
    const open = await opening('Freight-capacity brokerage for idle trucks', 'BROKERAGE');
    await question(open, 'Price');
    const novel = await opening('Licensing unused cold-storage hours', 'LICENSING');
    await question(novel, 'Payer');
    const unfit = await opening('Government construction bid', 'CONTRACT');
    await recordDecision({ projectId, opportunityId: unfit, goalId, verdict: 'REJECT', reason: 'CAPITAL_TOO_HIGH', detail: 'needs a $2M bond', reopenCondition: 'a no-capital route is found', changeRef: 'test-1' });

    const reconsidered: string[] = [];
    const result = await runResearchFunnel(goalId, new Date(), { reconsider: async (_p, o, ref) => (reconsidered.push(`${o}|${ref}`), true) });
    expect(result.recorded).toBe(true);
    expect(result.shape!.REJECT).toBe(1);
    expect(result.shape!.ADVANCE).toBeGreaterThanOrEqual(1);
    // The rejected opening is sampled for a missed-opportunity audit and goes to the reconsideration owner.
    expect(result.audited).toContain(unfit);
    expect(reconsidered.some((r) => r.startsWith(`${unfit}|funnel-audit:`))).toBe(true);
    const [event] = await workstreamEventsOfKind(goalId, FUNNEL_EVENT, '1970-01-01T00:00:00.000Z', 1);
    const detail = event!.detail as { advanced: { id: string }[]; rejected: { id: string; why: string }[]; audit: string[] };
    expect(detail.rejected[0]).toMatchObject({ id: unfit });
    expect(detail.rejected[0]!.why).toMatch(/CAPITAL_TOO_HIGH/);
    expect(detail.advanced.map((a) => a.id)).toEqual(expect.arrayContaining([open]));

    const report = await researchReport(goalId);
    expect(report.researching.why.map((w) => w.opportunityId)).toEqual(expect.arrayContaining([open]));
    expect(report.rejected.opportunities.map((r) => r.opportunityId)).toContain(unfit);
    expect(report.mayHaveMissed.auditedThisPass).toContain(unfit);
    expect(report.found.readyForPlanning.map((r) => r.opportunityId)).toContain(ready);
    expect(report.blockers.stoppedOpportunities.find((s) => s.opportunityId === open)!.stoppedBy).toMatch(/open research/);
    // §8: the ready and advanced opportunities carry their structured model, read from their engine cards.
    expect(report.opportunityModels.map((m) => m.opportunityId)).toEqual(expect.arrayContaining([ready, open]));
    expect(report.opportunityModels[0]!.dimensions).toHaveLength(19);
    expect(report.idChain).toMatch(/source.*claim.*discovery.*decision.*investigation.*portfolio.*plan.*outcome/);
    // Unmeasured figures say so; nothing is defaulted.
    expect(report.consumed.medianQueueMinutes.kind).toBe('UNKNOWN');
    expect(report.moreCompute.kind).toBe('UNKNOWN');
    expect(report.progress.knowledge.note).toMatch(/not expressed as a percentage/);

    // A second pass inside the hour is a no-op on the tick, but an explicit run records again (idempotent reads).
    // The audited rejection later turns out valuable: a measured MISSED outcome, grouped by the rule that rejected it.
    await getDb().run('UPDATE cash_opportunities SET state = ? WHERE id = ?', ['READY', unfit]);
    const from = new Date(Date.now() - 86_400_000).toISOString();
    const to = new Date(Date.now() + 60_000).toISOString();
    const defects = await researchDefects(from, to);
    expect(defects.defective).toBe(1);
    expect(defects.causes[0]!.cls).toMatch(/^MISSED:UNFIT CAPITAL_TOO_HIGH/);
    // One occurrence is not a weakness; a recurring mechanism is, and is routed as one repair.
    expect(researchDefectWeaknesses(defects.causes, defects.resolved)).toEqual([]);
    const recurring = researchDefectWeaknesses([{ ...defects.causes[0]!, n: 4, goals: 2 }], 10);
    expect(recurring[0]).toMatchObject({ kind: 'RESEARCH_DEFECT', metric: 'RESEARCH_DEFECT_RATE', scope: 'GENERAL' });
    expect(METRIC_KEYS).toContain('RESEARCH_DEFECT_RATE');
  }, 120_000);

  it('exposes the report as an MCP tool beside the planning report', () => {
    expect(PLANNING_TOOLS.map((t) => t.name)).toEqual(expect.arrayContaining(['brain_planning_report', 'brain_research_report']));
  });
});

const input = (value: number | null, low: number | null = value, high: number | null = value) => ({ value, low, high, provenance: 'SOURCED', source: null, note: '' });
const planned = (id: string, over: Record<string, unknown>): PlannedOpening =>
  ({
    opportunity: { id, title: id },
    repeatable: true,
    price: input(100, 80, 120),
    directCost: input(20, 10, 30),
    capital: input(0),
    hours: input(1),
    daysToCash: input(7),
    volume: input(null, 10, 30),
    ...over,
  }) as unknown as PlannedOpening;

describe('marginal allocation inside the goal plan', () => {
  it('reads plan openings as bounded tranches: established volume counts, unestablished volume is never counted on', () => {
    const r = allocationReading({ openings: [planned('a', {}), planned('b', { price: input(null, null, null) })], remaining: 10_000, daysLeft: 30, capitalCeiling: null, hours: null });
    expect(r.unmodelled).toEqual([{ opportunityId: 'b', title: 'b', missing: ['price'] }]);
    const a = r.result!.allocations.find((x) => x.id === 'a')!;
    // 10 established deals at a pessimistic net of 80 − 30 = 50; the 20 unestablished deals add nothing pessimistically.
    expect(r.result!.best.value.low).toBe(500);
    expect(a.marginal).toEqual([50, 0]);
    expect(a.curve).toBe('DIMINISHING');
    expect(r.result!.remainder).toBe(9_500);
    const summary = allocationSummary(r)!;
    expect(summary['researchRequests']).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'BOUND_NEXT_TRANCHE', subject: 'a' }), expect.objectContaining({ kind: 'NEW_OPPORTUNITY' })]));
  });

  it('sizes an opening by the deals outreach can win, never by the market’s whole volume (production 2026-11-30)', () => {
    // A market of 8,148,606 buyers; the portfolio's demand estimate says outreach wins 3 to 12 deals in the window.
    const huge = planned('gbp', { volume: input(null, 8_148_606, 9_000_000) });
    const unbounded = allocationReading({ openings: [huge], remaining: 10_000, daysLeft: 30, capitalCeiling: null, hours: null });
    expect(unbounded.result!.best.value.low).toBeGreaterThan(1e8);
    const r = allocationReading({ openings: [huge], remaining: 10_000, daysLeft: 30, capitalCeiling: null, hours: null, reachable: new Map([['gbp', { low: 3, high: 12, excluded: null }]]) });
    expect(r.result!.allocations[0]!.units).toBe(3);
    expect(r.result!.best.value.low).toBe(3 * 50);
    expect(r.result!.remainder).toBe(10_000 - 150);
    // An opening the estimate refused is not sized from the market alone.
    const refused = allocationReading({ openings: [huge], remaining: 10_000, daysLeft: 30, capitalCeiling: null, hours: null, reachable: new Map([['gbp', { low: 0, high: 0, excluded: 'capital before proof breaks the limit' }]]) });
    expect(refused.result).toBeNull();
    expect(refused.unmodelled[0]!.missing[0]).toMatch(/not in any combination/);
  });

  it('a goal with no target gets no remainder and no invented number', () => {
    const r = allocationReading({ openings: [planned('a', {})], remaining: null, daysLeft: null, capitalCeiling: null, hours: null });
    expect(r.result!.objective).toBe('MAXIMISE_PESSIMISTIC_VALUE');
    expect(r.result!.remainder).toBeNull();
  });

  it('sends the uncovered remainder and the decisive tranche bound to research, keyed without figures', async () => {
    const summary = allocationSummary(allocationReading({ openings: [planned('a', {})], remaining: 10_000, daysLeft: 30, capitalCeiling: null, hours: null }));
    const calls: Array<{ graphScope: string; subject: string }> = [];
    const out = { sent: 0, created: 0, historyRequested: 0, refused: [] as string[] };
    await sendAllocationNeeds({ allocation: summary } as unknown as GoalPortfolio, 'goal-1', 'project-1', 'BRAIN', (async (i: { graphScope: string; needs: { subject: string }[] }) => {
      calls.push({ graphScope: i.graphScope, subject: i.needs[0]!.subject });
      return [{ subject: i.needs[0]!.subject, sent: true, created: true }];
    }) as never, out);
    expect(calls).toEqual(expect.arrayContaining([
      { graphScope: 'goal:goal-1:opening:a', subject: 'the value of scaling this opening past its established volume' },
      expect.objectContaining({ graphScope: 'goal:goal-1:allocation' }),
    ]));
    expect(calls.every((c) => !/\d{3,}/.test(c.subject))).toBe(true);
    expect(out.sent).toBe(calls.length);
  });
});
