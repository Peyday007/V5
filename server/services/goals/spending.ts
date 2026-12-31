/**
 * Whether starting work now keeps to how the goal's owner said its money may be
 * spent: in total, before anything has come in, and per week.
 *
 * The owner's words (2026-10-28): a budget of a few thousand, not spent in
 * three days but over the month, and nothing significant spent before money
 * arrives — proof that it is working comes first, and the rest is the green
 * light. So three limits, each the owner's own and each optional:
 *
 *   * the total the goal may tie up;
 *   * what it may tie up before any verified customer payment has arrived
 *     since the target was set — the test stage;
 *   * what it may newly tie up in any seven days, so the total is spread out.
 *
 * Checked where money would leave — the moment execution begins — against
 * the openings the goal pursues. These only ever refuse: they narrow what the
 * commercial authority already allowed and never grant anything.
 */
import { listLinks, getWorkstream, workstreamsForRef } from '../../repos/register.ts';
import { getOpportunity, getOpportunitiesByIds } from '../../repos/cashPortfolio.ts';
import { actionsFor } from '../../repos/cashActions.ts';
import { readTarget, type TargetReading } from './target.ts';
import { scopedGoalMoneyTotals } from '../../repos/cashLedger.ts';
import { listCommitments } from '../../repos/cashAuthority.ts';
import { publishedOpeningGoalIds, publishedGoalOpeningScope } from '../planning/contactAdmission.ts';
import type { CashOpportunity } from '../../domain/types.ts';

const WEEK = 7 * 86_400_000;
const IN_FLIGHT = new Set(['EXECUTING', 'DELIVERING']);

function money(cents: number, currency: string): string {
  return `${currency} ${(cents / 100).toFixed(0)}`;
}

type GoalRow = NonNullable<Awaited<ReturnType<typeof getWorkstream>>>;

function cents(value: unknown): number {
  const n = value === undefined ? 0 : typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value)) ? Number(value) : NaN;
  if (!Number.isSafeInteger(n) || n < 0) throw new Error('invalid recorded cash amount');
  return n;
}

function sumCents(values: readonly number[]): number {
  return cents(values.reduce((a, b) => a + b, 0));
}

async function linkedFundingGoals(opportunityId: string): Promise<string[]> {
  return [...new Set([...(await workstreamsForRef('OPPORTUNITY', opportunityId)), ...(await publishedOpeningGoalIds(opportunityId))])].sort();
}

/** Preserve both actual pursued links and exact historical publications.
 * Superseded source-only references outside every selected publication are
 * not accrued into the goal. Explicit current revision IDs include planned
 * work before its first publication or link. */
async function fundingOpeningScope(goalId: string, opportunityId?: string, selectedIds: readonly string[] = []) {
  const [links, published] = await Promise.all([listLinks(goalId, { includeSuperseded: true }), publishedGoalOpeningScope(goalId)]);
  const live = new Set([...links.filter(l=>l.kind==='OPPORTUNITY'&&!l.supersededAt).map(l=>l.ref), ...published.latest, ...selectedIds]);
  if (opportunityId) live.add(opportunityId);
  const historical = new Set([...live, ...links.filter(l=>l.kind==='OPPORTUNITY'&&l.relation==='PURSUES').map(l=>l.ref), ...published.historical]);
  return { historical };
}

