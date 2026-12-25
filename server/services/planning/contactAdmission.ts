import { getWorkstream, workstreamEventsMentioning } from '../../repos/register.ts';
import type { PlanRevision } from '../../domain/sessionPlanning.ts';

export const PUBLISHED_PLAN_EVENT = 'PLANNING_FINAL';

/** The openings a revision weighs (its strategy and chain): the only openings its basis rests on. */
export function weighedBy(plan: Pick<PlanRevision, 'strategy' | 'chain'>): string[] {
  return [...new Set([...plan.strategy.opportunityIds, ...(plan.chain ?? []).map((c) => c.opportunityId)])];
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
  try {
    const publications = await workstreamEventsMentioning(PUBLISHED_PLAN_EVENT, input.opportunityId);
    const goals = new Set<string>();
    for (const event of publications) {
      const plan = event.detail['plan'] as PlanRevision | undefined;
      if (!plan || !Array.isArray(plan.strategy?.opportunityIds)) {
        return 'A matching published plan record has unreadable dependencies; reconcile it before new buyer contact.';
      }
      if (weighedBy(plan).includes(input.opportunityId)) goals.add(event.workstreamId);
    }
    for (const goalId of goals) {
      const goal = await getWorkstream(goalId);
      if (!goal || goal.archivedAt || goal.cancelledAt || goal.pausedAt || (goal.target?.projectId ?? goal.projectId) !== input.projectId) {
        return 'The published plan that carried this opening no longer has a live matching goal; hold new buyer contact.';
      }
      // An execution permission read must not resume the expensive asynchronous
      // planner; the existing continuation owns reconstruction.
      const { planningState } = await import('./sessionPlanning.ts');
      const state = await planningState(goalId, { resumePending: false });
      if (!state.final?.basis || !state.currentCheck?.basis || state.currentCheck.brain?.financial?.status === 'EVALUATION_PENDING' ||
          state.currentCheck.digest !== state.final.digest ||
          state.currentCheck.contractDigest !== state.final.contractDigest || state.currentCheck.problems.length ||
          !weighedBy(state.final.plan).includes(input.opportunityId)) {
        return `New buyer contact held for a superseded, unchecked or excluded published opening: ${state.staleBecause.join('; ') || 'the current checked publication does not carry this opening'}. Re-plan and recheck first.`;
      }
    }
    return null;
  } catch {
    return 'The published plan dependency could not be read; hold new buyer contact until it can be rechecked.';
  }
}

