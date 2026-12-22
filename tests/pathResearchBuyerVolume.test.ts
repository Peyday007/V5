/**
 * ORIGINATED:UNMET_NEED:field-buyervolume — openings waiting for ever on "count how many buyers of exactly this kind".
 *
 * Ways the path-research pass could leave such a question waiting, each reproduced here. These are the paths the code
 * allows; which one held a given production opening is on its rows (an ending is recorded as `previousEnding`). A question whose research finished (mission DONE) and found nothing the card
 * could take was read as "with the application pass", which had already reported NO_SUPPORT and left it OPEN, so the
 * other research methods were never tried. And the question never said whose purchases to count, while the opening it
 * quoted was a resale listing or a single publication's page. And a question whose idea never launched, or that was
 * never given one, was read as being researched for ever.
 *
 * These drive the real pass over real rows: needs, ideas, missions, fragments and gated claims.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { cashEventsOfKind, getCashMode } from '../server/repos/cashMode.ts';
import { createOpportunity, listNeeds, setNeedCandidate } from '../server/repos/cashPortfolio.ts';
import { createCandidate, getCandidate } from '../server/repos/russellCandidates.ts';
import { createRun } from '../server/repos/runs.ts';
import { createFragments, createOrchestration, currentFragments, decideClaim, insertClaims, updateFragment } from '../server/repos/research.ts';
import { createProbe, getProbe, startProbe } from '../server/repos/russellProbes.ts';
import { launchMission, linkMission, transitionMission } from '../server/repos/russellMissions.ts';
import { MONEY_FIELD, applyResearchAnswers } from '../server/services/cash/answers.ts';
import { readVolume } from '../server/services/cash/volume.ts';
import { MAX_ASKINGS, MAX_OPEN_PATH_QUESTIONS, REASK_AFTER_MS, RESEARCH_ATTEMPT_EVENT, buyerVolumeAsk, linkOfField, researchGoalPaths, type PathResearchReading } from '../server/services/goals/pathResearch.ts';
import type { ConsideredOpening } from '../server/services/goals/plan.ts';
import { COMPARABLE_DEMAND_FIELD } from '../server/domain/routeOrigin.ts';
import { EXECUTION_EVIDENCE_FIELDS } from '../server/services/planning/revisionModel.ts';
import type { Layer } from '../server/domain/types.ts';

let projectId = '';
let userId = '';
let cashModeId = '';
let layer: Layer;
const HOUR = 60 * 60 * 1000;
const t0 = Date.parse('2026-12-01T00:00:00.000Z');

beforeEach(async () => {
  const fixture = await freshProject();
  projectId = fixture.project.id;
  layer = await fixture.layerByName('Discovery Logic');
  userId = (await createUser({ email: `vol-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
  expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Maximize usable cash over the next few weeks.' })).ok).toBe(true);
  cashModeId = (await getCashMode(projectId))!.id;
});

async function opening(title: string, payer: string | null = null): Promise<string> {
  const { id } = await createOpportunity({ projectId, cashModeId, ownerUserId: userId, title, mechanism: 'PRODUCTIZED_SERVICE', currency: 'USD', sourceClaimId: `clm_${Math.random().toString(36).slice(2, 12)}`, opportunitySignal: 'RECURRING_OUTSOURCED_WORK' });
  if (payer) await getDb().run('UPDATE cash_opportunities SET payer = ? WHERE id = ?', [payer, id]);
  return id;
}

function reading(id: string, missing: ConsideredOpening['missing'] = ['MARKET_VOLUME']): PathResearchReading {
  const one: ConsideredOpening = { opportunityId: id, title: `Opening ${id}`, modelled: true, missing, supportedReach: 10_000, potentialReach: 10_000, competitiveAward: false, volumeEstablished: false, paysOnce: false, stage: 'A_THEORETICAL' };
  return { considered: [one], target: { remainingCents: 1_000_000 }, researchPriority: [], sales: [], executionPolicy: 'EVIDENCE_FIRST', portfolio: null, pathways: null };
}

const pass = (at: number, id: string, missing?: ConsideredOpening['missing']) => researchGoalPaths({ reading: reading(id, missing), projectId, now: new Date(at), dryRun: false });
const volumeNeeds = async (id: string) => (await listNeeds({ projectId })).filter((n) => n.requestKey === `question:${id}:buyerVolume`);
const openVolume = async (id: string) => (await volumeNeeds(id)).filter((n) => n.state === 'OPEN');
const attemptsOn = async (id: string) => (await cashEventsOfKind(id, RESEARCH_ATTEMPT_EVENT)).map((e) => e.detail as Record<string, unknown>);

/** The question's research ran to DONE at `at`, its accepted fragment holding these claims; the idea it already has is the one that ran. */
async function finished(needId: string, at: number, claims: { claim: string; type: 'SOURCED_FACT' | 'NEGATIVE_EXISTENCE'; undated?: boolean }[]): Promise<void> {
  const had = (await listNeeds({ projectId })).find((n) => n.id === needId)!.candidateId;
  const idea = had ? (await getCandidate(had))! : await createCandidate({ projectId, title: 'q', statement: 's' });
  if (!had) await setNeedCandidate(needId, idea.id);
  const run = await createRun({ projectId, layerId: layer.id, runType: 'FOUNDATION', status: 'PLANNED', provider: 'WORKER', prompt: 'q' });
  const orchestration = await createOrchestration({ projectId, layerId: layer.id, runId: run.id, title: 'q', assignment: 'q', provider: 'WORKER', autoApprove: false });
  await createFragments([
    {
      orchestrationId: orchestration.id, projectId, layerId: layer.id, geography: 'the market', requiredEvidence: [{ id: 'lane', description: 'a published source', necessity: 'REQUIRED' }],
      acceptableSourceTypes: ['published pages'], excludedSourceTypes: [], completionCriteria: ['a passage'], minIndependentSources: 1, maxRepairs: 2, fragmentIndex: 0, fragmentKey: 'q', question: 'q', dependsOn: [], attempt: 1,
    },
  ] as unknown as Parameters<typeof createFragments>[0]);
  const [fragment] = await currentFragments(orchestration.id);
  await updateFragment(fragment!.id, { status: 'ACCEPTED', completedAt: new Date(at).toISOString(), blockedReason: null });
  const inserted = await insertClaims(
    claims.map((one) => ({
      orchestrationId: orchestration.id, fragmentId: fragment!.id, passId: null, passKey: 'BROAD_SCAN' as const, claim: one.claim, sourceUrl: 'https://example.test/page', sourceTitle: 'A page', sourcePublisher: 'Org',
      sourceDate: one.undated ? null : '2026-11-01', evidenceExcerpt: one.claim, evidenceLocator: 'body', evidenceLane: 'lane', retrievedAt: null, confidence: 0.9, validationState: 'SOURCED' as const, validationDetail: null, sourced: true, claimType: one.type, contentHash: `${needId}|${one.claim}`,
    })) as never,
  );
  for (const c of inserted) {
    await decideClaim(c.id, { accepted: true });
    await getDb().run('UPDATE research_claims SET created_at = ? WHERE id = ?', [new Date(at - HOUR).toISOString(), c.id]);
  }
  const { mission } = await launchMission({ projectId, layerId: layer.id, visibility: 'SHARED', objective: 'q', whyNow: 'w', idempotencyKey: `m:${orchestration.id}`, candidateId: idea.id });
  await linkMission({ missionId: mission.id, orchestrationId: orchestration.id });
  await transitionMission({ missionId: mission.id, from: 'PLANNED', to: 'RUNNING' });
  await transitionMission({ missionId: mission.id, from: 'RUNNING', to: 'DONE' });
  await getDb().run('UPDATE russell_missions SET completed_at = ?, updated_at = ? WHERE id = ?', [new Date(at).toISOString(), new Date(at).toISOString(), mission.id]);
}

