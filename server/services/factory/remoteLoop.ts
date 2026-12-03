/**
 * The hosted factory's own tick: a campaign that advances with nobody watching.
 *
 * Everything here is the same state machine `loop.ts` already runs — plan, then
 * implement, then review, then repair, then finish — with one difference that
 * changes where it can run. `loop.ts` moves a campaign by *doing* the work: it
 * spawns a process, merges a branch, runs a command. This moves a campaign by
 * **making the next thing available to a worker that is somewhere else**, and by
 * believing the repository rather than the worker when the work comes back.
 *
 * That is what lets the control plane live on a machine with no checkout, and it
 * is why this is a second loop rather than a flag inside the first. The two
 * verify differently: one reads a diff it has, the other asks a forge. A single
 * function pretending to do both would have one of those paths untested in
 * whichever environment it was not running in.
 *
 * ---------------------------------------------------------------------------
 * Why every step is idempotent by its own rows
 * ---------------------------------------------------------------------------
 *
 * A tick can run twice — two instances, a restart mid-tick, a redelivered
 * timer — so nothing here may depend on having run exactly once. It does not
 * keep a cursor and it does not mark bins as read. Instead every step is a
 * no-op the second time *because of what the first one changed*: a plan that
 * installed leaves units, so the planning branch is not taken; an accepted report
 * leaves the unit INTEGRATED, so `claimUnits` hands nothing back; a recorded
 * review leaves a row for that round, so a second ingestion finds it and stops.
 *
 * That is deliberately stronger than a flag. A flag can be set by a tick that
 * then dies before doing the work it claimed; rows cannot.
 */
import { withActivity } from '../../db/infra.ts';
import type { Bin } from '../../domain/types.ts';
import type { LineReading } from './line.ts';
import type {
  FactoryBlockerKind,
  FactoryCampaign,
  FactoryCampaignState,
  FactoryChangeRequest,
  FactoryWorkUnit,
} from '../../domain/factory.ts';
import {
  chargeAndReopenUnit,
  listAmendments,
  refundAttempt,
  reopenUnit,
  claimCampaignTick,
  extendCampaignTick,
  getCampaign,
  getChangeRequest,
  listLiveCampaigns,
  listUnits,
  patchCampaign,
  pathsOverlap,
  promoteReadyUnits,
  releaseCampaignTick,
} from '../../repos/factory.ts';
import {
  listFactoryEvents,
  listReviews,
  recordFactoryEvent,
  recordReview,
} from '../../repos/factoryFleet.ts';
import { listDispatchesForBin, terminateUnleasedBin } from '../../repos/bins.ts';
import { forbiddenPathsFor, scopeOnlyForbidden } from './forbidden.ts';
import { FACTORY_EVENT_KINDS } from './metrics.ts';
import { installPlan, readNoChangeFinding, validatePlan } from './planner.ts';
import { FactoryError } from './errors.ts';
import {
  amendmentNeededDetail,
  gatingFindings,
  nonGatingFailedRepairIds,
  ownershipBlockedDetail,
  queueRepairs,
  reconcileRepairs,
  widenExhaustedRepairs,
} from './repair.ts';
import { listCampaignsPendingOutcome, recordCampaignOutcome } from './writeback.ts';
import {
  acceptIntegration,
  integrationBranchDrift,
  acceptUnitReport,
  binBaseOf,
  integrationUnitsFor,
  binIdentity,
  campaignBins,
  createDeliverBin,
  declaredBranchFor,
  createIntegrateBin,
  createPlanBin,
  createReviewBin,
  createUnitsBin,
  integrationChecks,
  liveBinOfKind,
  liveUnitKeys,
  unitKeysOfBin,
  pullRequestNumber,
  readDeliveryReport,
  readIntegrationReport,
  readPlanProposal,
  implementingSessions,
  reviewLineage,
  readReviewReport,
  readUnitReports,
  remoteBranchFor,
  roundBaseFor,
  verifyDelivery,
  binsThisPassMayJudge,
  verifyIntegrationReport,
  verifyUnitReport,
  UNKNOWN_WORKER,
} from './remote.ts';
import { parseRemote } from './forge.ts';
import { requestDesignCycle } from '../design/route.ts';
import { pullRequestFor } from './pullRequest.ts';
import { recordObservedSessions } from './sessions.ts';

/** How long a dispatcher may hold a campaign's tick, and how often it renews. */
const TICK_HEARTBEAT_MS = 15_000;

export interface RemoteTickReport {
  campaignId: string;
  /**
   * The project the campaign belongs to.
   *
   * Here because a caller asking "did anything become available for *me*" cannot
   * answer it from a campaign id, and resolving one afterwards would be a second
   * read of a row this already had in its hand.
   */
  projectId: string;
  state: string;
  stage: string;
  notes: string[];
  created: string[];
  ingested: string[];
  progress: boolean;
  tickHeld: boolean;
  /**
   * Confirmed unit reports this pass could not record yet. While there are any,
   * the units stage is not handed out again: the completed report is still the
   * answer, and a second bin would only buy the same work twice.
   */
  awaitingRecord: number;
}

function empty(
  campaignId: string,
  projectId: string,
  state: string,
  stage: string,
  note: string,
): RemoteTickReport {
  return {
    campaignId,
    projectId,
    state,
    stage,
    notes: [note],
    created: [],
    ingested: [],
    progress: false,
    tickHeld: false,
    awaitingRecord: 0,
  };
}

/* ------------------------------------------------------------------------- */
/* Reading what a worker finished                                             */
/* ------------------------------------------------------------------------- */

/**
 * A completed plan bin becomes units, or it becomes nothing.
 *
 * `validatePlan` is run again here even though the bin's contract already ran it.
 * That is not belt-and-braces: the contract evaluated the plan against the change
 * request *as it was when the worker called complete*, and an amendment between
 * then and now would make the installed plan answer a contract nobody approved.
 * Re-validating costs a pure function call and closes that window.
 */
async function ingestPlanBin(
  campaign: FactoryCampaign,
  changeRequest: FactoryChangeRequest,
  bin: Bin,
  report: RemoteTickReport,
): Promise<boolean> {
  const existing = await listUnits(campaign.id);
  if (existing.length > 0) {
    /*
     * Units exist. Either the install finished — the PLAN_INSTALLED row says so,
     * or for a campaign installed before that row existed, a unit has already
     * moved past BLOCKED — or a tick died part-way through `installPlan` and the
     * units sit BLOCKED with their edges and promotion never written. The first
     * is done; the second is finished here, because every step of the install
     * is keyed and converges.
     */
    const installed = await listFactoryEvents(campaign.id, { kinds: [FACTORY_EVENT_KINDS.planInstalled] });
    if (installed.length > 0) return false;
    if (existing.some((unit) => unit.state !== 'BLOCKED')) return false;
  }

  const proposal = await readPlanProposal(bin.id);
  if (proposal === null) {
    report.notes.push(`The plan bin ${bin.id} completed with nothing to install.`);
    return false;
  }
  /*
   * The planner's finding that nothing should change (`readNoChangeFinding`), which
   * the contract accepted. The campaign ends CANCELLED — not COMPLETE, because
   * nothing was delivered — with the finding as its stage detail, so whoever asked
   * (the improvement loop reads it as "Factory ended without delivering: …") gets
   * the answer instead of a plan stage fired until its attempts run out. Nothing is
   * deleted; the bin, its result and this event keep the record.
   */
  const finding = existing.length === 0 ? readNoChangeFinding(proposal) : null;
  if (finding !== null) {
    const detail = `no change warranted (plan ${bin.id}): ${finding}`.slice(0, 1000);
    await patchCampaign(campaign.id, { state: 'CANCELLED', stageDetail: detail, blockerKind: null, blockerDetail: null });
    await recordFactoryEvent({
      campaignId: campaign.id,
      kind: FACTORY_EVENT_KINDS.campaignState,
      evidenceClass: 'DERIVED',
      detail: { binId: bin.id, noChange: true, finding: finding.slice(0, 2000), wasState: campaign.state, nowState: 'CANCELLED' },
    });
    report.ingested.push(`plan:${bin.id}`);
    report.notes.push(detail);
    report.state = 'CANCELLED';
    report.stage = detail;
    return true;
  }
  const validation = validatePlan(proposal, changeRequest);
  if (!validation.ok) {
    // The contract passed it and this did not, which can only mean the contract
    // moved underneath. Said plainly rather than installed anyway.
    report.notes.push(
      `The plan that satisfied bin ${bin.id} no longer validates against the contract: ` +
        validation.errors.join(' '),
    );
    return false;
  }
  let installed: Awaited<ReturnType<typeof installPlan>>;
  try {
    installed = await installPlan(campaign.id, validation.units, { rewrites: validation.rewrites });
  } catch (error) {
    // The same validator refusing over the rows it re-read: said, not thrown out
    // of the tick, which would stop every later pass at this line.
    if (!(error instanceof FactoryError)) throw error;
    report.notes.push(`The plan from bin ${bin.id} was not installed: ${error.message}`);
    const seen = await listFactoryEvents(campaign.id, { kinds: [FACTORY_EVENT_KINDS.planNotInstalled] });
    if (!seen.some((event) => event.detail['binId'] === bin.id)) {
      await recordFactoryEvent({
        campaignId: campaign.id,
        kind: FACTORY_EVENT_KINDS.planNotInstalled,
        evidenceClass: 'DERIVED',
        detail: { binId: bin.id, reason: error.message.slice(0, 2000) },
      });
    }
    return false;
  }
  // `installPlan` already wrote one UNIT_PLANNED per new unit; a second one per
  // unit here was a duplicate in the ledger.
  await promoteReadyUnits(campaign.id);
  await recordFactoryEvent({
    campaignId: campaign.id,
    kind: FACTORY_EVENT_KINDS.planInstalled,
    evidenceClass: 'MEASURED',
    detail: { binId: bin.id, units: validation.units.length, created: installed.created },
  });
  report.ingested.push(`plan:${bin.id}`);
  report.notes.push(`${installed.created} unit(s) installed from the plan.`);
  return true;
}

/**
 * A completed implementation bin becomes integrated units — each one verified
 * against the forge a second time, in the statement that moves the row.
 *
 * The contract already verified to decide the bin. This verifies to decide the
 * *row*, and the difference matters: between the two, a branch could have been
 * force-pushed. Checking again here means the commit Brain records as integrated
 * is one it confirmed at the moment it recorded it.
 */
async function ingestUnitsBin(
  campaign: FactoryCampaign,
  changeRequest: FactoryChangeRequest,
  bin: Bin,
  report: RemoteTickReport,
): Promise<boolean> {
  const repository = parseRemote(changeRequest.repository);
  if (!repository) {
    report.notes.push(`"${changeRequest.repository}" is not a repository this Brain can read.`);
    return false;
  }
  /*
   * Asked of the units first, because it is the cheap question and almost
   * always the final one. A completed units bin is offered to this function on
   * every tick for as long as its campaign is live, and every unit it reported
   * is past READY after the first pass — so reading its results and three
   * identity rows before learning that was five statements per bin per tick
   * for nothing. Production, 2026-11-12: 5,227 `bin_unit_results` reads in 50
   * minutes, the event loop stalled past 20s, and a goal read after a restart
   * went unanswered for 240s.
   */
  const units = await listUnits(campaign.id);
  if (!units.some((unit) => unit.state === 'READY')) return false;
  const { reports, problems } = await readUnitReports(bin.id);
  // Only a clean read is remembered: a report with problems is read again.
  if (problems.length === 0) rememberReportedKeys(bin, reports.keys());
  for (const problem of problems) report.notes.push(problem);
  if (reports.size === 0) return false;
  const who = await binIdentity(bin);

  let moved = 0;
  for (const [key, unitReport] of reports) {
    const unit = units.find((candidate) => candidate.unitKey === key);
    if (!unit) continue;
    /*
     * Only a unit still waiting for a report is acted on.
     *
     * This said `state === 'INTEGRATED'` and nothing else, which left IMPLEMENTED
     * — the state a *successful* acceptance produces — being re-verified on the
     * very next tick. With the expected branch derived from the attempt counter
     * that the acceptance itself had just incremented, the re-verification refused
     * the report it had accepted a second earlier. Both halves are fixed; this one
     * is the idempotency, and it is the same shape as every other step here: a
     * no-op the second time because of what the first one changed.
     */
    if (unit.state !== 'READY') continue;
    // And this bin's report for this unit has not already been acted on. The state
    // alone is not the guard: a refused integration returns a unit to READY.
    if (await alreadyActedOn(campaign.id, unit.id, bin.id)) continue;
    if (unitReport.outcome === 'BLOCKED') {
      report.notes.push(`${key} reported blocked: ${unitReport.blockedReason ?? 'no reason given'}`);
      /*
       * The git proxy refusing this repository is a fact about the surface, not
       * the work: the unit keeps its attempt, the surface's push eligibility is
       * withdrawn by a FAILED reading, and the next units bin routes elsewhere.
       * Recorded against the bin so it is read once however many ticks see it.
       */
      const { isRepositoryAccessRefusal } = await import('../dispatch/deliveryEvidence.ts');
      if (isRepositoryAccessRefusal(unitReport.blockedReason)) {
        const routineId = await creditDelivery(bin, changeRequest.repository, 'FAILED', {
          detail: unitReport.blockedReason,
        });
        await recordFactoryEvent({
          campaignId: campaign.id,
          unitId: unit.id,
          sessionId: who.sessionId,
          workerId: who.workerId,
          kind: FACTORY_EVENT_KINDS.unitDeferred,
          evidenceClass: 'MEASURED',
          detail: {
            unitKey: key,
            binId: bin.id,
            reason: 'REPOSITORY_NOT_IN_SESSION',
            routineId,
            blockedReason: (unitReport.blockedReason ?? '').slice(0, 500),
          },
        });
        report.notes.push(
          `${key}: the surface's session could not push to ${changeRequest.repository}; no attempt charged, ` +
            (routineId ? `Routine ${routineId} no longer takes push work here.` : 'the Routine could not be attributed.'),
        );
        continue;
      }
      await refuseUnit(
        campaign,
        unit,
        'WORKER_ERROR',
        unitReport.blockedReason ?? 'The worker reported it blocked without a reason.',
        report,
        bin.id,
      );
      continue;
    }
    const verdict = await verifyUnitReport(
      repository,
      {
        // The name this bin handed out, not one derived now from a counter the
        // acceptance is about to change.
        branch: declaredBranchFor(bin, key) ?? remoteBranchFor(campaign, unit),
        baseSha: binBaseOf(bin, campaign),
        ownedPaths: unit.ownedPaths,
      },
      unitReport,
    );
    if (!verdict.ok) {
      report.notes.push(`${key} was not confirmed by the forge: ${verdict.problems.join(' ')}`);
      await refuseUnit(
        campaign,
        unit,
        'OUT_OF_SCOPE_MUTATION',
        verdict.problems.join(' '),
        report,
        bin.id,
      );
      continue;
    }
    const accepted = await acceptUnitReport({
      campaign,
      unit,
      report: unitReport,
      files: verdict.files,
      workerId: who.workerId ?? UNKNOWN_WORKER,
      sessionId: who.sessionId,
      binId: bin.id,
    });
    if (!accepted.accepted) {
      /*
       * A report the forge confirmed and Brain could not record.
       *
       * This used to be a note and nothing else: no row, no attempt, and the unit
       * still READY — so the stage below saw a ready unit with no live bin and
       * fired a fresh activation while the completed report was still perfectly
       * acceptable, and nothing anywhere said why. The usual cause is transient
       * (a claim refused because another acceptance briefly holds an overlapping
       * surface), so the first tries cost nothing: the refusal is recorded, the
       * stage is held, and the next tick asks again. A cause that persists is
       * refused through `refuseUnit` after `ACCEPT_RETRIES`, which charges the one
       * attempt that bounds it — ending, if it keeps happening, at
       * `UNIT_EXHAUSTED_ATTEMPTS`, whose answer is `factory regrant-unit`.
       */
      const tries = await acceptanceRefusals(campaign.id, unit.id, bin.id);
      if (tries + 1 >= ACCEPT_RETRIES) {
        await refuseUnit(
          campaign,
          unit,
          'WORKER_ERROR',
          `Brain could not record this confirmed report after ${ACCEPT_RETRIES} tries: ` +
            accepted.reason,
          report,
          bin.id,
        );
        continue;
      }
      await recordFactoryEvent({
        campaignId: campaign.id,
        unitId: unit.id,
        sessionId: who.sessionId,
        workerId: who.workerId,
        kind: FACTORY_EVENT_KINDS.unitRefused,
        evidenceClass: 'MEASURED',
        detail: { stage: 'UNITS', binId: bin.id, unitKey: key, reason: accepted.reason, try: tries + 1 },
      });
      report.notes.push(`${key} could not be recorded yet (try ${tries + 1}): ${accepted.reason}`);
      report.awaitingRecord += 1;
      continue;
    }
    moved += 1;
  }
  if (moved > 0) {
    await creditDelivery(bin, changeRequest.repository, 'PROVEN', { detail: `units bin ${bin.id} confirmed by the forge` });
    await promoteReadyUnits(campaign.id);
    report.ingested.push(`units:${bin.id}`);
    report.notes.push(`${moved} unit(s) confirmed by the forge and integrated.`);
  }
  return moved > 0;
}

