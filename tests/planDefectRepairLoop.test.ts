/**
 * GB1 is an iterative planning mechanism, not a collection of accepted plans
 * (owner, 2026-12-05): Brain's own loop constructs a plan, finds what is
 * wrong with it, repairs it and evaluates it again until it is structurally
 * sound. Production read 90–100% reach on every variant, so §99's search
 * "improved nothing" in round 1 and stopped, while the investment committee's
 * defects (§117) — one payer counted as a market, money after the window, a
 * non-purchase counted as a price — only took the acceptance away.
 *
 * Here, on three goals of different industries and mechanisms (a B2B
 * maintenance retainer, a digital marketplace product, a local subcontracted
 * consumer service):
 *   - a variant with fewer committee critical defects beats one with higher reach;
 *   - the greedy loop iterates past round 1 while defects fall, and stops when they do not;
 *   - the exploration seeds repairs from the committee's failing legs when the plan is not defensible;
 *   - a committee defect reaches the route-repair prompt;
 *   - each reading's defects are recorded as found, fixed and introduced against the one before.
 */
import { describe, expect, it } from 'vitest';
import type { ModelInput, ModelledOpportunity } from '../server/services/cash/goalScenario.ts';
import { evaluateGoalPortfolio, type PlannedOpening } from '../server/services/goals/portfolio.ts';
import { COMMITTEE_REVIEWS_PER_PASS, REPAIR_DROP, reconstructPlan, type StrategyState, type VariantReading } from '../server/services/goals/reconstruction.ts';
import { defectOrder, exploreDirections, type ExploreContext } from '../server/services/goals/reasoning/directions.ts';
import { defectIteration, defectIterationLine, historyDefectsOf, readingDefectKeys, storedDefectKeys, variantDefectsScorer, type CommitteeInput } from '../server/services/goals/committee.ts';
import type { PathFact, TransactionPathway } from '../server/services/goals/pathways.ts';
import { committeeFindingsOf, committeeSection, replacementPrompt, routePrompt, type RouteContext } from '../server/services/goals/routeProposal.ts';

const fixed = (v: number): ModelInput => ({ value: v, low: v, high: v, provenance: 'EVIDENCE', source: null, note: '' });
const opening = (id: string, index: number, over: Partial<ModelledOpportunity>): ModelledOpportunity => ({
  opportunity: { id, title: id } as ModelledOpportunity['opportunity'],
  index,
  tier: 'QUALIFIED',
  repeatable: true,
  price: fixed(400),
  capital: fixed(0),
  hours: fixed(0.5),
  daysToCash: fixed(4),
  close: fixed(0.4),
  respond: fixed(0.05),
  directCost: fixed(0),
  volume: fixed(400),
  agreed: false,
  agreedValue: 0,
  agreedDeals: 0,
  fulfilledBy: null,
  competitiveAward: false,
  ...over,
});
const fact = (value: number | string | null, status: PathFact['status'] = 'PROVEN', basis = 'on the card', low: number | null = typeof value === 'number' ? value : null, high: number | null = low): PathFact => ({ value, low, high, status, basis });
/** A leg whose every link is proven: the committee passes it. */
const pathway = (id: string, title: string, buyer: string, price: number, over: Partial<TransactionPathway> = {}): TransactionPathway =>
  ({
    opportunityId: id,
    title,
    origin: 'FOUND',
    buyer: fact(buyer),
    channel: fact('Direct email to the published list'),
    offer: fact(title),
    fulfiller: fact('A named subcontractor at a quoted rate'),
    revenuePerDeal: fact(price, 'PROVEN', `${buyer} pay ${price} for ${title.toLowerCase()} (published price list)`),
    fulfilmentCost: fact(Math.round(price * 0.3)),
    acquisitionCost: fact(0),
    volume: fact(400, 'PROVEN', '400 buyers on the published register'),
    daysToCash: fact(4),
    capital: fact(0),
    gaps: [],
    contribution: { p10: 0, p50: price, p90: price * 2 },
    permissionsMissing: [],
    ...over,
  }) as unknown as TransactionPathway;