async function goalFundingReading(goal: GoalRow, target: TargetReading, now: Date, opportunity?: CashOpportunity, scope?: Awaited<ReturnType<typeof fundingOpeningScope>>, excludedProvisionalCommitmentId?: string) {
  const { historical } = scope ?? await fundingOpeningScope(goal.id, opportunity?.id);
  const openings = await getOpportunitiesByIds([...historical]);
  if (opportunity) openings.set(opportunity.id, opportunity);
  const scoped: CashOpportunity[] = [];
  for (const id of historical) {
    const opening = openings.get(id);
    if (!opening) {
      // The scenario owner's constructed arrangement IDs are never persisted
      // opening rows. They belong to prospective plan economics, not actual
      // cost/hold/payment attribution. A real missing dependency still holds.
      if ((await import('../cash/goalScenario.ts')).isArrangementId(id)) continue;
      throw new Error('missing linked opening');
    }
    if (opening.projectId !== target.projectId) continue;
    if (opening.currency !== target.currency) throw new Error('goal and opening currencies disagree');
    scoped.push(opening);
  }
  const [allHolds, totals] = await Promise.all([listCommitments(target.projectId), scopedGoalMoneyTotals({
    projectId: target.projectId, currency: target.currency, opportunityIds: scoped.map(o=>o.id),
    goalSince: goal.target!.setAt, proofSince: target.since, asOf: now.toISOString(),
  })]);
  // Exclude one exact provisional hold from both current and weekly exposure.
  const holds = allHolds.filter(h => h.id !== excludedProvisionalCommitmentId);
  const byOpening = [];
  for (const opening of scoped) {
    const id = opening.id;
    const { all, goal: sinceGoal, proof } = totals.get(id)!;
    const held = sumCents(holds.filter(h => h.projectId === target.projectId && h.currency === target.currency && h.opportunityId === id && h.state === 'HELD').map(h => cents(h.amountCents)));
    // Same accounting owner semantics as cashPosition: a paid or released
    // bill stops being unpaid; a settled cash hold is represented by COST,
    // not counted again as a held commitment.
    const unpaid = Math.max(0, cents(all.UNPAID_COMMITMENT) - sumCents([cents(all.COMMITMENT_PAID), cents(all.COMMITMENT_RELEASED)]));
    byOpening.push({ opening, spent: cents(sinceGoal.COST), held, unpaid, payments: cents(proof.CUSTOMER_PAYMENT), refunds: cents(proof.REFUND) });
  }
  const paid = sumCents(byOpening.map(row => row.payments));
  const refunds = sumCents(byOpening.map(row => row.refunds));
  return { byOpening, proven: target.proven && paid > refunds, holds };
}

function weeklyCommitments(goal: GoalRow, target: TargetReading, actual: Awaited<ReturnType<typeof goalFundingReading>>, now: Date) {
  const since = Math.max(Date.parse(goal.target!.setAt), now.getTime() - WEEK);
  if (!Number.isFinite(since)) throw new Error('unreadable expenditure window');
  const ids = new Set(actual.byOpening.map(row => row.opening.id));
  return actual.holds.filter(h => h.projectId === target.projectId && h.currency === target.currency && h.opportunityId !== null && ids.has(h.opportunityId)).filter(h => {
    const at = Date.parse(h.createdAt);
    if (!Number.isFinite(at)) throw new Error('unreadable commitment date');
    return at >= since;
  });
}

/** The material scoped spending basis for the existing planner snapshot.
 * Mere research/source links with no attributed money or active exposure
 * do not stale a checked revision; adding a previous costly pursuit does.
 * Stable id order binds attribution even when competing scopes sum equally. */
export async function goalFundingBasis(goal: GoalRow, target: TargetReading | null, now: Date = new Date(), selectedIds: readonly string[] = [], excludedProvisionalCommitmentId?: string) {
  if (!goal.target) return null;
  if (!target) throw new Error('missing live financial target');
  if (target.capitalBeforeProofCents === null && target.capitalCeilingCents === null && target.capitalPerWeekCents === null) return null;
  const actual = await goalFundingReading(goal, target, now, undefined, await fundingOpeningScope(goal.id, undefined, selectedIds), excludedProvisionalCommitmentId);
  const rows = actual.byOpening.map(row => ({
    id: row.opening.id, spent: row.spent, held: row.held, unpaid: row.unpaid,
    payments: row.payments, refunds: row.refunds,
    peak: IN_FLIGHT.has(row.opening.state) ? cents(row.opening.peakFundingCents ?? 0) : 0,
  })).filter(row => row.spent || row.held || row.unpaid || row.payments || row.refunds || row.peak).sort((a,b) => a.id.localeCompare(b.id));
  const weekly = target.capitalPerWeekCents === null ? null : weeklyCommitments(goal, target, actual, now)
    .map(h => ({ id: h.id, opportunityId: h.opportunityId, amountCents: cents(h.amountCents), createdAt: h.createdAt }))
    .sort((a,b) => a.id.localeCompare(b.id));
  return { version: 1, scope: { projectId: target.projectId, currency: target.currency }, rows, weekly, proven: actual.proven };
}

