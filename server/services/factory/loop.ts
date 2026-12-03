/**
 * The tick that moves a campaign.
 *
 * One function, `tickCampaign`, and everything it does is idempotent, guarded and
 * resumable. That is not a style preference: this is the thing that runs
 * unattended, and the three ways an unattended loop goes wrong are doing an
 * effect twice, advancing on a judgement that did not happen, and parking in a
 * state nothing can answer. So:
 *
 *   * **The tick is claimed.** A compare-and-swap on the campaign's generation,
 *     so two dispatchers cannot both advance one campaign. The loser is refused
 *     rather than retried.
 *   * **Every stage is re-derived from rows.** A tick that crashed halfway leaves
 *     state the next tick reads correctly, because no stage depends on anything
 *     held in memory between ticks. Restart recovery is therefore the ordinary
 *     path rather than a special one.
 *   * **Every escalation has an answering transition.** BLOCKED names an
 *     operational fact from a closed vocabulary and says what would resolve it;
 *     AWAITING_RELEASE has a guarded answer a person can give. A state that says
 *     "waiting for a person" which that person cannot resolve is not waiting, it
 *     is stuck — §24's sentence, which this file is the place that has to honour
 *     it.
 *
 * What the loop will not do is decide that work succeeded. Implementation is
 * decided by the integrator from the repository; the objective is decided by an
 * independent review against the change request; and release is decided by a
 * person. The loop only ever moves work between those judgements.
 */
import type {
  FactoryBlockerKind,
  FactoryCampaign,
  FactoryCampaignState,
  FactoryChangeRequest,
  FactoryWorkUnit,
} from '../../domain/factory.ts';
import {
  CAMPAIGN_TICK_HEARTBEAT_MS,
  claimCampaignTick,
  claimUnits,
  extendCampaignTick,
  factoryNow,
  findDependencyCycle,
  getCampaign,
  getChangeRequest,
  getUnit,
  listUnits,
  patchCampaign,
  promoteReadyUnits,
  releaseCampaignTick,
  sweepExpiredUnitLeases,
} from '../../repos/factory.ts';
import {
  abandonOrphanedSessions,
  getRelease,
  getWorker,
  implementingSessions,
  listFindings,
  listReviews,
  recordFactoryEvent,
  requestRelease,
} from '../../repos/factoryFleet.ts';
import { FACTORY_DEFAULT_REPO_ROOT } from '../../env.ts';
import { FACTORY_EVENT_KINDS, campaignMetrics } from './metrics.ts';
import { capacity, readiness } from './registry.ts';
import { decide, type SchedulableUnit, type SchedulerDecision } from './scheduler.ts';
import { executeUnit } from './dispatch.ts';
import {
  baseIsStale,
  ensureIntegrationWorktree,
  integrateUnit,
  rebaseCampaign,
  runVerification,
  verificationPassed,
} from './integrate.ts';
import { reviewCampaign } from './review.ts';
import {
  gatingFindings,
  ownershipBlockedDetail,
  queueRepairs,
  queueVerificationRepair,
  reconcileRepairs,
  amendmentNeededDetail,
} from './repair.ts';
import { assembleDeliverable } from './assemble.ts';
import { planCampaign } from './architect.ts';
import { recoverAll, recoverCampaign, type RecoveryReport } from './recovery.ts';
import { listCampaignsPendingOutcome, recordCampaignOutcome } from './writeback.ts';

export interface TickOptions {
  repoRoot?: string;
  /** Who is ticking. Recorded on the tick lease, so a stuck tick is attributable. */
  owner?: string;
  /** A ceiling on how many workers one tick will start. Bounded, never unbounded. */
  maxDispatch?: number;
  /** Skip the architect and use units that are already installed. */
  planInstalled?: boolean;
  unitTimeoutMs?: number;
  reviewTimeoutMs?: number;
  /**
   * How long a unit's lease lasts.
   *
   * An operational knob rather than a tuning parameter: the default is right for
   * ordinary work, and a recovery drill needs a short one so a dead dispatcher's
   * lease becomes claimable inside a person's attention span rather than half an
   * hour later. Bounded by `clampUnitLeaseMs`, so it cannot be set to never.
   */
  unitLeaseMs?: number;
  /** How many review rounds before the campaign stops and says so. */
  maxReviewRounds?: number;
}

export interface TickReport {
  campaignId: string;
  state: FactoryCampaignState;
  stage: string;
  dispatched: number;
  integrated: number;
  rejected: number;
  reviewed: boolean;
  repairsQueued: number;
  blocker: { kind: FactoryBlockerKind; detail: string } | null;
  progress: boolean;
  /**
   * Another dispatcher holds the tick.
   *
   * Not a failure and not an absence of work: it means somebody else is already
   * advancing this campaign. A caller that treated it as "nothing to do" would
   * stop the moment a previous dispatcher's tick lease outlived the process that
   * took it — which is exactly what happened the first time one was replaced
   * mid-tick.
   */
  tickHeld: boolean;
  notes: string[];
}

const DEFAULT_MAX_REVIEW_ROUNDS = 4;

/**
 * How long to wait for another dispatcher's tick, and how many times.
 *
 * Bounded: a campaign whose tick is held for an hour by something that is not
 * advancing it has a problem a person should see, and silently waiting forever
 * would hide it. A tick lease is ten minutes, so this outlasts one by a margin.
 */
const HELD_TICK_WAIT_MS = 20_000;
const MAX_HELD_TICKS = 60;

/** The one sentence a recovery report becomes on a tick's notes, or nothing if it found no mess to clean up. */
function describeRecovery(recovery: RecoveryReport): string | null {
  if (
    recovery.sessionsClosed === 0 &&
    recovery.leasesReclaimed === 0 &&
    recovery.worktreesPruned === 0 &&
    !recovery.stateRederived
  ) {
    return null;
  }
  return (
    `recovery: ${recovery.sessionsClosed} session(s) closed, ${recovery.leasesReclaimed} lease(s) reclaimed, ` +
    `${recovery.worktreesPruned} worktree(s) pruned` +
    (recovery.stateRederived
      ? `; state re-derived ${recovery.stateRederived.from} -> ${recovery.stateRederived.to}`
      : '')
  );
}

/* ------------------------------------------------------------------------- */
/* The tick                                                                   */
/* ------------------------------------------------------------------------- */

