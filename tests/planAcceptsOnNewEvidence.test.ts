/**
 * OPERATOR:CAPABILITY_BELOW_TARGET:e0cd4cdd75159374 — "The same kinds of evidence stay missing across repeated
 * readings; plans are not accepted despite evidence searches." Goals wst_8338db0c…, wst_293f0dd2…, wst_f5ad874a… and
 * wst_e072389d… read NEEDS_EVIDENCE again and again (gpr_caf077d2…, gpr_50b4afdf…, gpr_0f21f456…) with the same
 * missing categories: calibration, conversion, current demand, economics, market volume, price.
 *
 * The suspicion was that a reading never re-evaluates once the missing evidence lands — that the planner or the
 * integrity gate reads a stale field, or that `notifyPlanReady` judges a held reading instead of the re-read one.
 * These cases take the real path: a goal over a real opening, read through `readGoalPlan`, the missing evidence filed
 * through the real repository (`recordCardFact`), and the plan read again.
 *
 * Finding at eae0675 (not reproduced in scope; no server file changed):
 *   - Re-evaluation works. A plan read NEEDS_EVIDENCE for a missing ECONOMICS link (no direct-costs evidence) reads
 *     that link established on the very next reading once the evidence row exists (`recordCardFact`). With a measured
 *     record of plans like it, the re-read plan is ACCEPTED, the integrity gate (`gateIntegrity` over
 *     `integrityInput`) finds no violation, and the verdict is RECOMMENDABLE. `notifyPlanReady` judges the reading it is
 *     handed, not a held one.
 *   - What keeps it from the owner notice, and keeps the recorded goals at NEEDS_EVIDENCE, is evidence really absent
 *     from the records the planner reads, and no web search supplies it:
 *       conversion (reply rate, close rate, outreach a day) — the portfolio's demand inputs (`goals/portfolio.ts`,
 *         `unestablished`), read only from measured outreach replies and recorded agreements; while any is unmeasured
 *         the portfolio basis is COVERAGE and planReady's EVIDENCE_FOR_ASSUMPTIONS refuses (`domain/planReady.ts`);
 *       calibration — the quant portfolio's defensible range (`quant/portfolio.ts`), unavailable while an input fails
 *         validation; and §95's measured record, read from `goal_plan_readings` × `goal_outcomes` (earlier accepted
 *         plans and what they achieved). Without that record a plan with every link established stayed CANDIDATE_ONLY.
 *
 * Cause (repair F2): `judgeAcceptance` (server/services/goals/plan.ts, the MEASURED_RECORD branch,
 *   `recordMeets = !!m && …`) demanded §95's record even when the goal's words require no likelihood — where, by
 *   F-04 (`RECOMMENDATION_POLICY.requiredProbability`), a plan qualifies on structural soundness and only reports its
 *   probability. No Brain starts with ten finished accepted plans, so a production goal could never be accepted. The
 *   second case reproduces production's state (no goal_plan_readings, no goal_outcomes) and is accepted on structure
 *   once the evidence is filed; the next two show conversion and a stated likelihood still hold it back.
 *     Economics, price, market volume and current demand are research-answerable. The last describe block shows each
 *     of them, one at a time, through the writer a finished evidence search uses (`writeEvidenceAnswerOrWhy`, called
 *     by `applyResearchAnswers`): the link it answers is open before and established on the next reading.
 *   - Review finding F1 (those cases never drove a finished search through `applyResearchAnswers`): the search path is
 *     now driven end to end per category, and one cause on it was reproduced and fixed. When a field already holds a
 *     broader fact and the plan still estimates the exact quantity, `pathResearch` asks it under `estimateQuestionKey`,
 *     and `writeEvidenceAnswerOrWhy` (server/services/cash/answers.ts, `mayReplace(existing, 'EVIDENCE')`) refused every
 *     answer as OUTRANKED by that same broader fact — so the question was re-asked, answered and refused across readings.
 *     An accepted answer to the plan's exact-quantity question now replaces earlier evidence (never a person's), and the
 *     event names the evidence it replaced.
 *   - The recorded rows themselves (gpr_caf077d2…, gpr_50b4afdf…, gpr_0f21f456… and the four goals) are production
 *     data. A repository worker cannot read them, so this file reproduces their categories and does not quote their
 *     link bases.
  */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { getCashMode } from '../server/repos/cashMode.ts';
