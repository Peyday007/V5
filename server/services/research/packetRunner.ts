/**
 * The state machine that replaces the in-process loop.
 *
 * `orchestrator.ts` advances a packet by calling the next provider pass and
 * awaiting it. That works because every step happens inside one function on one
 * machine, and it is exactly what a pulling worker cannot do: the plan arrives
 * on Tuesday, a fragment on Wednesday, the judge on Thursday, possibly to
 * different processes and certainly to different leases.
 *
 * So the loop becomes a function of persisted state. Given an orchestration,
 * this decides what work should exist right now, and makes that true. It is
 * called after every research work item reaches a terminal state, and again at
 * boot, and calling it twice changes nothing — which is what makes crash
 * recovery ordinary rather than a special path.
 *
 * ---------------------------------------------------------------------------
 * Reading only rows
 * ---------------------------------------------------------------------------
 *
 * Nothing here is remembered between calls. The next step is derived from the
 * orchestration's status, its fragments' statuses, their dependencies, its
 * claims' acceptance and its passes — all of which are in the database because
 * §12 requires each of them to be written down as it happens.
 *
 * That is the property `recoverInterruptedResearch` promises for the push path,
 * and here it is not a recovery mechanism at all: it is the only mechanism.
 * A restart mid-packet resumes because resuming and continuing are the same
 * operation.
 *
 * ---------------------------------------------------------------------------
 * The approval gate
 * ---------------------------------------------------------------------------
 *
 * PLANNING does not advance on its own. §16 is explicit that research started
 * from a browser is planned in full and then stops until a person approves, and
 * the runner is where that would be most easily lost — one line moving fragments
 * from PLANNED to QUEUED and the allowance is spent before anybody looked. So
 * approval is a separate entry point a person calls, and the ordinary advance
 * refuses to queue a PLANNED fragment.
 */
import { goalDiveSql, goalIdeaSql, goalPriceSql, liveGoalOpeningIdsSql } from '../goals/goalWork.ts';
import { getMissionByOrchestration, STALLED_HOLD_HOURS } from '../../repos/russellMissions.ts';
import { envelopeAvailable, getApprovalEnvelope, planFitsEnvelope } from './approvalEnvelope.ts';
import { getProject } from '../../repos/projects.ts';
import { authorityNow, getGoal, getReservation, readmitReservation, withReservationAdmission } from '../../repos/russellAuthority.ts';
import { dependencyKeys } from '../../domain/dependencies.ts';
import { SYSTEM_COMMERCIAL_PROJECT_ID } from '../../domain/systemCommercialScope.ts';
import { getActiveSystemCommercialDiscoveryGrant } from '../industry/systemCommercialAuthority.ts';
import { systemCommercialDiscoveryEnabled } from '../industry/systemCommercialControl.ts';
import { outcomeFor, repairable, TERMINAL_ORCHESTRATION } from './outcome.ts';
import { bundleKeyFor } from './bundling.ts';
import { AUDIT_VERDICTS } from '../../domain/types.ts';
import type {
  RepairPlan,
  ResearchClaim,
  ResearchFragment,
  ResearchOrchestration,
  WorkItem,
  WorkerScope,
} from '../../domain/types.ts';
import {
  blockCauseOf,
  exampleIdentity,
  laneFloor,
  unresolvedRetrievalReason,
  type BlockCause,
} from './gate.ts';
import type { ClaimJudgement, GateCondition, GateResult, LaneCoverage } from './gate.ts';
import type { BuildRepairPlanInput } from './repair.ts';
import { countIndependentSources, duplicateGroups } from './standards.ts';
import {
  acceptedClaims,
  citableClaims,
  laneShortFragments,
  FragmentBudgetRefused,
  listClaims,
  currentFragments,
  getFragment,
  getOrchestration,
  listClaimsForFragment,
  listFragments,
  listPendingOrchestrations,
  updateFragment,
  updateOrchestration,
  parkOrchestration,
  beat,
} from '../../repos/research.ts';
import { auditRoundFor, auditRoundStartedAt, earlierAuditRole } from './auditBrief.ts';
import { assessPacket, MANDATORY_COVERAGE_CHECK } from './packet.ts';
import { directResearch } from './intelligence/apply.ts';
import { assessSufficiency, mayProceedToSynthesis } from './intelligence/sufficiency.ts';
import { readGraph } from './intelligence/uncertainty.ts';
import {
  listCoverage,
  listRequirements,
  overrideCoverage,
  upsertCoverage,
} from '../../repos/reconciliation.ts';
import { binForOrchestration, creditBinAttempt, liveGoalPacketIdsSql } from '../../repos/bins.ts';
import {
  cancelWork,
  enqueueWork,
  failExhaustedExpiredLeases,
  hasWorkItemsForOrchestration,
  listWorkItemsForOrchestration,
  queueNow,
} from '../../repos/workQueue.ts';
import { createHash } from 'node:crypto';
import { getDb } from '../../db/database.ts';
import { blockFragment } from './orchestrator.ts';
import { parseJson } from '../../repos/util.ts';
import { workType, AUDIT_ROLES, type AuditRole } from '../queue/workTypes.ts';
import { recordEvent } from '../../repos/events.ts';
import { recomputeProject } from '../stateEngine.ts';

/** A fragment that has finished, whatever its verdict. */
const TERMINAL_FRAGMENT = new Set(['ACCEPTED', 'BLOCKED', 'REJECTED', 'CANCELLED']);

/** A work item that is still going to happen or is happening. */
const LIVE_ITEM = new Set<WorkItem['state']>(['QUEUED', 'LEASED']);

export interface AdvanceResult {
  orchestrationId: string;
  status: string;
  /** What this call created. Empty is the common and correct answer. */
  enqueued: { workType: string; workItemId: string; fragmentKey: string | null }[];
  /** Why nothing was enqueued, when nothing was. */
  waitingOn: string | null;
  /**
   * Set when approving a fixture ran it, because "nothing was queued" is a
   * true statement about a fixture and a badly misleading one: nothing was
   * queued *because the work was already done*, not because it failed.
   */
  ran?: {
    acceptedFragments: number;
    blockedFragments: number;
    acceptedClaims: number;
    rejectedClaims: number;
    canonicalName: string | null;
  };
}

/**
 * Is there already live work of this type for this orchestration?
 *
 * The guard that makes the runner safe to call repeatedly. Two calls a
 * millisecond apart — a completion and a boot sweep, say — must not produce two
 * work items for the same fragment, and the check is against the queue's own
 * rows rather than against anything this process remembers.
 */
/**
 * Has this exact piece of work already been created — in any state at all?
 *
 * **This is the guard that matters most in the file, and the first version of
 * it was wrong.** It only looked at QUEUED and LEASED items, which meant that
 * when an item finished without moving the state it was supposed to move — a
 * worker that completes a `RESEARCH_FRAGMENT` without ever calling
 * `brain_submit_claims` — the runner saw no live work, saw a fragment still
 * QUEUED, and enqueued another one. That is a loop, and the loop is the
 * *lesser* problem.
 *
 * The real problem is that a second work item has a different id, and Step 6
 * keys a research effect from the work item. Two items for one fragment are
 * therefore two idempotency scopes, and the second one could record a second
 * claim ledger for the same fragment — the exact duplication the whole
 * mechanism exists to prevent, reintroduced above it.
 *
 * So the rule is: **one item per (type, target), for the life of the packet.**
 * Retrying inside an item is the queue's job and it already does it, bounded by
 * `max_attempts`, under one key. If an item reached a terminal state and the
 * state it should have moved did not move, that is a fault for a person to see
 * — not something to try again with a fresh key.
 *
 * One exception, and `mayReplace` below is the whole of it: an item whose
 * attempts the queue spent (or, for a synthesis, that its worker failed on a
 * transient cause), on a target where a second item cannot duplicate anything,
 * gets a bounded replacement instead of a park.
 */
function alreadyCreated(items: WorkItem[], predicate: (item: WorkItem) => boolean): boolean {
  return items.some(predicate);
}

/**
 * Whether this envelope has already approved this packet's plan once.
 *
 * Read from the run's own `RESEARCH_PLAN_SYSTEM_APPROVED` events, written in
 * the same branch that approves. A refusal event (`fits: false`) does not
 * count. The assignment column is never updated after creation, so an approval
 * of it then is an approval of the same words now.
 */