interface Goal {
  name: string;
  limits: { remaining: number; daysLeft: number; capitalCeiling: number; beforeProof: number; perWeek: number; resources: string; worlds: number; seed: number };
  openings: ModelledOpportunity[];
  pathways: TransactionPathway[];
  /** The openings the committee fails critically, by id. */
  defective: string[];
  /** Whether §99's reach-only search, left alone, concludes with a defective leg still in the plan. */
  reachAloneKeepsDefect: boolean;
}

/** Three goals: different industries, buyers and ways of being paid. */
const GOALS: Goal[] = [
  {
    name: 'B2B HVAC maintenance retainers',
    limits: { remaining: 6000, daysLeft: 30, capitalCeiling: 2000, beforeProof: 500, perWeek: 600, resources: '200 emails a day', worlds: 300, seed: 5 },
    openings: [opening('hvac_city', 1, { price: fixed(3000), volume: fixed(4) }), opening('hvac_smb', 2, { price: fixed(450), volume: fixed(30) })],
    pathways: [
      // One municipality counted as a market of twelve contracts: one payer repeating (MARKET_EXPERT and OWNER_PROXY, critical).
      pathway('hvac_city', 'HVAC maintenance contract for the city', 'City of Columbus', 3000, { gaps: ['ONE_PAYER_REPEATS'], volume: fact(12, 'ESTIMATED', 'the city has twelve buildings') } as Partial<TransactionPathway>),
      pathway('hvac_smb', 'Quarterly HVAC maintenance for small offices', 'Small office managers', 450),
    ],
    defective: ['hvac_city'],
    reachAloneKeepsDefect: true,
  },
  {
    name: 'Digital spreadsheet templates on a marketplace',
    limits: { remaining: 3000, daysLeft: 21, capitalCeiling: 1500, beforeProof: 300, perWeek: 450, resources: '150 emails a day', worlds: 300, seed: 9 },
    openings: [
      opening('tpl_bounty', 1, { price: fixed(2500), volume: fixed(2) }),
      opening('tpl_wholesale', 2, { price: fixed(900), volume: fixed(5) }),
      opening('tpl_shop', 3, { price: fixed(59), volume: fixed(2000) }),
    ],
    pathways: [
      // A prize counted as a repeating sale: one payer that does not buy again (critical).
      pathway('tpl_bounty', 'Template challenge prize', 'Acme Corporation', 2500, { gaps: ['ONE_PAYER_REPEATS'] } as Partial<TransactionPathway>),
      // A wholesale buyer who pays on 60-day terms, past the 21 days left (OPERATOR, critical).
      pathway('tpl_wholesale', 'Template bundle for office-supply wholesalers', 'Office-supply wholesalers', 900, { daysToCash: fact(60, 'PROVEN', 'net-60 invoice terms') }),
      pathway('tpl_shop', 'Budget spreadsheet template', 'Marketplace shoppers', 39, { volume: fact(2000, 'PROVEN', '2,000 buyers a month on the marketplace category') }),
    ],
    defective: ['tpl_bounty', 'tpl_wholesale'],
    reachAloneKeepsDefect: true,
  },
  {
    name: 'Local van moves through a hired helper',
    limits: { remaining: 2500, daysLeft: 14, capitalCeiling: 1000, beforeProof: 300, perWeek: 400, resources: '100 contacts a day', worlds: 300, seed: 13 },
    openings: [opening('van_fleet', 1, { price: fixed(1800), volume: fixed(3) }), opening('van_household', 2, { price: fixed(150), volume: fixed(600), respond: fixed(0.1) })],
    pathways: [
      // A relocation firm that settles quarterly: 90 days, past the 14 left (critical).
      pathway('van_fleet', 'Overflow moves for a relocation firm', 'Regional relocation firms', 1800, { daysToCash: fact(90, 'PROVEN', 'pays its subcontractors quarterly') }),
      pathway('van_household', 'Small household moves with a hired helper', 'Columbus households moving a few items', 150, { fulfilmentCost: fact(60) }),
    ],
    defective: ['van_fleet'],
    reachAloneKeepsDefect: false,
  },
];