function preProofReason(title: string, actual: number, limit: number, currency: string): string {
  return `The goal "${title}" has a pre-proof limit of ${limit} cents ${currency}; its scoped recorded cost and funding exposure would be at least ${actual} cents. No new commitment is admitted until the budget fits or scoped payment proof is established.`;
}

/** A real reservation is judged after its provisional insert, under the
 * existing cash lock. No forecast peak is added to actual reservations;
 * a replay is handled by the commitment repository before reaching this
 * guard. Settlement/release/history are never held by this check. */
export async function goalCommitmentRefusal(input: { opportunity: CashOpportunity; currency: string; now?: Date }): Promise<string | null> {
  try {
    const now = input.now ?? new Date();
    for (const goalId of await linkedFundingGoals(input.opportunity.id)) {
      const goal = await getWorkstream(goalId);
      if (!goal || goal.archivedAt || goal.cancelledAt || !goal.target || goal.target.projectId !== input.opportunity.projectId) continue;
      const target = await readTarget(goal, now);
      if (!target) throw new Error('missing live financial target');
      if (target.achieved) continue;
      if (target.currency !== input.currency || input.opportunity.currency !== target.currency) return 'Goal funding currency does not match the commitment; no conversion is assumed.';
      const limit = target.capitalBeforeProofCents;
      const total = target.capitalCeilingCents;
      const weekly = target.capitalPerWeekCents;
      if (limit === null && total === null && weekly === null) continue;
      const actual = await goalFundingReading(goal, target, now, input.opportunity);
      const title = goal.title.slice(0,80);
      if (total !== null) {
        const held = sumCents(actual.byOpening.map(row => sumCents([row.held, row.unpaid])));
        if (held > cents(total)) return `The goal "${title}" may tie up at most ${total} cents ${target.currency}; actual held and unpaid commitments would be ${held} cents.`;
      }
      if (limit !== null && !actual.proven) {
        const exposure = sumCents(actual.byOpening.map(row => sumCents([row.spent, row.held, row.unpaid])));
        if (exposure > cents(limit)) return preProofReason(title, exposure, limit, target.currency);
      }
      if (weekly !== null) {
        const newlyCommitted = sumCents(weeklyCommitments(goal, target, actual, now).map(h => cents(h.amountCents)));
        if (newlyCommitted > cents(weekly)) return `The goal "${title}" may newly tie up at most ${weekly} cents ${target.currency} in seven days; actual new commitments would be ${newlyCommitted} cents.`;
      }
    }
    return null;
  } catch {
    return 'The scoped goal spending evidence could not be reconciled; hold new commitment rather than assume remaining budget.';
  }
}

