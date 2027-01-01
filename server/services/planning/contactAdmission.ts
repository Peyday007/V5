import { getWorkstream, workstreamEventsMentioning, allWorkstreamEventsOfKind, planningAdmissionEventIds } from '../../repos/register.ts';
import type { PlanRevision } from '../../domain/sessionPlanning.ts';

export const PUBLISHED_PLAN_EVENT = 'PLANNING_FINAL';

/** The openings a revision weighs (its strategy and chain): the only openings its basis rests on. */
export function weighedBy(plan: Pick<PlanRevision, 'strategy' | 'chain'>): string[] {
  return [...new Set([...plan.strategy.opportunityIds, ...(plan.chain ?? []).map((c) => c.opportunityId)])];
}

function openingIdsOfPublication(detail: Record<string, unknown>): string[] {
  const plan = detail['plan'] as PlanRevision | undefined;
  if (!plan || !Array.isArray(plan.strategy?.opportunityIds)) throw new Error('unreadable publication dependencies');
  return weighedBy(plan);
}

/** Exact dependency membership survives mutable links, process memory and
 * later revisions. This is a lookup, not an approval. */
export async function publishedOpeningGoalIds(opportunityId: string): Promise<string[]> {
  const publications = await workstreamEventsMentioning(PUBLISHED_PLAN_EVENT, opportunityId);
  return [...new Set(publications.filter(event => openingIdsOfPublication(event.detail).includes(opportunityId)).map(event=>event.workstreamId))].sort();
}

/** Complete historical scope plus the most recent published plan's openings.
 * New/conditional proposal scope is supplied independently by the planner. */
export async function publishedGoalOpeningScope(goalId: string): Promise<{ latest: string[]; historical: string[] }> {
  const publications = await allWorkstreamEventsOfKind(goalId, PUBLISHED_PLAN_EVENT);
  return { latest: publications[0] ? openingIdsOfPublication(publications[0].detail) : [], historical: [...new Set(publications.flatMap(event=>openingIdsOfPublication(event.detail)))].sort() };
}

/** An immutable publication fence for a provisional commitment. The full
 * admission still runs before insertion: its financial basis would otherwise
 * count the reservation itself. This read detects a changed publication or
 * live goal identity or opening evidence which changed without a transition, or an intervening contract/revision/check/review/
 * invalidation without reconstructing a plan or authorizing any action. */
export async function spendPublicationIdentity(opportunityId: string, excludedProvisionalCommitmentId?: string): Promise<string> {
  const scoped = [];
  for (const goalId of await publishedOpeningGoalIds(opportunityId)) {
    const goal = await getWorkstream(goalId);
    const publications = await allWorkstreamEventsOfKind(goalId, PUBLISHED_PLAN_EVENT);
    if (!goal || !publications.length) throw new Error('unreadable publication identity');
    // The plan's opening evidence (including its claim provenance/validity)
    // may change without creating any planning transition. Reuse the planner's
    // own batched evidence reader; never count our provisional hold as drift.
    const latest = publications[0]!.detail;
    const basis = latest['basis'] as { quantProjectId?: string; quantEvidence?: string } | undefined;
    if (basis?.quantProjectId || basis?.quantEvidence) {
      if (typeof basis.quantProjectId !== 'string' || typeof basis.quantEvidence !== 'string' || !basis.quantEvidence ||
          basis.quantProjectId !== (goal.target?.projectId ?? goal.projectId)) throw new Error('unreadable forecast evidence scope');
    }
    const { publishedPlanEvidenceIdentity, publishedPlanFinancialIdentity, publishedPlanIntentIdentity } = await import('./sessionPlanning.ts');
    const ids = openingIdsOfPublication(latest);
    const evidence = await publishedPlanEvidenceIdentity(ids, basis?.quantProjectId);
    const financial = await publishedPlanFinancialIdentity(goalId, ids, excludedProvisionalCommitmentId);
    const revisionId = latest['revisionId'];
    if (typeof revisionId !== 'string' || !revisionId) throw new Error('unreadable publication revision');
    const intent = await publishedPlanIntentIdentity(goalId, revisionId);
    scoped.push([goalId, goal.projectId, goal.target?.projectId ?? null,
      goal.updatedAt, goal.archivedAt, goal.cancelledAt, goal.pausedAt,
      publications.map((event) => event.id), await planningAdmissionEventIds(goalId), evidence, financial, intent]);
  }
  return JSON.stringify(scoped);
}