export async function tickCampaign(
  campaignId: string,
  options: TickOptions = {},
): Promise<TickReport> {
  const owner = options.owner ?? `tick-${process.pid}`;

  /*
   * A campaign the fleet is executing is not this loop's to tick.
   *
   * Refused before the tick is even claimed, because the two loops verify
   * differently: this one reads a diff it holds and that one asks a forge, and a
   * local tick against a remote campaign would look for a worktree on a machine
   * that has no checkout. It is said in those words rather than discovered as a
   * git error, and it costs the campaign nothing — the remote loop is already
   * ticking it every twenty seconds.
   */
  const before = await getCampaign(campaignId);
  if (before && before.executionMode === 'REMOTE') {
    return {
      campaignId,
      state: before.state,
      stage: before.stageDetail ?? before.state,
      dispatched: 0,
      integrated: 0,
      rejected: 0,
      reviewed: false,
      repairsQueued: 0,
      blocker: null,
      progress: false,
      tickHeld: false,
      notes: [
        'This campaign is executed by the fleet rather than from a checkout here, so the local ' +
          'loop does not tick it. `services/factory/remoteLoop.ts` owns it; nothing needs doing.',
      ],
    };
  }

  const claim = await claimCampaignTick(campaignId, owner);
  if (!claim.ok) {
    const campaign = await getCampaign(campaignId);
    return {
      campaignId,
      state: campaign?.state ?? 'BLOCKED',
      stage: 'not this dispatcher\'s tick',
      dispatched: 0,
      integrated: 0,
      rejected: 0,
      reviewed: false,
      repairsQueued: 0,
      blocker: null,
      progress: false,
      tickHeld: true,
      notes: [claim.reason],
    };
  }

  // Hold the tick for as long as this dispatcher is actually working. An
  // execution tick waits for its lanes, so without this the lease expires under a
  // live dispatcher and a second one joins in — two dispatchers dispatching past
  // the lane target and racing each other into the integration branch.
  // One beat in flight at a time. A beat waits on the campaign row, and under
  // pressure it waited 11.5 s on average (152 s at worst) against a 15 s
  // interval, so beats piled up, each holding a pooled connection to say the
  // same thing. A skipped beat is harmless: the lease is two minutes.
  let beating = false;
  const keepTick = setInterval(() => {
    if (beating) return;
    beating = true;
    void extendCampaignTick(campaignId, owner, claim.generation)
      .catch((error: unknown) => {
        // A missed beat is harmless — the lease is guarded on owner and generation —
        // and an escaped rejection is how Node exits (§18). Deploy 344 did both.
        console.error(`[factory] campaign tick heartbeat failed for ${campaignId}; the tick carries on:`, error);
      })
      .finally(() => {
        beating = false;
      });
  }, CAMPAIGN_TICK_HEARTBEAT_MS);
  try {
    return await runTick(campaignId, options);
  } finally {
    clearInterval(keepTick);
    await releaseCampaignTick(campaignId, owner, claim.generation);
  }
}

async function runTick(campaignId: string, options: TickOptions): Promise<TickReport> {
  const notes: string[] = [];
  const campaign = await getCampaign(campaignId);
  if (!campaign) throw new Error(`factory: no campaign ${campaignId}`);
  const changeRequest = await getChangeRequest(campaign.changeRequestId);
  if (!changeRequest) throw new Error(`factory: campaign ${campaignId} has no change request`);

  /*
   * Which checkout this campaign works in, read from the contract.
   *
   * It used to come from whoever started the tick, defaulted to the factory's
   * own repository. That is correct exactly as long as every later tick passes
   * the same flag, and a tick that forgot would plan, lease, diff and verify
   * against the wrong repository while every row still looked right. The contract
   * records the path its base commit was pinned from, so the campaign carries the
   * answer and a dispatcher cannot supply a different one by accident.
   *
   * An explicit `repoRoot` still wins, because moving a checkout is a real thing
   * that happens to a machine and the operator needs a way to say where it went.
   * Both are narrowed by the same default for every change request submitted
   * before the contract had somewhere to put this.
   */
  const repoRoot = options.repoRoot ?? changeRequest.repositoryRoot ?? FACTORY_DEFAULT_REPO_ROOT;

  const report: TickReport = {
    campaignId,
    state: campaign.state,
    stage: campaign.state,
    dispatched: 0,
    integrated: 0,
    rejected: 0,
    reviewed: false,
    repairsQueued: 0,
    blocker: null,
    progress: false,
    tickHeld: false,
    notes,
  };

  if (campaign.state === 'COMPLETE' || campaign.state === 'CANCELLED') {
    // A terminal campaign has nothing left for the loop to move, but its
    // writeback may not have landed yet — a crash or a swallowed error
    // between the COMPLETE patch and the writeback insert leaves exactly
    // this shape. Retried here so a tick on this campaign, however it was
    // reached, is what closes that gap rather than walking past it forever.
    await ensureWrittenBack(report, campaign);
    /*
     * And its checkouts are still on disk.
     *
     * `recoverCampaign` refuses to re-derive the state of a terminal campaign,
     * so the only thing this reaches is the pruning step — which is the step a
     * finished campaign needs and the one no caller could reach for it. Run on
     * this entrance as well as through `recoverAll`, because a guard on one
     * entrance is not a guard, and a person ticking a campaign that is over
     * should not have to know which of the two retires its scratch.
     */
    try {
      const retired = await recoverCampaign(campaignId, { repoRoot });
      const note = describeRecovery(retired);
      if (note) notes.push(note);
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : String(error);
      notes.push(`recovery failed: ${detail.slice(0, 300)}`);
    }
    return report;
  }

  if (changeRequest.state !== 'APPROVED') {
    return await block(report, campaign, 'CONTRADICTORY_CONTRACT', {
      detail:
        'The change request is not approved. A campaign cannot run against an objective nobody ' +
        'has frozen.',
    });
  }

  // A dead process may have left this campaign's sessions RUNNING, its unit
  // leases stale, its worktrees undisposed, or its own recorded state
  // describing a pipeline stage nothing underneath it still supports. Recovered
  // before anything below schedules or dispatches, so neither ever acts on a
  // picture of the campaign a dead process left behind. A recovery failure is
  // recorded as a note rather than thrown — a tick that cannot recover is still
  // a tick that should try to make progress.
  try {
    const recovery = await recoverCampaign(campaignId, { repoRoot });
    const note = describeRecovery(recovery);
    if (note) notes.push(note);
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    notes.push(`recovery failed: ${detail.slice(0, 300)}`);
  }

  // A dead dispatcher's sessions are still RUNNING, and `workerLoad` counts
  // them — so its lanes hold phantom capacity until somebody closes them. Done
  // first, because the scheduler's idea of what is free is read from these rows.
  const orphaned = await abandonOrphanedSessions();
  if (orphaned > 0) notes.push(`${orphaned} orphaned session(s) closed, freeing their slots`);

  // An expired lease on a unit with attempts left is claimable work, and the
  // claim takes it as a takeover — which is the only record that a recovery
  // happened. The sweep therefore touches only leases nothing will claim.
  const swept = await sweepExpiredUnitLeases();
  if (swept > 0) notes.push(`${swept} expired lease(s) retired with no attempts left`);

  // Has the world moved underneath the pin? Asked every tick, because a campaign
  // that produced a pull request against a branch that has moved is a campaign a
  // reviewer discovers is stale.
  const staleness = await baseIsStale(repoRoot, campaign, changeRequest.baseBranch);
  if (staleness.stale) {
    await recordFactoryEvent({
      campaignId,
      kind: FACTORY_EVENT_KINDS.staleBase,
      evidenceClass: 'MEASURED',
      detail: {
        pinned: campaign.baseSha,
        branchHead: staleness.headSha,
        behindBy: staleness.behindBy,
      },
    });
    const rebased = await rebaseCampaign(repoRoot, campaign, changeRequest.baseBranch);
    if (rebased.ok) {
      notes.push(`base moved ${staleness.behindBy} commit(s); merged into the integration branch`);
    } else {
      return await block(report, campaign, 'STALE_BASE', {
        detail:
          `The pinned base moved ${staleness.behindBy} commit(s) and bringing it in conflicts: ` +
          `${rebased.detail.slice(0, 600)}. Resolving somebody else's concurrent work ` +
          'automatically is the silent drop integration exists to prevent.',
      });
    }
  }

  const fresh = (await getCampaign(campaignId)) ?? campaign;

  switch (fresh.state) {
    case 'PLANNING':
      return await planningStage(report, fresh, changeRequest, repoRoot, options);
    case 'EXECUTING':
    case 'REPAIRING':
      return await executionStage(report, fresh, changeRequest, repoRoot, options);
    case 'INTEGRATING':
      return await executionStage(report, fresh, changeRequest, repoRoot, options);
    case 'REVIEWING':
      return await reviewStage(report, fresh, changeRequest, repoRoot, options);
    case 'VERIFYING':
      return await verifyStage(report, fresh, changeRequest, repoRoot);
    case 'ASSEMBLING':
      return await assembleStage(report, fresh, changeRequest, repoRoot);
    case 'AWAITING_RELEASE':
      return await releaseStage(report, fresh);
    case 'BLOCKED':
      // A blocked campaign is re-examined rather than abandoned: the blocker may
      // have an operational remedy somebody has since applied.
      return await unblockStage(report, fresh, changeRequest, repoRoot, options);
    default:
      return report;
  }
}