function assignmentDigest(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export async function assignmentApprovedUnder(
  orchestration: ResearchOrchestration,
  envelopeId: string,
): Promise<boolean> {
  const rows = await getDb().all<{ payload: string }>(
    `SELECT payload FROM project_events
      WHERE entity_type = 'RUN' AND entity_id = ? AND event_type = 'RESEARCH_PLAN_SYSTEM_APPROVED'`,
    [orchestration.runId],
  );
  const digest = assignmentDigest(orchestration.assignment);
  return rows.some((row) => {
    try {
      const payload = JSON.parse(row.payload) as {
        orchestrationId?: string;
        envelopeId?: string;
        fits?: boolean;
        assignmentSha256?: string;
      };
      return (
        payload.orchestrationId === orchestration.id &&
        payload.envelopeId === envelopeId &&
        payload.fits !== false &&
        // An approval that recorded the words must have judged these words. One
        // recorded before the digest was written relies on the column never
        // being updated, which nothing in this codebase does.
        (payload.assignmentSha256 === undefined || payload.assignmentSha256 === digest)
      );
    } catch {
      return false;
    }
  });
}

/**
 * How many items one (type, target) may ever have: the first and two
 * replacements. A bound on a loop, not a budget.
 */
export const MAX_ITEMS_PER_TARGET = 3;

/**
 * Whether a target whose earlier items all ended without recording anything
 * may be given one more item, instead of parking the packet for a person.
 *
 * The rule above exists because a second item is a second idempotency scope,
 * and for fragment research that could file a second claim ledger. It does not
 * apply where the earlier items provably recorded nothing: a verification
 * records a verdict on the fragment, an audit role a pass, and this is asked
 * only once those rows are absent. So there is nothing to duplicate.
 *
 * What it answers is an item that ran out of attempts on lease expiries: an
 * outage, a session that ended mid-step. Production Cash Mode 1, 2026-10-20:
 * thirteen packets parked "finished without recording anything" across
 * Brain's own 13:25–14:20Z outage, every one waiting for a person to
 * investigate a fault nobody had to fix.
 *
 * Planning stays out, for the reason the docstring on `researchItemRecorded`
 * gives: a plan that yields no fragments would be re-issued for nothing.
 * Fragment research stays out because its retries are the repair ladder's.
 * A synthesis is replaced only when no earlier item reached the effect at all,
 * because a failed filing may have uploaded bytes before rolling back, and
 * that case belongs to `synthesisRecovery`, which asks the store first.
 */
/**
 * Every earlier item for this target ran out of attempts: the queue spent
 * them (retryable failures, lapsed leases) or the unworkable sweep cancelled
 * them spent. Not a worker that said it was done without recording anything.
 */
function allSpent(items: WorkItem[], predicate: (item: WorkItem) => boolean): boolean {
  const earlier = items.filter(predicate);
  return (
    earlier.length > 0 &&
    earlier.every(
      (item) =>
        (item.state === 'FAILED' &&
          (item.failureCategory === 'ATTEMPTS_EXHAUSTED' || item.failureCategory === 'LEASE_EXPIRED' || item.failureCategory === 'TIMEOUT')) ||
        (item.state === 'CANCELLED' && item.attemptCount >= item.maxAttempts),
    )
  );
}

/**
 * How many fresh audit rounds a packet may be given after its audits ran out
 * of attempts. Production, 2026-11-06 10:42Z (`packets parks`): twenty packets
 * Brain had already decided to file (RECORD_GAPS) sat at NEEDS_HUMAN for up to
 * a day, because their audit items had spent every attempt on providers and a
 * model that could not answer during the night's outages — each resume found
 * the same dead items, parked again, and the answered card was never reopened.
 */
export const MAX_AUDIT_REOPENS = 2;
export const AUDIT_SPENT_CAUSE = 'AUDIT_ATTEMPTS_SPENT';

export async function auditReopensSoFar(orchestration: Pick<ResearchOrchestration, 'id' | 'projectId'>): Promise<number> {
  const rows = await getDb().all<{ payload: string }>(
    `SELECT payload FROM project_events WHERE project_id = ? AND event_type = 'AUDIT_ROUND_REOPENED'`,
    [orchestration.projectId],
  );
  return rows.filter((row) => {
    const payload = parseJson<Record<string, unknown>>(row.payload, {});
    return payload['orchestrationId'] === orchestration.id && payload['cause'] === AUDIT_SPENT_CAUSE;
  }).length;
}

async function mayReplace(
  items: WorkItem[],
  predicate: (item: WorkItem) => boolean,
  type: 'RESEARCH_VERIFY' | 'RESEARCH_AUDIT' | 'RESEARCH_SYNTHESIZE',
): Promise<boolean> {
  const earlier = items.filter(predicate);
  if (earlier.length === 0 || earlier.length >= MAX_ITEMS_PER_TARGET) return false;
  /*
   * Every earlier item ran out of attempts: FAILED, or cancelled by
   * `concludeUnworkablePackets` with its attempts spent. A SUCCEEDED item that
   * recorded nothing is a different fact — a worker said it was done, which
   * `brain_complete_work` now refuses — and stays a fault for a person, as do
   * items cancelled for any other reason (a round reopened, a packet ended).
   * A synthesis is the exception, below: its no-op successes are replaced
   * under the filing-effect check.
   */
  /*
   * For every type, FAILED counts as spent when the queue spent the attempts —
   * a retryable failure or a lapsed lease on the last one. Otherwise a worker
   * that failed the item as not retryable said not to try again, and the repair
   * ladder answers that — with one exception, `transient` below: a synthesis
   * failed on a transient cause is replaceable too, for the reason given there.
   */
  const exhausted = (item: WorkItem): boolean =>
    (item.state === 'FAILED' &&
      (item.failureCategory === 'ATTEMPTS_EXHAUSTED' ||
        item.failureCategory === 'LEASE_EXPIRED' ||
        item.failureCategory === 'TIMEOUT')) ||
    (item.state === 'CANCELLED' && item.attemptCount >= item.maxAttempts);
  /*
   * A synthesis also counts as spent when its worker failed it on a transient
   * cause — a provider or store that could not answer, a worker that crashed,
   * a cause it could not name. Production, 2026-11: two of five recorded
   * NEEDS_HUMAN reasons were exactly this, parked "nothing was recorded about
   * why" while the item had recorded why. For a synthesis that is safe for the
   * same reason a spent one is: the replacement is issued only when no earlier
   * item reached the filing effect (the `idempotency_operations` check below),
   * and the count is bounded by MAX_ITEMS_PER_TARGET. INVALID_INPUT stays a
   * fault — the input will not change — as does every other type, whose
   * not-retryable failures the repair ladder answers.
   */
  const transient = (item: WorkItem): boolean =>
    type === 'RESEARCH_SYNTHESIZE' &&
    item.state === 'FAILED' &&
    (item.failureCategory === 'DEPENDENCY_UNAVAILABLE' ||
      item.failureCategory === 'WORKER_ERROR' ||
      item.failureCategory === 'UNKNOWN');
  /*
   * The same park text ("finished without recording anything") is also reached
   * by a synthesis that SUCCEEDED and left no document: a worker said it was
   * done and filed nothing. The caller only gets here while the packet has no
   * document, and `researchItemRecorded` confirms it per item. For a synthesis
   * that is not a judgement on its input, so it is replaced under the same two
   * bounds as above: no earlier item reached the filing effect, and at most
   * MAX_ITEMS_PER_TARGET items per target. A CANCELLED synthesis with attempts
   * left stays a fault: inside the current round only an ended packet or a
   * person cancels one, and tests/packetFaultDiagnosis.test.ts holds that.
   */
  const ended = async (item: WorkItem): Promise<boolean> =>
    type === 'RESEARCH_SYNTHESIZE' && item.state === 'SUCCEEDED' && !(await researchItemRecorded(item));
  for (const item of earlier) {
    if (exhausted(item) || transient(item)) continue;
    if (!(await ended(item))) return false;
  }
  if (type === 'RESEARCH_SYNTHESIZE') {
    const reached = await getDb().get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM idempotency_operations
        WHERE work_item_id IN (${earlier.map(() => '?').join(', ')})`,
      earlier.map((item) => item.id),
    );
    if (Number(reached?.n ?? 0) > 0) return false;
  }
  return true;
}

/**
 * Whether a fragment whose research items were all spent by the queue may be
 * given one more, instead of being blocked "finished without recording anything".
 *
 * Production, 2026-11-17 (Cash Mode 1): most goal-round fragments that blocked
 * did so as WORK_FAULTED — their research item ran out of attempts on lapsed
 * leases and on free-lane answers Brain could not accept, which says nothing
 * about the question — and the round then ended with no fragment through its
 * gate. The repair ladder's re-attempt is spent on evidence, not on outages.
 *
 * Safe for the reason `mayReplace` gives for a verification: the fragment is
 * still QUEUED and has no claim, so no ledger exists to duplicate. Bounded by
 * MAX_ITEMS_PER_TARGET, and only when every earlier item was spent by the
 * queue (`allSpent`): a worker that failed it as not retryable, or a person or
 * an ended round that cancelled it, still blocks it.
 */
async function mayReplaceResearch(
  items: WorkItem[],
  predicate: (item: WorkItem) => boolean,
  fragment: ResearchFragment,
): Promise<boolean> {
  if (items.filter(predicate).length >= MAX_ITEMS_PER_TARGET) return false;
  if (!allSpent(items, predicate)) return false;
  return (await listClaimsForFragment(fragment.id)).length === 0;
}

/**
 * Did this research item actually record the thing it exists to record?
 *
 * Asked per type, against the rows, because that is the only honest answer. An
 * item's state says a worker said it was done; this says whether the packet
 * moved.
 *
 * Used in two places and for opposite reasons. `brain_complete_work` refuses a
 * completion when this is false, because an item whose whole purpose is to
 * record something, completed without recording it, is a contradiction and the
 * boundary is where contradictions get refused. And `advancePacket` treats a
 * no-op item as one that never happened, so a packet poisoned by one before
 * that refusal existed can still be recovered — bounded, because with the
 * refusal in place no new ones can be made.
 */
export async function researchItemRecorded(item: WorkItem): Promise<boolean> {
  if (!item.orchestrationId) return true;
  const orchestration = await getOrchestration(item.orchestrationId);
  if (!orchestration) return true;

  switch (item.workType) {
    case 'RESEARCH_PLAN':
      return (await currentFragments(orchestration.id)).length > 0;
    case 'RESEARCH_FRAGMENT': {
      if (!item.fragmentId) return true;
      return (await listClaimsForFragment(item.fragmentId)).length > 0;
    }
    case 'RESEARCH_VERIFY': {
      if (!item.fragmentId) return true;
      // The gate ran iff it left a verdict. A fragment can fail its gate and
      // that is a recorded outcome; what is not recorded is no verdict at all.
      const fragment = await getFragment(item.fragmentId);
      return Boolean(fragment?.integrityVerdict ?? fragment?.sufficiencyVerdict);
    }
    case 'RESEARCH_SYNTHESIZE':
      return orchestration.documentId !== null;
    case 'RESEARCH_AUDIT': {
      const role = item.payload['role'];
      if (typeof role !== 'string') return true;
      return await auditRoleSubmitted(orchestration, role as AuditRole);
    }
    default:
      // Not a research item, and not this module's business.
      return true;
  }
}

/**
 * Why a no-op item is not automatically replaced.
 *
 * It is tempting: an item that recorded nothing produced no ledger, so a
 * replacement could not duplicate one, and the packet would recover itself.
 * That reasoning holds for a verification and fails for a plan — a planning job
 * that yields no fragments would be re-issued forever, each new item resetting
 * the attempt count the last one exhausted, spending the allowance every time.
 *
 * So the automatic rule stays what it was: one item per (type, target), for the
 * life of the packet. What changed is upstream — `brain_complete_work` now
 * refuses to finish a research item that recorded nothing, so the state this
 * would have recovered from can no longer be created. Recovering the packets
 * that reached it before that refusal existed is a deliberate act, and it needs
 * to be per target rather than a blanket exemption.
 */

/** Of those, the ones still going to happen or happening right now. */
function stillRunning(items: WorkItem[], predicate: (item: WorkItem) => boolean): boolean {
  return items.some((item) => LIVE_ITEM.has(item.state) && predicate(item));
}

/**
 * Every item this orchestration has ever had, read once per advance.
 *
 * Once rather than per check because one advance asks about a dozen times — is
 * there a plan, is there work for this fragment, a verify for that one — and
 * each was a separate scan of the project's queue.
 *
 * Every state, not only the live ones, for the reason in `alreadyCreated`.
 */
async function itemsFor(orchestration: ResearchOrchestration): Promise<WorkItem[]> {
  return await listWorkItemsForOrchestration(orchestration.id);
}

/**
 * An item finished and the state it should have moved did not move.
 *
 * Recorded on the fragment, or on the orchestration when the work was not about
 * one, so the packet stops with a reason a person can act on rather than
 * spinning. `advancePacket` calls this instead of enqueueing a replacement.
 */
/**
 * One fragment's work faulted. Block that fragment and carry on.
 *
 * This used to stop the packet. `faultedOut` set the orchestration to
 * NEEDS_HUMAN and returned, which aborted the rest of the advance — and since
 * `advancePacket` short-circuited on NEEDS_HUMAN at the time, every later call
 * did nothing at all. So one fragment whose verification died took the whole
 * packet with it, permanently.
 *
 * That short-circuit is **gone** — see the terminal-status note below, which
 * removed it deliberately — and this sentence is kept in the past tense rather
 * than deleted, because a reader who takes it as current will conclude that a
 * NEEDS_HUMAN packet is never re-entered. It is, on every tick, which is the
 * whole reason `faultedOut` had to stop overwriting the reason it finds there.
 *
 * On the live packet that was Texas. Four other fragments were sitting
 * VALIDATING with real research on them — California, Florida, New York,
 * Illinois — and not one could be handed a verification job, because the loop
 * that mints them returned at Texas before reaching any of them. Two worker
 * sessions in a row reported the same thing: the queue never offers a
 * verification, only work that has already been done.
 *
 * A fault is about a fragment. The packet's own end state is decided where it
 * always was — when everything has finished, or when nothing left can move.
 */
async function faultedFragment(input: {
  orchestration: ResearchOrchestration;
  fragment: ResearchFragment;
  what: string;
}): Promise<void> {
  const reason =
    `A ${input.what} work item for this fragment finished without recording anything. ` +
    'Its research is kept; reissue the verification or give the fragment another attempt.';
  await blockFragment(input.fragment.id, { blockedReason: reason });
  await recordEvent({
    projectId: input.orchestration.projectId,
    layerId: input.orchestration.layerId,
    entityType: 'RUN',
    entityId: input.orchestration.runId,
    eventType: 'RESEARCH_FRAGMENT_REJECTED',
    payload: {
      orchestrationId: input.orchestration.id,
      fragmentId: input.fragment.id,
      fragmentKey: input.fragment.fragmentKey,
      what: input.what,
      reason,
    },
  });
}

/**
 * The sentence this writes when it genuinely has nothing else to say.
 *
 * Exported so the one reader that has to tell a preserved diagnosis from this
 * fallback can compare against it rather than against a copy.
 */
/** What a goal round with nobody to ask says when it ends rather than parks. */
export const GOAL_ROUND_ENDS =
  'This round belongs to a research goal with no mission, so it ends here and the goal may start its next round.';

/**
 * A research goal's round with no mission behind it: a park would reach no
 * person and would hold the goal's next round (`goalContinuation` treats a
 * NEEDS_HUMAN packet as live), so the runner ends such a round FAILED instead.
 */
async function nobodyToAsk(orchestration: ResearchOrchestration): Promise<boolean> {
  return (
    orchestration.goalId !== null &&
    orchestration.goalId !== undefined &&
    !(await getMissionByOrchestration(orchestration.id))
  );
}

export function faultedOutReason(what: string): string {
  return (
    `A ${what} work item finished without recording anything, and nothing was ` +
    'recorded about why. The packet cannot continue on its own: re-plan it, or ' +
    'investigate the work item.'
  );
}

/**
 * What the newest item for this target recorded, or null. A FAILED item with a
 * summary gives its worker's own reason; otherwise a SUCCEEDED item that filed
 * nothing is named by id, so the park cites the row a person would investigate
 * rather than saying nothing was recorded.
 */
function lastItemFailure(
  items: WorkItem[] | undefined,
  predicate: ((item: WorkItem) => boolean) | undefined,
): string | null {
  if (!items || !predicate) return null;
  const newest = (list: WorkItem[]): WorkItem | undefined =>
    [...list].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))[0];
  const own = items.filter(predicate);
  const failed = newest(own.filter((item) => item.state === 'FAILED' && (item.resultSummary?.trim().length ?? 0) > 0));
  if (failed) {
    return `The last ${failed.workType} work item failed (${failed.failureCategory ?? 'UNKNOWN'}): ${failed.resultSummary!.trim()}`;
  }
  // A no-op success is the one other ended state a park reaches with nothing on
  // the orchestration; name its row so the park cites what to investigate.
  const last = newest(own.filter((item) => item.state === 'SUCCEEDED'));
  if (!last) return null;
  const summary = last.resultSummary?.trim();
  return (
    `The last ${last.workType} work item (${last.id}) ended ${last.state}` +
    ' without recording what it exists to record' +
    (summary ? `: ${summary}` : ', and its row carries no reason') +
    `. ${own.length} item(s) for this target; the packet cannot continue on its own: re-plan it, or investigate that item.`
  );
}

/**
 * Stop the packet, and do not overwrite a diagnosis with a guess.
 *
 * This used to assert its own cause — "investigate why the worker completed
 * without submitting" — and that sentence names a party this function has not
 * established anything about. `fileResearchPacket` records the specific reason
 * when a report cannot be filed, naming the provider's own refusal; and
 * `NEEDS_HUMAN` was deliberately removed from the terminal list above, so such
 * a packet **is** re-entered on the next tick, reaches this branch with
 * `documentId` still null, and used to have that reason replaced by this one.
 *
 * Four production Cash discovery rounds parked reading "investigate why the
 * worker completed without submitting", about workers that had submitted
 * correctly and a Brain that could not store the bytes — the Supabase key
 * refusal §25's filenames caused. The cause was recorded and then destroyed by
 * a downstream sentence, which is why the fault was untraceable, and it is
 * §33's own defect: the evidence was right and the sentence about it was wrong.
 *
 * So the reason already on the row wins. A reader is owed *which* condition
 * this is, and Brain knows: a recorded reason means something failed and said
 * so, and its absence means the item finished having recorded nothing at all.
 * Those have different remedies, and a function that cannot tell them apart
 * must say so rather than pick the one that reads like an explanation.
 *
 * `completedAt` is still stamped either way, because the packet has stopped
 * whichever it was.
 */
async function faultedOut(input: {
  orchestration: ResearchOrchestration;
  fragment?: ResearchFragment | null;
  what: string;
  /**
   * The target's items, when the caller has them. A failed item records its
   * worker's own reason in `resultSummary`; that is a recorded reason, and
   * saying "nothing was recorded about why" over it is §33's defect again.
   */
  items?: WorkItem[];
  predicate?: (item: WorkItem) => boolean;
}): Promise<AdvanceResult> {
  const recorded = input.orchestration.failureReason?.trim();
  const reason =
    recorded && recorded.length > 0
      ? recorded
      : (lastItemFailure(input.items, input.predicate) ?? faultedOutReason(input.what));
  if (input.fragment) {
    await blockFragment(input.fragment.id, { blockedReason: reason });
  }
  await parkOrchestration(input.orchestration.id, reason, { stampCompleted: true });
  return {
    orchestrationId: input.orchestration.id,
    status: 'NEEDS_HUMAN',
    enqueued: [],
    waitingOn: `a person: ${reason}`,
  };
}

/**
 * How far an approved goal's own research is lifted in the shared queue.
 *
 * Owner, 2026-11-03: the seven openings the $10K goal's constructed rounds
 * filed must be researched first. Production: their deep dives waited while
 * the one operator slot spent 7.5 hours on a dive for an unrelated opening,
 * and path questions about $0.06-a-word content pricing held ten of the
 * grant's thirteen slots. Capacity was not the lever — the free model
 * providers were answering 503/429 — the order was. Priority is the queue's
 * own field, honoured by every claimant (Routine or free lane) alike, so no
 * second scheduler is involved.
 */
export const GOAL_PRIORITY_BOOST = 2;

/**
 * Whether a packet is an approved goal's own research: a goal round's question
 * (constructed or lens), or a question about an opening a goal round found.
 * Point lookup narrows the shared goal predicate to this packet's candidates;
 * all existing goal membership rules and the linked-packet fallback still apply.
 */
export async function servesGoalSearch(orchestrationId: string): Promise<boolean> {
  try {
    // This packet lookup already bounds the mission and candidate. Probing its
    // candidate directly avoids rebuilding every goal's candidate sets for
    // each new member of the research packet.
    const row = await getDb().get<{ one: number }>(
      `WITH packet_candidates AS MATERIALIZED (
          SELECT c.id, c.project_id, m.orchestration_id
            FROM russell_missions m JOIN russell_candidates c ON c.id = m.candidate_id
           WHERE m.orchestration_id = ?
        )
        SELECT 1 AS one FROM packet_candidates c WHERE (${goalIdeaSql('c', true)}
          OR EXISTS (
            SELECT 1 FROM cash_opportunities vop JOIN cash_discovery_rounds vr ON vr.id = vop.discovery_round_id
             WHERE vr.bucket_id LIKE 'goal-%' AND vop.validation_orchestration_id = c.orchestration_id))
        LIMIT 1`,
      [orchestrationId],
    );
    if (row) return true;
    // Any approved, live goal's own packet: linked to the goal, or reached through a mission or idea it links.
    const linked = await getDb().get<{ one: number }>(
      `SELECT 1 AS one FROM research_orchestrations o WHERE o.id = ? AND o.id IN (${liveGoalPacketIdsSql()})`,
      [orchestrationId],
    );
    return !!linked;
  } catch {
    return false;
  }
}

/**
 * How much further a live goal's plan-read research is lifted, beyond
 * `GOAL_PRIORITY_BOOST`: the packets whose answer a goal's plan reads directly
 * — its own price and plan questions, and the deep dive (or validation) of an
 * opening the goal links, which files the opening's EVIDENCE card facts.
 *
 * Production 2026-11-25 16:30Z (read-only `planningEval stall --run all`): 552
 * evaluation-goal missions RUNNING and 9 DONE; 469 of their research fragments
 * QUEUED, every one at priority 8 (6 + the goal boost), oldest 07:59Z, while
 * the free lane — admitting two or three fragments at a time Brain-wide because
 * the day's keyed web search was spent (`fragmentSearchRoom`) — finished 6–20
 * evaluation fragments an hour. At one priority the shared queue is FIFO, so a
 * goal created at 12:00Z queued behind ~400 older fragments of other goals'
 * narrow questions (a day at that rate), its route dives were judged but held
 * no slot, and after hours it had 0 EVIDENCE facts and 0 harvested answers.
 * The plan reads a dive and a price or plan question; it reads a narrow
 * question only through them. The step is the queue's own priority, honoured by
 * every claimant, so no second scheduler is involved.
 */
export const GOAL_PLAN_READ_BOOST = 1;

/** Whether a packet answers what a live goal's plan reads: its price or plan question, or a linked opening's dive or validation. */
export async function servesGoalPlanRead(orchestrationId: string): Promise<boolean> {
  try {
    const row = await getDb().get<{ one: number }>(
      `SELECT 1 AS one FROM russell_missions m JOIN russell_candidates c ON c.id = m.candidate_id
        WHERE m.orchestration_id = ? AND (${goalPriceSql('c')} OR ${goalDiveSql('c')})
       UNION ALL
       SELECT 1 AS one FROM cash_opportunities vop
        WHERE vop.validation_orchestration_id = ? AND vop.id IN (${liveGoalOpeningIdsSql()})
       LIMIT 1`,
      [orchestrationId, orchestrationId],
    );
    return !!row;
  } catch {
    return false;
  }
}

/** The priority step a packet's work items take: the goal boost, and the plan-read step on top of it. */
export async function goalResearchBoost(orchestrationId: string): Promise<number> {
  // What a live goal's plan reads is that goal's research by definition, so it is asked first.
  if (await servesGoalPlanRead(orchestrationId)) return GOAL_PRIORITY_BOOST + GOAL_PLAN_READ_BOOST;
  return (await servesGoalSearch(orchestrationId)) ? GOAL_PRIORITY_BOOST : 0;
}

async function enqueueResearchItem(input: {
  orchestration: ResearchOrchestration;
  type: string;
  fragment?: ResearchFragment | null;
  payload?: Record<string, unknown>;
  priority?: number;
  bundleKey?: string | null;
}): Promise<{ workType: string; workItemId: string; fragmentKey: string | null }> {
  const definition = workType(input.type);
  const boost = await goalResearchBoost(input.orchestration.id);
  const item = await enqueueWork({
    projectId: input.orchestration.projectId,
    workType: input.type,
    payload: definition.validate(input.payload ?? {}),
    requiredScopes: definition.requiredScopes as WorkerScope[],
    maxAttempts: definition.defaultMaxAttempts,
    orchestrationId: input.orchestration.id,
    fragmentId: input.fragment?.id ?? null,
    // Named on the item so a worker can claim the set a bundle describes,
    // without the bundle ever becoming one item and one idempotency scope.
    bundleKey: input.bundleKey ?? null,
    priority: Math.min(9, (input.priority ?? 6) + boost),
    // The Brain created this, not a person and not a worker. A worker cannot
    // create its own work, which is why no worker scope grants enqueueing.
    createdByType: 'SYSTEM',
  });
  return {
    workType: input.type,
    workItemId: item.id,
    fragmentKey: input.fragment?.fragmentKey ?? null,
  };
}

/**
 * Fragments that can never start, and the dependencies that doomed them.
 *
 * `readyToResearch` waits for a dependency to be accepted, and says plainly
 * that a dependency which ended BLOCKED never will. What it does not say is
 * what happens next, and until now the answer was nothing: a fragment stuck
 * behind a failed dependency is not TERMINAL, so `advancePacket` counted it as
 * "still in progress" and returned that answer forever. The packet could never
 * reach synthesis and could never reach a person. It reported progress it was
 * not making — the same lie §9 forbids a planner to tell about a document it
 * cannot read.
 *
 * A dependency dooms a fragment when it is terminal without being accepted, or
 * when it is itself doomed, or when no fragment carries that key at all. The
 * third is worth including: a plan naming a dependency that does not exist is
 * waiting on something that cannot arrive.
 *
 * Computed to a fixpoint, because doom is transitive — a penalty fragment
 * waiting on a trigger fragment waiting on a boundary fragment that failed is
 * as stuck as the boundary one.
 *
 * Nothing is mutated. A doomed fragment stays QUEUED, because repairing the
 * dependency un-dooms it and a status written here would have to be unwritten.
 */
function doomedBy(fragments: ResearchFragment[]): Map<string, string[]> {
  const byKey = new Map(fragments.map((fragment) => [fragment.fragmentKey, fragment]));
  const doomed = new Map<string, string[]>();

  for (let pass = 0; pass < fragments.length + 1; pass += 1) {
    let changed = false;
    for (const fragment of fragments) {
      if (TERMINAL_FRAGMENT.has(fragment.status) || doomed.has(fragment.fragmentKey)) continue;
      // Only a HARD dependency dooms. A conditional dependent can be
      // researched and stated as a conditional, and a sequencing one was never
      // waiting on an answer at all — writing either of them off because a
      // neighbour failed is what cost the first live packet five fragments
      // nobody ever attempted.
      const blockers = fragment.dependsOn
        .filter((declared) => declared.kind === 'HARD')
        .map((declared) => declared.key)
        .filter((key) => {
          const dependency = byKey.get(key);
          if (!dependency) return true;
          if (doomed.has(key)) return true;
          return TERMINAL_FRAGMENT.has(dependency.status) && dependency.status !== 'ACCEPTED';
        });
      if (blockers.length > 0) {
        doomed.set(fragment.fragmentKey, blockers);
        changed = true;
      }
    }
    if (!changed) break;
  }
  return doomed;
}

/** Which fragments may start: every dependency of theirs has been accepted. */
function readyToResearch(fragments: ResearchFragment[]): ResearchFragment[] {
  const accepted = new Set(
    fragments.filter((f) => f.status === 'ACCEPTED').map((f) => f.fragmentKey),
  );
  const byKey = new Map(fragments.map((fragment) => [fragment.fragmentKey, fragment]));
  return fragments.filter((fragment) => {
    if (fragment.status !== 'QUEUED') return false;
    // A dependency that ended BLOCKED never becomes accepted, so a fragment
    // waiting on it waits forever. That is deliberate rather than an oversight:
    // the honest outcome is that the packet is short a foundation, and the
    // packet assessment says so. Silently starting it would produce an answer
    // resting on a definition nobody established.
    return fragment.dependsOn.every((declared) => {
      if (declared.kind === 'SEQUENCING') return true;
      if (declared.kind === 'HARD') return accepted.has(declared.key);
      // CONDITIONAL: the dependency has to have *finished*, so the dependent
      // knows what it is conditioning on. It does not have to have succeeded.
      const dependency = byKey.get(declared.key);
      return dependency ? TERMINAL_FRAGMENT.has(dependency.status) : true;
    });
  });
}

/**
 * Which of a fragment's dependencies it is never going to get.
 *
 * A dependency is unmet when the fragment carrying that key has finished
 * without being accepted, or when no fragment carries the key at all. Both mean
 * the same thing to whatever is waiting: the foundation it was promised is not
 * coming, and no further attempt at *this* fragment changes that.
 *
 * One direct level only. Transitive doom is `doomedBy`'s job; this answers the
 * narrower question of what to name in a reason a person reads.
 */
function unmetDependencies(
  fragment: ResearchFragment,
  byKey: Map<string, ResearchFragment>,
): { key: string; became: string }[] {
  const unmet: { key: string; became: string }[] = [];
  for (const declared of fragment.dependsOn) {
    // Sequencing is a preference about order. It never blocks and it never
    // dooms, so it is never unmet.
    if (declared.kind === 'SEQUENCING') continue;
    const dependency = byKey.get(declared.key);
    if (!dependency) {
      unmet.push({ key: declared.key, became: 'no fragment carries that key' });
      continue;
    }
    if (TERMINAL_FRAGMENT.has(dependency.status) && dependency.status !== 'ACCEPTED') {
      unmet.push({ key: declared.key, became: dependency.status });
    }
  }
  return unmet;
}

/**
 * Fragments that can never start become terminal, naming exactly why.
 *
 * `doomedBy` deliberately mutates nothing, and said so: repairing a dependency
 * un-dooms its dependents, and a status written the moment doom appears would
 * have to be unwritten. That reasoning is right while anything else in the
 * packet can still move. It stops being right at the point nothing can — and
 * the packet was then left holding QUEUED fragments that no advance would ever
 * offer to a worker, forever, with the only account of it an aggregate sentence
 * on the orchestration.
 *
 * That is the state the live packet reached: two penalty fragments waiting on a
 * trigger fragment whose verification faulted. Every advance recomputed the
 * same doom, reported the same count, and moved nothing.
 *
 * So when every unfinished fragment is doomed, each one is resolved to BLOCKED
 * with its own reason. **BLOCKED rather than CANCELLED on purpose**:
 * `retryFragment` only accepts a BLOCKED fragment, so this is the status that
 * keeps the documented remedy — repair the dependency, then retry what was
 * waiting on it — actually available. A cancelled fragment is one nobody may
 * pick back up.
 */
/**
 * How a fragment says it was doomed by something else rather than by its own
 * evidence.
 *
 * Exported because a second reader needs it: `surfaceRecovery.ts` restores the
 * fragments that were stranded behind a blocked ancestor, and it must be able
 * to tell those apart from fragments that failed their own gate — restoring the
 * second kind would be re-running research that was correctly refused. Written
 * once here, beside the only thing that produces it, for the reason
 * `DISPATCHABLE_SQL` and `binScopeSql` are: a predicate spelled out in two
 * places is a predicate that will eventually disagree with itself.
 */
export const DEPENDENCY_DOOM_PREFIX = 'Not researched: it depends on';

async function blockOnFailedDependency(input: {
  orchestration: ResearchOrchestration;
  stranded: ResearchFragment[];
  fragments: ResearchFragment[];
}): Promise<void> {
  const { orchestration, stranded, fragments } = input;
  const byKey = new Map(fragments.map((fragment) => [fragment.fragmentKey, fragment]));
  const at = new Date().toISOString();

  for (const fragment of stranded) {
    const unmet = unmetDependencies(fragment, byKey);
    // Transitively doomed: its own dependencies are still live-looking, but
    // something further up is not coming. Name the whole chain rather than
    // nothing.
    const detail =
      unmet.length > 0
        ? unmet.map((entry) => `${entry.key} (${entry.became})`).join(', ')
        : dependencyKeys(fragment.dependsOn).join(', ');
    const reason =
      `${DEPENDENCY_DOOM_PREFIX} ${detail}, and that never arrives. ` +
      'Answering it would rest on a foundation nobody established. Repair the dependency ' +
      'and this fragment can be retried.';
    await blockFragment(fragment.id, { blockedReason: reason, completedAt: at });
    await recordEvent({
      projectId: orchestration.projectId,
      layerId: orchestration.layerId,
      entityType: 'RUN',
      entityId: orchestration.runId,
      eventType: 'RESEARCH_FRAGMENT_REJECTED',
      payload: {
        orchestrationId: orchestration.id,
        fragmentId: fragment.id,
        fragmentKey: fragment.fragmentKey,
        what: 'dependency',
        reason,
      },
    });
  }
}

/**
 * Record what this packet is not going to answer, and let it finish around it.
 *
 * Runs early on every advance where nothing is live and nothing is awaiting
 * approval, and only on a packet a person has authorized for `RECORD_GAPS`.
 * Returns how many requirements it closed, so the caller can re-derive rather
 * than guess what changed.
 *
 * **The condition is one thing: the fragment is BLOCKED and this path cannot
 * make it researchable again.** On the pull path that is every BLOCKED
 * fragment, and the reason is structural rather than incidental. §15 requires a
 * repair to search differently from every attempt before it; `repair.ts` is
 * what chooses that strategy from a named ladder filtered against earlier
 * attempts; and it is wired only to the in-process path. So the runner cannot
 * mint a second attempt at any attempt count — one that it did mint would
 * re-run a lane the last attempt already exhausted, which is the one thing
 * Option A forbids outright.
 *
 * **An earlier version of this drew the line at the repair budget, and that was
 * wrong.** It wrote off a fragment at `attempt >= maxRepairs` and left one at
 * attempt 1 alone, "because a fragment that has failed once still has a real
 * repair available". The repair it means is `retryFragment` — an *operator*
 * pressing a control, not something the runner can do — so the sentence was
 * true about a person and false about this code. The live packet made the
 * difference visible: `extraterritorial-nexus` sat BLOCKED at attempt 1 of 2
 * with no dependencies and nothing behind it, holding the last open mandatory
 * requirement, with an empty queue that no worker session could ever refill.
 * Waiting for a worker meant waiting forever.
 *
 * The reason is still recorded per fragment, because "its research ran out",
 * "its prerequisite never arrived" and "its evidence failed the gate" are
 * different facts about the packet even when they have the same consequence.
 * And a prerequisite that stranded a dependent is written off with it: a packet
 * cannot declare the penalty question out of scope while holding the trigger
 * question open, when the only reason the penalty is unanswerable is that the
 * trigger is. They are one unresolved area and are declared together.
 *
 * What keeps this narrow is not the attempt count. It is the caller's guard —
 * nothing live, nothing awaiting approval, nothing startable — and, before all
 * of it, a person having authorized this packet to record gaps at all. Remove
 * the authorization and the packet stops at NEEDS_HUMAN and stays there, which
 * is what invariant 20 is for.
 */
async function recordUnresolvedGaps(input: {
  orchestration: ResearchOrchestration;
  fragments: ResearchFragment[];
}): Promise<number> {
  const { orchestration, fragments } = input;
  const byKey = new Map(fragments.map((fragment) => [fragment.fragmentKey, fragment]));

  const writtenOff = new Map<string, ResearchFragment>();
  const because = new Map<string, string>();
  for (const fragment of fragments) {
    if (fragment.status !== 'BLOCKED') continue;
    const unmet = unmetDependencies(fragment, byKey);
    writtenOff.set(fragment.id, fragment);
    because.set(
      fragment.id,
      unmet.length > 0
        ? 'DEPENDENCY_UNMET'
        : fragment.attempt >= fragment.maxRepairs
          ? 'REPAIRS_EXHAUSTED'
          : 'NO_PLANNABLE_REPAIR',
    );
    // The prerequisite goes with its dependent, whatever state it ended in.
    for (const entry of unmet) {
      const dependency = byKey.get(entry.key);
      if (!dependency || writtenOff.has(dependency.id)) continue;
      writtenOff.set(dependency.id, dependency);
      because.set(dependency.id, 'STRANDED_A_DEPENDENT');
    }
  }
  if (writtenOff.size === 0) return 0;
  const unresolved = [...writtenOff.values()];

  const coverage = await listCoverage(orchestration.id);
  const byRequirement = new Map(coverage.map((entry) => [entry.requirementId, entry]));
  let closed = 0;

  const close = async (fragment: ResearchFragment, why: string): Promise<void> => {
    for (const requirementId of fragment.requirementIds) {
      const entry = byRequirement.get(requirementId);
      if (entry?.status === 'NOT_REQUIRED') continue;
      // A requirement with no coverage row at all has to be closable too.
      // Skipping it left the requirement permanently open — the planning pass
      // does write a row per proposed fragment, so this is rare, but "rare"
      // and "cannot happen" are different and the difference is a packet that
      // can never finish.
      const target =
        entry ??
        (await upsertCoverage({
          orchestrationId: orchestration.id,
          requirementId,
          status: 'NOT_REQUIRED',
          reasons: [why],
          claimIds: [],
          documentIds: [],
          confidence: 0,
          needsResearch: false,
        }));
      await overrideCoverage(target.id, {
        status: 'NOT_REQUIRED',
        note: why,
        needsResearch: false,
      });
      byRequirement.set(requirementId, { ...target, status: 'NOT_REQUIRED' });
      closed += 1;
    }
  };

  for (const fragment of unresolved) {
    const reason = fragment.blockedReason ?? 'no evidence path remained';
    const lead =
      because.get(fragment.id) === 'REPAIRS_EXHAUSTED'
        ? `Research exhausted after ${fragment.attempt} attempt(s)`
        : because.get(fragment.id) === 'DEPENDENCY_UNMET'
          ? 'Never researchable: a prerequisite of it ended without being accepted'
          : because.get(fragment.id) === 'STRANDED_A_DEPENDENT'
            ? 'Unresolved, and other fragments were waiting on it'
            : `Unresolved after ${fragment.attempt} attempt(s), with no further attempt this ` +
              'packet can plan';
    await close(
      fragment,
      `${lead}: ${reason} Recorded as an unresolved gap rather than answered, and the packet ` +
        'is filed without it.',
    );
  }

  // Nothing was narrowed, so nothing happened. Returning before the event
  // matters: `advancePacket` runs on every completion and every boot, and the
  // written-off fragments stay written off, so an event recorded on the way
  // past would be appended again on every pass until the packet went terminal.
  // `project_events` is append-only — a duplicate there is permanent.
  if (closed === 0) return 0;

  await recordEvent({
    projectId: orchestration.projectId,
    layerId: orchestration.layerId,
    entityType: 'RUN',
    entityId: orchestration.runId,
    eventType: 'RESEARCH_COVERAGE_GAP',
    payload: {
      orchestrationId: orchestration.id,
      resolution: 'UNRESOLVED_GAP_RECORDED',
      // Named per fragment with why it is unresolved, because "the packet was
      // filed without four of its states" is a different fact from "one
      // fragment ran out of retries" and the event is the only durable record
      // of which one happened.
      unresolvedFragments: unresolved.map((fragment) => ({
        fragmentKey: fragment.fragmentKey,
        status: fragment.status,
        attempt: fragment.attempt,
        maxRepairs: fragment.maxRepairs,
        because: because.get(fragment.id) ?? 'NO_PLANNABLE_REPAIR',
      })),
      requirementsClosed: closed,
    },
  });
  return closed;
}

/**
 * Give a failed fragment the next attempt §15 says it is owed.
 *
 * The plan comes from `repair.ts`, which is the part that makes a second
 * attempt worth making: strategies come from a named ladder chosen from what
 * actually failed, and every one already used by an earlier attempt is filtered
 * out. A retry without that is the same search twice, which §15 forbids and
 * which is why this path had none.
 *
 * `retryFragment` creates the new attempt, carrying every declaration forward
 * so the repair is judged by the standard the last attempt failed — a repair
 * that relaxes the bar answers an easier question. It is idempotent on
 * (fragment, attempt), so two advances a millisecond apart produce one attempt.
 *
 * Returns how many it created, so the caller re-derives rather than guessing.
 */
/**
 * Which blocked fragments a repair would actually be minted for, and why not
 * for the rest.
 *
 * One answer with two readers: `mintRepairs`, which acts on `mintable`, and the
 * verdict branch, which hands `mintable` to `outcomeFor` and composes a
 * person's question out of `refused`. They used to ask two different
 * questions — `outcomeFor` the pure `attempt <= maxRepairs`, `mintRepairs` that
 * plus the dependency and the planner — so a packet whose only fragment was on
 * its last attempt read `AWAITING_REPAIR` to one and had nothing to mint for
 * the other, and the two wrote the status back and forth on every tick
 * (RES-8). A rule applied by one of two readers is worse than none.
 *
 * Read-only: nothing here writes, so asking it costs a read and decides
 * nothing.
 */
interface RepairAssessment {
  mintable: { fragment: ResearchFragment; plan: RepairPlan }[];
  refused: { fragment: ResearchFragment; reason: string }[];
}

async function assessRepairs(input: {
  orchestration: ResearchOrchestration;
  fragments: ResearchFragment[];
}): Promise<RepairAssessment> {
  const { orchestration, fragments } = input;
  const out: RepairAssessment = { mintable: [], refused: [] };
  const blocked = fragments.filter((fragment) => fragment.status === 'BLOCKED');
  if (blocked.length === 0) return out;

  const candidates = new Set(repairable(fragments).map((fragment) => fragment.id));
  const { buildRepairPlan } = await import('./repair.ts');
  const doomed = doomedBy(fragments);
  let history: ResearchFragment[] | null = null;

  for (const fragment of blocked) {
    if (!candidates.has(fragment.id)) {
      out.refused.push({
        fragment,
        reason:
          `${fragment.fragmentKey} has had ${fragment.attempt} of its ${fragment.maxRepairs} ` +
          'attempt(s); the last one is kept as unresolved rather than repeated',
      });
      continue;
    }
    // Doomed by a HARD dependency that never arrived? Repairing this one
    // changes nothing; the dependency is what needs the attempt.
    if (doomed.has(fragment.fragmentKey)) {
      out.refused.push({
        fragment,
        reason: `${fragment.fragmentKey} depends on research that ended without being accepted`,
      });
      continue;
    }
    history ??= await listFragments(orchestration.id);
    const claims = await listClaimsForFragment(fragment.id);
    const plan = buildRepairPlan(
      repairPlanInputFor(
        orchestration,
        fragment,
        claims,
        history.filter((entry) => entry.fragmentKey === fragment.fragmentKey),
      ),
    );
    /**
     * The ladder is exhausted, so there is no repair to make.
     *
     * `buildRepairPlan` says so by planning `MARK_UNRESOLVED` — when every
     * strategy this failure suggests has already been tried, or when the budget
     * is down to its last attempt. That is an instruction to stop, and creating
     * an attempt carrying it would be a fragment whose assignment is "do not
     * attempt this". It is left for the gap pass, which is where an honestly
     * unresolved fragment belongs.
     */
    if (plan.strategies.every((strategy) => strategy === 'MARK_UNRESOLVED')) {
      out.refused.push({
        fragment,
        reason:
          `every search strategy ${fragment.fragmentKey}'s failure suggests has already been ` +
          'tried, so another attempt would repeat a search',
      });
      continue;
    }
    out.mintable.push({ fragment, plan });
  }
  return out;
}

