/**
 * GB2: an independent commercial opportunity discovery engine.
 *
 * Owner, 2026-12-05: "GB2 must independently explore the commercial world,
 * discover where money can be made, investigate opportunities, verify their
 * value, and progressively deepen its discoveries. It must operate
 * independently of cash goals and GB1's planning process."
 *
 * - With no goal and no sprint, the standing tick opens opening searches
 *   (SCAN) under the standing research grant, worded neutrally, and files what
 *   they find with no sprint (migration 171).
 * - A subject whose search paid off or left a gap is deepened first, and a gap
 *   round's next question carries what was left unresolved.
 * - Higher-yield subjects are asked first (`yieldBalance`), ahead of new ground.
 * - A goal round whose idea is queued behind the launch backlog is not retired.
 * - The market a subject names reaches its question and the §124 fact read.
 * - `goals inventory` prints X1–X10 from the rows.
 *
 * Three industries in three markets: Germany, Texas, Kenya.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { createUser } from '../server/repos/identity.ts';
import { getProject } from '../server/repos/projects.ts';
import { compileMission } from '../server/services/russell/compiler.ts';
import { createGoal, revokeGoal } from '../server/repos/russellAuthority.ts';
import { getCashMode, recordCashEvent } from '../server/repos/cashMode.ts';
import { recordCardFact } from '../server/repos/cashCardFacts.ts';
import { closeIndustryRound, listIndustryRounds, openIndustryRound } from '../server/repos/industry.ts';
import { createOpportunity, listOpportunities } from '../server/repos/cashPortfolio.ts';
import { launchMission, linkMission } from '../server/repos/russellMissions.ts';
import { createRun } from '../server/repos/runs.ts';
import { createFragments, createOrchestration, insertClaims, listClaims } from '../server/repos/research.ts';
import { createRequirements } from '../server/repos/reconciliation.ts';
import { listLayers } from '../server/repos/layers.ts';
import { createCandidate, getCandidate } from '../server/repos/russellCandidates.ts';
import { seedSubject } from '../server/services/industry/seed.ts';
import { runIndustryKernel, STANDING_PURPOSES } from '../server/services/industry/kernel.ts';
import { transferBucketId } from '../server/services/industry/transfer.ts';
import { defaultDesign } from '../server/services/cash/properties.ts';
import { scanQuestion, STANDING_SCAN_LINE } from '../server/services/industry/questions.ts';
import { runDiscovery, SEARCH_BUCKETS } from '../server/services/cash/discovery.ts';
import { activate, setLifecycle } from '../server/services/cash/lifecycle.ts';
import { buyersOf } from '../server/services/knowledge/discovery.ts';
import { marketCodeIn } from '../server/domain/commercialKnowledge.ts';
import { carriedGaps, carriedGapsSentence, deepens, MAX_GAP_ROUNDS } from '../server/domain/discoveryDeepening.ts';
import { ROUND_GAPS_READ_LIMIT } from '../server/services/research/goalContinuation.ts';
import { inventoryLines, spearman } from '../scripts/goalsCli.ts';
import type { IndustryNode, KnowledgeFactRow } from '../server/domain/types.ts';

let projectId = '';
let userId = '';
let seq = 0;

beforeEach(async () => {
  const fixture = await freshProject();
  projectId = fixture.project.id;
  const user = await createUser({
    email: `gb2-${Math.random().toString(36).slice(2, 10)}@example.test`,
    displayName: 'Owner',
    password: 'correct horse battery staple',
  });
  userId = user.id;
});

async function standingGrant(): Promise<string> {
  const goal = await createGoal({
    projectId,
    ownerUserId: userId,
    createdByUserId: userId,
    name: 'Standing research',
    allowedWork: ['RESEARCH'],
    maxMissions: 0,
    maxFragments: 0,
    maxConcurrent: 8,
    maxProbes: 0,
    workPolicy: 'UNCAPPED',
  });
  return goal.id;
}

const SUBJECTS = [
  { name: 'Commercial laundry services in Germany', market: 'DE' },
  { name: 'Dental laboratories in Texas', market: 'US-48' },
  { name: 'Cold-chain logistics in Kenya', market: 'KE' },
] as const;

/**
 * Answer a round's idea as research would: a mission DONE on a packet, with
 * signalled, accepted claims and, optionally, mandatory requirements nothing
 * covered.
 */