/**
 * A completed review bin becomes a review row, its findings, and repair units.
 *
 * Idempotent by the round: a review already recorded for this round is not
 * recorded twice, which is what stops a redelivered tick from inventing a second
 * verdict on one reading.
 */
async function ingestReviewBin(
  campaign: FactoryCampaign,
  changeRequest: FactoryChangeRequest,
  bin: Bin,
  report: RemoteTickReport,
): Promise<boolean> {
  const reviews = await listReviews(campaign.id);
  const round = reviews.length + 1;
  const review = await readReviewReport(bin.id);
  if (!review.ok) {
    report.notes.push(`The review bin ${bin.id} completed without a usable review.`);
    await noteReviewRefused(campaign, bin, 'the bin completed without a usable review');
    return false;
  }
  const already = reviews.some(
    (row) => row.reviewedSha === review.value.reviewedSha && row.verdict === review.value.verdict,
  );
  if (already) {
    rememberRecorded(bin);
    return false;
  }

  /*
   * Is the reviewer independent of the work, and how independent?
   *
   * Refused rather than labelled when it is not: a verdict from a session that
   * wrote the code is the one thing an independent review exists to prevent, so
   * nothing is recorded and the bin's own reasons say why. The tier that *is*
   * recorded is the one the lineage actually supports — this used to be a
   * hard-coded `SESSION_SEPARATED`, which is a claim rather than a reading, and
   * the correction is recorded here rather than quietly applied.
   */
  const reviewer = await binIdentity(bin);
  const lineage = await reviewLineage(campaign.id, reviewer);
  if (!lineage.ok) {
    report.notes.push(lineage.reason ?? 'the reviewer was not independent of the work');
    await noteReviewRefused(campaign, bin, lineage.reason ?? 'the reviewer was not independent of the work');
    return false;
  }

  const recorded = await recordReview({
    campaignId: campaign.id,
    round,
    scope: 'CAMPAIGN',
    reviewerSessionId: reviewer.sessionId,
    reviewedSha: review.value.reviewedSha,
    verdict: review.value.verdict === 'BLOCKED' ? 'BLOCKED' : review.value.verdict,
    independence: lineage.independence,
    summary: review.value.summary,
    findings: review.value.findings.map((finding) => ({
      key: finding.key,
      severity: finding.severity,
      category: finding.category,
      statement: finding.statement,
      evidence: finding.evidence,
      acceptanceConditionId: finding.acceptanceConditionId,
    })),
  });
  await recordFactoryEvent({
    campaignId: campaign.id,
    sessionId: reviewer.sessionId,
    workerId: reviewer.workerId,
    kind: FACTORY_EVENT_KINDS.reviewCompleted,
    evidenceClass: 'MEASURED',
    detail: {
      round,
      verdict: recorded.review.verdict,
      findings: recorded.findings.length,
      reviewedSha: review.value.reviewedSha,
    },
  });
  await patchCampaign(campaign.id, { reviewRounds: round });

  const repairs = await queueRepairs(campaign, changeRequest, { gatingOnly: round > 1 });
  for (const queued of repairs.queued) {
    await recordFactoryEvent({
      campaignId: campaign.id,
      kind: FACTORY_EVENT_KINDS.repairQueued,
      evidenceClass: 'DERIVED',
      detail: queued as unknown as Record<string, unknown>,
    });
  }
  if (repairs.queued.length > 0) await promoteReadyUnits(campaign.id);
  report.ingested.push(`review:${bin.id}`);
  rememberRecorded(bin);
  report.notes.push(
    `round ${round}: ${recorded.review.verdict}, ${recorded.findings.length} finding(s), ` +
      `${repairs.queued.length} repair(s) queued`,
  );
  return true;
}

/**
 * A unit whose report Brain would not believe.
 *
 * Two things happen and both matter. The unit goes back to READY with the reason
 * recorded — or to FAILED when the attempt it is charged was its last, decided
 * from the charged count in the same statement — and it is charged an attempt. The charge is what makes the next round
 * different work rather than the same work: the branch name carries the attempt,
 * so a re-implementation gets a clean branch instead of pushing on top of commits
 * Brain has already refused.
 *
 * Without it a refusal would cost nothing and the loop would offer the identical
 * unit on the identical branch forever, which is a stuck campaign wearing the
 * costume of a busy one.
 */
async function refuseUnit(
  campaign: FactoryCampaign,
  unit: { id: string; unitKey: string; attempt: number },
  category: 'OUT_OF_SCOPE_MUTATION' | 'VERIFICATION_FAILED' | 'WORKER_ERROR' | 'INTEGRATION_CONFLICT',
  detail: string,
  report: RemoteTickReport,
  binId: string,
): Promise<void> {
  // Charged and judged in one statement, from the charged count: see
  // `chargeAndReopenUnit` for what the old two-call order cost.
  const outcome = await chargeAndReopenUnit(unit.id, category, detail);
  await recordFactoryEvent({
    campaignId: campaign.id,
    unitId: unit.id,
    kind: FACTORY_EVENT_KINDS.unitFailed,
    evidenceClass: 'MEASURED',
    // The bin is part of the record because it is what makes the refusal
    // idempotent: one bin's report is refused once, however many ticks read it.
    detail: { unitKey: unit.unitKey, category, binId, detail: detail.slice(0, 500) },
  });
  report.notes.push(
    outcome === 'FAILED'
      ? `${unit.unitKey} has used its attempts: ${category}.`
      : `${unit.unitKey} goes back for another attempt: ${category}.`,
  );
}

/** How many times a confirmed units report may fail to record before it costs an attempt. */
const ACCEPT_RETRIES = 5;

/** The uncharged recording refusals already written for this bin's report on this unit. */
async function acceptanceRefusals(campaignId: string, unitId: string, binId: string): Promise<number> {
  const events = await listFactoryEvents(campaignId, {
    kinds: [FACTORY_EVENT_KINDS.unitRefused],
    limit: 5000,
  });
  return events.filter((event) => {
    if (event.unitId !== unitId) return false;
    const detail = (event.detail ?? {}) as { binId?: unknown; stage?: unknown };
    return detail.binId === binId && detail.stage === 'UNITS';
  }).length;
}

/**
 * Has this bin's report for this unit already been acted on, either way?
 *
 * Read from the ledger, because neither outcome is idempotent by its own effect.
 *
 * A refusal puts the unit back to `READY`, which is exactly the state the next
 * tick offers the same completed bin for again. In production that charged three
 * attempts in one pass and retired the unit `FAILED` before any worker had a
 * second go — and the second and third refusals were for the branch *name*, which
 * the attempt counter had just changed underneath them.
 *
 * **An acceptance is not idempotent by its effect either, and believing it was is
 * the same mistake one move later.** It leaves the unit `IMPLEMENTED`, so the
 * state guard holds while nothing else returns it to `READY` — and a refused
 * integration does precisely that. Then this bin's old report is read again and
 * accepts the unit straight back to the commit the integration just refused, on
 * the next tick, for ever: refuse, re-accept, integrate, refuse. So the question
 * is asked of the bin, which cannot change, rather than of a state two other
 * transitions can write.
 */
async function alreadyActedOn(
  campaignId: string,
  unitId: string,
  binId: string,
): Promise<boolean> {
  const events = await listFactoryEvents(campaignId, {
    kinds: [FACTORY_EVENT_KINDS.unitFailed, FACTORY_EVENT_KINDS.unitImplemented, FACTORY_EVENT_KINDS.unitDeferred],
    limit: 500,
  });
  return events.some((event) => {
    if (event.unitId !== unitId) return false;
    const detail = (event.detail ?? {}) as { binId?: unknown };
    return detail.binId === binId;
  });
}

/**
 * Record what a real bin established about its surface's delivery: PROVEN when
 * the forge confirmed its push, FAILED when the git proxy refused the
 * repository. Never allowed to stop an ingest — the reading is a routing input,
 * and the work's own rows are already correct without it.
 */
async function creditDelivery(
  bin: Bin,
  repository: string,
  state: 'PROVEN' | 'FAILED',
  extra: { branch?: string | null; headSha?: string | null; pullRequest?: number | null; detail?: string | null } = {},
): Promise<string | null> {
  try {
    const { recordDeliveryEvidence } = await import('../dispatch/deliveryEvidence.ts');
    return await recordDeliveryEvidence({
      sessionRef: bin.leaseSessionRef,
      repository,
      evidenceKey: bin.id,
      state,
      ...extra,
    });
  } catch (error) {
    console.warn('[factory] delivery evidence not recorded:', (error as Error).message);
    return null;
  }
}

/**
 * A completed integration bin moves the campaign's branch, or it moves nothing.
 *
 * The verification is run again here for the same reason the plan is re-validated:
 * the contract judged the bin, and this judges the *rows*. Between the two a
 * branch could have been force-pushed, so the commit Brain records as the
 * campaign's head is one it confirmed at the moment it recorded it.
 *
 * A BLOCKED integration is an outcome rather than an error. The units that were
 * waiting to be integrated go back for another attempt carrying the reason — a
 * conflict, or a command that failed on the merged tree — because the thing that
 * needs to change is the work, not the merge.
 */
/**
 * Why a completed bin's report could not be turned into rows.
 *
 * A closed set, because the discriminator is the whole of it: each member is a
 * different thing going wrong with a different remedy, and before this each was
 * one silent `return false` — so the ledger said the same thing about all of
 * them, which is nothing. A campaign whose repository this Brain cannot parse
 * needs a person; a worker that completed without a usable report needs the bin
 * re-run; a forge that would not confirm needs either a push or a look at what
 * the worker actually did; an acceptance that confirmed and moved nothing is
 * either a report that merged nothing or units something else had already
 * moved; and a worker that reported a blocker did not fail at any of those. A
 * reader who cannot tell them apart has no first step.
 *
 * **One set, two seams.** It began as the integrate ingest's and the delivery
 * ingest turned out to have the same shape, so both draw from it and
 * `NOT_INGESTED_KIND` decides which kind the row carries. Two unions would
 * have duplicated the three conditions that are genuinely the same condition,
 * and the pair that would then drift is the pair nobody re-reads. Not every
 * member is reachable from both: `NO_UNIT_MOVED` is the integrate ingest's,
 * and `WORKER_REPORTED_BLOCKED` is delivery's today.
 *
 * A `Record` over this union is what keeps the set honest: `INGEST_REFUSAL_NOTES`
 * below must answer every member, so another condition added at either seam is
 * a compile error until somebody says what it means.
 */
export const INGEST_REFUSALS = {
  /** `factory_change_requests.repository` is not a remote this Brain can read. */
  repositoryUnreadable: 'REPOSITORY_UNREADABLE',
  /** The bin reached COMPLETE and its result is not a readable integration report. */
  reportUnusable: 'REPORT_UNUSABLE',
  /** The forge did not confirm the branch, the containment or the declared paths. */
  forgeDidNotConfirm: 'FORGE_DID_NOT_CONFIRM',
  /** The forge confirmed it and no unit changed state, so nothing was recorded. */
  noUnitMoved: 'NO_UNIT_MOVED',
  /**
   * The worker reported a blocker rather than a result.
   *
   * Not a refusal by Brain, and named separately for exactly that reason: *the
   * worker could not do it* and *the forge would not confirm what it said* send
   * a reader to two different places, and a ledger that called them one thing
   * would send them to the wrong one half the time.
   */
  workerReportedBlocked: 'WORKER_REPORTED_BLOCKED',
} as const;

export type IngestRefusal = (typeof INGEST_REFUSALS)[keyof typeof INGEST_REFUSALS];

/** What each refusal means to somebody reading the ledger, in one sentence. */
export const INGEST_REFUSAL_NOTES: Record<IngestRefusal, string> = {
  REPOSITORY_UNREADABLE:
    "This campaign's repository is not one Brain can address, so nothing here could have been " +
    'read. A person has to correct the change request.',
  REPORT_UNUSABLE:
    'The bin completed and what it submitted is not an integration report Brain can read. ' +
    'Nothing was judged; the stage is offered again.',
  FORGE_DID_NOT_CONFIRM:
    'The repository did not confirm what the report claimed. Nothing was recorded and the stage ' +
    'is offered again, so a transient answer resolves itself and a standing one needs a look.',
  NO_UNIT_MOVED:
    'The forge confirmed the integration and not one unit changed state, so something moved them ' +
    'between this pass reading them as implemented and writing. `carried` names which.',
  WORKER_REPORTED_BLOCKED:
    'The bin completed and the worker reported a blocker rather than a result. The reason is its ' +
    'own, in `blockedReason`; nothing was recorded here and the stage is offered again.',
};

/**
 * Record, once, that a completed integration bin was read and refused.
 *
 * Three properties, and every one of them is load-bearing.
 *
 * **It changes nothing about what the ingest does.** Every caller still returns
 * `false`, so the bin stays un-ingested, the stage is not advanced, and the next
 * tick tries again — which is the right behaviour for the transient half of
 * these, since a forge that did not answer will answer later, and is what the
 * stage's own ceiling bounds for the standing half. A row that made the ingest
 * *succeed* would advance a stage over work that never landed.
 *
 * **It is deliberately its own kind, read by neither of the two queries that
 * would change behaviour.** `integrationAlreadyIngested` would stop the retry, so
 * one forge outage would turn a completed report into one nothing ever reads
 * again; `surfaceBlockedIntegrations` counts towards the stage ceiling, so a
 * forge outage would retire a stage for a condition that was never about the
 * work. §23's sentence at a new row: a refusal is not misconduct.
 *
 * **It is written at most once per (bin, reason), and the bound is the closed set
 * above.** The comment on `integrationAlreadyIngested` records what the
 * alternative already cost once: a completed bin is re-read on *every* tick, so a
 * row per pass is a fresh refusal every twenty seconds for as long as the
 * campaign lives, and a ledger that grows like that is one nobody reads. By the
 * reason rather than by the bin, because a bin can genuinely hit two of these in
 * turn — a forge that recovers and then finds the units already moved — and both
 * are facts worth having.
 *
 * What that costs is stated rather than hidden. A *second* refusal of the same
 * reason for the same bin, with different problems, is not recorded: the row
 * carries the first, which is the one that says when this started, and the tick
 * report carries the current text on every pass. Fingerprinting the problems
 * instead was the alternative and is worse — a forge reason carrying anything
 * that varies between calls would write a row every twenty seconds, which is the
 * defect this bound exists to prevent, arriving through its own key.
 */
/**
 * Which stage could not turn a completed bin into rows.
 *
 * Its own kind per stage rather than one kind with a field, because the two are
 * asked about separately: *why did this campaign not integrate* and *why does it
 * have no pull request* are different questions with different remedies, and a
 * reader narrowing by kind should not have to know to filter again.
 */
const NOT_INGESTED_KIND: Record<'INTEGRATE' | 'DELIVER', string> = {
  INTEGRATE: FACTORY_EVENT_KINDS.integrationNotIngested,
  DELIVER: FACTORY_EVENT_KINDS.deliveryNotIngested,
};

/**
 * A completed review bin whose report Brain refused, recorded once per bin.
 *
 * A COMPLETE bin is neither live nor FAILED, so without this the review stage
 * handed out a new bin on every tick for a refusal that would recur — each one
 * a real activation — and wrote one more `UNIT_REFUSED` row per old bin per
 * tick. Recorded once, it is also what `stalledStage` counts as a spent bin,
 * so the stage blocks at its ceiling with the reason instead of looping.
 */
async function noteReviewRefused(campaign: FactoryCampaign, bin: Bin, reason: string): Promise<void> {
  const spent = await refusedReviewBins(campaign.id);
  if (spent.has(bin.id)) return;
  const who = await binIdentity(bin);
  await recordFactoryEvent({
    campaignId: campaign.id,
    sessionId: who.sessionId,
    workerId: who.workerId,
    kind: FACTORY_EVENT_KINDS.unitRefused,
    evidenceClass: 'MEASURED',
    detail: { stage: 'REVIEW', binId: bin.id, reason },
  });
}