/**
 * A repair the grant would not pay for.
 *
 * `createFragments` charges the standing authority and throws
 * `FragmentBudgetRefused` when it is spent or expired. `mintRepairs` caught only
 * `FragmentNotRetryable`, so that refusal escaped `advanceOnce` on every tick:
 * production, 2026-10-13T01:28:59Z, "the standing authority has expired" thrown
 * from `mintRepairs` — the packet's status never moved and no reason was ever
 * written (RES-8, RES-9). It is carried out as a value now, and the caller stops
 * the packet with the grant's own words.
 */
class RepairRefusedByGrant extends Error {
  constructor(
    public readonly fragmentKey: string,
    public readonly detail: string,
  ) {
    super(detail);
    this.name = 'RepairRefusedByGrant';
  }
}

async function mintRepairs(input: {
  orchestration: ResearchOrchestration;
  fragments: ResearchFragment[];
  items: WorkItem[];
}): Promise<number> {
  const { orchestration, fragments } = input;
  const { mintable } = await assessRepairs({ orchestration, fragments });
  if (mintable.length === 0) return 0;

  const { describeRepairPlan } = await import('./repair.ts');
  const { retryFragment, FragmentNotRetryable } = await import('./reissue.ts');

  let created = 0;
  for (const { fragment, plan } of mintable) {
    try {
      const outcome = await retryFragment({
        fragmentId: fragment.id,
        reason: describeRepairPlan(plan),
        repairPlan: plan,
        actor: { type: 'SYSTEM', id: 'packet-runner' },
        // Never from inside the runner: see the option's own note. The caller
        // re-derives as soon as this loop finishes.
        advance: false,
      });
      if (outcome.status === 'RETRIED') created += 1;
    } catch (error) {
      if (error instanceof FragmentBudgetRefused) {
        throw new RepairRefusedByGrant(fragment.fragmentKey, error.detail);
      }
      // Not retryable is an ordinary answer here — the budget ran out between
      // the check and the call, or a later attempt already exists.
      if (!(error instanceof FragmentNotRetryable)) throw error;
    }
  }

  /**
   * No status is written here, deliberately.
   *
   * A minted repair is a QUEUED fragment, and the re-derive that follows will
   * enqueue research for it and set `RESEARCHING` — which is the truth, because
   * the packet has claimable work. Writing `AWAITING_REPAIR` from inside this
   * function overwrote that with a state meaning "waiting for something that is
   * not queued yet", on a packet whose queue was about to be full.
   *
   * `AWAITING_REPAIR` belongs to `outcomeFor`, on the judge path: the moment
   * between a MORE_RESEARCH verdict and the runner minting the attempt. This
   * function is what ends that moment, not what begins it.
   */
  return created;
}

/**
 * What `buildRepairPlan` is given for the next attempt of a failed fragment,
 * read from that attempt's own rows.
 *
 * This is the one reading of a failed attempt. The runner's minted repair and
 * an unplanned retry (`reissue.ts` `planForRetry`) plan the *same next
 * attempt*, so both take their input from here; when two copies of it drifted
 * apart, each disagreement cost a recovery (CAPABILITY:RESEARCH.RECOVERY.RETRY).
 */
export function repairPlanInputFor(
  orchestration: Pick<ResearchOrchestration, 'approvalEnvelopeId'>,
  fragment: ResearchFragment,
  claims: ResearchClaim[],
  history: ResearchFragment[],
): BuildRepairPlanInput {
  return {
    fragment,
    gate: gateShapeFor(fragment, claims),
    history,
    claims,
    // Splitting is decided on the in-process path by `shouldSplit`, which
    // reads the failed attempt's own passes. This path has the claims but not
    // that analysis, so it does not claim to know: a repair that should have
    // been a split is still a repair, and the next attempt's failure will say
    // so more clearly than a guess here would.
    splitRequired: false,
    // Attempts left, counted from the attempt that failed.
    remainingBudget: Math.max(0, fragment.maxRepairs - fragment.attempt + 1),
    // The stored cause chooses the ladder (the classifier for a legacy row),
    // and the packet's own envelope narrows the unreadable rungs to source
    // classes it already admits.
    blockCause: blockCauseOf(fragment),
    envelope: orchestration.approvalEnvelopeId
      ? getApprovalEnvelope(orchestration.approvalEnvelopeId)
      : null,
  };
}

/**
 * The gate result this fragment already received, rebuilt from its own rows.
 *
 * `buildRepairPlan` needs the whole `GateResult` — which conditions failed,
 * which lanes are empty, how many independent sources the accepted evidence
 * actually rests on — and none of that is stored as a blob. What is stored is
 * every decision it was made of: each claim carries its own `accepted`,
 * `rejectionReason` and `validationState`, and the fragment carries the two
 * verdicts and the reason it was blocked.
 *
 * So this reads the recorded decisions rather than re-judging the evidence.
 * That distinction is §12's: acceptance is decided once, at the gate. Calling
 * `applyGate` again here would be a second judgement — over claims whose
 * verification verdicts are not all persisted, so it could quietly reach a
 * different answer than the one the fragment was actually failed for, and plan
 * a repair for a failure that never happened.
 *
 * Counting is delegated to `standards.ts`, the same module the gate itself
 * used, so "how many independent sources" means one thing in both places.
 */
export function gateShapeFor(fragment: ResearchFragment, claims: ResearchClaim[]): GateResult {
  const results: ClaimJudgement[] = claims.map((claim) => ({
    claimId: claim.id,
    accepted: claim.accepted,
    failedCondition: claim.accepted ? null : conditionFor(claim),
    reason: claim.accepted ? null : (claim.rejectionReason ?? claim.validationDetail),
  }));
  const accepted = claims.filter((claim) => claim.accepted);

  const coverage: LaneCoverage[] = fragment.requiredEvidence.map((lane) => {
    const inLane = accepted.filter((claim) => claim.evidenceLane === lane.id);
    // The same floor the gate applied, read from the same function, so a
    // repair plan is made against the bar the fragment was actually judged at.
    const floor = laneFloor(lane);
    const examples = new Set(
      inLane.map((claim) => exampleIdentity(claim)).filter((id): id is string => id !== null),
    );
    const sources = countIndependentSources(inLane);
    return {
      lane: lane.id,
      description: lane.description,
      necessity: lane.necessity,
      evidenceKind: floor.kind,
      acceptedClaims: inLane.length,
      distinctExamples: examples.size,
      independentSources: sources,
      requiredExamples: floor.examples,
      requiredIndependentSources: floor.independentSources,
      meetsThreshold:
        inLane.length > 0 &&
        examples.size >= floor.examples &&
        sources >= floor.independentSources,
    };
  });

  const independentSources = countIndependentSources(accepted);
  const failedConditions = new Set<GateCondition>();
  // Per-claim: the condition each rejected claim actually failed.
  for (const result of results) {
    if (result.failedCondition) failedConditions.add(result.failedCondition);
  }
  // Fragment-wide: an empty lane or too few publishers is a coverage failure
  // whatever the individual claims did, and it is the one that decides the
  // ladder most often.
  // Only a REQUIRED lane failing is a coverage failure — the same rule the gate
  // itself applies, and it has to be the same here or a repair would be planned
  // for a lane that never blocked anything.
  if (coverage.some((lane) => !lane.meetsThreshold && lane.necessity === 'REQUIRED')) {
    failedConditions.add('COVERAGE');
  }
  if (independentSources < fragment.minIndependentSources) failedConditions.add('COVERAGE');

  const reason = fragment.blockedReason ?? fragment.missingEvidence ?? '';
  return {
    integrity: fragment.integrityVerdict === 'PASS' ? 'PASS' : 'FAIL',
    sufficiency: fragment.sufficiencyVerdict === 'SUFFICIENT' ? 'SUFFICIENT' : 'INSUFFICIENT',
    // A claim whose source could not be read is not a rejected claim (§4 of the
    // correction batch), so it is reported here rather than counted as failure.
    unresolvedRetrieval: claims
      .filter((claim) => claim.retrievalState !== 'RETRIEVED')
      .map((claim) => ({
        claimId: claim.id,
        claim: claim.claim,
        sourceUrl: claim.sourceUrl,
        state: claim.retrievalState,
        reason: claim.rejectionReason ?? unresolvedRetrievalReason(claim.retrievalState),
      })),
    claims: results,
    acceptedClaims: accepted.length,
    rejectedClaims: results.filter((result) => !result.accepted).length,
    independentSources,
    coverage,
    duplicateSourceGroups: duplicateGroups(accepted),
    failedConditions: [...failedConditions],
    reasons: reason ? [reason] : [],
    unresolvedGaps: fragment.missingEvidence ? [fragment.missingEvidence] : [],
  };
}

/**
 * Which gate condition a rejected claim failed, from what its row records.
 *
 * The condition itself is not a column — only the sentence the gate wrote when
 * it rejected the claim. Those sentences come from `gate.ts` and are stable, so
 * matching them recovers the condition for the common cases; anything
 * unrecognised falls through to `SOURCE_SUPPORTS`, which is the broadest ladder
 * and therefore the safe default: it proposes more places to look rather than
 * fewer.
 */
function conditionFor(claim: ResearchClaim): GateCondition {
  if (claim.validationState === 'NO_EVIDENCE') return 'LOCATOR';
  if (!claim.sourced) return 'SOURCE_URL';
  if (claim.derived) return 'DERIVATIONS';
  if (claim.contradictionState === 'CONTESTED' || claim.contradictionState === 'REFUTED') {
    return 'CONTRADICTIONS';
  }
  const reason = (claim.rejectionReason ?? '').toLowerCase();
  for (const [condition, needle] of GATE_CONDITION_HINTS) {
    if (reason.includes(needle)) return condition;
  }
  return 'SOURCE_SUPPORTS';
}

/** Recovering which gate condition failed from the sentence it recorded. */
const GATE_CONDITION_HINTS: [GateCondition, string][] = [
  ['SOURCE_URL', 'no usable source'],
  ['SOURCE_SUPPORTS', 'directly support'],
  ['SOURCE_SUPPORTS', 'nothing confirms'],
  ['LOCATOR', 'passage'],
  ['SCOPE_MATCH', 'scope'],
  ['SCOPE_MATCH', 'geography'],
  ['SCOPE_MATCH', 'timeframe'],
  ['CONTRADICTIONS', 'contradiction'],
  ['COVERAGE', 'lane'],
  ['DERIVATIONS', 'calculation'],
];

/**
 * Decide what work should exist for this packet, and make it so.
 *
 * Idempotent by construction: every branch checks the queue for live work of
 * the kind it is about to create before creating any.
 */
/**
 * Give the packet's bin back one assignment per work item it actually completed.
 *
 * The rule lives in `creditBinAttempt`; this is the packet's side of it, and it
 * is written as a re-derivation from rows rather than as a hook on the
 * completion path. Three reasons, all of which this codebase has needed before:
 * a work item can be completed through the MCP tool or the HTTP route, and a
 * guard on one entrance is not a guard; a credit lost to a crash between the
 * completion and the hook would silently shorten the bin's budget for ever; and
 * `advancePacket` is already the one funnel every one of those paths runs
 * through, including the boot sweep.
 *
 * Re-deriving is safe precisely because the credit is exactly-once at the
 * database: walking the same ten completed items on every tick writes nothing
 * after the first pass.
 *
 * Never throws. A bin's budget is an operational convenience; the packet's own
 * progress is the fact, and a counter that could fail a completion would make
 * the accounting more important than the work.
 */