async function answer(
  candidateId: string,
  input: { openings?: { claim: string; url: string; population: string }[]; unresolved?: string[] } = {},
): Promise<string> {
  seq += 1;
  const layer = (await listLayers(projectId))[0]!;
  const run = await createRun({ projectId, layerId: layer.id, runType: 'FOUNDATION', status: 'PLANNED', provider: 'WORKER', prompt: 'p' });
  const orchestration = await createOrchestration({ projectId, layerId: layer.id, runId: run.id, title: 't', assignment: 'a', provider: 'WORKER', autoApprove: false });
  const [fragment] = await createFragments([
    {
      orchestrationId: orchestration.id,
      projectId,
      layerId: layer.id,
      fragmentIndex: 0,
      fragmentKey: 'k',
      question: 'q',
      geography: 'anywhere',
      requiredEvidence: [{ id: 'demand_pattern', description: 'd', necessity: 'REQUIRED', minSources: 1 }],
      acceptableSourceTypes: ['primary'],
      excludedSourceTypes: [],
      completionCriteria: ['c'],
      dependsOn: [],
      minIndependentSources: 1,
    } as never,
  ]);
  if (input.openings?.length) {
    await insertClaims(
      input.openings.map((one, index) => ({
        orchestrationId: orchestration.id,
        fragmentId: fragment!.id,
        passId: null,
        passKey: 'TARGETED',
        claim: one.claim,
        sourceUrl: one.url,
        sourceTitle: 'A buyer page',
        sourcePublisher: 'A publisher',
        sourceDate: new Date().toISOString().slice(0, 10),
        evidenceExcerpt: one.claim,
        evidenceLocator: 'the page',
        evidenceLane: 'demand_pattern',
        retrievedAt: new Date().toISOString(),
        confidence: 0.9,
        validationState: 'SOURCED',
        validationDetail: null,
        sourced: true,
        accepted: true,
        claimType: 'SOURCED_FACT',
        opportunitySignal: 'RECURRING_OUTSOURCED_WORK',
        population: one.population,
        contentHash: `${seq}-${index}`.padStart(64, 'g'),
      })) as never,
    );
  }
  if (input.unresolved?.length) {
    await createRequirements(
      input.unresolved.map((statement, index) => ({
        orchestrationId: orchestration.id,
        projectId,
        layerId: layer.id,
        requirementKey: `req-${seq}-${index}`,
        ordinal: index,
        statement,
        necessity: 'MANDATORY',
        kind: 'RESEARCH',
      })),
    );
  }
  const { mission } = await launchMission({
    projectId,
    visibility: 'SHARED',
    objective: 'o',
    whyNow: 'w',
    idempotencyKey: `gb2-${candidateId}-${seq}`,
    candidateId,
    attempt: 1,
  });
  await linkMission({ missionId: mission.id, orchestrationId: orchestration.id });
  // The fragment's own verdict, as the gate records it: only an ACCEPTED (or BLOCKED) fragment's claims are harvested.
  await getDb().run("UPDATE research_fragments SET status = 'ACCEPTED' WHERE id = ?", [fragment!.id]);
  await getDb().run("UPDATE russell_missions SET state = 'DONE' WHERE id = ?", [mission.id]);
  return orchestration.id;
}