async function block(
  report: TickReport,
  campaign: FactoryCampaign,
  kind: FactoryBlockerKind,
  input: { detail: string },
): Promise<TickReport> {
  await patchCampaign(campaign.id, {
    state: 'BLOCKED',
    blockerKind: kind,
    blockerDetail: input.detail,
    stageDetail: kind,
  });
  await recordFactoryEvent({
    campaignId: campaign.id,
    kind: FACTORY_EVENT_KINDS.campaignState,
    evidenceClass: 'MEASURED',
    detail: { from: campaign.state, to: 'BLOCKED', blockerKind: kind, detail: input.detail },
  });
  return { ...report, state: 'BLOCKED', blocker: { kind, detail: input.detail }, progress: false };
}

async function advance(
  report: TickReport,
  campaign: FactoryCampaign,
  to: FactoryCampaignState,
  stageDetail: string,
): Promise<TickReport> {
  if (to === 'COMPLETE') {
    // Finished is the referee's to say too (§128, release 03): every way into COMPLETE asks it, and a REJECTED
    // verdict holds the campaign for the contract's author instead.
    const { REFEREE_HOLD_STAGE, refereeHoldsCompletion } = await import('./release/plan.ts');
    const reviews = await listReviews(campaign.id);
    const objective = (await getChangeRequest(campaign.changeRequestId))?.objective ?? '';
    const hold = await refereeHoldsCompletion(campaign, objective, reviews[reviews.length - 1] ?? null);
    if (hold.held) {
      if (!hold.rejected) return { ...report, stage: hold.detail, progress: false };
      const blocked = await block(report, campaign, 'CONTRADICTORY_CONTRACT', { detail: hold.detail });
      await patchCampaign(campaign.id, { stageDetail: REFEREE_HOLD_STAGE });
      return blocked;
    }
  }
  await patchCampaign(campaign.id, {
    state: to,
    stageDetail,
    blockerKind: null,
    blockerDetail: null,
    ...(to === 'COMPLETE' ? { finishedAt: factoryNow() } : {}),
  });
  await recordFactoryEvent({
    campaignId: campaign.id,
    kind: FACTORY_EVENT_KINDS.campaignState,
    evidenceClass: 'MEASURED',
    detail: { from: campaign.state, to, stageDetail },
  });
  if (to === 'COMPLETE') {
    // The rows already agree the campaign is finished — patched and eventled
    // above — so this is what leaves that fact in Brain's own project history.
    // Idempotent by itself; no second guard belongs here, and a writeback
    // failure is a note, never a reason to undo the completion above. A
    // failure here is not the end of it: `ensureWrittenBack` is what a later
    // tick on this now-terminal campaign retries.
    await ensureWrittenBack(report, { ...campaign, state: to });
  }
  return { ...report, state: to, stage: stageDetail, progress: true };
}

/**
 * Write the campaign's Brain outcome if it has not landed yet, and leave a
 * trace on the factory's own ledger when it does.
 *
 * `recordCampaignOutcome` is safe to call more than once — its idempotency
 * reservation (`runIdempotent`, keyed off the campaign id) admits exactly
 * one caller's insert, and every other caller — concurrent or redelivered —
 * replays or waits rather than inserting a second row. The
 * `listEventsByEntity` read inside it is only a fast path for the ordinary
 * case, a campaign whose outcome already landed on an earlier tick; it is
 * not what makes repeated calls safe. So this never has to remember whether
 * an earlier attempt (this tick's own COMPLETE transition, or a previous
 * tick that died or threw between the patch and the insert) already got
 * there. Called from both the transition that first reaches COMPLETE and
 * from every later tick that finds a terminal campaign still missing one, so
 * the two paths cannot drift apart about what "written back" means.
 */
async function ensureWrittenBack(report: TickReport, campaign: FactoryCampaign): Promise<void> {
  try {
    const result = await recordCampaignOutcome(campaign.id);
    if (result.recorded) {
      await recordFactoryEvent({
        campaignId: campaign.id,
        kind: FACTORY_EVENT_KINDS.writeback,
        evidenceClass: 'MEASURED',
        detail: { eventId: result.event?.id ?? null },
      });
      report.notes.push('writeback recorded');
    } else if (result.reason && result.reason !== 'already recorded') {
      report.notes.push(`writeback not recorded: ${result.reason}`);
    }
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    report.notes.push(`writeback failed: ${detail.slice(0, 300)}`);
  }
}

/* ------------------------------------------------------------------------- */
/* Planning                                                                   */
/* ------------------------------------------------------------------------- */

/**
 * Planning, which in this version is a precondition rather than a stage that
 * spends a worker.
 *
 * A campaign whose units are already installed — by the architect pass, or by a
 * caller that planned deliberately — moves straight on. A campaign with no units
 * and no way to get them says so as a blocker with a remedy, rather than ticking
 * forever over an empty graph.
 */
async function planningStage(
  report: TickReport,
  campaign: FactoryCampaign,
  changeRequest: FactoryChangeRequest,
  repoRoot: string,
  options: TickOptions,
): Promise<TickReport> {
  if (changeRequest.acceptanceConditions.length === 0) {
    return await block(report, campaign, 'CONTRADICTORY_CONTRACT', {
      detail:
        'The contract has no acceptance conditions, so no work could be judged. Acceptance ' +
        'conditions exist before implementation begins, or the campaign does not begin.',
    });
  }

  let units = await listUnits(campaign.id);
  if (units.length === 0) {
    // Nothing is planned yet. An architect decomposes the objective, and its plan
    // is validated against the contract before a single row is written.
    const snapshot = await capacity(changeRequest.repository);
    const architectSlot = snapshot.slots.find(
      (slot) => slot.freeSlots > 0 && slot.capabilities.includes('ARCHITECT'),
    );
    if (!architectSlot) {
      return await block(report, campaign, 'NO_HEALTHY_EXECUTION_SURFACE', {
        detail:
          'The campaign has no work units and no free slot holds ARCHITECT. Register an ' +
          'architect-capable worker, or install a validated plan directly.',
      });
    }
    const architect = await getWorker(architectSlot.workerId);
    if (!architect) {
      return await block(report, campaign, 'NO_HEALTHY_EXECUTION_SURFACE', {
        detail: 'The chosen architect vanished between the snapshot and the dispatch.',
      });
    }
    const planned = await planCampaign({
      repoRoot,
      campaign,
      changeRequest,
      worker: architect,
      model: architect.model,
      timeoutMs: options.unitTimeoutMs,
    });
    if (!planned.ok) {
      report.notes.push(`planning refused: ${planned.reason}`);
      // Not a blocker: a refused plan is a pass that can be re-run, and the
      // campaign stays in PLANNING so the next tick tries again with a different
      // architect or a different model.
      report.progress = false;
      return report;
    }
    report.notes.push(
      `architect proposed ${planned.units} unit(s), ${planned.installed} installed` +
        planned.warnings.map((warning) => `; ${warning}`).join(''),
    );
    units = await listUnits(campaign.id);
    report.progress = true;
  }

  const cycle = await findDependencyCycle(campaign.id);
  if (cycle) {
    return await block(report, campaign, 'DEPENDENCY_CYCLE', {
      detail: `The unit graph has a cycle: ${cycle.join(' -> ')}. Nothing in it can ever be ready.`,
    });
  }

  // The integration branch has to exist before anything is pinned to it.
  await ensureIntegrationWorktree(repoRoot, campaign);
  const promoted = await promoteReadyUnits(campaign.id);
  for (const unit of promoted) {
    await recordFactoryEvent({
      campaignId: campaign.id,
      unitId: unit.id,
      kind: FACTORY_EVENT_KINDS.unitReady,
      evidenceClass: 'MEASURED',
      detail: { unitKey: unit.unitKey, reason: 'no unintegrated dependency' },
    });
  }
  report.notes.push(`${units.length} unit(s) planned, ${promoted.length} ready`);
  void options;
  return await advance(report, campaign, 'EXECUTING', 'dispatching independent lanes');
}