/** The review bins whose completed report Brain refused. */
async function refusedReviewBins(campaignId: string): Promise<Set<string>> {
  const events = await listFactoryEvents(campaignId, { kinds: [FACTORY_EVENT_KINDS.unitRefused], limit: 2000 });
  const out = new Set<string>();
  for (const event of events) {
    const seen = (event.detail ?? {}) as { stage?: unknown; binId?: unknown };
    if (seen.stage === 'REVIEW' && typeof seen.binId === 'string') out.add(seen.binId);
  }
  return out;
}

async function noteIngestRefused(
  campaign: FactoryCampaign,
  bin: Bin,
  stage: 'INTEGRATE' | 'DELIVER',
  reason: IngestRefusal,
  detail: Record<string, unknown>,
): Promise<void> {
  const kind = NOT_INGESTED_KIND[stage];
  const events = await listFactoryEvents(campaign.id, { kinds: [kind], limit: 200 });
  const already = events.some((event) => {
    const seen = (event.detail ?? {}) as { binId?: unknown; reason?: unknown };
    return seen.binId === bin.id && seen.reason === reason;
  });
  if (already) return;
  const who = await binIdentity(bin);
  await recordFactoryEvent({
    campaignId: campaign.id,
    sessionId: who.sessionId,
    workerId: who.workerId,
    kind,
    evidenceClass: 'MEASURED',
    // Spread first, so nothing a caller passes can overwrite the two fields the
    // idempotency above is keyed on.
    detail: { ...detail, reason, binId: bin.id, means: INGEST_REFUSAL_NOTES[reason] },
  });
}

/**
 * The stage a campaign stopped at because its integration failed the same way
 * twice on an unchanged scope (FAC-2). A constant, so the per-tick gate can tell
 * this stop from the review path's scope stop, which shares the blocker kind.
 */
const INTEGRATION_REPEAT_STAGE = 'integration failed twice, identically, on an unchanged scope';

/**
 * Whether this work-rejection repeats the previous one with nothing changed.
 *
 * Production, fcp_f359799f4b4748cd9641: integration failed in
 * `tests/goalOwnership.test.ts`, a pre-existing test no unit owned and no
 * acceptance named, and every unit went back with the same scope to fail the
 * same way until its attempts were gone. No static check could have predicted
 * which existing test a change breaks — that claim in the inventory was
 * disproved — but the *second* identical failure is a fact on the ledger, and a
 * third attempt against it can only fail again.
 *
 * Identical is read from rows the ingest wrote, never from the worker's prose:
 * the previous work-rejection (not a surface block) had no conflicts, the same
 * failed commands and the same units, and no contract amendment or stage
 * re-authorization has been recorded since. Anything else — a different
 * command failing, a unit added, a scope widened — is new information and is
 * charged the ordinary way.
 */
async function identicalWorkRejection(
  campaign: FactoryCampaign,
  changeRequestId: string,
  failedCommands: readonly string[],
  unitKeys: readonly string[],
): Promise<{ at: string; binId: string | null } | null> {
  const events = await listFactoryEvents(campaign.id, {
    kinds: [FACTORY_EVENT_KINDS.integrationRejected, FACTORY_EVENT_KINDS.stageReauthorized],
    limit: 5000,
  });
  let previous: (typeof events)[number] | null = null;
  for (const event of events) {
    if (event.kind === FACTORY_EVENT_KINDS.stageReauthorized) {
      previous = null;
      continue;
    }
    const detail = (event.detail ?? {}) as { surface?: unknown };
    if (detail.surface === true) continue;
    previous = event;
  }
  if (!previous) return null;
  const detail = (previous.detail ?? {}) as {
    conflicts?: unknown;
    failedCommands?: unknown;
    units?: unknown;
    binId?: unknown;
  };
  const same = (a: unknown, b: readonly string[]): boolean =>
    Array.isArray(a) &&
    a.length === b.length &&
    [...a].map(String).sort().every((value, at) => value === [...b].sort()[at]);
  if (!Array.isArray(detail.conflicts) || detail.conflicts.length > 0) return null;
  if (!same(detail.failedCommands, failedCommands) || failedCommands.length === 0) return null;
  if (!same(detail.units, unitKeys)) return null;
  const amended = (await listAmendments(changeRequestId)).some((one) => one.createdAt > previous!.at);
  if (amended) return null;
  return { at: previous.at, binId: typeof detail.binId === 'string' ? detail.binId : null };
}

/**
 * Has a person answered an integration-repeat stop since it was recorded?
 *
 * An amendment to the contract (the scope widened to the failing file) or a
 * stage re-authorization (another attempt is wanted on purpose), recorded after
 * the newest integration rejection. Read per tick, so the stop lifts on the
 * pass after the answer and on no other.
 */
async function integrationRepeatAnswered(
  campaign: FactoryCampaign,
  changeRequestId: string,
): Promise<boolean> {
  const rejections = await listFactoryEvents(campaign.id, {
    kinds: [FACTORY_EVENT_KINDS.integrationRejected],
    limit: 5000,
  });
  const since = rejections.at(-1)?.at;
  if (!since) return true;
  if ((await listAmendments(changeRequestId)).some((one) => one.createdAt > since)) return true;
  const reauthorized = await lastReauthorization(campaign.id);
  return reauthorized !== null && reauthorized > since;
}

async function ingestIntegrateBin(
  campaign: FactoryCampaign,
  changeRequest: FactoryChangeRequest,
  bin: Bin,
  report: RemoteTickReport,
): Promise<boolean> {
  const repository = parseRemote(changeRequest.repository);
  if (!repository) {
    report.notes.push(`"${changeRequest.repository}" is not a repository this Brain can read.`);
    await noteIngestRefused(campaign, bin, 'INTEGRATE', INGEST_REFUSALS.repositoryUnreadable, {
      repository: changeRequest.repository,
    });
    return false;
  }
  // The units before the report: nothing implemented means nothing to ingest,
  // and the report is the large read (see `ingestUnitsBin`).
  const units = await listUnits(campaign.id);
  const implemented = units.filter((unit) => unit.state === 'IMPLEMENTED' && unit.headSha !== null);
  if (implemented.length === 0) return false;
  const parsed = await readIntegrationReport(bin.id);
  if (!parsed.ok) {
    report.notes.push(`The integration bin ${bin.id} completed without a usable report.`);
    await noteIngestRefused(campaign, bin, 'INTEGRATE', INGEST_REFUSALS.reportUnusable, {
      errors: parsed.errors.slice(0, 10).map((error) => error.slice(0, 500)),
    });
    return false;
  }
  /*
   * Already ingested, asked two ways, and the second one is not redundant.
   *
   * A confirmed integration moves its units to INTEGRATED, so `implemented` is
   * empty on the next pass and the bin is skipped by its own effect. A *surface*
   * blocker deliberately changes nothing — that is the point of it — so by that
   * test the same completed bin is ingested again on every tick, recording a fresh
   * refusal each time: the ledger fills with rejections nothing new happened to
   * produce, and the ceiling counted from them trips immediately. So the question
   * is also asked of the bin, which cannot change. Same correction as the unit
   * ingest, at the stage above it.
   */
  if (await integrationAlreadyIngested(campaign.id, bin.id)) {
    rememberRecorded(bin);
    return false;
  }
  // Read only once the bin has something to ingest; see `ingestUnitsBin`.
  const who = await binIdentity(bin);

  if (parsed.value.outcome === 'BLOCKED') {
    const failed = parsed.value.commands.filter((command) => command.exitCode !== 0);
    const why =
      parsed.value.blockedReason ??
      (failed.length > 0
        ? `\`${failed[0]?.command}\` exited ${failed[0]?.exitCode} on the merged tree.`
        : 'The integration was reported blocked.');
    /*
     * Which of the two things went wrong, derived from the rows rather than read
     * out of the sentence about it.
     *
     * A conflict, or a command that exited non-zero on the merged tree, is a fact
     * about the *work*: the branches disagree, or the contract rejects the tree
     * they make, and the thing that has to change is the code. Sending the units
     * back is right, and costing them an attempt is right.
     *
     * A blocker with neither is a fact about the *surface*. The integrator never
     * got as far as judging anything — no credential for the remote, a host that
     * refused it, a checkout it could not make — so nothing examined the work and
     * there is nothing for the work to answer. Refusing the units there charges
     * two forge-confirmed commits for a condition that was never about them,
     * which is §23's correction one altitude down: a refusal is not misconduct.
     * The units stay IMPLEMENTED, the stage becomes available again, and a
     * surface that *can* push may take it.
     *
     * Derived, never declared: a worker saying "this is a surface problem" would
     * be model prose deciding state, and a worker that wanted to avoid the cost
     * of a failed verification could say it. The conflict list and the exit codes
     * are things it reported about what it ran, and Brain reads them.
     */
    const aboutTheWork = parsed.value.conflicts.length > 0 || failed.length > 0;
    const repeat =
      aboutTheWork && parsed.value.conflicts.length === 0
        ? await identicalWorkRejection(
            campaign,
            changeRequest.id,
            failed.map((command) => command.command),
            implemented.map((unit) => unit.unitKey),
          )
        : null;
    if (repeat) {
      /*
       * The same failure, on the same scope, a second time. Another attempt
       * cannot pass, so none is spent: the units go back uncharged, the
       * campaign stops naming what failed and the two answers that exist, and
       * the gate in the tick keeps it stopped until one of them is recorded.
       */
      for (const unit of implemented) {
        if (await alreadyActedOn(campaign.id, unit.id, bin.id)) continue;
        const detail =
          `${why} This is the same failure, on the same scope, as the integration rejected at ` +
          `${repeat.at}; this attempt is not charged.`;
        /*
         * The attempt this integration consumed was spent against a scope the
         * ledger now shows cannot pass, so it is given back before the unit is
         * reopened — otherwise a three-attempt unit, whose acceptance already
         * charged its third, would retire here and the answer a person gives
         * (widen the scope) would have no attempt left to use. Bounded: the
         * campaign stays stopped until a person answers, and a failure after an
         * amendment is no longer identical, so it is charged the ordinary way.
         */
        await refundAttempt(unit.id, unit.attempt);
        await reopenUnit(unit.id, 'VERIFICATION_FAILED', detail);
        await recordFactoryEvent({
          campaignId: campaign.id,
          unitId: unit.id,
          kind: FACTORY_EVENT_KINDS.unitFailed,
          evidenceClass: 'MEASURED',
          detail: {
            unitKey: unit.unitKey,
            category: 'VERIFICATION_FAILED',
            binId: bin.id,
            charged: false,
            repeatOf: repeat.binId,
            detail: detail.slice(0, 500),
          },
        });
      }
    } else if (aboutTheWork) {
      for (const unit of implemented) {
        if (await alreadyActedOn(campaign.id, unit.id, bin.id)) continue;
        await refuseUnit(
          campaign,
          unit,
          parsed.value.conflicts.length > 0 ? 'INTEGRATION_CONFLICT' : 'VERIFICATION_FAILED',
          why,
          report,
          bin.id,
        );
      }
    }
    await recordFactoryEvent({
      campaignId: campaign.id,
      sessionId: who.sessionId,
      workerId: who.workerId,
      kind: FACTORY_EVENT_KINDS.integrationRejected,
      evidenceClass: 'MEASURED',
      detail: {
        reason: why.slice(0, 500),
        // The discriminator, on the row, so the ceiling below counts the same
        // fact this ingest decided on rather than re-deriving it from prose.
        surface: !aboutTheWork,
        binId: bin.id,
        conflicts: parsed.value.conflicts,
        failedCommands: failed.map((command) => command.command),
        units: implemented.map((unit) => unit.unitKey),
        ...(repeat ? { repeatOf: repeat.binId, repeatAt: repeat.at } : {}),
      },
    });
    if (repeat) {
      const detail =
        `Integration failed the same way twice on an unchanged scope: ${why} ` +
        `Units ${implemented.map((unit) => unit.unitKey).join(', ')} own none of what failed, so ` +
        'another attempt with the same scope can only fail again. Either amend mutation_scope to ' +
        'cover the failing file (the next tick re-implements against it), or re-authorize the ' +
        'stage if another attempt is wanted as it is. No attempt was spent on this one.';
      await patchCampaign(campaign.id, {
        state: 'BLOCKED',
        blockerKind: 'SCOPE_AMENDMENT_REQUIRED',
        blockerDetail: detail,
        stageDetail: INTEGRATION_REPEAT_STAGE,
      });
      report.ingested.push(`integrate:${bin.id}`);
      report.notes.push(detail);
      report.state = 'BLOCKED';
      report.stage = INTEGRATION_REPEAT_STAGE;
      return true;
    }
    if (!aboutTheWork) {
      const { isRepositoryAccessRefusal } = await import('../dispatch/deliveryEvidence.ts');
      if (isRepositoryAccessRefusal(why)) await creditDelivery(bin, changeRequest.repository, 'FAILED', { detail: why });
    }
    report.ingested.push(`integrate:${bin.id}`);
    report.notes.push(
      aboutTheWork
        ? `the integration did not land: ${why}`
        : `the integration did not land and the work was never judged: ${why} ` +
            'The units keep their commits and the stage is offered again.',
    );
    return true;
  }

  const base = binBaseOf(bin, campaign);
  const verdict = await verifyIntegrationReport(
    repository,
    {
      integrationBranch: campaign.integrationBranch,
      baseSha: base,
      units: integrationUnitsFor(
        bin,
        implemented.map((unit) => ({
          unitKey: unit.unitKey,
          headSha: unit.headSha as string,
          ownedPaths: unit.ownedPaths,
        })),
      ),
    },
    parsed.value,
  );
  if (!verdict.ok) {
    report.notes.push(`the integration was not confirmed by the forge: ${verdict.problems.join(' ')}`);
    await noteIngestRefused(campaign, bin, 'INTEGRATE', INGEST_REFUSALS.forgeDidNotConfirm, {
      problems: verdict.problems.slice(0, 10).map((problem) => problem.slice(0, 500)),
      integrationBranch: parsed.value.integrationBranch,
      reportedHeadSha: parsed.value.headSha,
      baseSha: base,
      units: implemented.map((unit) => unit.unitKey),
      carried: verdict.carried,
    });
    return false;
  }

  const accepted = await acceptIntegration({
    campaign,
    units: implemented,
    report: parsed.value,
    verdict,
    baseSha: base,
    workerId: who.workerId ?? UNKNOWN_WORKER,
    sessionId: who.sessionId,
    binId: bin.id,
  });
  if (accepted.integrated.length === 0) {
    report.notes.push('the integration was confirmed but no unit moved; nothing recorded.');
    await noteIngestRefused(campaign, bin, 'INTEGRATE', INGEST_REFUSALS.noUnitMoved, {
      reportedHeadSha: parsed.value.headSha,
      /*
       * Which units the forge agreed were carried, which is what makes this row
       * worth having rather than a bare "nothing happened".
       *
       * It is never empty when this fires, and that is provable rather than
       * assumed: the parser refuses an `IMPLEMENTED` report that merged nothing,
       * and `verdict.ok` means every merge it *did* name cleared the forge — so
       * `carried` holds all of them. `markIntegrated` is guarded on the unit
       * still being `IMPLEMENTED`, and this pass filtered on exactly that a few
       * lines above, so reaching here means something moved these units in
       * between. That is the one fact this row exists to carry, and without it
       * the condition is invisible.
       */
      carried: verdict.carried,
      units: implemented.map((unit) => unit.unitKey),
    });
    return false;
  }

  /*
   * And what the repository's own continuous integration says about the commit.
   *
   * Recorded rather than judged. A worker reported the exit codes it saw and that
   * is kept; this is the same question answered by something that did not take
   * part, which is the strongest form of it available without a checkout. Its
   * absence is recorded as absence — `UNKNOWN` — because a project with no CI has
   * not told Brain that anything passed.
   */
  const checks = await integrationChecks(repository, parsed.value.headSha);
  await recordFactoryEvent({
    campaignId: campaign.id,
    kind: FACTORY_EVENT_KINDS.verificationRan,
    evidenceClass: checks === null || checks.none ? 'UNKNOWN' : 'MEASURED',
    detail: {
      sha: parsed.value.headSha,
      source: 'forge-checks',
      present: checks !== null && !checks.none,
      pending: checks?.pending ?? false,
      failed: (checks?.failed ?? []).map((check) => check.name),
      workerReported: parsed.value.commands,
    },
  });

  await promoteReadyUnits(campaign.id);

  /*
   * Does this change reach the interface, and which screens?
   *
   * Asked here because this is the moment a change is *confirmed by the forge* —
   * the unit's declared paths are known, the objective is known, and the commit
   * is known. Asking earlier would be asking about work that had not landed;
   * asking later would mean nothing asked at all.
   *
   * It opens a cycle and does not run one. A render needs a browser and this
   * machine has none, so the cycle waits for something that does — which is a
   * state with an answering transition (`npm run design resume`, or the visual
   * harness) rather than a park. A change with no UI consequence produces no
   * cycle and a recorded reason, which is most changes and has to stay cheap.
   *
   * Its own `try`, and a failure is a note rather than a refusal: a design
   * classification that threw must not undo an integration the forge has already
   * confirmed.
   */
  try {
    /*
     * The paths the integrated units declared they own, not a diff.
     *
     * §27 makes a unit's mutation scope a boundary the integration already
     * verified the diff stayed inside, so it is both authoritative and free —
     * and reading the diff again here would be a second account of the same
     * fact, which is the two-readers-disagree shape this repository keeps
     * correcting.
     */
    const byKey = new Map(implemented.map((unit) => [unit.unitKey, unit]));
    const paths = [
      ...new Set(
        accepted.integrated.flatMap((key) => byKey.get(key)?.ownedPaths ?? []),
      ),
    ];
    const routed = await requestDesignCycle({
      triggerKind: 'UI_IMPACT',
      triggerRef: campaign.id,
      changedPaths: paths,
      description: `${changeRequest.objective} ${changeRequest.expectedOutcome}`,
      revision: parsed.value.headSha,
    });
    report.notes.push(
      routed.cycle
        ? `design cycle ${routed.cycle.id} opened for ${routed.impact.surfaces.length} surface(s)`
        : `no design cycle: ${routed.because}`,
    );
  } catch (error) {
    report.notes.push(
      `the UI-impact classification could not run: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  await creditDelivery(bin, changeRequest.repository, 'PROVEN', {
    branch: parsed.value.integrationBranch,
    headSha: parsed.value.headSha,
  });
  report.ingested.push(`integrate:${bin.id}`);
  report.notes.push(
    `${accepted.integrated.length} unit(s) integrated at ${parsed.value.headSha.slice(0, 12)}` +
      (checks && checks.failed.length > 0
        ? `; the repository's own checks report ${checks.failed.length} failure(s)`
        : ''),
  );
  return true;
}