describe('standing discovery with no goal and no sprint', () => {
  it('opens SCAN rounds under the standing grant, worded neutrally with the market each subject names, and files their openings with no sprint', async () => {
    const grantId = await standingGrant();
    const seeds = [];
    for (const one of SUBJECTS) seeds.push({ ...one, node: (await seedSubject({ projectId, name: one.name, actorRef: userId })).node });
    expect(STANDING_PURPOSES).toContain('SCAN');
    expect(await getCashMode(projectId)).toBeNull();

    const first = await runIndustryKernel(projectId);
    expect(first.failures ?? []).toEqual([]);
    expect(first.basis).toBe('STANDING');
    const scans = first.opened.filter((one) => one.purpose === 'SCAN');
    expect(scans.length).toBeGreaterThanOrEqual(2);
    for (const scan of scans) {
      const seed = seeds.find((one) => one.node.id === scan.nodeId)!;
      // Neutral: where money is made, through any mechanism and in any market; no goal, target or sprint.
      expect(scan.question).toContain(STANDING_SCAN_LINE);
      expect(scan.question).not.toContain('short cash sprint');
      // The market the subject's own words name reaches the question.
      expect(scan.question).toContain(`(${seed.market})`);
    }
    for (const round of await listIndustryRounds(projectId)) expect(round.cashModeId).toBeNull();

    const project = (await getProject(projectId))!;
    for (const scan of scans) {
      const candidate = (await getCandidate(scan.candidateId))!;
      const compiled = await compileMission({ candidate, project, archive: { claimsConsidered: 0, contradicting: [] } });
      expect(compiled, scan.question).toMatchObject({ ok: true, mission: { envelopeId: 'RUSSELL_CASH_DISCOVERY_V1' } });
    }

    // Research answers the first scan with two openings; the next standing tick files them with no sprint.
    const scan = scans[0]!;
    const seed = seeds.find((one) => one.node.id === scan.nodeId)!;
    await answer(scan.candidateId, {
      openings: [
        { claim: `Hotels in ${seed.name} pay 1.10 EUR per kg for outsourced linen, re-tendered every year.`, url: `https://buyers.example.test/${seq}/linen`, population: seed.name },
        { claim: `Care homes in ${seed.name} contract weekly laundry at 900 EUR a month.`, url: `https://buyers.example.test/${seq}/care`, population: seed.name },
      ],
    });
    const second = await runIndustryKernel(projectId);
    expect(second.failures ?? []).toEqual([]);
    expect(second.harvested).toBe(2);
    const filed = await listOpportunities({ projectId });
    expect(filed).toHaveLength(2);
    for (const one of filed) {
      expect(one.cashModeId).toBeNull();
      expect(one.ownerUserId).toBe(userId);
      expect(one.industryNodeId).toBe(seed.node.id);
    }
    // The round settled on what it filed.
    expect(await revokeGoal({ goalId: grantId, actorUserId: userId, reason: 'End standing research' })).toBe(true);
    const pending = (await getCandidate(scans[1]!.candidateId))!;
    expect(await compileMission({ candidate: pending, project, archive: { claimsConsidered: 0, contradicting: [] } }))
      .toMatchObject({ ok: false });

    const settled = (await listIndustryRounds(projectId)).find((one) => one.candidateId === scan.candidateId)!;
    expect(settled.state).toBe('HARVESTED');
    expect(settled.found).toBe(2);
    // It paid off, so the subject is deepened at once: its next mechanism, before new ground.
    const deeper = second.opened.find((one) => one.nodeId === seed.node.id && one.purpose === 'SCAN');
    expect(deeper).toBeDefined();
    expect(deeper!.bucketId).not.toBe(scan.bucketId);
    expect(deeper!.why).toMatch(/deepened before new ground/);
  });

  it('retains the subject and complete yield of a scan that exceeds one harvest pass', async () => {
    await standingGrant();
    const seed = await seedSubject({ projectId, name: SUBJECTS[0].name, actorRef: userId });
    const first = await runIndustryKernel(projectId);
    const scan = first.opened.find((round) => round.purpose === 'SCAN' && round.nodeId === seed.node.id)!;
    await answer(scan.candidateId, {
      openings: Array.from({ length: 11 }, (_, index) => ({
        claim: `Hotels pay ${index + 10} EUR per kg for outsourced linen under annual contract ${index}.`,
        url: `https://buyer-${index}.example.test/linen`,
        population: seed.node.name,
      })),
    });

    const capped = await runIndustryKernel(projectId);
    expect(capped.failures ?? []).toEqual([]);
    expect(capped.harvested).toBe(10);
    const remainder = await runIndustryKernel(projectId);
    expect(remainder.failures ?? []).toEqual([]);
    expect(remainder.harvested).toBe(1);
    const filed = await listOpportunities({ projectId });
    expect(filed).toHaveLength(11);
    expect(filed.map((opening) => opening.industryNodeId)).toEqual(Array(11).fill(seed.node.id));
    const settled = (await listIndustryRounds(projectId)).find((round) => round.candidateId === scan.candidateId);
    expect(settled).toMatchObject({ state: 'HARVESTED', found: 11 });
  });

  it('files a finished scan behind a full window of market statistics', async () => {
    await standingGrant();
    const seed = await seedSubject({ projectId, name: SUBJECTS[0].name, actorRef: userId });
    const first = await runIndustryKernel(projectId);
    const scan = first.opened.find((round) => round.purpose === 'SCAN' && round.nodeId === seed.node.id)!;
    await answer(scan.candidateId, {
      openings: [
        ...Array.from({ length: 40 }, (_, index) => ({
          claim: `The commercial laundry market is worth ${index + 10} billion EUR.`,
          url: `https://statistics.example.test/market-${index}`,
          population: seed.node.name,
        })),
        {
          claim: 'Hotels contract for outsourced laundry weekly at 900 EUR a month.',
          url: 'https://buyer.example.test/laundry',
          population: seed.node.name,
        },
      ],
    });

    const pass = await runIndustryKernel(projectId);
    expect(pass.failures ?? []).toEqual([]);
    expect(pass.harvested).toBe(1);
    expect(await listOpportunities({ projectId })).toMatchObject([{ industryNodeId: seed.node.id }]);
    const settled = (await listIndustryRounds(projectId)).find((round) => round.candidateId === scan.candidateId);
    expect(settled).toMatchObject({ state: 'HARVESTED', found: 1 });
  });

  it('files nothing with neither a sprint row nor a live standing grant', async () => {
    const { harvest } = await import('../server/services/cash/discovery.ts');
    expect(await harvest({ projectId })).toEqual([]);
  });
});

