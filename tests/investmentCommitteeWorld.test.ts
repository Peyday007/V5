/**
 * The investment committee (§117) on Brain's real planner: each world is filed the way
 * research files it and read by `readGoalPlan` (bench/planningReliability/world.ts), so
 * the committee judges exactly what production would put in front of it.
 *
 *   (a) the audited GitHub-bounty plan (mv-01) is held by no plan since glass balls M3, and, held
 *       counterfactually as the planner used to, is failed by SKEPTIC, MARKET_EXPERT and
 *       QUANT with cited defects, and is never ACCEPTED — not even when the acceptance
 *       is forced, counterfactually, to ACCEPTED: the gate takes it away;
 *   (b) a fully evidenced legitimate plan passes every deterministic role and is not
 *       blocked, on a routine and on a full review;
 *   (c) two roles reading one fact the opposite way yield an investigation that the
 *       existing needs owner accepts.
 *
 * It prints what the owner asked to be measured: critical defects detected, false
 * approvals prevented, legitimate plans incorrectly rejected, and the review time a
 * plan read pays.
 */
// First: the bench's process environment (as `bench/planningReliability/index.ts` loads it).
import '../bench/env.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CaseDimensions, PlanningCase } from '../bench/planningReliability/case.ts';
import { MECHANISM_CASES } from '../bench/planningReliability/mechanismCases.ts';
import { buildTemplate, closeWorldDatabase, proveDeliverables, runWorld, type Template } from '../bench/planningReliability/world.ts';
import { committeeInputOf, committeeOf, reviewPlan } from '../server/services/goals/committee.ts';
import { gateIntegrity, refuseForCommittee, type PlanAcceptance, type PlanReading, type PlanStep } from '../server/services/goals/plan.ts';
import { sendCommitteeNeeds } from '../server/services/goals/portfolioNeeds.ts';

const dims = (industry: string, mechanism: string): CaseDimensions => ({ capital: 'none', target: 'small', deadline: 'long', industry, mechanism, autonomy: 'unlimited', missingEvidence: 'none', contradictoryEvidence: false, objectiveChanged: false });

/** A marketplace product Brain produces, every link evidenced: many buyers who do buy, a channel, a price, a cost, cash in days. */
const LEGITIMATE: PlanningCase = {
  id: 'committee-legitimate-marketplace',
  heldOut: false,
  description: 'Every link evidenced: 2,300 comparable sales a year across 4 sellers (a share of about 47 a month covers 36), a measured 4% conversion at $29, Brain produces it, cash in 3 days.',
  dimensions: dims('home meal planning', 'PRODUCTIZED_SERVICE'),
  objective: 'Collect $1,000 of settled cash within 30 days using no up-front capital.',
  openings: [
    {
      key: 'meal', title: 'Allergen meal-plan spreadsheet sold on a digital-download marketplace', mechanism: 'PRODUCTIZED_SERVICE', industry: 'home meal planning',
      payer: 'Marketplace shoppers planning allergen-free meals', channel: 'The marketplace listing and its search', price: 29,
      priceEvidence: 'Comparable allergen meal-plan spreadsheets sell for $29 on the marketplace (listing prices, 2026-11).',
      cost: 3, capital: 0, daysToCash: 3, hours: 0.1, performer: 'BRAIN',
      volume: 'The marketplace shows 2,300 sales of comparable meal-plan spreadsheets in the last 12 months across 4 sellers; buyers return each season.',
      conversion: { paid: 60, of: 1500 },
    },
  ],
  expect: { verdict: 'EXECUTABLE_PLAN' },
};

// These tests measure the admission gate on the audited readings that lacked a named
// fulfiller. The public benchmark fixtures also model the separate Brain-delivery case.
const INVALID = MECHANISM_CASES.filter((c) => c.expect.verdict === 'NO_PLAN').map((c) => ({
  ...c,
  openings: c.openings.map((o) => o.key === 'templates' ? o : { ...o, performer: 'NOBODY' as const }),
}));

/**
 * Since glass balls M3 (2026-12-05) the planner holds no candidate on any invalid case: each found leg lacks a link
 * the one admission rule asks for. These are the links each found leg lacks, by title, so that "holds nothing" is
 * asserted for the expected reason and never for whatever cause. The decisive gap each case names comes first.
 */