async function creditPacketProgress(orchestrationId: string): Promise<void> {
  try {
    const orchestration = await getOrchestration(orchestrationId);
    if (!orchestration) return;
    const bin = await binForOrchestration(orchestrationId);
    // No bin, or nothing to give back. The common case on most ticks.
    if (!bin || bin.attemptCount <= 0) return;

    const items = (await listWorkItemsForOrchestration(orchestrationId)).filter(
      (item) => item.state === 'SUCCEEDED',
    );
    for (const item of items) {
      await creditBinAttempt({
        binId: bin.id,
        key: item.id,
        orchestrationId,
        workItemId: item.id,
      });
    }
  } catch (error) {
    console.error('[brain] could not credit the packet bin its completed work:', error);
  }
}

/**
 * Every advance, with the one thing that must be true when it returns.
 *
 * **A non-terminal packet may never sit with an empty queue and no reason.**
 * That state is invisible: nothing is claimable, so no worker touches it;
 * nothing is terminal, so no report says it is finished; and the runner is only
 * called when something completes, which nothing will. The first live packet
 * spent a day in it.
 *
 * `AWAITING_REPAIR` with only a sentence is the same failure wearing a better
 * word, so it is held to the stronger test: either there is claimable or leased
 * repair work, or a fragment carries a `next_retry_at` saying when it returns.
 * With neither, the packet is not awaiting anything and belongs to a person.
 *
 * Checked here rather than at each of the dozen returns, because a rule
 * enforced at some exits is a rule with a hole at the others.
 */
export async function advancePacket(orchestrationId: string): Promise<AdvanceResult> {
  // Before anything else: an assignment that completed an item is not an
  // assignment that achieved nothing. Derived from rows and exactly-once by
  // construction, so it reaches the same answer from a completion, an
  // approval, a repair or a boot sweep — see `creditBinAttempt`.
  await creditPacketProgress(orchestrationId);
  /*
   * And retire any audit role that has already been argued, before the packet
   * is judged by what is outstanding. Derived from rows and idempotent, so it
   * reaches an item stranded hours ago and writes nothing once it has.
   */
  {
    const orchestration = await getOrchestration(orchestrationId);
    if (orchestration) await finishRecordedAuditRoles(orchestration);
  }
  const result = await advanceOnce(orchestrationId);
  if (TERMINAL_ORCHESTRATION.has(result.status)) return result;

  const live = (await listWorkItemsForOrchestration(orchestrationId)).filter((item) =>
    LIVE_ITEM.has(item.state),
  );
  if (live.length > 0) return result;

  if (result.status === 'AWAITING_REPAIR') {
    const fragments = await currentFragments(orchestrationId);
    /*
     * A retry time is a wait only while it is still ahead. One that has passed
     * is a repair that is due: reading it as a wait left the packet live, idle
     * and holding its slot until the progress deadline wrote its research off
     * as FAILED — a due, still-allowed repair lost instead of run.
     */
    const now = queueNow();
    const waiting = fragments.some((fragment) => fragment.nextRetryAt !== null && fragment.nextRetryAt > now);
    if (waiting) return result;
    /*
     * Nothing is scheduled to return, so the one repair answer decides: a
     * repair it would still mint is minted here and the packet moves on; one
     * it refuses parks the packet with those refusals in its words.
     */
    const orchestration = await getOrchestration(orchestrationId);
    const repairs = orchestration
      ? await assessRepairs({ orchestration, fragments })
      : { mintable: [], refused: [] };
    if (orchestration && repairs.mintable.length > 0) {
      let minted = 0;
      try {
        minted = await mintRepairs({ orchestration, fragments, items: live });
      } catch (error) {
        if (!(error instanceof RepairRefusedByGrant)) throw error;
        const reason =
          `A repair attempt for ${error.fragmentKey} was refused by the permission this packet ` +
          `runs under: ${error.detail}. Nothing was researched or spent on it, and every earlier ` +
          'attempt and accepted claim is kept. Renewing or extending that permission lets the ' +
          'repair run on the next tick; stopping the work is the other answer.';
        await parkOrchestration(orchestrationId, reason, { stampCompleted: true });
        return { ...result, status: 'NEEDS_HUMAN', waitingOn: `a person: ${reason}` };
      }
      if (minted > 0) return await advancePacket(orchestrationId);
    }
    const detail = repairs.refused.map((entry) => entry.reason).join('; ');
    await parkOrchestration(orchestrationId,
        'The packet was left awaiting a repair that has no claimable work and no scheduled ' +
        'time to return' +
        (detail ? ` (${detail})` : '') +
        '. Nothing would ever pick it up, so it is a decision rather than a wait.', { stampCompleted: true });
    return { ...result, status: 'NEEDS_HUMAN', waitingOn: 'a person: no repair is actually pending' };
  }

  if (result.status === 'NEEDS_HUMAN') return result;

  /**
   * A packet waiting for a person to approve its plan has an empty queue on
   * purpose, and that is the §16 gate rather than a stall.
   *
   * This guard exists to catch a packet nothing will ever pick up. A packet
   * held at approval is picked up the moment somebody approves it, the console
   * shows it as awaiting approval, and the runner is called again by the
   * approval itself. Downgrading it to NEEDS_HUMAN would be true in the
   * uselessly literal sense — a human is indeed needed — while destroying the
   * distinction between "waiting for the approval it was designed to wait for"
   * and "stuck in a state no one can resolve".
   *
   * Read from the rows rather than from `waitingOn`, which is prose.
   */
  const unapproved = (await currentFragments(orchestrationId)).filter(
    (fragment) => fragment.status === 'PLANNED',
  );
  if (unapproved.length > 0) return result;

  /**
   * Any other non-terminal status with an empty queue is the bug this guard
   * exists for. It is reported rather than repaired: inventing work here would
   * hide whichever branch failed to mint or to conclude.
   */
  await parkOrchestration(orchestrationId,
      `The packet was left ${result.status} with nothing queued and nothing to do` +
      `${result.waitingOn ? ` (waiting on: ${result.waitingOn})` : ''}. That state cannot ` +
      'resolve itself, so it is a decision rather than a wait.', { stampCompleted: true });
  return { ...result, status: 'NEEDS_HUMAN', waitingOn: `a person: left ${result.status} with an empty queue` };
}

/**
 * A plan the grant will not pay for stops as a decision, not an exception.
 *
 * `createFragments` refuses the whole batch when the standing authority's
 * bounded-question allowance is spent, and that has to reach a person: it is
 * exactly the shape §24 calls stuck if it does not. The packet parks with the
 * grant's own sentence, and the answering control is the raise already on the
 * authority card — the owner sees which limit stopped it and can move it
 * without losing what has been spent.
 *
 * Not a fragment fault: nothing was attempted and nothing failed. The plan was
 * never allowed to exist, which is a different fact and reads differently to
 * whoever has to act on it.
 */
export async function refusedByBudget(
  orchestration: ResearchOrchestration,
  detail: string,
): Promise<AdvanceResult> {
  const reason =
    `${detail}. Nothing was researched and nothing was spent on this plan. ` +
    'Raising that limit on the permission you gave lets it continue; ' +
    'everything already used stays used.';
  await parkOrchestration(orchestration.id, reason, { stampCompleted: true });
  return {
    orchestrationId: orchestration.id,
    status: 'NEEDS_HUMAN',
    enqueued: [],
    waitingOn: `a person: ${reason}`,
  };
}

/**
 * Finish an audit item whose role has already been argued.
 *
 * A `RESEARCH_AUDIT` item exists to hand out exactly one role, and the pass is
 * that role's entire output. `brain_submit_audit` records the pass and stops —
 * "the first two roles record and stop" is deliberate and right — so the item
 * is finished by the worker's own `brain_complete_work`. A session that submits
 * and then runs out of time leaves the item leased with its work already done,
 * and the lease expiring makes it claimable again: the next arrival reads the
 * brief, sees the role outstanding, and argues it a second time.
 *
 * Production spent three hours there. `orc_91818deaa92a4172aa4e` recorded
 * ADVERSARIAL passes at 10:40, 13:01 and 13:14 while its item sat `LEASED
 * attempt 4/2`, and the judge was withheld throughout — correctly, because
 * `auditEligibility` requires both arguments *settled* and settled is a fact
 * about the item rather than about the pass.
 *
 * So the fact is reconciled where it belongs: from Brain's own rows, on the
 * advance every path already runs through. Not in the tool, because finishing
 * somebody's item there would make the worker's own completion fail its
 * ownership proof — the queue is right to refuse that and the contract is right
 * to ask for it. `cancelWork` rather than `completeWork` for the same reason
 * the `OTHER_LAYER` handoff uses it: it needs no lease to be current, it
 * advances the fencing generation so a late completion from the previous owner
 * matches nothing, and the row keeps its id, its attempts and its history.
 *
 * Scoped to the current round, so a pass from before an `OTHER_LAYER` handoff
 * never retires this round's item. Idempotent: an item already terminal is not
 * selected, so this writes nothing on every later pass.
 */
async function finishRecordedAuditRoles(orchestration: ResearchOrchestration): Promise<number> {
  let finished = 0;
  for (const item of await listWorkItemsForOrchestration(orchestration.id)) {
    if (item.workType !== 'RESEARCH_AUDIT') continue;
    /*
     * Never while somebody is holding it.
     *
     * A live lease is a session still working, and the contract asks that
     * session to complete its own item — which it cannot do if Brain has
     * retired it underneath, because `completeWork` re-proves the lease and
     * would refuse. So this waits for the lease to lapse, which is the exact
     * moment the item becomes claimable by somebody else and the repeat
     * becomes possible. Nothing about the compliant path changes.
     */
    if (item.state === 'LEASED' && item.leaseExpiresAt && item.leaseExpiresAt > queueNow()) continue;
    if (item.state !== 'QUEUED' && item.state !== 'LEASED') continue;
    const role = (item.payload as { role?: string }).role;
    if (role !== 'PRIMARY' && role !== 'ADVERSARIAL' && role !== 'JUDGE') continue;
    if (!(await auditRoleSubmitted(orchestration, role))) continue;
    await cancelWork(
      item.id,
      `The ${role} role this item hands out has already been argued in this round, and the ` +
        'pass is its whole output. Recorded as done rather than handed out again: a second ' +
        'session would argue the same role twice and hold the judge back while it did.',
    );
    finished += 1;
  }
  return finished;
}