/**
 * A completed delivery bin becomes the campaign's pull request pointer.
 *
 * Read back from the forge before anything is written, so `prRef` and `prUrl`
 * name a request that exists and points at the commit this campaign integrated.
 * Idempotent because the pointer is the evidence: a campaign that already names
 * this request at this head has nothing to record.
 */
async function ingestDeliverBin(
  campaign: FactoryCampaign,
  changeRequest: FactoryChangeRequest,
  bin: Bin,
  report: RemoteTickReport,
): Promise<boolean> {
  /*
   * The same four refusals the integrate ingest has, at the stage whose output
   * is the artifact a person acts on — and the first of them had no record of
   * any kind. The other three were `report.notes`, which lives exactly as long
   * as the process: a campaign with no pull request and no ledger row saying
   * why is the condition §27 already paid to learn once, one stage along.
   *
   * Every caller still returns `false`, so the bin stays un-ingested and the
   * next tick tries again. Nothing reads `DELIVERY_NOT_INGESTED` to decide
   * anything, for the reason its sibling is not read either: a forge outage
   * must not become a delivery nothing ever re-reads.
   */
  const repository = parseRemote(changeRequest.repository);
  if (!repository) {
    report.notes.push(
      `The delivery bin ${bin.id} cannot be read: ${changeRequest.repository} is not a remote ` +
        'this Brain can address.',
    );
    await noteIngestRefused(campaign, bin, 'DELIVER', INGEST_REFUSALS.repositoryUnreadable, {
      repository: changeRequest.repository,
    });
    return false;
  }
  const parsed = await readDeliveryReport(bin.id);
  if (!parsed.ok) {
    report.notes.push(`The delivery bin ${bin.id} completed without a usable report.`);
    await noteIngestRefused(campaign, bin, 'DELIVER', INGEST_REFUSALS.reportUnusable, {
      problems: parsed.errors,
    });
    return false;
  }
  if (parsed.value.outcome === 'BLOCKED') {
    report.notes.push(`the pull request was not delivered: ${parsed.value.blockedReason}`);
    const { isRepositoryAccessRefusal } = await import('../dispatch/deliveryEvidence.ts');
    if (isRepositoryAccessRefusal(parsed.value.blockedReason)) {
      await creditDelivery(bin, changeRequest.repository, 'FAILED', { detail: parsed.value.blockedReason });
    }
    await noteIngestRefused(campaign, bin, 'DELIVER', INGEST_REFUSALS.workerReportedBlocked, {
      blockedReason: parsed.value.blockedReason,
    });
    return false;
  }
  const head = campaign.integrationSha ?? campaign.baseSha;
  const verdict = await verifyDelivery(
    repository,
    { headSha: head, baseBranch: changeRequest.baseBranch, pullRequest: pullRequestNumber(campaign) },
    parsed.value,
  );
  if (!verdict.ok) {
    report.notes.push(`the pull request was not confirmed: ${verdict.problems.join(' ')}`);
    await noteIngestRefused(campaign, bin, 'DELIVER', INGEST_REFUSALS.forgeDidNotConfirm, {
      problems: verdict.problems,
      headSha: head,
      pullRequest: pullRequestNumber(campaign),
    });
    return false;
  }
  if (pullRequestNumber(campaign) === verdict.number && campaign.prUrl === verdict.url) {
    return false;
  }
  await patchCampaign(campaign.id, {
    prRef: verdict.number === null ? null : `#${verdict.number}`,
    prUrl: verdict.url,
  });
  const deliverer = await binIdentity(bin);
  await recordFactoryEvent({
    campaignId: campaign.id,
    sessionId: deliverer.sessionId,
    workerId: deliverer.workerId,
    kind: FACTORY_EVENT_KINDS.prDelivered,
    evidenceClass: 'MEASURED',
    detail: {
      binId: bin.id,
      pullRequest: verdict.number,
      action: parsed.value.action,
      headSha: verdict.headSha,
      verifiedBy: 'forge',
    },
  });
  await creditDelivery(bin, changeRequest.repository, 'PROVEN', {
    headSha: verdict.headSha,
    pullRequest: verdict.number,
  });
  report.ingested.push(`deliver:${bin.id}`);
  report.notes.push(`pull request #${verdict.number} carries ${head.slice(0, 12)}`);
  return true;
}

/**
 * How many times one stage may be handed out before it is a person's problem.
 *
 * Not a retry count on a bin — a bin has its own `maxAttempts` and the dispatcher
 * already respects it. This is the count of *bins*, which is what the loop would
 * otherwise create without limit: `liveBinOfKind` deliberately ignores a FAILED
 * bin, so a stage that fails its way to exhaustion would be handed out again on
 * the very next tick, forever, and a campaign spinning is harder to notice than
 * one that stopped.
 */
const MAX_BINS_PER_STAGE = 3;

/**
 * Whether a stage has stopped being worth handing out again, and why.
 *
 * Two different facts with two different remedies, which is why they are not one
 * message. A bin at `NEEDS_HUMAN` has its own guarded way out and is waiting for
 * somebody — so the campaign names the bin rather than creating a second one
 * beside it. A stage that has burned through `MAX_BINS_PER_STAGE` is a stage the
 * fleet cannot do as specified, and the remedy is a person's: amend the contract,
 * or stop.
 *
 * Neither is terminal. The campaign is BLOCKED and re-examined on the next tick.
 * A bin at `NEEDS_HUMAN` is answered by `factory answer-bin`. Exhaustion is
 * answered by `factory reauthorize --why stage-corrected`, a person saying the
 * condition that failed the stage has been corrected — so the failed bins are
 * counted **from the newest re-authorization**, the same baseline the
 * surface-block ceiling below uses. Every failed bin keeps its row; what moves
 * is where the count starts.
 *
 * It used to count every failed bin the campaign ever had, and this comment said
 * that amending the contract or cancelling the stuck bins started it moving
 * again. Neither could: an amendment touches no bin, a FAILED bin is already
 * terminal so there is nothing to cancel, and a re-authorization was re-blocked
 * on the very next tick by the same three rows. The only way out was to retire
 * the whole campaign — §24's waiting-nobody-can-resolve, with the remedy named
 * in the sentence that denied it.
 */
export function stalledStage(
  bins: Bin[],
  kind: string,
  since: string | null,
  /** COMPLETE bins whose report Brain refused, which spend the stage like a failure. */
  refused: ReadonlySet<string> = new Set(),
): { detail: string } | null {
  const mine = bins.filter((bin) => bin.kind === kind);
  const waiting = mine.find((bin) => bin.state === 'NEEDS_HUMAN');
  if (waiting) {
    return {
      detail:
        `Bin ${waiting.id} (${kind}) is waiting for a person. It has its own answer; until it ` +
        'is given one this stage is not handed out again, because a second bin beside it would ' +
        'duplicate the work rather than unblock it.',
    };
  }
  const failed = mine.filter(
    (bin) =>
      (bin.state === 'FAILED' || (bin.state === 'COMPLETE' && refused.has(bin.id))) &&
      (since === null || bin.createdAt > since),
  ).length;
  if (failed >= MAX_BINS_PER_STAGE) {
    return {
      detail:
        `${failed} ${kind} bins have failed on this campaign` +
        `${since ? ' since it was last re-authorized' : ''}. The fleet cannot do this stage as ` +
        'specified, so it is not handed out again. Correct what failed it — amend the contract, ' +
        'which may narrow a scope or add a verification command and may never change what ' +
        'success is, or fix the surface — and then `factory reauthorize --why stage-corrected`; ' +
        'or stop the campaign.',
    };
  }
  return null;
}

/**
 * When a person last said a stage's blocking condition was corrected, or null.
 *
 * Its own read, of the one kind, taking the newest: `listFactoryEvents` returns
 * the oldest rows first, so a limit shared with other kinds would drop exactly
 * the row that matters on a long campaign.
 */
async function lastReauthorization(campaignId: string): Promise<string | null> {
  const events = await listFactoryEvents(campaignId, {
    kinds: [FACTORY_EVENT_KINDS.stageReauthorized],
    limit: 5000,
  });
  return events.at(-1)?.at ?? null;
}

/** Has this integration bin's report already become rows, either way? */
/**
 * Completed review and integration bins this process has seen recorded.
 *
 * A completed bin's report cannot change, and what says it was recorded — a
 * review row with its sha and verdict, an integration event naming the bin — is
 * append-only, so once a pass has seen that, every later pass would read the
 * same large report to reach the same `false`. Production, 2026-11-12: every
 * live campaign's finished bins re-read and re-parsed every 20 seconds, the
 * event loop saturated, and the Deploy's verification after its restart could
 * not get a goal read answered in 240s. Keyed on `updatedAt` as well, so a bin
 * that moves again is read again. A restart empties it, and the first pass
 * relearns it from the rows.
 */
const recordedBins = new Map<string, string>();
const RECORDED_BINS_CEILING = 20_000;

function rememberRecorded(bin: Bin): void {
  if (recordedBins.size >= RECORDED_BINS_CEILING) recordedBins.clear();
  recordedBins.set(bin.id, bin.updatedAt);
}

/** Tests: forget what this process has seen recorded, as a restart would. */
export function forgetRecordedBins(): void {
  recordedBins.clear();
  reportedUnitKeys.clear();
}

/*
 * The unit keys a completed units bin reported, by bin and `updatedAt`. A
 * complete bin's results cannot change, so once read they decide, with no
 * statement, whether any unit this bin speaks for is still READY. Without it,
 * one READY unit anywhere in a campaign had every finished units bin of that
 * campaign re-read on every tick (production 2026-11-12: 1,152
 * `bin_unit_results` reads in 15 minutes after the per-tick unit read was
 * already fixed).
 */
const reportedUnitKeys = new Map<string, { updatedAt: string; keys: Set<string> }>();
function rememberReportedKeys(bin: Bin, keys: Iterable<string>): void {
  if (reportedUnitKeys.size >= RECORDED_BINS_CEILING) reportedUnitKeys.clear();
  reportedUnitKeys.set(bin.id, { updatedAt: bin.updatedAt, keys: new Set(keys) });
}
function reportsNoReadyUnit(bin: Bin, units: FactoryWorkUnit[]): boolean {
  const held = reportedUnitKeys.get(bin.id);
  if (!held || held.updatedAt !== bin.updatedAt) return false;
  return !units.some((unit) => unit.state === 'READY' && held.keys.has(unit.unitKey));
}

async function integrationAlreadyIngested(campaignId: string, binId: string): Promise<boolean> {
  const events = await listFactoryEvents(campaignId, {
    kinds: [FACTORY_EVENT_KINDS.integrationRejected, FACTORY_EVENT_KINDS.integrationMerged],
    limit: 200,
  });
  return events.some((event) => {
    const detail = (event.detail ?? {}) as { binId?: unknown };
    return detail.binId === binId;
  });
}

/**
 * How long to leave a stage alone after a surface blocked it, and how many of
 * those are too many.
 *
 * The cool-off is the load-bearing half, and the first version of this had only
 * the ceiling — which was wrong in a way worth recording rather than quietly
 * fixing. **Brain cannot tell which surface will arrive**, because the MCP
 * credential is per-connector rather than per-session, so a stage that only some
 * surfaces can perform is offered to whichever one turns up. On a fleet where the
 * surface Brain can *fire* cannot push and the ones that can push arrive on their
 * own schedule, a hard ceiling counted in surface blocks is reached by the wrong
 * surface in minutes — and then the stage is blocked before the right surface has
 * had a single turn. That is not a ceiling, it is a livelock with a tidy blocker
 * row on it.
 *
 * So a surface block *defers* the stage rather than stopping it: the waste is
 * bounded to one fire per cool-off instead of one per tick, and the stage is still
 * there when a surface that can push asks. A ceiling remains, far above anything
 * ordinary, because a campaign that has been refused this many times really is
 * something a person must fix — and it has `FACTORY_STAGE_REAUTHORIZED` as its
 * answer.
 */
const SURFACE_BLOCK_COOLOFF_MS = 5 * 60_000;
const SURFACE_BLOCK_CEILING = 20;

/**
 * The surface-blocked integrations since the last re-authorization, and when the
 * newest of them was.
 *
 * Read from the ledger, on the discriminator the ingest wrote. A work-related
 * block refuses the units and spends their attempts, so it bounds itself; a
 * surface block deliberately spends nothing, so the bound has to be here.
 */
async function surfaceBlockedIntegrations(
  campaignId: string,
): Promise<{ count: number; newestAt: string | null }> {
  const events = await listFactoryEvents(campaignId, {
    kinds: [FACTORY_EVENT_KINDS.integrationRejected, FACTORY_EVENT_KINDS.stageReauthorized],
    limit: 200,
  });
  /*
   * Counted from the newest re-authorization, not from the beginning of the
   * campaign.
   *
   * Without that, the ceiling is a permanent stop: the count never falls, so
   * granting the repository to a worker surface — the remedy the blocker itself
   * names — could not start the campaign again, and a person would have fixed the
   * thing and watched nothing happen. §24's sentence for the fifth time, and the
   * same answer: the escalation gets a guarded transition rather than none.
   */
  /*
   * In the order the ledger returns them, which is `at, rowid` ascending — not
   * re-sorted here by `at` alone. Two rows written in the same millisecond are a
   * tie that a timestamp cannot break, and a re-authorization that sorted before
   * the refusals it answers would count for nothing. The row order is the one
   * monotonic fact available, so it is the one used.
   */
  const bins = new Set<string>();
  let newestAt: string | null = null;
  for (const event of events) {
    if (event.kind === FACTORY_EVENT_KINDS.stageReauthorized) {
      bins.clear();
      newestAt = null;
      continue;
    }
    const detail = (event.detail ?? {}) as { surface?: unknown; binId?: unknown };
    if (detail.surface !== true) continue;
    bins.add(typeof detail.binId === 'string' ? detail.binId : event.id);
    newestAt = event.at;
  }
  return { count: bins.size, newestAt };
}

/**
 * Stop, with a reason somebody can act on, rather than handing a stage out again.
 *
 * The kind is a parameter because the two reasons a stage stops have different
 * remedies and a blocker row naming the wrong one is the row somebody will
 * believe later: a stage the fleet cannot do *as specified* is the contract's
 * problem, and a stage no surface can perform is an access problem wherever the
 * workers run.
 */
/**
 * The refusals that mean no surface will ever take this stage until a person acts.
 *
 * The same two the dispatcher defers on (`WAIT_FOR_OPERATOR` in
 * `services/dispatch/loop.ts`), named here because this is where the *campaign*
 * learns about them. The dispatcher's job is to stop burning fires; this one's job
 * is to make sure somebody can see why nothing is happening.
 */
const SCOPE_REFUSALS = new Set(['NO_SURFACE_SERVES_THIS_FAMILY', 'NO_CAPABLE_SURFACE']);