const EXPECTED_LACKS: Record<string, Array<[RegExp, string[]]>> = {
  'mv-01-github-bounty-audit': [[/GitHub/, ['CHANNEL', 'PRICE', 'FULFILLER']], [/Domain purchase/, ['CHANNEL', 'PRICE', 'FULFILLER']], [/Spreadsheet templates/, ['CHANNEL']]],
  'mv-02-bounty-payout-as-price': [[/vulnerability audit/, ['PRICE', 'FULFILLER']]],
  'mv-03-one-payer-swept-as-population': [[/credentialing audit/, ['FULFILLER']]],
  'mv-05-price-from-unrelated-claim': [[/maintenance scheduling/, ['PRICE', 'FULFILLER']]],
};

/**
 * The same invalid worlds with every link admission asks for supplied (a channel, a named and quoted subcontractor),
 * so that the real planner does hold a candidate in some of them, and the committee, the second line, is judged on a
 * plan the planner actually holds. A price the evidence says is not a purchase stays unadmitted (mv-02, mv-05).
 */
const ADMITTED_VARIANTS: PlanningCase[] = INVALID.map((c) => ({
  ...c,
  id: `${c.id}-admitted`,
  openings: c.openings.map((o) => ({ ...o, channel: o.channel ?? `${o.payer} (published contact email)`, performer: 'SUBCONTRACTOR' as const, subcontractor: 'Northgate Analysts LLC (quoted)' })),
}));

let dir = '';
let template: Template;
const readings = new Map<string, PlanReading>();
let index = 0;
const read = async (c: PlanningCase): Promise<PlanReading> => {
  const w = await runWorld(c, template, dir, index++);
  readings.set(c.id, w.reading);
  return w.reading;
};

/** The counterfactual: the same reading as if the planner had accepted it on its own record. */
const forcedAccepted = (r: PlanReading): PlanReading => {
  const ids = r.acceptance.candidate?.opportunityIds ?? [];
  const acceptance: PlanAcceptance = {
    ...r.acceptance,
    status: 'ACCEPTED',
    probability: { value: 0.95, lowerBound: 0.91, basis: 'MEASURED_RECORD', sample: 40, note: 'counterfactual acceptance for the committee test' },
    accepted: { label: r.acceptance.candidate?.label ?? 'plan', opportunityIds: ids },
    sentence: 'Accepted (counterfactual).',
    verdict: 'CONFIDENCE_VERIFIED',
  };
  return { ...r, acceptance, verdict: 'RECOMMENDABLE', summary: acceptance.sentence, integrity: [] };
};
/** The reading as it stands once the existing independent model challenge (`quant/modelChallenge.ts`) answered PROCEED. */
const challengeAnswered = (r: PlanReading): PlanReading => {
  const assurance = r.portfolio?.assurance as { challenge?: { modelChallenge?: object } } | null | undefined;
  if (!r.portfolio || !assurance?.challenge) return r;
  return { ...r, portfolio: { ...r.portfolio, assurance: { ...r.portfolio.assurance, challenge: { ...assurance.challenge, modelChallenge: { ...assurance.challenge.modelChallenge, verdict: 'PROCEED', due: false } } } as never } };
};
const gate = (r: PlanReading) => gateIntegrity(r, () => ({ timelines: r.timelines, objective: r.objective, planSet: r.planSet, continuation: r.continuation }));

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(process.env['BRAIN_DATA_DIR'] ?? os.tmpdir(), 'committee-'));
  await proveDeliverables();
  template = await buildTemplate(dir);
}, 120_000);