export async function goalSpendingRefusal(input: {
  opportunity: CashOpportunity;
  neededCents: number;
  now?: Date;
}): Promise<string | null> {
  try {
    const now = input.now ?? new Date();
    for (const goalId of await linkedFundingGoals(input.opportunity.id)) {
      const goal = await getWorkstream(goalId);
      if (!goal || goal.archivedAt || goal.cancelledAt || !goal.target || goal.target.projectId !== input.opportunity.projectId) continue;
      const target = await readTarget(goal, now);
      if (!target) throw new Error('missing live financial target');
      if (target.achieved) continue;
      const { capitalCeilingCents: total, capitalBeforeProofCents: beforeProof, capitalPerWeekCents: perWeek, currency } = target;
      if (total === null && beforeProof === null && perWeek === null) continue;

      if (input.opportunity.currency !== currency) return 'Goal funding currency does not match the opening; no conversion is assumed.';
      let tiedUp = 0;
      let thisWeek = 0;
      const scope = await fundingOpeningScope(goal.id, input.opportunity.id);
      for (const id of scope.historical) {
        if (id === input.opportunity.id) continue;
        const other = await getOpportunity(id);
        if (!other) {
          if ((await import('../cash/goalScenario.ts')).isArrangementId(id)) continue;
          throw new Error('missing linked opening');
        }
        if (other.projectId !== target.projectId || !IN_FLIGHT.has(other.state)) continue;
        if (other.currency !== currency) return 'A linked funding estimate has a different currency; recheck it before new execution.';
        const cents = other.peakFundingCents ?? 0;
        tiedUp += cents;
        const started = (await actionsFor(other.id))[0]?.createdAt;
        if (started && now.getTime() - Date.parse(started) < WEEK) thisWeek += cents;
      }
      const after = tiedUp + input.neededCents;
      const title = goal.title.slice(0, 80);
      if (total !== null && after > total) {
        return `The goal "${title}" may tie up at most ${money(total, currency)}; ${money(tiedUp, currency)} is tied up and this needs ${money(input.neededCents, currency)}.`;
      }
      if (beforeProof !== null) {
        try {
          const actual = await goalFundingReading(goal, target, now, input.opportunity, scope);
          if (!actual.proven) {
            // An active opening's projected peak may already include its actual
            // costs/holds. Take the larger, never add overlapping estimates.
            // Terminal attempts retain their actual irreversible costs even
            // though their estimated peak no longer ties up cash.
            const exposure = sumCents(actual.byOpening.map(row => {
              const current = sumCents([row.spent, row.held, row.unpaid]);
              const peak = row.opening.id === input.opportunity.id ? cents(input.neededCents)
                : IN_FLIGHT.has(row.opening.state) ? cents(row.opening.peakFundingCents ?? 0) : 0;
              return Math.max(current, peak);
            }));
            if (exposure > cents(beforeProof)) return preProofReason(title, exposure, beforeProof, currency);
          }
        } catch {
          return 'The scoped goal spending evidence could not be reconciled; hold new execution rather than assume remaining budget.';
        }
      }
      if (perWeek !== null && thisWeek + input.neededCents > perWeek) {
        return (
          `The goal "${title}" may newly tie up at most ${money(perWeek, currency)} in any seven days, so its money is ` +
          `spread over its life; ${money(thisWeek, currency)} was started this week and this needs ` +
          `${money(input.neededCents, currency)}. It can start once the week's room returns.`
        );
      }
    }
    return null;
  } catch {
    return 'The scoped goal spending evidence could not be reconciled; hold new execution rather than assume remaining budget.';
  }
}

/** The owner's spending rule for a goal, in one sentence, or null when none is set. */
export function spendingRuleSentence(target: {
  currency: string;
  capitalCeilingCents: number | null;
  capitalBeforeProofCents: number | null;
  capitalPerWeekCents: number | null;
  proven: boolean;
}): string | null {
  const parts: string[] = [];
  if (target.capitalBeforeProofCents !== null) {
    parts.push(
      target.proven
        ? `money has come in, so the test stage (${money(target.capitalBeforeProofCents, target.currency)}) is passed`
        : `at most ${money(target.capitalBeforeProofCents, target.currency)} before any money comes in`,
    );
  }
  if (target.capitalPerWeekCents !== null) parts.push(`at most ${money(target.capitalPerWeekCents, target.currency)} newly tied up a week`);
  if (target.capitalCeilingCents !== null) parts.push(`at most ${money(target.capitalCeilingCents, target.currency)} in all`);
  return parts.length ? parts.join('; ') : null;
}