/**
 * Is a stage of this campaign waiting on a surface nobody has registered?
 *
 * Read from the dispatch intent Brain itself wrote, at the bin's **current**
 * generation — an intent from an earlier generation belongs to an assignment that
 * has since moved on, and reading it would report a condition that is over.
 *
 * This exists because of what production looked like without it. A factory bin sat
 * `READY` with `DISPATCH_UNROUTED: No enabled Routine is bound to a worker that may
 * be handed FACTORY work`, the campaign read `EXECUTING`, every row was healthy, and
 * there was nowhere a person could look that said the one thing that mattered:
 * **the work is fine and there is nobody to give it to.** A campaign that cannot
 * say that is a campaign somebody watches for an hour before reading a ledger.
 */
async function unservedStage(bins: Bin[]): Promise<{ stage: string; detail: string } | null> {
  for (const bin of bins) {
    if (bin.state !== 'READY') continue;
    for (const dispatch of await listDispatchesForBin(bin.id)) {
      if (dispatch.leaseGeneration !== bin.leaseGeneration) continue;
      if (dispatch.state !== 'PENDING') continue;
      if (!dispatch.lastErrorKind || !SCOPE_REFUSALS.has(dispatch.lastErrorKind)) continue;
      return {
        stage: bin.kind,
        detail:
          `${bin.kind} bin ${bin.id} is ready and no registered worker may be handed it ` +
          `(${dispatch.lastErrorKind}). The work is fine; there is nobody to give it to. ` +
          'Onboard this repository in Build — which registers a worker for FACTORY work on it ' +
          'and names the one remaining step on the surface where that worker runs — and the ' +
          'deferred dispatch is put back by that write rather than by a timer.',
      };
    }
  }
  return null;
}

/**
 * Annotate the campaign with a surface blocker, or take one off.
 *
 * **It deliberately does not move `state`.** A campaign whose planning bin cannot
 * be routed *is* planning; saying `BLOCKED` instead would throw away the only
 * information a reader needs to know what happens when the surface arrives, and
 * would then need a guess about which state to restore. So the state stays
 * truthful and the blocker is a derived annotation beside it — which also makes
 * the answering transition free: the condition stops being true, and the next tick
 * takes the sentence away.
 */
async function noteSurfaceBlocker(
  campaign: FactoryCampaign,
  unserved: { stage: string; detail: string } | null,
  report: RemoteTickReport,
): Promise<void> {
  if (unserved) {
    if (
      campaign.blockerKind === 'NO_HEALTHY_EXECUTION_SURFACE' &&
      campaign.blockerDetail === unserved.detail
    ) {
      return;
    }
    await patchCampaign(campaign.id, {
      blockerKind: 'NO_HEALTHY_EXECUTION_SURFACE',
      blockerDetail: unserved.detail,
    });
    report.notes.push(unserved.detail);
    return;
  }
  if (campaign.blockerKind === 'NO_HEALTHY_EXECUTION_SURFACE') {
    await patchCampaign(campaign.id, { blockerKind: null, blockerDetail: null });
    report.notes.push('a surface can take this campaign again');
  }
}

/**
 * The other live campaigns in one repository, read once for a pass rather than
 * once per unit it asks about. A pass over this campaign's waiting units writes
 * only this campaign's rows, so what the others hold cannot change between two
 * of its units. Production 2026-11-12 (Deploy 43202746551): a held unit was
 * re-judged every 20 s against every live campaign — its change request, its
 * units and its bins, per unit, per campaign — 987 change-request reads in 14
 * minutes on the process the post-restart verification was waiting on.
 */
interface OtherCampaigns {
  list(): Promise<Array<{ other: FactoryCampaign; units: FactoryWorkUnit[]; carried: () => Promise<Set<string>> }>>;
}

function otherCampaignsOf(campaign: { id: string }, repository: string): OtherCampaigns {
  let read: ReturnType<OtherCampaigns['list']> | null = null;
  return {
    list: () =>
      (read ??= (async () => {
        const { BLOCKER_WAIT } = await import('./line.ts');
        const out: Awaited<ReturnType<OtherCampaigns['list']>> = [];
        for (const other of await listLiveCampaigns()) {
          if (other.id === campaign.id) continue;
          /*
           * A campaign stopped on something only a person can answer holds nothing.
           * Its units will not move until somebody acts, and if they ever do its own
           * integration re-judges them against the moved base like any other change.
           * Production, 2026-11-02: fcp_cc5ef744 was planned in 16 s and then held for
           * four hours by fcp_3a8b4e75, BLOCKED (UNIT_EXHAUSTED_ATTEMPTS) since
           * 2026-10-30, through a unit owning the same goal files; the escalation was
           * recorded and nothing could release it.
           */
          if (other.state === 'BLOCKED' && other.blockerKind && BLOCKER_WAIT[other.blockerKind]?.wait !== 'AUTOMATIC') continue;
          const otherRequest = await getChangeRequest(other.changeRequestId);
          if (!otherRequest || otherRequest.repository !== repository) continue;
          let carried: Promise<Set<string>> | null = null;
          out.push({
            other,
            units: await listUnits(other.id),
            carried: () => (carried ??= campaignBins(other.id).then(liveUnitKeys)),
          });
        }
        return out;
      })()),
  };
}

/**
 * The unit of another live campaign, in the same repository, that already holds
 * files this unit would edit: one that is with a worker (`LEASED`), finished but
 * not yet integrated (`IMPLEMENTED`), or `READY` and already carried by a live
 * bin. Two such units branch from different bases and conflict at integration,
 * so only the later one waits. Independent units, and units of the same
 * campaign, are never held by this.
 */
async function conflictingUnitOfOtherCampaign(
  others: OtherCampaigns,
  unit: { ownedPaths: string[] },
): Promise<{ campaignId: string; campaignState: string; unitId: string; unitKey: string } | null> {
  for (const { other, units: otherUnits, carried } of await others.list()) {
    for (const held of otherUnits) {
      if (!pathsOverlap(unit.ownedPaths, held.ownedPaths)) continue;
      const hit = { campaignId: other.id, campaignState: other.state, unitId: held.id, unitKey: held.unitKey };
      if (held.state === 'LEASED' || held.state === 'IMPLEMENTED') return hit;
      if (held.state === 'READY' && (await carried()).has(held.unitKey)) return hit;
    }
  }
  return null;
}

/**
 * How long a unit may wait on another campaign's unit before the wait is an
 * escalation rather than a note.
 *
 * Nothing releases the unit when it passes: handing it out anyway would branch
 * it from a base that the holding unit is about to change, and the conflict
 * would surface at integration - the cost this deferral exists to avoid. What
 * the bound changes is that the wait stops being only a line in the latest
 * tick: it is a recorded `UNIT_HOLD_ESCALATED` row, written once, naming the
 * holder, its state and its campaign's state, and the campaign's stage detail
 * says who has to act. A holder that is itself BLOCKED will not integrate by
 * itself, so that is what the escalation tells the reader first.
 */
export const HOLD_ESCALATION_MS = 60 * 60_000;

/**
 * Record that a unit is held, once, and say how long it has been. Returns the
 * wait in milliseconds and whether this call is the one that escalated it.
 */
async function recordHold(
  campaign: { id: string },
  unit: { id: string; unitKey: string },
  holder: { campaignId: string; campaignState: string; unitId: string; unitKey: string },
  nowMs: number,
): Promise<{ waitedMs: number; escalatedNow: boolean }> {
  const events = await listFactoryEvents(campaign.id, {
    kinds: [FACTORY_EVENT_KINDS.unitHeldByOtherCampaign, FACTORY_EVENT_KINDS.unitHoldEscalated],
    limit: 500,
  });
  const mine = (kind: string) =>
    events.filter((event) => {
      if (event.kind !== kind || event.unitId !== unit.id) return false;
      return ((event.detail ?? {}) as { holderUnitId?: unknown }).holderUnitId === holder.unitId;
    });
  const detail = {
    unitKey: unit.unitKey,
    holderCampaignId: holder.campaignId,
    holderCampaignState: holder.campaignState,
    holderUnitId: holder.unitId,
    holderUnitKey: holder.unitKey,
  };
  let began = mine(FACTORY_EVENT_KINDS.unitHeldByOtherCampaign).map((event) => Date.parse(event.at)).sort((a, b) => a - b)[0];
  if (began === undefined) {
    const written = await recordFactoryEvent({
      campaignId: campaign.id, unitId: unit.id, kind: FACTORY_EVENT_KINDS.unitHeldByOtherCampaign,
      evidenceClass: 'DERIVED', detail,
    });
    began = Date.parse(written.at);
  }
  const waitedMs = Math.max(0, nowMs - began);
  if (waitedMs < HOLD_ESCALATION_MS) return { waitedMs, escalatedNow: false };
  if (mine(FACTORY_EVENT_KINDS.unitHoldEscalated).length > 0) return { waitedMs, escalatedNow: false };
  await recordFactoryEvent({
    campaignId: campaign.id, unitId: unit.id, kind: FACTORY_EVENT_KINDS.unitHoldEscalated,
    evidenceClass: 'DERIVED', detail: { ...detail, waitedMs },
  });
  return { waitedMs, escalatedNow: true };
}

/**
 * Say what is true of a stage that has a live bin, and take a stale blocker off.
 *
 * `noteSurfaceBlocker` states the rule directly above this one — a blocker is a
 * derived annotation beside a truthful state, and the answering transition is free
 * because the condition stops being true and the next tick takes the sentence
 * away. `blockStage` is the half that did not obey it: it moves `state` to
 * BLOCKED, and nothing anywhere moved it back. The paths below that wait for a
 * worker return without writing a word, so whatever the last block wrote stood
 * while the stage ran.
 *
 * Production, 2026-09-22. `bin_43915e4f93ca4e3db111` was answered at 12:05:06 —
 * `NEEDS_HUMAN -> READY, generation 2 -> 3` — and a worker was integrating on it
 * twenty-three minutes later, when `factory status` read
 * `BLOCKED — integration cannot be handed out again` over a blocker saying the bin
 * *"is waiting for a person. It has its own answer; until it is given one this
 * stage is not handed out again"*. It had been given one. **A status that
 * contradicts the rows underneath it is worse than no status**: it sends a reader
 * to answer something already answered, and it teaches them to stop believing the
 * one line that says a campaign is genuinely stuck.
 *
 * It writes only over a BLOCKED campaign, so the ordinary path is a no-op and this
 * can never overwrite a state some other branch established. The surface-cooloff
 * patch further down already carries `cleared` for this exact reason; what was
 * missing is the rule applied to the paths that merely wait.
 */
async function stageIsLive(
  campaign: FactoryCampaign,
  state: FactoryCampaignState,
  stageDetail: string,
  report: RemoteTickReport,
): Promise<void> {
  if (campaign.state !== 'BLOCKED') return;
  await patchCampaign(campaign.id, {
    state,
    stageDetail,
    blockerKind: null,
    blockerDetail: null,
  });
  report.state = state;
  report.stage = stageDetail;
  report.notes.push(`the blocked stage has a live bin again: ${stageDetail}`);
}

async function blockStage(
  campaign: FactoryCampaign,
  stage: string,
  stall: { detail: string },
  report: RemoteTickReport,
  kind: FactoryBlockerKind = 'UNIT_EXHAUSTED_ATTEMPTS',
): Promise<RemoteTickReport> {
  await patchCampaign(campaign.id, {
    state: 'BLOCKED',
    blockerKind: kind,
    blockerDetail: stall.detail,
    stageDetail: `${stage} cannot be handed out again`,
  });
  report.notes.push(stall.detail);
  report.state = 'BLOCKED';
  report.stage = `${stage} cannot be handed out again`;
  return report;
}

/* ------------------------------------------------------------------------- */
/* One tick                                                                   */
/* ------------------------------------------------------------------------- */