const NOTHING = [{ claim: 'No directory of these buyers was found.', type: 'NEGATIVE_EXISTENCE' as const }];

describe('ORIGINATED:UNMET_NEED:field-buyervolume: finished research that settled nothing', () => {
  it('reproduces the failure: the question moves on to the next method instead of staying open for ever', async () => {
    const id = await opening('Artisanal Sudoku publishes submission guidelines: contributors are paid');
    await pass(t0, id);
    const [first] = await openVolume(id);
    await finished(first!.id, t0, NOTHING);
    // The application pass has nothing to apply and leaves the question open, as it should.
    const applied = await applyResearchAnswers(projectId);
    expect(applied.applied).toEqual([]);
    expect(applied.unanswered.find((u) => u.needId === first!.id)?.state).toBe('NO_SUPPORT');
    expect((await openVolume(id)).map((n) => n.id)).toEqual([first!.id]);

    // Not yet a day: nothing is asked again.
    expect(await pass(t0 + REASK_AFTER_MS - HOUR, id)).toEqual([]);
    expect((await openVolume(id)).map((n) => n.id)).toEqual([first!.id]);

    const raised = await pass(t0 + REASK_AFTER_MS + HOUR, id);
    expect(raised).toHaveLength(1);
    const all = await volumeNeeds(id);
    expect(all.find((n) => n.id === first!.id)?.state).toBe('WITHDRAWN');
    expect((await openVolume(id)).map((n) => n.id)).toEqual(raised);
    expect((await attemptsOn(id)).find((a) => a['needId'] === raised[0])).toMatchObject({ field: 'buyerVolume', link: 'MARKET_VOLUME', method: 'OTHER_SOURCES', tried: ['DIRECT'] });
    // Research's own question, never a person's.
    expect(all.every((n) => n.blockerKey === 'FIELD:buyerVolume')).toBe(true);
  });

  it('never asks again while the finished research holds a claim the application pass could apply', async () => {
    const id = await opening('Parcel searches for a county');
    await pass(t0, id);
    const [first] = await openVolume(id);
    await finished(first!.id, t0, [{ claim: '260 title companies are listed in the state register; each orders monthly.', type: 'SOURCED_FACT' }]);
    expect(await pass(t0 + 10 * REASK_AFTER_MS, id)).toEqual([]);
    expect((await openVolume(id)).map((n) => n.id)).toEqual([first!.id]);
    // It is that pass's to settle, and it does.
    expect((await applyResearchAnswers(projectId)).applied).toMatchObject([{ needId: first!.id, field: 'buyerVolume' }]);
  });

  it('stops after one attempt per method: finding nothing is not new evidence that starts the methods again', async () => {
    const id = await opening('Wicked performance tickets listed for resale');
    let at = t0;
    await pass(at, id);
    for (let round = 0; round < MAX_ASKINGS + 2; round += 1) {
      const [open] = await openVolume(id);
      // Each round leaves its own accepted "nothing found" claim.
      if (open && !open.candidateId) await finished(open.id, at, [{ claim: `Nothing found in round ${round}.`, type: 'NEGATIVE_EXISTENCE' }]);
      at += 2 * REASK_AFTER_MS;
      await pass(at, id);
    }
    expect(await volumeNeeds(id)).toHaveLength(MAX_ASKINGS);
    expect((await attemptsOn(id)).map((a) => a['method'])).toEqual(['DIRECT', 'OTHER_SOURCES', 'COMPARABLES']);
    // The last question is not closed to lower a count: nothing replaced it.
    expect(await openVolume(id)).toHaveLength(1);
  }, 60_000);
});