const evidenceOf = (g: Goal): Omit<CommitteeInput['evidence'], 'legs'> => ({ goalId: `wst_${g.name.slice(0, 6)}`, objective: g.name, remaining: g.limits.remaining, daysLeft: g.limits.daysLeft, capitalCeiling: g.limits.capitalCeiling, currency: 'USD' });

async function reconstruct(g: Goal, scored: boolean) {
  const baseline = evaluateGoalPortfolio({ ...g.limits, openings: g.openings });
  const defectsOf = scored ? variantDefectsScorer({ evidence: evidenceOf(g), pathways: g.pathways, demand: baseline.demand }) : undefined;
  const t0 = performance.now();
  const r = await reconstructPlan({ openings: g.openings, portfolio: g.limits, baseline, required: 0.9, explore: null, ...(defectsOf ? { defectsOf } : {}) });
  return { r, ms: performance.now() - t0, baseline };
}

describe.each(GOALS)('the search repairs committee defects before it raises reach: $name', (g) => {
  it('the plan as held reaches its requirement and still carries critical committee defects in the legs it counts', async () => {
    const { r } = await reconstruct(g, true);
    expect(r.baseline.reach).toBeGreaterThanOrEqual(0.9);
    expect(r.baseline.defects!.critical).toBeGreaterThan(0);
    for (const id of g.defective) expect(r.baseline.defects!.failing).toContain(id);
  });

  it('without the committee the search keeps the defective legs; with it, the loop repairs while defects fall and stops when they do not', async () => {
    const before = await reconstruct(g, false);
    const { r, ms } = await reconstruct(g, true);
    // Read by the same committee, the plan the reach-only search concluded with is never sounder than the repaired one;
    // where reach alone could not tell them apart it kept a defective leg.
    const scoreBefore = variantDefectsScorer({ evidence: evidenceOf(g), pathways: g.pathways, demand: before.baseline.demand })(before.r.best)!;
    expect(scoreBefore.critical).toBeGreaterThanOrEqual(r.best.defects!.critical);
    if (g.reachAloneKeepsDefect) {
      expect(g.defective.some((id) => (before.r.best.memberIds ?? []).some((m) => m.split('~')[0] === id))).toBe(true);
      expect(scoreBefore.critical).toBeGreaterThan(r.best.defects!.critical);
    }

    const keptReadings = r.rounds.map((x) => x.tried.find((t) => t.key === x.kept)).filter((t): t is VariantReading => !!t);
    expect(keptReadings.length).toBeGreaterThan(0);
    // Every round that kept a move kept one with fewer critical defects than the plan it started from.
    let previous = r.baseline.defects!.critical;
    for (const k of keptReadings) {
      expect(k.defects!.critical).toBeLessThan(previous);
      previous = k.defects!.critical;
    }
    // A defective leg is left out by a repair move, and nothing it tried is sounder than what it concluded with: it stopped when defects stopped falling.
    // A repair of every defective leg is offered to the loop; whichever move removed the defect, the engine judged it.
    for (const id of g.defective) expect(r.rounds[0]!.tried.some((t) => t.changes.some((c) => c.op === `${REPAIR_DROP}${id}`))).toBe(true);
    expect(r.best.defects!.critical).toBeLessThan(r.baseline.defects!.critical);
    expect(r.best.defects!.failing).toEqual([]);
    for (const id of g.defective) expect((r.best.memberIds ?? []).map((m) => m.split('~')[0])).not.toContain(id);
    for (const t of r.rounds.flatMap((x) => x.tried)) if (t.defects && t.reach > 0) expect(t.defects.critical).toBeGreaterThanOrEqual(r.best.defects!.critical);
    expect(r.best.reach).toBeGreaterThan(0);
    // The committee is bounded: a capped number of reviews per pass, each memoised by member set.
    expect(r.committeeReviews).toBeGreaterThan(0);
    expect(r.committeeReviews).toBeLessThanOrEqual(COMMITTEE_REVIEWS_PER_PASS);
    expect(ms).toBeLessThan(30_000);
  });

  it('a variant with fewer critical defects beats one with higher reach, and the plan concluded with is the sounder one', async () => {
    const { r } = await reconstruct(g, true);
    const tried = r.rounds.flatMap((x) => x.tried);
    // Variants the loop read that reached at least as far as the repaired plan while keeping a critically defective leg.
    const higher = tried.filter((v) => v.feasible && v.reach >= r.best.reach && (v.defects?.critical ?? 0) > r.best.defects!.critical);
    expect(higher.length).toBeGreaterThan(0);
    for (const v of higher) expect(defectOrder(r.best, v)).toBeLessThan(0);
  });
});