describe('standing discovery with sprint history', () => {
  it('files a standing scan independently of a wound-down sprint', async () => {
    expect((await activate({
      projectId,
      ownerUserId: userId,
      actorUserId: userId,
      objective: 'Maximize usable cash over the next few weeks.',
    })).ok).toBe(true);
    await setLifecycle({ projectId, to: 'WINDING_DOWN', actorUserId: userId, reason: 'The sprint is ending' });
    await standingGrant();
    const seed = await seedSubject({ projectId, name: SUBJECTS[0].name, actorRef: userId });
    const first = await runIndustryKernel(projectId);
    const scan = first.opened.find((one) => one.nodeId === seed.node.id && one.purpose === 'SCAN')!;
    expect(first.basis).toBe('STANDING');
    expect(scan).toBeDefined();
    const orchestrationId = await answer(scan.candidateId, {
      openings: [{
        claim: 'Hotels in Germany pay 1.10 EUR per kg for outsourced linen, re-tendered every year.',
        url: `https://buyers.example.test/${seq}/standing-linen`,
        population: SUBJECTS[0].name,
      }],
    });

    // The coordinator runs this filing pass before it runs the industry kernel.
    const filed = await runDiscovery(projectId, { sweep: false });
    expect(filed.harvested).toHaveLength(1);
    expect(filed.harvested[0]!.opportunity).toMatchObject({
      cashModeId: null,
      ownerUserId: userId,
      industryNodeId: seed.node.id,
      orchestrationId,
    });

    const next = await runIndustryKernel(projectId);
    expect(next.opened.find((one) => one.nodeId === seed.node.id && one.purpose === 'SCAN')?.why)
      .toMatch(/deepened before new ground/);
  });
});

describe('progressive deepening', () => {
  it('gives a subject whose round left gaps a round 2 whose question carries them', async () => {
    await standingGrant();
    const seed = await seedSubject({ projectId, name: SUBJECTS[2].name, actorRef: userId });
    const first = await runIndustryKernel(projectId);
    const scan = first.opened.find((one) => one.purpose === 'SCAN' && one.nodeId === seed.node.id)!;
    expect(scan).toBeDefined();
    expect(scan.round).toBe(1);
    const gaps = [
      'Which pharmaceutical distributors in Kenya pay for third-party cold storage, and at what published rate per pallet?',
      'Who performs last-mile refrigerated delivery for them today?',
    ];
    await answer(scan.candidateId, { unresolved: gaps });

    const second = await runIndustryKernel(projectId);
    expect(second.failures ?? []).toEqual([]);
    const closed = (await listIndustryRounds(projectId)).find((one) => one.candidateId === scan.candidateId)!;
    expect(closed.state).toBe('HARVESTED');
    expect(closed.found).toBe(0);
    const round2 = second.opened.find((one) => one.nodeId === seed.node.id && one.bucketId === scan.bucketId);
    expect(round2).toBeDefined();
    expect(round2!.round).toBe(2);
    for (const gap of gaps) expect(round2!.question).toContain(gap);
    expect(round2!.question).toContain('(KE)');
    // The idea Russell launches carries the same words.
    const candidate = (await getCandidate(round2!.candidateId))!;
    expect(candidate.statement).toContain(gaps[0]);
    const project = (await getProject(projectId))!;
    const compiled = await compileMission({ candidate, project, archive: { claimsConsidered: 0, contradicting: [] } });
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) throw new Error(compiled.reason);
    for (const gap of gaps) expect(compiled.mission.spec.assignment).toContain(gap);
    const deepening = async () => (await inventoryLines()).find((line) => line.startsWith('X3 '));
    expect(await deepening()).toMatch(/had a round 2 or later opened .* 0 standing follow-up scan\(s\) harvested in the window, 0 yielding an opening/);
    await answer(round2!.candidateId, { unresolved: gaps });
    await runIndustryKernel(projectId);
    expect(await deepening()).toContain('1 standing follow-up scan(s) harvested in the window, 0 yielding an opening');
  });

  it('stops carrying a gap after MAX_GAP_ROUNDS askings, and the rule reads only finished rounds', () => {
    expect(carriedGaps(1, ['g'])).toEqual(['g']);
    expect(carriedGaps(MAX_GAP_ROUNDS, ['g'])).toEqual([]);
    expect(deepens({ state: 'HARVESTED', found: 0 }, ['g'])).toBe(true);
    expect(deepens({ state: 'HARVESTED', found: 3 })).toBe(true);
    expect(deepens({ state: 'HARVESTED', found: 0 })).toBe(false);
    expect(deepens({ state: 'ABANDONED', found: 0 }, ['g'])).toBe(false);
    expect(carriedGapsSentence([])).toBe('');
    expect(carriedGapsSentence(['Who pays?'])).toContain('(1) Who pays?');
  });
});

const T0 = '2026-11-01T00:00:00.000Z';