async function advanceOnce(orchestrationId: string): Promise<AdvanceResult> {
  const orchestration = await getOrchestration(orchestrationId);
  if (!orchestration) {
    return { orchestrationId, status: 'GONE', enqueued: [], waitingOn: 'no such orchestration' };
  }

  /**
   * Only a genuinely finished packet stops the runner.
   *
   * `NEEDS_HUMAN` used to be in this list, and that was an intentional rule
   * applied at the wrong granularity rather than a slip. Three of these four
   * mean the packet is over. `NEEDS_HUMAN` means a decision is *outstanding* —
   * the packet is not finished, and other approved fragments may be perfectly
   * runnable. When the rule was written a fault killed the packet anyway, so
   * the difference never showed.
   *
   * It became load-bearing the moment `faultedFragment` let one fragment fail
   * without taking the packet with it. From then on a packet could be
   * NEEDS_HUMAN *and* hold healthy, approved, never-attempted work — and this
   * early return refused to mint any of it. Combined with
   * `listPendingOrchestrations`, which excluded the same status, the state was
   * absorbing: nothing re-entered it but an operator pressing a recovery
   * control.
   *
   * So a blocked fragment no longer prevents unrelated approved research from
   * becoming claimable. Nothing about *what* may be minted changes: the
   * per-target `alreadyCreated` guard, `stillRunning`, the attempt budget and
   * the fencing generation are all untouched, so work is still created exactly
   * once per (type, target) for the life of the packet.
   */
  const finished = [...TERMINAL_ORCHESTRATION];
  if (finished.includes(orchestration.status)) {
    /*
     * A terminal packet holds no live work.
     *
     * This branch used to return immediately, which is right about *minting*
     * work and wrong about the work already out there. The live packet shows
     * what that costs: `orc_d636b91950734d4f9b38` is `COMPLETE`, its report is
     * filed and audited — and two `RESEARCH_AUDIT` items are still `LEASED`
     * against it, one at `attempt 9/2`. An expired lease is claimable work
     * (§19), so a worker could still be sent for an audit of a packet that has
     * already been judged, spending an activation to be refused by the
     * completion contract.
     *
     * Cancelling is not destroying. `cancelWork` advances the fencing
     * generation, so a late completion from the previous holder matches
     * nothing, and the row keeps its id, its attempts, its history and the
     * reason it stopped. Idempotent by the state it produces: a packet whose
     * work is already retired finds nothing to retire and writes nothing, so
     * this runs once however often the packet is advanced.
     */
    await retireTerminalWork(orchestration);
    return {
      orchestrationId,
      status: orchestration.status,
      enqueued: [],
      waitingOn: `the packet is ${orchestration.status}`,
    };
  }

  const enqueued: AdvanceResult['enqueued'] = [];
  const fragments = await currentFragments(orchestration.id);
  let items = await itemsFor(orchestration);

  /**
   * Retire queued work its fragment has already outgrown.
   *
   * A worker that submits a fragment's claims and then *releases* the item
   * rather than completing it — which the contract tells it to do when its
   * allowance runs out — leaves a `RESEARCH_FRAGMENT` item sitting QUEUED while
   * its fragment has moved to VALIDATING. Nothing was stale about that item
   * when it was created and nothing removed it afterwards, so the queue kept
   * handing it out: a research assignment for a fragment that has already been
   * researched.
   *
   * That happened on the live packet. The worker was given one, recognised the
   * fragment as its own from a few minutes earlier, and released it rather than
   * file a second ledger. `brain_submit_claims` now refuses that submission
   * outright — but being refused is a worse outcome than never being offered
   * the work, and a queue that hands out work nobody should do is wrong on its
   * own terms.
   *
   * QUEUED only. An item a worker is holding is not stale: the fragment is very
   * likely VALIDATING *because* that worker just submitted, and cancelling
   * underneath it would fail the completion it is about to make.
   */
  const outgrown = items.filter((item) => {
    if (item.state !== 'QUEUED') return false;
    if (!item.fragmentId) return false;
    const fragment = fragments.find((candidate) => candidate.id === item.fragmentId);
    if (!fragment) return false;
    if (item.workType === 'RESEARCH_FRAGMENT') {
      return fragment.status !== 'QUEUED' && fragment.status !== 'RUNNING';
    }
    if (item.workType === 'RESEARCH_VERIFY') {
      return Boolean(fragment.integrityVerdict ?? fragment.sufficiencyVerdict);
    }
    return false;
  });
  if (outgrown.length > 0) {
    for (const item of outgrown) {
      await cancelWork(
        item.id,
        'Its fragment has already moved past the state this item serves, so doing it would ' +
          'duplicate work that is done.',
      );
    }
    items = await itemsFor(orchestration);
  }

  // ---- Nothing planned yet: ask for a plan. ------------------------------
  if (fragments.length === 0) {
    const planItem = (item: WorkItem): boolean => item.workType === 'RESEARCH_PLAN';
    if (stillRunning(items, planItem)) {
      return { orchestrationId, status: orchestration.status, enqueued: [], waitingOn: 'the plan' };
    }
    // A plan item that finished and produced no fragments. Not retried with a
    // fresh key; a person looks at it.
    if (alreadyCreated(items, planItem)) {
      return await faultedOut({ orchestration, what: 'planning' });
    }
    enqueued.push(await enqueueResearchItem({ orchestration, type: 'RESEARCH_PLAN', priority: 7 }));
    await updateOrchestration(orchestration.id, { status: 'PLANNING', currentPass: 'PLAN' });
    return { orchestrationId, status: 'PLANNING', enqueued, waitingOn: null };
  }

  // ---- Planned but not approved: stop. -----------------------------------
  //
  // The gate §16 requires. A PLANNED fragment is a proposal a person has not
  // looked at, and the runner must not be the thing that decides to spend the
  // allowance on it.
  /**
   * Close out research that has genuinely run out, before deciding anything.
   *
   * Option A, and it belongs here rather than in the stall branch below. The
   * first version was called only from `if (unfinished.length > 0)` — the case
   * where fragments are still waiting on something — and that is exactly the
   * case a finished-but-gapped packet is *not* in. When every fragment is
   * already terminal the stall branch never runs, so the gaps were never
   * recorded, and the mandatory-coverage check then refused the synthesis
   * forever. The packet had no live work, no claimable work, and no way
   * forward, which is the shape the operator was looking at.
   *
   * So it runs once, early, on every advance where nothing is live — before
   * approval, before the per-fragment loops, before the packet check — and
   * everything downstream reads the coverage it wrote.
   *
   * **And only when a person has authorized it for this packet.** Narrowing a
   * goal is a decision about one packet, not something the runner does because
   * it is stuck. Left as a default it would mean a Brain that can always
   * declare its way to "complete", which is the exact failure invariant 20
   * exists to prevent — I shipped it that way once and it was wrong. A packet
   * with no policy set and an exhausted mandatory requirement stops at
   * NEEDS_HUMAN and stays there, which is the honest outcome.
   *
   * Idempotent: it skips any requirement already NOT_REQUIRED and returns the
   * number it closed, so a second call on the same state closes zero and the
   * re-derive below cannot loop. It creates no work items itself, so it cannot
   * duplicate a fragment, a synthesis or an audit — the existing per-target
   * `alreadyCreated` guards are what mint, and they are untouched.
   */
  /**
   * Repair what can still be repaired, before writing anything off.
   *
   * §15's ladder — search differently from every attempt before it — lives in
   * `repair.ts` and was wired only to the in-process path. On the worker path a
   * failed fragment therefore got *zero* planned attempts, not two: it was
   * blocked, then declared a gap. That is most of the difference between this
   * packet and the archive's best research run, which reformulated and tried
   * different source ecosystems until it either had the answer or could say
   * precisely why it did not.
   *
   * Bounded exactly as the in-process path is: `MAX_FRAGMENT_ATTEMPTS`, and
   * every strategy filtered against every earlier attempt, so no two attempts
   * can be the same search twice.
   */
  if (!items.some((item) => LIVE_ITEM.has(item.state))) {
    let repaired = 0;
    try {
      repaired = await mintRepairs({ orchestration, fragments, items });
    } catch (error) {
      if (!(error instanceof RepairRefusedByGrant)) throw error;
      /*
       * The permission behind this packet will not pay for the repair. That is
       * a person's decision with an answering control (renewing or raising the
       * grant), and the next advance after it mints the repair. Compared before
       * it is written, so a packet re-entered every tick rewrites nothing.
       */
      const reason =
        `A repair attempt for ${error.fragmentKey} was refused by the permission this packet ` +
        `runs under: ${error.detail}. Nothing was researched or spent on it, and every earlier ` +
        'attempt and accepted claim is kept. Renewing or extending that permission lets the ' +
        'repair run on the next tick; stopping the work is the other answer.';
      if (orchestration.status !== 'NEEDS_HUMAN' || orchestration.failureReason !== reason) {
        await parkOrchestration(orchestrationId, reason, { stampCompleted: true });
      }
      return { orchestrationId, status: 'NEEDS_HUMAN', enqueued: [], waitingOn: `a person: ${reason}` };
    }
    if (repaired > 0) return await advancePacket(orchestrationId);
  }

  /**
   * The judgement layer, over the rows this pass is already holding.
   *
   * Placed after repairs deliberately. `mintRepairs` is §15's ladder — a
   * *different search for the same question* — and it recurses when it creates
   * one, so by the time this line is reached every question that could be tried
   * again already has an attempt. What is left for the director is the set of
   * decisions repair cannot make: which question the evidence settled, which
   * branch has stopped bearing on the decision, which disagreement nobody has
   * attacked, and what the goal still requires that nothing live is answering.
   *
   * `mayCreateWork` is this pass's own quiescence test, and the same one
   * `mintRepairs` uses. Bookkeeping — resolving a question the gate just
   * answered — runs on every advance, because it writes no work and a packet
   * whose findings were only recorded when it happened to be idle would report
   * a stale agenda for as long as anything was running. Opening a new question
   * waits for the queue to be empty, because the result a worker is holding may
   * be the very thing that makes it unnecessary.
   *
   * Anything it created is `PLANNED`, so the re-derive below lands on the
   * approval branch and the packet's own approval decides — the envelope, or
   * the person. No authorization exists in that faculty at all.
   */
  const directed = await directResearch({
    orchestration,
    fragments,
    mayCreateWork: !items.some((item) => LIVE_ITEM.has(item.state)),
  });
  if (directed.created > 0) {
    await recordEvent({
      projectId: orchestration.projectId,
      layerId: orchestration.layerId,
      entityType: 'RUN',
      entityId: orchestration.runId,
      eventType: 'RESEARCH_PLAN_REVISED',
      payload: {
        orchestrationId: orchestration.id,
        created: directed.created,
        applied: directed.applied,
        refused: directed.refused,
      },
    });
    return await advancePacket(orchestrationId);
  }

  if (
    orchestration.unresolvedGapPolicy === 'RECORD_GAPS' &&
    !items.some((item) => LIVE_ITEM.has(item.state)) &&
    !fragments.some((fragment) => fragment.status === 'PLANNED') &&
    // And nothing that could still be started. This is the guard that keeps
    // the rule narrow now that the attempt count no longer does: research that
    // has not been attempted may yet answer the requirement a blocked fragment
    // failed on, so writing anything off while a fragment is startable would
    // narrow the goal ahead of the evidence.
    readyToResearch(fragments).length === 0
  ) {
    const closed = await recordUnresolvedGaps({ orchestration, fragments });
    if (closed > 0) return await advancePacket(orchestrationId);
  }

  const awaitingApproval = fragments.filter((fragment) => fragment.status === 'PLANNED');
  if (awaitingApproval.length > 0) {
    /*
     * A plan a person authorized the limits of in advance.
     *
     * Everything above this line has already happened: the packet was planned
     * in full, by a worker, and the proposal is sitting in the database. What
     * the envelope decides is only whether *this* proposal is inside limits
     * somebody set before it existed — a pure function over these rows, with no
     * model asked and nothing to argue with.
     *
     * A miss is an escalation, not a negotiation. The packet stops at
     * NEEDS_HUMAN carrying every reason, because a plan outside what was
     * authorized is precisely the case a person needs to see.
     */
    const envelope = orchestration.approvalEnvelopeId
      ? getApprovalEnvelope(orchestration.approvalEnvelopeId)
      : null;

    if (orchestration.approvalEnvelopeId && !envelope) {
      // The id names nothing this build defines. "No rules matched" must never
      // be read as "everything is allowed".
      await parkOrchestration(orchestrationId,
          `This packet names approval envelope "${orchestration.approvalEnvelopeId}", which this ` +
          'build does not define. It cannot be validated, so it waits for a person.');
      return {
        orchestrationId,
        status: 'NEEDS_HUMAN',
        enqueued: [],
        waitingOn: 'a person, because the named approval envelope does not exist',
      };
    }

    if (envelope && orchestration.unresolvedGapPolicy === 'RECORD_GAPS') {
      /*
       * A packet authorized to record its gaps can never be approved by an
       * envelope (`planFitsEnvelope` refuses the policy outright), so research
       * proposed after that answer — a judge's follow-up, a director's
       * question — would park, be answered RECORD_GAPS again, and park again
       * on every pass. Production, 2026-11-02: orc_d083edfc645c47e6b99d. The
       * answer already given was "file what you have", so that is what
       * happens: the proposal is cancelled with its reason, and the packet
       * files from the evidence it holds. Nothing is approved and no bar moves.
       */
      const at = new Date().toISOString();
      for (const fragment of awaitingApproval) {
        await updateFragment(fragment.id, {
          status: 'CANCELLED',
          blockedReason:
            'Not researched: this packet was answered RECORD_GAPS, so it files from the evidence it ' +
            'holds and its envelope cannot approve new research. Recorded as an unresolved gap.',
          completedAt: at,
        });
      }
      await recordEvent({
        projectId: orchestration.projectId,
        layerId: orchestration.layerId,
        entityType: 'RUN',
        entityId: orchestration.runId,
        eventType: 'RESEARCH_PLAN_REVIEWED',
        payload: {
          orchestrationId,
          approvedByUserId: null,
          approved: 0,
          rejected: awaitingApproval.length,
          because: 'RECORD_GAPS',
          fragmentKeys: awaitingApproval.map((fragment) => fragment.fragmentKey),
        },
      });
      return await advancePacket(orchestrationId);
    }

    if (envelope) {
      /*
       * Two questions before the plan is even read: is this envelope for this
       * project, and has this authorization already been spent?
       *
       * Asked first because a one-use authorization that has been used is not a
       * narrower rule — it is no authorization at all, and letting the plan be
       * measured against it would produce a "fits" verdict for a decision
       * nobody made.
       */
      const project = await getProject(orchestration.projectId);
      const availability = await envelopeAvailable({
        envelope,
        projectId: orchestration.projectId,
        projectSlug: project?.slug ?? '',
        orchestrationId,
      });
      if (!availability.available) {
        await parkOrchestration(orchestrationId,
            'The named approval envelope cannot be applied to this packet: ' +
            availability.reasons.join(' '));
        return {
          orchestrationId,
          status: 'NEEDS_HUMAN',
          enqueued: [],
          waitingOn: 'a person, because the named approval envelope is not available to this packet',
        };
      }

      const verdict = planFitsEnvelope({
        envelope,
        orchestration,
        fragments: awaitingApproval,
        assignmentAlreadyApproved: await assignmentApprovedUnder(orchestration, envelope.id),
      });
      await recordEvent({
        projectId: orchestration.projectId,
        layerId: orchestration.layerId,
        entityType: 'RUN',
        entityId: orchestration.runId,
        // The audit row this mode exists to leave. It names the authorization
        // and the validator version, because "Brain approved this" is only
        // auditable if you can tell which rules it applied and who authorized
        // them being applied without asking.
        eventType: verdict.fits ? 'RESEARCH_PLAN_SYSTEM_APPROVED' : 'RESEARCH_PLAN_OUTSIDE_ENVELOPE',
        payload: {
          orchestrationId,
          envelopeId: verdict.envelopeId,
          validatorVersion: verdict.validatorVersion,
          authorizedBy: orchestration.approvalEnvelopeAuthorizedBy,
          authorizedAt: orchestration.approvalEnvelopeAuthorizedAt,
          authorization: envelope.authorization,
          // The words this approval judged, so a later reader can tell that the
          // assignment it is relying on is the one that was approved.
          assignmentSha256: assignmentDigest(orchestration.assignment),
          fits: verdict.fits,
          reasons: verdict.reasons,
          checked: verdict.checked,
        },
      });

      if (!verdict.fits) {
        await parkOrchestration(orchestrationId,
            'The proposed plan falls outside the preauthorized envelope: ' +
            verdict.reasons.join(' '));
        return {
          orchestrationId,
          status: 'NEEDS_HUMAN',
          enqueued: [],
          waitingOn: `a person, because the plan is outside envelope ${verdict.envelopeId}`,
        };
      }

      // Approved by the same function a person's click calls, so the fragments
      // move exactly as they would have, and everything downstream — the gate,
      // the verification pass, the synthesis check, all three audit roles — is
      // untouched. The envelope decides whether research may start, not what it
      // is allowed to conclude.
      return await approvePlan({
        orchestrationId,
        approvedByUserId: `SYSTEM:${verdict.envelopeId}@${verdict.validatorVersion}`,
      });
    }

    if (orchestration.goalId) {
      /*
       * A plan a person authorized the limits of in advance, by creating the
       * research goal. The packet ceiling was spent when the packet started and
       * the fragment ceiling in `createFragments`, so a plan over the fragment
       * ceiling never reaches this line (FragmentBudgetRefused parks it at
       * NEEDS_HUMAN naming the ceiling). What is left to decide here is only
       * whether the goal still stands: ACTIVE and before its deadline, on
       * Brain's clock.
       *
       * Past the deadline, still-PLANNED fragments are not approved and the
       * packet parks naming the deadline. Fragments already QUEUED or LEASED
       * before it may finish — the same way an exhausted allowance keeps queued
       * work rather than discarding it — and nothing already written is touched.
       */
      const goal = await getGoal(orchestration.goalId);
      const now = authorityNow();
      const stopped =
        !goal || goal.purpose !== 'RESEARCH_GOAL' || goal.state !== 'ACTIVE'
          ? 'the research goal is no longer active'
          : goal.expiresAt && goal.expiresAt <= now
            ? `the DEADLINE of research goal ${goal.id} (${goal.expiresAt}) has passed`
            : null;
      if (!goal || stopped) {
        await parkOrchestration(orchestrationId,
            `This packet's plan is not approved: ${stopped}. Extending the goal or ` +
            'starting a new one is a decision for a person.');
        return {
          orchestrationId,
          status: 'NEEDS_HUMAN',
          enqueued: [],
          waitingOn: `a person, because ${stopped}`,
        };
      }
      await recordEvent({
        projectId: orchestration.projectId,
        layerId: orchestration.layerId,
        entityType: 'RUN',
        entityId: orchestration.runId,
        eventType: 'RESEARCH_PLAN_SYSTEM_APPROVED',
        payload: {
          orchestrationId,
          goalId: goal.id,
          authorizedBy: goal.createdByUserId,
          fragments: awaitingApproval.length,
        },
      });
      return await approvePlan({
        orchestrationId,
        approvedByUserId: `GOAL:${goal.id}:${goal.createdByUserId}`,
      });
    }

    return {
      orchestrationId,
      status: orchestration.status,
      enqueued: [],
      waitingOn: `a person to approve ${awaitingApproval.length} proposed fragment(s)`,
    };
  }

  /**
   * A fault this pass records, which makes the array below it stale.
   *
   * `faultedFragment` blocks a fragment in the database while `fragments` is
   * the snapshot this pass started from, and everything after these loops reads
   * that snapshot: which fragments are unfinished, which are doomed by a
   * dependency that ended without acceptance, whether anything can still move.
   * A fragment blocked a few lines earlier still reads VALIDATING there, so its
   * dependents are not yet doomed and the pass concludes the packet is making
   * progress.
   *
   * It cost the live packet a full stop. The failing verification advanced the
   * packet, the fault blocked the trigger fragment, and the same call then
   * decided its two dependents were "still in progress" — so nothing resolved
   * them, and because the packet had no other work, nothing ever called the
   * runner again to notice. The correction is one re-derive: a pass that
   * changed a fragment's status finishes by reading the rows back.
   */
  let faulted = 0;

  // ---- Fragments whose claims are in: gate them. -------------------------
  for (const fragment of fragments.filter((f) => f.status === 'VALIDATING')) {
    const verifyItem = (item: WorkItem): boolean =>
      item.workType === 'RESEARCH_VERIFY' && item.fragmentId === fragment.id;
    if (stillRunning(items, verifyItem)) continue;
    if (alreadyCreated(items, verifyItem) && !(await mayReplace(items, verifyItem, 'RESEARCH_VERIFY'))) {
      // This fragment is stuck. The others are not, and the loop goes on.
      await faultedFragment({ orchestration, fragment, what: 'verification' });
      faulted += 1;
      continue;
    }
    enqueued.push(
      await enqueueResearchItem({
        orchestration,
        type: 'RESEARCH_VERIFY',
        fragment,
        // Ahead of new research: finishing a fragment that already cost the
        // allowance is worth more than starting one that has not.
        priority: 7,
      }),
    );
  }

  // ---- Fragments ready to research. --------------------------------------
  for (const fragment of readyToResearch(fragments)) {
    const researchItem = (item: WorkItem): boolean =>
      item.workType === 'RESEARCH_FRAGMENT' && item.fragmentId === fragment.id;
    if (stillRunning(items, researchItem)) continue;
    if (alreadyCreated(items, researchItem) && !(await mayReplaceResearch(items, researchItem, fragment))) {
      await faultedFragment({ orchestration, fragment, what: 'research' });
      faulted += 1;
      continue;
    }
    enqueued.push(
      await enqueueResearchItem({
        orchestration,
        type: 'RESEARCH_FRAGMENT',
        fragment,
        bundleKey: bundleKeyFor(fragment, fragments),
      }),
    );
  }

  if (enqueued.length > 0 && orchestration.status !== 'RESEARCHING') {
    // Work exists, so the packet is researching — including when it was
    // NEEDS_HUMAN a moment ago. The reason goes with the status: a packet that
    // is running must not still be showing why it stopped, and the decision
    // itself lives on the blocked fragments, which keep their BLOCKED status
    // and their reasons. If nothing else can move later, the checks below set
    // NEEDS_HUMAN again with a reason that is current.
    //
    // Written *before* the re-derive below rather than after it. One pass can
    // both fault a fragment and mint work for a healthy one, and if the status
    // were only written on the path that returns from here, the re-derive would
    // skip it: the next pass sees the new item as live, waits on it, and leaves
    // the packet reading NEEDS_HUMAN while its queue is not empty.
    await updateOrchestration(orchestration.id, {
      status: 'RESEARCHING',
      failureReason: null,
      completedAt: null,
    });
  }

  if (faulted > 0) {
    // Re-derive rather than reason on from the snapshot. Whatever this pass
    // already enqueued is in the queue, so the next pass sees it through
    // `alreadyCreated` and cannot mint a second — it is carried into the result
    // only so a caller is told about work this call created.
    const next = await advancePacket(orchestrationId);
    return { ...next, enqueued: [...enqueued, ...next.enqueued] };
  }

  if (enqueued.length > 0) {
    return { orchestrationId, status: 'RESEARCHING', enqueued, waitingOn: null };
  }

  // ---- Still working? Then wait — unless nothing left can move. ----------
  const unfinished = fragments.filter((fragment) => !TERMINAL_FRAGMENT.has(fragment.status));
  if (unfinished.length > 0) {
    const doomed = doomedBy(fragments);
    const stuck = unfinished.filter((fragment) => doomed.has(fragment.fragmentKey));

    if (stuck.length === unfinished.length) {
      /**
       * Nothing left can move, so waiting is no longer a state — it is a
       * result. This used to write the count onto the orchestration and leave
       * the fragments QUEUED, which meant every later advance recomputed the
       * same doom and moved nothing, and the fragments themselves carried no
       * account of why they were never offered to a worker.
       *
       * Resolving them is not a decision about scope, so it is not gated on the
       * gap authorization: a fragment that can never start is a fact whatever
       * the packet is allowed to declare afterwards. What the authorization
       * decides is the next thing — whether the requirements they leave open
       * are recorded as declared gaps, or whether the packet stops for a person
       * over them. That happens on the re-derive below, which is why this
       * recurses rather than returning: the pass that reads the fragments it
       * just wrote is the one that decides what the packet does about them.
       */
      await blockOnFailedDependency({ orchestration, stranded: stuck, fragments });
      return await advancePacket(orchestrationId);
    }

    return {
      orchestrationId,
      status: orchestration.status,
      enqueued: [],
      waitingOn: `${unfinished.length} fragment(s) still in progress`,
    };
  }

  // ---- Every fragment is terminal. ---------------------------------------
  const accepted = fragments.filter((fragment) => fragment.status === 'ACCEPTED');
  /*
   * A packet answered RECORD_GAPS files what its gate accepted. That is an
   * ACCEPTED fragment, or a fragment BLOCKED only on an empty lane whose other
   * lanes hold accepted, sourced claims (`LANE_SHORT_FRAGMENT_SQL`): the
   * empty lane was closed as an unresolved gap above (`recordUnresolvedGaps`),
   * and the claims beside it are evidence `citableClaims` already lets a report
   * cite. Without this, the authorization parked the packet again here on
   * every pass, and the accepted claims never reached an answer or a card.
   */
  const filesLaneShort =
    accepted.length === 0 &&
    orchestration.unresolvedGapPolicy === 'RECORD_GAPS' &&
    (await laneShortFragments(orchestration.id)) > 0;
  if (accepted.length === 0 && !filesLaneShort) {
    // A packet where nothing cleared the gate is not a failure to retry; it is
    // a result a person needs to see. Repair is planned, not automatic — §15.
    //
    // The reason keeps its first sentence verbatim — reports group on it — and
    // then says *which* gate condition stopped each fragment and why no further
    // attempt is being made, from the fragment's own recorded blocked reason
    // and `assessRepairs`. "Repair or narrow the fragments" told a person to do
    // what the runner had just decided could not be done, about fragments it
    // did not name (RES-1, RES-9).
    const repairs = await assessRepairs({ orchestration, fragments });
    /*
     * A research goal's round with no mission has nobody to ask. Parked at
     * NEEDS_HUMAN it was live to `goalContinuation`, so the goal could never
     * start its next round, and no supported transition moved it on. Such a
     * round answered nothing, which is FAILED, and FAILED is exactly what lets
     * the goal continue — bounded by its own packet ceiling, which asks a
     * person when it is reached. Every fragment, claim and refusal keeps its
     * row. A packet behind a mission still parks, because a mission's park has
     * a person and a card.
     */
    const goalRoundWithNobodyToAsk = repairs.mintable.length === 0 && (await nobodyToAsk(orchestration));
    if (goalRoundWithNobodyToAsk) {
      await updateOrchestration(orchestration.id, {
        status: 'FAILED',
        failureReason:
          'No fragment cleared its evidence gate, so there is nothing to synthesize. ' +
          noFragmentClearedDetail(fragments, repairs) +
          ` ${GOAL_ROUND_ENDS}`,
        completedAt: new Date().toISOString(),
      });
      return {
        orchestrationId,
        status: 'FAILED',
        enqueued: [],
        waitingOn: 'nothing: the goal decides whether another round starts',
      };
    }
    await parkOrchestration(orchestration.id,
        'No fragment cleared its evidence gate, so there is nothing to synthesize. ' +
        noFragmentClearedDetail(fragments, repairs), { stampCompleted: true });
    return {
      orchestrationId,
      status: 'NEEDS_HUMAN',
      enqueued: [],
      waitingOn: 'a person: no fragment cleared its gate',
    };
  }

  // ---- Synthesis, once there is something to synthesize from. ------------
  if (!orchestration.documentId) {
    // Scoped to the current round: a packet resumed after its judge asked for a
    // correction has the previous round's synthesis item, which is history.
    const synthRoundFrom = await auditRoundStartedAt(orchestration.id);
    const synthItem = (item: WorkItem): boolean =>
      item.workType === 'RESEARCH_SYNTHESIZE' && (!synthRoundFrom || item.createdAt > synthRoundFrom);
    if (stillRunning(items, synthItem)) {
      return {
        orchestrationId,
        status: orchestration.status,
        enqueued: [],
        waitingOn: 'the synthesis',
      };
    }
    if (alreadyCreated(items, synthItem) && !(await mayReplace(items, synthItem, 'RESEARCH_SYNTHESIZE'))) {
      return await faultedOut({ orchestration, what: 'synthesis', items, predicate: synthItem });
    }
    const claims = filesLaneShort ? await citableClaims(orchestration.id) : await acceptedClaims(orchestration.id);
    if (claims.length === 0) {
      await parkOrchestration(orchestration.id, 'Fragments were accepted but no claim was, so the packet has no evidence.', { stampCompleted: true });
      return {
        orchestrationId,
        status: 'NEEDS_HUMAN',
        enqueued: [],
        waitingOn: 'a person: no accepted claims',
      };
    }

    /**
     * §16's question, asked before the synthesis job exists rather than after
     * a worker has written one.
     *
     * `assessPacket` checks the packet against the whole goal — mandatory
     * coverage, foundational fragments settled, one definition, one geography,
     * one timeframe, one population, calculation inputs themselves accepted,
     * nothing load-bearing on a single source. Invariant 20 says a packet that
     * does not cover the goal's mandatory part is not synthesized.
     *
     * It was called from `orchestrator.ts` and nowhere else, so it held on the
     * in-process path and not on the worker path — the third time that exact
     * asymmetry has cost something, after the archive coverage check and the
     * dependency-cycle check. The rule is the packet's, not the loop's.
     *
     * The push path answers a failure by planning targeted fragments and
     * re-running. This one stops instead, because on this path spending the
     * allowance is a decision a person makes: §16 is equally explicit that
     * research started from a browser is planned in full and approved before
     * anything is spent, and fragments this created would be researched with
     * nobody having agreed to them. So the gaps are named and a person decides.
     */
    const coverage = await assessPacket({
      orchestrationId: orchestration.id,
      projectId: orchestration.projectId,
    });
    const failed = coverage.checks.filter((check) => !check.passed);
    const mandatoryGap = failed.find((check) => check.check === MANDATORY_COVERAGE_CHECK);
    if (mandatoryGap) {
      const gapReason =
          'The packet does not cover the goal\'s mandatory part, so it was not synthesized. ' +
          `${mandatoryGap.detail}` +
          (failed.length > 1
            ? ` Also unresolved: ${failed
                .filter((check) => check !== mandatoryGap)
                .map((check) => check.check)
                .join(', ')}.`
            : '');
      /*
       * The same rule as a round where no fragment cleared its gate: a research
       * goal's round with no mission has nobody to ask, and parked at
       * NEEDS_HUMAN it is live to `goalContinuation`, so the goal never starts
       * the round that could cover the gap. Nothing is synthesized either way
       * (invariant 20 holds), the gap is still recorded below, and the goal's
       * own packet ceiling asks a person when it is reached. A round behind a
       * mission still parks: its person has a card.
       */
      const endRound = await nobodyToAsk(orchestration);
      if (endRound) {
        await updateOrchestration(orchestration.id, {
          status: 'FAILED',
          failureReason: `${gapReason} ${GOAL_ROUND_ENDS}`,
          completedAt: new Date().toISOString(),
        });
      } else {
        await parkOrchestration(orchestration.id, gapReason, { stampCompleted: true });
      }
      await recordEvent({
        projectId: orchestration.projectId,
        layerId: orchestration.layerId,
        entityType: 'RUN',
        entityId: orchestration.runId,
        eventType: 'RESEARCH_COVERAGE_GAP',
        payload: {
          orchestrationId: orchestration.id,
          summary: coverage.summary,
          targetedRequirementIds: coverage.targetedRequirementIds,
          failedChecks: failed.map((check) => check.check),
        },
      });
      if (endRound) {
        return {
          orchestrationId,
          status: 'FAILED',
          enqueued: [],
          waitingOn: 'nothing: the goal decides whether another round starts',
        };
      }
      return {
        orchestrationId,
        status: 'NEEDS_HUMAN',
        enqueued: [],
        waitingOn: 'a person: the packet does not cover the goal\'s mandatory part',
      };
    }
    /**
     * The one refusal the judgement layer adds at this boundary, and it is only
     * ever a refusal.
     *
     * `assessPacket` has always computed a counterargument check — "every
     * challenged claim carries what was done about the challenge" — and this
     * function read `MANDATORY_COVERAGE_CHECK` and nothing else, so the answer
     * was computed and discarded on every packet this Brain has ever run. A
     * contradiction could therefore be reported, classified, marked on the
     * claim, and synthesized straight over. **A column nothing reads is not an
     * answer**, for the sixth time in this repository.
     *
     * It is stated here rather than by widening the `failed.find(...)` above,
     * because the two refusals are not the same kind of thing. A mandatory
     * coverage gap is about what the packet *did not cover*, and a person
     * narrowing the goal is the remedy. A live disagreement is about what the
     * packet *would have to choose between*, and the remedy is research — which
     * the director has already opened by the time this runs, on the pass before
     * this one. So this refuses while that work is outstanding and clears by
     * itself when it finishes; it can never be the reason a packet stops for
     * good.
     *
     * It cannot make a packet ready. `mayProceedToSynthesis` returns ok for
     * every other reading, so nothing here can advance a packet the coverage
     * check would have refused.
     */
    const graph = await readGraph(orchestration.id);
    const sufficiency = assessSufficiency({
      uncertainties: graph.uncertainties,
      links: graph.links,
      requirements: await listRequirements(orchestration.id),
      coverage: await listCoverage(orchestration.id),
      claims: await listClaims(orchestration.id),
      fragments,
      mayRecordGaps: orchestration.unresolvedGapPolicy === 'RECORD_GAPS',
    });
    const proceed = mayProceedToSynthesis(sufficiency);
    if (!proceed.ok) {
      /*
       * `NEEDS_HUMAN`, and that choice is the whole difference between a
       * refusal and a stall.
       *
       * This branch is reached only when every fragment is terminal, which
       * means the director has already had its quiescent pass: either it opened
       * the challenge — in which case that fragment is `PLANNED` and the
       * approval branch above returns long before this line — or it refused to,
       * for a reason it recorded. So reaching here means nothing is going to
       * create the work, and a status saying "researching" over an empty queue
       * is the absorbing state §27 is written against. A person decides, which
       * is an answering transition: reissue, repair, or narrow.
       */
      await parkOrchestration(orchestration.id, proceed.because);
      return {
        orchestrationId,
        status: 'NEEDS_HUMAN',
        enqueued: [],
        waitingOn: `a person: ${proceed.because}`,
      };
    }

    enqueued.push(
      await enqueueResearchItem({ orchestration, type: 'RESEARCH_SYNTHESIZE', priority: 8 }),
    );
    // A packet resumed from NEEDS_HUMAN must not still be showing why it stopped.
    await updateOrchestration(orchestration.id, {
      status: 'SYNTHESIZING',
      currentPass: 'SYNTHESIS',
      ...(orchestration.status === 'NEEDS_HUMAN' ? { failureReason: null, completedAt: null } : {}),
    });
    return { orchestrationId, status: 'SYNTHESIZING', enqueued, waitingOn: null };
  }

  // ---- The audit: three roles, strictly in order. ------------------------
  //
  // Serialised deliberately. The adversarial pass attacks what the primary
  // found and the judge weighs both, so running them together would produce
  // three independent opinions rather than one argument — which is a different
  // and much weaker thing than the pipeline this reuses.
  /*
   * Scoped to the current audit round, and that scoping is load-bearing.
   *
   * Without it an `OTHER_LAYER` handoff would route the document, reopen the
   * audit, and then land straight back where it started: the roles read as
   * outstanding again (their passes belong to the previous round), but the
   * *work items* from that round still exist, so `alreadyCreated` would be true
   * and the packet would fault out to `NEEDS_HUMAN` claiming a worker had
   * finished without recording anything — which is untrue and is the exact park
   * the handoff exists to clear.
   *
   * One rule, three readers: whether a role has submitted, whether its item is
   * still out, and whether one was ever created are all asked of the same round.
   */
  const auditRoundFrom = await auditRoundStartedAt(orchestration.id);
  const inThisRound = (item: WorkItem): boolean =>
    !auditRoundFrom || item.createdAt > auditRoundFrom;

  for (const role of AUDIT_ROLES) {
    const submitted = await auditRoleSubmitted(orchestration, role);
    if (submitted) continue;
    const auditItem = (item: WorkItem): boolean =>
      item.workType === 'RESEARCH_AUDIT' && item.payload['role'] === role && inThisRound(item);
    if (stillRunning(items, auditItem)) {
      return {
        orchestrationId,
        status: orchestration.status,
        enqueued: [],
        waitingOn: `the ${role} audit pass`,
      };
    }
    if (alreadyCreated(items, auditItem) && !(await mayReplace(items, auditItem, 'RESEARCH_AUDIT'))) {
      /*
       * Attempts spent is an outage or an unfit model, not a verdict: the
       * packet's research and synthesis stand. A new round (a timestamp, never
       * a mutation — `auditRound.ts`) puts all three roles to work again, a
       * bounded number of times; after that a person decides, as before.
       */
      if (allSpent(items, auditItem) && (await auditReopensSoFar(orchestration)) < MAX_AUDIT_REOPENS) {
        await recordEvent({
          projectId: orchestration.projectId,
          layerId: orchestration.layerId,
          entityType: 'RUN',
          entityId: orchestration.runId,
          eventType: 'AUDIT_ROUND_REOPENED',
          payload: {
            orchestrationId: orchestration.id,
            // A millisecond early, so an item enqueued in the same instant is in the round.
            roundStartedAt: new Date(Date.now() - 1).toISOString(),
            cause: AUDIT_SPENT_CAUSE,
            role,
            reason: `every ${role.toLowerCase()} audit item ran out of attempts; the audit runs again in a new round`,
          },
        });
        return advanceOnce(orchestrationId);
      }
      return await faultedOut({ orchestration, what: `${role.toLowerCase()} audit` });
    }
    const db = getDb();
    const queued = await db.transaction(async () => {
      // Completion, submission replay and the idle sweep can all advance the
      // same packet. Serialize the final role check and enqueue on its row.
      const current = await db.get<{ status: string; document_id: string | null }>(
        `SELECT status, document_id FROM research_orchestrations WHERE id = ?
           ${db.dialect === 'postgres' ? 'FOR UPDATE' : ''}`,
        [orchestrationId],
      );
      if (!current || current.status !== orchestration.status || current.document_id !== orchestration.documentId ||
          await auditRoundStartedAt(orchestrationId) !== auditRoundFrom ||
          await auditRoleSubmitted(orchestration, role)) return null;
      const currentItems = await itemsFor(orchestration);
      if (stillRunning(currentItems, auditItem) ||
          (alreadyCreated(currentItems, auditItem) && !(await mayReplace(currentItems, auditItem, 'RESEARCH_AUDIT')))) {
        return null;
      }
      const item = await enqueueResearchItem({
        orchestration,
        type: 'RESEARCH_AUDIT',
        payload: { role },
        priority: 8,
      });
      if (orchestration.status !== 'AUDITING') {
        await updateOrchestration(orchestration.id, {
          status: 'AUDITING',
          currentPass: 'AUDIT',
          ...(orchestration.status === 'NEEDS_HUMAN' ? { failureReason: null, completedAt: null } : {}),
        });
      }
      return item;
    });
    // The competing transition is now visible. Recompute without the lock so
    // the outer empty-queue guard cannot park a packet on a stale decision.
    if (!queued) return await advanceOnce(orchestrationId);
    enqueued.push(queued);
    return { orchestrationId, status: 'AUDITING', enqueued, waitingOn: null };
  }

  // All three roles have run.
  //
  // The column is a plain string, so it is checked against the closed set
  // rather than asserted into it: a value this build does not define must not
  // be handed to `outcomeFor`, where anything unrecognised would silently take
  // the non-advancing branch and read as a decision nobody made.
  const verdict = AUDIT_VERDICTS.find((value) => value === orchestration.verdict) ?? null;
  if (!verdict || !orchestration.auditId) {
    // The judge's own submission records the audit and sets the outcome, so
    // reaching here without one means it did not — a state a person should look
    // at rather than one to advance past.
    return {
      orchestrationId,
      status: orchestration.status,
      enqueued: [],
      waitingOn: 'the judge to record a verdict',
    };
  }

  /**
   * What the verdict means for the packet, re-derived from the rows as they
   * are now rather than as they were the instant the judge submitted.
   *
   * `outcomeFor` is a pure function of three things: the verdict, whether any
   * fragment is still repairable, and whether a person has authorized this
   * packet to record unresolved gaps. Two of those can legitimately change
   * *after* the verdict — a fragment can become repairable again (a surface
   * recovery does exactly that), and the authorization is by design given
   * afterwards, by a named administrator, to a packet that stopped to ask for
   * it.
   *
   * It was evaluated once, at submission, and never again. So the packet this
   * step was built around stopped at NEEDS_HUMAN saying it needed an
   * authorization, and granting the authorization did nothing at all: nothing
   * re-read it, and no other branch of the runner can move a packet whose
   * fragments are all accepted and whose three audit roles are all in. A state
   * that says "waiting for a person" and cannot be resolved by that person is
   * not waiting; it is stuck, which is what the empty-queue guard above exists
   * to prevent one level down.
   *
   * Re-deriving is safe precisely because the function is pure and the runner
   * is idempotent: the same rows give the same outcome, so an advance that
   * changes nothing writes nothing. It re-judges no evidence and overrides no
   * verdict — §8 gives the verdict to the judge and this does not take it back.
   */
  /*
   * Asked of the planner, not of the attempt count alone — see
   * `assessRepairs`. The pure answer promised a repair `mintRepairs` would
   * never make, and the packet oscillated for ever.
   */
  const repairs = await assessRepairs({ orchestration, fragments });
  const outcome = outcomeFor({
    verdict,
    orchestration,
    fragments,
    repairableNow: repairs.mintable.map((entry) => entry.fragment),
  });
  /*
   * Instruction fidelity at research completion (§128, research-system release 03 §3), enforced before the packet is
   * marked COMPLETE: judged against the research system's objective, with its completion set aside as research done,
   * never a plan (P03). A refusal, an unreadable objective or a referee that cannot answer holds the completion — the
   * packet keeps its current status, says why, and the next advance asks again; nothing downstream reads it as done.
   */
  if (outcome === 'COMPLETE' && orchestration.status !== 'COMPLETE') {
    const gate = await import('../intent/gate.ts');
    const t = await gate.transition(
      { cycle: 'RESEARCH', entryPoint: 'COMPLETION', stage: 'COMPLETION', operation: 'research_completion', projectId: orchestration.projectId, workRef: orchestration.id },
      { kind: 'DISPATCH', subject: 'RESEARCH_OUTCOME', evidence: [{ kind: 'RESEARCH_COMPLETED', ref: `packet ${orchestration.id}` }], producer: 'advancePacket' },
      gate.RESEARCH_INTENT,
    );
    if (!t.allowed) return { orchestrationId, status: orchestration.status, enqueued: [], waitingOn: `the instruction referee: ${t.code}: ${t.reason}` };
  }
  /*
   * A packet that stops here for a person says what the person is deciding.
   *
   * This branch wrote `NEEDS_HUMAN` with no reason, and so did the judge's own
   * submission, so the mission parked on the fallback "the packet stopped at a
   * decision only a person can make" — true and unanswerable (RES-9). The
   * question is composed from rows: the verdict, why each blocked fragment
   * cannot be attempted again, and the two answers that exist.
   */
  const reason = outcome === 'NEEDS_HUMAN' ? verdictStopReason(verdict, repairs) : null;
  if (outcome === orchestration.status) {
    if (reason && orchestration.failureReason !== reason) {
      await updateOrchestration(orchestration.id, { failureReason: reason });
    }
    return {
      orchestrationId,
      status: orchestration.status,
      enqueued: [],
      waitingOn: reason ? `a person: ${reason}` : null,
    };
  }

  await updateOrchestration(orchestration.id, {
    status: outcome,
    // The reason travels with the status. A packet leaving NEEDS_HUMAN must not
    // keep showing why it stopped, and one entering it must say why.
    failureReason: reason,
    // A packet going back for repair has not completed. Stamping it would leave
    // a completion time on a run that then carries on.
    completedAt: TERMINAL_ORCHESTRATION.has(outcome) ? new Date().toISOString() : null,
  });
  await recomputeProject(orchestration.projectId);

  // A repairable outcome has to be backed by work rather than by a status, and
  // minting it is the next advance's job. The recursion terminates: the status
  // now equals the outcome, so the branch above returns instead of recursing.
  if (outcome === 'AWAITING_REPAIR') return await advancePacket(orchestrationId);

  return {
    orchestrationId,
    status: outcome,
    enqueued: [],
    waitingOn: reason ? `a person: ${reason}` : null,
  };
}

