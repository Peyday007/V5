/**
 * Research-system release 04, F-12: accepted-but-unconsumed evidence is detected on the research path, not only on the
 * planning path. After `applyResearchAnswers` (the one pass research answers reach a card through), a claim the gate
 * accepted for a decision-critical field of an opening that the card did not take, with no reason recorded, is a
 * broken handoff and is DETECTED in the failure memory. Evidence the field legitimately refused (a buying signal with
 * no date) is reported with its reason; evidence tied to no opening's field is retained for reuse — neither is noise.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { createRun } from '../server/repos/runs.ts';
import { createFragments, createOrchestration, currentFragments, decideClaim, insertClaims, updateFragment } from '../server/repos/research.ts';
import { launchMission, linkMission, transitionMission } from '../server/repos/russellMissions.ts';
import { createCandidate } from '../server/repos/russellCandidates.ts';
import { setNeedCandidate } from '../server/repos/cashPortfolio.ts';
import { applyResearchAnswers } from '../server/services/cash/answers.ts';
import { capture } from '../server/services/cash/opportunities.ts';
import { raiseNeed } from '../server/services/cash/needs.ts';
import { questionKey } from '../server/services/cash/conditions.ts';
import { flushChecks } from '../server/repos/failureMemory.ts';
import { resetFailureMemoryThrottles } from '../server/services/failureMemory/cycles.ts';
import type { Layer } from '../server/domain/types.ts';

let projectId = '';
let userId = '';
let layer: Layer;

beforeEach(async () => {
  const fixture = await freshProject();
  projectId = fixture.project.id;
  layer = await fixture.layerByName('Discovery Logic');
  resetFailureMemoryThrottles();
  userId = (await createUser({ email: `fm-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
  expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Maximize additional usable cash.' })).ok).toBe(true);
});

async function opening(title: string): Promise<string> {
  const captured = await capture({ projectId, actorRef: userId, ownerUserId: userId, title, mechanism: 'EXPLICIT_PAID_REQUEST', currency: 'USD' });
  if (!captured.ok) throw new Error(captured.reason);
  return captured.value.id;
}

/** A question raised on one field of an opening (or on no opening), with the idea its research runs under. */
async function question(opportunityId: string | null, key: string, field: string): Promise<string> {
  const raised = await raiseNeed({ projectId, opportunityId, actorRef: 'BRAIN', blockedAction: `establish ${field}`, whyItMatters: 'w', recommendedPath: 'r', setupEffort: 's', nextStep: `What is the ${field}?`, completionCondition: 'c', requestKey: key });
  if (!raised.ok) throw new Error(raised.reason);
  const idea = await createCandidate({ projectId, title: `q ${key}`, statement: 's' });
  await setNeedCandidate(raised.value.id, idea.id);
  return raised.value.id;
}

/** A finished mission for that idea, whose fragment the gate accepted with these claims. */
async function researched(needId: string, claims: { claim: string; observedOn: string | null }[]): Promise<void> {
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
  const inserted = await insertClaims(
    claims.map((one) => ({
      orchestrationId: orchestration.id, fragmentId: fragment!.id, passId: null, passKey: 'BROAD_SCAN' as const, claim: one.claim, sourceUrl: 'https://example.test/page', sourceTitle: 'A page', sourcePublisher: 'Org',
      sourceDate: one.observedOn, evidenceExcerpt: one.claim, evidenceLocator: 'body', evidenceLane: 'lane', retrievedAt: null, confidence: 0.9, validationState: 'SOURCED' as const, validationDetail: null, sourced: true, claimType: 'SOURCED_FACT' as const, contentHash: `${needId}|${one.claim}`,
    })) as never,
  );
  for (const c of inserted) await decideClaim(c.id, { accepted: true });
  const { mission } = await launchMission({ projectId, layerId: layer.id, visibility: 'SHARED', objective: need.next_step, whyNow: 'w', idempotencyKey: `m:${orchestration.id}`, candidateId: need.candidate_id });
  await linkMission({ missionId: mission.id, orchestrationId: orchestration.id });
  await transitionMission({ missionId: mission.id, from: 'PLANNED', to: 'RUNNING' });
  await transitionMission({ missionId: mission.id, from: 'RUNNING', to: 'DONE' });
}

async function detections() {
  await flushChecks();
  return getDb().all<{ kind: string; cycle: string; work_ref: string | null; detail: string | null }>(
    `SELECT kind, cycle, work_ref, detail FROM failure_events WHERE check_id = 'ACCEPTED_EVIDENCE_CONSUMED' AND kind = 'DETECTED'`,
    [],
  );
}