/* ------------------------------------------------------------------------- */
/* Execution and continuous integration                                      */
/* ------------------------------------------------------------------------- */

function schedulable(unit: FactoryWorkUnit): SchedulableUnit {
  return {
    id: unit.id,
    unitKey: unit.unitKey,
    kind: unit.kind,
    role: unit.role,
    modelClass: unit.modelClass,
    ownedPaths: unit.ownedPaths,
    criticalPath: unit.criticalPath,
    downstreamCount: unit.downstreamCount,
    priority: unit.priority,
    risk: unit.risk,
    attempt: unit.attempt,
    maxAttempts: unit.maxAttempts,
  };
}

/**
 * One merge at a time, started the moment a lane lands.
 *
 * Integration has to be continuous to be worth anything: waiting until every
 * lane finished before finding out whether their components connect is how a
 * campaign discovers an interface mismatch after six units were built on it.
 * But two merges racing into one branch is how a campaign ends up with a tree
 * nobody ran the tests on — so the work is serialised through this chain rather
 * than through the end of the tick.
 *
 * An in-process chain is enough *because* the campaign tick is claimed: one
 * dispatcher holds it, and the database guards (`markIntegrated` only from
 * IMPLEMENTED, and the already-merged check) are what protect the branch from a
 * second process regardless.
 */
function integrationQueue(
  campaign: FactoryCampaign,
  changeRequest: FactoryChangeRequest,
  repoRoot: string,
): {
  enqueue(unitId: string): void;
  drain(): Promise<{ integrated: number; rejected: number; notes: string[] }>;
} {
  let chain: Promise<void> = Promise.resolve();
  let integrated = 0;
  let rejected = 0;
  const notes: string[] = [];

  return {
    enqueue(unitId: string): void {
      chain = chain.then(async () => {
        const unit = await getUnit(unitId);
        if (!unit || unit.state !== 'IMPLEMENTED') return;
        // The campaign is re-read every time: each merge moves the integration
        // sha, and the next unit must be verified against the tree that exists.
        const fresh = (await getCampaign(campaign.id)) ?? campaign;
        const result = await integrateUnit({
          repoRoot,
          campaign: fresh,
          changeRequest,
          unit,
        });
        if (result.outcome === 'MERGED' || result.outcome === 'ALREADY_MERGED') {
          integrated += 1;
          notes.push(`${unit.unitKey}: ${result.reason}`);
        } else {
          rejected += 1;
          notes.push(`${unit.unitKey} rejected: ${result.reason}`);
        }
      });
    },
    async drain(): Promise<{ integrated: number; rejected: number; notes: string[] }> {
      await chain;
      return { integrated, rejected, notes };
    },
  };
}

/**
 * Build the scheduler's input, then act on its decision.
 *
 * The snapshot is recorded before anything is dispatched, which is what makes
 * "why did this unit go to that worker" answerable afterwards from the input the
 * decision was actually made on.
 */
export async function scheduleAndDispatch(
  campaign: FactoryCampaign,
  changeRequest: FactoryChangeRequest,
  repoRoot: string,
  options: TickOptions,
): Promise<{
  decision: SchedulerDecision;
  dispatched: number;
  integrated: number;
  rejected: number;
  notes: string[];
}> {
  const notes: string[] = [];
  const at = factoryNow();
  const units = await listUnits(campaign.id);
  const snapshotCapacity = await capacity(changeRequest.repository);
  const metrics = await campaignMetrics(campaign.id);
  const implementers = await implementingSessions(campaign.id);

  const implementedBy: Record<string, string[]> = {};
  for (const session of implementers) {
    const list = implementedBy[session.workerId] ?? [];
    list.push(session.externalSessionId ?? session.id);
    implementedBy[session.workerId] = list;
  }

  const candidates = units.filter(
    (unit) =>
      (unit.state === 'READY' || (unit.state === 'LEASED' && (unit.leaseExpiresAt ?? '') <= at)) &&
      (unit.notBefore === null || unit.notBefore <= at) &&
      unit.attempt < unit.maxAttempts,
  );
  const live = units
    .filter((unit) => unit.state === 'LEASED' && (unit.leaseExpiresAt ?? '') > at)
    .map((unit) => ({
      unitId: unit.id,
      workerId: unit.leaseWorkerId ?? '',
      ownedPaths: unit.ownedPaths,
    }));

  const decision = decide({
    at,
    campaignId: campaign.id,
    laneTarget: campaign.laneTarget,
    candidates: candidates.map(schedulable),
    live,
    slots: snapshotCapacity.slots,
    evidence: {
      firstPassSuccessRate: metrics.firstPassSuccessRate,
      overlapRefusals: 0,
      rateLimitedSessions: metrics.sessions.rateLimited,
      maxObservedConcurrency: metrics.maxObservedConcurrency,
      mergedUnits: metrics.integration.merged,
      failedUnits: metrics.units.failed,
    },
    implementedBy,
  });

  if (decision.laneTarget !== campaign.laneTarget) {
    await patchCampaign(campaign.id, {
      laneTarget: decision.laneTarget,
      laneTargetReason: decision.laneTargetReason,
    });
    await recordFactoryEvent({
      campaignId: campaign.id,
      kind: FACTORY_EVENT_KINDS.laneTargetChanged,
      evidenceClass: 'DERIVED',
      detail: {
        from: campaign.laneTarget,
        to: decision.laneTarget,
        reason: decision.laneTargetReason,
        // The evidence the tuner actually saw, so the decision is re-readable.
        firstPassSuccessRate: metrics.firstPassSuccessRate,
        rateLimitedSessions: metrics.sessions.rateLimited,
        maxObservedConcurrency: metrics.maxObservedConcurrency,
      },
    });
    notes.push(`lane target ${campaign.laneTarget} -> ${decision.laneTarget}: ${decision.laneTargetReason}`);
  }

  for (const refusal of decision.refusals) {
    await recordFactoryEvent({
      campaignId: campaign.id,
      unitId: refusal.unitId,
      workerId: refusal.workerId,
      kind: FACTORY_EVENT_KINDS.unitRefused,
      evidenceClass: 'DERIVED',
      detail: { reason: refusal.reason, stage: 'SCHEDULE' },
    });
  }

  const ceiling = Math.max(1, options.maxDispatch ?? decision.laneTarget);
  const assignments = decision.assignments.slice(0, ceiling);
  const queue = integrationQueue(campaign, changeRequest, repoRoot);

  // Every lane at once. The claim inside each is the exclusion, so two lanes that
  // both wanted a unit cannot both have it, and the loser is not an error.
  const results = await Promise.all(
    assignments.map(async (assignment) => {
      try {
        return await runLane(campaign, changeRequest, repoRoot, options, assignment, queue);
      } catch (error: unknown) {
        // One lane's unexpected failure is that lane's, never the campaign's. The
        // first version let it propagate out of `Promise.all`, which killed the
        // tick, left every other lane's unit LEASED, and needed a lease expiry to
        // recover from a failed `git add`. A dispatcher that dies because one
        // worker's commit failed is the fragility the loop exists to absorb.
        const detail = error instanceof Error ? error.message : String(error);
        await recordFactoryEvent({
          campaignId: campaign.id,
          unitId: assignment.unitId,
          workerId: assignment.workerId,
          kind: FACTORY_EVENT_KINDS.unitFailed,
          evidenceClass: 'MEASURED',
          detail: { reason: detail.slice(0, 800), stage: 'LANE' },
        });
        notes.push(`lane for ${assignment.unitId} threw: ${detail.slice(0, 200)}`);
        return false;
      }
    }),
  );

  const integration = await queue.drain();
  notes.push(...integration.notes);

  return {
    decision,
    dispatched: results.filter(Boolean).length,
    integrated: integration.integrated,
    rejected: integration.rejected,
    notes,
  };
}