import { createOpportunity, getOpportunity, updateOpportunity } from '../server/repos/cashPortfolio.ts';
import { recordCardFact } from '../server/repos/cashCardFacts.ts';
import { writeEvidenceAnswerOrWhy } from '../server/services/cash/answers.ts';
import { insertAgreement } from '../server/repos/cashJourney.ts';
import { recordEvent } from '../server/repos/events.ts';
import { createWorkstream, getWorkstream } from '../server/repos/register.ts';
import { setTerms } from '../server/services/goals/decide.ts';
import { setTarget } from '../server/services/goals/target.ts';
import { forgetGoalReadings, listReadings, readGoalPlan, type PlanReading } from '../server/services/goals/plan.ts';
import { notifyPlanReady } from '../server/services/goals/planReady.ts';
import { proveCapabilities } from '../server/services/cash/deliverables/capabilities.ts';
import { CAPTURE_KEY } from '../server/services/cash/tier.ts';
import type { CashOpportunity, ResearchClaim } from '../server/domain/types.ts';
import type { ChainLink } from '../server/services/goals/plan.ts';
import { applyResearchAnswers } from '../server/services/cash/answers.ts';
import { raiseNeed } from '../server/services/cash/needs.ts';
import { estimateQuestionKey, questionKey } from '../server/services/cash/conditions.ts';
import { cardFact } from '../server/repos/cashCardFacts.ts';
import { createRun } from '../server/repos/runs.ts';
import { createFragments, createOrchestration, currentFragments, decideClaim, insertClaims, updateFragment } from '../server/repos/research.ts';
import { launchMission, linkMission, transitionMission } from '../server/repos/russellMissions.ts';
import { createCandidate } from '../server/repos/russellCandidates.ts';
import { setNeedCandidate } from '../server/repos/cashPortfolio.ts';
import { resetFailureMemoryThrottles } from '../server/services/failureMemory/cycles.ts';
import type { Layer } from '../server/domain/types.ts';

let projectId = '';
let userId = '';
let cashModeId = '';
let layer: Layer;
const now = new Date();
const inDays = (n: number) => new Date(now.getTime() + n * 86_400_000).toISOString();