describe('finished research whose every claim the application pass refuses', () => {
  const GRANT = { claim: 'The county awards a $5,000 grant to one applicant each year.', type: 'SOURCED_FACT' as const };
  const needsOn = async (id: string, field: string) => (await listNeeds({ projectId })).filter((n) => n.requestKey === `question:${id}:${field}`);
  const openOn = async (id: string, field: string) => (await needsOn(id, field)).filter((n) => n.state === 'OPEN');

  it.each([
    { field: 'revenueRange', link: 'OFFER_AND_PRICE' as const, claim: GRANT, why: /not a purchase/ },
    { field: 'buyingEvidence', link: 'CURRENT_DEMAND' as const, claim: { claim: 'A title company posted a request to buy parcel searches for $400.', type: 'SOURCED_FACT' as const, undated: true }, why: /only with the date its source prints/ },
  ])('moves $field on to the next method, saying why the finding was refused', async ({ field, link, claim, why }) => {
    const id = await opening('Parcel searches for a county', 'Title companies');
    await pass(t0, id, [link]);
    const [first] = await openOn(id, field);
    await finished(first!.id, t0, [claim]);
    // The pass itself refuses the claim: this is its verdict, not this test's reading of the claim.
    const applied = await applyResearchAnswers(projectId);
    expect(applied.applied).toEqual([]);
    const verdict = applied.unanswered.find((u) => u.needId === first!.id);
    expect(verdict?.state).toBe('NO_SUPPORT');
    expect(verdict?.detail).toMatch(why);

    await pass(t0 + REASK_AFTER_MS - HOUR, id, [link]);
    expect((await openOn(id, field)).map((n) => n.id)).toEqual([first!.id]);

    await pass(t0 + REASK_AFTER_MS + HOUR, id, [link]);
    const [next, ...more] = await openOn(id, field);
    expect(more).toEqual([]);
    expect(next!.id).not.toBe(first!.id);
    expect((await needsOn(id, field)).find((n) => n.id === first!.id)?.state).toBe('WITHDRAWN');
    expect((await attemptsOn(id)).find((a) => a['needId'] === next!.id)).toMatchObject({ field, method: 'OTHER_SOURCES', tried: ['DIRECT'] });
    expect(next!.nextStep).toMatch(why);
  });

  it('waits when one claim beside the refused ones can be applied, and the pass applies it', async () => {
    const id = await opening('Parcel searches for a county', 'Title companies');
    await pass(t0, id, ['OFFER_AND_PRICE']);
    const [first] = await openOn(id, 'revenueRange');
    await finished(first!.id, t0, [GRANT, { claim: 'Title companies pay $400 for each parcel search.', type: 'SOURCED_FACT' }]);
    await pass(t0 + 10 * REASK_AFTER_MS, id, ['OFFER_AND_PRICE']);
    expect((await openOn(id, 'revenueRange')).map((n) => n.id)).toEqual([first!.id]);
    expect((await applyResearchAnswers(projectId)).applied).toMatchObject([{ needId: first!.id, field: 'revenueRange' }]);
  });

  it('stops after one attempt per method: a refused finding is not new evidence that starts the methods again', async () => {
    const id = await opening('Parcel searches for a county', 'Title companies');
    let at = t0;
    await pass(at, id, ['OFFER_AND_PRICE']);
    for (let round = 0; round < MAX_ASKINGS + 2; round += 1) {
      const [open] = await openOn(id, 'revenueRange');
      if (open && !open.candidateId) await finished(open.id, at, [{ ...GRANT, claim: `In round ${round} the county awards a $5,000 grant to one applicant.` }]);
      at += 2 * REASK_AFTER_MS;
      await pass(at, id, ['OFFER_AND_PRICE']);
    }
    expect((await attemptsOn(id)).filter((a) => a['field'] === 'revenueRange').map((a) => a['method'])).toEqual(['DIRECT', 'OTHER_SOURCES', 'COMPARABLES']);
    expect(await openOn(id, 'revenueRange')).toHaveLength(1);
  }, 60_000);

  it('asks no field whose own refusals it does not read', () => {
    // Asking one of these here needs its refusal added to `refusedForField` first.
    for (const field of [...Object.keys(MONEY_FIELD), COMPARABLE_DEMAND_FIELD, ...EXECUTION_EVIDENCE_FIELDS]) expect(linkOfField(field)).toBeNull();
  });
});