describe('the greedy loop runs past round 1 while defects fall (two defective legs)', () => {
  it('drops a defect a round, then finds nothing sounder and stops', async () => {
    const g = GOALS[1]!;
    const { r } = await reconstruct(g, true);
    expect(r.rounds.length).toBeGreaterThanOrEqual(3);
    const critical = r.rounds.map((x) => x.tried.find((t) => t.key === x.kept)?.defects?.critical ?? null);
    expect(critical[0]).not.toBeNull();
    expect(critical[1]).not.toBeNull();
    expect(critical[0]!).toBeLessThan(r.baseline.defects!.critical);
    expect(critical[1]!).toBeLessThan(critical[0]!);
    expect(r.rounds.at(-1)!.kept).toBeNull();
    expect(r.best.defects!.critical).toBe(0);
    expect(r.best.changes.some((c) => c.op?.startsWith(REPAIR_DROP))).toBe(true);
  });
});

describe('the defect order itself', () => {
  const v = (reach: number, critical: number, evidenced: number): VariantReading => ({ key: `${reach}/${critical}/${evidenced}`, changes: [], reach, settledP10: 0, settledP50: 0, settledP90: 0, basis: 'COVERAGE', committed: 0, feasible: true, why: null, members: [], defects: { critical, defects: critical, evidenced, failing: [] } });
  it('reads fewer critical defects first, then more evidenced money, and is silent where either side was not reviewed', () => {
    expect(defectOrder(v(0.4, 0, 100), v(1, 2, 9000))).toBeLessThan(0);
    expect(defectOrder(v(1, 2, 9000), v(0.4, 0, 100))).toBeGreaterThan(0);
    expect(defectOrder(v(0.5, 1, 4000), v(1, 1, 600))).toBeLessThan(0);
    expect(defectOrder(v(0.5, 1, 600.5), v(1, 1, 600))).toBe(0);
    expect(defectOrder({ defects: undefined }, v(1, 3, 0))).toBe(0);
    // A variant that reaches the target in no world is no plan: it does not win on having shed its defects.
    expect(defectOrder(v(0, 0, 100), v(1, 2, 9000))).toBe(0);
  });
});