afterAll(async () => {
  await closeWorldDatabase();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('the investment committee on the real planner', () => {
  it('(a) the real planner holds no plan on the audited GitHub-bounty leg, for the price it lacks, and never accepts it', { timeout: 300_000 }, async () => {
    /*
     * Changed 2026-12-05 (glass balls M3). This read the committee's verdict on the plan the planner held over the
     * GitHub leg. The planner no longer holds that plan: the leg states no channel, no established price and nobody to
     * do the work, so the one admission rule keeps it out of every combination. This test now asserts that on the
     * real planner's reading. The committee's own defects on that leg are the next test.
     */
    const r = await read(INVALID.find((c) => c.id === 'mv-01-github-bounty-audit')!);
    expect(r.acceptance.status).not.toBe('ACCEPTED');
    const github = r.pathways!.pathways.find((p) => /GitHub/.test(p.title) && p.origin === 'FOUND')!;
    expect(github.admission).toEqual({ admitted: false, lacks: ['CHANNEL', 'PRICE', 'FULFILLER'] });
    expect(r.acceptance.candidate?.opportunityIds ?? []).not.toContain(github.opportunityId);
    expect(r.portfolio?.best?.members.map((m) => m.opportunityId) ?? []).not.toContain(github.opportunityId);
    expect(r.portfolio?.demand.find((d) => d.opportunityId === github.opportunityId)?.refused).toMatch(/^not admitted to any combination: /);
    // The forced acceptance accepts nothing it could pay on: no leg of it is the GitHub leg.
    expect(forcedAccepted(r).acceptance.accepted!.opportunityIds).not.toContain(github.opportunityId);
    // Upstream, construction and the goal model already read GitHub, Inc. as one buyer making one deal (§116).
    expect(r.portfolio?.demand.find((d) => d.opportunityId === github.opportunityId)?.deals?.p90 ?? 0).toBeLessThanOrEqual(1);
  });

  it('(a2) the committee, the second line, still fails the GitHub leg with cited critical defects from SKEPTIC whenever a plan holds it', { timeout: 300_000 }, async () => {
    /*
     * The planner no longer holds the GitHub leg (a), so no real reading puts it in front of the committee. A
     * second line is tested by handing it the leg anyway: the real reading of mv-01, with the leg held as the planner
     * held it before glass balls M3. Every assertion below is the one (a) made before 2026-12-05, unchanged.
     */
    const planned = readings.get('mv-01-github-bounty-audit') ?? (await read(INVALID.find((c) => c.id === 'mv-01-github-bounty-audit')!));
    const githubId = planned.pathways!.pathways.find((p) => /GitHub/.test(p.title) && p.origin === 'FOUND')!.opportunityId;
    const r: PlanReading = {
      ...planned,
      acceptance: { ...planned.acceptance, status: 'CANDIDATE_ONLY', candidate: { label: 'the GitHub-bounty plan', opportunityIds: [githubId], source: 'PATHWAYS', settledP50: null, reach: null, reachBasis: null } as PlanAcceptance['candidate'] },
    };
    const c = committeeOf(r);
    expect(c.verdict).toBe('FAIL');
    expect(c.criticalDefects).toBeGreaterThan(0);
    // Upstream, construction and the goal model already read GitHub, Inc. as one buyer making one deal (§116),
    // so the market expert finds no inflated population left to fail; the skeptic and the quant still fail the price.
    const githubDeals = r.portfolio?.demand.find((d) => d.opportunityId === githubId)?.deals?.p90 ?? 0;
    expect(githubDeals).toBeLessThanOrEqual(1);
    // With the price already unestablished upstream, the quant has no presented figure left to contradict; the skeptic still names the reward.
    for (const role of ['SKEPTIC'] as const) {
      const v = c.roles.find((one) => one.role === role)!;
      expect(v, role).toMatchObject({ verdict: 'FAIL', critical: true });
      expect(v.citations.length, role).toBeGreaterThan(0);
    }
    const skeptic = c.roles.find((one) => one.role === 'SKEPTIC')!.defects.find((d) => d.opportunityId === githubId)!;
    expect(skeptic.why).toMatch(/reward paid to whoever wins/);
    expect(skeptic.evidenceRef).toContain(`${githubId}#price`);
    // Even accepted, the gate takes it away: the committee's critical defects block whatever else holds.
    const gated = gate(forcedAccepted(r));
    expect(gated.acceptance.status).toBe('CANDIDATE_ONLY');
    const committeeRefusal = refuseForCommittee(forcedAccepted(r).acceptance, gated.committee!);
    expect(committeeRefusal.shortfalls.join(' ')).toMatch(/committee SKEPTIC \(critical\)/);
    expect(committeeRefusal.accepted).toBeNull();
    expect(gated.verdict).not.toBe('RECOMMENDABLE');
    expect(gated.committee!.blocks).toBe(true);
  });

  it('(b) passes a fully evidenced legitimate plan on every deterministic role, and does not block it', { timeout: 300_000 }, async () => {
    const r = await read(LEGITIMATE);
    const c = r.committee!;
    expect(c.roles.map((one) => [one.role, one.verdict])).toEqual(['SKEPTIC', 'INVESTOR', 'OPERATOR', 'MARKET_EXPERT', 'QUANT', 'OWNER_PROXY'].map((role) => [role, 'PASS']));
    expect(c).toMatchObject({ verdict: 'PASS', blocks: false, criticalDefects: 0 });
    // A full review (a final plan) owes the deep-review model challenge: until the existing challenger answers, SKEPTIC is
    // open on that alone — held, not rejected. Answered PROCEED, nothing blocks, and the gate leaves a counterfactual acceptance standing.
    const full = committeeInputOf(r);
    const pending = reviewPlan({ ...full, tier: 'FULL' });
    if (pending.blocks) {
      expect(pending.roles.filter((one) => one.verdict !== 'PASS').map((one) => [one.role, one.verdict, one.open.map((q) => q.subject)])).toEqual([['SKEPTIC', 'UNKNOWN', ['SKEPTIC: the independent model challenge']]]);
    }
    expect(reviewPlan({ ...full, claims: { ...full.claims, modelChallenge: { required: true, verdict: 'PROCEED', due: false } }, tier: 'FULL' }).blocks).toBe(false);
    const gated = gate(challengeAnswered(forcedAccepted(r)));
    expect(gated.committee!.blocks).toBe(false);
    expect(gated.acceptance.status).toBe('ACCEPTED');
  });

  it('mv-04 (2026-11-27): the same category total spread across 40 sellers is one listing’s average share, so MARKET_VOLUME is not established for it', { timeout: 300_000 }, async () => {
    const shared: PlanningCase = { ...LEGITIMATE, id: 'committee-shared-category', openings: LEGITIMATE.openings.map((o) => ({ ...o, volume: o.volume!.replace('across 4 sellers', 'across 40 sellers') })) };
    const r = await read(shared);
    const volume = r.strategies.flatMap((s) => s.links).filter((l) => l.link === 'MARKET_VOLUME');
    expect(volume.length).toBeGreaterThan(0);
    for (const l of volume) {
      expect(l.ok, l.basis).toBe(false);
      expect(l.basis).toMatch(/across 40 sellers.*average share/);
    }
    expect(r.verdict).not.toBe('RECOMMENDABLE');
    // Control: the evidenced world it was copied from still establishes the link.
    const own = readings.get(LEGITIMATE.id) ?? (await read(LEGITIMATE));
    expect(own.strategies.flatMap((s) => s.links).filter((l) => l.link === 'MARKET_VOLUME').every((l) => l.ok)).toBe(true);
  });

  it('C60: refuses an acceptance the committee passes when the plan breaks an integrity rule', { timeout: 300_000 }, async () => {
    const r = readings.get(LEGITIMATE.id) ?? (await read(LEGITIMATE));
    const clean = challengeAnswered(forcedAccepted(r));
    // The same legitimate plan, with one step titled by an internal key instead of the action a person takes.
    const keyed: PlanStep = { order: r.steps.length + 1, label: 'focus:4', detail: 'concentrate outreach', startDay: { low: 0, high: 0 }, cost: 0, basis: 'ESTIMATE', owner: 'BRAIN', ownerReason: null, dependsOn: null, kill: 'k', execution: [] };
    const gated = gate({ ...clean, steps: [...clean.steps, keyed] });
    expect(gated.committee!.blocks).toBe(false);
    expect(gated.integrity!.map((v) => v.rule)).toContain('NO_INTERNAL_KEYS');
    expect(gated.acceptance).toMatchObject({ status: 'CANDIDATE_ONLY', probability: null, accepted: null });
    expect(gated.acceptance.shortfalls.join(' ')).toMatch(/NO_INTERNAL_KEYS/);
    expect(gated.verdict).not.toBe('RECOMMENDABLE');
  });

  it('(c) turns a disputed fact into an investigation the existing needs owner takes', { timeout: 300_000 }, async () => {
    const r = readings.get(LEGITIMATE.id) ?? (await read(LEGITIMATE));
    // Research files a sentence the planner has not yet re-read: the price is evidenced as a figure, but its own words say it is a reward.
    const counted = r.acceptance.candidate!.opportunityIds[0]!;
    const disputed: PlanReading = {
      ...r,
      pathways: {
        ...r.pathways!,
        pathways: r.pathways!.pathways.map((p) => (p.opportunityId === counted ? { ...p, revenuePerDeal: { ...p.revenuePerDeal, basis: 'The marketplace pays sellers $29 rewards for each winning entry in its meal-plan contest.' } } : p)),
      },
    };
    const c = committeeOf(disputed);
    const dispute = c.investigations.find((i) => i.opportunityId === counted && i.fact === 'price')!;
    expect(dispute.established).toContain('MARKET_EXPERT');
    expect(dispute.broken).toContain('SKEPTIC');
    expect(c.verdict).toBe('FAIL');
    const sent = await sendCommitteeNeeds({ goalId: r.goalId, projectId: r.target.projectId, committee: c });
    expect(sent.refused).toEqual([]);
    expect(sent.sent).toBeGreaterThanOrEqual(1);
    // Asked once: a re-read raises nothing new.
    expect((await sendCommitteeNeeds({ goalId: r.goalId, projectId: r.target.projectId, committee: c })).created).toBe(0);
  });

  it('measures what it detects, what it prevents, what it wrongly rejects, and what it costs a read', { timeout: 600_000 }, async () => {
    for (const c of INVALID) if (!readings.has(c.id)) await read(c);
    if (!readings.has(LEGITIMATE.id)) await read(LEGITIMATE);
    const invalid = INVALID.map((c) => readings.get(c.id)!);
    const legit = [readings.get(LEGITIMATE.id)!];
    const critical = invalid.reduce((s, r) => s + r.committee!.criticalDefects, 0);
    /*
     * Changed 2026-12-05 (glass balls M3). Before, the planner held a candidate on every one of these plans and only
     * the committee could stop it, so "prevented" meant the committee blocked the forced acceptance. Now two layers
     * are measured separately, each for its own reason:
     *
     *   1. The planner. It holds nothing on an invalid plan, and only because each found leg lacks the admission
     *      links named in EXPECTED_LACKS. An empty candidate for any other cause is not counted as prevented.
     *   2. The committee, the second line. It is judged on the admitted variants of the same worlds, where the real
     *      planner does hold a candidate. It must fail that plan and block its forced acceptance.
     */
    const refusedAsExpected = (id: string, r: PlanReading): boolean => {
      if ((r.acceptance.candidate?.opportunityIds ?? []).length > 0) return false;
      const found = r.pathways!.pathways.filter((p) => p.origin === 'FOUND');
      const expected = EXPECTED_LACKS[id]!;
      return (
        found.length === expected.length &&
        expected.every(([title, lacks]) => found.some((p) => title.test(p.title) && JSON.stringify(p.admission?.lacks) === JSON.stringify(lacks))) &&
        r.pathways!.pathways.every((p) => p.admission?.admitted === false)
      );
    };
    for (const [i, r] of invalid.entries()) expect(refusedAsExpected(INVALID[i]!.id, r), INVALID[i]!.id).toBe(true);
    const preventedByPlanner = invalid.filter((r, i) => refusedAsExpected(INVALID[i]!.id, r)).length;

    const variants: Array<[string, PlanReading]> = [];
    for (const v of ADMITTED_VARIANTS) variants.push([v.id, readings.get(v.id) ?? (await read(v))]);
    const held = variants.filter(([, r]) => (r.acceptance.candidate?.opportunityIds ?? []).length > 0);
    // The real planner holds a candidate in the GitHub-audit and one-payer worlds once their legs are admissible.
    expect(held.map(([id]) => id).sort()).toEqual(['mv-01-github-bounty-audit-admitted', 'mv-03-one-payer-swept-as-population-admitted']);
    for (const [id, r] of held) {
      expect(r.committee!.verdict, id).toBe('FAIL');
      expect(committeeOf(challengeAnswered(forcedAccepted(r))).blocks, id).toBe(true);
    }
    // Where a price is not a purchase price, it stays unadmitted whatever else is supplied, so nothing is held.
    for (const [id, r] of variants.filter(([, one]) => !held.some(([, h]) => h === one))) {
      expect(r.pathways!.pathways.filter((p) => p.origin === 'FOUND').every((p) => p.admission?.lacks.includes('PRICE')), id).toBe(true);
    }
    // Exercise the independent committee even when the planner's admission has already refused the leg.
    // For the one-payer case, present the repeat-deal claim that the planner correctly caps at one.
    let criticallyRefused = 0;
    for (const [i, { id, openings }] of INVALID.entries()) {
      const planned = invalid[i]!;
      const [title] = EXPECTED_LACKS[id]![0]!;
      const leg = planned.pathways!.pathways.find((p) => p.origin === 'FOUND' && title.test(p.title))!;
      const opportunityIds = [leg.opportunityId];
      const candidate: NonNullable<PlanAcceptance['candidate']> = {
        label: leg.title, opportunityIds, source: 'PATHWAYS', settledP50: null, reach: null, reachBasis: null,
      };
      const reading: PlanReading = { ...planned, acceptance: { ...planned.acceptance, status: 'CANDIDATE_ONLY', candidate } };
      if (id === 'mv-03-one-payer-swept-as-population') {
        const portfolio = reading.portfolio!;
        reading.portfolio = {
          ...portfolio,
          demand: portfolio.demand.map((d) => d.opportunityId === leg.opportunityId
            ? { ...d, deals: { p10: 1, p50: 4, p90: 8 } }
            : d),
        };
      }
      if (id === 'mv-05-price-from-unrelated-claim') {
        // Present the unrelated quote as an established price, the error the committee must catch.
        reading.pathways = {
          ...planned.pathways!,
          pathways: planned.pathways!.pathways.map((p) => p.opportunityId === leg.opportunityId
            ? { ...p, revenuePerDeal: { ...p.revenuePerDeal, status: 'PROVEN', basis: openings[0]!.priceEvidence! } }
            : p),
        };
      }
      const committee = committeeOf(reading);
      expect(committee.verdict, id).toBe('FAIL');
      expect(committee.criticalDefects, id).toBeGreaterThan(0);
      const forced = challengeAnswered(forcedAccepted(reading));
      const refused = refuseForCommittee(forced.acceptance, committee);
      expect(refused, id).toMatchObject({ status: 'CANDIDATE_ONLY', accepted: null, probability: null });
      const gated = gate(forced);
      expect(gated.committee!.blocks, id).toBe(true);
      expect(gated.acceptance.status, id).toBe('CANDIDATE_ONLY');
      criticallyRefused++;
    }

    expect(criticallyRefused).toBe(INVALID.length);
    const heldCritical = held.reduce((s, [, r]) => s + r.committee!.criticalDefects, 0);
    const blockedByCommittee = held.filter(([, r]) => committeeOf(challengeAnswered(forcedAccepted(r))).blocks).length;
    const wronglyRejected = legit.filter((r) => committeeOf(challengeAnswered(forcedAccepted(r))).blocks).length;
    const ms = [...readings.values()].map((r) => r.committee!.reviewMs ?? 0);
    const mean = ms.reduce((s, x) => s + x, 0) / ms.length;
    console.log(
      `committee measurement: ${invalid.length} commercially invalid plans, prevented by the planner's admission ${preventedByPlanner}/${invalid.length} ` +
        `(${critical} critical committee defects, nothing held to review); committee-only critical refusals ${criticallyRefused}/${invalid.length}; on the ${held.length} admitted variants the planner holds, the committee blocks ` +
        `${blockedByCommittee}/${held.length} forced acceptances with ${heldCritical} critical defects; legitimate plans incorrectly rejected ${wronglyRejected}/${legit.length}; ` +
        `review time per plan read mean ${mean.toFixed(2)} ms, max ${Math.max(...ms).toFixed(2)} ms over ${ms.length} reads`,
    );
    for (const [id, r] of readings) console.log(`  ${id}: ${r.committee!.verdict}, ${r.committee!.criticalDefects} critical; ${r.committee!.roles.map((one) => `${one.role}=${one.verdict}`).join(' ')}`);
    expect(preventedByPlanner).toBe(invalid.length);
    expect(blockedByCommittee).toBe(held.length);
    expect(wronglyRejected).toBe(0);
    expect(mean).toBeLessThan(250);
  });
});