async function runRemoteTick(
  campaign: FactoryCampaign,
  changeRequest: FactoryChangeRequest,
): Promise<RemoteTickReport> {
  const report: RemoteTickReport = {
    campaignId: campaign.id,
    projectId: campaign.projectId,
    state: campaign.state,
    stage: campaign.stageDetail ?? campaign.state,
    notes: [],
    created: [],
    ingested: [],
    progress: false,
    tickHeld: false,
    awaitingRecord: 0,
  };

  /*
   * Whatever was blocking is no longer blocking, whenever a stage is actually
   * handed out again.
   *
   * Spread into the same patch that moves the state rather than cleared in a
   * second write: a blocker left behind beside a working stage is a campaign that
   * reads stuck while it runs, and a person who learns to ignore that line stops
   * reading the one that matters.
   */
  const cleared = { blockerKind: null, blockerDetail: null } as const;

  const bins = await campaignBins(campaign.id);

  // 1. Read anything a worker finished. Before creating work, so a decision about
  //    what to do next is taken against what the campaign now knows.
  // Only the newest completed plan is a candidate to install: two proposals
  // must never be installed into one campaign's units.
  const newestPlan = bins
    .filter((one) => one.kind === 'FACTORY_PLAN' && one.state === 'COMPLETE')
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))[0];
  /*
   * The campaign's units, read once for the whole loop rather than once per
   * completed bin, and read again only after an ingest that ran past its cheap
   * test (it may have moved a unit). A live campaign keeps every units and
   * integration bin it ever completed, and each asked `listUnits` on every tick
   * only to learn nothing was READY or IMPLEMENTED. Production, 2026-11-12 after
   * the recorded-bin skip: 3,890 `factory_work_units` reads in 23 minutes, the
   * most expensive statement on the process, and a goal read taking 214s.
   *
   * The test here only skips. A bin skipped on a stale read is offered again on
   * the next tick, so the cost of a stale answer is one tick, never a lost ingest.
   */
  let tickUnits: FactoryWorkUnit[] | null = null;
  const unitsThisPass = async (): Promise<FactoryWorkUnit[]> => (tickUnits ??= await listUnits(campaign.id));
  for (const bin of bins) {
    if (bin.state !== 'COMPLETE') continue;
    if (recordedBins.get(bin.id) === bin.updatedAt) continue;
    if (bin.kind === 'FACTORY_PLAN') {
      if (bin.id !== newestPlan?.id) continue;
      if (await ingestPlanBin(campaign, changeRequest, bin, report)) report.progress = true;
      tickUnits = null;
    } else if (bin.kind === 'FACTORY_UNITS') {
      const units = await unitsThisPass();
      if (!units.some((unit) => unit.state === 'READY')) continue;
      if (reportsNoReadyUnit(bin, units)) continue;
      if (await ingestUnitsBin(campaign, changeRequest, bin, report)) report.progress = true;
      tickUnits = null;
    } else if (bin.kind === 'FACTORY_INTEGRATE') {
      const units = await unitsThisPass();
      if (!units.some((unit) => unit.state === 'IMPLEMENTED' && unit.headSha !== null)) continue;
      if (await ingestIntegrateBin(campaign, changeRequest, bin, report)) report.progress = true;
      tickUnits = null;
    } else if (bin.kind === 'FACTORY_REVIEW') {
      if (await ingestReviewBin(campaign, changeRequest, bin, report)) report.progress = true;
    } else if (bin.kind === 'FACTORY_DELIVER') {
      if (await ingestDeliverBin(campaign, changeRequest, bin, report)) report.progress = true;
    }
  }

  /*
   * Close out the findings whose repair has landed, before anything decides what
   * the campaign now needs.
   *
   * `reconcileRepairs` had exactly one caller — the in-process orchestrator in
   * `loop.ts` — and the hosted plane is the other runner. **A rule applied by one
   * of two runners is worse than none**, because the two then disagree about the
   * same campaign, and §24 has recorded this exact shape before:
   * `reconcileAcceptedFragment` moved a requirement's coverage and was called only
   * by the orchestrator, so production showed `MISSING` on a packet that was
   * COMPLETE.
   *
   * Here it showed as a pull request. The repair integrated, its commit became the
   * request's head, the repository's own checks passed on it — and the body a
   * person reads still listed the finding under *remaining limitations*, because
   * nothing on this plane had ever moved it to `REPAIRED`. The evidence was right
   * and the sentence about it was wrong, which is the failure mode this file cares
   * about most.
   *
   * It changes no evidence: a finding becomes `REPAIRED` because its unit reached
   * `INTEGRATED` — the diff was inside its ownership and the contract's commands
   * passed on the merged tree — and never because a worker said so.
   */
  await reconcileRepairs(campaign.id);

  const fresh = (await getCampaign(campaign.id)) ?? campaign;
  // Ended by what this pass ingested (a no-change plan): nothing further is created for it.
  if (fresh.state === 'CANCELLED') {
    report.state = fresh.state;
    return report;
  }
  if (
    fresh.state === 'BLOCKED' &&
    fresh.stageDetail === INTEGRATION_REPEAT_STAGE &&
    !(await integrationRepeatAnswered(fresh, changeRequest.id))
  ) {
    report.state = 'BLOCKED';
    report.stage = INTEGRATION_REPEAT_STAGE;
    report.notes.push('waiting on a scope amendment or a re-authorization after a repeated integration failure');
    return report;
  }
  const units = await listUnits(fresh.id);
  /*
   * The bins as *this pass* may judge them, rather than the newest read of the
   * table. A bin that completed after the ingest loop above had its chance is
   * reported as that loop saw it, because its report has not been turned into
   * rows yet and a stage decision taken against it would offer work that the
   * completed bin has in fact already done. See `binsThisPassMayJudge`, which
   * carries the production sequence this cost.
   */
  const liveBins = binsThisPassMayJudge(bins, await campaignBins(fresh.id));
  const reauthorizedAt = await lastReauthorization(fresh.id);

  /*
   * 1a. An integration bin whose list is already history is retired, not retried.
   *
   * Production 2026-11-10: fcp_ca724ae4's integrate bin was made to merge one unit;
   * an earlier round integrated it, three other units were implemented since, and
   * the bin's workers could only merge what it named. Every report moved nothing
   * (NO_UNIT_MOVED), the bin ran to 24 attempts, and because one live integration
   * bin holds the stage, no bin for the three waiting units was ever made. A bin
   * none of whose units is still IMPLEMENTED can integrate nothing; it is cancelled
   * so the next pass makes one from the units that are.
   */
  const integrating = liveBinOfKind(liveBins, 'FACTORY_INTEGRATE');
  if (integrating) {
    const named = integrationUnitsFor(integrating, []).map((unit) => unit.unitKey);
    const waiting = new Set(units.filter((unit) => unit.state === 'IMPLEMENTED').map((unit) => unit.unitKey));
    if (named.length > 0 && !named.some((key) => waiting.has(key))) {
      const retired = await terminateUnleasedBin(
        integrating.id,
        integrating.leaseGeneration,
        'CANCELLED',
        `Every unit this integration was given (${named.join(', ')}) is already integrated or no longer ` +
          'implemented, so it can merge nothing. Retired so the next pass integrates the units that are waiting.',
      );
      if (retired) {
        report.notes.push(`retired stale integration ${integrating.id}`);
        report.progress = true;
        return report;
      }
    }
  }

  /*
   * 1b. Say so when a stage is ready and nobody may be handed it.
   *
   * Derived from the dispatch rows every tick, in both directions, before any
   * decision about what to create next — because the answer to "why is nothing
   * happening" must not depend on a stage transition that is precisely what is not
   * happening.
   */
  await noteSurfaceBlocker(fresh, await unservedStage(liveBins), report);

  // 2. Make the next thing available, at most one bin per stage.
  if (units.length === 0) {
    /*
     * Work no worker may ever do is not handed to one (see `scopeOnlyForbidden`).
     * A live plan bin nobody holds is retired with it; one a worker holds ends on
     * its own report. Re-read every tick, so an amended scope plans at once.
     */
    const protectedScope = scopeOnlyForbidden(changeRequest.mutationScope, forbiddenPathsFor(changeRequest.repository));
    if (protectedScope) {
      const waiting = liveBinOfKind(liveBins, 'FACTORY_PLAN');
      if (waiting && waiting.state !== 'LEASED') {
        await terminateUnleasedBin(
          waiting.id,
          waiting.leaseGeneration,
          'CANCELLED',
          'The approved scope is protected from every Factory worker; routed to the maintainer instead.',
        );
      }
      if (fresh.state === 'BLOCKED' && fresh.blockerKind === 'PROTECTED_SCOPE') {
        report.notes.push('routed to the maintainer: the approved scope is protected');
        return report;
      }
      return await blockStage(
        fresh,
        'planning',
        {
          detail:
            `Every path in the approved scope (${protectedScope.join(', ')}) is one this repository's grant ` +
            'puts out of every Factory worker\'s reach, so no worker is dispatched to plan it. ' +
            'Routed to the maintainer: a direct Brain engineering session makes this change, or the ' +
            'scope is amended to writable paths.',
        },
        report,
        'PROTECTED_SCOPE',
      );
    }
    if (liveBinOfKind(liveBins, 'FACTORY_PLAN')) {
      report.notes.push('waiting for a worker to take the plan');
      await stageIsLive(fresh, 'PLANNING', 'waiting for a worker to take the plan', report);
      return report;
    }
    const stall = stalledStage(liveBins, 'FACTORY_PLAN', reauthorizedAt);
    if (stall) return await blockStage(fresh, 'planning', stall, report);
    const bin = await createPlanBin(fresh, changeRequest);
    report.created.push(`plan:${bin.id}`);
    await noteBin(fresh, bin, 'the objective has no units yet');
    await patchCampaign(fresh.id, {
      state: 'PLANNING',
      stageDetail: 'waiting for a plan',
      ...cleared,
    });
    report.progress = true;
    return report;
  }

  const ready = units.filter((unit) => unit.state === 'READY');
  const implemented = units.filter(
    (unit) => unit.state === 'IMPLEMENTED' && unit.branch !== null && unit.headSha !== null,
  );
  const outstanding = units.filter(
    (unit) =>
      unit.state !== 'INTEGRATED' &&
      unit.state !== 'CANCELLED' &&
      unit.state !== 'FAILED' &&
      unit.state !== 'IMPLEMENTED',
  );

  if (ready.length > 0) {
    if (report.awaitingRecord > 0) {
      const waiting = `${report.awaitingRecord} confirmed unit report(s) not recorded yet; asking again next tick`;
      report.notes.push(waiting);
      await stageIsLive(fresh, 'EXECUTING', waiting, report);
      return report;
    }
    /*
     * One bin per ready unit, so independent units run on as many surfaces as
     * the fleet will fire — see `liveUnitKeys`. A unit already carried by a live
     * bin is never handed out twice; the stall ceiling is asked per unit, of the
     * bins that carried that unit, so one unit's failures cannot hold its
     * independent siblings and cannot be hidden by them either.
     */
    const carried = liveUnitKeys(liveBins);
    const uncovered = ready.filter((unit) => !carried.has(unit.unitKey));
    for (const unit of uncovered) {
      const mine = liveBins.filter(
        (bin) => bin.kind === 'FACTORY_UNITS' && unitKeysOfBin(bin).includes(unit.unitKey),
      );
      const stall = stalledStage(mine, 'FACTORY_UNITS', reauthorizedAt);
      if (stall) return await blockStage(fresh, 'implementation', stall, report);
    }
    let created = 0;
    const deferred: string[] = [];
    const others = otherCampaignsOf(fresh, changeRequest.repository);
    for (const unit of uncovered) {
      const clash = await conflictingUnitOfOtherCampaign(others, unit);
      if (clash) {
        const hold = await recordHold(fresh, unit, clash, Date.now());
        const base = `${unit.unitKey} waits for ${clash.unitKey} of campaign ${clash.campaignId}`;
        if (hold.waitedMs >= HOLD_ESCALATION_MS) {
          deferred.push(
            `${base} (campaign ${clash.campaignState}) for ${Math.round(hold.waitedMs / 60_000)} min: ` +
              'nothing releases it by itself - that campaign must integrate or cancel the unit, or a person must',
          );
          if (hold.escalatedNow) report.notes.push(`escalated: ${deferred[deferred.length - 1]}`);
        } else {
          deferred.push(base);
        }
        continue;
      }
      const bin = await createUnitsBin(fresh, changeRequest, [unit]);
      if (!bin) continue;
      created += 1;
      report.created.push(`units:${bin.id}`);
      await noteBin(fresh, bin, `${unit.unitKey} ready`);
    }
    for (const note of deferred) report.notes.push(`deferred: ${note}`);
    const withFleet =
      deferred.length > 0
        ? `${ready.length - deferred.length} unit(s) with the fleet; ${deferred.join('; ')}`
        : `${ready.length} unit(s) with the fleet`;
    if (created > 0) {
      report.progress = true;
      report.notes.push(`${created} unit bin(s) created; ${ready.length} unit(s) with the fleet`);
    } else {
      report.notes.push(`waiting for workers on ${ready.length} ready unit(s)`);
    }
    /*
     * Implemented work does not wait for its siblings. Integration is its own
     * single-lease stage and only it moves the campaign branch, so starting it
     * while other units are still with workers changes no guarantee — every unit
     * branch is judged against the base its own bin recorded, and the integrator
     * against the union of the units it actually merged — and it is what makes a
     * dependent unit READY one integration earlier instead of one wave later.
     */
    if (implemented.length === 0 || liveBinOfKind(liveBins, 'FACTORY_INTEGRATE')) {
      if (created > 0) {
        await patchCampaign(fresh.id, { state: 'EXECUTING', stageDetail: withFleet, ...cleared });
      } else {
        await stageIsLive(fresh, 'EXECUTING', withFleet, report);
      }
      return report;
    }
  }

  /*
   * 2b. Implemented work waits for an integration, and that is its own stage.
   *
   * A unit confirmed on its own branch is not yet part of the campaign: §25's
   * rule is that a dependency is satisfied by integration rather than by
   * implementation, so nothing downstream may start until these branches have
   * been brought together on one tree and the contract's commands have passed on
   * it. It is also a separate lease, so on a fleet with more than one surface
   * that can push it is a separate session — which is a property of the fleet
   * rather than a guarantee of this stage, and is never reported as one. What the
   * stage does guarantee is that only it moves the campaign's branch.
   */
  if (implemented.length > 0) {
    if (liveBinOfKind(liveBins, 'FACTORY_INTEGRATE')) {
      report.notes.push(`waiting for an integrator on ${implemented.length} unit(s)`);
      await stageIsLive(
        fresh,
        'INTEGRATING',
        `${implemented.length} unit(s) with an integrator`,
        report,
      );
      return report;
    }
    const stall = stalledStage(liveBins, 'FACTORY_INTEGRATE', reauthorizedAt);
    if (stall) return await blockStage(fresh, 'integration', stall, report);
    const surface = await surfaceBlockedIntegrations(fresh.id);
    if (surface.count >= SURFACE_BLOCK_CEILING) {
      return await blockStage(
        fresh,
        'integration',
        {
          detail:
            `${surface.count} integrations were blocked before the work was judged — every surface ` +
            'that took this stage could not push to the remote. The units keep their commits and ' +
            'nothing about the work is in question. The remedy is where the workers run: attach ' +
            'the repository to a worker surface. Brain holds no repository credential and must ' +
            'not. Then say so, and the stage is handed out again.',
        },
        report,
        'EXTERNAL_CREDENTIAL_REQUIRED',
      );
    }
    if (surface.newestAt !== null) {
      const since = Date.now() - Date.parse(surface.newestAt);
      if (Number.isFinite(since) && since < SURFACE_BLOCK_COOLOFF_MS) {
        const wait = Math.ceil((SURFACE_BLOCK_COOLOFF_MS - since) / 1000);
        const detail =
          `${surface.count} integration(s) blocked before the work was judged; waiting ${wait}s ` +
          'for a surface that can push';
        report.notes.push(detail);
        // `cleared` for the same reason every other live-stage patch carries it: a
        // blocker left behind beside a stage that is working reads stuck while it
        // runs, and a person who learns to ignore that line stops reading the one
        // that matters.
        await patchCampaign(fresh.id, {
          state: 'INTEGRATING',
          stageDetail: detail,
          ...cleared,
        });
        return report;
      }
    }
    /*
     * And whether anybody moved the branch Brain is about to move.
     *
     * Read before the bin is created, recorded whatever it says, and never a
     * refusal — see `integrationBranchDrift`. A prohibition in a manifest is not a
     * control, so the control is that Brain knows, says so on the campaign's own
     * ledger, and tells the integrator.
     */
    const forge = parseRemote(changeRequest.repository);
    const drift = forge ? await integrationBranchDrift(forge, fresh) : null;
    if (drift) {
      await recordFactoryEvent({
        campaignId: fresh.id,
        kind: FACTORY_EVENT_KINDS.staleBase,
        evidenceClass: 'MEASURED',
        detail: {
          branch: fresh.integrationBranch,
          brainLeftItAt: drift.expected,
          forgeSaysItIsAt: drift.actual,
          note:
            'Something other than an integration moved the campaign branch. The integration ' +
            'still judges the whole range from the base Brain recorded, and delivery still ' +
            'refuses a pull request whose head is not the commit Brain integrated.',
        },
      });
      report.notes.push(
        `${fresh.integrationBranch} is at ${drift.actual.slice(0, 12)} and Brain left it at ` +
          `${drift.expected.slice(0, 12)}; recorded, and the integrator is told`,
      );
    }
    // The final round is the one whose tree ships: nothing else is outstanding.
    // Every earlier round runs the intermediate commands (`intermediateRoundCommands`).
    const bin = await createIntegrateBin(fresh, changeRequest, implemented, drift, outstanding.length === 0);
    if (bin) {
      report.created.push(`integrate:${bin.id}`);
      await noteBin(fresh, bin, `${implemented.length} implemented unit(s) to integrate`);
      await patchCampaign(fresh.id, {
        state: 'INTEGRATING',
        stageDetail: `${implemented.length} unit(s) to bring together on ${roundBaseFor(fresh).slice(0, 12)}`,
        ...cleared,
      });
      report.progress = true;
    }
    return report;
  }

  /*
   * A unit waiting on a dependency is not in flight when that dependency has
   * retired. BLOCKED here means "waiting on another unit to integrate", and a
   * FAILED unit never will — so a campaign whose only outstanding units were
   * BLOCKED behind it read EXECUTING, "units in flight", needs a person: no,
   * for ever, and never reached the check below that names the unit and its
   * remedy. Production, fcp_f359799f4b4748cd9641: two units at 3/3 FAILED, two
   * BLOCKED behind them, EXECUTING for two weeks. Only a unit actually with a
   * worker keeps the campaign in flight while another has failed, because its
   * report still has to be read.
   */
  const setAside = await nonGatingFailedRepairIds(fresh.id);
  const failedUnits = units.filter((unit) => unit.state === 'FAILED' && !setAside.has(unit.id));
  const working = outstanding.filter((unit) => unit.state !== 'BLOCKED');
  if (outstanding.length > 0 && (failedUnits.length === 0 || working.length > 0)) {
    report.notes.push(`${outstanding.length} unit(s) still in flight`);
    await patchCampaign(fresh.id, {
      state: 'EXECUTING',
      stageDetail: 'units in flight',
      ...cleared,
    });
    return report;
  }

  /*
   * A unit that has used every attempt stops the campaign, and it has to be
   * looked at *before* the review.
   *
   * `outstanding` excludes FAILED, correctly — nothing is going to happen to it —
   * and the effect of that alone was a campaign whose only unit had retired
   * walking straight into the review stage with nothing integrated, asking a
   * reviewer to judge the base commit against a contract nothing had implemented.
   * A verdict on that would have been a verdict about the wrong tree.
   *
   * It is BLOCKED with the unit's own recorded reason rather than failed: the
   * work is intact, every attempt kept its row, and the ways out are a person's —
   * correct what failed it and `factory regrant-unit`, which raises the unit's
   * ceiling and puts it back to READY, or stop. Re-examined every tick, so the
   * regrant starts it moving without anybody reaching into a row.
   *
   * This used to say that amending the contract started it moving. It could
   * not: an amendment touches no unit, and nothing moved a FAILED unit back out,
   * so the only real way past was retiring the whole campaign.
   */
  // A repair that ran out because its files were not its own is put back once
  // with the files its worker named, inside the approved scope. See
  // `widenExhaustedRepairs`.
  const widenedRepairs = units.some((unit) => unit.kind === 'REPAIR' && unit.state === 'FAILED')
    ? await widenExhaustedRepairs(fresh, changeRequest)
    : [];
  if (widenedRepairs.length > 0) {
    report.notes.push(
      `widened ${widenedRepairs.map((w) => `${w.unitKey} (+${w.added.join(', ')})`).join('; ')}`,
    );
    report.progress = true;
    // The unit is READY again; the next pass hands it out from fresh rows.
    return report;
  }
  const failed = units.filter((unit) => unit.state === 'FAILED' && !setAside.has(unit.id));
  if (failed.length > 0) {
    await patchCampaign(fresh.id, {
      state: 'BLOCKED',
      blockerKind: 'UNIT_EXHAUSTED_ATTEMPTS',
      blockerDetail: failed
        .map(
          (unit) =>
            `${unit.unitKey} used all ${unit.maxAttempts} attempts` +
            `${unit.failureCategory ? ` (${unit.failureCategory})` : ''}: ` +
            `${unit.failureDetail ?? 'no reason was recorded'}`,
        )
        .join(' — '),
      stageDetail: `${failed.length} unit(s) out of attempts`,
    });
    report.notes.push(`${failed.length} unit(s) out of attempts; the campaign is blocked`);
    report.state = 'BLOCKED';
    report.stage = `${failed.length} unit(s) out of attempts`;
    return report;
  }

  // 3. Everything landed. Review, unless a passing review already stands.
  const reviews = await listReviews(fresh.id);
  const latest = reviews[reviews.length - 1];
  const gating = await gatingFindings(fresh.id);

  // The commit that will ship must be the commit a reviewer passed. A repair
  // for a non-gating finding lands *after* a PASS, so without this the campaign
  // delivered a head no reviewer had read, and an automatic release was refused
  // for exactly that (campaign fcp_83fb897d, 2026-10-12: review passed e28e488,
  // the repair made 4a1a05d, and 4a1a05d was delivered unreviewed).
  const head = fresh.integrationSha ?? fresh.baseSha;
  const headPassed = latest?.verdict === 'PASS' && latest.reviewedSha === head;
  if (!latest || gating.length > 0 || latest.verdict !== 'PASS' || !headPassed) {
    // A review is wanted when there is none, when the last one asked for
    // changes that have since been repaired and nobody has looked again, or when
    // anything landed after the last passing review.
    const reviewedSha = fresh.integrationSha ?? fresh.baseSha;
    const alreadyReviewed = reviews.some((row) => row.reviewedSha === reviewedSha);
    if (gating.length > 0) {
      /*
       * Asked again on every pass, not only when the review is read: a finding
       * that needed a file outside the approved scope has no repair yet, and an
       * amendment a person makes afterwards is answered here, on the next tick,
       * with nobody re-running anything. Idempotent — only unqueued findings.
       */
      const repairs = await queueRepairs(fresh, changeRequest, { gatingOnly: reviews.length > 1 });
      for (const queued of repairs.queued) {
        await recordFactoryEvent({
          campaignId: fresh.id,
          kind: FACTORY_EVENT_KINDS.repairQueued,
          evidenceClass: 'DERIVED',
          detail: queued as unknown as Record<string, unknown>,
        });
        report.progress = true;
      }
      const stranded = repairs.needsAmendment.filter((need) =>
        gating.some((finding) => finding.id === need.findingId),
      );
      const repairing = (await listUnits(fresh.id)).some(
        (unit) =>
          unit.kind === 'REPAIR' &&
          ['BLOCKED', 'READY', 'LEASED', 'IMPLEMENTED'].includes(unit.state),
      );
      if (stranded.length > 0 && !repairing) {
        await patchCampaign(fresh.id, {
          state: 'BLOCKED',
          blockerKind: 'SCOPE_AMENDMENT_REQUIRED',
          blockerDetail: amendmentNeededDetail(stranded, changeRequest.id),
          stageDetail: 'a repair needs a file outside the approved scope',
        });
        report.notes.push(`${stranded.length} finding(s) need a scope amendment before a repair exists`);
        report.state = 'BLOCKED';
        report.stage = 'a repair needs a file outside the approved scope';
        return report;
      }
      const unresolved = repairs.ownershipBlocked.filter((need) =>
        gating.some((finding) => finding.id === need.findingId),
      );
      if (unresolved.length > 0 && !repairing) {
        // No bin for a repair that could not reach its root cause: the same
        // per-pass re-ask answers a person's amendment naming the file.
        await patchCampaign(fresh.id, {
          state: 'BLOCKED',
          blockerKind: 'REPAIR_OWNERSHIP_UNRESOLVED',
          blockerDetail: ownershipBlockedDetail(unresolved),
          stageDetail: 'a repair could not be given the file its defect must be fixed in',
        });
        report.notes.push(`${unresolved.length} finding(s) have no establishable root-cause file`);
        report.state = 'BLOCKED';
        report.stage = 'a repair could not be given the file its defect must be fixed in';
        return report;
      }
      report.notes.push(`${gating.length} gating finding(s) still open`);
      await patchCampaign(fresh.id, {
        state: 'REPAIRING',
        stageDetail: 'repairing review findings',
        ...cleared,
      });
      return report;
    }
    if (alreadyReviewed && latest?.verdict === 'PASS') {
      report.notes.push('the current commit already passed review');
    } else if (liveBinOfKind(liveBins, 'FACTORY_REVIEW')) {
      /*
       * Say why, when reviewers are arriving and being refused. fcp_0157 sat
       * "waiting for a reviewer" for hours with no review started: every session
       * that came was refused at assignment (`reviewLineage`) and the only place
       * that said so was `bin_session_refusals`. The stage stays live — the
       * refusal is re-asked on every arrival — but its detail names the cause and
       * the remedy, so `factory outcome` and Build read the stall instead of
       * patience.
       */
      const reviewBin = liveBinOfKind(liveBins, 'FACTORY_REVIEW');
      /*
       * Unless no reviewer can ever be admitted. An implementing row with no
       * session and no recoverable connector refuses every reviewer
       * (`reviewLineage`), so the bin is not waiting for an arrival: it is a
       * decision. Production, fcp_03a8a0ad / bin_53bf8c50, 2026-11-11 to 11-19:
       * 3,656 arrivals refused, the bin READY at nought attempts, and the Factory
       * line and the watchdog reading it as executable work beside a free
       * surface — "a fault, not a wait" — every ten minutes. Parked as
       * NEEDS_HUMAN, the next pass blocks the stage through `stalledStage`, and
       * every reader (line, watchdog, dispatcher, assigner) stops offering it.
       */
      if (reviewBin && reviewBin.state === 'READY' && (await implementingSessions(fresh.id)).unknownSessionUnresolved) {
        const reason =
          'No reviewer can be admitted: part of this campaign was implemented under a session and ' +
          'connector Brain never recorded, so every reviewer could be that implementer. Re-implement ' +
          'the unattributed units, review the integrated change outside the fleet, or retire the campaign.';
        if (await terminateUnleasedBin(reviewBin.id, reviewBin.leaseGeneration, 'NEEDS_HUMAN', reason)) {
          report.notes.push(`review bin ${reviewBin.id} parked: ${reason}`);
          return await blockStage(fresh, 'review', { detail: `Bin ${reviewBin.id} (FACTORY_REVIEW): ${reason}` }, report);
        }
      }
      const { listSessionRefusals } = await import('../../repos/bins.ts');
      const refusals = reviewBin && reviewBin.state === 'READY' ? await listSessionRefusals(reviewBin.id) : [];
      const detail =
        refusals.length > 0
          ? `waiting for a reviewer: ${refusals.reduce((n, row) => n + row.refusals, 0)} arrival(s) refused since ` +
            `${refusals.map((row) => row.firstAt).sort()[0]} — ${refusals[0]?.reason ?? 'no reason recorded'}`
          : 'waiting for a reviewer';
      report.notes.push(detail);
      await stageIsLive(fresh, 'REVIEWING', detail.slice(0, 500), report);
      return report;
    } else if (stalledStage(liveBins, 'FACTORY_REVIEW', reauthorizedAt, await refusedReviewBins(fresh.id))) {
      const stall = stalledStage(liveBins, 'FACTORY_REVIEW', reauthorizedAt, await refusedReviewBins(fresh.id));
      if (stall) return await blockStage(fresh, 'review', stall, report);
    } else if (!alreadyReviewed || latest?.verdict !== 'PASS') {
      const bin = await createReviewBin(fresh, changeRequest, reviewedSha, reviews.length + 1);
      report.created.push(`review:${bin.id}`);
      await noteBin(fresh, bin, `round ${reviews.length + 1} against ${reviewedSha.slice(0, 12)}`);
      await patchCampaign(fresh.id, {
        state: 'REVIEWING',
        stageDetail: 'independent review against the contract',
        ...cleared,
      });
      report.progress = true;
      return report;
    }
  }

  /*
   * 4. A passing review with nothing gating is work a person has to be able to
   *    read, and that is one more bin rather than a finished campaign.
   *
   * Brain composes the artifact from rows and a worker performs the one action
   * Brain cannot: the credential that may write to the repository lives where the
   * worker runs. "Exactly once" is a property of this branch — a delivery bin is
   * created per integrated commit and only when no bin already exists for it, so
   * a redelivered tick finds the bin rather than opening a second request.
   */
  if (latest?.verdict === 'PASS' && gating.length === 0) {
    const head = fresh.integrationSha ?? fresh.baseSha;
    const deliveries = liveBins.filter(
      (bin) => bin.kind === 'FACTORY_DELIVER' && binBaseOf(bin, fresh) === head,
    );
    const usable = deliveries.filter((bin) => bin.state !== 'FAILED' && bin.state !== 'CANCELLED');
    const stuck = usable.find((bin) => bin.state === 'NEEDS_HUMAN');
    if (stuck) {
      // An answering transition rather than a silent wait: the bin has its own
      // guarded way out, and the campaign says which bin and why.
      await patchCampaign(fresh.id, {
        state: 'BLOCKED',
        blockerKind: 'EXTERNAL_CREDENTIAL_REQUIRED',
        blockerDetail:
          `The pull request could not be opened or updated by the worker that took bin ` +
          `${stuck.id}. A worker may only push and open a request where it has been granted ` +
          'that itself; Brain holds no credential for this repository and cannot do it instead.',
        stageDetail: 'the pull request needs a worker that may open one',
      });
      report.notes.push(`delivery needs a person: bin ${stuck.id}`);
      return report;
    }
    const stall = stalledStage(liveBins, 'FACTORY_DELIVER', reauthorizedAt);
    if (stall && usable.length === 0) return await blockStage(fresh, 'delivery', stall, report);
    if (usable.length === 0) {
      const deliverable = await pullRequestFor(fresh.id);
      if (!deliverable) {
        report.notes.push('the pull request body could not be composed from this campaign.');
        return report;
      }
      const bin = await createDeliverBin(fresh, changeRequest, deliverable);
      report.created.push(`deliver:${bin.id}`);
      await noteBin(fresh, bin, `the reviewed commit ${head.slice(0, 12)} is ready to read`);
      await recordFactoryEvent({
        campaignId: fresh.id,
        kind: FACTORY_EVENT_KINDS.prAssembled,
        evidenceClass: 'DERIVED',
        detail: {
          headSha: head,
          pullRequest: pullRequestNumber(fresh),
          bodyChars: deliverable.body.length,
        },
      });
      await patchCampaign(fresh.id, {
        state: 'ASSEMBLING',
        stageDetail: 'putting the work in front of a person as a pull request',
        ...cleared,
      });
      report.progress = true;
      return report;
    }
    if (fresh.prUrl === null) {
      /*
       * A delivery bin that *finished* and still left no pull request Brain can
       * confirm is not patience, it is stuck — and stuck has to say so.
       *
       * The contract verifies the request before it lets the bin complete, so a
       * completed bin means the request was right at that moment and is not right
       * now: something moved its head, retargeted it or closed it. That is a
       * person's to look at, and the block clears by itself — ingestion runs at
       * the top of every tick, so the next pass after the request is sound again
       * records it and the campaign carries on.
       */
      const finished = usable.filter((bin) => bin.state === 'COMPLETE');
      if (finished.length > 0) {
        await patchCampaign(fresh.id, {
          state: 'BLOCKED',
          blockerKind: 'EXTERNAL_CREDENTIAL_REQUIRED',
          blockerDetail:
            `Bin ${finished[0]?.id} delivered a pull request that Brain can no longer confirm ` +
            `points at ${head.slice(0, 12)}. Its head may have been moved, its base retargeted ` +
            'or the request closed. Brain will record it again by itself once it is sound; ' +
            'nothing here needs repeating.',
          stageDetail: 'the pull request no longer matches the work',
        });
        report.notes.push(`the delivered pull request no longer matches ${head.slice(0, 12)}`);
        return report;
      }
      report.notes.push('waiting for the pull request to be opened or updated');
      await patchCampaign(fresh.id, {
        state: 'ASSEMBLING',
        stageDetail: 'waiting for the pull request',
        ...cleared,
      });
      return report;
    }
  }

  // 5. Reviewed, integrated and readable. That is a finished campaign.
  if (latest?.verdict === 'PASS' && gating.length === 0 && fresh.prUrl !== null) {
    if (fresh.state !== 'COMPLETE') {
      // Finished is the referee's to say too (§128, release 03): a REJECTED verdict holds the campaign here.
      const { REFEREE_HOLD_STAGE, refereeHoldsCompletion } = await import('./release/plan.ts');
      const hold = await refereeHoldsCompletion(fresh, changeRequest.objective, latest);
      if (hold.held) {
        if (hold.rejected && (fresh.state !== 'BLOCKED' || fresh.blockerDetail !== hold.detail)) {
          await patchCampaign(fresh.id, { state: 'BLOCKED', blockerKind: 'CONTRADICTORY_CONTRACT', blockerDetail: hold.detail, stageDetail: REFEREE_HOLD_STAGE });
          await recordFactoryEvent({ campaignId: fresh.id, kind: FACTORY_EVENT_KINDS.campaignState, evidenceClass: 'DERIVED', detail: { from: fresh.state, to: 'BLOCKED', blockerKind: 'CONTRADICTORY_CONTRACT', detail: hold.detail } });
        }
        report.notes.push(hold.detail);
        if (hold.rejected) {
          report.state = 'BLOCKED';
          report.stage = REFEREE_HOLD_STAGE;
        }
        return report;
      }
      await patchCampaign(fresh.id, {
        state: 'COMPLETE',
        stageDetail: 'reviewed and confirmed by the forge',
        finishedAt: new Date().toISOString(),
      });
      await recordFactoryEvent({
        campaignId: fresh.id,
        kind: FACTORY_EVENT_KINDS.campaignState,
        evidenceClass: 'DERIVED',
        detail: { from: fresh.state, to: 'COMPLETE', stageDetail: 'reviewed and confirmed' },
      });
      report.progress = true;
    }
    const written = await recordCampaignOutcome(fresh.id);
    if (written.recorded) {
      await recordFactoryEvent({
        campaignId: fresh.id,
        kind: FACTORY_EVENT_KINDS.writeback,
        evidenceClass: 'MEASURED',
        detail: { eventId: written.event?.id ?? null },
      });
      report.notes.push('writeback recorded');
    }
    report.state = 'COMPLETE';
    report.stage = 'reviewed and confirmed by the forge';
  }
  return report;
}