describe('the exploration repairs a plan the committee fails, even when its reach leaves no gap', () => {
  const g = GOALS[1]!;
  const openings = g.openings as PlannedOpening[];
  const base: StrategyState = { openings, committed: 0, changes: [] };
  const baseline = evaluateGoalPortfolio({ ...g.limits, openings: g.openings });
  const score = variantDefectsScorer({ evidence: evidenceOf(g), pathways: g.pathways, demand: baseline.demand });
  const read = async (state: StrategyState): Promise<VariantReading> => {
    const p = evaluateGoalPortfolio({ ...g.limits, openings: state.openings, worlds: 200, causal: false });
    const b = p.best;
    const r: VariantReading = { key: state.changes.map((c) => c.label).join('|') || 'as planned', changes: state.changes, reach: b?.reach ?? 0, settledP10: b?.settledP10 ?? 0, settledP50: b?.settledP50 ?? 0, settledP90: b?.settledP90 ?? 0, basis: p.basis, committed: state.committed, feasible: !!b, why: null, members: b?.members.map((m) => m.title) ?? [], memberIds: b?.members.map((m) => m.opportunityId) ?? [] };
    const d = r.feasible ? score(r) : null;
    return d ? { ...r, defects: d } : r;
  };
  const ctx = async (): Promise<ExploreContext> => {
    const held = await read(base);
    return { base, greedy: base, greedyReading: held, baselineReading: held, operators: [], operatorsFor: () => [], evaluate: (s) => read(s), required: 0.9, remaining: g.limits.remaining, daysLeft: g.limits.daysLeft, binding: [], structural: false, threads: 1, maxMs: 30_000 };
  };

  it('seeds directions from the failing legs instead of returning empty, and a repair wins over the defective plan', async () => {
    const c = await ctx();
    expect(c.greedyReading.reach).toBeGreaterThanOrEqual(0.9);
    expect(c.greedyReading.defects!.critical).toBeGreaterThan(0);
    const x = await exploreDirections(c);
    expect(x.directions).toBeGreaterThan(0);
    expect(x.all.some((r) => r.direction.stance === 'REPAIR')).toBe(true);
    expect(x.winner).not.toBeNull();
    expect(defectOrder(x.winner!.reading, c.greedyReading)).toBeLessThan(0);
  });

  it('a plan the committee passes and that reaches its requirement still explores nothing', async () => {
    const sound = { ...(await ctx()) };
    sound.greedyReading = { ...sound.greedyReading, defects: { critical: 0, defects: 0, evidenced: 3000, failing: [] } };
    const x = await exploreDirections(sound);
    expect(x.budget).toBe(0);
    expect(x.directions).toBe(0);
  });
});

describe('a committee defect reaches route construction and the repair a dropped route is asked for', () => {
  const forecast = JSON.stringify({
    committee: {
      roles: [
        { role: 'MARKET_EXPERT', defects: [{ opportunityId: 'cop_city', fact: 'volume', critical: true, claim: 'modelled at 12 deals', why: '"City of Columbus" is one organisation, and nothing shows it buys more than once' }] },
        { role: 'OPERATOR', defects: [{ opportunityId: 'cop_city', fact: 'channel', critical: false, claim: 'reaches the buyers', why: 'no way to reach the buyers is established' }] },
        { role: 'QUANT', defects: [{ opportunityId: null, fact: 'reach', critical: true, claim: 'a 96% reach', why: 'the legs bring at most $150 of the $10,000' }] },
      ],
    },
  });
  const findings = committeeFindingsOf(forecast, new Map([['cop_city', 'HVAC maintenance contract for the city']]));
  const ctx: RouteContext = { objective: 'Raise $10,000 from HVAC maintenance in 30 days.', currency: 'USD', remaining: 10_000, daysLeft: 30, capitalLimit: 500, hoursLimit: null, resources: null, industry: null, recurring: false, exclusions: [], delivers: [], held: [], refuted: [], committee: findings };

  it('groups the held reading\'s defects by the route they name, the plan\'s own last', () => {
    expect(findings[0]).toMatchObject({ title: 'HVAC maintenance contract for the city' });
    expect(findings[0]!.defects.join(' ')).toMatch(/MARKET_EXPERT \(critical\): "City of Columbus" is one organisation/);
    expect(findings[0]!.defects.join(' ')).toMatch(/OPERATOR: no way to reach the buyers/);
    expect(findings.at(-1)).toMatchObject({ title: null });
    expect(committeeSection({ committee: findings })).toMatch(/FAILED THE INVESTMENT COMMITTEE[\s\S]*the plan as a whole: QUANT \(critical\): the legs bring at most \$150/);
  });

  it('shows them to the proposer beside the refuted routes', () => {
    expect(routePrompt(ctx)).toMatch(/FAILED THE INVESTMENT COMMITTEE[^\n]*\n- HVAC maintenance contract for the city: MARKET_EXPERT \(critical\)/);
  });

  it('asks for a dropped route to be repaired first, naming its failed rules and the committee\'s finding on it', () => {
    const prompt = replacementPrompt(ctx, 3, [], [{ title: 'HVAC maintenance contract for the city', why: 'the critique dropped it (fails MARKET, CHANNEL): one buyer', rule: 'CRITIQUE' }]);
    expect(prompt).toMatch(/- HVAC maintenance contract for the city: the critique dropped it \(fails MARKET, CHANNEL\): one buyer — the investment committee: MARKET_EXPERT \(critical\): "City of Columbus" is one organisation/);
    expect(prompt).toMatch(/REPAIR FIRST[^\n]*"repairs": "<its title exactly>"/);
    expect(prompt.indexOf('REPAIR FIRST')).toBeGreaterThan(prompt.indexOf('FAILED REVIEW'));
  });
});