/**
 * Negative permission only: new buyer contacts that depend on a published
 * revision must still belong to a current, checked publication. Scan exact
 * historical membership, not live PURSUES links or lastReadings (which are
 * volatile and can forget an invalidated opening). Other independently
 * authorized contacts remain subject to their existing evidence/experiment
 * and commercial gates. This does not approve an offer or stop accounting,
 * reconciliation, collections or already-incurred customer obligations.
 */
export async function publishedPlanContactHold(input: { projectId: string; opportunityId: string }): Promise<string | null> {
  return publishedPlanNewActionHold(input, 'buyer contact');
}

/** A fresh discretionary reservation for a named obstacle is not a bill
 * settlement or a replay. Use the same publication identity and evidence
 * gate as contact; never turn a checked plan into monetary authority. */
export async function publishedPlanSpendHold(input: { projectId: string; opportunityId: string }): Promise<string | null> {
  return publishedPlanNewActionHold(input, 'discretionary commitment');
}

async function publishedPlanNewActionHold(input: { projectId: string; opportunityId: string }, action: 'buyer contact' | 'discretionary commitment'): Promise<string | null> {
  try {
    for (const goalId of await publishedOpeningGoalIds(input.opportunityId)) {
      const goal = await getWorkstream(goalId);
      if (!goal || goal.archivedAt || goal.cancelledAt || goal.pausedAt || (goal.target?.projectId ?? goal.projectId) !== input.projectId) {
        return `The published plan that carried this opening no longer has a live matching goal; hold new ${action}.`;
      }
      // An execution permission read must not resume the expensive asynchronous
      // planner; the existing continuation owns reconstruction.
      const { planningState, reviewCheckProblem, refusedPasses, checkedIndependentReviews } = await import('./sessionPlanning.ts');
      const state = await planningState(goalId, { resumePending: false });
      const { final, currentCheck: check } = state;
      const review = final?.review;
      const refused = await refusedPasses(goalId);
      // Conditional publication is useful experimental history, not a shortcut
      // around the exact saved check a reviewer must have judged for new effects.
      // A same-payload recheck has a new checkId. Do not borrow a newer review
      // for the old FINAL: require its persisted, authenticated review receipt.
      if (!state.publishedIntentIdentity || !final?.basis || !check?.basis || check.brain?.completed !== true || check.brain.error !== null ||
          ['EVALUATION_PENDING', 'EVALUATION_FAILED'].includes(check.brain.financial?.status ?? '') ||
          check.digest !== final.digest ||
          check.contractDigest !== final.contractDigest || check.problems.length ||
          !review || review.author.kind !== final.plan.author.kind || reviewCheckProblem(review, final.plan, check) ||
          !state.reviews.some(r => r.checkId === review.checkId && r.at === review.at &&
            r.author.id === review.author.id && r.author.kind === review.author.kind &&
            r.reviewer.id === review.reviewer.id && r.reviewer.kind === review.reviewer.kind &&
            !reviewCheckProblem(r, final.plan, check)) ||
          refused.has(`${review.revisionId}|${review.at}`) ||
          checkedIndependentReviews(state.reviews, final.plan, check, refused).some(r => r.verdict === 'REVISE') ||
          !weighedBy(final.plan).includes(input.opportunityId)) {
        return `New ${action} held for a superseded, unchecked or excluded published opening: ${state.staleBecause.join('; ') || 'the current checked publication does not carry this opening'}. Re-plan and recheck first.`;
      }
    }
    return null;
  } catch {
    return `The published plan dependency could not be read; hold new ${action} until it can be rechecked.`;
  }
}