/**
 * One lane: claim the unit the scheduler chose, run it, and queue its
 * integration.
 *
 * Separated from the fan-out so the fan-out can catch. A lane that throws has to
 * be contained: its unit is already leased, and a lease nobody releases is
 * recovered half an hour later by expiry rather than immediately by the tick that
 * was holding it.
 */
async function runLane(
  campaign: FactoryCampaign,
  changeRequest: FactoryChangeRequest,
  repoRoot: string,
  options: TickOptions,
  assignment: { unitId: string; workerId: string; model: string; role: FactoryWorkUnit['role'] },
  queue: { enqueue(unitId: string): void },
): Promise<boolean> {
  const worker = await getWorker(assignment.workerId);
  const unit = await getUnit(assignment.unitId);
  if (!worker || !unit) return false;

  const claimed = await claimUnits({
    campaignId: campaign.id,
    workerId: worker.id,
    unitIds: [assignment.unitId],
    limit: 1,
    leaseMs: options.unitLeaseMs,
    onSkip: (row, reason) => {
      void recordFactoryEvent({
        campaignId: campaign.id,
        unitId: row.id,
        workerId: worker.id,
        kind: FACTORY_EVENT_KINDS.unitRefused,
        evidenceClass: 'DERIVED',
        detail: { reason, stage: 'CLAIM' },
      });
    },
  });
  const taken = claimed[0];
  if (!taken) return false;

  const finding = unit.repairsFindingId
    ? (await listFindings(campaign.id)).find((f) => f.id === unit.repairsFindingId) ?? null
    : null;

  const outcome = await executeUnit({
    repoRoot,
    campaign,
    changeRequest,
    claimed: taken,
    worker,
    model: assignment.model,
    role: assignment.role,
    finding,
    timeoutMs: options.unitTimeoutMs,
  });
  // Integrate this lane now rather than at the end of the tick. The queue
  // serialises the merges; it does not wait for the other lanes.
  if (outcome.outcome === 'IMPLEMENTED') queue.enqueue(taken.unit.id);
  return true;
}

/**
 * Integrate everything that is waiting, one at a time.
 *
 * Serially on purpose: each merge changes the tree the next one is verified
 * against, and two merges racing into one branch is how a campaign ends up with a
 * tree nobody ran the tests on.
 */
export async function integrateWaiting(
  campaign: FactoryCampaign,
  changeRequest: FactoryChangeRequest,
  repoRoot: string,
): Promise<{ integrated: number; rejected: number; notes: string[] }> {
  const notes: string[] = [];
  let integrated = 0;
  let rejected = 0;

  for (;;) {
    const fresh = (await getCampaign(campaign.id)) ?? campaign;
    const waiting = (await listUnits(campaign.id)).find((unit) => unit.state === 'IMPLEMENTED');
    if (!waiting) break;
    const result = await integrateUnit({
      repoRoot,
      campaign: fresh,
      changeRequest,
      unit: waiting,
    });
    if (result.outcome === 'MERGED' || result.outcome === 'ALREADY_MERGED') {
      integrated += 1;
      notes.push(`${waiting.unitKey}: ${result.reason}`);
    } else {
      rejected += 1;
      notes.push(`${waiting.unitKey} rejected: ${result.reason}`);
    }
  }

  return { integrated, rejected, notes };
}

async function executionStage(
  report: TickReport,
  campaign: FactoryCampaign,
  changeRequest: FactoryChangeRequest,
  repoRoot: string,
  options: TickOptions,
): Promise<TickReport> {
  const ready = await readiness(changeRequest.repository);
  const units = await listUnits(campaign.id);
  const outstanding = units.filter((unit) =>
    ['BLOCKED', 'READY', 'LEASED', 'IMPLEMENTED'].includes(unit.state),
  );

  if (outstanding.length === 0) {
    // Everything is integrated, failed or cancelled. A campaign with failures is
    // still reviewed: what the failures cost is the review's to judge.
    await reconcileRepairs(campaign.id);
    return await advance(report, campaign, 'REVIEWING', 'independent review against the contract');
  }

  if (!ready.ready && !outstanding.some((unit) => unit.state === 'IMPLEMENTED')) {
    return await block(report, campaign, 'NO_HEALTHY_EXECUTION_SURFACE', { detail: ready.reason });
  }

  const dispatch = await scheduleAndDispatch(campaign, changeRequest, repoRoot, options);
  report.dispatched = dispatch.dispatched;
  report.notes.push(...dispatch.notes);

  // Anything a previous tick left implemented, or that a lane produced after its
  // own integration ran. The dispatch queue has already merged what it could.
  const leftovers = await integrateWaiting(campaign, changeRequest, repoRoot);
  report.integrated = dispatch.integrated + leftovers.integrated;
  report.rejected = dispatch.rejected + leftovers.rejected;
  report.notes.push(...leftovers.notes);

  await reconcileRepairs(campaign.id);
  await promoteReadyUnits(campaign.id);

  const after = await listUnits(campaign.id);
  const stillOutstanding = after.filter((unit) =>
    ['BLOCKED', 'READY', 'LEASED', 'IMPLEMENTED'].includes(unit.state),
  );
  report.progress = dispatch.dispatched > 0 || report.integrated > 0 || report.rejected > 0;

  if (stillOutstanding.length === 0) {
    return await advance(report, campaign, 'REVIEWING', 'independent review against the contract');
  }

  // Nothing moved and nothing can: every outstanding unit has spent its attempts.
  const movable = stillOutstanding.filter(
    (unit) => unit.attempt < unit.maxAttempts || unit.state === 'IMPLEMENTED',
  );
  if (!report.progress && movable.length === 0) {
    const exhausted = stillOutstanding.map((unit) => `${unit.unitKey} (${unit.failureCategory ?? 'no reason recorded'})`);
    return await block(report, campaign, 'UNIT_EXHAUSTED_ATTEMPTS', {
      detail:
        `These units spent every attempt without producing an integrable change: ` +
        `${exhausted.join('; ')}. The campaign stops here rather than repeating a strategy that ` +
        'has already failed.',
    });
  }

  report.state = campaign.state;
  report.stage = `${stillOutstanding.length} unit(s) outstanding`;
  return report;
}

/* ------------------------------------------------------------------------- */
/* Review and repair                                                          */
/* ------------------------------------------------------------------------- */