describe('a question whose research never started', () => {
  const iso = (at: number) => new Date(at).toISOString();
  const tracePass = async (at: number, id: string, dryRun = false) => {
    const trace: string[] = [];
    const raised = await researchGoalPaths({ reading: reading(id), projectId, now: new Date(at), dryRun, trace });
    return { raised, trace: trace.join('\n') };
  };
  /** The question's idea exists and has no mission; it was last touched at `at`. */
  async function ideaOnly(needId: string, at: number, set: { state?: string; priority?: string; judgment?: Record<string, unknown> } = {}): Promise<string> {
    const idea = await createCandidate({ projectId, title: 'q', statement: 's' });
    await setNeedCandidate(needId, idea.id);
    const into = set.state === 'MERGED' ? (await createCandidate({ projectId, title: 'other', statement: 'other' })).id : null;
    await getDb().run('UPDATE russell_candidates SET canonical_candidate_id = ?, state = ?, priority = ?, judgment = ?, updated_at = ? WHERE id = ?', [into, set.state ?? 'CAPTURED', set.priority ?? null, JSON.stringify(set.judgment ?? {}), iso(at), idea.id]);
    return idea.id;
  }

  it.each([
    ['never judged', {}, /waiting to be judged/],
    ['waiting on a cheap look nobody took', { priority: 'EXPLORE' }, /waiting on a cheap look/],
  ])('%s: keeps its idea, its turn and its method however long it waits, and is not called being researched', async (_name, set, why) => {
    const id = await opening('Artisanal Sudoku publishes submission guidelines: contributors are paid');
    await pass(t0, id);
    const [first] = await openVolume(id);
    const ideaId = await ideaOnly(first!.id, t0, set);
    for (const days of [2, 4, 6, 8]) {
      const { raised, trace } = await tracePass(t0 + days * REASK_AFTER_MS, id);
      expect(raised).toEqual([]);
      expect(trace).toMatch(/buyerVolume: not started yet/);
      expect(trace).toMatch(why);
      expect(trace).not.toMatch(/being researched|exhausted/);
      // It is not counted as live; the cap counts it as waiting (the stalled-queue tests below).
      expect(trace).toMatch(/live path questions 0 of/);
    }
    expect((await volumeNeeds(id)).map((n) => [n.id, n.state, n.candidateId])).toEqual([[first!.id, 'OPEN', ideaId]]);
    expect((await getCandidate(ideaId))!.state).toBe('CAPTURED');
    expect((await attemptsOn(id)).map((a) => a['method'])).toEqual(['DIRECT']);
  });

  describe('across many openings', () => {
    /** One pass over all of them; every question it raised gets an idea in the given state, as `startDependentWork` gives one. */
    async function passOver(ids: string[], at: number, set: Parameters<typeof ideaOnly>[2]): Promise<string[]> {
      const considered = ids.flatMap((id) => reading(id, ['MARKET_VOLUME', 'OFFER_AND_PRICE']).considered);
      const raised = await researchGoalPaths({ reading: { ...reading(ids[0]!), considered }, projectId, now: new Date(at), dryRun: false });
      for (const needId of raised) await ideaOnly(needId, at, set);
      return raised;
    }
    const openings = (count: number) => Promise.all(Array.from({ length: count }, (_, i) => opening(`Opening number ${i}`)));
    const openNow = async () => (await listNeeds({ projectId, states: ['OPEN'] })).filter((n) => n.requestKey?.startsWith('question:'));

    it.each([
      ['to be judged', {}],
      ['for a cheap look', { priority: 'EXPLORE' }],
    ])('while the queue %s stands still, no pass adds to it past the cap, and asking resumes as it moves', async (_name, set) => {
      const ids = await openings(3 * MAX_OPEN_PATH_QUESTIONS);
      const first = await passOver(ids, t0, set);
      expect(first).toHaveLength(MAX_OPEN_PATH_QUESTIONS);
      for (const days of [2, 4, 6]) {
        expect(await passOver(ids, t0 + days * REASK_AFTER_MS, set)).toEqual([]);
        expect((await openNow()).map((n) => n.id).sort()).toEqual([...first].sort());
      }
      // Two leave the queue answered: exactly their places are asked for again.
      for (const id of first.slice(0, 2)) await getDb().run("UPDATE cash_needs SET state = 'RESOLVED' WHERE id = ?", [id]);
      expect(await passOver(ids, t0 + 8 * REASK_AFTER_MS, set)).toHaveLength(2);
      expect(await openNow()).toHaveLength(MAX_OPEN_PATH_QUESTIONS);
    }, 60_000);

    it('ideas nothing will ever take do not fill the cap, so the pass still replaces them', async () => {
      const ids = await openings(MAX_OPEN_PATH_QUESTIONS);
      const first = await passOver(ids, t0, { state: 'QUEUED', priority: 'WORTH_DOING' });
      expect(first).toHaveLength(MAX_OPEN_PATH_QUESTIONS);
      const before = new Map((await openNow()).map((n) => [n.id, n.candidateId]));
      expect(await passOver(ids, t0 + 2 * REASK_AFTER_MS, {})).toEqual([]);
      const after = await openNow();
      expect(after.map((n) => n.id).sort()).toEqual([...first].sort());
      for (const n of after) expect(n.candidateId).not.toBe(before.get(n.id));
    }, 60_000);
  });

  it('a cheap look under way is not thrown away', async () => {
    const id = await opening('Parcel searches for a county');
    await pass(t0, id);
    const [first] = await openVolume(id);
    const ideaId = await ideaOnly(first!.id, t0, { priority: 'EXPLORE' });
    const probe = await createProbe({ candidateId: ideaId, projectId, visibility: 'SHARED', question: 'q', allowedSources: ['published pages'], maxLookups: 3, deadlineMinutes: 60, idempotencyKey: `probe:${ideaId}` });
    expect(await startProbe(probe.id)).toBe(true);
    await pass(t0 + 3 * REASK_AFTER_MS, id);
    // The verdict is read only from an idea still CAPTURED (`probedAwaitingDecision`).
    expect((await getCandidate(ideaId))!.state).toBe('CAPTURED');
    expect((await getProbe(probe.id))!.state).toBe('RUNNING');
  });

  it('merged into another idea: moves to the next method after a day and records how it ended', async () => {
    const id = await opening('Artisanal Sudoku publishes submission guidelines: contributors are paid');
    await pass(t0, id);
    const [first] = await openVolume(id);
    const ideaId = await ideaOnly(first!.id, t0, { state: 'MERGED' });

    expect(await pass(t0 + REASK_AFTER_MS - HOUR, id)).toEqual([]);
    expect((await openVolume(id)).map((n) => n.id)).toEqual([first!.id]);

    const raised = await pass(t0 + REASK_AFTER_MS + HOUR, id);
    expect(raised).toHaveLength(1);
    expect((await openVolume(id)).map((n) => n.id)).toEqual(raised);
    expect((await attemptsOn(id)).find((a) => a['needId'] === raised[0])).toMatchObject({ method: 'OTHER_SOURCES', previousEnding: 'TURNED_AWAY' });
    expect((await getCandidate(ideaId))!.state).toBe('MERGED');
  });

  it('queued with no specification to launch from, which nothing reads: gets a new idea for the same question and method', async () => {
    const id = await opening('Artisanal Sudoku publishes submission guidelines: contributors are paid');
    await pass(t0, id);
    const [first] = await openVolume(id);
    const ideaId = await ideaOnly(first!.id, t0, { state: 'QUEUED', priority: 'WORTH_DOING' });

    await pass(t0 + REASK_AFTER_MS - HOUR, id);
    expect((await openVolume(id))[0]!.candidateId).toBe(ideaId);
    const later = t0 + REASK_AFTER_MS + HOUR;
    expect((await tracePass(later, id, true)).trace).toMatch(/would be handed to research again/);
    expect((await openVolume(id))[0]!.candidateId).toBe(ideaId);

    expect((await tracePass(later, id)).trace).toMatch(/handed to research again/);
    const [now, ...more] = await openVolume(id);
    expect(more).toEqual([]);
    expect(now!.id).toBe(first!.id);
    expect(now!.nextStep).toBe(first!.nextStep);
    expect(now!.candidateId).not.toBe(ideaId);
    expect((await getCandidate(now!.candidateId!))!.state).toBe('CAPTURED');
    // The old idea can no longer launch beside it.
    expect((await getCandidate(ideaId))!.state).toBe('REJECTED');
    expect((await attemptsOn(id)).map((a) => a['method'])).toEqual(['DIRECT']);
  });

  it('when research refuses the replacement, the idea is put back and no method is used up', async () => {
    const id = await opening('A closed request for proposals');
    await pass(t0, id);
    const [first] = await openVolume(id);
    const ideaId = await ideaOnly(first!.id, t0, { state: 'QUEUED', priority: 'WORTH_DOING' });
    await getDb().run('UPDATE cash_opportunities SET expires_at = ? WHERE id = ?', ['2026-01-05T00:00:00.000Z', id]);
    expect((await tracePass(t0 + 2 * REASK_AFTER_MS, id)).trace).toMatch(/its opening is not worth researching/);
    expect((await openVolume(id)).map((n) => [n.id, n.candidateId])).toEqual([[first!.id, ideaId]]);
    expect((await getCandidate(ideaId))!.state).toBe('QUEUED');
    expect((await attemptsOn(id)).map((a) => a['method'])).toEqual(['DIRECT']);
  });

  it('keeps its place while its idea is ready to take a slot, and never says it is being researched', async () => {
    const id = await opening('Freight loads');
    await pass(t0, id);
    const [first] = await openVolume(id);
    const ideaId = await ideaOnly(first!.id, t0, { state: 'QUEUED', priority: 'WORTH_DOING', judgment: { missionSpec: { objective: 'q' } } });
    const { raised, trace } = await tracePass(t0 + 5 * REASK_AFTER_MS, id);
    expect(raised).toEqual([]);
    expect(trace).toMatch(/buyerVolume: not started yet/);
    expect(trace).not.toMatch(/being researched/);
    expect((await getCandidate(ideaId))!.state).toBe('QUEUED');
  });

  it('reproduces the failure: a backlog of days uses up no method, and every method still searches once it clears', async () => {
    const id = await opening('Renewal by Andersen recruits 1099 window installers');
    let at = t0;
    await pass(at, id);
    const [first] = await openVolume(id);
    await ideaOnly(first!.id, at);
    for (let round = 0; round < MAX_ASKINGS + 2; round += 1) {
      at += 2 * REASK_AFTER_MS;
      await pass(at, id);
    }
    expect((await volumeNeeds(id)).map((n) => n.id)).toEqual([first!.id]);
    expect((await attemptsOn(id)).map((a) => a['method'])).toEqual(['DIRECT']);

    // The backlog clears. Each question's research now runs and finds nothing.
    const searched: string[] = [];
    for (let round = 0; round < MAX_ASKINGS + 2; round += 1) {
      const [open] = await openVolume(id);
      if (!searched.includes(open!.id)) {
        // No question tells its worker of a search that was not made.
        if (searched.length === 0) expect(open!.nextStep).not.toMatch(/earlier attempt|No direct answer/i);
        else expect(open!.nextStep).toMatch(/An earlier attempt ended without an answer: the research finished/);
        searched.push(open!.id);
        await finished(open!.id, at, NOTHING);
      }
      at += 2 * REASK_AFTER_MS;
      await pass(at, id);
    }
    expect(searched).toHaveLength(MAX_ASKINGS);
    expect((await attemptsOn(id)).map((a) => a['method'])).toEqual(['DIRECT', 'OTHER_SOURCES', 'COMPARABLES']);
    // Only now, with all three searched, does it stop.
    expect((await tracePass(at + REASK_AFTER_MS, id)).trace).toMatch(/exhausted/);
  }, 60_000);

  it('a question never given an idea is handed to research after a day; a dry run only says so', async () => {
    const id = await opening('Bardel Entertainment published an open call');
    await pass(t0, id);
    const [first] = await openVolume(id);
    await getDb().run('UPDATE cash_needs SET created_at = ? WHERE id = ?', [iso(t0), first!.id]);
    const later = t0 + REASK_AFTER_MS + HOUR;
    expect((await tracePass(later, id, true)).trace).toMatch(/would be handed to research/);
    expect((await openVolume(id))[0]!.candidateId).toBeNull();

    expect((await tracePass(later, id)).trace).toMatch(/handed to research now/);
    const [now] = await openVolume(id);
    // The same question, now with an idea the pipeline launches; no method was used up.
    expect(now!.id).toBe(first!.id);
    expect((await getCandidate(now!.candidateId!))!.state).toBe('CAPTURED');
    expect(await attemptsOn(id)).toHaveLength(1);
  });

  it('a question research refuses to start says why instead of reading as being researched', async () => {
    const id = await opening('A closed request for proposals');
    await pass(t0, id);
    const [first] = await openVolume(id);
    await getDb().run('UPDATE cash_needs SET created_at = ? WHERE id = ?', [iso(t0), first!.id]);
    await getDb().run('UPDATE cash_opportunities SET expires_at = ? WHERE id = ?', ['2026-01-05T00:00:00.000Z', id]);
    const { trace } = await tracePass(t0 + REASK_AFTER_MS + HOUR, id);
    expect(trace).toMatch(/buyerVolume: never started since .* — its opening is not worth researching/);
    expect(trace).not.toMatch(/being researched/);
    expect(trace).toMatch(/live path questions 0 of/);
  });
});