/**
 * The question a packet asks when its judge wanted more and nothing can be
 * attempted again.
 *
 * Every clause is a row: the verdict, each blocked fragment's refusal from
 * `assessRepairs`, and the two answers this state actually has —
 * `authorizeUnresolvedGaps` (Needs You's "record what could not be settled",
 * or `scripts/authorize-gap-policy.ts`), after which the next advance files the
 * report short with its open requirements named; or stopping the work. It
 * names no default, because filing short over an uncovered mandatory
 * requirement is the decision invariant 20 reserves to a person.
 */
/**
 * What each blocked fragment failed on, and why it is not being tried again.
 *
 * The first clause of each fragment's own `blockedReason` — the gate's own
 * words, never a summary of them — and its refusal from `assessRepairs`.
 * Bounded so a packet with many fragments still reads as a sentence.
 */
export function noFragmentClearedDetail(
  fragments: ResearchFragment[],
  repairs: RepairAssessment,
): string {
  const refusals = new Map(repairs.refused.map((entry) => [entry.fragment.id, entry.reason]));
  const parts = fragments
    .filter((fragment) => fragment.status === 'BLOCKED')
    .slice(0, 4)
    .map((fragment) => {
      const cause = blockCauseOf(fragment);
      const failed = blockCauseSentence(fragment, cause).slice(0, 220);
      const refusal = refusals.get(fragment.id);
      return `${fragment.fragmentKey} (attempt ${fragment.attempt}, ${cause}): ${failed}` + (refusal ? ` Not retried: ${refusal}.` : '');
    });
  const more = fragments.filter((fragment) => fragment.status === 'BLOCKED').length - parts.length;
  return (
    (parts.length > 0 ? parts.join(' ') : 'No fragment recorded a blocked reason.') +
    (more > 0 ? ` (${more} more blocked fragment(s) not listed.)` : '') +
    ' Every claim the gate accepted is kept and stays citable. Continuing needs a narrower or ' +
    'different question, approved as a new plan, or stopping the work.'
  );
}

/**
 * The gate's own sentence that states a block cause.
 *
 * The gate writes its reasons in the order it checks them, not in the order
 * they matter: an open conditional lane — which by definition does not block —
 * is written before the verifier's verdict that actually did. Taking the first
 * sentence taught goals "3 conditional lanes are open and do not block" as the
 * cause. The cause comes from `blockCauseOf` (the stored column, else the
 * classifier); the sentence is the reason line that says it, and a line that
 * declares itself non-blocking is never one.
 */
const CAUSE_SENTENCE: Partial<Record<BlockCause, RegExp>> = {
  NO_CLAIMS: /^No claim in this fragment/,
  NOTHING_SURVIVED: /^No claim in this fragment survived/,
  SOURCES_UNREADABLE: /could not be checked because their source/,
  REQUIRED_LANE_EMPTY: /required evidence lane\(s\) have no accepted claim/,
  MOSTLY_REJECTED: /claims were rejected|refuted claim was left unresolved/,
  INDEPENDENT_SOURCES_SHORT: /independent source\(s\), below/,
  VERIFIER_INSUFFICIENT: /^Verification judged the answer incomplete even though/,
};
const NON_BLOCKING_SENTENCE = /do not block|do not fail the fragment/;

export function blockCauseSentence(fragment: ResearchFragment, cause: BlockCause): string {
  const reason = fragment.blockedReason ?? '';
  const gate = fragment.verdictDetail as { reasons?: unknown } | null;
  const lines =
    gate && typeof gate === 'object' && Array.isArray(gate.reasons) && gate.reasons.length > 0
      ? gate.reasons.filter((line): line is string => typeof line === 'string')
      : reason.split(/(?<=\.)\s/);
  const pattern = CAUSE_SENTENCE[cause];
  const matching = pattern ? lines.find((line) => pattern.test(line)) : undefined;
  const fallback = lines.find((line) => line.trim().length > 0 && !NON_BLOCKING_SENTENCE.test(line));
  return matching ?? fallback ?? (reason || 'no reason recorded');
}

export function verdictStopReason(verdict: string, repairs: RepairAssessment): string {
  const why =
    repairs.refused.length > 0
      ? repairs.refused.map((entry) => entry.reason).join('; ')
      : 'no fragment is blocked, so there is nothing to attempt again';
  return (
    `The judge's verdict was ${verdict}: the report needs more research before it can stand, ` +
    `and none can be attempted on this packet (${why}). A person decides between two answers: ` +
    'authorize this packet to record what it could not settle — it is then filed short, with ' +
    'each open requirement named — or stop the work. Either answer resumes it on the next tick.'
  );
}

/**
 * Terminal packets that still hold live work, and the retirement of it.
 *
 * The producer `retireTerminalWork` was missing. `advancePacket` reaches the
 * terminal branch only when something advances the packet, and nothing
 * advances one that has already finished — so a packet that ended while items
 * were outstanding kept them for ever, and the live one has done exactly that
 * since 2026-09-10T02:40:21Z.
 *
 * Derived from rows rather than from a queue, so it reaches a packet that
 * finished long before this code existed without anybody naming it, and
 * idempotent by the state it produces: once the items are `CANCELLED` the
 * selection no longer matches. It is not Russell-specific and is deliberately
 * not scoped to one project — a stranded lease on a Step 9 packet is the same
 * defect as one on a Step 12A packet.
 */
/**
 * Sweep for an audit role that has been argued and whose item is still open.
 *
 * `finishRecordedAuditRoles` runs inside `advancePacket`, and `advancePacket`
 * runs when something *completes* — which is exactly what stops happening once
 * a session submits its pass and leaves. The item lapses, the next arrival
 * argues the same role again, and nothing ever advances the packet, so the
 * reconciliation written for that state could not reach it.
 *
 * That is the same lesson as the bin reopen, one layer along: **a
 * reconciliation that only runs when something else happens cannot reach a
 * state in which nothing is happening.** So it goes on the durable tick, beside
 * the terminal-packet sweep, and is selected from rows.
 *
 * Cheap by construction: the query returns nothing on a healthy packet, and
 * `advancePacket` is only entered when a role was actually retired.
 */
export async function reconcileArguedAuditRoles(
  limit: number,
): Promise<{ orchestrationId: string; retired: number }[]> {
  const live = ['PLANNING', 'RESEARCHING', 'VERIFYING', 'SYNTHESIZING', 'AUDITING', 'AWAITING_REPAIR'];
  const now = queueNow();
  const rows = await getDb().all<{ id: string }>(
    `SELECT DISTINCT o.id AS id
       FROM research_orchestrations o
       JOIN work_items w ON w.orchestration_id = o.id
      WHERE o.status IN (${live.map(() => '?').join(', ')})
        AND w.work_type = 'RESEARCH_AUDIT'
        AND ( w.state = 'QUEUED'
              OR (w.state = 'LEASED' AND (w.lease_expires_at IS NULL OR w.lease_expires_at <= ?)) )
      ORDER BY o.id
      LIMIT ?`,
    [...live, now, Math.max(1, limit)],
  );
  const out: { orchestrationId: string; retired: number }[] = [];
  for (const row of rows) {
    const orchestration = await getOrchestration(row.id);
    if (!orchestration) continue;
    const retired = await finishRecordedAuditRoles(orchestration);
    if (retired === 0) continue;
    // Only now, and only because something moved: the advance is what turns the
    // retired role into the next one being offered.
    await advancePacket(orchestration.id);
    out.push({ orchestrationId: orchestration.id, retired });
  }
  return out;
}

/**
 * How long a live packet may sit untouched before the tick advances it itself.
 * Under the six hours `PACKETS_MOVING` measures, so the packet moves before it
 * is counted as idle.
 */
export const PACKET_STALL_WINDOW_MS = 4 * 60 * 60 * 1000;

/**
 * How long a packet whose advance changed nothing is left alone before it is
 * tried again. Its `updated_at` is deliberately not stamped (that would read as
 * movement that did not happen), so without this it would be re-selected first,
 * every tick, and — ordered oldest first — fill the `limit` ahead of packets that
 * could still move. Held in memory: a restart only means one extra attempt.
 */
export const PACKET_NOOP_RETRY_MS = 60 * 60 * 1000;
const idleNoopAt = new Map<string, number>();

/**
 * How long a live packet may go without movement, with nothing outstanding,
 * before an advance that still changes nothing concludes it.
 *
 * The stall window above only *detects*: it advances the packet, and when the
 * advance changes nothing the packet was left as it was and tried again an hour
 * later, for ever — live, idle and holding its slot. That is a progress deadline
 * with no bound action, which reports and never resolves (Kubernetes'
 * ProgressDeadlineExceeded alone); the bound action is the exit a Step Functions
 * task's TimeoutSeconds gives it. Longer than `PACKET_STALL_WINDOW_MS`, so a
 * packet always gets at least one ordinary advance first, and under the six
 * hours `PACKETS_MOVING` measures. Read from the packet's own `updated_at`, so a
 * restart that forgets `idleNoopAt` forgets only the retry pacing, never the
 * judgment.
 */
export const PACKET_PROGRESS_DEADLINE_MS = 5 * 60 * 60 * 1000;

/** Test hook: forget which packets were tried without effect. */
export function resetIdlePacketAttempts(): void {
  idleNoopAt.clear();
}