async function reviewStage(
  report: TickReport,
  campaign: FactoryCampaign,
  changeRequest: FactoryChangeRequest,
  repoRoot: string,
  options: TickOptions,
): Promise<TickReport> {
  const maxRounds = options.maxReviewRounds ?? DEFAULT_MAX_REVIEW_ROUNDS;
  const reviewedSha = campaign.integrationSha ?? campaign.baseSha;

  if (reviewedSha === campaign.baseSha) {
    return await block(report, campaign, 'UNIT_EXHAUSTED_ATTEMPTS', {
      detail:
        'Nothing was integrated, so there is no change to review. A campaign with an empty diff ' +
        'has not produced software.',
    });
  }

  const existing = await listReviews(campaign.id);
  const alreadyReviewed = existing.find((review) => review.reviewedSha === reviewedSha);
  if (alreadyReviewed) {
    // This commit has already been judged. Act on the verdict rather than buying
    // a second opinion on the same tree — a review is an effect and paying for it
    // twice is the at-least-once problem in a more expensive form.
    report.notes.push(
      `round ${alreadyReviewed.round} already judged ${reviewedSha.slice(0, 12)}: ${alreadyReviewed.verdict}`,
    );
    return await actOnVerdict(report, campaign, changeRequest, alreadyReviewed.verdict, options);
  }

  if (campaign.reviewRounds >= maxRounds) {
    const open = await gatingFindings(campaign.id);
    return await block(report, campaign, 'UNIT_EXHAUSTED_ATTEMPTS', {
      detail:
        `${maxRounds} review rounds produced findings that are still open: ` +
        `${open.map((f) => f.findingKey).join(', ') || 'none recorded'}. Another identical round ` +
        'would be the same strategy again.',
    });
  }

  const snapshot = await capacity(changeRequest.repository);
  /*
   * Prefer a reviewer that has not worked on this campaign.
   *
   * The floor is session separation and it is enforced at the review itself, so
   * any REVIEW-capable worker produces a valid review. But taking the first
   * matching slot took the architect — which planned the work — and the campaign
   * earned SESSION_SEPARATED when the fleet could have supplied
   * WORKER_SEPARATED. The tier reported was truthful; the allocator was simply
   * leaving a stronger one on the table.
   */
  const alreadyWorked = new Set(
    (await implementingSessions(campaign.id)).map((session) => session.workerId),
  );
  const reviewCapable = snapshot.slots.filter(
    (slot) => slot.freeSlots > 0 && slot.capabilities.includes('REVIEW'),
  );
  const reviewerSlot =
    reviewCapable.find((slot) => !alreadyWorked.has(slot.workerId)) ?? reviewCapable[0];
  if (!reviewerSlot) {
    return await block(report, campaign, 'NO_ELIGIBLE_REVIEWER', {
      detail:
        'No free slot holds REVIEW. Register a reviewer-capable worker; the review is what ' +
        'decides whether the objective was met, so the campaign does not advance without one.',
    });
  }
  const reviewer = await getWorker(reviewerSlot.workerId);
  if (!reviewer) {
    return await block(report, campaign, 'NO_ELIGIBLE_REVIEWER', {
      detail: 'The chosen reviewer vanished between the snapshot and the dispatch.',
    });
  }

  const round = campaign.reviewRounds + 1;
  const outcome = await reviewCampaign({
    repoRoot,
    campaign,
    changeRequest,
    worker: reviewer,
    model: reviewer.model,
    round,
    reviewedSha,
    timeoutMs: options.reviewTimeoutMs,
  });

  if (!outcome.ok) {
    report.notes.push(`review did not complete: ${outcome.reason}`);
    // A review that did not happen moves nothing. The campaign stays in REVIEWING
    // and the next tick tries again, which is what makes a rate-limited reviewer a
    // delay rather than an outcome.
    report.progress = false;
    return report;
  }

  await patchCampaign(campaign.id, { reviewRounds: round });
  report.reviewed = true;
  report.progress = true;
  report.notes.push(
    `round ${round}: ${outcome.review.verdict}, ${outcome.findings.length} finding(s), ${outcome.independence}`,
  );
  const refreshed = (await getCampaign(campaign.id)) ?? campaign;
  return await actOnVerdict(report, refreshed, changeRequest, outcome.review.verdict, options);
}

async function actOnVerdict(
  report: TickReport,
  campaign: FactoryCampaign,
  changeRequest: FactoryChangeRequest,
  verdict: string,
  options: TickOptions,
): Promise<TickReport> {
  const gating = await gatingFindings(campaign.id);

  /*
   * What decides completion is the reviewer's own severity, not the word it
   * chose for the verdict.
   *
   * A reviewer is told that MINOR means a nit, and a good one will always find
   * one — so requiring the literal verdict PASS makes a campaign that can never
   * finish, which is §24's "waiting for something nobody can answer" at yet
   * another altitude. Nothing here is the factory grading itself: BLOCKER and
   * MAJOR are the reviewer's judgement, an open one of either still stops the
   * campaign dead, and every remaining MINOR is carried into the artifact as a
   * recorded limitation rather than quietly closed.
   */
  if (gating.length === 0 && verdict !== 'BLOCKED') {
    const remaining = (await listFindings(campaign.id)).filter(
      (finding) => finding.state === 'OPEN' || finding.state === 'REPAIR_QUEUED',
    );
    if (remaining.length > 0) {
      report.notes.push(
        `${remaining.length} non-gating finding(s) carried forward as recorded limitations`,
      );
    }
    return await advance(report, campaign, 'VERIFYING', 'final verification on the merged tree');
  }

  if (verdict === 'BLOCKED') {
    return await block(report, campaign, 'CONTRADICTORY_CONTRACT', {
      detail:
        'The reviewer could not review the change. Read the review summary: a review that cannot ' +
        'be performed is not a verdict, and nothing advances on it.',
    });
  }

  const repairs = await queueRepairs(campaign, changeRequest);
  report.repairsQueued = repairs.queued.length;
  report.notes.push(
    `${repairs.queued.length} repair unit(s) queued from ${gating.length} gating finding(s)`,
  );

  const stranded = repairs.needsAmendment.filter((need) =>
    gating.some((finding) => finding.id === need.findingId),
  );
  if (repairs.queued.length === 0 && stranded.length > 0) {
    // A repair for a file the contract does not cover would be a unit that can
    // only BLOCK. Say which file, and let a person's amendment answer it: the
    // next pass re-asks `queueRepairs`, which only looks at unqueued findings.
    return await block(report, campaign, 'SCOPE_AMENDMENT_REQUIRED', {
      detail: amendmentNeededDetail(stranded, changeRequest.id),
    });
  }

  const unresolved = repairs.ownershipBlocked.filter((need) =>
    gating.some((finding) => finding.id === need.findingId),
  );
  if (repairs.queued.length === 0 && unresolved.length > 0) {
    // A repair whose root cause could not be established would be a bin that can
    // only weaken a test or BLOCK. None is created; the same re-ask answers it.
    return await block(report, campaign, 'REPAIR_OWNERSHIP_UNRESOLVED', {
      detail: ownershipBlockedDetail(unresolved),
    });
  }

  if (repairs.queued.length === 0 && gating.length > 0) {
    // Every gating finding already has a repair, and they are not landing.
    const exhausted = await reconcileRepairs(campaign.id);
    if (exhausted.exhausted.length > 0) {
      return await block(report, campaign, 'UNIT_EXHAUSTED_ATTEMPTS', {
        detail:
          `Repairs for these findings spent every attempt: ` +
          `${exhausted.exhausted.map((e) => e.unitKey).join(', ')}. The findings stay open, ` +
          'because a defect nobody fixed is not a defect that went away.',
      });
    }
  }

  void options;
  return await advance(report, campaign, 'REPAIRING', 'repairing review findings');
}

/* ------------------------------------------------------------------------- */
/* Final verification, assembly and release                                   */
/* ------------------------------------------------------------------------- */

/**
 * The whole contract's verification, on the merged tree.
 *
 * Run again at the end even though each unit ran its own: a unit verifies what it
 * touched, and the question at the end is whether the *campaign* works. Two units
 * that each passed can break each other, which is the failure continuous
 * integration catches early and this catches for certain.
 */