describe('the buyer-count question names whose purchases are counted', () => {
  it('names the recorded payer, and a single buyer or a listing is never the population', async () => {
    const id = await opening('Artisanal Sudoku publishes submission guidelines: contributors are paid', 'Artisanal Sudoku, a puzzle publication');
    await pass(t0, id);
    const [need] = await openVolume(id);
    expect(need!.nextStep).toContain('The payer recorded for this opening is "Artisanal Sudoku, a puzzle publication"');
    expect(need!.nextStep).toMatch(/One named buyer or one listing is not the population/);
    expect(need!.nextStep).toMatch(/count every buyer of the same deliverable/);
  });

  it('with no payer recorded, asks for the paying population first and invents none', async () => {
    const id = await opening('Coachella 2026 general admission tickets were listed for resale on StubHub at $2,905');
    await pass(t0, id);
    const [need] = await openVolume(id);
    expect(need!.nextStep).toMatch(/^No payer is recorded for this opening: first name, from a source/);
    expect(need!.nextStep).toMatch(/never the seller, the platform or the listing itself/);
    expect(need!.nextStep).not.toMatch(/The payer recorded/);
  });

  it('asks for both figures as numbers and for the list\u2019s date, omissions and duplicates', () => {
    for (const ask of [buyerVolumeAsk(null), buyerVolumeAsk('  '), buyerVolumeAsk('Puzzle magazines')]) {
      expect(ask).toMatch(/count as a whole number beside the kind of buyer/);
      expect(ask).toMatch(/how often one buyer buys this as a number/);
      expect(ask).toMatch(/source and date/);
      expect(ask).toMatch(/leaves out and which it counts twice/);
      expect(ask).toMatch(/lower bound, never the total/);
    }
    expect(buyerVolumeAsk('  ')).toBe(buyerVolumeAsk(null));
    // An answer in the form asked for is one the plan's reader can use.
    expect(readVolume('140 puzzle magazines are listed in the 2026 directory; each buys 2 orders a month.', 30, 'Puzzle magazines')?.buyers).toBe(140);
  });

  it('leaves every other field\u2019s question alone', async () => {
    const id = await opening('Monthly owner reports', 'Property managers');
    await pass(t0, id, ['OFFER_AND_PRICE', 'SETTLES_IN_TIME']);
    const others = (await listNeeds({ projectId, states: ['OPEN'] })).filter((n) => n.opportunityId === id && n.requestKey !== `question:${id}:buyerVolume`);
    expect(others.map((n) => n.requestKey).sort()).toEqual([`question:${id}:revenueRange`, `question:${id}:timeToFirstCash`]);
    for (const n of others) expect(n.nextStep).not.toMatch(/payer recorded|No payer is recorded/);
  });
});