describe('the market a subject names reaches the question and the fact read', () => {
  it('reads a stated market, and none when none is stated', () => {
    expect(marketCodeIn(SUBJECTS[0].name)).toBe('DE');
    expect(marketCodeIn(SUBJECTS[1].name)).toBe('US-48');
    expect(marketCodeIn(SUBJECTS[2].name)).toBe('KE');
    expect(marketCodeIn('Freight brokerage in the United States')).toBe('US');
    expect(marketCodeIn('Thai restaurants')).toBeNull();
    expect(marketCodeIn('Solar installers in New Mexico')).toBe('US-35');
    expect(marketCodeIn('Commercial cleaning')).toBeNull();
    expect(marketCodeIn('Exporters between Germany and Kenya')).toBeNull();
  });

  it('puts the market, or every market, into a scan question', () => {
    const bucket = SEARCH_BUCKETS[0]!;
    const named = scanQuestion({ bucket, path: [SUBJECTS[0].name], objective: null, round: 1, foundSoFar: 0, market: { code: 'DE', label: 'Germany' } });
    expect(named).toContain('Germany (DE)');
    const open = scanQuestion({ bucket, path: ['Commercial cleaning'], objective: null, round: 1, foundSoFar: 0 });
    expect(open).toContain('any country or region');
  });

  it('reads a state\'s own figures when Brain holds them, the nation\'s otherwise, and never another country\'s', () => {
    const fact = (geo: string, value: number): KnowledgeFactRow =>
      ({ id: `f-${geo}`, subject_key: `CBP|621210|${geo}`, naics: '621210', metric: 'ESTABLISHMENTS', size_class: 'ALL', geo_code: geo, value, epistemic: 'FACT', unit: 'establishments', period: '2022', source_title: 'CBP', source_url: 'https://www.census.gov/', observed_at: T0, basis: null }) as unknown as KnowledgeFactRow;
    const titles = new Map([['621210', 'Offices of Dentists']]);
    const texas = buyersOf('621', titles, [fact('US', 130_000), fact('US-48', 11_000)], 'US-48');
    expect(texas[0]?.establishments).toBe(11_000);
    const ohio = buyersOf('621', titles, [fact('US', 130_000)], 'US-39');
    expect(ohio[0]?.establishments).toBe(130_000);
    // Kenya: no published count is held, and the national US count is never read in its place.
    const kenya = buyersOf('621', titles, [fact('US', 130_000)], 'KE');
    expect(kenya.every((one) => one.establishments === null)).toBe(true);
    expect(buyersOf('621', titles, [fact('US', 130_000)])[0]?.establishments).toBe(130_000);
  });
});

// A goal round queued behind the launch backlog is not retired.

describe('a queued round is not retired while the backlog holds it', () => {
  it('keeps the QUEUED idea\'s round OPEN past six hours and still retires one never judged', async () => {
    const { activate } = await import('../server/services/cash/lifecycle.ts');
    const { listRounds } = await import('../server/repos/cashDiscovery.ts');
    const { harvest, UNLAUNCHED_GOAL_ROUND_MS } = await import('../server/services/cash/discovery.ts');
    const { createWorkstream, getWorkstream } = await import('../server/repos/register.ts');
    const { setTerms } = await import('../server/services/goals/decide.ts');
    const { setTarget } = await import('../server/services/goals/target.ts');
    const { advanceGoalPlans, forgetGoalReadings } = await import('../server/services/goals/plan.ts');
    const { RESEARCH_WORK_CLASS } = await import('../server/services/russell/launch.ts');
    forgetGoalReadings();
    expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Maximize additional usable cash over the next few weeks.' })).ok).toBe(true);
    await createGoal({ projectId, ownerUserId: userId, createdByUserId: userId, name: 'Research grant', allowedWork: [RESEARCH_WORK_CLASS], maxMissions: 100, maxFragments: 1000, maxConcurrent: 4, maxProbes: 10 });
    const day = 86_400_000;
    const g = await createWorkstream({ projectId, title: 'Collect cash fast', intent: 'Collect settled cash.', purpose: 'REVENUE_DIRECT', createdByUserId: userId });
    await setTerms(g.id, { dueAt: new Date(Date.now() + 25 * day).toISOString(), ownerUserId: userId }, `person:${userId}`);
    expect((await setTarget({ goal: (await getWorkstream(g.id))!, metric: 'SETTLED_CASH', amountCents: 100_000_000, currency: 'USD', projectId, capitalCeilingCents: 300_000, hoursCeiling: 200, now: new Date(Date.now() - 60_000) } as Parameters<typeof setTarget>[0])).ok).toBe(true);
    const start = Date.now();
    const goalRounds = async () => (await listRounds(projectId)).filter((r) => r.state === 'OPEN' && r.bucketId.startsWith(`goal-${g.id}`));
    for (let k = 0; k < 8 && (await goalRounds()).length < 2; k += 1) await advanceGoalPlans(new Date(start + k * 31 * 60_000));
    const [queued, unjudged] = await goalRounds();
    expect(queued && unjudged).toBeTruthy();

    // One idea judged and waiting in the launch queue; the other never judged. Both unlaunched past the clock.
    await getDb().run("UPDATE russell_candidates SET state = 'QUEUED', priority = 'WORTH_DOING' WHERE id = ?", [queued!.candidateId]);
    const old = new Date(Date.now() - UNLAUNCHED_GOAL_ROUND_MS - 2 * 3_600_000).toISOString();
    for (const r of [queued!, unjudged!]) await getDb().run('UPDATE cash_discovery_rounds SET opened_at = ? WHERE id = ?', [old, r.id]);

    await harvest({ projectId, limit: 50 });
    const after = await listRounds(projectId);
    expect(after.find((r) => r.id === queued!.id)!.state).toBe('OPEN');
    expect((await getCandidate(queued!.candidateId))!.state).toBe('QUEUED');
    expect(after.find((r) => r.id === unjudged!.id)!.state).toBe('ABANDONED');
  });
});