async function verifyStage(
  report: TickReport,
  campaign: FactoryCampaign,
  changeRequest: FactoryChangeRequest,
  repoRoot: string,
): Promise<TickReport> {
  const worktreePath = await ensureIntegrationWorktree(repoRoot, campaign);
  const results = await runVerification(worktreePath, changeRequest.verificationCommands, {
    campaignId: campaign.id,
  });

  if (changeRequest.verificationCommands.length > 0 && !verificationPassed(results)) {
    const failed = results.find((result) => result.exitCode !== 0);
    await recordFactoryEvent({
      campaignId: campaign.id,
      kind: FACTORY_EVENT_KINDS.verificationRan,
      evidenceClass: 'MEASURED',
      detail: { stage: 'FINAL', command: failed?.command, exitCode: failed?.exitCode },
    });
    // A failing final check is work, not a re-read. Sending the campaign back to
    // REVIEWING would find the verdict that already judged this commit, act on it
    // again, and arrive here again — a cycle with no progress in it. So the
    // failure becomes a repair unit, authored from the exit code rather than from
    // anybody's opinion about it.
    report.notes.push(`final verification failed: \`${failed?.command}\` exited ${failed?.exitCode}`);
    const repair = await queueVerificationRepair(campaign, changeRequest, {
      command: failed?.command ?? '(unknown)',
      exitCode: failed?.exitCode ?? -1,
      tail: failed?.tail ?? '',
    });
    if (!repair.ok) {
      /*
       * The units' own paths no longer fit the contract (a scope narrowed below
       * installed work), or there are none. Not REPAIR_OWNERSHIP_UNRESOLVED: that
       * kind is answered by re-asking the review findings, and a verification
       * failure has none, so it would walk straight back here every few ticks.
       * The contract and the work disagree, and only a person's amendment settles it.
       */
      return await block(report, campaign, 'CONTRADICTORY_CONTRACT', {
        detail:
          `\`${failed?.command ?? '(unknown)'}\` fails on the merged tree and no repair can be created: ` +
          `${repair.reason}: ${repair.detail}`,
      });
    }
    report.repairsQueued = repair.created ? 1 : 0;
    report.notes.push(
      repair.created
        ? `queued ${repair.unitKey} from the failing command`
        : `${repair.unitKey} is already queued for that command`,
    );
    return await advance(report, campaign, 'REPAIRING', 'final verification failed; repairing');
  }

  report.notes.push(`final verification passed: ${results.map((r) => r.command).join(', ') || 'no commands'}`);
  return await advance(report, campaign, 'ASSEMBLING', 'assembling the reviewable artifact');
}

async function assembleStage(
  report: TickReport,
  campaign: FactoryCampaign,
  changeRequest: FactoryChangeRequest,
  repoRoot: string,
): Promise<TickReport> {
  const assembled = await assembleDeliverable({ repoRoot, campaign, changeRequest });
  report.notes.push(assembled.summary);

  if (changeRequest.deploymentPolicy === 'NONE') {
    return await advance(report, campaign, 'COMPLETE', 'reviewable artifact produced');
  }

  const metrics = await campaignMetrics(campaign.id);
  const reviews = await listReviews(campaign.id);
  const findings = await listFindings(campaign.id);
  await requestRelease(campaign.id, 'CONTROL_PLANE', {
    integrationBranch: campaign.integrationBranch,
    integrationSha: campaign.integrationSha,
    diffRef: assembled.diffRef,
    unitsIntegrated: metrics.units.integrated,
    reviewRounds: reviews.length,
    lastVerdict: reviews[reviews.length - 1]?.verdict ?? null,
    openFindings: findings.filter((f) => f.state === 'OPEN').length,
    independence: reviews[reviews.length - 1]?.independence ?? 'UNKNOWN',
  });
  await recordFactoryEvent({
    campaignId: campaign.id,
    kind: FACTORY_EVENT_KINDS.releaseRequested,
    evidenceClass: 'MEASURED',
    detail: { kind: 'CONTROL_PLANE', policy: changeRequest.deploymentPolicy },
  });
  return await advance(report, campaign, 'AWAITING_RELEASE', 'a person decides');
}

/**
 * Waiting for a person, in a way that person can actually answer.
 *
 * The release row is the answering transition: `answerRelease` is a guarded
 * update a route can call, and this stage reads its result. A campaign parked
 * here is waiting; it is not stuck.
 */
async function releaseStage(report: TickReport, campaign: FactoryCampaign): Promise<TickReport> {
  const release = await getRelease(campaign.id, 'CONTROL_PLANE');
  if (!release) {
    return await advance(report, campaign, 'ASSEMBLING', 'no release request exists; re-assembling');
  }
  if (release.decision === 'REQUESTED') {
    report.stage = 'waiting for a release decision';
    report.blocker = {
      kind: 'AWAITING_HUMAN_RELEASE',
      detail:
        'The reviewable artifact is ready and a person has not answered. This is the one ' +
        'decision the factory does not make for itself.',
    };
    return report;
  }
  if (release.decision === 'REFUSED') {
    return await advance(
      report,
      campaign,
      'COMPLETE',
      `release refused: ${release.decidedReason ?? 'no reason recorded'}`,
    );
  }
  return await advance(report, campaign, 'COMPLETE', 'release approved');
}

/**
 * A blocked campaign, looked at again.
 *
 * Every blocker in the vocabulary has an operational remedy, so a blocked
 * campaign is re-examined rather than retired: a worker registered, a rate limit
 * expired or a conflict resolved all make the same campaign movable again without
 * anybody re-planning it.
 */
async function unblockStage(
  report: TickReport,
  campaign: FactoryCampaign,
  changeRequest: FactoryChangeRequest,
  repoRoot: string,
  options: TickOptions,
): Promise<TickReport> {
  switch (campaign.blockerKind) {
    case 'NO_HEALTHY_EXECUTION_SURFACE': {
      const ready = await readiness(changeRequest.repository);
      if (!ready.ready) {
        report.blocker = { kind: campaign.blockerKind, detail: ready.reason };
        return report;
      }
      /*
       * Back to the stage the work is actually in, which is not always the one
       * this resumed into.
       *
       * This blocker is raised from two places. `planningStage` raises it when
       * no free slot holds ARCHITECT, and the campaign then has **no units at
       * all**; execution raises it when there is nothing to run a planned unit
       * on. Resuming both into `EXECUTING` was right for the second and wrong
       * for the first: a campaign with nothing planned walks EXECUTING ->
       * INTEGRATING -> REVIEWING with an empty diff and stops at
       * `UNIT_EXHAUSTED_ATTEMPTS: Nothing was integrated, so there is no change
       * to review`.
       *
       * Every word of that is true and the diagnosis is wrong: nothing was
       * integrated because nothing was ever **planned**, and an operator who
       * reads it goes looking at attempts on units that do not exist. §27
       * records what that costs — *a warning that cries wolf is worse than no
       * warning*, because it teaches a reader to stop believing the one place
       * that says a campaign is genuinely stuck.
       *
       * Derived from the rows rather than from remembering which stage blocked:
       * a campaign with no units belongs in PLANNING whatever took it out, and
       * a stored "which stage was I in" would be the second copy of a fact the
       * units already carry.
       */
      const planned = await listUnits(campaign.id);
      if (planned.length === 0) {
        return await advance(report, campaign, 'PLANNING', 'a surface became available, and nothing is planned yet');
      }
      return await advance(report, campaign, 'EXECUTING', 'a surface became available');
    }
    case 'NO_ELIGIBLE_REVIEWER': {
      const snapshot = await capacity(changeRequest.repository);
      const reviewer = snapshot.slots.find(
        (slot) => slot.freeSlots > 0 && slot.capabilities.includes('REVIEW'),
      );
      if (!reviewer) {
        report.blocker = {
          kind: campaign.blockerKind,
          detail: campaign.blockerDetail ?? 'no reviewer',
        };
        return report;
      }
      return await advance(report, campaign, 'REVIEWING', 'a reviewer became available');
    }
    case 'STALE_BASE': {
      const staleness = await baseIsStale(repoRoot, campaign, changeRequest.baseBranch);
      if (staleness.stale) {
        const rebased = await rebaseCampaign(repoRoot, campaign, changeRequest.baseBranch);
        if (!rebased.ok) {
          report.blocker = { kind: 'STALE_BASE', detail: rebased.detail.slice(0, 600) };
          return report;
        }
      }
      return await advance(report, campaign, 'EXECUTING', 'the base was brought in');
    }
    case 'UNIT_EXHAUSTED_ATTEMPTS': {
      const units = await listUnits(campaign.id);
      const movable = units.filter(
        (unit) =>
          (unit.state === 'READY' || unit.state === 'IMPLEMENTED') && unit.attempt < unit.maxAttempts,
      );
      if (movable.length === 0) {
        report.blocker = {
          kind: campaign.blockerKind,
          detail: campaign.blockerDetail ?? 'every attempt is spent',
        };
        return report;
      }
      return await advance(report, campaign, 'EXECUTING', 'a unit became movable again');
    }
    case 'SCOPE_AMENDMENT_REQUIRED':
    case 'REPAIR_OWNERSHIP_UNRESOLVED': {
      // Answered by an amendment, re-read here: `queueRepairs` looks only at
      // findings with no repair yet, so this queues exactly what was waiting.
      const repairs = await queueRepairs(campaign, changeRequest);
      const gating = await gatingFindings(campaign.id);
      const stranded = repairs.needsAmendment.filter((need) =>
        gating.some((finding) => finding.id === need.findingId),
      );
      const unresolved = repairs.ownershipBlocked.filter((need) =>
        gating.some((finding) => finding.id === need.findingId),
      );
      const still: { kind: 'SCOPE_AMENDMENT_REQUIRED' | 'REPAIR_OWNERSHIP_UNRESOLVED'; detail: string } | null =
        stranded.length > 0
          ? { kind: 'SCOPE_AMENDMENT_REQUIRED', detail: amendmentNeededDetail(stranded, changeRequest.id) }
          : unresolved.length > 0
            ? { kind: 'REPAIR_OWNERSHIP_UNRESOLVED', detail: ownershipBlockedDetail(unresolved) }
            : null;
      if (still) {
        // The row says what the report says: one condition can give way to the other.
        if (still.kind !== campaign.blockerKind || still.detail !== campaign.blockerDetail) {
          await patchCampaign(campaign.id, { blockerKind: still.kind, blockerDetail: still.detail });
        }
        report.blocker = still;
        return report;
      }
      report.repairsQueued = repairs.queued.length;
      return await advance(report, campaign, 'REPAIRING', 'the scope now covers every required file');
    }
    default:
      report.blocker = campaign.blockerKind
        ? { kind: campaign.blockerKind, detail: campaign.blockerDetail ?? '' }
        : null;
      void options;
      return report;
  }
}