beforeEach(async () => {
  forgetGoalReadings();
  const fixture = await freshProject();
  projectId = fixture.project.id;
  layer = await fixture.layerByName('Discovery Logic');
  resetFailureMemoryThrottles();
  userId = (await createUser({ email: `goal-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
  expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Maximize usable cash over the next few weeks.' })).ok).toBe(true);
  cashModeId = (await getCashMode(projectId))!.id;
});

async function fact(o: CashOpportunity, field: string, value: string): Promise<void> {
  await recordCardFact({ projectId, opportunityId: o.id, field, kind: 'EVIDENCE', value, claimId: `clm_${field}_${o.id}`, decidedBy: 'BRAIN' });
}

/** A qualified, repeatable play, every link evidenced except its direct costs (ECONOMICS) (filed later by the test). */
async function playWithoutCosts(title: string, priceCents: number): Promise<CashOpportunity> {
  const o = await createOpportunity({
    projectId, cashModeId, ownerUserId: userId, title, mechanism: 'PRODUCTIZED_SERVICE', currency: 'USD',
    sourceClaimId: `clm_${Math.random().toString(36).slice(2, 12)}`, opportunitySignal: 'RECURRING_OUTSOURCED_WORK', source: 'A publisher',
    requiredCapabilities: ['PRODUCE_SPREADSHEET'],
  });
  await fact(o, CAPTURE_KEY, 'Sell a monthly report to each buyer.');
  await fact(o, 'payer', 'Property managers');
  await fact(o, 'delivery', 'A spreadsheet Brain produces.');
  await updateOpportunity(o.id, {
    payer: 'Property managers', price_cents: priceCents, offer_scope: 'One monthly report',
    reachable_channel: 'Published business email addresses', buying_signal: 'Posted asking for this report', signal_observed_at: inDays(-3),
    peak_funding_cents: 0, human_hours: 3,
  });
  await fact(o, 'price', `$${priceCents / 100}`);
  await fact(o, 'timeToFirstCash', '7 days');
  await fact(o, 'exposure', '$0');
  await fact(o, 'buyerVolume', '400 property managers are listed in the state directory; each orders monthly.');
  return o;
}

async function goal(amountCents: number): Promise<string> {
  const g = await createWorkstream({ projectId, title: 'Collect cash fast', intent: 'Collect settled cash within the window.', purpose: 'REVENUE_DIRECT', createdByUserId: userId });
  await setTerms(g.id, { dueAt: inDays(30), ownerUserId: userId }, `person:${userId}`);
  const set = await setTarget({ goal: (await getWorkstream(g.id))!, metric: 'SETTLED_CASH', amountCents, currency: 'USD', projectId, capitalCeilingCents: null, hoursCeiling: 200, now: new Date(now.getTime() - 60_000) });
  expect(set.ok).toBe(true);
  return g.id;
}

/** Forty earlier accepted plans, every one achieved: the measured record ("calibration") §95 reads. */
async function measuredRecord(): Promise<void> {
  const history = await createWorkstream({ projectId, title: 'history', intent: 'history', purpose: 'REVENUE_DIRECT', createdByUserId: userId });
  const at = new Date(now.getTime() - 86_400_000).toISOString();
  for (let i = 0; i < 40; i += 1) {
    await getDb().run(
      `INSERT INTO goal_plan_readings (id, workstream_id, digest, scenario_model_id, scenario_run_id, verdict, chosen_strategy, strategies, next_test, forecast, created_at) VALUES (?, ?, ?, NULL, NULL, 'RECOMMENDABLE', NULL, '[]', NULL, NULL, ?)`,
      [`gpr_hist_${i}_${projectId}`, history.id, `d${i}`, at],
    );
    await getDb().run(
      `INSERT INTO goal_outcomes (id, workstream_id, reading_id, kind, achieved_cents, target_cents, detail, observed_at) VALUES (?, ?, ?, 'ACHIEVED', 100, 100, '{}', ?)`,
      [`gou_hist_${i}_${projectId}`, history.id, `gpr_hist_${i}_${projectId}`, at],
    );
  }
}

async function adopt(goalId: string): Promise<void> {
  await recordEvent({
    projectId, entityType: 'PROJECT', entityId: `opd_${Math.random().toString(16).slice(2, 10)}`, eventType: 'OPERATOR_DECISION',
    payload: {
      input: {
        kind: 'ADOPT_PLAN', goalId, question: 'Adopt the accepted plan?',
        options: [{ action: 'Execute the accepted plan as it stands' }, { action: 'Keep constructing' }], chosen: 0,
        prediction: { outcome: 'the target collected by the deadline', probability: 0.9, horizonDays: 30 },
      },
      challenge: { verdict: 'PROCEED', model: 'qwen', reasons: 'The evidence holds.', hiddenAssumptions: [], missingVariables: [], strongerAlternative: null },
      committedAt: new Date().toISOString(),
    },
  });
}

const missingLinks = (r: PlanReading) => (r.strategies.find((s) => s.key === r.chosen)?.links ?? []).filter((l) => !l.ok).map((l) => l.link);

describe('a plan read NEEDS_EVIDENCE is read again once its missing evidence exists', () => {
  it('reads the filed economics evidence and is ACCEPTED; the owner notice still waits on measured conversion', async () => {
    await proveCapabilities();
    await measuredRecord();
    const o = await playWithoutCosts('Agreed monthly reports', 400_000);
    await insertAgreement({ projectId, opportunityId: o.id, amountCents: 1_200_000, currency: 'USD', deliverable: 'reports', acceptanceCondition: 'delivered', evidenceKind: 'WRITTEN_ACCEPTANCE', evidenceRef: 'email-9', recordedBy: 'PERSON', requestKey: `agree-${o.id}` });
    const id = await goal(1_000_000);

    const before = (await readGoalPlan({ goalId: id, evaluations: 2_000 }))!;
    expect(before.verdict).toBe('NEEDS_EVIDENCE');
    expect(before.acceptance.status).not.toBe('ACCEPTED');
    expect(missingLinks(before)).toContain('ECONOMICS');
    expect((await notifyPlanReady(id, before)).status).toBe('NOT_READY');

    await fact(o, 'directCosts', '$20');
    const after = (await readGoalPlan({ goalId: id, evaluations: 2_000 }))!;
    expect(missingLinks(after)).not.toContain('ECONOMICS');
    expect(after.acceptance.status).toBe('ACCEPTED');
    expect(after.integrity ?? []).toEqual([]);
    expect(after.verdict).toBe('RECOMMENDABLE');

    // The owner notice is judged on the re-read reading (no held reading stands in for it), and refuses it on the one
    // condition only measured operations answer: the portfolio's conversion inputs. That is the evidence still absent.
    await adopt(id);
    const notified = await notifyPlanReady(id, after);
    expect(notified.status).toBe('NOT_READY');
    expect(notified.conditions?.EVIDENCE_FOR_ASSUMPTIONS).toMatch(/coverage, not a probability on evidence/);
    expect(after.portfolio?.basis).toBe('COVERAGE');
    const unestablished = after.portfolio?.demand?.find((d) => d.opportunityId === o.id)?.unestablished ?? [];
    expect(unestablished).toEqual(expect.arrayContaining(['reply rate', 'close rate']));
    expect(unestablished).not.toContain('direct costs');
    expect((after.portfolio?.missing ?? []).join(' ')).toMatch(/calibration is unavailable/);
  }, 120_000);

  it('without a measured record of plans like it — production\'s state — the plan is ACCEPTED on structure once the evidence is filed', async () => {
    // No goal_plan_readings or goal_outcomes rows: production's state when gpr_caf077d2…, gpr_50b4afdf… and
    // gpr_0f21f456… read NEEDS_EVIDENCE — no Brain has ten finished accepted plans when it starts. The goal's words state
    // no likelihood, so §95's record is reported, not required (F-04). Conversion is answered by the buyer's own written
    // acceptance, recorded through the journey repository as an operation records it — not a planner row.
    await proveCapabilities();
    const o = await playWithoutCosts('Monthly reports', 400_000);
    await insertAgreement({ projectId, opportunityId: o.id, amountCents: 1_200_000, currency: 'USD', deliverable: 'reports', acceptanceCondition: 'delivered', evidenceKind: 'WRITTEN_ACCEPTANCE', evidenceRef: 'email-9', recordedBy: 'PERSON', requestKey: `agree-${o.id}` });
    const id = await goal(1_000_000);
    expect(await getDb().get<{ n: number }>('SELECT COUNT(*) AS n FROM goal_outcomes')).toMatchObject({ n: 0 });
    expect(await getDb().get<{ n: number }>('SELECT COUNT(*) AS n FROM goal_plan_readings')).toMatchObject({ n: 0 });

    const before = (await readGoalPlan({ goalId: id, evaluations: 2_000, persist: true }))!;
    expect(before.verdict).toBe('NEEDS_EVIDENCE');
    expect(before.acceptance.status).not.toBe('ACCEPTED');
    expect(missingLinks(before)).toContain('ECONOMICS');
    expect(before.measuredChance).toBeNull();

    await fact(o, 'directCosts', '$20');
    const after = (await readGoalPlan({ goalId: id, evaluations: 2_000, persist: true }))!;
    expect(missingLinks(after)).not.toContain('ECONOMICS');
    expect(after.measuredChance).toBeNull();
    expect(after.acceptance.required).toBeNull();
    expect(after.acceptance.status).toBe('ACCEPTED');
    // Accepted on structure: no probability is claimed, and the sentence says why none is stated.
    expect(after.acceptance.probability).toBeNull();
    expect(after.acceptance.sentence).toMatch(/requires no likelihood/);
    expect(after.integrity ?? []).toEqual([]);
    expect(after.verdict).toBe('RECOMMENDABLE');
    // As production records it: the persisted gpr row of the re-read plan is the accepted one, and the earlier row
    // stays the NEEDS_EVIDENCE reading it was (history is not rewritten).
    const rows = await listReadings(id);
    expect(rows.map((one) => one.verdict)).toEqual(['NEEDS_EVIDENCE', 'RECOMMENDABLE']);
    expect(JSON.parse(rows[0]!.forecast!).acceptance.status).not.toBe('ACCEPTED');
    expect(JSON.parse(rows[1]!.forecast!).acceptance.status).toBe('ACCEPTED');
  }, 120_000);

  it('the bar is not lowered: with no record and conversion unmeasured, the costed plan stays NEEDS_EVIDENCE', async () => {
    await proveCapabilities();
    const o = await playWithoutCosts('Monthly reports', 400_000);
    await fact(o, 'directCosts', '$20');
    const id = await goal(1_000_000);
    const reading = (await readGoalPlan({ goalId: id, evaluations: 2_000 }))!;
    // Nobody knows how many buyers would agree: conversion is evidence absent, and structure is not complete without it.
    expect(missingLinks(reading)).toContain('CONVERSION');
    expect(missingLinks(reading)).not.toContain('ECONOMICS');
    expect(reading.acceptance.status).not.toBe('ACCEPTED');
    expect(reading.verdict).toBe('NEEDS_EVIDENCE');
    expect((await notifyPlanReady(id, reading)).status).toBe('NOT_READY');
  }, 120_000);

  it('a goal that states a required likelihood still needs the measured record: structure alone does not meet a stated 90%', async () => {
    await proveCapabilities();
    const o = await playWithoutCosts('Monthly reports', 400_000);
    await insertAgreement({ projectId, opportunityId: o.id, amountCents: 1_200_000, currency: 'USD', deliverable: 'reports', acceptanceCondition: 'delivered', evidenceKind: 'WRITTEN_ACCEPTANCE', evidenceRef: 'email-9', recordedBy: 'PERSON', requestKey: `agree-${o.id}` });
    const g = await createWorkstream({ projectId, title: 'Collect cash fast', intent: 'Collect settled cash within the window with a 90% chance of reaching the target.', purpose: 'REVENUE_DIRECT', createdByUserId: userId });
    await setTerms(g.id, { dueAt: inDays(30), ownerUserId: userId }, `person:${userId}`);
    expect((await setTarget({ goal: (await getWorkstream(g.id))!, metric: 'SETTLED_CASH', amountCents: 1_000_000, currency: 'USD', projectId, capitalCeilingCents: null, hoursCeiling: 200, now: new Date(now.getTime() - 60_000) })).ok).toBe(true);
    await fact(o, 'directCosts', '$20');
    const reading = (await readGoalPlan({ goalId: g.id, evaluations: 2_000 }))!;
    expect(missingLinks(reading)).not.toContain('ECONOMICS');
    expect(reading.acceptance.required).toBe(0.9);
    expect(reading.acceptance.status).not.toBe('ACCEPTED');
    expect(reading.verdict).toBe('NEEDS_EVIDENCE');
  }, 120_000);
});

/*
 * Every research-answerable category the deficiency names (dfx_95c76e385169: price, market volume, current demand,
 * economics), one at a time, filed through the writer a finished evidence search uses (`writeEvidenceAnswerOrWhy`, the
 * one `applyResearchAnswers` calls) rather than written straight onto the card. Each case withholds exactly one
 * category from an otherwise evidenced play, reads the plan with that chain link open, files a gated, dated research
 * claim answering it, and reads the plan again. Conversion and calibration are not here: no research claim answers
 * them (measured outreach and §95's record do), and the cases above show what they hold back.
 */
type Withheld = 'price' | 'buyerVolume' | 'buyingEvidence' | 'directCosts';

const LINK_FOR: Readonly<Record<Withheld, ChainLink>> = {
  price: 'OFFER_AND_PRICE',
  buyerVolume: 'MARKET_VOLUME',
  buyingEvidence: 'CURRENT_DEMAND',
  directCosts: 'ECONOMICS',
};

/** What an evidence search came back with for this field: a gated, sourced and dated claim. */
const ANSWER: Readonly<Record<Withheld, string>> = {
  price: 'Property managers pay $4,000 for one monthly portfolio report.',
  buyerVolume: '400 property managers are listed in the state directory; each orders a report monthly.',
  buyingEvidence: 'A property manager posted asking for a monthly portfolio report this week.',
  directCosts: 'Producing one monthly report costs $20 in data fees.',
};

function claimFor(field: Withheld): ResearchClaim {
  const sourceDate = inDays(-2).slice(0, 10);
  return {
    id: `clm_search_${field}_${Math.random().toString(36).slice(2, 10)}`, claim: ANSWER[field], claimType: 'FACT',
    sourceUrl: `https://example.test/${field}`, sourceTitle: field, sourcePublisher: 'A publisher', sourceDate, retrievedAt: sourceDate,
    evidenceExcerpt: ANSWER[field], evidenceLocator: 'p1', primarySource: true,
  } as unknown as ResearchClaim;
}

/** An evidenced, repeatable play with exactly one research-answerable category left open. */
async function playWithout(withheld: Withheld): Promise<CashOpportunity> {
  const o = await createOpportunity({
    projectId, cashModeId, ownerUserId: userId, title: `Monthly reports without ${withheld}`, mechanism: 'PRODUCTIZED_SERVICE', currency: 'USD',
    sourceClaimId: `clm_${Math.random().toString(36).slice(2, 12)}`, opportunitySignal: 'RECURRING_OUTSOURCED_WORK', source: 'A publisher',
    requiredCapabilities: ['PRODUCE_SPREADSHEET'],
  });
  await fact(o, CAPTURE_KEY, 'Sell a monthly report to each buyer.');
  await fact(o, 'payer', 'Property managers');
  await fact(o, 'delivery', 'A spreadsheet Brain produces.');
  await updateOpportunity(o.id, {
    // The card carries a price either way; withheld, nothing shows buyers pay it, so it is a guess, not evidence.
    payer: 'Property managers', price_cents: 400_000, offer_scope: 'One monthly report', reachable_channel: 'Published business email addresses', peak_funding_cents: 0, human_hours: 3,
    ...(withheld === 'buyingEvidence' ? {} : { buying_signal: 'Posted asking for this report', signal_observed_at: inDays(-3) }),
  });
  if (withheld !== 'price') await fact(o, 'price', '$4000');
  if (withheld !== 'buyerVolume') await fact(o, 'buyerVolume', ANSWER.buyerVolume);
  if (withheld !== 'directCosts') await fact(o, 'directCosts', '$20');
  await fact(o, 'timeToFirstCash', '7 days');
  await fact(o, 'exposure', '$0');
  return o;
}

/** The chain links any strategy holding this opening reads as not established. */
const openLinks = (r: PlanReading, opportunityId: string): ChainLink[] =>
  [...new Set(r.strategies.filter((s) => s.opportunityIds.includes(opportunityId)).flatMap((s) => s.links.filter((l) => !l.ok).map((l) => l.link)))];

describe('each research-answerable category the deficiency names is read again once an evidence search answers it', () => {
  it.each(['price', 'buyerVolume', 'buyingEvidence', 'directCosts'] as const)('%s', async (withheld) => {
    await proveCapabilities();
    const o = await playWithout(withheld);
    // An agreement establishes the offer and price by itself, so the price case runs without one.
    if (withheld !== 'price') {
      await insertAgreement({ projectId, opportunityId: o.id, amountCents: 400_000, currency: 'USD', deliverable: 'reports', acceptanceCondition: 'delivered', evidenceKind: 'WRITTEN_ACCEPTANCE', evidenceRef: 'email-9', recordedBy: 'PERSON', requestKey: `agree-${o.id}` });
    }
    const id = await goal(1_000_000);
    const link = LINK_FOR[withheld];

    const before = (await readGoalPlan({ goalId: id, evaluations: 2_000 }))!;
    expect(before.verdict).not.toBe('RECOMMENDABLE');
    expect(openLinks(before, o.id)).toContain(link);

    // The search's answer, through the writer applyResearchAnswers uses: it lands, or says why it did not.
    expect(await writeEvidenceAnswerOrWhy({ opportunity: (await getOpportunity(o.id))!, field: withheld, claim: claimFor(withheld), needId: null })).toBe(true);
    forgetGoalReadings();

    const after = (await readGoalPlan({ goalId: id, evaluations: 2_000 }))!;
    expect(openLinks(after, o.id)).not.toContain(link);
  }, 120_000);
});

/*
 * The search itself, end to end (review finding F1: the cases above call the writer, never the pass a finished search
 * goes through). Each category is asked the way the plan asks it — a need under `questionKey(opening, field)` for the
 * field `pathResearch` raises for that chain link (OFFER_AND_PRICE asks `revenueRange`, not `price`) — its research
 * runs as a mission whose fragment the gate accepted, and `applyResearchAnswers` (the one pass a finished search's
 * answers reach a card through) carries the accepted claim across. The plan is then read again. A cause anywhere on
 * that path — the need's field not rebuilt (`fieldOf`), the claim screened out, written under a field or kind the
 * planner does not read — leaves the link open here.
 */
const SEARCH_FIELD: Readonly<Record<Withheld, string>> = {
  price: 'revenueRange',
  buyerVolume: 'buyerVolume',
  buyingEvidence: 'buyingEvidence',
  directCosts: 'directCosts',
};

/** A need raised exactly as the plan raises it, with the idea its research runs under. */
async function askedByThePlan(opportunityId: string, field: string, requestKey: string = questionKey(opportunityId, field)): Promise<string> {
  const raised = await raiseNeed({
    projectId, opportunityId, actorRef: 'BRAIN', blockedAction: 'The path to money', whyItMatters: 'A goal plan rests on this opening.', recommendedPath: `Research the ${field}.`,
    setupEffort: 'One bounded look.', nextStep: `Research the ${field}.`, completionCondition: `The ${field} is recorded on this card.`, blocksState: 'EXECUTING', requestKey,
  });
  if (!raised.ok) throw new Error(raised.reason);
  const idea = await createCandidate({ projectId, title: `q ${field}`, statement: `Research the ${field}.` });
  await setNeedCandidate(raised.value.id, idea.id);
  return raised.value.id;
}

/** That need's research, finished: one fragment the gate accepted, carrying one accepted, sourced and dated claim. */
async function searchFinished(needId: string, claim: string): Promise<void> {
  const need = (await getDb().get<{ candidate_id: string; next_step: string }>('SELECT candidate_id, next_step FROM cash_needs WHERE id = ?', [needId]))!;
  const run = await createRun({ projectId, layerId: layer.id, runType: 'FOUNDATION', status: 'PLANNED', provider: 'WORKER', prompt: need.next_step });
  const orchestration = await createOrchestration({ projectId, layerId: layer.id, runId: run.id, title: need.next_step, assignment: need.next_step, provider: 'WORKER', autoApprove: false });
  await createFragments([
    {
      orchestrationId: orchestration.id, projectId, layerId: layer.id, geography: 'the market', requiredEvidence: [{ id: 'lane', description: 'a published source', necessity: 'REQUIRED' }],
      acceptableSourceTypes: ['published pages'], excludedSourceTypes: [], completionCriteria: ['a passage'], minIndependentSources: 1, maxRepairs: 2, fragmentIndex: 0, fragmentKey: 'q', question: need.next_step, dependsOn: [], attempt: 1,
    },
  ] as unknown as Parameters<typeof createFragments>[0]);
  const [fragment] = await currentFragments(orchestration.id);
  await updateFragment(fragment!.id, { status: 'ACCEPTED', completedAt: new Date().toISOString(), blockedReason: null });
  const sourceDate = inDays(-2).slice(0, 10);
  const inserted = await insertClaims([
    {
      orchestrationId: orchestration.id, fragmentId: fragment!.id, passId: null, passKey: 'BROAD_SCAN' as const, claim, sourceUrl: 'https://example.test/page', sourceTitle: 'A page', sourcePublisher: 'Org',
      sourceDate, evidenceExcerpt: claim, evidenceLocator: 'body', evidenceLane: 'lane', retrievedAt: sourceDate, confidence: 0.9, validationState: 'SOURCED' as const, validationDetail: null, sourced: true, claimType: 'SOURCED_FACT' as const, contentHash: `${needId}|${claim}`,
    },
  ] as never);
  for (const c of inserted) await decideClaim(c.id, { accepted: true });
  const { mission } = await launchMission({ projectId, layerId: layer.id, visibility: 'SHARED', objective: need.next_step, whyNow: 'w', idempotencyKey: `m:${orchestration.id}`, candidateId: need.candidate_id });
  await linkMission({ missionId: mission.id, orchestrationId: orchestration.id });
  await transitionMission({ missionId: mission.id, from: 'PLANNED', to: 'RUNNING' });
  await transitionMission({ missionId: mission.id, from: 'RUNNING', to: 'DONE' });
}

describe('each research-answerable category is established by a finished evidence search, through applyResearchAnswers', () => {
  it.each(['price', 'buyerVolume', 'buyingEvidence', 'directCosts'] as const)('%s', async (withheld) => {
    await proveCapabilities();
    const o = await playWithout(withheld);
    if (withheld !== 'price') {
      await insertAgreement({ projectId, opportunityId: o.id, amountCents: 400_000, currency: 'USD', deliverable: 'reports', acceptanceCondition: 'delivered', evidenceKind: 'WRITTEN_ACCEPTANCE', evidenceRef: 'email-9', recordedBy: 'PERSON', requestKey: `agree-${o.id}` });
    }
    const id = await goal(1_000_000);
    const link = LINK_FOR[withheld];
    const field = SEARCH_FIELD[withheld];

    const before = (await readGoalPlan({ goalId: id, evaluations: 2_000 }))!;
    expect(openLinks(before, o.id)).toContain(link);

    const needId = await askedByThePlan(o.id, field);
    await searchFinished(needId, ANSWER[withheld]);
    const applied = await applyResearchAnswers(projectId);
    // The finished search's answer reached the card, on the field the plan asked, and closed the question.
    expect(applied.unanswered.filter((u) => u.needId === needId)).toEqual([]);
    expect(applied.applied.map((a) => [a.needId, a.field])).toContainEqual([needId, field]);
    const state = await getDb().get<{ state: string }>('SELECT state FROM cash_needs WHERE id = ?', [needId]);
    expect(state?.state).toBe('RESOLVED');
    forgetGoalReadings();

    const after = (await readGoalPlan({ goalId: id, evaluations: 2_000 }))!;
    expect(openLinks(after, o.id)).not.toContain(link);
  }, 120_000);
});

/*
 * The plan's second way of asking (pathResearch, production 2026-12-01): when the card's field already holds a broader
 * fact and the plan under review still ESTIMATES the exact quantity that field stands for, the exact quantity is asked
 * under its own key (`estimateQuestionKey`), and the need's completion condition is "a source establishing the exact
 * quantity the plan estimates is recorded as this card's <field>". Its answer reaches the card through the same writer —
 * which refused to let evidence replace evidence (`mayReplace`: EVIDENCE over EVIDENCE is false), so every such answer
 * was OUTRANKED by the very fact the plan had said does not establish the quantity. The need was re-asked with a new
 * method, answered, refused again: the same evidence stayed missing across repeated readings despite the searches.
 */
describe("the plan's exact-quantity question is answered onto the field it asked about", () => {
  it('an accepted answer to an estimate question replaces the broader evidence the plan said does not establish it', async () => {
    const o = await playWithoutCosts('Route postcards', 400_000);
    const broad = await cardFact(o.id, 'buyerVolume');
    expect(broad?.kind).toBe('EVIDENCE');

    const needId = await askedByThePlan(o.id, 'buyerVolume', estimateQuestionKey(o.id, 'buyerVolume', 'route homes'));
    const exact = 'The carrier route serves 2,140 homes, each of which can be mailed weekly.';
    await searchFinished(needId, exact);
    const applied = await applyResearchAnswers(projectId);

    expect(applied.unanswered.filter((u) => u.needId === needId)).toEqual([]);
    expect(applied.applied.map((a) => [a.needId, a.field])).toContainEqual([needId, 'buyerVolume']);
    const now = await cardFact(o.id, 'buyerVolume');
    expect(now?.kind).toBe('EVIDENCE');
    expect(now?.value).toBe(exact);
    expect(now?.claimId).not.toBe(broad?.claimId);
    expect((await getDb().get<{ state: string }>('SELECT state FROM cash_needs WHERE id = ?', [needId]))?.state).toBe('RESOLVED');
    // Not silent (invariant 17): the event that records the answer names the evidence it replaced.
    const event = await getDb().get<{ detail: string }>(`SELECT detail FROM cash_events WHERE opportunity_id = ? AND kind = 'CASH_CARD_ANSWERED' ORDER BY rowid DESC LIMIT 1`, [o.id]);
    expect(JSON.parse(event!.detail).replacedClaimId).toBe(broad?.claimId);
  }, 120_000);

  it("a person's answer still outranks research, and a plain field question never replaces evidence", async () => {
    const o = await playWithoutCosts('Route postcards', 400_000);
    await recordCardFact({ projectId, opportunityId: o.id, field: 'directCosts', kind: 'PERSON', value: '$15', claimId: null, decidedBy: userId });
    const byPerson = await askedByThePlan(o.id, 'directCosts', estimateQuestionKey(o.id, 'directCosts', 'cost per report'));
    await searchFinished(byPerson, 'Producing one monthly report costs $20 in data fees.');
    const plain = await askedByThePlan(o.id, 'buyerVolume');
    await searchFinished(plain, '9,000 property managers are listed nationally.');
    const before = await cardFact(o.id, 'buyerVolume');

    const applied = await applyResearchAnswers(projectId);
    expect(applied.applied.map((a) => a.needId)).not.toContain(byPerson);
    expect(applied.applied.map((a) => a.needId)).not.toContain(plain);
    expect((await cardFact(o.id, 'directCosts'))?.kind).toBe('PERSON');
    expect((await cardFact(o.id, 'buyerVolume'))?.claimId).toBe(before?.claimId);
  }, 120_000);
});
