/**
 * Research-to-plan rehearsal, positive world and workflow (owner's brief, 2026-11-29). The harness, the synthetic
 * outside world and what is and is not mocked are described in tests/fixtures/rehearsal.ts.
 *
 * One isolated world holds the feasible arrangement among five believable alternatives. Brain researches what it asks,
 * the author builds a schedule for every opening Brain's planner holds complete, and the real forecast, committee,
 * independent review and publication decide. Then the workflow: equivalent goal wording, an unfinished promising
 * candidate keeps the search going, a reviewer objection must be resolved, and evidence changed after the check stops
 * the old approval being reused.
 */
import { describe, expect, it } from 'vitest';
import { AUTHOR, REVIEWER, REVISED_SOURCE_DATE, SKEPTIC, VERIFIER, WORDS, WORDS_RESTATED, buildWorld, candidates, construct, contractTerms, record, search, setupRehearsal, submit, synthetic, MATCH, type Attempt, type World } from './fixtures/rehearsal.ts';

setupRehearsal('positive');

let w: World;
let accepted: NonNullable<Awaited<ReturnType<typeof search>>['accepted']>;
let published = '';

const svc = () => import('../server/services/planning/sessionPlanning.ts');

describe('rehearsal: positive world and workflow', () => {
  it('equivalent goal wording is one interpretation: the same terms, the same contract, no new version', async () => {
    const s = await svc();
    const a = await s.readContractTerms(WORDS, new Date('2026-11-30T00:00:00Z'));
    const b = await s.readContractTerms(WORDS_RESTATED, new Date('2026-11-30T00:00:00Z'));
    expect(a).toEqual(b);
    expect(a).toMatchObject({ targetCents: 1_000_000, windowDays: 30, totalSpendCapCents: 100_000, preProofSpendCapCents: 30_000, ownerPhysicalWork: 'FORBIDDEN' });
    w = await buildWorld(candidates());
    const stored = await s.storedTerms(w.goalId);
    expect(stored).toMatchObject({ targetCents: 1_000_000, windowDays: 30, capitalCeilingCents: 100_000, capitalBeforeProofCents: 30_000, ownerPhysicalWork: 'FORBIDDEN', requiredProbability: 0.9 });
    const restated = await s.establishContract({ goalId: w.goalId, words: WORDS_RESTATED, source: { kind: 'OWNER_MESSAGE', ref: 'rehearsal-restated', at: '2026-11-30' }, terms: await contractTerms(WORDS_RESTATED), actor: AUTHOR });
    expect(restated).toMatchObject({ changed: false, invalidated: [] });
    expect(restated.contract.digest).toBe(w.digest);
    record('Interpretation: equivalent goal wording', true, { words: WORDS, restated: WORDS_RESTATED, terms: a, storedGoalTerms: stored, contractVersion: restated.contract.version, contractDigest: restated.contract.digest, restatementChangedContract: restated.changed });
  }, 300_000);

  it('a route that states its own defect is refused at admission, naming the owner constraint it breaks', async () => {
    const s = await svc();
    const declared = candidates().filter((c) => c.declared).map((c) => ({ ...c.route, ...c.declared, title: `${String(c.route['title'])} (declared)` }));
    const r = await s.admitRoutes({ goalId: w.goalId, actor: AUTHOR, routes: declared as never });
    expect(r.filed).toEqual([]);
    expect(r.refused.map((x) => x.rule).sort()).toEqual(['CAPITAL', 'DEADLINE', 'PHYSICAL']);
    expect(r.refused.map((x) => x.why).join(' ')).toMatch(/owner's physical work/);
    record('Admission: declared defects refused', true, { refused: r.refused });
  }, 120_000);

  it('a promising candidate left unfinished keeps the search active: its open questions are queued, never a stop', async () => {
    const s = await svc();
    // One pass: Brain's questions are researched and every complete opening is forecast once; the execution questions
    // the forecast raises are deliberately left unanswered here.
    const first = await search(w, 1);
    expect(first.accepted).toBeNull();
    const audit = w.ids.get('audit')!;
    const open = (await s.openQuestions(w.goalId)).filter((q) => q.opportunityId === audit).map((q) => q.field);
    expect(open).toEqual(expect.arrayContaining(['deliveryCapacity', 'paymentFees', 'executionFixedCosts']));
    const c = await s.continuePlanning(w.goalId);
    expect(c.continuation.status).not.toBe('STOPPED');
    expect(c.continuation.status).not.toBe('STOP_PROPOSED');
    expect(JSON.stringify(c.continuation.actions)).toMatch(/RESEARCH|research/);
    record('Workflow: unfinished candidate keeps the search going', true, { firstPass: first.attempts.map(summary), openQuestionsOnFeasible: open, continuation: { status: c.continuation.status, actions: c.continuation.actions.map((a) => ({ kind: a.kind, state: a.state })) }, queuedResearch: c.queued.research.length });
  }, 900_000);

  it('the search completes: Brain constructs the qualifying arrangement and rejects every defective alternative for its own defect', async () => {
    const s = await svc();
    const result = await search(w);
    const { cardFactsFor, listNeeds } = { ...(await import('../server/repos/cashCardFacts.ts')), ...(await import('../server/repos/cashPortfolio.ts')) };
    const auditId = w.ids.get('audit')!;
    const diag = result.accepted ? null : { facts: (await cardFactsFor(auditId)).map((f) => `${f.field}:${f.kind}`), needs: (await listNeeds({ projectId: w.projectId })).filter((n) => n.opportunityId === auditId).map((n) => `${n.requestKey}:${n.state}:${n.occurrence}`), research: w.research.filter((r) => r.candidate === 'audit').map((r) => `${r.round}:${r.field}:${r.outcome.slice(0, 20)}`) };
    expect(result.accepted, JSON.stringify({ diag, attempts: result.attempts.slice(-8).map((a) => ({ c: a.candidate, s: a.status, lb: a.lowerBound, p: a.problems, g: a.gaps, a: a.arithmetic, l: a.legs })), research: w.research.filter((r) => !r.outcome.startsWith('VERIFIED')) })).not.toBeNull();
    accepted = result.accepted!;
    expect(accepted.candidate).toBe('audit');
    expect(accepted.lowerBound!).toBeGreaterThanOrEqual(0.9);
    // Brain's own arithmetic on the evidence: 10 orders at $1,250; $150 + $200 + $365.50 = $715.50.
    expect(accepted.arithmetic).toMatchObject({ orders: 10, grossCents: 1_250_000, fixedCents: 15_000, deliveryCents: 20_000, feeCents: 36_550, totalCents: 71_550 });
    const trace = accepted.submitted.trace;
    expect(trace.totalSpentCents).toBe(71_550);
    expect(trace.preProofCents).toBeLessThanOrEqual(30_000);
    const last = (key: string) => [...result.attempts].reverse().find((a) => a.candidate === key);
    // Each alternative fails on its own defect, at the stage that owns it.
    expect(last('labels')!.lowerBound!).toBeLessThan(0.9);
    const fitout = w.ids.get('fitout')!;
    expect(last('fitout')!.problems.join(' '), JSON.stringify({ attempts: result.attempts.filter((a) => a.candidate === 'fitout').map((a) => ({ p: a.problems, g: a.gaps, a: a.arithmetic })), facts: (await cardFactsFor(fitout)).map((f) => `${f.field}:${f.kind}:${f.value.slice(0, 60)}`), needs: (await listNeeds({ projectId: w.projectId })).filter((n) => n.opportunityId === fitout).map((n) => `${n.requestKey}:${n.state}`), research: w.research.filter((r) => r.candidate === 'fitout'), links: result.links.get(fitout) })).toMatch(/TOTAL_SPEND_OVER/);
    expect(last('staging')!.problems.join(' ')).toMatch(/owner may do no physical work/);
    expect(result.links.get(w.ids.get('tender')!)!.join(' ')).toMatch(/SETTLES_IN_TIME: 75 days/);
    expect(result.links.get(w.ids.get('translation')!)!.join(' ')).toMatch(/FULFILMENT/);
    expect(w.research.some((r) => r.candidate === 'translation' && r.field === 'fulfillment' && r.outcome.startsWith('UNANSWERED'))).toBe(true);
    const state = await s.planningState(w.goalId);
    record('Positive: construction, forecast and selection', true, {
      research: w.research,
      attempts: result.attempts.map(summary),
      links: Object.fromEntries([...result.links].map(([id, l]) => [w.keyOf.get(id), l])),
      accepted: { ...summary(accepted), cashTrace: trace, legs: accepted.legs, committee: accepted.submitted.brain.revisionEvaluation?.committee?.verdict ?? null, forecastBinding: accepted.submitted.brain.financial?.revisionForecast ?? null },
      currentRevision: state.current?.revisionId,
    });
  }, 1_200_000);

  it('an independent reviewer’s objection must be resolved before publication; then the plan is published as the goal’s qualifying plan', async () => {
    const s = await svc();
    const audit = w.ids.get('audit')!;
    const id = accepted.revisionId;
    await s.recordReview({ goalId: w.goalId, revisionId: id, reviewer: SKEPTIC, verdict: 'REVISE', reasons: 'the complete-order record must be shown to define success as delivered, accepted, settled and unrefunded within this schedule', findings: ['order-success definition'], conditions: [{ opportunityId: audit, link: 'FULFILMENT', basis: 'EVIDENCE', field: 'executionSuccess', why: 'whether the record counts acceptance and refunds inside 5 and 30 days decides the operational bound' }] });
    const blocked = await s.finalizePlan({ goalId: w.goalId, revisionId: id, actor: AUTHOR });
    expect(blocked.published).toBe(false);
    if (!blocked.published) expect(blocked.blockers.join(' ')).toMatch(/unresolved independent review by rehearsal-skeptic/);
    // An approval from another reviewer does not erase the objection.
    await s.recordReview({ goalId: w.goalId, revisionId: id, reviewer: REVIEWER, verdict: 'PASS', reasons: 'recomputed the schedule', findings: [] });
    expect((await s.finalizePlan({ goalId: w.goalId, revisionId: id, actor: AUTHOR })).published).toBe(false);
    const others = [...w.ids.values()].filter((x) => x !== audit).map((x) => ({ opportunityId: x, why: 'set aside in the search (see the attempts record)' }));
    const silent = await submit((await construct(w, audit, others, { parentRevisionId: id })).revision);
    expect(silent.problems.map((p) => p.code)).toContain('REVIEW_CONDITION_UNANSWERED');
    const answered = await submit((await construct(w, audit, others, { parentRevisionId: id, answers: [{ finding: 'order-success definition', resolution: 'the record states DELIVERED_ACCEPTED_SETTLED_NO_REFUND, 5-day turnaround and a 30-day refund window, matching this schedule', condition: 0, decision: 'REBUTTED', records: ['executionSuccess'] }] })).revision);
    expect(answered.problems).toEqual([]);
    expect(answered.brain.financial?.status).toBe('ACCEPTED');
    const child = answered.revision.revisionId;
    await s.recordReview({ goalId: w.goalId, revisionId: child, reviewer: SKEPTIC, verdict: 'PASS', reasons: 'condition answered against executionSuccess', findings: [] });
    await s.recordReview({ goalId: w.goalId, revisionId: child, reviewer: REVIEWER, verdict: 'PASS', reasons: 'recomputed: 10 orders, $12,500 gross, $715.50 costs', findings: [] });
    const final = await s.finalizePlan({ goalId: w.goalId, revisionId: child, actor: AUTHOR });
    const why = final.published ? final.final.qualification.reasons : final.blockers;
    expect(final.published && final.qualifies ? [] : why).toEqual([]);
    const state = await s.planningState(w.goalId);
    expect(state.satisfiesGoal).toBe(true);
    expect(state.goalStatus).toBe('QUALIFYING_PLAN');
    published = child;
    record('Workflow: reviewer objection resolved, publication and completion', true, {
      objectedRevision: id, blockedBy: blocked.published ? null : blocked.blockers, childWithoutAnswer: silent.problems.map((p) => p.code),
      childRevision: child, childDigest: answered.revision.digest, childLowerBound: answered.brain.revisionEvaluation?.financial.probability?.lowerBound,
      reviews: state.reviews.filter((r) => r.revisionId === id || r.revisionId === child).map((r) => ({ revisionId: r.revisionId, reviewer: r.reviewer.id, verdict: r.verdict, reasons: r.reasons, conditions: r.conditions ?? [] })),
      final: { revisionId: state.final?.revisionId, qualifies: final.published && final.qualifies, goalStatus: state.goalStatus, satisfiesGoal: state.satisfiesGoal },
    });
  }, 900_000);

  it('evidence changed after the check makes the old approval unusable, and the re-check judges the new evidence', async () => {
    const s = await svc();
    const audit = w.ids.get('audit')!;
    // The processor publishes a new fee schedule: Brain asks again and the new record arrives through research.
    const { raiseNeed } = await import('../server/services/cash/needs.ts');
    const { questionKey } = await import('../server/services/cash/conditions.ts');
    const raised = await raiseNeed({ projectId: w.projectId, opportunityId: audit, actorRef: 'brain:rehearsal-recheck', blockedAction: 'qualify exact plan', whyItMatters: 'the processor announced a new fee schedule', recommendedPath: 'RESEARCH', setupEffort: 'one look', nextStep: 'Research paymentFees: the current fee schedule', completionCondition: 'The paymentFees is recorded on this card.', requestKey: questionKey(audit, 'paymentFees') });
    expect(raised.ok).toBe(true);
    const q = (await s.openQuestions(w.goalId)).find((one) => one.opportunityId === audit && one.field === 'paymentFees')!;
    const text = 'Synthetic processor fee schedule (revised): 9.9% plus $0.30 per card payment. {"basisPoints":990,"fixedCents":30}';
    const sub = await s.answerResearch({ goalId: w.goalId, needId: q.needId, actor: AUTHOR, method: 'read the revised synthetic fee schedule', claims: [{ claim: text, sourceUrl: synthetic('audit', 'paymentFees-revised'), sourceTitle: 'SYNTHETIC TEST FIXTURE: revised fees', sourcePublisher: 'Rehearsal fixture (not a real business)', sourceDate: REVISED_SOURCE_DATE, evidenceExcerpt: text, evidenceLocator: 'record 2', primarySource: true }] });
    const v = await s.verifyResearch({ goalId: w.goalId, needId: q.needId, verifier: VERIFIER, verdicts: sub.claims.map((c) => ({ claimId: c.claimId, supportsClaim: true, scopeMatch: MATCH, note: 'the fixture states it' })), sufficiency: 'SUFFICIENT' });
    // The verified claim is gated and accepted, but a card's EVIDENCE is never replaced by later EVIDENCE through the
    // research door (`mayReplace`, invariant 17), so the re-asked question lands nothing there. The changed figure is
    // filed as the card's evidence fact citing that claim, the writer the bench uses for newly evidenced figures.
    expect(v.claims[0]!.accepted).toBe(true);
    const researchDoorApplied = v.answered !== null;
    const { recordCardFact } = await import('../server/repos/cashCardFacts.ts');
    await recordCardFact({ projectId: w.projectId, opportunityId: audit, field: 'paymentFees', kind: 'EVIDENCE', value: '{"basisPoints":990,"fixedCents":30}', claimId: sub.claims[0]!.claimId, decidedBy: 'BRAIN' });
    const { forgetKnowledge } = await import('../server/services/quant/knowledge.ts');
    forgetKnowledge();
    const state = await s.planningState(w.goalId);
    expect(state.final).toBeNull();
    expect(state.staleFinal?.revisionId).toBe(published);
    expect(state.satisfiesGoal).toBe(false);
    const again = await s.finalizePlan({ goalId: w.goalId, revisionId: published, actor: AUTHOR });
    expect(again.published).toBe(false);
    // The same schedule re-checked on the new evidence: its fees no longer fit the $1,000 total.
    const others = [...w.ids.values()].filter((x) => x !== audit).map((x) => ({ opportunityId: x, why: 'set aside in the search' }));
    const recheck = await submit((await construct(w, audit, others)).revision);
    expect(recheck.brain.financial?.status).not.toBe('ACCEPTED');
    expect([...recheck.problems.map((p) => p.code), ...(recheck.brain.revisionEvaluation?.gaps ?? [])].join(' ')).toMatch(/TOTAL_SPEND_OVER|total/);
    record('Workflow: changed evidence invalidates the old approval', true, { newEvidence: text, researchDoorApplied, newClaim: sub.claims[0]?.claimId, staleBecause: state.staleBecause, finalizeAgain: again.published ? 'published' : again.blockers, recheck: { revisionId: recheck.revision.revisionId, status: recheck.brain.financial?.status, problems: recheck.problems.map((p) => `${p.code}: ${p.detail}`), gaps: recheck.brain.revisionEvaluation?.gaps } });
  }, 600_000);
});

function summary(a: Attempt) {
  return { candidate: a.candidate, revisionId: a.revisionId, digest: a.digest, status: a.status, lowerBound: a.lowerBound, problems: a.problems, gaps: a.gaps, arithmetic: a.arithmetic };
}