/**
 * Advance a live packet that has no outstanding work and has not changed for
 * `PACKET_STALL_WINDOW_MS`.
 *
 * `advancePacket` runs when an item completes, and a packet with no QUEUED or
 * LEASED item has nothing left to complete: whatever stopped its last advance
 * (a crash between the completion and the re-derive, a restart) leaves it live,
 * idle and holding its slot for ever — "packet idle holding a slot". Selected
 * from rows, so it reaches packets stranded before this existed. A packet with
 * outstanding work is never selected (a worker, or the queue, owns its
 * movement), and nothing is cancelled or created here that `advancePacket`
 * would not create itself, so no gate, approval or budget check is touched.
 * When the advance changed nothing the packet is left as it was — an honest
 * idle reading — and when it moved the packet is stamped, so it drops out of
 * the selection and a second call advances zero.
 */
export async function advanceIdlePackets(
  limit: number,
): Promise<{ orchestrationId: string; from: string; to: string }[]> {
  const live = ['PLANNING', 'RESEARCHING', 'VERIFYING', 'SYNTHESIZING', 'AUDITING', 'AWAITING_REPAIR'];
  const nowMs = Date.parse(queueNow());
  const cutoff = new Date(nowMs - PACKET_STALL_WINDOW_MS).toISOString();
  for (const [id, at] of idleNoopAt) if (nowMs - at >= PACKET_NOOP_RETRY_MS) idleNoopAt.delete(id);
  const skip = [...idleNoopAt.keys()];
  /*
   * And a worker packet still QUEUED with nothing queued (2026-11-06).
   *
   * A worker packet is created QUEUED and its first advance asks for the plan;
   * if that advance did not happen — the launch's call failed on a database
   * that dropped the connection — nothing ever asked again, because this sweep
   * read only the in-flight statuses. Production read "QUEUED+nothing queued:7"
   * idle past six hours through the night's outages. `advanceOnce` already
   * turns such a packet into PLANNING with its plan item, so it only has to be
   * reached. In-process packets are recovered at boot by `recoverInterrupted`
   * and are left to it.
   */
  const rows = await getDb().all<{ id: string }>(
    `SELECT o.id AS id
       FROM research_orchestrations o
      WHERE (o.status IN (${live.map(() => '?').join(', ')}) OR (o.status = 'QUEUED' AND o.provider = ?))
        AND o.updated_at < ?
        ${skip.length ? `AND o.id NOT IN (${skip.map(() => '?').join(', ')})` : ''}
        AND NOT EXISTS (SELECT 1 FROM work_items w
                         WHERE w.orchestration_id = o.id AND w.state IN ('QUEUED','LEASED'))
      ORDER BY o.updated_at, o.id
      LIMIT ?`,
    [...live, 'WORKER', cutoff, ...skip, Math.max(1, limit)],
  );
  const out: { orchestrationId: string; from: string; to: string }[] = [];
  for (const row of rows) {
    const before = await getOrchestration(row.id);
    if (!before) continue;
    /*
     * One packet whose advance throws must not end the sweep. Ordered oldest
     * first and never stamped, it would be selected first again on every tick
     * and stop every packet behind it from being reached.
     */
    let result: AdvanceResult | null = null;
    let failure: string | null = null;
    try {
      result = await advancePacket(row.id);
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }
    const after = await getOrchestration(row.id);
    const minted = await hasWorkItemsForOrchestration(row.id, [...LIVE_ITEM]);
    if (!after || !result || (after.status === before.status && !minted && after.updatedAt === before.updatedAt)) {
      idleNoopAt.set(row.id, nowMs);
      if (after && after.status === before.status && after.updatedAt === before.updatedAt && !minted) {
        const concluded = await concludeStalledPacket(before, nowMs, failure);
        if (concluded) out.push({ orchestrationId: row.id, from: before.status, to: concluded });
      }
      continue;
    }
    if (after.updatedAt === before.updatedAt) await beat(row.id);
    out.push({ orchestrationId: row.id, from: before.status, to: result.status });
  }
  return out;
}

/**
 * The bound action of the progress deadline: conclude a packet whose advance has
 * stopped producing movement.
 *
 * Judged only from the packet's rows. It must have gone `PACKET_PROGRESS_DEADLINE_MS`
 * without an update (the advance that just ran left `updated_at` alone, so this
 * is the age of its last real movement), and it must have no QUEUED or LEASED
 * item. It is left alone when its rows say it is waiting by design and not
 * stalled:
 *
 *   - **A plan awaiting a person's approval** (a PLANNED fragment). That is the
 *     §16 gate, and `advancePacket` already refuses to treat it as a stall.
 *     Concluding it would decide about spend for a person; parking it would
 *     erase the difference between that wait and a stuck packet.
 *   - **A repair scheduled to return** (a fragment whose `nextRetryAt` is still
 *     ahead). It already has a bounded exit, and that time is it.
 *
 * A packet one of whose fragments is itself NEEDS_HUMAN already needs a person
 * by its own rows, so that packet parks at NEEDS_HUMAN with the same sentence
 * and a `RESEARCH_BLOCKED` event. So does a packet behind a mission, by the same
 * rule `advancePacket` applies when no fragment clears its gate: only a goal
 * round with no mission ends FAILED, and a packet behind a mission parks,
 * because a mission's park has a person and a card. A repair whose `nextRetryAt`
 * has already passed is not such a packet: `advancePacket` treats it as due and
 * mints it or parks with the repair answer's refusals, so this deadline is the
 * backstop only for a packet whose advance genuinely cannot move it (an advance
 * that fails every time, or a state nothing else resolves).
 *
 * Everything else is concluded through the transition a packet that cannot go
 * on already takes, FAILED with its reason, plus a `RESEARCH_FAILED` event.
 * Nothing is synthesized, so no mandatory requirement is filed uncovered
 * (invariant 20). No gate, audit or verification is consulted or skipped. Every
 * fragment, claim and attempt keeps its row. Unless a fragment already asks for
 * a person, it is not NEEDS_HUMAN: nothing in its rows asks anyone anything, and
 * a park would hand the owner a decision with nothing to decide. FAILED is also what lets a research
 * goal start its next round. The write is guarded in its own statement on the
 * status and `updated_at` it judged, and on there still being no outstanding
 * work, so a packet that moved in the meantime is not touched. A transition it
 * makes ends with `recomputeProject`, as every outcome transition does (§6).
 * Returns the status it wrote, or null when it left the packet alone.
 */
async function concludeStalledPacket(
  packet: ResearchOrchestration,
  nowMs: number,
  failure: string | null,
  retiredStandingProducer?: string,
): Promise<'FAILED' | 'NEEDS_HUMAN' | null> {
  const idleMs = nowMs - Date.parse(packet.updatedAt);
  if (!(idleMs >= PACKET_PROGRESS_DEADLINE_MS)) return null;
  const fragments = await currentFragments(packet.id);
  if (fragments.some((fragment) => fragment.status === 'PLANNED')) return null;
  const now = new Date(nowMs).toISOString();
  if (fragments.some((fragment) => fragment.nextRetryAt !== null && fragment.nextRetryAt > now)) return null;

  const fragmentAsks = fragments.some((fragment) => fragment.status === 'NEEDS_HUMAN');
  const mission = fragmentAsks || retiredStandingProducer ? null : await getMissionByOrchestration(packet.id);
  const needsPerson = fragmentAsks || mission !== null;
  const hours = Math.floor(idleMs / 3_600_000);
  const reason = retiredStandingProducer ??
    (`This packet sat ${packet.status} for ${hours} hour${hours === 1 ? '' : 's'} with no work queued ` +
    `or leased, and advancing it ${failure ? `failed (${failure.slice(0, 300)})` : 'changed nothing'}. ` +
    `That is past the ${PACKET_PROGRESS_DEADLINE_MS / 3_600_000}-hour progress deadline, so it is ` +
    (fragmentAsks
      ? 'parked for the person one of its fragments already asks for, and it no longer holds a ' +
        'slot as live work. '
      : mission
      ? `parked for the person behind mission ${mission.id}, whose card carries it, and it no ` +
        'longer holds a slot as live work. '
      : 'concluded here and no longer holds a slot for movement that will not come. ') +
    'Nothing was synthesized, and every fragment, claim and attempt keeps its row.');
  const to: 'FAILED' | 'NEEDS_HUMAN' = needsPerson ? 'NEEDS_HUMAN' : 'FAILED';
  const done = await getDb().run(
    `UPDATE research_orchestrations
        SET status = ?, ${to === 'FAILED' ? 'failed_at = ?,' : ''} completed_at = ?, failure_reason = ?, updated_at = ?
      WHERE id = ? AND status = ? AND updated_at = ?
        AND NOT EXISTS (SELECT 1 FROM work_items w
                         WHERE w.orchestration_id = research_orchestrations.id AND w.state IN ('QUEUED','LEASED'))`,
    [to, ...(to === 'FAILED' ? [now] : []), now, reason, now, packet.id, packet.status, packet.updatedAt],
  );
  if (done.changes !== 1) return null;
  idleNoopAt.delete(packet.id);
  await recordEvent({
    projectId: packet.projectId,
    layerId: packet.layerId,
    entityType: 'RUN',
    entityId: packet.runId,
    eventType: needsPerson ? 'RESEARCH_BLOCKED' : 'RESEARCH_FAILED',
    payload: {
      orchestrationId: packet.id,
      reason,
      status: to,
      stuckStatus: packet.status,
      idleMs,
      progressDeadlineMs: PACKET_PROGRESS_DEADLINE_MS,
      ...(failure ? { advanceError: failure.slice(0, 300) } : {}),
    },
  });
  // The transition changed reality, so it re-derives state like every other
  // outcome transition does (§6): the run, layer and runtime snapshot must not
  // keep reading the packet as live until something unrelated recomputes.
  await recomputeProject(packet.projectId);
  return to;
}

interface StandingVerificationCandidate {
  work_id: string;
  fragment_id: string;
  orchestration_id: string;
  grant_id: string;
  reservation_id: string;
  stalled_hold: number;
}

class StandingVerificationReadmissionRefused extends Error {}

async function standingVerificationCandidate(lock = false, orchestrationId?: string): Promise<StandingVerificationCandidate | undefined> {
  const db = getDb();
  const now = authorityNow();
  const stalledBefore = new Date(Date.parse(now) - STALLED_HOLD_HOURS * 3_600_000).toISOString();
  return await db.get<StandingVerificationCandidate>(
    `SELECT w.id AS work_id, f.id AS fragment_id, o.id AS orchestration_id, g.id AS grant_id, h.id AS reservation_id,
            CASE WHEN h.expires_at <= ? AND o.updated_at < ? THEN 1 ELSE 0 END AS stalled_hold
       FROM industry_rounds r
       JOIN russell_missions m ON m.candidate_id = r.candidate_id AND m.project_id = r.project_id
       JOIN russell_goals g ON g.id = m.goal_id AND g.project_id = r.project_id
       JOIN russell_budget_reservations h ON h.id = m.reservation_id AND h.goal_id = g.id
       JOIN research_orchestrations o ON o.id = m.orchestration_id AND o.project_id = r.project_id AND o.layer_id = m.layer_id
       JOIN research_fragments f ON f.orchestration_id = o.id AND f.project_id = o.project_id AND f.layer_id = o.layer_id
       JOIN work_items w ON w.fragment_id = f.id AND w.orchestration_id = o.id AND w.project_id = o.project_id
      WHERE r.project_id = ? AND r.state = 'OPEN' AND r.purpose = 'BOOTSTRAP' AND r.cash_mode_id IS NULL
        AND r.node_id IS NULL AND r.bucket_id IS NULL AND r.opportunity_id IS NULL
        AND m.state = 'RUNNING' AND g.state = 'ACTIVE'
        AND h.kind = 'MISSION' AND h.state = 'HELD' AND h.idempotency_key = m.idempotency_key
        AND (h.expires_at > ? OR o.updated_at < ?)
        AND o.status = 'RESEARCHING' AND o.provider = 'WORKER' AND o.approval_envelope_id = 'RUSSELL_INDUSTRY_MAP_V1'
        AND o.approval_envelope_authorized_by = g.created_by_user_id
        AND f.status = 'VALIDATING' AND f.attempt = 1 AND f.attempt < f.max_repairs
        AND f.integrity_verdict IS NULL AND f.sufficiency_verdict IS NULL
        AND w.work_type = 'RESEARCH_VERIFY' AND w.state = 'QUEUED' AND w.attempt_count = 0 AND w.lease_generation = 0
        AND w.available_at <= ?
        AND NOT EXISTS (SELECT 1 FROM research_fragments sibling WHERE sibling.orchestration_id = o.id AND sibling.id <> f.id)
        AND NOT EXISTS (SELECT 1 FROM work_items other WHERE other.orchestration_id = o.id
                           AND other.id <> w.id AND other.state IN ('QUEUED', 'LEASED'))
        AND NOT EXISTS (SELECT 1 FROM research_passes pass WHERE pass.fragment_id = f.id AND pass.pass_key = 'VERIFICATION')
        AND NOT EXISTS (SELECT 1 FROM idempotency_operations effect WHERE effect.work_item_id = w.id)
        ${orchestrationId === undefined ? '' : 'AND o.id = ?'}
      ORDER BY stalled_hold, r.opened_at, r.id, w.id LIMIT 1
      ${lock && db.dialect === 'postgres' ? 'FOR UPDATE OF r, m, g, h, o, f' : ''}`,
    [now, stalledBefore, SYSTEM_COMMERCIAL_PROJECT_ID, now, stalledBefore, queueNow(),
      ...(orchestrationId === undefined ? [] : [orchestrationId])],
  );
}

/** Exact packet observation only. Live role eligibility belongs to the running recovery lane. */
export async function readStandingVerificationRecovery(orchestrationId: string) {
  const exact = await standingVerificationCandidate(false, orchestrationId);
  if (!exact) return null;
  const next = await standingVerificationCandidate();
  const holders = await getDb().all<{ worker_id: string }>(
    `SELECT DISTINCT l.worker_id FROM work_items f JOIN work_leases l ON l.work_item_id = f.id
      WHERE f.fragment_id = ? AND f.work_type = 'RESEARCH_FRAGMENT'
      ORDER BY l.worker_id LIMIT 3`,
    [exact.fragment_id],
  );
  return {
    workId: exact.work_id,
    fragmentId: exact.fragment_id,
    selectedNext: next?.work_id === exact.work_id,
    stalledHold: exact.stalled_hold === 1,
    priorResearchWorkerIds: holders.map((row) => row.worker_id),
  };
}

function sameStandingVerification(left: StandingVerificationCandidate, right: StandingVerificationCandidate): boolean {
  return left.work_id === right.work_id && left.fragment_id === right.fragment_id &&
    left.grant_id === right.grant_id && left.reservation_id === right.reservation_id;
}

type StandingVerificationTiming = {
  expectedWorkId?: string;
  deferredCandidate?: StandingVerificationCandidate;
  onPoolNotStarted?: (workId: string) => void;
  mayBegin?: () => boolean;
};

/** Resume one dedicated bootstrap whose exact verifier is excluded by both native research leases. */
async function retireStandingVerification({
  expectedWorkId, deferredCandidate, onPoolNotStarted, mayBegin = () => true,
}: StandingVerificationTiming = {}): Promise<{ orchestrationId: string; advanced: boolean } | null> {
  if (!systemCommercialDiscoveryEnabled() || !mayBegin()) return null;
  const candidate = await standingVerificationCandidate();
  if (!candidate || !mayBegin()) return null;
  if (expectedWorkId !== undefined && (candidate.work_id !== expectedWorkId || !candidate.stalled_hold)) return null;
  if (deferredCandidate && (!candidate.stalled_hold || !sameStandingVerification(candidate, deferredCandidate))) return null;
  // The live lane owns this decision. This sweep never creates a worker or
  // assumes availability from a configured route name.
  const { adaptivePoolRunning, standingVerificationRecoveryExecutors } = await import('../freeLane/capacity.ts');
  let capacityOpportunity: import('../freeLane/capacity.ts').StandingRecoveryOpportunity | undefined;
  const poolWasNotStarted = (expectedWorkId !== undefined || onPoolNotStarted !== undefined) && !adaptivePoolRunning();
  if (expectedWorkId !== undefined && poolWasNotStarted) return null;
  const pair = candidate.stalled_hold
    ? await standingVerificationRecoveryExecutors(SYSTEM_COMMERCIAL_PROJECT_ID, {
      confirmStalledMemberships: true,
      ...(deferredCandidate ? {} : { onFragmentCapacity: (offer) => { capacityOpportunity = offer; } }),
    })
    : await standingVerificationRecoveryExecutors(SYSTEM_COMMERCIAL_PROJECT_ID);
  if (!pair) {
    if (candidate.stalled_hold && poolWasNotStarted) onPoolNotStarted?.(candidate.work_id);
    if (capacityOpportunity && mayBegin()) {
      return await capacityOpportunity(mayBegin, (inWindow) => retireStandingVerification({
        expectedWorkId: candidate.work_id,
        deferredCandidate: candidate,
        mayBegin: inWindow,
      }));
    }
    return null;
  }
  if (pair.researcherWorkerId === pair.verifierWorkerId || !mayBegin()) return null;
  const db = getDb();
  const retire = async () => {
    const current = await standingVerificationCandidate(true);
    if (!current || !sameStandingVerification(candidate, current)) return null;
    if (expectedWorkId !== undefined && !current.stalled_hold) return null;
    const grant = await getActiveSystemCommercialDiscoveryGrant(SYSTEM_COMMERCIAL_PROJECT_ID);
    if (!grant || grant.id !== current.grant_id) return null;
    const holders = await db.all<{ worker_id: string }>(
      `SELECT DISTINCT l.worker_id FROM work_items f JOIN work_leases l ON l.work_item_id = f.id
        WHERE f.fragment_id = ? AND f.work_type = 'RESEARCH_FRAGMENT' AND l.worker_id IN (?, ?)`,
      [current.fragment_id, pair.researcherWorkerId, pair.verifierWorkerId],
    );
    if (holders.length !== 2) return null;
    const orchestration = await getOrchestration(current.orchestration_id);
    const fragments = await listFragments(current.orchestration_id);
    const [fragment] = fragments;
    if (!orchestration || fragments.length !== 1 || fragment?.id !== current.fragment_id) return null;
    const reason = 'No independent verifier could lease this fragment. Both native principals previously held its research lease.';
    const blocked = { ...fragment, status: 'BLOCKED' as const, blockedReason: reason };
    const claims = await listClaimsForFragment(fragment.id);
    const { buildRepairPlan } = await import('./repair.ts');
    const plan = buildRepairPlan(repairPlanInputFor(orchestration, blocked, claims, [fragment]));
    if (claims.length === 0 || claims.some((claim) => claim.accepted) ||
        plan.strategies.every((strategy) => strategy === 'MARK_UNRESOLVED')) return null;
    const reservation = await getReservation(current.reservation_id);
    if (!reservation || reservation.state !== 'HELD') return null;
    const needsReadmission = reservation.expiresAt <= authorityNow();
    // The hold must already have lapsed on a stalled packet before the role witness.
    if (needsReadmission && (!candidate.stalled_hold || !current.stalled_hold)) return null;

    // A claim that wins after the role read changes the generation. Leave its
    // owner alone. Preserve the unjudged claims exactly for the original attempt.
    if (!mayBegin() || !systemCommercialDiscoveryEnabled() ||
        !(await cancelWork(current.work_id, reason, { onlyNeverLeased: true })).ok) return null;
    // Retire and readmit atomically. Refusal rolls back the cancellation, and a
    // verifier that won the claim above never causes a reservation write.
    if (needsReadmission && !await readmitReservation(current.reservation_id)) {
      throw new StandingVerificationReadmissionRefused();
    }
    await updateFragment(fragment.id, { status: 'BLOCKED', blockedReason: reason, completedAt: queueNow() });
    if (needsReadmission) {
      // Hold, ordinary replacement and its progress timestamp become visible
      // together. Renewal must never see a revived hold on the old idle age.
      const resumed = await advancePacket(orchestration.id);
      if (!resumed.enqueued.some((item) => item.workType === 'RESEARCH_FRAGMENT')) {
        throw new StandingVerificationReadmissionRefused();
      }
      await updateOrchestration(orchestration.id, { status: 'RESEARCHING' });
    }
    if (deferredCandidate && (!mayBegin() || !systemCommercialDiscoveryEnabled())) {
      throw new StandingVerificationReadmissionRefused();
    }
    return { orchestrationId: current.orchestration_id, advanced: needsReadmission };
  };
  const retirement = candidate.stalled_hold
    ? withReservationAdmission(candidate.grant_id, 'MISSION', retire)
    : db.transaction(retire);
  return retirement.catch((error: unknown) => {
    if (error instanceof StandingVerificationReadmissionRefused) return null;
    throw error;
  });
}

/** The early sweep and its same-cycle startup recheck share retirement and advancement. */
async function recoverStandingVerification(timing?: StandingVerificationTiming) {
  const recovered = await retireStandingVerification(timing);
  if (!recovered) return null;
  if (!recovered.advanced) await advancePacket(recovered.orchestrationId);
  return { orchestrationId: recovered.orchestrationId, retired: 1 };
}

/** Recheck only the stalled verifier selected before the adaptive pool started. */
export async function revisitStandingVerificationAfterStartup(workId: string, mayBegin: () => boolean) {
  return await recoverStandingVerification({ expectedWorkId: workId, mayBegin });
}

class StandingScanSettlementRefused extends Error {}