describe('each reading records its defects found, fixed and introduced against the one before', () => {
  const committee = (defects: Array<{ role: string; opportunityId: string | null; fact: string; critical: boolean }>) => ({
    roles: [...new Set(defects.map((d) => d.role))].map((role) => ({ role, defects: defects.filter((d) => d.role === role).map((d) => ({ opportunityId: d.opportunityId, fact: d.fact, critical: d.critical })) })),
  });

  it('diffs two readings by defect key, and the stored record is read back for the third', () => {
    const first = readingDefectKeys(
      committee([
        { role: 'QUANT', opportunityId: null, fact: 'reach', critical: true },
        { role: 'MARKET_EXPERT', opportunityId: 'hvac_city', fact: 'volume', critical: true },
        { role: 'OPERATOR', opportunityId: 'hvac_city', fact: 'channel', critical: false },
      ]),
      [{ rule: 'COST_SOURCE' }],
    );
    const one = defectIteration(first, null);
    expect(one).toMatchObject({ found: 4, fixed: 0, introduced: 0, critical: 2, previous: null });

    const second = readingDefectKeys(
      committee([
        { role: 'QUANT', opportunityId: null, fact: 'reach', critical: true },
        { role: 'OPERATOR', opportunityId: 'hvac_smb', fact: 'payment', critical: false },
      ]),
      [],
    );
    const stored = JSON.stringify({ defects: one });
    const two = defectIteration(second, { keys: storedDefectKeys(stored)!, readingId: 'gpr_1' });
    expect(two).toMatchObject({ found: 2, fixed: 3, introduced: 1, critical: 1, previous: 'gpr_1' });
    expect(two.fixedKeys).toEqual(['committee:MARKET_EXPERT:hvac_city:volume!', 'committee:OPERATOR:hvac_city:channel', 'integrity:COST_SOURCE']);
    expect(two.introducedKeys).toEqual(['committee:OPERATOR:hvac_smb:payment']);
    expect(defectIterationLine(two)).toBe('defects found=2 (critical 1) fixed=3 introduced=1 vs gpr_1');
    expect(historyDefectsOf(JSON.stringify({ defects: two }))).toBe(' defects found=2 (critical 1) fixed=3 introduced=1 vs gpr_1');
    expect(historyDefectsOf(JSON.stringify({ verdict: 'x' }))).toBeNull();
  });

  it('reads a row written before the record from its stored committee', () => {
    const old = JSON.stringify({ committee: { roles: [{ role: 'SKEPTIC', defects: [{ opportunityId: 'tpl_bounty', fact: 'price', critical: true }] }] } });
    expect(storedDefectKeys(old)).toEqual(['committee:SKEPTIC:tpl_bounty:price!']);
    expect(storedDefectKeys(null)).toBeNull();
  });
});