async function invocations(): Promise<number> {
  await flushChecks();
  const row = await getDb().get<{ n: number | null }>(`SELECT SUM(occurrences) AS n FROM failure_events WHERE check_id = 'ACCEPTED_EVIDENCE_CONSUMED' AND kind = 'CHECKED' AND cycle = 'RESEARCH'`, []);
  return Number(row?.n ?? 0);
}

describe('accepted-but-unconsumed evidence on the research path (F-12)', () => {
  it('detects accepted evidence for an opening\'s field that the card did not take with no reason, once', async () => {
    const id = await opening('A county needs parcel searches');
    // `cashDates` is a card field that research can be asked about and that no writer takes (no column, not an engine
    // field): the gate accepts the answer and the card silently drops it.
    const need = await question(id, questionKey(id, 'cashDates'), 'cashDates');
    await researched(need, [{ claim: 'The county pays invoices net 30 after acceptance.', observedOn: '2026-11-01' }]);
    const first = await applyResearchAnswers(projectId);
    expect(first.applied).toEqual([]);
    const found = await detections();
    expect(found).toHaveLength(1);
    expect(found[0]!).toMatchObject({ cycle: 'RESEARCH', work_ref: need });
    expect(found[0]!.detail).toMatch(/cashDates/);
    // The next tick reads the same rows: the same broken handoff is not written again.
    await applyResearchAnswers(projectId);
    expect(await detections()).toHaveLength(1);
    // Nor after a restart (the per-process memory is gone; the row already written is the record).
    resetFailureMemoryThrottles();
    await applyResearchAnswers(projectId);
    expect(await detections()).toHaveLength(1);
  });

  it('records a legitimate refusal with its reason and retained evidence as neither a defect nor noise', async () => {
    const id = await opening('A firm wants bookkeeping');
    // A buying signal must carry the date its source printed; an undated one is refused with that reason.
    const signal = await question(id, questionKey(id, 'buyingEvidence'), 'buyingEvidence');
    await researched(signal, [{ claim: 'Firms in the county post requests for bookkeeping help.', observedOn: null }]);
    // A question tied to no opening: what it found is kept for reuse, not owed to any card.
    const general = await question(null, 'causal-reply-rate', 'reply rate');
    await researched(general, [{ claim: 'Cold email reply rates average 5%.', observedOn: '2026-10-01' }]);
    const out = await applyResearchAnswers(projectId);
    const refused = out.unanswered.find((u) => u.needId === signal);
    expect(refused?.state).toBe('NO_SUPPORT');
    expect(refused?.detail).toMatch(/date/);
    expect(await detections()).toHaveLength(0);
    // The check ran on the research path (it is invoked, not merely silent).
    expect(await invocations()).toBeGreaterThan(0);
  });

  it('classifies accepted claims owed to no question or field as RETAINED (reported), and keeps DETECTED for an owed field', async () => {
    const id = await opening('A clinic wants appointment reminders');
    const need = await question(id, questionKey(id, 'payer'), 'payer');
    // Two accepted claims answer the payer: the card takes one; the other is owed to no open question or field.
    await researched(need, [
      { claim: 'Independent dental clinics pay for appointment reminder services.', observedOn: '2026-11-01' },
      { claim: 'Physiotherapy practices also buy appointment reminder services.', observedOn: '2026-11-02' },
    ]);
    const out = await applyResearchAnswers(projectId);
    expect(out.applied).toHaveLength(1);
    expect(out.retained).toEqual([{ needId: need, opportunityId: id, claimIds: [expect.any(String)] }]);
    expect(out.retained![0]!.claimIds[0]).not.toBe(out.applied[0]!.claimId);
    expect(await detections()).toHaveLength(0);
    // The check itself: owed to no field is RETAINED (reported, not a defect); owed to a field and untaken is DETECTED.
    const { checkAcceptedConsumed } = await import('../server/domain/failureMemory.ts');
    expect(checkAcceptedConsumed({ needId: need, acceptedClaims: 1, applied: false, unanswered: null, expectedField: null, opportunityId: id })).toMatchObject({ outcome: 'RETAINED' });
    expect(checkAcceptedConsumed({ needId: need, acceptedClaims: 1, applied: false, unanswered: null, expectedField: 'payer', opportunityId: id })).toMatchObject({ outcome: 'DETECTED', classification: 'BROKEN_SOFTWARE_OR_HANDOFF' });
    const { consumedOnResearchPath } = await import('../server/services/failureMemory/cycles.ts');
    const reported = await consumedOnResearchPath(projectId, [{ ref: need, opportunityId: id, field: null, claimIds: out.retained![0]!.claimIds, applied: false, unanswered: null }]);
    expect(reported.map((r) => r.outcome)).toEqual(['RETAINED']);
    expect(await detections()).toHaveLength(0);
  });
});