// ---------------------------------------------------------------------------
// Measurement through operation.

describe('goals inventory', () => {
  it('counts standing transfer trials separately from non-fixture sourced target filings', async () => {
    await standingGrant();
    const donor = await createOpportunity({
      projectId, cashModeId: null, ownerUserId: userId, currency: 'USD',
      title: 'Established contract arrangement', mechanism: 'SUBCONTRACTED_FULFILMENT',
    });
    const makeRound = async (name: string) => {
      const { node } = await seedSubject({ projectId, name, kind: 'BUYER_TYPE', actorRef: userId });
      const candidate = await createCandidate({ projectId, visibility: 'SHARED', title: name, statement: `Would this design work for ${name}?` });
      return (await openIndustryRound({
        projectId, cashModeId: null, nodeId: node.id, purpose: 'SCAN', round: 1,
        bucketId: transferBucketId(defaultDesign('SUBCONTRACT'), donor.id), candidateId: candidate.id,
      })).round;
    };
    const prior = await makeRound('Dental laboratories');
    const current = await makeRound('Independent restaurants');
    const abandoned = await makeRound('Commercial clinics');
    await closeIndustryRound({ id: abandoned.id, to: 'ABANDONED', found: 0 });
    await getDb().run('UPDATE industry_rounds SET opened_at = ? WHERE id = ?', [new Date(Date.now() - 2 * 86_400_000).toISOString(), prior.id]);
    const answerTransfer = (candidateId: string, population: string, path: string) => answer(candidateId, {
      openings: [{ population, claim: `${population} pay a published monthly service fee.`, url: `https://buyers.example.test/${path}` }],
    });
    const priorPacket = await answerTransfer(prior.candidateId, 'Dental laboratories', 'transfer-dental');
    const currentPacket = await answerTransfer(current.candidateId, 'Independent restaurants', 'transfer-restaurant');
    const pass = await runIndustryKernel(projectId);
    expect(pass.failures ?? []).toEqual([]);
    const openings = await listOpportunities({ projectId });
    expect(openings.find((one) => one.orchestrationId === priorPacket)?.industryNodeId).toBe(prior.nodeId);
    const currentOpening = openings.find((one) => one.orchestrationId === currentPacket)!;
    expect(currentOpening.industryNodeId).toBe(current.nodeId);

    const line = async (now?: Date) => (await inventoryLines({ days: 1, now })).find((entry) => entry.startsWith('X1 standing transfer:'));
    expect(await line()).toBe('X1 standing transfer: 2 hypothesis trial(s) opened; 3 round(s) settled (2 harvested, 1 abandoned); 2 distinct sourced target filing(s) created and receipted in the window from 2 round(s); corroboration unmeasured');
    await getDb().run('UPDATE research_orchestrations SET fixture = 1 WHERE id = ?', [priorPacket]);
    expect(await line()).toContain('1 distinct sourced target filing(s) created and receipted in the window from 1 round(s)');
    const receipt = await getDb().get<{ created_at: string }>("SELECT created_at FROM cash_events WHERE opportunity_id = ? AND kind = 'CASH_OPPORTUNITY_HARVESTED'", [currentOpening.id]);
    const receiptMs = Date.parse(receipt!.created_at);
    await getDb().run('UPDATE industry_rounds SET opened_at = ? WHERE id = ?', [new Date(receiptMs + 1).toISOString(), current.id]);
    expect(await line(new Date(receiptMs + 1000))).toContain('0 distinct sourced target filing(s)');
    await getDb().run('UPDATE industry_rounds SET opened_at = ? WHERE id = ?', [current.openedAt, current.id]);
    await getDb().run('UPDATE cash_opportunities SET industry_node_id = ? WHERE id = ?', [prior.nodeId, currentOpening.id]);
    expect(await line()).toContain('0 distinct sourced target filing(s) created and receipted in the window from 0 round(s); corroboration unmeasured');
  });

  it('prints X1–X10 from the rows, Brain-wide and with no goal', async () => {
    await standingGrant();
    const seeds: IndustryNode[] = [];
    for (const one of SUBJECTS) seeds.push((await seedSubject({ projectId, name: one.name, actorRef: userId })).node);
    const first = await runIndustryKernel(projectId);
    const scan = first.opened.find((one) => one.purpose === 'SCAN')!;
    const seed = SUBJECTS.find((one) => one.name === seeds.find((n) => n.id === scan.nodeId)!.name)!;
    await answer(scan.candidateId, {
      openings: [{ claim: `Buyers in ${seed.name} pay a published monthly fee for the service.`, url: `https://buyers.example.test/inv/${seq}`, population: seed.name }],
    });
    await runIndustryKernel(projectId);
    // And one opening a person entered by hand: X10 counts it.
    const byHand = await createOpportunity({ projectId, cashModeId: null, ownerUserId: userId, title: 'A hand-entered opening in Canada', mechanism: 'OTHER', currency: 'USD' });
    await recordCashEvent({ projectId, opportunityId: byHand.id, kind: 'CASH_OPPORTUNITY_CAPTURED', actorRef: `person:${userId}`, summary: 'entered by hand' });

    const lines = await inventoryLines({ days: 7 });
    const text = lines.join('\n');
    for (let x = 1; x <= 10; x += 1) expect(lines.some((line) => line.startsWith(`X${x} `))).toBe(true);
    const standingRounds = (await listIndustryRounds(projectId)).filter((one) => one.cashModeId === null).length;
    expect(text).toMatch(new RegExp(`X1 standing discovery: ${standingRounds} round\\(s\\) opened with no sprint .*SCAN`));
    expect(text).toMatch(/X1 .* 2 opening\(s\) filed with no sprint/);
    expect(text).toContain('1 distinct sourced opening(s) from autonomous standing scans, 0 with sourced payer, price and fulfiller');
    const archiveBreadth = lines.find((line) => line.startsWith('X2 breadth:'));
    expect(archiveBreadth).toContain('CA 1');
    expect(archiveBreadth).toContain('unplaced 1');
    const standingBreadth = lines.find((line) => line.startsWith('X2 standing breadth'));
    expect(standingBreadth).toContain('among 1 distinct scan opening(s) filed in the window with accepted sourced claims');
    expect(standingBreadth).toContain(`1 known mapped subject root(s) [${seed.name} 1], 0 unknown`);
    expect(standingBreadth).toContain(`1 known named market(s) [${seed.market} 1], 0 unknown, leading share 1/1 known openings (100.0%)`);
    expect(standingBreadth).toContain('1 known mechanism type(s) [PRODUCTIZED_SERVICE 1], 0 unknown');
    expect(standingBreadth).not.toContain('CA 1');
    expect(text).toMatch(/X10 actors: 1 opening\(s\) created by a non-BRAIN actor, 1 by BRAIN/);
    expect(text).toMatch(/X8 unlaunched: 0 of \d+ round\(s\)/);
  });

  it('counts only current direct observations behind payer, price and fulfilment evidence labels', async () => {
    await standingGrant();
    await seedSubject({ projectId, name: SUBJECTS[0].name, actorRef: userId });
    const pass = await runIndustryKernel(projectId);
    const scan = pass.opened.find((one) => one.purpose === 'SCAN')!;
    const statements = [
      'Commercial laundry operators pay for a route scheduling service.',
      'The service costs $150 per route per month.',
      'The operator delivers the service with in-house route coordinators.',
    ];
    const orchestrationId = await answer(scan.candidateId, {
      openings: statements.map((claim, index) => ({
        claim, url: `https://buyers.example.test/evidence/${index}`, population: SUBJECTS[0].name,
      })),
    });
    const claims = await listClaims(orchestrationId);
    const cardClaims = statements.map((statement) => claims.find((item) => item.claim === statement)!);
    const [payer, price, fulfillment] = cardClaims;
    const opening = await createOpportunity({ projectId, cashModeId: null, ownerUserId: userId, title: 'Test opening', mechanism: 'PRODUCTIZED_SERVICE', currency: 'USD' });
    for (const [index, field] of ['payer', 'price', 'fulfillment'].entries()) {
      const claim = cardClaims[index]!;
      await recordCardFact({ projectId, opportunityId: opening.id, field, kind: 'EVIDENCE', value: claim.claim, claimId: claim.id, decidedBy: 'BRAIN' });
    }
    const x4 = async () => (await inventoryLines()).find((line) => line.startsWith('X4 '));
    expect(await x4()).toContain('X4 verification: 1 of 1 opening(s)');
    await getDb().run("UPDATE research_claims SET contradiction_state = 'CONTESTED' WHERE id = ?", [payer!.id]);
    const contested = await x4();
    expect(contested).toContain('X4 verification: 0 of 1 opening(s)');
    expect(contested).toContain('payer 0/1, price 1/1, fulfillment 1/1');
    await getDb().run("UPDATE research_claims SET valid_until = '2020-01-01' WHERE id = ?", [price!.id]);
    await getDb().run("UPDATE research_claims SET claim_type = 'INFERENCE' WHERE id = ?", [fulfillment!.id]);
    expect(await x4()).toContain('payer 0/1, price 0/1, fulfillment 0/1');
  });

  it('reports X3 using in-window research and successors available as of the report', async () => {
    const gap = 'What is the verified contract price?';
    const beforeWindow = '2026-11-01T00:00:00.000Z';
    const duringWindow = '2026-11-10T00:00:00.000Z';
    const settled = '2026-11-10T01:00:00.000Z';
    const afterSettlement = '2026-11-10T02:00:00.000Z';
    const reportAt = '2026-11-10T03:00:00.000Z';
    const future = '2026-11-10T04:00:00.000Z';
    const makeRound = async (nodeId: string, round: number, openedAt: string, harvestedAt: string | null = null) => {
      const candidate = await createCandidate({
        projectId,
        title: `Research round ${round}`,
        statement: round === 1 ? 'Establish how payment works.' : carriedGapsSentence([gap]),
      });
      const opened = await openIndustryRound({
        projectId,
        cashModeId: null,
        nodeId,
        purpose: 'SCAN',
        bucketId: SEARCH_BUCKETS[0]!.id,
        round,
        candidateId: candidate.id,
      });
      if (harvestedAt) await closeIndustryRound({ id: opened.round.id, to: 'HARVESTED', found: 0 });
      await getDb().run('UPDATE industry_rounds SET opened_at = ?, harvested_at = ? WHERE id = ?', [
        openedAt, harvestedAt, opened.round.id,
      ]);
      return candidate.id;
    };
    for (const [index, nextAt] of [future, duringWindow, afterSettlement].entries()) {
      const seed = await seedSubject({ projectId, name: SUBJECTS[index]!.name, actorRef: userId });
      const first = await makeRound(seed.node.id, 1, beforeWindow, settled);
      await answer(first, { unresolved: [gap] });
      await makeRound(seed.node.id, 2, nextAt);
    }
    // A historical round 2 can exist alongside an in-window round 1 whose stored timestamp is later.
    const imported = await seedSubject({ projectId, name: 'Imported scan history', actorRef: userId });
    await makeRound(imported.node.id, 2, beforeWindow, beforeWindow);
    await makeRound(imported.node.id, 1, duringWindow);

    const line = (await inventoryLines({ days: 1, now: new Date(reportAt) })).find((item) => item.startsWith('X3 '));
    expect(line).toContain('2 of 3 subject(s) asked had a round 2 or later opened');
    expect(line).toContain('1 of 3 gap round(s) had their gaps carried');
  });

  it('reports when X3 gap evidence is sampled', async () => {
    const seed = await seedSubject({ projectId, name: SUBJECTS[0].name, actorRef: userId });
    const at = '2026-11-10T01:00:00.000Z';
    const eligible = ROUND_GAPS_READ_LIMIT + 1;
    await getDb().run(
      `WITH RECURSIVE rounds(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM rounds WHERE n < ?)
       INSERT INTO industry_rounds
         (id, project_id, node_id, purpose, bucket_id, round, candidate_id, state, opened_at, harvested_at, found, created_at, updated_at)
       SELECT 'irn_sample_' || n, ?, ?, 'SCAN', ?, n, 'candidate_sample_' || n, 'HARVESTED', ?, ?, 0, ?, ?
         FROM rounds`,
      [eligible, projectId, seed.node.id, SEARCH_BUCKETS[0]!.id, at, at, at, at],
    );

    const line = (await inventoryLines({ days: 1, now: new Date(at) })).find((item) => item.startsWith('X3 '));
    expect(line).toContain(`gap evidence checked for ${ROUND_GAPS_READ_LIMIT} of ${eligible} candidates, newest settlements first`);
  });

  it('measures rank correlation exactly', () => {
    expect(spearman([[1, 1], [2, 2], [3, 3]])).toBeCloseTo(1);
    expect(spearman([[1, 3], [2, 2], [3, 1]])).toBeCloseTo(-1);
    expect(spearman([[1, 1], [2, 1]])).toBeNull();
  });
});