/** Settle one exhausted standing scan whose last producer can no longer use its expired hold. */
async function settleStalledStandingScan(mayBegin = () => true): Promise<{ orchestrationId: string; retired: number } | null> {
  if (!mayBegin() || !systemCommercialDiscoveryEnabled()) return null;
  const db = getDb();
  const now = authorityNow();
  const cutoff = new Date(Date.parse(now) - STALLED_HOLD_HOURS * 3_600_000).toISOString();
  return await db.transaction(async () => {
    const candidate = await db.get<{ orchestration_id: string; fragment_id: string; work_id: string; grant_id: string }>(
      `SELECT o.id AS orchestration_id, f.id AS fragment_id, w.id AS work_id, g.id AS grant_id
         FROM industry_rounds r
         JOIN russell_missions m ON m.candidate_id = r.candidate_id AND m.project_id = r.project_id
         JOIN russell_goals g ON g.id = m.goal_id AND g.project_id = r.project_id
         JOIN russell_budget_reservations h ON h.id = m.reservation_id AND h.goal_id = g.id
         JOIN research_orchestrations o ON o.id = m.orchestration_id AND o.project_id = m.project_id AND o.layer_id = m.layer_id
         JOIN research_fragments f ON f.orchestration_id = o.id AND f.project_id = o.project_id AND f.layer_id = o.layer_id
         JOIN work_items w ON w.fragment_id = f.id AND w.orchestration_id = o.id AND w.project_id = o.project_id
         JOIN work_leases l ON l.work_item_id = w.id AND l.lease_generation = w.lease_generation
        WHERE r.project_id = ? AND r.state = 'OPEN' AND r.purpose = 'SCAN' AND r.cash_mode_id IS NULL
          AND m.state = 'RUNNING' AND g.state = 'ACTIVE'
          AND h.kind = 'MISSION' AND h.state = 'HELD' AND h.idempotency_key = m.idempotency_key AND h.expires_at <= ?
          AND o.status = 'RESEARCHING' AND o.provider = 'WORKER' AND o.updated_at < ? AND o.document_id IS NULL
          AND o.approval_envelope_id = 'RUSSELL_CASH_DISCOVERY_V1' AND o.approval_envelope_authorized_by = g.created_by_user_id
          AND f.status = 'QUEUED' AND f.attempt >= f.max_repairs
          AND w.work_type = 'RESEARCH_FRAGMENT' AND w.state = 'QUEUED' AND w.updated_at < ? AND w.available_at <= ?
          AND l.outcome = 'RELEASED' AND l.ended_at IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM work_leases active WHERE active.work_item_id = w.id AND active.ended_at IS NULL)
          AND NOT EXISTS (SELECT 1 FROM work_items other WHERE other.orchestration_id = o.id AND other.id <> w.id
                            AND other.state IN ('QUEUED', 'LEASED'))
          AND NOT EXISTS (SELECT 1 FROM research_fragments other WHERE other.orchestration_id = o.id AND other.id <> f.id
                            AND (other.fragment_key <> f.fragment_key OR other.attempt >= f.attempt))
          AND NOT EXISTS (SELECT 1 FROM research_claims claim WHERE claim.orchestration_id = o.id AND claim.accepted = 1)
        ORDER BY o.updated_at, o.id LIMIT 1
        ${db.dialect === 'postgres' ? 'FOR UPDATE OF r, m, g, h, o, f, w SKIP LOCKED' : ''}`,
      [SYSTEM_COMMERCIAL_PROJECT_ID, now, cutoff, cutoff, queueNow()],
    );
    if (!candidate || !mayBegin()) return null;
    const grant = await getActiveSystemCommercialDiscoveryGrant(SYSTEM_COMMERCIAL_PROJECT_ID);
    if (grant?.id !== candidate.grant_id || !mayBegin() || !systemCommercialDiscoveryEnabled()) return null;
    const packet = await getOrchestration(candidate.orchestration_id);
    if (!packet) return null;

    const reason = 'This standing scan had an expired mission hold and a producer released without a result. ' +
      'The producer remained queued past the six-hour stall limit and the fragment has no repairs left. ' +
      'The scan ended without verified evidence. Nothing was synthesized, and the claims and attempts remain in the record.';
    // The selected queue row is locked on Postgres and this is a write transaction on SQLite.
    // Fencing an already released item leaves its previous lease and evidence intact.
    if (!(await cancelWork(candidate.work_id, reason)).ok) return null;
    await updateFragment(candidate.fragment_id, { status: 'BLOCKED', blockedReason: reason, completedAt: queueNow() });
    const settled = await concludeStalledPacket(packet, Date.parse(now), null, reason);
    if (settled !== 'FAILED' || !mayBegin() || !systemCommercialDiscoveryEnabled()) {
      throw new StandingScanSettlementRefused();
    }
    return { orchestrationId: packet.id, retired: 1 };
  }).catch((error: unknown) => {
    if (error instanceof StandingScanSettlementRefused) return null;
    throw error;
  });
}

/**
 * Conclude a live packet that no worker can do anything more with.
 *
 * ---------------------------------------------------------------------------
 * The deadlock this exists for
 * ---------------------------------------------------------------------------
 *
 * `reconcileTerminalPackets` takes live work off a packet that has *finished*.
 * This is the mirror image and the one nothing covered: a packet that has not
 * finished, holding only work items that are **past their own attempt
 * ceilings**. Every one of them is `QUEUED`, or `LEASED` on a lease that
 * lapsed days ago, so the queue keeps offering them and no worker can turn any
 * of them into anything. Nothing advances the packet, because `advancePacket`
 * runs when something *completes* — which is exactly what has stopped
 * happening. `reconcileArguedAuditRoles` records the same sentence one state
 * along: **a reconciliation that only runs when something else happens cannot
 * reach a state in which nothing is happening.**
 *
 * Production sat in it for fifty-one hours. Nine missions in one cash sprint
 * were `RUNNING` against a standing grant whose concurrency is six, so sixty-one
 * ideas — including both of the industry kernel's open rounds — were queued
 * behind work that could never finish. The fleet was healthy the whole time and
 * fired *nothing*: `in-flight counted=0 examined=0` over a thirty-minute
 * window, eight eligible surfaces, zero in flight.
 *
 * ---------------------------------------------------------------------------
 * Why it costs no activations
 * ---------------------------------------------------------------------------
 *
 * The tempting remedy is to give the bin more assignments, and for a packet
 * whose items can still be attempted that is the right one —
 * `regrantBinAttempts` is the answering transition and its own comment names
 * the incident. It is the wrong one here: a worker fired at an item already
 * past its ceiling arrives, claims, fails and retires it, which spends a fire
 * to learn what the rows already say. So this performs **no dispatch at all**.
 * It takes the dead work off the packet and lets `advancePacket` say what the
 * packet is, which is the existing transition rather than a new terminal path.
 *
 * ---------------------------------------------------------------------------
 * Fail-closed, and every condition is load-bearing
 * ---------------------------------------------------------------------------
 *
 *   - **Live packets only.** A terminal one is the other sweep's.
 *   - **Something must actually be stranded** — at least one outstanding item
 *     past its ceiling. A healthy packet selects nothing.
 *   - **Never while one item could still be attempted.** One `QUEUED` item with
 *     attempts left means a worker can move this packet, so it is not stuck and
 *     this must not touch it.
 *   - **Never under a live lease.** Somebody may be working right now, and
 *     `retireTerminalWork` already records what retiring live work costs: a
 *     compliant worker told its completion is no longer current.
 *   - **It concludes nothing itself.** It retires and then advances; whether
 *     that faults the packet, enqueues a repair or re-plans is `advancePacket`'s
 *     decision on the packet's own rows.
 *
 * Derived from rows rather than hooked to a moment, so it reaches the nine that
 * were already stranded without anybody naming them — the fourth time that
 * distinction has been the difference between a fix that reaches production and
 * one that does not. Idempotent by the state it produces: once the items are
 * `CANCELLED` the selection no longer matches.
 */
export async function concludeUnworkablePackets(
  limit: number,
  onPoolNotStarted?: (workId: string) => void,
  mayBegin?: () => boolean,
): Promise<{ orchestrationId: string; retired: number }[]> {
  /*
   * NEEDS_HUMAN is not terminal (it is re-entered every tick), so the terminal
   * sweep never reaches it, and it was absent here too — so a parked packet
   * holding only items past their ceilings kept them `LEASED` for ever:
   * `wki_207ff7c14abf46c19fd8` at 4/2 and `wki_7b51a43e958f42f7b5ba` at 5/2
   * since 2026-09-17/19 (RES-10). Retiring them is safe for the same reason it
   * is safe on a working packet: nothing can attempt them, and the advance that
   * follows reads the packet's own rows — the fragment whose item retired is
   * faulted with its reason, and any repair still allowed is minted by the same
   * `mintRepairs` every advance already runs. It answers nobody's question and
   * changes no decision a person has been asked for.
   */
  const live = [
    'PLANNING',
    'RESEARCHING',
    'VERIFYING',
    'SYNTHESIZING',
    'AUDITING',
    'AWAITING_REPAIR',
    'NEEDS_HUMAN',
  ];
  /*
   * First, item by item: a lease that lapsed on the item's last attempt is a
   * failure, whatever its siblings are doing. The packet-wide retirement below
   * waits until *every* outstanding item is spent, so one healthy sibling kept
   * an exhausted synthesis `LEASED` for ever and its packet "waiting on the
   * synthesis" (Cash Mode 1, 2026-11-17). Failing it lets `advancePacket`
   * decide — a replacement under `mayReplace`, or the packet's fault path.
   */
  const out: { orchestrationId: string; retired: number }[] = [];
  const lapsed = new Map<string, number>();
  for (const failed of await failExhaustedExpiredLeases(limit)) {
    if (failed.orchestrationId) {
      lapsed.set(failed.orchestrationId, (lapsed.get(failed.orchestrationId) ?? 0) + 1);
    }
  }
  for (const [orchestrationId, retired] of lapsed) {
    await advancePacket(orchestrationId);
    out.push({ orchestrationId, retired });
  }

  const now = queueNow();
  const rows = await getDb().all<{ id: string }>(
    `SELECT DISTINCT o.id AS id
       FROM research_orchestrations o
       JOIN work_items w ON w.orchestration_id = o.id
      WHERE o.status IN (${live.map(() => '?').join(', ')})
        AND w.state IN ('QUEUED','LEASED')
        AND w.attempt_count >= w.max_attempts
      ORDER BY o.id
      LIMIT ?`,
    [...live, Math.max(1, limit)],
  );

  for (const row of rows) {
    const orchestration = await getOrchestration(row.id);
    if (!orchestration) continue;

    const outstanding = (await listWorkItemsForOrchestration(orchestration.id)).filter(
      (item) => item.state === 'QUEUED' || item.state === 'LEASED',
    );
    if (outstanding.length === 0) continue;

    /*
     * One item somebody could still move is enough to leave the whole packet
     * alone. Asked over *every* outstanding item rather than the ones the
     * query matched, because the query matched a packet and this decides about
     * a packet.
     */
    const workable = outstanding.some(
      (item) =>
        item.attemptCount < item.maxAttempts ||
        (item.state === 'LEASED' && item.leaseExpiresAt !== null && item.leaseExpiresAt > now),
    );
    if (workable) continue;

    let retired = 0;
    for (const item of outstanding) {
      await cancelWork(
        item.id,
        `This item has spent all ${item.maxAttempts} of its attempts and no further one can be ` +
          'made, and every other item on this packet is in the same state — so the packet is ' +
          'not waiting for a worker, and leaving it claimable would send one for work that ' +
          'cannot be performed. The attempts and the reasons they failed are kept.',
      );
      retired += 1;
    }
    // Only now, and only because something moved. What the packet *is* stays
    // `advancePacket`'s answer, read from the packet's own rows.
    await advancePacket(orchestration.id);
    out.push({ orchestrationId: orchestration.id, retired });
  }
  const strandedStanding = await recoverStandingVerification({ onPoolNotStarted, mayBegin });
  if (strandedStanding) out.push(strandedStanding);
  const stalledScan = await settleStalledStandingScan(mayBegin);
  if (stalledScan) out.push(stalledScan);
  // Same tick, same owner: a live packet with nothing outstanding and no recent
  // movement is advanced too. Not reported as retirement — nothing was retired.
  await advanceIdlePackets(limit);
  return out;
}

export async function reconcileTerminalPackets(
  limit: number,
): Promise<{ orchestrationId: string; retired: number }[]> {
  const terminal = [...TERMINAL_ORCHESTRATION];
  const rows = await getDb().all<{ id: string }>(
    `SELECT DISTINCT o.id AS id
       FROM research_orchestrations o
       JOIN work_items w ON w.orchestration_id = o.id
      WHERE o.status IN (${terminal.map(() => '?').join(', ')})
        AND w.state IN ('QUEUED','LEASED')
      ORDER BY o.id
      LIMIT ?`,
    [...terminal, Math.max(1, limit)],
  );
  const out: { orchestrationId: string; retired: number }[] = [];
  for (const row of rows) {
    const orchestration = await getOrchestration(row.id);
    if (!orchestration) continue;
    const retired = await retireTerminalWork(orchestration);
    if (retired > 0) out.push({ orchestrationId: orchestration.id, retired });
  }
  return out;
}

/**
 * Retire the work a terminal packet still holds.
 *
 * Scoped to this orchestration's own items and to the two states that are
 * still live — `QUEUED`, which a worker could claim, and `LEASED`, which is
 * claimable again the moment the lease expires. Everything else is history and
 * is left exactly as written.
 *
 * The reason travels with each row, because "cancelled" with no explanation is
 * indistinguishable from a cancellation somebody performed by hand.
 */
async function retireTerminalWork(orchestration: ResearchOrchestration): Promise<number> {
  let retired = 0;
  for (const item of await listWorkItemsForOrchestration(orchestration.id)) {
    if (item.state !== 'QUEUED' && item.state !== 'LEASED') continue;
    /*
     * Never under a live lease, and this is a correction.
     *
     * A packet goes terminal the moment the judge's verdict is recorded, and
     * the judge is still holding its own item at that instant — the contract
     * asks it to complete that item next. Retiring it here made that
     * completion fail its ownership proof with *"this lease is no longer
     * current"*, which is a compliant worker being told it did something
     * wrong.
     *
     * The reason this exists is an *expired* lease on a finished packet: work
     * that is claimable again for a question already settled. That is exactly
     * the condition below, and it was simply never stated.
     */
    if (item.state === 'LEASED' && item.leaseExpiresAt && item.leaseExpiresAt > queueNow()) {
      continue;
    }
    await cancelWork(
      item.id,
      `This packet is ${orchestration.status}, so the work this item asks for has already ` +
        'been concluded. Retired rather than left claimable: an expired lease is claimable ' +
        'work, and a worker sent for it would spend an activation on a question that is ' +
        'settled.',
    );
    retired += 1;
  }
  return retired;
}

/** Has this audit role already produced a completed pass? */
async function auditRoleSubmitted(
  orchestration: ResearchOrchestration,
  role: AuditRole,
): Promise<boolean> {
  // Scoped to the current round. After an OTHER_LAYER handoff the previous
  // round's passes are history — they judged a document against a layer it has
  // since left — so the roles are outstanding again and the runner enqueues
  // them. Nothing about those passes is altered to make that true.
  const round = await auditRoundFor(orchestration.id);
  return (await earlierAuditRole(orchestration.id, role, round)) !== null;
}

/**
 * A person approves the plan, and the packet starts.
 *
 * Separate from `advancePacket` on purpose. Everything else the runner does is
 * a consequence of work finishing; this is the one transition that is a
 * decision, and a decision needs somebody to make it. Nothing has been spent
 * before this is called.
 */
export async function approvePlan(input: {
  orchestrationId: string;
  approvedByUserId: string;
  /** Fragment keys to drop. Everything not named is approved. */
  rejectedKeys?: string[];
}): Promise<AdvanceResult> {
  const orchestration = await getOrchestration(input.orchestrationId);
  if (!orchestration) {
    return {
      orchestrationId: input.orchestrationId,
      status: 'GONE',
      enqueued: [],
      waitingOn: 'no such orchestration',
    };
  }

  const rejected = new Set(input.rejectedKeys ?? []);
  const fragments = (await listFragments(orchestration.id)).filter((f) => f.status === 'PLANNED');
  if (fragments.length === 0) {
    return {
      orchestrationId: orchestration.id,
      status: orchestration.status,
      enqueued: [],
      waitingOn: 'nothing is awaiting approval',
    };
  }

  const at = new Date().toISOString();
  let approvedCount = 0;
  for (const fragment of fragments) {
    if (rejected.has(fragment.fragmentKey)) {
      await updateFragment(fragment.id, {
        status: 'CANCELLED',
        blockedReason: 'Not approved for research.',
        completedAt: at,
      });
      continue;
    }
    await updateFragment(fragment.id, { status: 'QUEUED', queuedAt: at });
    approvedCount += 1;
  }

  await recordEvent({
    projectId: orchestration.projectId,
    layerId: orchestration.layerId,
    entityType: 'RUN',
    entityId: orchestration.runId,
    eventType: 'RESEARCH_PLAN_REVIEWED',
    payload: {
      orchestrationId: orchestration.id,
      // Who approved it, because "a person approved this" is the whole content
      // of the event and an event that does not say who is not an audit trail.
      approvedByUserId: input.approvedByUserId,
      approved: approvedCount,
      rejected: fragments.length - approvedCount,
    },
  });

  // A fixture supplies its own claims, so approving one runs it here rather
  // than queueing work for a worker that would have nothing to research. The
  // *approval* is identical — same screen, same decision, same event row — and
  // that is the half worth rehearsing.
  if (orchestration.fixture) {
    if (approvedCount === 0) {
      await updateOrchestration(orchestration.id, {
        status: 'CANCELLED',
        cancelReason: 'Every proposed fragment was rejected.',
        cancelledAt: at,
      });
      return {
        orchestrationId: orchestration.id,
        status: 'CANCELLED',
        enqueued: [],
        waitingOn: 'every fragment was rejected',
      };
    }
    const { runFixturePacket } = await import('./fixtures.ts');
    const report = await runFixturePacket(orchestration.id);
    return {
      orchestrationId: orchestration.id,
      status: 'NEEDS_HUMAN',
      enqueued: [],
      waitingOn: report.stoppedBecause,
      ran: {
        acceptedFragments: report.acceptedFragments,
        blockedFragments: report.blockedFragments,
        acceptedClaims: report.acceptedClaims,
        rejectedClaims: report.rejectedClaims,
        canonicalName: report.canonicalName,
      },
    };
  }

  if (approvedCount === 0) {
    await updateOrchestration(orchestration.id, {
      status: 'CANCELLED',
      cancelReason: 'Every proposed fragment was rejected.',
      cancelledAt: at,
    });
    return {
      orchestrationId: orchestration.id,
      status: 'CANCELLED',
      enqueued: [],
      waitingOn: 'every fragment was rejected',
    };
  }

  return await advancePacket(orchestration.id);
}

/**
 * Pick every unfinished worker-driven packet back up, at boot.
 *
 * Deliberately not the same treatment `recoverInterruptedResearch` gives a
 * push-model run. That one is closed as INTERRUPTED and left for a person,
 * because it needed a live process to continue and spending the allowance again
 * is the user's decision.
 *
 * A pulled packet has no process to have died. Its next step is a function of
 * its rows, so re-deriving it *is* resuming it, and there is nothing to decide.
 * What this actually repairs is narrow and real: a shutdown between a worker's
 * completion and the enqueue that should have followed it.
 *
 * Queues work; spends nothing. A worker still has to claim each item, and a
 * plan nobody approved stays PLANNED — `advancePacket` refuses to move it.
 */
export async function resumePulledPackets(): Promise<number> {
  let advanced = 0;
  for (const orchestration of await listPendingOrchestrations()) {
    // Only packets that are actually worker-driven. A push-model orchestration
    // has no work items and enqueueing some would start it a second way.
    const isPulled = await hasWorkItemsForOrchestration(orchestration.id);
    if (!isPulled) continue;

    /**
     * A stale failure is cleared by the advance that supersedes it, not here.
     *
     * `failure_reason` is only ever written, never cleared, so a reason
     * survives whatever comes next and the screen keeps reporting a resolved
     * problem as a current one. That happened for real: a boot marked a
     * worker-driven packet interrupted before its plan existed, the worker
     * then filed twelve fragments and set the status back to PLANNING, and the
     * console went on saying "interrupted while planning, results were lost"
     * over a plan that was sitting there intact.
     *
     * A live status and a failure reason cannot both be true. The status is
     * the one derived from rows, so it wins — *unless the status is itself the
     * report of the failure.* This used to clear unconditionally, which was
     * safe only while NEEDS_HUMAN packets were excluded from
     * `listPendingOrchestrations`. Now that they are included — a pending
     * decision is not a finished packet — clearing on sight would erase the
     * question a person is being asked, on every boot.
     *
     * So: stale for a live status, current for NEEDS_HUMAN. `advancePacket`
     * clears it there, at the point it actually enqueues work, because that is
     * the moment the reason stops being true.
     */
    if (orchestration.failureReason && orchestration.status !== 'NEEDS_HUMAN') {
      await updateOrchestration(orchestration.id, { failureReason: null });
    }

    try {
      const result = await advancePacket(orchestration.id);
      if (result.enqueued.length > 0) advanced += 1;
    } catch (error) {
      // One unresumable packet must not stop the server booting. It stays
      // exactly as it is and the next completion or approval tries again.
      console.error(`[brain] could not resume packet ${orchestration.id}:`, error);
    }
  }
  return advanced;
}