/* ------------------------------------------------------------------------- */
/* Driving a campaign to a stop                                              */
/* ------------------------------------------------------------------------- */

export interface RunOptions extends TickOptions {
  /** A ceiling on ticks, so a caller cannot start something unbounded by accident. */
  maxTicks?: number;
  /** Called after each tick, for a caller that wants to show progress. */
  onTick?: (report: TickReport) => void;
}

/**
 * Tick until the campaign stops moving, then say why it stopped.
 *
 * "Stops moving" is a terminal state, a blocker with no remedy available right
 * now, or a tick that made no progress — and the difference between those three
 * is in the report rather than in the reader's interpretation.
 */
export async function runCampaign(
  campaignId: string,
  options: RunOptions = {},
): Promise<{ reports: TickReport[]; final: FactoryCampaign | null }> {
  const maxTicks = Math.max(1, options.maxTicks ?? 60);
  const reports: TickReport[] = [];

  let heldInARow = 0;
  for (let tick = 0; tick < maxTicks; ) {
    const report = await tickCampaign(campaignId, options);
    reports.push(report);
    options.onTick?.(report);
    if (report.state === 'COMPLETE' || report.state === 'CANCELLED') break;
    if (report.state === 'AWAITING_RELEASE') break;
    if (report.tickHeld) {
      // Somebody else is advancing this campaign, or their tick lease is still
      // running out. Wait rather than exit: a dispatcher that gave up here would
      // leave a campaign with nobody driving it whenever one was replaced.
      //
      // And waiting does not spend a tick. The first version counted it, so a
      // dispatcher asked to run sixty ticks gave up after sixty *refusals* —
      // twenty minutes of waiting and no work — which is the opposite of what
      // the retry was for. `heldInARow` is the bound on waiting; `maxTicks` is
      // the bound on working.
      heldInARow += 1;
      if (heldInARow > MAX_HELD_TICKS) break;
      await new Promise((resolve) => setTimeout(resolve, HELD_TICK_WAIT_MS));
      continue;
    }
    heldInARow = 0;
    tick += 1;
    if (report.state === 'BLOCKED' && !report.progress) break;
    if (!report.progress && report.dispatched === 0 && !report.reviewed) break;
  }

  return { reports, final: await getCampaign(campaignId) };
}

/**
 * Every live campaign, one tick each — plus every terminal campaign still
 * missing its Brain writeback, which `listLiveCampaigns` deliberately excludes
 * because the loop itself has nothing left to move there. Without this second
 * set, a campaign that reached COMPLETE with a failed or interrupted
 * writeback would never be ticked again by anything a scheduled dispatcher
 * calls: `tickCampaign` still recovers it (see the terminal-state branch in
 * `runTick`), but only if something hands it that campaign's id. This is
 * that something. What a scheduled dispatcher would call.
 *
 * Before any campaign is individually ticked, `recoverAll` runs once across
 * every live campaign — a dead process's mess (a `RUNNING` session with no
 * live lease, an expired unit lease, an undisposed worktree, a campaign state
 * describing a stage nothing underneath it supports) is cleared for the whole
 * batch up front, rather than rediscovered one campaign at a time as the loop
 * below happens to reach each in turn. `recoverAll` claims and releases each
 * campaign's own tick around its recovery, so it can never race a dispatcher
 * that is genuinely mid-tick on that campaign elsewhere — it simply leaves
 * that one for its own tick to recover, exactly as before. This is additional
 * to, not instead of, the per-campaign recovery `runTick` still carries for a
 * campaign ticked on its own (the caller most tests use, and what
 * `tests/factoryWiring.test.ts` pins): running both is safe because recovery
 * is idempotent, and the second pass costs nothing when the first already
 * found everything — it is what turns a `recovery:` note here into a report
 * of what the bulk pass did rather than a duplicate of it. A bulk-pass
 * failure is swallowed rather than thrown: it must never take an
 * otherwise-healthy batch down with it, since each campaign's own tick still
 * carries its guarded recovery as a fallback.
 */
export async function tickAllCampaigns(options: TickOptions = {}): Promise<TickReport[]> {
  const { listLiveCampaigns } = await import('../../repos/factory.ts');
  const [live, pendingOutcome] = await Promise.all([
    listLiveCampaigns(),
    listCampaignsPendingOutcome(),
  ]);

  const repoRoot = options.repoRoot ?? FACTORY_DEFAULT_REPO_ROOT;
  const bulkRecoveryNotes = new Map<string, string>();
  try {
    for (const recovery of await recoverAll({ repoRoot })) {
      const note = describeRecovery(recovery);
      if (note) bulkRecoveryNotes.set(recovery.campaignId, note);
    }
  } catch {
    // Left empty on purpose: an unrecovered batch still ticks, and each
    // campaign's own tick still runs `recoverCampaign` for itself.
  }

  const reports: TickReport[] = [];
  for (const campaign of [...live, ...pendingOutcome]) {
    const report = await tickCampaign(campaign.id, options);
    const bulkNote = bulkRecoveryNotes.get(campaign.id);
    if (bulkNote && !report.tickHeld) report.notes.push(bulkNote);
    reports.push(report);
  }
  return reports;
}