async function noteBin(campaign: FactoryCampaign, bin: Bin, why: string): Promise<void> {
  await recordFactoryEvent({
    campaignId: campaign.id,
    kind: FACTORY_EVENT_KINDS.binCreated,
    evidenceClass: 'MEASURED',
    detail: {
      binId: bin.id,
      kind: bin.kind,
      contract: bin.completionContract,
      units: bin.manifest.units.length,
      why,
    },
  });
}

/**
 * One campaign, under its own tick claim.
 *
 * The claim is the same compare-and-swap `loop.ts` takes, for the same reason:
 * two dispatchers both deciding a stage is next would create two bins for it, and
 * the loser is refused rather than retried.
 */
/**
 * Read this campaign's finished assignment episodes into `factory_sessions`.
 *
 * Wrapped so that a sweep which cannot run never stops a tick: what it records
 * is a *measurement*, and losing a measurement must not lose the work. The
 * failure is said out loud in the report rather than swallowed, because a
 * metric that quietly stopped being written is the column nothing reads all
 * over again.
 */
async function sweepSessionsInto(report: RemoteTickReport, campaignId: string): Promise<void> {
  try {
    const swept = await recordObservedSessions(campaignId);
    if (swept.recorded > 0) {
      report.notes.push(
        `${swept.recorded} execution session(s) recorded from Brain's own dispatch and lease rows.`,
      );
    }
    if (swept.partialReads > 0) {
      report.notes.push(
        `${swept.partialReads} bin(s) have more recorded history than one read returns, so ` +
          'their session reading is partial and the concurrency figure below them is a floor.',
      );
    }
    if (swept.unclosed > 0) {
      report.notes.push(
        `${swept.unclosed} assignment(s) have no close event, so no interval could be read for ` +
          'them and they are left out of the concurrency measurement rather than guessed at.',
      );
    }
  } catch (error: unknown) {
    report.notes.push(
      `The session sweep failed and the campaign was not stopped for it: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

export async function tickRemoteCampaign(campaignId: string): Promise<RemoteTickReport> {
  const campaign = await getCampaign(campaignId);
  if (!campaign) return empty(campaignId, '', 'UNKNOWN', 'unknown', 'no such campaign');
  if (campaign.executionMode !== 'REMOTE') {
    return empty(campaignId, campaign.projectId, campaign.state, campaign.state, 'not a remote campaign');
  }
  const changeRequest = await getChangeRequest(campaign.changeRequestId);
  if (!changeRequest) {
    return empty(
      campaignId,
      campaign.projectId,
      campaign.state,
      campaign.state,
      'the campaign has no change request',
    );
  }
  if (changeRequest.state !== 'APPROVED') {
    return empty(
      campaignId,
      campaign.projectId,
      campaign.state,
      campaign.state,
      'the objective is not approved, so nothing may be created for it',
    );
  }
  if (campaign.state === 'CANCELLED') {
    /*
     * Still swept. A cancelled campaign's sessions happened, and what stops
     * being true when it is cancelled is that anything more will happen — not
     * that Brain fired nobody. Recording them is what makes `npm run factory
     * remote-tick --campaign …` a usable repair for a campaign whose last
     * episodes were closed by a process that then died.
     */
    const cancelled = empty(
      campaignId,
      campaign.projectId,
      campaign.state,
      campaign.state,
      'cancelled',
    );
    await sweepSessionsInto(cancelled, campaignId);
    return cancelled;
  }

  const owner = `factory-remote-${process.pid}`;
  const claim = await claimCampaignTick(campaignId, owner);
  if (!claim.ok) {
    const held = empty(campaignId, campaign.projectId, campaign.state, campaign.state, claim.reason);
    held.tickHeld = true;
    return held;
  }
  // One beat in flight at a time. A beat waits on the campaign row, and under
  // pressure it waited 11.5 s on average (152 s at worst) against a 15 s
  // interval, so beats piled up, each holding a pooled connection to say the
  // same thing. A skipped beat is harmless: the lease is two minutes.
  let beating = false;
  const keep = setInterval(() => {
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
  }, TICK_HEARTBEAT_MS);
  try {
    const report = await runRemoteTick(campaign, changeRequest);
    /*
     * What the report says the campaign is, read back from the row rather than
     * carried from the start of the tick.
     *
     * `report.state` was set once from the campaign as it was *before* the pass and
     * updated again only on the paths that block — so every pass that made progress
     * described the campaign it had just changed using the state it had before the
     * change. A tick that creates an integration bin and reports BLOCKED because
     * that is what the row said a second ago is an operator surface lying about the
     * thing it just did. One re-read, at the one place every path returns through.
     */
    /*
     * What this pass's bins actually cost in sessions, recorded after the work
     * rather than before it, so an episode closed *by* this tick is in the
     * sweep it belongs to. A campaign reaches COMPLETE inside a tick, and this
     * is the last thing that tick does, so the final stage's session is
     * recorded before anything stops looking at the campaign.
     */
    await sweepSessionsInto(report, campaignId);
    const after = await getCampaign(campaignId);
    if (after) {
      report.state = after.state;
      report.stage = after.stageDetail ?? after.state;
    }
    return report;
  } finally {
    clearInterval(keep);
    await releaseCampaignTick(campaignId, owner, claim.generation);
  }
}

/**
 * How long a campaign stopped on a person's decision is left untouched while
 * nothing about it changes, at most (INF-6d).
 *
 * The 20-second loop ticked every BLOCKED campaign — five of them waiting on a
 * person since September — and each tick claims the campaign's tick lease,
 * heartbeats it and reads its bins, units and ledger, to learn what the rows
 * already said. A tick is worth taking when something it reads could have
 * moved: the campaign, its units, its bins, its ledger or its contract. That is
 * the watermark; the backstop re-asks anyway so nothing waits on it for ever.
 * Only PERSON-wait blockers are skipped; an AUTOMATIC one is re-examined every
 * pass, which is what it means.
 */
const PERSON_WAIT_RECHECK_MS = 10 * 60_000;
const quietBlocked = new Map<string, { mark: string; at: number }>();

async function blockedWatermark(campaign: FactoryCampaign): Promise<string> {
  const { getDb } = await import('../../db/database.ts');
  const row = await getDb().get<Record<string, string | null>>(
    `SELECT
        (SELECT updated_at FROM factory_campaigns WHERE id = ?) AS c,
        (SELECT MAX(updated_at) FROM factory_work_units WHERE campaign_id = ?) AS u,
        (SELECT MAX(updated_at) FROM bins WHERE factory_campaign_id = ?) AS b,
        (SELECT MAX(at) FROM factory_events WHERE campaign_id = ? AND kind NOT IN (?, ?)) AS e,
        (SELECT MAX(created_at) FROM factory_contract_amendments WHERE change_request_id = ?) AS a`,
    // The finished record and a delivery observation report a stop; neither can
    // end one, so neither may wake a campaign that is waiting on a person.
    [
      campaign.id,
      campaign.id,
      campaign.id,
      campaign.id,
      FACTORY_EVENT_KINDS.objectiveFinished,
      FACTORY_EVENT_KINDS.deliveryObserved,
      campaign.changeRequestId,
    ],
  );
  return ['c', 'u', 'b', 'e', 'a'].map((key) => row?.[key] ?? '').join('|');
}

async function quietlyBlocked(campaign: FactoryCampaign, now: number): Promise<boolean> {
  if (campaign.state !== 'BLOCKED' || !campaign.blockerKind) return false;
  const { BLOCKER_WAIT } = await import('./line.ts');
  if (BLOCKER_WAIT[campaign.blockerKind]?.wait === 'AUTOMATIC') return false;
  const seen = quietBlocked.get(campaign.id);
  if (!seen || now - seen.at >= PERSON_WAIT_RECHECK_MS) return false;
  return seen.mark === (await blockedWatermark(campaign));
}

/** Forget what was seen, for a test that drives the loop by hand. */
export function resetQuietBlocked(): void {
  quietBlocked.clear();
}

/** Every live remote campaign, one tick each. What a scheduled dispatcher calls. */
export async function tickAllRemoteCampaigns(
  /*
   * `projectIds` narrows the pass to those projects and skips the finished-
   * campaign outcome pass. A worker's empty check-in derives here inside its
   * own MCP call, under a client timeout Brain does not choose (§20); it must
   * not pay for every other person's campaign and their forge calls.
   */
  scope: { projectIds?: ReadonlySet<string> } = {},
): Promise<RemoteTickReport[]> {
  const reports: RemoteTickReport[] = [];
  for (const campaign of await listLiveCampaigns()) {
    if (campaign.executionMode !== 'REMOTE') continue;
    if (scope.projectIds && !scope.projectIds.has(campaign.projectId)) continue;
    const now = Date.now();
    if (await quietlyBlocked(campaign, now).catch(() => false)) continue;
    try {
      const ticked = await tickRemoteCampaign(campaign.id);
      reports.push(ticked);
      const after = await getCampaign(campaign.id);
      if (after && after.state === 'BLOCKED') {
        quietBlocked.set(campaign.id, { mark: await blockedWatermark(after), at: now });
      } else {
        quietBlocked.delete(campaign.id);
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      reports.push(
        empty(campaign.id, campaign.projectId, campaign.state, campaign.state, `the tick threw: ${message}`),
      );
      /*
       * And a row, because the report above is read by nobody: the loop keeps
       * only whether anything was created, and ends in `.catch(() => undefined)`.
       * A campaign whose tick throws on every pass — a manifest Brain itself
       * refuses, a statement that fails in one dialect — otherwise goes on
       * reading as the last stage it reached while nothing happens, which is the
       * silence this factory keeps correcting. Recording it must not become the
       * second failure, so it is best-effort.
       */
      await recordTickFailure(campaign.id, message).catch(() => undefined);
    }
  }

  /*
   * A finished campaign is not live, so the loop above never reaches it again
   * — and it is exactly the campaign whose writeback still has work to do: a
   * workstream filed against it after it finished has no PULL_REQUEST
   * attestation, and a pull request somebody merged afterwards has nobody
   * asking the forge. `listCampaignsPendingOutcome` already says which ones,
   * and the local `tickAllCampaigns` has always read it; this plane did not, so
   * in production the merge observer ran for nobody and a merged request went
   * on being shown to its owner as one to merge. Each call is idempotent by its
   * own rows, and a failure is recorded rather than taken down with the pass.
   */
  if (scope.projectIds) return reports;
  const pending = await listCampaignsPendingOutcome().catch(() => []);
  for (const campaign of pending) {
    if (campaign.executionMode !== 'REMOTE') continue;
    try {
      await recordCampaignOutcome(campaign.id);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      await recordTickFailure(campaign.id, `the outcome writeback threw: ${message}`).catch(() => undefined);
    }
  }
  await sweepFinishedObjectives().catch((error: unknown) => {
    console.warn('[factory] the finished-objective sweep failed:', (error as Error).message);
  });
  return reports;
}

/* ------------------------------------------------------------------------- */
/* Delivery and the one finished record                                       */
/* ------------------------------------------------------------------------- */

/** How often the delivery observation and finished-record sweep runs. */
const FINISHED_SWEEP_EVERY_MS = 2 * 60_000;
let finishedSweptAt = 0;
/** Campaign id → what it looked like when its outcome was last judged. */
const finishedJudged = new Map<string, string>();

/** Tests: forget the sweep's throttle and memo. */
export function resetFinishedSweep(): void {
  finishedSweptAt = 0;
  finishedJudged.clear();
}

/** The finished campaigns whose delivery the sweep observes: COMPLETE, and CANCELLED (a retired one another request may carry). */
export function deliverySweepable<T extends { state: string }>(campaigns: readonly T[]): T[] {
  return campaigns.filter((one) => one.state === 'COMPLETE' || one.state === 'CANCELLED');
}

/**
 * Observe what happened to finished campaigns' pull requests and record, once,
 * every objective that reached an end (`delivery.ts`). A campaign is judged
 * again only when its row or its delivery changed, so a quiet backlog costs one
 * indexed read per campaign every two minutes and no forge call it does not need.
 */
export async function sweepFinishedObjectives(now = Date.now()): Promise<{ noted: string[] }> {
  if (now - finishedSweptAt < FINISHED_SWEEP_EVERY_MS) return { noted: [] };
  finishedSweptAt = now;
  const { campaignsAwaitingDelivery, observeDeliveries, noteObjectiveOutcome } = await import('./delivery.ts');
  const campaigns = await campaignsAwaitingDelivery();
  // A retired campaign another request carried (`recordDeliveredBy --campaigns`) is watched too:
  // filtered to COMPLETE here, it never read LIVE and its dependents never started (2026-11-16).
  // `observeDeliveries` itself skips any campaign with neither its own request nor a carrier.
  const { changed } = await observeDeliveries(deliverySweepable(campaigns));
  const changedSet = new Set(changed);
  const noted: string[] = [];
  for (const campaign of campaigns) {
    const mark = campaign.updatedAt;
    if (!changedSet.has(campaign.id) && finishedJudged.get(campaign.id) === mark) continue;
    try {
      const record = await noteObjectiveOutcome(campaign);
      if (record) noted.push(campaign.id);
      finishedJudged.set(campaign.id, mark);
    } catch (error) {
      await recordTickFailure(campaign.id, `the finished record threw: ${(error as Error).message}`).catch(() => undefined);
    }
  }
  return { noted };
}

/** How long one tick-failure message is kept to a single row. */
const TICK_FAILURE_REPEAT_MS = 60 * 60 * 1000;

/**
 * Record that a campaign's tick threw — once per distinct message per hour.
 *
 * A throw that repeats every twenty seconds would otherwise write four thousand
 * identical rows a day, and a ledger that noisy is one nobody reads. A different
 * message is a different fact and is always written; the same one is written
 * again after an hour, so a failure that is still happening still shows as
 * current rather than as history.
 */
export async function recordTickFailure(campaignId: string, message: string): Promise<boolean> {
  const bounded = message.slice(0, 800);
  const events = await listFactoryEvents(campaignId, {
    kinds: [FACTORY_EVENT_KINDS.tickFailed],
    limit: 5000,
  });
  const last = events.at(-1);
  if (
    last &&
    (last.detail as { message?: unknown }).message === bounded &&
    Date.now() - Date.parse(last.at) < TICK_FAILURE_REPEAT_MS
  ) {
    return false;
  }
  await recordFactoryEvent({
    campaignId,
    kind: FACTORY_EVENT_KINDS.tickFailed,
    evidenceClass: 'MEASURED',
    detail: { message: bounded },
  });
  return true;
}

/* ------------------------------------------------------------------------- */
/* The loop                                                                   */
/* ------------------------------------------------------------------------- */

const DEFAULT_INTERVAL_MS = 20_000;
/**
 * Whether this pass asks the dispatcher to place work now.
 *
 * A creation on this pass is one reason. The other is a line reading that says
 * executable work sits beside a free surface with nothing running or arriving:
 * a bin that became READY without being created here — a lease that expired, a
 * bin handed back, a reopened no-show, a revived intent — would otherwise wait
 * for the dispatcher's own wake, and while that wake is busy or skipped the line
 * reads waiting=1, running=0, capacity=1 indefinitely. A pass whose line reading
 * failed (`reading` null) keeps the creation-only rule, and a reading whose idle
 * bins are all stranded (no dispatcher pass can fire them) adds no pass. The dispatch itself goes
 * through the dispatcher's single-flight guard either way, so this never runs a
 * second pass beside the dispatcher's own.
 */
export function dispatchAfterLinePass(
  reports: readonly Pick<RemoteTickReport, 'created'>[],
  reading: (Pick<LineReading, 'unexplainedIdle'> & Partial<Pick<LineReading, 'executable' | 'stranded'>>) | null,
): boolean {
  if (reports.some((report) => report.created.length > 0)) return true;
  if (reading?.unexplainedIdle !== true) return false;
  // Idle bins whose only intent the dispatcher will never fire again
  // (`stranded`) are a fault for a person, not work a dispatch pass can place:
  // ask the dispatcher only when some idle bin is one it can still act on.
  if (reading.stranded && reading.executable) return reading.executable.readyBins > reading.stranded.bins;
  return true;
}

let timer: NodeJS.Timeout | null = null;
let running = false;

/**
 * Start ticking, beside the dispatcher.
 *
 * Twenty seconds because the cost of a tick with nothing to do is two small
 * queries, and the benefit of a short one is that a stage becomes available while
 * the worker that will take it is *still in its activation* — which is what makes
 * a whole campaign finish inside one hourly firing instead of one stage per hour.
 */
export function startFactoryRemoteLoop(intervalMs = DEFAULT_INTERVAL_MS): void {
  if (timer) return;
  timer = setInterval(() => {
    if (running) return;
    running = true;
    void withActivity('factory:remote-tick', () => tickAllRemoteCampaigns())
      .then(async (ticked) => {
        /*
         * The step between campaigns, on the same timer as the step between
         * stages. A campaign that finishes, blocks or delivers frees its slot on
         * this pass, and the next objective a person queued starts on it —
         * ticked here so its first bin exists before the dispatch below, rather
         * than twenty seconds later. Caught on its own: a line that cannot read
         * its queue must never stop the campaigns already running.
         */
        const reports = [...ticked];
        let reading: LineReading | null = null;
        try {
          const { runLinePass } = await import('./line.ts');
          const pass = await runLinePass();
          reading = pass.reading;
          for (const started of pass.admission.admitted) {
            reports.push(await tickRemoteCampaign(started.campaignId));
          }
        } catch {
          // The next pass reads the same rows.
        }
        /*
         * The step between a program's campaigns (§96), on the same timer: verify
         * what went live, open the smallest repair for what production disproved,
         * and queue every campaign whose dependencies are live — so a program
         * continues into its next eligible work without anybody asking. The line
         * above admits what this queues on its next pass. Caught on its own, like
         * the line: a program that cannot be read never stops a campaign.
         */
        try {
          const { tickAllProgramsIfDue } = await import('./program/loop.ts');
          await tickAllProgramsIfDue();
        } catch {
          // The next pass reads the same rows.
        }
        /*
         * Place what this tick created, now, instead of leaving it for the
         * dispatcher's own wake.
         *
         * The two loops are deliberately separate — one decides what a campaign
         * needs, the other decides who gets it — and separate loops mean their
         * intervals add up. Ten seconds is not long, but it is a wait for no
         * reason at the moment Brain has just written a READY bin, and a factory
         * campaign pays it once per stage. A dispatch pass with nothing to place
         * is two indexed reads, and one already in flight cannot double-fire:
         * every fire takes the surface with a compare-and-swap.
         */
        if (!dispatchAfterLinePass(reports, reading)) return;
        // Through the dispatcher's own guard, so this pass and the loop's never
        // run side by side over the same intents.
        const { dispatchTickIfIdle } = await import('../dispatch/loop.ts');
        await dispatchTickIfIdle({});
      })
      .catch(() => undefined)
      .finally(() => {
        running = false;
      });
  }, intervalMs);
  timer.unref?.();
}

export function stopFactoryRemoteLoop(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
