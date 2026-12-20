/**
 * Russell's loop — the thing that keeps working when nobody is watching.
 *
 * The requirement is blunt: **Russell continues while the laptop is closed.**
 * That rules out anything whose correctness depends on this process staying
 * alive, so the cycle's position, its ownership, its pause state and its bounds
 * are all rows, and a restart resumes from them.
 *
 * One tick does four things, in this order and for these reasons:
 *
 *   1. **Finish what ended.** A mission whose packet reached a terminal state
 *      is written back before anything new is considered, so a decision about
 *      what to do next is taken against what the project now knows rather than
 *      what it knew before the result landed.
 *   2. **Resume what a person answered.** An answered Needs You request is the
 *      authority arriving; acting on it is what makes the request a queue
 *      rather than a graveyard.
 *   3. **Recover what a deadline passed.** A probe still running past its
 *      deadline is ended honestly at `UNKNOWN`, so nothing waits forever on a
 *      process that died.
 *   4. **Start at most one thing.** Bounded by `max_launches_per_cycle`, which
 *      is a row an operator can lower without a deployment.
 *
 * ---------------------------------------------------------------------------
 * Why the bounds are the important part
 * ---------------------------------------------------------------------------
 *
 * Russell's own output must not become Russell's own input in an unbounded
 * chain. A completion writes a briefing, the briefing is a turn, a turn could
 * capture a candidate, a candidate could launch a mission, and that mission's
 * completion writes another briefing. Nothing in that loop is wrong on its own
 * and together it is a machine for spending an allowance on itself.
 *
 * Two things stop it, and neither of them is a model being sensible:
 *
 *   - only a `USER` turn is ever a capture source, so a `RUSSELL` turn cannot
 *     seed a candidate at all. `askedMessageFor` resolves the question a turn
 *     answers by walking back to the nearest `USER` turn, and a turn with no
 *     reachable one refuses with `NO_SOURCE_MESSAGE` rather than capturing.
 *     This is the bound that actually breaks the cycle, at its head;
 *   - one launch and one follow-on per cycle, from the row, which paces it.
 *
 * There was a third — the goal's own cumulative mission ceiling — and it is
 * gone with the lifetime quotas. Saying so rather than leaving the list at
 * three: it was never the bound doing this work, because a ceiling large
 * enough to be useful is a ceiling a runaway chain reaches anyway, and one
 * small enough to stop a runaway chain stops ordinary work first. What bounds
 * *concurrent* execution is `maxConcurrent`, which is real provider capacity
 * and is untouched.
 *
 * Hitting a bound preserves the remaining candidates for the next cycle. It
 * never drops them, and it never consumes a whole tick in one pass.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { GOAL_TIER_NONE, goalFirstSql, goalIdeaSql, goalProjectsFirst, liveGoalProjectIds } from '../goals/goalWork.ts';
import {
  CYCLE_ID,
  claimCycle,
  completeCycle,
  cycleNow,
  getCycle,
} from '../../repos/russellCycle.ts';
import {
  getHumanRequest,
  getMission,
  listAnsweredRequests,
  latestMissionForCandidate,
  markResumed,
  openRequestFor,
  renewLiveMissionReservations,
  closeStrandedWritebacks,
  setNextMission,
  transitionMission,
  withdrawRequest,
} from '../../repos/russellMissions.ts';
import { currentFragments, getOrchestration, updateOrchestration } from '../../repos/research.ts';
import { listCoverage, listRequirements } from '../../repos/reconciliation.ts';
import { getProject, listProjects } from '../../repos/projects.ts';
import { laneConfig } from '../cheap/lane.ts';
import { FEED_LOOP_CYCLE_EVENT, openFeedShortlist, proposeParsersForUnreadable, pullDueFeeds, recordFeedExtraction, screenFeedLeads, shortlistProject, type ExtractionPass, type FeedPullResult } from '../feeds/run.ts';
import { DETECTORS, type DetectorRunReport } from '../feeds/detectors.ts';
import { EVENT_GRAPH_RULES_VERSION, currentEventGraph, syncEventGraph, type EventGraphSync } from '../industry/eventGraph.ts';
import { constructFromGraph, missingLinkQuestions, type MissingLinkQuestion } from '../cash/construct.ts';
import { checkDueSites, mapNextMetro } from '../feeds/sites.ts';
import { runDetectors } from '../feeds/detectors.ts';
import { frontierIsDue, refreshFrontier } from './frontier.ts';
import {
  dispatchInquiry,
  pendingInquiries,
  runningInquiries,
  settleInquiry,
} from './inquiry.ts';
import { recordEvent } from '../../repos/events.ts';
import {
  createCandidate,
  getCandidate,
  overriddenWithoutSpec,
  deriveMissionSpecReady,
  recordJudgment,
} from '../../repos/russellCandidates.ts';
import { getDb } from '../../db/database.ts';
import { cancelWork, listWorkItemsForOrchestration } from '../../repos/workQueue.ts';
import { completeProbe, listExpiredProbes } from '../../repos/russellProbes.ts';
import { openProbe, runProbe } from './probe.ts';
import { GENERAL_LIGHT_PROBE_V1 } from './probeEnvelope.ts';
import { reconcileBins, reopenParkedBin } from '../bins/service.ts';
import { reconcileWorkerOwnership } from '../identity/ownership.ts';
import { getBin } from '../../repos/bins.ts';
import {
  handoffCandidates,
  routeAuditedDocument,
  type HandoffOutcome,
} from '../audit/handoff.ts';
import { reconcileIntegrityReopens } from '../audit/integrityReaudit.ts';
import { listOpenReopens } from '../../repos/auditReopens.ts';
import { TERMINAL_ORCHESTRATION } from '../research/outcome.ts';
import {
  concludeUnworkablePackets,
  revisitStandingVerificationAfterStartup,
  reconcileArguedAuditRoles,
  reconcileTerminalPackets,
} from '../research/packetRunner.ts';
import { reconcileRetrospectives } from '../research/intelligence/retrospective.ts';
import { recoverFilingFailures, type FilingRecovery } from '../research/synthesisRecovery.ts';
import { resumeJudgeParkedPackets, type JudgeRoundResult } from '../research/judgeRound.ts';
import {
  recoverReachableFragments,
  type AutomaticSurfaceRecovery,
} from '../research/surfaceRecovery.ts';
import { recoverExecutionLineage } from '../dispatch/lineageRecovery.ts';
import { recomputeProject } from '../stateEngine.ts';
import {
  alignMissionLinks,
  missionsWithStaleLinks,
  reconcileCompletedMission,
} from './completionLinks.ts';
import { outcomeOf, writeBack } from './writeback.ts';
import { launch, repairLaunches, researchMissionSlots, researchMissionSlotsByProject, type LaunchInput } from './launch.ts';
import { applyTurn } from './turn.ts';
import {
  applyDeclaredLaunchOrdinals,
  askArchive,
  judgeCandidate,
  specifyOverriddenCandidate,
} from './planning.ts';
import { resumeParkedAcrossProjects } from './resumeParked.ts';
import { promoteEligibleClaims } from '../../repos/sharedFindings.ts';
import { classifyInfraFailure, withActivity } from '../../db/infra.ts';
import { compileMission } from './compiler.ts';
import { specificationKey } from './launch.ts';
import {
  JUDGE_ROUND_STALL_PREFIX,
  concludeAbandonedParks,
  restoreWronglyConcludedParks,
  parkStoppedMissions,
  unparkResolvedMissions,
  reaskRefusedPlans,
  reopenAnswered,
  resumeAnsweredRequest,
} from './needsHuman.ts';
import type { RussellHumanRequest } from '../../domain/types.ts';
import { parseJson } from '../../repos/util.ts';
import { cashNow, getCashMode, recordCashEvent } from '../../repos/cashMode.ts';
import { launchableUnderCashMode } from '../cash/lifecycle.ts';
import { runDiscovery } from '../cash/discovery.ts';
import { runIndustryKernel as runProjectIndustryKernel } from '../industry/kernel.ts';
import { SYSTEM_COMMERCIAL_PROJECT_ID } from '../../domain/systemCommercialScope.ts';
import { industryRoundForCandidate } from '../../repos/industry.ts';
import { systemCommercialRoundEnvelope } from '../industry/standingDispatch.ts';
import { getActiveSystemCommercialDiscoveryGrant, provisionSystemCommercialDiscoveryAuthority } from '../industry/systemCommercialAuthority.ts';
import { systemCommercialDiscoveryEnabled } from '../industry/systemCommercialControl.ts';
import { runLaborKernel } from '../labor/kernel.ts';
import { runManufacturingKernel } from '../manufacturing/kernel.ts';
import { runDealflowKernel } from '../dealflow/kernel.ts';
import { runPuzzleKernel } from '../puzzle/kernel.ts';
import { operate } from '../cash/operate.ts';
import { withGoalLimitsMemo } from '../cash/worthResearching.ts';
import { releaseUnworthyResearch, retireMarketplaceListings, type ListingsRetired } from '../cash/retireListings.ts';
import { retireUnjudgeableBins } from '../bins/retireUnjudgeable.ts';
import { getAudit } from '../../repos/audits.ts';
import { RESEARCH_JUSTIFYING_GAPS } from '../../domain/types.ts';
import type { RussellCandidate, RussellMission, RussellVisibility } from '../../domain/types.ts';

/** How often the loop wakes when nothing else has woken it. */
/** Fresh ideas one launch pass may start into free research slots (§98). */
export const SLOT_FILL_PER_TICK = 5;
/** At most this many a launch pass, past `SLOT_FILL_PER_TICK` only while `LAUNCH_FILL_BUDGET_MS` lasts. */
export const SLOT_FILL_MAX_PER_TICK = 30;
/** How long one launch pass keeps filling free slots past the floor. */
export const LAUNCH_FILL_BUDGET_MS = 30_000;

export const RUSSELL_TICK_MS = 30_000;

/** How often the tick re-walks missing execution lineage. A backlog, not a tick concern. */
export const LINEAGE_RECOVERY_INTERVAL_MS = 15 * 60_000;
let lastLineageRecoveryAt = 0;
/** Test seam: forget when lineage was last recovered. */
export function resetLineageRecoveryThrottle(): void {
  lastLineageRecoveryAt = 0;
}

import { advanceSources } from '../capability/extraction.ts';
import { runDesignKernel } from '../design/kernel.ts';
import { advanceCapabilityPackets } from '../realize/advance.ts';
import { advanceGoals, type GoalTickReport } from '../goals/tick.ts';
import { activateGoalSprints } from './goalSprint.ts';
import { advanceGoalPlans, GoalReadsFailedError } from '../goals/plan.ts';
import { advanceObjectivePlans } from '../goals/objectivePlan.ts';
import { goalPlanningRuntime, observeRussellPass, observeRussellPhase, observeRussellTick } from '../planning/planningMeter.ts';
import { advanceResearchGoals, type GoalContinuationReport } from '../research/goalContinuation.ts';
import { scanIfStale } from '../selfmodel/refresh.ts';
import { watchIdleOnTick } from '../engineering/watchdog.ts';
import { databasePressure, SHEDDING_THROTTLE_INTERVAL_MS, throttleUnderPressure } from '../../db/pressure.ts';
import { withArchiveMemo } from '../reconcile/coverage.ts';
import { runMemoryPass, type MemoryPassReport } from '../memory/pipeline.ts';

export interface TickReport {
  /**
   * What the goal tick did to the work goals own: holds placed and released,
   * bins re-prioritized, positions that moved. Optional because a tick that
   * could not read the goals leaves it out rather than reporting zeros.
   */
  goals?: GoalTickReport;
  /** What the historical-memory pass did (docs/HISTORICAL-MEMORY.md); absent when it did not run. */
  memory?: MemoryPassReport;
  /** What the research-goal continuation pass did; absent when it could not run. */
  researchGoals?: GoalContinuationReport;
  ran: boolean;
  /**
   * Every pass that threw on this tick, by name, with what it threw.
   *
   * A pass is its own failure domain. The tick used to run every pass inside
   * one `try`, so a statement timeout in the first one — the shared-findings
   * promotion, on a busy database — ended the tick before anything after it
   * ran, and because the next tick began at the same pass, the research-goal
   * continuation, the launch step and every reconciliation below it never ran
   * again. One slow pass froze the whole chain. Now a failure is recorded
   * here and on the cycle row, and every independent pass after it still
   * gets its turn; the failed one is simply asked again next tick, because
   * every pass derives from rows and is idempotent by them.
   */
  passFailures: { pass: string; error: string }[];
  /**
   * Optional passes this tick did not start because the database was under
   * pressure (`db/pressure.ts`). Not failures: each derives from rows, so the
   * first tick back at NORMAL does exactly what this one would have.
   */
  deferred?: string[];
  /** Why it did not run, when it did not. An ordinary outcome, not an error. */
  skipped: string | null;
  generation: number | null;
  wroteBack: string[];
  /** A Needs You request a person answered, put back into play. */
  resumed: string[];
  /**
   * Ideas parked for want of a standing authority, put back now that one
   * covers RESEARCH on their project — every project except one running Cash
   * Mode, whose own `cashDiscovery` entry already reports this for its own
   * sprint (`resumeAuthorityParkedCandidates`, called from `runDiscovery`).
   * Not the same fact as `resumed` above: that is a Needs You request
   * answered; this is a park `judgeCandidate` recorded coming back into the
   * ordinary judgment queue. See docs/STEP-12B-BACKLOG.md.
   */
  authorityResumed: { candidateId: string; projectId: string; previousReason: string | null }[];
  expiredProbes: string[];
  /** Probes opened and run to a verdict this tick. */
  probed: string[];
  /** Turn bins whose proposal was applied and whose pending turn now reads. */
  answered: string[];
  /**
   * Missions retired because they ran on a specification this build no longer
   * produces, each with the idea it was recompiled for.
   *
   * Recovery, not repair: the row keeps its state and its reason, and the idea
   * is not charged an attempt for a defect in the planning that created it.
   */
  recovered: { missionId: string; candidateId: string }[];
  /**
   * Integrity reopens settled this tick: re-audited to a fresh verdict, or
   * superseded because the document is no longer the bytes the finding was
   * about. Never the same outcome, because they do not mean the same thing.
   */
  integrityReopens: { resolved: string[]; superseded: string[] };
  /**
   * The self-expansion kernel's own advance, fleet-wide.
   *
   * Beside the other reconciliations here for the same reason they are: it is
   * derived from rows, it reaches whatever is already stranded, and it survives
   * a tick that died halfway. Without it `advanceSources` would run only when
   * an operator typed a command — which is the *mechanism nothing calls* defect
   * this file records five times, committed a sixth.
   */
  capability: {
    dispatched: number;
    settled: number;
    audited: number;
    promoted: number;
    recovered: number;
    /** Set when the self-model was re-read because the last one had gone stale. */
    selfModelDrift: number | null;
    /**
     * What one pass over the live realization packets did.
     *
     * `advanceSources` stops at the registry: a blueprint becomes a canonical
     * definition without anybody typing anything, and then everything after it
     * — deriving the gaps, asking the world, moving the dimensions, compiling
     * the contract — waited for an operator to run six commands in order. A
     * mechanism whose only caller is somebody's memory is not a mechanism.
     *
     * Every transition it performs is the identical function the CLI calls, so
     * the two cannot drift; what this owns is the ordering and where to stop.
     */
    packets: {
      /**
       * Packets opened this tick, which until now was a command.
       *
       * Nothing opened a packet for a faculty that had just become canonical,
       * so the walk below had an empty list to walk for ever — and both
       * functions that could have done it carry a comment naming the tick as
       * their caller. One per pass, in the blueprint's own order.
       */
      opened: string[];
      considered: number;
      advanced: number;
      questionsRaised: number;
      changeRequests: string[];
      failed: number;
    };
  };
  /**
   * The design kernel's pass, fleet-wide.
   *
   * Three things, and not the fourth: judged reviews read back, closed cycles
   * learned from, and one pass of the proactive expansion loop. Rendering is
   * deliberately absent — a capture needs a headless browser and a running
   * product, and the deployed Brain has neither, so a tick that tried would
   * either fail every pass or quietly decide a surface was fine. See
   * `services/design/kernel.ts`.
   */
  design: {
    ingested: number;
    learned: number;
    expansionsOpened: number;
    expansionsSettled: number;
    problems: string[];
  };
  /**
   * Ideas the project's own archive already answered, judged and parked without
   * anything being dispatched. §13's default outcome, and the cheapest one.
   */
  answeredByArchive: string[];
  /**
   * Ideas the archive did not answer, judged and specified this tick.
   *
   * It used to mean "now with a worker reading them", because judging an idea
   * dispatched a planning bin. There is no bin: the specification is compiled
   * in the same call, so this is the list of ideas that got one.
   */
  planning: string[];
  launched: string[];
  /**
   * Candidates left queued because they asked for a stronger audit separation
   * than the fleet can currently supply, each with the exact missing
   * capability. A park, not a failure: nothing is spent, nothing else is
   * affected, and the next tick asks again — so registering the missing
   * account, worker or Routine resumes it with nobody involved.
   */
  parked: { candidateId: string; reason: string }[];
  /**
   * Missions whose packet is terminal but whose filed document is not linked
   * yet, so the writeback is deliberately left for a later tick rather than
   * spent on a sentence assembled from the row.
   */
  awaitingFiling: string[];
  /**
   * Documents routed to the layer their own audit said owns them, and the
   * packets re-opened to be judged there.
   *
   * The consumer OTHER_LAYER never had. A classification whose whole meaning is
   * "a different layer owns this" was recorded faithfully and read by nothing,
   * so a mis-filed document stayed mis-filed and its packet asked a person a
   * question the rows had already answered.
   */
  handedOff: { auditId: string; documentId: string; toLayerId: string; canonicalName: string }[];
  /**
   * Audits that named an owner Brain would not act on, with the word for why.
   *
   * Reported rather than silent, because "no handoff happened" and "a handoff
   * was refused because two layers were named" are different facts with
   * different remedies — and the second is the one a person is actually for.
   */
  handoffRefused: { auditId: string; refusal: string }[];
  /** A routed packet whose bin could not be put back to work, and why. */
  binReopenRefused: { binId: string; refusal: string }[];
  /**
   * Bins that had run out of assignments with nobody holding them, turned into
   * one decision with the reason attached.
   *
   * `reconcileBins` has always been able to do this and nothing in the running
   * server ever called it — it was reachable only from the operator script. So
   * an exhausted bin sat `READY`, undispatchable and unescalated, and the
   * packet under it waited for a worker that could never be sent. §24 again: a
   * mechanism nothing calls is not a mechanism, and this is the producer it
   * was missing.
   */
  escalatedBins: { binId: string; reason: string }[];
  /**
   * Missions that had already written back against links naming a superseded
   * audit round, repointed at what their packet actually produced.
   *
   * A correction, not a re-run: no audit, claim, document or message changes,
   * and the knowledge the mission promoted is re-anchored rather than written
   * again. Selected from rows, so it reaches a mission written back long before
   * this existed, and performing it is what stops it being selected again.
   */
  linksReconciled: { missionId: string; corrections: string }[];
  /**
   * Missions whose links are stale and could not be corrected yet, with the
   * word for why. Reported rather than silent: the case this exists for is a
   * re-opened audit round that is not finishing, and a repeated line here is
   * how somebody would find out.
   */
  linksUnreconciled: { missionId: string; refusal: string }[];
  /**
   * Audit passes whose executing account was recovered from the routing rows.
   *
   * `worker_sessions` only observes forward, so every activation that arrived
   * before it existed left `research_passes.executor_account_id` null — on
   * genuinely independent audits as much as anything else. Recovered here only
   * where the dispatch Brain sent establishes it, never from the static
   * binding, and never over a value already recorded.
   */
  lineageRecovered: { passId: string; accountId: string }[];
  /** Sessions the routing rows could not settle, with the word for why. */
  lineageUnresolved: { sessionRef: string; reason: string }[];
  /**
   * Terminal packets that still held claimable work, and how much was retired.
   *
   * A finished packet with a `QUEUED` or `LEASED` item is work a worker can
   * still be sent for, on a question that is already settled. Nothing advanced
   * a packet that had already finished, so nothing ever cleared it.
   */
  retiredPacketWork: { orchestrationId: string; retired: number }[];
  /** Syntheses reissued because Brain itself could not file them. See `recoverFilingFailures`. */
  filingRecoveries: FilingRecovery[];
  /**
   * Packets parked on a judge's PATCH or MORE_RESEARCH, resumed or named as a person's. See `judgeRound.ts`.
   *
   * This list is the tick's own reading and is not kept: the timer drops the
   * report. The durable, countable record of the sweep's screening is the
   * `RESEARCH_BRANCH_RETIRED` project event `recordScreen` appends once per
   * judged audit, with `decidedBy` the judge-round actor, its criterion and
   * its reason — count those rows, not a field on this report. The coordinator
   * does (`readResearchScreens`, `summarizeScreens`): the research glass ball
   * reports them as its screening figure.
   */
  judgeRounds: JudgeRoundResult[];
  /** Fragments recovered (or refused) because a probe later read their blocking host. See `recoverReachableFragments`. */
  surfaceRecoveries: AutomaticSurfaceRecovery[];
  /** Campaigns whose lessons were written this tick. See `retrospective.ts`. */
  researchLessons: { orchestrationId: string; lessons: number }[];
  abandonedParks: { orchestrationId: string; missionId: string; missionState: string }[];
  /** Parks put back after being cancelled while a reopen was their asker. */
  restoredParks: { orchestrationId: string; reopenId: string }[];
  /**
   * Follow-on ideas created from a mission that finished and filed.
   *
   * An idea, not a mission. It is judged against the archive on a later step
   * exactly like anything else, so a follow-on the parent's own report already
   * answered costs nothing and never launches.
   */
  followOns: { missionId: string; candidateId: string }[];
  /**
   * Parents that learned their follow-on's mission id this tick, which is what
   * `russell_missions.next_mission_id` has always meant and what, until now,
   * nothing wrote.
   */
  linkedNext: { missionId: string; nextMissionId: string }[];
  /**
   * Missions parked at a decision a person has to make, each with the packet's
   * own recorded reason. A park, not a failure: the work is intact and the
   * answer resumes the same mission.
   */
  needsHuman: { missionId: string; requestId: string; waitingOn: string }[];
  /**
   * Answers that could not be carried out, left `ANSWERED` rather than marked
   * resumed. A decision recorded as acted-on that was not is worse than a
   * visible backlog.
   */
  unresolvedAnswers: { requestId: string; reason: string }[];
  /**
   * Answers withdrawn because their mission had already left NEEDS_HUMAN, so no
   * answer could apply and nothing was left for a person to decide. Each is
   * also in `unresolvedAnswers` (it was not carried out); this says it is
   * finished rather than re-asked.
   */
  withdrawnMootAnswers: { requestId: string; missionState: string | null; reason: string }[];
  /** Research parks Brain answered under the standing grant (§80). */
  routineDecisions: { requestId: string; missionId: string | null; choice: string | null; reason: string }[];
  /**
   * Budget holds pushed out because their mission is still alive. A silence
   * here beside a running mission means its hold is about to lapse and refund
   * the owner's allowance by the passage of time.
   */
  renewedReservations: string[];
  /**
   * Projects whose Discovery Frontier was re-read this tick, with what changed.
   *
   * §12's loop opens with *observe, then update understanding*, and the
   * frontier is that reading: where a project's understanding runs out. It is
   * refreshed here rather than only when somebody opens the page, because
   * "Brain should continue operating without the site being open" is exactly
   * the property a read-path-only derivation would not have.
   *
   * It creates nothing and spends nothing. Turning a frontier item into work
   * still goes through the ordinary judgment, coverage check and standing
   * authority — a loop that queued research from its own observation would be
   * Brain creating its own work.
   */
  frontier: { projectId: string; observed: number; resolved: number }[];
  /**
   * Asked discovery lenses carried to a worker and read back this tick.
   *
   * Counted rather than listed: the question is whether the path moved, and a
   * list of inquiry ids in a tick report would be a second place to look for
   * something `listInquiries` already answers per project.
   */
  lensInquiries: { dispatched: number; settled: number };
  /**
   * Each active sprint's discovery step: buckets opened, openings filed.
   *
   * Reported by id rather than counted, because "which bucket" is the thing a
   * person asks when a sprint looks quiet, and a count cannot answer it.
   */
  cashDiscovery: {
    projectId: string;
    opened: string[];
    harvested: string[];
    /** True on the one tick that wrote the sprint's discovery authorization. */
    authorized: boolean;
    /** Ideas that had parked for want of it and are back in the ordinary queue. */
    resumed: string[];
    /** Pieces whose kind of opening was read back from their own source claim. */
    signalled: string[];
  }[];
  /**
   * What each sprint's operating pass did about what its pieces need.
   *
   * `resumed` counts only the continuations that actually moved something. A
   * continuation that ran and found nothing to resume is recorded on the need
   * itself, where the note says which it was — the distinction is the point,
   * so it must not be flattened into "it ran".
   */
  /**
   * What the industry kernel did: which questions it opened and why, and what
   * the finished ones added to the map.
   *
   * `why` travels with the round because the allocator is a pure function over
   * a snapshot that has since moved — `services/dispatch/router.ts`' promise,
   * kept: "why did Brain research this" resolves to a sentence written when it
   * was decided rather than to a re-run against a different database.
   */
  industryKernel: {
    projectId: string;
    opened: { purpose: string; roundId: string; why: string }[];
    subjects: string[];
    constraints: string[];
    capital: string[];
    settled: string[];
  }[];
  /**
   * What the labor kernel did: what the portfolio produced, what Brain could
   * settle from its own rows, what it asked and why, and what came back.
   *
   * `decided` carries both the layer and the reason, because a task that
   * became Brain's and a task whose human role was finally established are two
   * different events and a count of "decisions" would read as one.
   */
  laborKernel: {
    projectId: string;
    opened: { purpose: string; roundId: string; why: string }[];
    workflows: string[];
    tasks: string[];
    decided: { taskId: string; layer: string; reason: string | null }[];
    answers: string[];
    options: string[];
    settled: string[];
  }[];
  /**
   * What the manufacturing kernel did: which questions it opened and why, and
   * what the finished ones added to the ladder.
   *
   * `capabilitiesHeld` is deliberately absent from this report, and its absence
   * is the point: nothing a tick does can change it. A capability this company
   * holds is recorded by a person, and no pass, claim or round reaches that
   * column — so a field here would be a number that never moved for a reason a
   * reader could not see.
   */
  manufacturingKernel: {
    projectId: string;
    opened: { purpose: string; roundId: string; why: string }[];
    categories: string[];
    capabilities: string[];
    edges: string[];
    evidence: string[];
    settled: string[];
  }[];
  /**
   * What the cross-border dealflow kernel did: what it filed from finished
   * rounds, what it paired, what it promoted into the portfolio, and what it
   * asked next and why.
   *
   * `why` travels with the round for `industryKernel`'s exact reason — the
   * allocator is pure over a snapshot that has since moved, so the sentence
   * has to be the one written when the decision was made.
   */
  dealflowKernel: {
    projectId: string;
    opened: { purpose: string; roundId: string; why: string }[];
    parties: string[];
    requirements: string[];
    costs: string[];
    structures: string[];
    paired: string[];
    promoted: string[];
    settled: string[];
  }[];
  /**
   * What the puzzle kernel did: what it filed, what it made and proved, what
   * it compiled, what it promoted, and what it asked next and why.
   *
   * `made` and `refused` are both counted, and `blocked` names the systems
   * that stopped. A batch whose failures crossed the defect ceiling is the
   * most useful thing in this report — it says a generator is wrong while
   * there is still something to fix — and reporting only what was made would
   * hide exactly the condition that ceiling exists to catch.
   */
  puzzleKernel: {
    projectId: string;
    opened: { purpose: string; roundId: string; why: string }[];
    formats: string[];
    demand: string[];
    routes: string[];
    economics: string[];
    constraints: string[];
    systems: string[];
    made: number;
    refused: number;
    blocked: { masterId: string; why: string }[];
    compiled: string[];
    promoted: string[];
    settled: string[];
  }[];
  /** Freelance-marketplace listings put away with their research, per project, when any were. */
  listingsRetired: ({ projectId: string } & ListingsRetired)[];
  /** Live bins whose contract has no evaluator, retired. */
  unjudgeableBinsRetired: string[];
  cashOperations: {
    projectId: string;
    needsRaised: string[];
    needsSettled: string[];
    resumed: string[];
    dependentWork: string[];
    /** Needs whose research came back and reached the card it was raised for. */
    cardsAnswered: string[];
    /** Pieces Brain formed a commercial view about, as recommendations. */
    termsProposed: string[];
    /**
     * Deep dives this pass started, and the ones it moved.
     *
     * `runValidations` has always returned both and the report read neither —
     * the same "returned four facts and read two" shape `runDiscovery` had, and
     * the reason it matters is diagnostic rather than cosmetic: a tick whose
     * only effect was starting the qualification of an opening would have
     * reported silence, which is indistinguishable from a tick that did
     * nothing.
     */
    validationsStarted: string[];
    validationsSettled: string[];
    /**
     * Monetization possibilities added, and positions that moved.
     *
     * Reported for the same diagnostic reason the two lines above it are: a
     * tick whose only effect was giving a new discovery its complete
     * possibility space would otherwise have reported silence, which is
     * indistinguishable from a tick that did nothing. A pass over an unchanged
     * ledger genuinely reports nothing, because nothing was written.
     */
    monetizationPathsAdded: string[];
    monetizationMoved: number;
  }[];
  /** Claims this pass promoted into the Brain-wide shared pool. */
  sharedPromoted: string[];
  /**
   * Ideas given the launch rank their own envelope declares.
   *
   * Only ever the ones judged before that rank existed: the guard is
   * `ordinal IS NULL`, so this empties out once it has caught up and a silence
   * here means there is nothing left to rank.
   */
  ranked: string[];
  /** True when a bound stopped the tick short, with work preserved. */
  bounded: boolean;
}

/** The resume's own sentence for an answer whose mission left NEEDS_HUMAN. */
const MISSION_LEFT_NEEDS_YOU = 'the mission moved out of Needs You before the answer could be applied';

/**
 * An answer that was not carried out — always an unresolved answer of this
 * cycle — which `reopenAnswered` either withdraws (its mission is no longer
 * waiting on it) or puts back in front of the person. Read back which, so a
 * withdrawn card is also reported as moot: finished, not re-asked.
 */
async function settleUnresolvedAnswer(
  report: Pick<TickReport, 'unresolvedAnswers' | 'withdrawnMootAnswers'>,
  request: RussellHumanRequest,
  reason: string,
): Promise<void> {
  report.unresolvedAnswers.push({ requestId: request.id, reason });
  await reopenAnswered(request, reason);
  const after = await getHumanRequest(request.id);
  if (after?.state === 'WITHDRAWN') {
    const mission = request.missionId ? await getMission(request.missionId) : null;
    report.withdrawnMootAnswers.push({ requestId: request.id, missionState: mission?.state ?? null, reason });
  }
}

/** The event one observe→structure→connect→derive→reason→codify→act cycle over the feeds is recorded under (ALGO-19-4). */
export const FEED_LOOP_EVENT = FEED_LOOP_CYCLE_EVENT;

/** What one cycle of the feed loop did, stage by stage, read back from the owners that did it. */
export interface FeedLoopCycle {
  /** Observe: what the due sources returned this tick (`pullDueFeeds`). */
  observe: { sources: number; fetched: number; inserted: number; duplicates: number; incremental: number; failed: number };
  /** Structure: the deterministic extraction pass over items stored since its cursor (`recordFeedExtraction`). */
  structure: {
    cursor: ExtractionPass['cursor'] | null;
    items: number;
    readable: number;
    facts: number;
    contested: number;
    stale: number;
    /** What the pass handed Connect: graph facts from its records, how many were new, neighborhoods recomputed. Null when the graph could not take them. */
    graph: { facts: number; added: number; affected: number } | null;
  } | null;
  /** Connect: the event graph brought up to the durable detection and item rows (`syncEventGraph`); records Structure already handed it are duplicates here. */
  connect: { read: number; added: number; removed: number; recomputed: number; facts: number; hypotheses: number; cursor: EventGraphSync['cursor'] } | null;
  /** Derive: graph hypotheses joined with the structures they can be paid through, pruned on hard constraints (`constructFromGraph`). */
  derive: {
    hypotheses: number;
    kept: number;
    pruned: number;
    top: { key: string; structure: string; rule: string; missingConditions: number }[];
    /**
     * The missing-link questions the ranking implies (`missingLinkQuestions`), ranked by what an answer
     * would move. The feed shortlist reads them from this row and puts them to research (Act).
     */
    questions: MissingLinkQuestion[];
  } | null;
  /** Reason selectively: only what code could not read is batched for a model; everything else stayed with code. */
  reason: { batches: number; items: number; readByCode: number };
  /** Codify: each installed rule, its mode this pass and why, and any repair it filed for the improvement loop. */
  codify: { rule: string; mode: string; modeReason: string; signals: number; created: number; extended: number; proposed: string | null }[];
  /**
   * Codify, from this loop's own Reason stage: sources whose records code could not read this pass,
   * registered with the improvement loop as a parser for Factory to write (`proposeParsersForUnreadable`).
   */
  parsersProposed: string[];
  /** Reproducibility: the rule versions every stage ran under. */
  versions: { graphRules: number; detectors: string[] };
  /** Stage failures, each its own; a failed stage never stops the stages after it. */
  errors: string[];
  at: string;
}

/**
 * One cycle of the feed loop through the owners that already exist (ALGO-19-4):
 * observe (`pullDueFeeds`, passed in), structure (`recordFeedExtraction`),
 * connect (`syncEventGraph`), derive (`constructFromGraph`, then
 * `missingLinkQuestions` over its ranking), reason (the extractor's needsModel
 * batches, which the free-model screen takes first and nothing else), codify
 * (`runDetectors`' mode decisions and repair proposals, passed in, and
 * `proposeParsersForUnreadable` over what this pass's code could not read) and
 * act (this record, which `openFeedShortlist` reads on the same tick: its
 * missing-link questions go to research in the next shortlist round).
 *
 * Before this the scheduled tick pulled and ran the detectors, but extraction
 * ran only when a shortlist round was being opened, and the graph and its
 * construction only inside a goal's plan read; no scheduled path chained them.
 * Each stage reads incrementally from its own cursor, so an unchanged tick
 * recomputes nothing and records nothing. Every construction stays a
 * hypothesis: the loop approves and spends nothing itself, and what it hands
 * research goes through the shortlist's own discovery gate.
 */
export async function runFeedLoopCycle(
  projectId: string,
  input: { pulled: readonly FeedPullResult[]; detectors: readonly DetectorRunReport[]; now?: Date },
): Promise<FeedLoopCycle | null> {
  const now = input.now ?? new Date();
  const errors: string[] = [];
  const failure = (stage: string) => (error: unknown) => {
    errors.push(`${stage}: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
    return null;
  };
  const observe = {
    sources: input.pulled.length,
    fetched: input.pulled.reduce((n, one) => n + one.fetched, 0),
    inserted: input.pulled.reduce((n, one) => n + one.inserted, 0),
    duplicates: input.pulled.reduce((n, one) => n + one.duplicates, 0),
    incremental: input.pulled.filter((one) => one.incremental).length,
    failed: input.pulled.filter((one) => one.error !== null).length,
  };
  const extraction = await recordFeedExtraction({ projectId, now }).catch(failure('structure'));
  const structure = extraction
    ? {
        cursor: extraction.cursor,
        items: extraction.items,
        readable: extraction.readable,
        facts: extraction.facts.length,
        contested: extraction.reconciled.filter((one) => one.status === 'CONTESTED').length,
        stale: extraction.reconciled.filter((one) => one.status === 'STALE').length,
        graph: extraction.graph ? { facts: extraction.graph.facts, added: extraction.graph.added, affected: extraction.graph.affected.length } : null,
      }
    : null;
  const sync = await syncEventGraph(now).catch(failure('connect'));
  const connect = sync
    ? { read: sync.read, added: sync.added, removed: sync.removed, recomputed: sync.recomputed.length, facts: sync.facts, hypotheses: sync.hypotheses, cursor: sync.cursor }
    : null;
  let derive: FeedLoopCycle['derive'] = null;
  try {
    const hypotheses = currentEventGraph().hypotheses();
    // No goal is in scope on the scheduled path: no ceiling the owner set, and only proved deliverables count.
    const result = constructFromGraph(hypotheses, { capitalCeilingCents: null, delivers: [] });
    derive = {
      hypotheses: hypotheses.length,
      kept: result.kept.length,
      pruned: result.pruned.length,
      top: result.kept.slice(0, 5).map((one) => ({ key: one.key, structure: one.structure, rule: one.rule, missingConditions: one.missingConditions.length })),
      questions: missingLinkQuestions(result),
    };
  } catch (error) {
    failure('derive')(error);
  }
  const reason = {
    batches: extraction?.needsModel.length ?? 0,
    items: extraction?.needsModel.flat().length ?? 0,
    readByCode: extraction?.readable ?? 0,
  };
  // What a model would otherwise read record by record becomes a parser proposal (codify from Reason).
  const parsersProposed = extraction ? ((await proposeParsersForUnreadable(extraction, now).catch(failure('codify'))) ?? []) : [];
  const codify = input.detectors.map((one) => ({
    rule: one.rule,
    mode: one.mode,
    modeReason: one.modeReason,
    signals: one.signals,
    created: one.created,
    extended: one.extended,
    proposed: one.proposed,
  }));
  const cycle: FeedLoopCycle = {
    observe,
    structure,
    connect,
    derive,
    reason,
    codify,
    parsersProposed,
    versions: { graphRules: EVENT_GRAPH_RULES_VERSION, detectors: DETECTORS.map((one) => `${one.id}@${one.version}`) },
    errors,
    at: now.toISOString(),
  };
  const moved =
    observe.inserted > 0 ||
    structure !== null ||
    (connect !== null && connect.read > 0) ||
    codify.some((one) => one.created > 0 || one.extended > 0 || one.proposed !== null) ||
    parsersProposed.length > 0 ||
    errors.length > 0;
  if (!moved) return null;
  await recordCashEvent({
    projectId,
    kind: FEED_LOOP_EVENT,
    actorRef: 'BRAIN',
    summary:
      `Feed loop: observed ${observe.inserted} new of ${observe.fetched} fetched (${observe.duplicates} duplicate); ` +
      `structured ${structure?.facts ?? 0} fact(s) from ${structure?.items ?? 0} item(s); ` +
      `connected ${connect?.read ?? 0} detection row(s), ${connect?.recomputed ?? 0} neighborhood(s) recomputed; ` +
      `derived ${derive?.kept ?? 0} hypothesis construction(s), ${derive?.pruned ?? 0} pruned, ${derive?.questions.length ?? 0} missing-link question(s) for the shortlist to put to research; ` +
      `${reason.items} item(s) in ${reason.batches} batch(es) left for a model; ` +
      `${codify.length} rule(s) run, ${parsersProposed.length} parser(s) proposed${errors.length ? `; ${errors.length} stage failure(s)` : ''}. Every construction is a hypothesis.`,
    detail: { ...cycle },
  });
  return cycle;
}

/** Marks a cycle error that is per-pass failures rather than a failed tick. */
export const PASS_FAILURE_PREFIX = 'passes: ';

/**
 * Clear a judge-round capacity stall once the round it waited on has started.
 *
 * `parkStoppedMissions` writes the WAITING line ("a corrected judge round that
 * Brain starts itself as soon as research capacity allows …") and is the only
 * pass that would take it back, but it selects missions whose packet is
 * `NEEDS_HUMAN`. In tick order the judge-rounds pass runs first, so once a slot
 * frees the packet leaves `NEEDS_HUMAN` before the park pass looks, and the
 * mission stayed WAITING — counted as waiting, not working, and telling the
 * surface the database was shedding — for the whole corrected round. Run right
 * after `resumeJudgeParkedPackets`, this reads the rows that pass just moved:
 * a mission still carrying the stall line whose packet is no longer parked and
 * not ended goes back to RUNNING. Guarded on the mission's current state and
 * line, so a mission a person or another pass has moved is never touched, and
 * an ended packet is left to writeback.
 */
export async function releaseStartedJudgeRoundStalls(limit = 200): Promise<string[]> {
  const rows = await getDb().all<{ id: string; status: string }>(
    `SELECT m.id, o.status FROM russell_missions m
       JOIN research_orchestrations o ON o.id = m.orchestration_id
      WHERE m.state = 'WAITING' AND m.waiting_on LIKE ? AND o.status <> 'NEEDS_HUMAN'
      ORDER BY m.updated_at ASC LIMIT ?`,
    [`${JUDGE_ROUND_STALL_PREFIX}%`, limit],
  );
  const released: string[] = [];
  for (const row of rows) {
    if (TERMINAL_ORCHESTRATION.has(row.status)) continue;
    const moved = await transitionMission({ missionId: row.id, from: 'WAITING', to: 'RUNNING', waitingOn: null });
    if (moved) released.push(row.id);
  }
  return released;
}

/**
 * Run one pass as its own failure domain.
 *
 * Every pass on this tick derives from rows and is idempotent by them, so a
 * pass that throws loses nothing by being asked again next tick — and the
 * passes after it lose everything if its throw ends the tick. That is what
 * production did: a statement timeout in the shared-findings promotion, the
 * first pass, ended every tick at step 0, and the research-goal continuation,
 * the launch step and every reconciliation below it never ran again. The
 * failure is recorded rather than swallowed, on the report and on the cycle
 * row, so a pass that keeps failing is visible rather than silent.
 *
 * A timed-out pass can still run in the background, so later ticks skip that
 * pass until it settles. A caller can supply its current stage for the timeout
 * record. Statement and checkout timeouts remain independently enforced.
 */
export async function runPass(
  report: Pick<TickReport, 'passFailures' | 'deferred'>,
  name: string,
  fn: (mayBegin: () => boolean) => Promise<unknown>,
  limitMs?: number,
  timeoutContext?: () => string,
): Promise<boolean> {
  if (DEFERRABLE_UNDER_PRESSURE.has(name)) {
    // Optional work waits out the boot grace, as the goal-plan pass does.
    if (bootGraceRemainingMs() > 0) {
      (report.deferred ??= []).push(`${name} (boot grace)`);
      return false;
    }
    if (shedding(report, name)) return false;
  }
  /*
   * Isolating passes must not turn a database outage into forty-five timeouts
   * in a row: once three passes on this tick have failed because the database
   * could not answer, the rest are skipped and recorded, and the next tick asks
   * again. That keeps the tick inside its lease and off a database that is
   * already struggling, without one *ordinary* failure stopping anything.
   */
  const infra = report.passFailures.filter((f) => f.error.startsWith(INFRA_MARK)).length;
  if (infra >= MAX_INFRA_FAILURES_PER_TICK) {
    report.passFailures.push({ pass: name, error: 'skipped: the database is not answering this tick' });
    return false;
  }
  const hung = hungPasses.get(name);
  if (hung) {
    report.passFailures.push({
      pass: name,
      error: `skipped: its run from ${hung} has not settled, and a pass never runs twice at once`,
    });
    return false;
  }
  try {
    await observeRussellPass(report, name, () =>
      boundedPass(name, (mayBegin) => settlingPass.run(report, () => withActivity(`russell:${name}`, () => fn(mayBegin))), limitMs),
    );
    await stampRussellProgress(report);
    return true;
  } catch (error) {
    // A pass that settled with an error is still progress; one that did not settle is not.
    if (!(error instanceof PassTimedOut)) await stampRussellProgress(report);
    const detail = error instanceof PassTimedOut && timeoutContext ? `${timeoutContext()}: ` : '';
    const message = (detail + (error instanceof Error ? error.message : String(error))).slice(0, 300);
    report.passFailures.push({
      pass: name,
      error: classifyInfraFailure(error) ? `${INFRA_MARK}${message}` : message,
    });
    return false;
  }
}

const INFRA_MARK = 'infra: ';

/**
 * Progress, written when a pass settles rather than on a timer (EXECUTION:supervision_stale).
 *
 * `russell_cycle.updated_at` was written only when a tick was claimed and when it completed, so the supervision
 * reading (`executionLifecycle`, 30-min bound) could not tell a long tick working through its forty-odd passes from a
 * hung one: every tick longer than the bound read "no Russell tick started or finished", cleared when it ended and
 * recurred — 229 times from 2026-12-13 to 12-19. A heartbeat means progress only when it is sent as progress happens,
 * so each pass that settles (success or a recorded error) stamps the row, and one that never settles stamps nothing:
 * a genuinely hung tick still reads stale. Fenced on the tick's own generation and owner, so a retaken or late tick
 * stamps nothing; best-effort, so a failed stamp never fails the pass. No lease is extended.
 */
let progressFence: { report: object; owner: string; generation: number } | undefined;

/**
 * A pass the tick starts but does not await (goal-plans, its objective relief) records into a report of its own.
 * Linking that report to the tick's lets its settling count as the tick's progress while the tick is armed; once the
 * tick disarms, a link to its report matches no fence, so a detached pass outliving its tick stamps nothing.
 */
const progressLinks = new WeakMap<object, object>();

export function linkRussellProgress(pass: object, tick: object): void {
  progressLinks.set(pass, progressLinks.get(tick) ?? tick);
}

/** The report of the pass whose work is running, so progress inside a long pass can be stamped as it happens. */
const settlingPass = new AsyncLocalStorage<object>();

/** Stamp progress from inside a running pass, at a point where real work settled (a goal-plan lane, for one). */
async function stampProgressWithinPass(): Promise<void> {
  const report = settlingPass.getStore();
  if (report) await stampRussellProgress(report);
}

/** Arm the progress stamp for the tick this process claimed; the returned function disarms it. */
export function beginRussellProgress(report: object, owner: string, generation: number): () => void {
  const fence = { report, owner, generation };
  progressFence = fence;
  return () => {
    if (progressFence === fence) progressFence = undefined;
  };
}

async function stampRussellProgress(report: object): Promise<void> {
  const fence = progressFence;
  if (!fence || fence.report !== (progressLinks.get(report) ?? report)) return;
  try {
    await getDb().run(
      'UPDATE russell_cycle SET updated_at = ? WHERE id = ? AND generation = ? AND lease_owner = ?',
      [cycleNow(), CYCLE_ID, fence.generation, fence.owner],
    );
  } catch {
    /* liveness evidence, never a reason to fail the pass */
  }
}

/**
 * A pass that does not settle must not stop the tick (2026-11-06).
 *
 * The timer runs one tick at a time, and a tick is forty-odd passes in a row,
 * so one pass that never settles held `running` for good: production read no
 * completed Russell tick after the 03:34Z restart, and no deep dive started
 * from 22:05Z on with "8 eligible, 1 slot free, the next tick starts one".
 * Every pass now has a bound. One that outruns it is recorded as a failure and
 * the tick goes on; its run is left to settle on its own, and until it does
 * the same pass is skipped, so nothing runs twice at once.
 */
export const RUSSELL_PASS_LIMIT_MS = 5 * 60_000;
const hungPasses = new Map<string, string>();

export class PassTimedOut extends Error {}

async function boundedPass(name: string, run: (mayBegin: () => boolean) => Promise<unknown>, limitMs = passLimitMs()): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const started = new Date().toISOString();
  const deadline = performance.now() + limitMs;
  let expired = false;
  const work = run(() => !expired && performance.now() < deadline);
  const limit = new Promise<'TIMED_OUT'>((resolve) => {
    timer = setTimeout(() => {
      expired = true;
      resolve('TIMED_OUT');
    }, limitMs);
    (timer as { unref?: () => void }).unref?.();
  });
  try {
    const outcome = await Promise.race([work.then(() => 'DONE' as const), limit]);
    if (outcome === 'TIMED_OUT') {
      hungPasses.set(name, started);
      void work.catch(() => undefined).finally(() => hungPasses.delete(name));
      throw new PassTimedOut(`did not settle within ${Math.round(limitMs / 1000)} s; the tick went on without it`);
    }
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function passLimitMs(): number {
  const raw = Number(process.env['BRAIN_RUSSELL_PASS_LIMIT_MS'] ?? '');
  return Number.isFinite(raw) && raw >= 1_000 ? raw : RUSSELL_PASS_LIMIT_MS;
}

// Keep completed project IDs for the current sweep, even when project priority changes.
const industrySweepVisited = new Set<string>();

export async function runIndustryProjectSlice<Project extends { id: string }>(
  loadProjects: () => Promise<readonly Project[]>,
  visited: Set<string>,
  limitMs: number,
  visit: (project: Project) => Promise<void>,
  now: () => number = () => performance.now(),
): Promise<number> {
  // Provisioning and listing projects share the hard pass budget. Preserve
  // time for the last in-flight project without forfeiting the first turn.
  const deadline = now() + limitMs;
  const yieldAt = deadline - Math.min(60_000, limitMs / 2);
  const projects = await loadProjects();
  const pending = projects.filter((project) => !visited.has(project.id));
  for (const [index, project] of pending.entries()) {
    const at = now();
    if (at >= deadline || (index > 0 && at >= yieldAt)) return pending.length - index;
    await visit(project);
    visited.add(project.id);
  }
  visited.clear();
  return 0;
}

/** Tests: which passes are still running past their bound. */
export function hungRussellPasses(): string[] {
  return [...hungPasses.keys()];
}

/**
 * The passes that start optional work: new questions, promotions, scans and
 * kernels whose output nobody is waiting on this minute. Under database
 * pressure (`db/pressure.ts`) they wait for the next tick at NORMAL.
 *
 * Everything else keeps running, because it is what pressure must not stop:
 * writing back finished missions, the park and terminal-packet
 * reconciliations, answers a person gave, launches and their repairs, bin
 * reconciliation, reservations and goals. Serving a worker — authentication,
 * check-in, claims, leases, submissions — is not on this tick at all and is
 * never shed. A pass is added here only when deferring it loses nothing but
 * time.
 */
export const DEFERRABLE_UNDER_PRESSURE: ReadonlySet<string> = new Set([
  'shared-findings',
  'retrospectives',
  'capability-sources',
  'capability-packets',
  'self-model',
  'design-kernel',
  'execution-lineage',
  'frontier',
  'lens-inquiries',
  'feeds',
  'improvement-loop',
  'historical-memory',
]);

/**
 * The research funnel's pass: every due goal (up to three) at normal pressure; under SHEDDING one goal, at most once
 * per throttle interval, and each skipped start recorded as `research-funnel (throttled)`.
 */
export async function researchFunnelPass(
  report: Pick<TickReport, 'deferred'>,
  tick: (now: Date, maxGoals: number) => Promise<unknown> = async (now, maxGoals) =>
    (await import('../research/researchOperation.ts')).researchFunnelTick(now, maxGoals),
): Promise<void> {
  const decision = throttleUnderPressure('research-funnel');
  if (decision === 'DEFERRED') {
    (report.deferred ??= []).push('research-funnel (throttled)');
    return;
  }
  const passes = await tick(new Date(), decision === 'THROTTLED' ? 1 : 3);
  // One line per goal passed, so the production log says which goal the funnel chose and what came of it.
  for (const p of Array.isArray(passes) ? (passes as Array<{ goalId?: string; recorded?: boolean; reason?: string }>) : []) {
    console.log(`[brain] research funnel (${decision}): ${p.goalId ?? '?'} ${p.recorded ? 'recorded' : `not recorded: ${p.reason ?? ''}`}`);
  }
}

/** True, and recorded on the report, when optional work should wait. */
export function shedding(report: Pick<TickReport, 'deferred'>, what: string): boolean {
  if (databasePressure().state !== 'SHEDDING') return false;
  (report.deferred ??= []).push(what);
  return true;
}
export const MAX_INFRA_FAILURES_PER_TICK = 3;

const EMPTY: TickReport = {
  ran: false,
  passFailures: [],
  skipped: null,
  generation: null,
  wroteBack: [],
  recovered: [],
  integrityReopens: { resolved: [], superseded: [] },
  capability: {
    dispatched: 0,
    settled: 0,
    audited: 0,
    promoted: 0,
    recovered: 0,
    selfModelDrift: null,
    packets: {
      opened: [],
      considered: 0,
      advanced: 0,
      questionsRaised: 0,
      changeRequests: [],
      failed: 0,
    },
  },
  design: { ingested: 0, learned: 0, expansionsOpened: 0, expansionsSettled: 0, problems: [] },
  answeredByArchive: [],
  planning: [],
  resumed: [],
  authorityResumed: [],
  expiredProbes: [],
  probed: [],
  answered: [],
  launched: [],
  parked: [],
  awaitingFiling: [],
  handedOff: [],
  handoffRefused: [],
  binReopenRefused: [],
  escalatedBins: [],
  linksReconciled: [],
  linksUnreconciled: [],
  lineageRecovered: [],
  lineageUnresolved: [],
  retiredPacketWork: [],
  filingRecoveries: [],
  judgeRounds: [],
  surfaceRecoveries: [],
  researchLessons: [],
  abandonedParks: [],
  restoredParks: [],
  followOns: [],
  linkedNext: [],
  needsHuman: [],
  unresolvedAnswers: [],
  withdrawnMootAnswers: [],
  routineDecisions: [],
  renewedReservations: [],
  frontier: [],
  lensInquiries: { dispatched: 0, settled: 0 },
  cashDiscovery: [],
  industryKernel: [],
  laborKernel: [],
  manufacturingKernel: [],
  dealflowKernel: [],
  puzzleKernel: [],
  listingsRetired: [],
  unjudgeableBinsRetired: [],
  cashOperations: [],
  sharedPromoted: [],
  ranked: [],
  bounded: false,
};

/**
 * One pass.
 *
 * Safe to call from a timer, from a completion, from a message, or from boot,
 * and safe to have two instances call at once — the claim decides. It never
 * throws for an ordinary refusal: a paused cycle and a lost race are results.
 */
export async function tick(owner: string): Promise<TickReport> {
  /*
   * The archive is read once per project for the whole pass. Every archive
   * check in it — the judgment of new ideas, goal continuation, the packet
   * reconciliations a launch runs — then reads the same claims under the same
   * marker, and `archiveReadCount` is what a test asserts that with.
   */
  return withArchiveMemo(() => tickOnce(owner));
}

let firstStartupTickAt: string | null = null;
let russellTimerStartedAt: string | null = null;

async function tickOnce(owner: string): Promise<TickReport> {
  const tickEnteredAt = goalPlanningRuntime.startupAdmission ? null : new Date().toISOString();
  if (tickEnteredAt) firstStartupTickAt ??= tickEnteredAt;
  const claim = await claimCycle({ owner });
  if (!claim.ok || claim.generation === null) {
    return { ...EMPTY, skipped: claim.reason };
  }

  const cycle = claim.cycle!;
  const startupClaim = tickEnteredAt && {
    generation: claim.generation,
    tickEnteredAt,
    claimRecordedAt: cycle.generation === claim.generation && cycle.leaseOwner === owner ? cycle.updatedAt : null,
    claimReturnedAt: new Date().toISOString(),
    previousCompletedTickAt: cycle.lastRanAt,
  };
  const report: TickReport = {
    ...EMPTY,
    ran: true,
    passFailures: [],
    deferred: [],
    generation: claim.generation,
    wroteBack: [],
    recovered: [],
    answeredByArchive: [],
    planning: [],
    resumed: [],
    authorityResumed: [],
    expiredProbes: [],
    probed: [],
    answered: [],
    launched: [],
    parked: [],
    awaitingFiling: [],
    handedOff: [],
    handoffRefused: [],
    binReopenRefused: [],
    escalatedBins: [],
    linksReconciled: [],
    lineageRecovered: [],
    lineageUnresolved: [],
    linksUnreconciled: [],
    retiredPacketWork: [],
    filingRecoveries: [],
    judgeRounds: [],
    surfaceRecoveries: [],
    researchLessons: [],
    abandonedParks: [],
    restoredParks: [],
    followOns: [],
    linkedNext: [],
    needsHuman: [],
    unresolvedAnswers: [],
    withdrawnMootAnswers: [],
    routineDecisions: [],
    renewedReservations: [],
    frontier: [],
    /*
     * Re-initialised rather than inherited from the spread, and that is not
     * decoration: `{ ...EMPTY }` is shallow, so a nested object would be the
     * *same reference* as the module constant's — and the fields below are
     * assigned one at a time rather than replaced wholesale, so every tick
     * would accumulate into `EMPTY` for the life of the process and a skipped
     * tick would report the last real one's counts.
     *
     * `integrityReopens` gets away without this because it is replaced whole;
     * this one is not, which is exactly the difference.
     */
    capability: {
      dispatched: 0,
      settled: 0,
      audited: 0,
      promoted: 0,
      recovered: 0,
      selfModelDrift: null,
      packets: {
        opened: [],
        considered: 0,
        advanced: 0,
        questionsRaised: 0,
        changeRequests: [],
        failed: 0,
      },
    },
    lensInquiries: { dispatched: 0, settled: 0 },
    cashDiscovery: [],
    industryKernel: [],
    laborKernel: [],
    manufacturingKernel: [],
    dealflowKernel: [],
    puzzleKernel: [],
    listingsRetired: [],
    unjudgeableBinsRetired: [],
    cashOperations: [],
    sharedPromoted: [],
  };

  const generation = claim.generation;
  const endTickReading = observeRussellTick(report, generation);
  const endProgress = beginRussellProgress(report, owner, generation);
  try {
    // Only already-eligible relief beside a fenced TARGETED pass can use the
    // fresh cycle claim here. The ordinary admission stays after goal work.
    const earlyObjectiveRelief = Date.now() - PROCESS_STARTED_MS >= GOAL_PLANS_BOOT_GRACE_MS
      && startGoalPlans(report, undefined, 'RELIEF_ONLY');

    /*
     * 0. Make what the Brain has validated available to the rest of the Brain.
     *
     * A derivation over rows rather than a hook on the moment a fragment is
     * accepted: that is what lets it reach everything already written, survive
     * a tick that died halfway, and be run by two instances at once — the
     * unique index on `claim_id` is the arbiter and a loser is an ordinary
     * outcome. It is first because it is the cheapest thing in the pass and
     * because a bound later in the tick must not be able to starve it.
     *
     * It creates no work, spends nothing, and moves no project state. It
     * writes one pointer per already-gated claim.
     */
    await runPass(report, 'shared-findings', async () => {
      // Not cheap after all (INF-6c): the walk is skipped while nothing has been
      // decided since the last one, for up to ten minutes. See the function.
      report.sharedPromoted = await promoteEligibleClaims(200, { quietReuseMs: 10 * 60_000 });
    });

    // 1. Finish what ended — but only where the loop can say something true.
    await runPass(report, 'writeback', async () => {
      for (const raw of await missionsAwaitingWriteback(cycle.maxEventsPerCycle)) {
        // One mission whose writeback throws must not keep every mission behind
        // it (ordered oldest first, it would be first again next tick) holding
        // its research slot.
        try {
          const outcome = await outcomeOf(raw);
          if (!outcome) continue;

          /*
           * Tell the mission what its own packet produced.
           *
           * This is the connection that was missing, and it made two conditions
           * unreachable rather than merely untested. `linkMission` was called with
           * an orchestration and a bin at launch and **never with a document or an
           * audit** — nothing anywhere set `russell_missions.document_id`. The
           * guard immediately below skips any non-failed mission without one, so a
           * packet that filed a real report would have been pushed onto
           * `awaitingFiling` on every tick, for ever. And `followOnsToCreate`
           * requires `writeback_at IS NOT NULL`, so the automatic follow-on sat
           * behind the same wall.
           *
           * Read from the orchestration and from the audit rows — Brain's own
           * records of what the pipeline did — never from anything a worker said
           * about itself. `linkMission` is a plain update on columns that are null
           * until the pipeline fills them, so a redelivery writes the same ids.
           */
          const mission = await linkFiledWork(raw);

          /*
           * The loop must not spend the writeback on a placeholder.
           *
           * `claimWriteback` is once-only, which is what makes the effects
           * exactly-once — and it means whoever writes back *first* decides what
           * the project ends up believing. A tick that fired before the filed
           * document was linked would therefore promote a sentence assembled from
           * the mission row, permanently, and the real conclusion could never land.
           *
           * So an accepted packet with nothing filed yet is left alone and picked
           * up on a later tick. A failed one is safe to finish immediately, because
           * nothing is promoted from a run that did not finish and there is no
           * conclusion to lose.
           */
          if (outcome !== 'FAILED' && !mission.documentId) {
            report.awaitingFiling.push(mission.id);
            continue;
          }

          const result = await writeBack({
            missionId: mission.id,
            outcome,
            conclusion:
              outcome === 'FAILED'
                ? ''
                : `${mission.objective} — filed and audited through the existing pipeline.`,
            provenance: {
              orchestrationId: mission.orchestrationId,
              documentId: mission.documentId,
              auditId: mission.auditId,
            },
          });
          if (result.ok && !result.alreadyDone) report.wroteBack.push(mission.id);
        } catch (error) {
          report.passFailures.push({
            pass: 'writeback',
            error: `${raw.id}: ${(error instanceof Error ? error.message : String(error)).slice(0, 240)}`,
          });
        }
      }
      // A writeback claimed and never finished would hold its mission live for
      // ever (`claimWriteback` is once-only); its packet has ended, so close it.
      for (const id of await closeStrandedWritebacks(cycle.maxEventsPerCycle)) report.wroteBack.push(id);
    });

    /*
     * 1a-ii. Turn a finished mission's declared follow-on into an idea.
     *
     * `russell_missions.next_mission_id` has existed since migration 027 and
     * nothing has ever written it, so condition 15 — exactly one automatic
     * follow-on — was unreachable rather than merely unproven.
     *
     * What is created here is an **idea**, not a mission, and the distinction
     * is invariant 13 rather than pedantry: the parent has just filed a report
     * into this project's archive, so the question it left open may well have
     * been answered by its own conclusion. It therefore goes through the same
     * archive check and the same planning pass as anything a person asked for,
     * and a follow-on the report already answered parks having spent nothing.
     *
     * Re-entrant, and deliberately not inside the writeback's claimed window: a
     * crash between claiming the writeback and creating the idea would
     * otherwise lose the follow-on permanently, with nothing left to notice it.
     * Here the same query asks again on every tick until it succeeds.
     */
    await runPass(report, 'follow-ons', async () => {
      for (const entry of await followOnsToCreate(cycle.maxEventsPerCycle)) {
        const created = await createCandidate({
          title: entry.followOn.title,
          statement: entry.followOn.question,
          projectId: entry.projectId,
          // The parent's scope, not the project's. A follow-on to a private
          // mission is private, for the reason every other inheritance here is.
          visibility: entry.visibility,
          conversationId: entry.conversationId,
          followOnOfMissionId: entry.missionId,
        });
        report.followOns.push({ missionId: entry.missionId, candidateId: created.id });
      }
    });

    /*
     * 1a-iii. Repoint a finished mission that cites a superseded audit round.
     *
     * `linkFiledWork` keeps a mission current from now on, and that is no help
     * to one that already wrote back — `missionsAwaitingWriteback` selects on
     * `writeback_at IS NULL`, so a mission that finished against stale links
     * would never be looked at again. In production exactly one had: a packet
     * re-audited after an `OTHER_LAYER` handoff, whose mission still named the
     * first round's `MORE_RESEARCH` verdict, and whose promoted knowledge cited
     * it. §24 once more — a defect nothing re-reads is a defect nobody finds.
     *
     * Derived from rows rather than from a queue, so it reaches that mission
     * without anybody naming it, and idempotent by the state it produces:
     * corrected links no longer match the selection. It creates no work, spends
     * nothing, promotes nothing and supersedes nothing.
     */
    await runPass(report, 'stale-links', async () => {
      for (const missionId of await missionsWithStaleLinks(cycle.maxEventsPerCycle)) {
        const outcome = await reconcileCompletedMission(missionId);
        if (outcome.ok && outcome.corrections.length > 0) {
          report.linksReconciled.push({ missionId, corrections: outcome.detail });
        } else if (!outcome.ok) {
          report.linksUnreconciled.push({ missionId, refusal: outcome.refusal ?? 'refused' });
        }
      }
    });

    /*
     * 1a-iii-b. Finish a park whose mission has already gone.
     *
     * Before the terminal sweep, and that ordering is the point: the sweep
     * retires work on a packet that is *terminal*, and a packet stranded at
     * `NEEDS_HUMAN` is exactly the one that never becomes terminal. Concluding
     * it here means the sweep two steps down finds it in the same pass and
     * takes its outstanding work off the queue.
     *
     * A mission that goes terminal *later* in this same tick — `parkStopped`
     * runs further down — is picked up on the next one, ten seconds later.
     * That is the ordinary cost of deriving this from rows instead of catching
     * the moment, and it is the trade this codebase has taken three times now:
     * a sweep that reads the world is late by one pass and reaches every row,
     * where a hook at the moment is immediate and reaches only the entrance it
     * was written on.
     */
    await runPass(report, 'abandoned-parks', async () => {
      for (const entry of await concludeAbandonedParks(cycle.maxEventsPerCycle)) {
        report.abandonedParks.push(entry);
      }
    });

    /*
     * And put back the ones cancelled before that rule knew a reopen is an
     * asker too. A fix deployed after the damage does not undo the damage, so
     * the remedy is derived from rows rather than hooked to the moment — the
     * same shape as `rearmSurfaceDeferredIntents`. It is self-limiting: a
     * restored packet is `NEEDS_HUMAN`, which the sweep above no longer
     * matches, so the two cannot trade a row back and forth.
     */
    await runPass(report, 'restored-parks', async () => {
      for (const entry of await restoreWronglyConcludedParks(cycle.maxEventsPerCycle)) {
        report.restoredParks.push(entry);
      }
    });

    /*
     * 1a-iv. Take live work off a packet that has already finished.
     *
     * `advancePacket` retires it, and only something *advancing* the packet
     * calls that — which nothing does once a packet is terminal. So a packet
     * that ended while items were outstanding kept them claimable for ever,
     * and the production one has: `COMPLETE`, filed and audited, with two
     * `RESEARCH_AUDIT` items still `LEASED` against it. An expired lease is
     * claimable work, so that is a worker Brain can still send for a question
     * it has already answered.
     *
     * Fleet-wide rather than Russell-scoped, because a stranded lease is the
     * same defect wherever the packet came from, and the tick is Brain's own
     * durable loop rather than Russell's — it already reconciles bins here for
     * the same reason.
     */
    await runPass(report, 'terminal-packets', async () => {
      for (const entry of await reconcileTerminalPackets(cycle.maxEventsPerCycle)) {
        report.retiredPacketWork.push(entry);
      }
    });

    /*
     * 1a-iv-b. Write the lessons a finished campaign's rows already support.
     *
     * Derived on the tick rather than hooked to the moment a packet ends, for
     * the reason every other reconciliation here is: a hook reaches only what
     * finishes after it is deployed, and this reaches the packets that finished
     * already. Idempotent by `lesson_key`, so a healthy Brain does the work once
     * and then finds nothing, and no provider is called — every lesson is a
     * count of rows.
     */
    await runPass(report, 'unjudgeable-bins', async () => {
      report.unjudgeableBinsRetired.push(...(await retireUnjudgeableBins()));
    });

    await runPass(report, 'retrospectives', async () => {
      for (const entry of await reconcileRetrospectives(cycle.maxEventsPerCycle)) {
        report.researchLessons.push(entry);
      }
    });

    /*
     * 1a-iv-b. And take dead work off a packet that has *not* finished.
     *
     * The mirror image of the sweep above, and the one nothing covered: a live
     * packet holding only items past their own attempt ceilings. Nothing
     * advances it, because `advancePacket` runs when something completes and
     * that is exactly what has stopped. Production sat in it for fifty-one
     * hours with nine missions `RUNNING` against a concurrency of six, sixty-one
     * ideas queued behind them, and a healthy fleet firing nothing at all.
     *
     * It performs no dispatch: a worker fired at an item already past its
     * ceiling spends an activation to learn what the rows already say.
     */
    let standingVerificationBeforePool: string | undefined;
    await runPass(report, 'unworkable-packets', async (mayBegin) => {
      for (const entry of await concludeUnworkablePackets(cycle.maxEventsPerCycle, (workId) => {
        if (mayBegin()) standingVerificationBeforePool = workId;
      }, mayBegin)) {
        report.retiredPacketWork.push(entry);
      }
    });

    /*
     * 1a-iv-b'. And reissue a synthesis whose only failure was Brain's own filing.
     *
     * A packet whose report the document store refused kept its research and
     * lost its prose, and its mission was left holding a research slot over a
     * synthesis nothing would ever reissue — the operator-only recovery was the
     * one way out. Selected from Brain's own effect ledger, once per packet,
     * every refusal of the targeted recovery still applying. Throttled inside:
     * it is a backlog, not a ten-second concern.
     */
    await runPass(report, 'filing-recoveries', async () => {
      report.filingRecoveries = await recoverFilingFailures(cycle.maxEventsPerCycle);
    });

    /*
     * 1a-iv-b'''. And resume a packet whose judge said what to correct.
     *
     * A PATCH or MORE_RESEARCH verdict with nothing repairable parked the packet
     * on a person — file short, or stop — even when the judge had written the
     * correction or the bounded question. Brain runs one corrected round where
     * the packet's own approval allows it, bounded per packet and in flight.
     */
    await runPass(report, 'judge-rounds', async () => {
      report.judgeRounds = await resumeJudgeParkedPackets();
      await releaseStartedJudgeRoundStalls();
    });

    /*
     * 1a-iv-b''. And put back a fragment the surface stopped, once a probe a
     * worker ran has read the host that stopped it.
     *
     * `block_host` names the one host a SOURCE_ACCESS or SOURCES_UNREADABLE
     * fragment could not read; a completed SURFACE_PROBE_V1 reading that host
     * RETRIEVED after the block is the evidence the operator control already
     * demands. Every guard of that control applies unchanged, each (fragment,
     * reading) is tried once, and the pass is throttled inside.
     */
    await runPass(report, 'surface-recoveries', async () => {
      report.surfaceRecoveries = await recoverReachableFragments(cycle.maxEventsPerCycle);
    });

    /*
     * 1a-iv-c. Settle the integrity reopens whose condition has stopped holding.
     *
     * Derived on the tick rather than hooked to the judge's submission, for the
     * reason `concludeAbandonedParks` is: a hook fixes one entrance and the
     * rows reach every entrance plus anything already stranded. Two exits, and
     * they are deliberately different — a fresh verdict in this round settles
     * it, and a document whose bytes are no longer the ones the finding was
     * about is superseded rather than answered, because nothing re-audited
     * anything.
     */
    await runPass(report, 'integrity-reopens', async () => {
      {
        const settled = await reconcileIntegrityReopens(
          await listOpenReopens(cycle.maxEventsPerCycle),
        );
        report.integrityReopens = settled;
      }
    });

    /*
     * 1a-iv-d. Advance the self-expansion kernel, fleet-wide.
     *
     * A registered blueprint waiting for its extraction bin, a finished bin
     * waiting to be validated, a validated reading waiting for its audit and an
     * audited one waiting to be promoted are four states nothing else moves.
     * Every one of them is derived from rows — `advanceSources` reads states
     * and bin outcomes and creates only what those imply — so it is safe here
     * for the reason `reconcileTerminalPackets` is: it reaches what is already
     * stranded, and a tick that dies halfway leaves nothing to clean up.
     *
     * It is deliberately fleet-wide rather than per-project. A capability
     * blueprint describes Brain rather than somebody's work, which is why its
     * registry is not project-scoped either.
     *
     * Failures are swallowed rather than allowed to end the tick. A kernel that
     * could not advance must not stop Russell writing back a mission or
     * reconciling a stranded lease — it is a reading about Brain, never a
     * precondition of Brain.
     */
    await runPass(report, 'capability-sources', async () => {
      const advanced = await advanceSources();
      report.capability.dispatched = advanced.dispatched;
      report.capability.settled = advanced.settled;
      report.capability.audited = advanced.audited;
      report.capability.promoted = advanced.promoted;
      report.capability.recovered = advanced.recovered;
    });

    /*
     * And the packets the registry produced, one step each.
     *
     * Beside `advanceSources` because it is the rest of the same chain: that
     * one turns a blueprint into a canonical definition, and this one turns a
     * canonical definition into a change request somebody can approve. Before
     * this existed the join between them was a person running
     * `npm run capability` six times in the right order — so a packet whose
     * authority gap was answered on Tuesday sat exactly where it was until
     * somebody remembered.
     *
     * It approves nothing, spends nothing, and answers no question a person
     * owns: an authority gap becomes a card on the Needs You surface that
     * already exists, and the packet waits. Swallowed for `advanceSources`'
     * reason — a reading about Brain is never a precondition of Brain.
     */
    await runPass(report, 'capability-packets', async () => {
      const packets = await advanceCapabilityPackets(cycle.maxEventsPerCycle);
      if (packets.opened) report.capability.packets.opened.push(packets.opened.packetId);
      report.capability.packets.considered = packets.considered;
      report.capability.packets.advanced = packets.advances.length;
      report.capability.packets.failed = packets.failed.length;
      for (const advance of packets.advances) {
        report.capability.packets.questionsRaised += advance.questionsRaised;
        if (advance.changeRequestId) {
          report.capability.packets.changeRequests.push(advance.changeRequestId);
        }
      }
    });

    /*
     * And every goal a person has set, fleet-wide.
     *
     * Beside the other reconciliations for their reason: derived from rows,
     * idempotent by them, and it reaches whatever is already stranded. This is
     * what makes a pause mean something and a resume need no button — a paused
     * goal's bins are held here and released here once it is resumed, and a
     * goal that waits on another is released the first pass after the other
     * completes. Swallowed for `advanceSources`' reason: a goal that could not
     * be read must never stop Russell writing back a mission.
     */
    /*
     * A cash goal a person set is the decision to research it: its project
     * gets the sprint that research runs under (`goalSprint.ts`), ahead of the
     * goal pass so the goal plans against it this same tick. Research only.
     */
    await runPass(report, 'goal-sprints', async () => {
      await activateGoalSprints();
    });

    const goalsCheckedAt = startupClaim ? new Date().toISOString() : null;
    let goalsPhase = 'entry';
    const goalsCompleted = await runPass(report, 'goals', async (mayBegin) => {
      report.goals = await advanceGoals({ onPhase: (phase) => {
        if (!mayBegin()) return;
        goalsPhase = phase;
        observeRussellPhase(phase);
      } });
    }, undefined, () => goalsPhase);
    const startupGoals = goalsCheckedAt
      ? { checkedAt: goalsCheckedAt, guardReturnedAt: new Date().toISOString(), completedWithinGuard: goalsCompleted }
      : null;

    /*
     * Continuous research allocation (research-system §6, §10): each live goal's discoveries through the funnel at
     * most hourly — what to advance by decision value, what to defer and reopen, what to audit — recorded as
     * RESEARCH_FUNNEL_PASS. Optional work: deferred under database pressure like the other passes.
     */
    /*
     * Throttled, never shed (production 2026-11-30): shed under pressure, the funnel recorded one pass at 17:01 and
     * none in the hours after, because the database stayed in SHEDDING — deferring it lost the allocation, not only
     * time. Under pressure it runs its smallest unit (one goal) once per throttle interval, as goal planning does.
     */
    await runPass(report, 'research-funnel', () => researchFunnelPass(report));

    /*
     * And the packets a research goal still needs, once per tick.
     *
     * A person approved the goal once; this is what makes that approval enough.
     * Derived from rows and idempotent by the packet key it computes, so a
     * restart or a second instance produces one packet, and bounded to a few
     * goals a pass. Swallowed for `advanceGoals`' reason: a goal that could not
     * be advanced must never stop Russell writing back a mission.
     */
    await runPass(report, 'research-goals', async () => {
      report.researchGoals = await advanceResearchGoals();
    });

    /*
     * Historical memory: index, organize, excavate and re-evaluate a person's
     * conversation history in bounded steps (docs/HISTORICAL-MEMORY.md). Every
     * stage reads what is due from its own checkpoints, so a pass cut short
     * resumes where it stopped. Optional work, deferred under database
     * pressure; an idle pass costs a handful of indexed reads.
     */
    await runPass(report, 'historical-memory', async () => {
      report.memory = await runMemoryPass({ budgetMs: 15_000 });
    });

    /*
     * A targeted goal's plan: compose the scenario model from rows, run the
     * existing engine, apply the evidence gate, and record what actually
     * happened once the target is met or the due date passes. At most every
     * half hour per goal, and it writes only an append-only reading when the
     * conclusion changed. Under database pressure it is throttled, not shed:
     * planning for a live goal is not optional work (§63), so it reads one goal
     * at most once per throttle interval and counts every deferred start.
     *
     * Not in the first minutes after a boot (planning recovery, Deploy 43587706522):
     * a restart's first plan reads competed with everything a fresh process does,
     * and the release's after-restart verification answered too slowly to finish.
     * The cadence is read from rows, so nothing is lost by starting a few minutes late.
     */
    if (earlyObjectiveRelief) {
      recordGoalPlanningFailures(report);
    } else {
      const gateCheckedAt = Date.now();
      if (gateCheckedAt - PROCESS_STARTED_MS >= GOAL_PLANS_BOOT_GRACE_MS) {
        const priorPass = goalPlanningRuntime.pass;
        const previousPlannerCheck = goalPlanningRuntime.checkpoint;
        startGoalPlans(report);
        const admitted = goalPlanningRuntime.pass;
        if (startupClaim && firstStartupTickAt && !goalPlanningRuntime.startupAdmission && admitted && admitted !== priorPass) {
          goalPlanningRuntime.startupAdmission = {
            ...startupClaim,
            timerStartedAt: russellTimerStartedAt,
            bootGraceEndsAt: new Date(PROCESS_STARTED_MS + GOAL_PLANS_BOOT_GRACE_MS).toISOString(),
            firstTickEnteredAt: firstStartupTickAt,
            previousPlannerCheck,
            goals: startupGoals,
            gateCheckedAt: new Date(gateCheckedAt).toISOString(),
            admittedAt: admitted.startedAt,
          };
        }
      } else {
        goalPlanningRuntime.checkpoint = { at: new Date().toISOString(), decision: 'BOOT_GRACE' };
        (report.deferred ??= []).push('goal-plans (boot grace)');
      }
    }

    /*
     * Rule 9 of the engineering policy: executable work beside idle capacity is
     * a defect, recorded as one. Record-only here — the dispatch tick beside
     * this loop is the continuation path and is already running — and read at
     * most every few minutes, because the capacity reading is not free.
     */
    await runPass(report, 'idle-watch', async () => {
      await watchIdleOnTick();
    });

    /*
     * Brain improving itself (§87): weaknesses from the rows become research
     * for Claude routines and engineering for Factory, measured after delivery.
     * At most every ten minutes, idempotent by rows.
     */
    await runPass(report, 'improvement-loop', async () => {
      const { improvementTickIfDue } = await import('../improvement/loop.ts');
      await improvementTickIfDue();
    });

    /*
     * Brain's operator (§106): Hermes Agent directs every goal through the
     * operator tools. Started here when due (hourly by default) and never
     * awaited — the run streams back on its own and is recorded when it ends.
     * Does nothing until the operator app is deployed and connected.
     */
    await runPass(report, 'operator', async () => {
      const { operatorTickIfDue } = await import('../operator/run.ts');
      await operatorTickIfDue();
    });

    /*
     * The owner's hourly operations report. Started in the background and never awaited: it
     * reads under its own budget, records itself once per hour, recovers missed hours and
     * retries failures, and neither this tick nor Hermes ever waits on it.
     */
    await runPass(report, 'operations-report', async () => {
      const { operationsReportTick } = await import('../operator/operationsReport.ts');
      operationsReportTick();
    });

    /*
     * The shared coordinator (§130): derives the handoffs between the planning, research and support teams, routes
     * what went missing to failure memory, resumes affected work through its owner, and records the owner's report
     * at the owner's cadence. Started in the background and never awaited; its schedule is read from its own rows.
     */
    await runPass(report, 'coordinator', async () => {
      const { coordinatorTick } = await import('../coordinator/coordinator.ts');
      coordinatorTick();
    });

    // The owner's directed goal is never left paused by the operator (2026-11-14).
    await runPass(report, 'owner-directed-goals', async () => {
      const { restoreOwnerDirectedGoals } = await import('../operator/decisions.ts');
      await restoreOwnerDirectedGoals();
    });

    /*
     * And the self-model, when the last reading has stopped being about this
     * system.
     *
     * `scanIfStale` answers null on nearly every tick, which is what makes it
     * safe here: it compares the running revision and the applied schema
     * against the last recorded reading and does nothing until one of them has
     * moved or the floor has passed. Boot takes one too, a minute in; this is
     * what keeps a long-running instance from carrying a reading taken before
     * the last four migrations.
     */
    await runPass(report, 'self-model', async () => {
      const scan = await scanIfStale();
      if (scan) report.capability.selfModelDrift = scan.drift.length;
    });

    /*
     * 1a-iv-f. Advance the design kernel, fleet-wide.
     *
     * A judged review whose bin finished, a closed cycle nothing has learned
     * from, and a weakness in the kernel's own capability map that nobody has
     * been asked about are three states nothing else moves. Every one of them is
     * derived from rows, so a cycle that closed before this existed is learned
     * from on the next tick with nobody pressing anything.
     *
     * The expansion pass is the half that matters here: it needs no browser, no
     * failure and no complaint, so **this is where the kernel gets more capable
     * simply by Brain running**. It is bounded by how many expansions may be
     * open at once rather than by any lifetime count — §24's correction, which
     * this kernel does not undo.
     *
     * Fleet-wide rather than per-project, because a design capability is a fact
     * about Brain rather than about somebody's work — the same reasoning that
     * puts the capability kernel here rather than in the per-project loop below.
     *
     * Its own `try`, for the reason the block above has one: a design pass that
     * threw must not stop Russell writing back a mission or reconciling a
     * stranded lease.
     */
    await runPass(report, 'design-kernel', async () => {
      const design = await runDesignKernel();
      report.design.ingested = design.ingested.length;
      report.design.learned =
        design.learned.length +
        (design.fleetWide ? design.fleetWide.compiled.length + design.fleetWide.moved.length : 0);
      report.design.expansionsOpened = design.expansion?.opened.length ?? 0;
      report.design.expansionsSettled = design.expansion?.settled.length ?? 0;
      report.design.problems = design.problems;
    });

    /*
     * 1a-v. Recover the surface a past audit session came from.
     *
     * `A11_INDEPENDENT_AUDIT` reads `research_passes.executor_account_id`, and
     * every row this Brain had ever written was null: the account was resolved
     * from the static worker -> Routine binding, and production binds two
     * Routines under two accounts to one worker identity, which is ambiguous
     * and fails closed. The observation that answers it — which fire produced
     * this session — is written at arrival now, and only forwards.
     *
     * So the history is recovered from the rows that already prove it, and only
     * from those: the dispatch Brain sent, at a generation the lease has
     * superseded. Nothing is inferred from how the fleet is wired, a session
     * fired by more than one Routine is left unresolved, and no recovered value
     * ever replaces a recorded one. Beside the other reconciliations for the
     * same reason they are here.
     */
    /*
     * 1a-iv-b. Retire an audit role that has already been argued.
     *
     * Beside the terminal sweep and for the identical reason:
     * `finishRecordedAuditRoles` lives inside `advancePacket`, and
     * `advancePacket` runs when something completes — which is exactly what
     * stops happening once a session submits its pass and leaves. Production
     * argued one role three times while the judge waited, and the fix could not
     * reach it because nothing was advancing the packet.
     */
    await runPass(report, 'argued-audit-roles', async () => {
      for (const entry of await reconcileArguedAuditRoles(cycle.maxEventsPerCycle)) {
        report.retiredPacketWork.push(entry);
      }
    });

    /*
     * Throttled, because it was the most expensive thing this database did.
     * Production, 2026-10-12: its per-candidate `bins ⋈ bin_dispatch` statement
     * was the costliest in pg_stat_statements (280,205 calls, 9,690 s) and its
     * candidate scan ran 673 ms a time — every thirty seconds, over a page of
     * sessions it can never resolve, for ever. It recovers history: an
     * attribution filled in fifteen minutes later is the same attribution.
     */
    await runPass(report, 'execution-lineage', async () => {
      if (Date.now() - lastLineageRecoveryAt < LINEAGE_RECOVERY_INTERVAL_MS) return;
      lastLineageRecoveryAt = Date.now();
      const lineage = await recoverExecutionLineage(cycle.maxEventsPerCycle);
      report.lineageRecovered.push(...lineage.passes);
      report.lineageUnresolved.push(...lineage.unresolved);
    });

    // 1b. Apply the answers workers have sent back.
    //
    // Before resuming and before launching, because a turn that has landed may
    // be the very thing that produced the candidate the launch step then reads.
    await runPass(report, 'answered-turns', async () => {
      for (const binId of await answeredTurnBins(cycle.maxEventsPerCycle)) {
        const applied = await applyTurn(binId);
        if (applied.ok && !applied.alreadyAnswered) report.answered.push(binId);
      }
    });

    /*
     * 1c. Recover an idea whose mission came from the retired planning subsystem.
     *
     * There used to be a step here that took the plans workers had finished. It
     * is gone with the bin: a specification is compiled in `judgeCandidate` now,
     * inside this tick, so there is nothing outstanding to collect.
     *
     * What is left is the rows that subsystem produced. Four missions in
     * production were launched from placeholder specifications a worker wrote,
     * and they are defects rather than attempts at the idea. This finds them by
     * asking the compiler what the idea's specification *is* and comparing —
     * no flag, no column, no list of ids — retires the mission with its own
     * reason preserved, and recompiles. §5 holds throughout: every row and
     * every reason stays, and `launch()` counts specifications rather than
     * rows, so recovering costs the idea nothing.
     */
    await runPass(report, 'retired-planning', async () => {
      for (const stale of await retiredPlanning(cycle.maxLaunchesPerCycle)) {
        const retired = await retirePlanningDefect(stale);
        if (!retired) continue;
        report.recovered.push({ missionId: stale.missionId, candidateId: stale.candidateId });
        const outcome = await judgeCandidate(stale.candidateId, {
          afterRetiredPlanning: { missionId: stale.missionId, reason: stale.reason },
        });
        if (outcome.answeredByArchive) report.answeredByArchive.push(stale.candidateId);
        else if (outcome.ok) report.planning.push(stale.candidateId);
      }
    });

    /*
     * 1c-ii. Act on a handoff the audit already decided.
     *
     * `OTHER_LAYER` means one thing — a different layer owns this — and until
     * now nothing did anything with it. The judge named the owner, `schema.ts`
     * refused the classification without one, `toGapInputs` resolved it to a
     * real layer id, and then the fact sat in `audit_gaps` while the document
     * stayed where it was and its packet asked a person where to file it.
     *
     * Routing is deterministic and it is not a judgment about the research:
     * `decideHandoff` is a pure function over gap rows and the project's own
     * layer list, and it refuses — by name, leaving the park exactly as it is —
     * on anything that is not exactly one resolvable owner.
     *
     * Selected from rows rather than from a queue, so this reaches an audit
     * recorded before this code existed as readily as one recorded a second
     * ago, and performing the routing is what stops it being selected again.
     */
    await runPass(report, 'audit-handoffs', async () => {
      for (const auditId of await handoffCandidates(cycle.maxLaunchesPerCycle)) {
        const routed = await routeAuditedDocument({ auditId });
        if (!routed.ok) {
          if (routed.refusal) report.handoffRefused.push({ auditId, refusal: routed.refusal });
          continue;
        }
        report.handedOff.push({
          auditId,
          documentId: routed.documentId!,
          toLayerId: routed.toLayerId!,
          canonicalName: routed.canonicalName!,
        });
        const stuck = await reopenAuditRound(routed);
        if (stuck) report.binReopenRefused.push(stuck);
      }
    });

    /*
     * 1c-iii. Give a park for missing authority a way back, on every project.
     *
     * `judgeCandidate` correctly parks an idea with no standing authority
     * covering RESEARCH, and until now nothing reconsidered it once a person
     * granted one: `unjudged()` below selects `priority IS NULL` and a park
     * carries `priority = 'PARKED'`, so the park was permanent everywhere
     * except inside Cash Mode's own discovery pass, which only ever asked
     * about its own project. Recorded as a defect in
     * docs/STEP-12B-BACKLOG.md.
     *
     * `resumeParkedAcrossProjects` (`./resumeParked.ts`) is the same rule Cash
     * Mode's `resumeAuthorityParkedCandidates` now calls for its own project,
     * asked here generically for every other project `checkAuthority` says may
     * run RESEARCH. It skips a project currently running Cash Mode on purpose:
     * that project's own pass, later in this tick, already resumes it and
     * records its own event for it.
     *
     * Ahead of `unjudged()` rather than after it, so a candidate this step
     * resumes is judged again in this same tick rather than the next one.
     */
    await runPass(report, 'authority-resumed', async () => {
      for (const one of await resumeParkedAcrossProjects(cycle.maxLaunchesPerCycle)) {
        report.authorityResumed.push(one);
      }
    });

    /*
     * 1d. Judge what has been captured and never judged.
     *
     * This is the link that did not exist: `applyJudgment` was written, tested
     * and called by nobody, so every captured idea sat at `priority = NULL`
     * with an empty judgment — exactly what `exploring()` and
     * `nextLaunchable()` select against. No probe could open and no mission
     * could launch, whatever anybody asked for.
     *
     * `judgeCandidate` asks the archive first and spends nothing when the
     * project already answers the question, which is §13's default and the
     * cheapest correct outcome. Only what the archive does not settle reaches a
     * worker. Bounded per tick for the same reason the probe step is: a backlog
     * must not turn one tick into a crawl.
     */
    /*
     * 3a-i. An idea a *person* queued, which Brain never specified.
     *
     * `judgeCandidate` writes `missionSpec` only for a verdict that could
     * launch one, and `nextLaunchable` reads that key alone — so an idea Brain
     * parked (no standing authority yet, most often) and a person then promoted
     * to Must do went into the queue and could never leave it. The override
     * said "do this" and nothing could. Found by driving the product on a
     * phone rather than by reading it.
     *
     * Here rather than at the override, because a hook fixes one entrance and
     * rows reach every entrance plus the overrides already stranded. It
     * re-decides nothing: state, priority and reason stay exactly as the person
     * left them, and `attachMissionSpec` refuses anything that is not already
     * `QUEUED` by a named person.
     */
    // Queued candidates written before `mission_spec_ready` existed are derived a batch per tick (§129), so the launch
    // window stops reading their judgments; nothing about any candidate's state changes.
    await runPass(report, 'mission-spec-ready', async () => {
      await deriveMissionSpecReady(1000);
    });

    await runPass(report, 'overridden', async () => {
      for (const waiting of await overriddenWithoutSpec(cycle.maxLaunchesPerCycle)) {
        if (await specifyOverriddenCandidate(waiting.id)) report.planning.push(waiting.id);
      }
    });

    await runPass(report, 'judge-unjudged', async () => {
      /*
       * Judging spends nothing (the launch does, and stays bounded by the cycle
       * and the grant), so an approved goal's own ideas are judged a few more
       * per tick. Production, 2026-11-03 23:46Z: a tick on the contended
       * database judged about one idea every thirteen minutes, and the goal's
       * dives waited behind nine of its own older questions.
       */
      /*
       * And past the floor, while the tick's judging budget lasts. Production,
       * 2026-11-25 06:00–09:05Z: 5 goal ideas a tick judged 16–30 every ten
       * minutes while twelve fresh goals' route dives and questions arrived by
       * the hundred, and the live goal tier's unjudged backlog stood at 624
       * (oldest 04:03Z) with every dive still CAPTURED. Judging spends nothing
       * and launches stay bounded by each grant, so the bound that matters is
       * the tick's time; under database pressure only the floor is judged.
       */
      /*
       * Judging is cheap and spends nothing (production, 2026-11-26: 0.6–3 s an
       * idea, 18 in 20 s), and a tick is long when it reads many goals' plans,
       * so the floor of five under pressure left 30 fresh goals' 605 ideas
       * unjudged for hours — no research ever started on goals with days to
       * run. Every tick now judges until its time budget, which is what binds;
       * under pressure the budget halves rather than the count.
       */
      const judgeOne = async (id: string) => {
        const outcome = await judgeCandidate(id);
        if (outcome.answeredByArchive) report.answeredByArchive.push(id);
        else if (outcome.ok) report.planning.push(id);
      };
      await judgeUnjudgedCandidates(cycle.maxLaunchesPerCycle, judgeOne);
    });

    /*
     * 1e. Decide what the cheap look was for.
     *
     * An idea judged `EXPLORE` gets a probe, the probe reaches a verdict — and
     * then, until now, nothing. `exploring()` skips a candidate that already
     * has a probe and `nextLaunchable()` reads only `QUEUED`, so an explored
     * idea was selected by neither query and stayed at `EXPLORE` permanently
     * with its answer sitting unread beside it. Every probe this Brain has ever
     * run ended in that state.
     *
     * A second planning pass is what a probe is *for*: the verdict goes to a
     * worker with the question, and the judgment it produces supersedes the
     * "look at this first". Brain forces `cheapToReduce` false on that pass, so
     * it terminates rather than sending the idea back round.
     */
    await runPass(report, 'judge-probed', async () => {
      for (const settled of await probedAwaitingDecision(cycle.maxLaunchesPerCycle)) {
        const outcome = await judgeCandidate(settled.candidateId, { afterProbe: settled.probe });
        if (outcome.answeredByArchive) report.answeredByArchive.push(settled.candidateId);
        else if (outcome.ok) report.planning.push(settled.candidateId);
      }
    });

    // The early sweep can precede the delayed native pool. Recheck that same
    // stalled verifier once in this generation, before the long project walk.
    const startupVerifier = standingVerificationBeforePool;
    if (startupVerifier) {
      await runPass(report, 'standing-verification-after-startup', async (mayBegin) => {
        const recovered = await revisitStandingVerificationAfterStartup(startupVerifier, mayBegin);
        if (recovered) report.retiredPacketWork.push(recovered);
      });
    }

    /*
     * 1e-ii. Keep a live mission's reservation from expiring underneath it.
     *
     * Before the park and the launch, because both read the budget: a mission
     * whose hold lapsed during this very tick would look to `reserve` like
     * spend that never happened, and the launch step would hand out a slot the
     * owner had already committed.
     */
    const renewed = await runPass(report, 'renew-reservations', async () => {
      for (const id of await renewLiveMissionReservations(cycle.maxEventsPerCycle)) {
        report.renewedReservations.push(id);
      }
    });

    /*
     * 1e-iii. Re-read where each project's understanding runs out.
     *
     * A pure read plus an upsert: it observes what is true now, resolves what
     * has stopped being true, and creates no work of any kind. A frontier that
     * only refreshed when somebody opened the page would mean Brain stopped
     * noticing its own edges the moment nobody was watching — which is the
     * one thing §12's always-on loop exists to prevent.
     *
     * Failures here are contained to the project: a frontier is a reading, and
     * losing one must never stop the tick from finishing missions.
     */
    await runPass(report, 'project-kernels', async () => {
      await runPass(report, 'frontier', async () => {
      for (const project of await listProjects()) {
          try {
            /*
             * On the frontier's own cadence rather than the loop's.
             *
             * Observing an item touches its `last_seen_at`, so refreshing every
             * project every thirty seconds would rewrite every frontier row twice
             * a minute for ever. Whether a project is due is read from those same
             * rows, so it survives a restart without any in-process state — and a
             * person opening the page still gets a reading of now, because the
             * read path refreshes unconditionally.
             */
            if (!(await frontierIsDue(project.id))) continue;
            const counts = await refreshFrontier(project.id);
            if (counts.observed > 0 || counts.resolved > 0) {
              report.frontier.push({
                projectId: project.id,
                observed: counts.observed,
                resolved: counts.resolved,
              });
            }
          } catch {
            /* a project whose frontier could not be read is left as it was */
          }
        }
      });

      /*
       * 1e-iii-b. Start each active sprint's discovery, and file what it found.
       *
       * Activating a sprint used to write a mode row and nothing else: no goal,
       * no candidate, no mission, no queued job. A freshly activated sprint could
       * therefore sit empty beside a perfectly healthy fleet while the screen said
       * discovery had started — §24's "waiting nobody can resolve" arriving at a
       * section rather than at a state machine.
       *
       * Both halves are idempotent by rows rather than by a flag, so a restart
       * mid-tick resumes rather than repeating: a bucket is opened once because
       * its `CASH_DISCOVERY_OPENED` event says so, and a claim becomes an
       * opportunity once because of the unique index on `(project, claim)`.
       *
       * `openDiscovery` is gated by the sprint's own lifecycle and `harvest` is
       * deliberately not: winding down stops new discovery and never stops the
       * answers to what already ran arriving. Opening is bounded to one bucket
       * per project per tick, because five simultaneous missions on activation is
       * five simultaneous activations — the same bound the lens dispatch takes.
       *
       * Nothing here bypasses anything: what it creates is a candidate, which
       * still goes through the archive check, the judgment pass, the mission
       * compiler, the approval envelope, the evidence gate and all three audit
       * roles before a single claim can be harvested from it.
       */
      /*
       * The feeds: code pulls free public sources, the cheap lane's free
       * models sort them, and once a day the best few go to Claude as one
       * shortlist round (`services/feeds/run.ts`). Off until the cheap lane is
       * configured. Its own failure domain, and deferred under pressure.
       */
      await runPass(report, 'feeds', async () => {
        if (!laneConfig()) return;
        const pulled = await pullDueFeeds();
        // Code-first: installed rules recognise patterns before any model is asked.
        const detected = await runDetectors();
        const target = await shortlistProject((await listProjects()).map((one) => one.id));
        // The rest of the loop on what was just observed and detected: structure, connect, derive,
        // reason, codify, act (ALGO-19-4). Its own failure domain: a cycle that cannot run never stops the feeds.
        if (target) {
          await runFeedLoopCycle(target, { pulled, detectors: detected }).catch((error: unknown) => {
            report.passFailures.push({ pass: `feed-loop ${target}`, error: String((error as Error)?.message ?? error).slice(0, 300) });
          });
        }
        // Broken money paths: map named businesses, check their sites, file what repeats.
        await mapNextMetro();
        await checkDueSites();
        await screenFeedLeads();
        if (target) {
          // Under focus idle Routines are kept for Brain work, so the shortlist is not widened.
          const { cashSpareSurfaces } = await import('../cash/researchRoom.ts');
          const spare = await cashSpareSurfaces(target).catch(() => 0);
          await openFeedShortlist({ projectId: target, spare });
        }
      });
      // A live goal's projects first, newest first (`goalProjectsFirst`): the walk is serial and long.
      const walk = goalProjectsFirst(await listProjects(), await liveGoalProjectIds().catch(() => new Set<string>()));
      for (const project of walk) {
        // The five kernels start new questions; under database pressure they
        // wait (`db/pressure.ts`). Discovery does not stop under pressure: its
        // opening is one insert per bucket per day and its harvest files work
        // already paid for, and production Cash Mode 1 spent most of a month
        // shedding with no open round at all. Under pressure only its sweeps
        // over every opportunity wait. `operate` below still runs, because it
        // advances work already in flight.
        const shedKernels = shedding(report, `discovery-and-kernels ${project.id}`);
        try {
          const run = await runDiscovery(project.id, { sweep: !shedKernels });
          for (const failure of run.failures) {
            report.passFailures.push({ pass: `cash-discovery ${project.id}`, error: failure });
          }
          /*
           * Reported when anything happened at all, which now includes the two
           * things reconciliation does.
           *
           * `runDiscovery` has always returned four facts and this read two of
           * them — the same shape as destructuring `{ audits }` and dropping the
           * synthesis beside it. A grant written and ten ideas put back are
           * exactly what somebody watching a repaired sprint needs to see, and a
           * tick that did both while opening nothing would have reported
           * silence.
           */
          if (
            run.opened.length > 0 ||
            run.harvested.length > 0 ||
            run.authorized ||
            run.resumed.length > 0 ||
            run.signalled.length > 0
          ) {
            report.cashDiscovery.push({
              projectId: project.id,
              opened: run.opened.map((one) => one.bucketId),
              harvested: run.harvested.map((one) => one.opportunity.id),
              authorized: run.authorized,
              resumed: run.resumed,
              signalled: run.signalled,
            });
          }
        } catch (error) {
          /*
           * A sprint whose discovery could not run is left as it was — and
           * said so. This was a bare `catch {}`, so production Cash Mode 1
           * held no open discovery round with nothing anywhere saying why.
           */
          const message = (error instanceof Error ? error.message : String(error)).slice(0, 300);
          report.passFailures.push({
            pass: `cash-discovery ${project.id}`,
            error: classifyInfraFailure(error) ? `${INFRA_MARK}${message}` : message,
          });
        }

        if (!shedKernels) try {
          /*
           * And the axis that says who or what actually produces the work.
           *
           * §38's kernel says *where* to look; this one says *by whom it is
           * done*. Brain knew what it wanted to produce and held no row saying
           * who produced it — the nearest thing was one free-text line per
           * opening, with no vocabulary, no test and no way to ask the question
           * across a portfolio.
           *
           * Its own `try`, for the reason the block above has one: a labor pass
           * that threw must not stop a sprint harvesting or settling a need. It
           * is derived from rows on every tick, so a portfolio qualified before
           * it existed gets a labor map with nobody pressing anything, and it is
           * bounded by how many questions may be open at once rather than by any
           * lifetime count.
           *
           * Nothing it creates bypasses anything, and nothing it decides engages
           * anybody: a labor round is a Russell candidate that goes through the
           * archive check, the compiler, the approval envelope, the evidence
           * gate and all three audit roles, and its envelope forbids contacting,
           * quoting for or hiring anyone by name.
           */
          const labor = await runLaborKernel(project.id);
          if (
            labor.opened.length > 0 ||
            labor.decided.length > 0 ||
            labor.derived.workflows.length > 0 ||
            labor.derived.tasks.length > 0 ||
            labor.absorbed.answers.length > 0 ||
            labor.absorbed.options.length > 0 ||
            labor.absorbed.settled.length > 0
          ) {
            report.laborKernel.push({
              projectId: project.id,
              opened: labor.opened.map((one) => ({
                purpose: one.purpose,
                roundId: one.roundId,
                why: one.why,
              })),
              workflows: labor.derived.workflows.map((one) => one.id),
              tasks: labor.derived.tasks.map((one) => one.id),
              decided: labor.decided.map((one) => ({
                taskId: one.taskId,
                layer: one.productionLayer,
                reason: one.necessityReason,
              })),
              answers: labor.absorbed.answers.map((one) => one.id),
              options: labor.absorbed.options.map((one) => one.id),
              settled: labor.absorbed.settled.map((one) => one.roundId),
            });
          }
        } catch {
          /* a labor map that could not be advanced is left exactly as it was */
        }

        if (!shedKernels) try {
          /*
           * 1a-iv-f. The cross-border dealflow kernel.
           *
           * §38's kernel added *where* in the economy to look. This one adds the
           * axis a cross-border equipment transaction needs and nothing above it
           * can express: a deal has two sides, and everything hard about it —
           * whether the goods may lawfully enter that market, what it costs to
           * land them, how the trade pays somebody in the middle — lives between
           * them.
           *
           * Its own `try`, for the reason every block around it has one: a
           * dealflow pass that threw must not stop a sprint settling a need,
           * harvesting what already ran, or advancing its map.
           *
           * Nothing it creates bypasses anything. A round is a Russell
           * candidate, and it goes through the archive check, the judgment pass,
           * the compiler, the approval envelope, the evidence gate and all three
           * audit roles exactly as a bucket does. A deal that becomes real is
           * promoted into a `cash_opportunities` row and pursued by the
           * machinery Cash Mode already has, so there is no second lifecycle
           * here and no second work queue.
           */
          const dealflow = await runDealflowKernel(project.id);
          if (
            dealflow.opened.length > 0 ||
            dealflow.paired.length > 0 ||
            dealflow.promoted.length > 0 ||
            dealflow.filed.parties.length > 0 ||
            dealflow.filed.requirements.length > 0 ||
            dealflow.filed.costs.length > 0 ||
            dealflow.filed.structures.length > 0 ||
            dealflow.filed.settled.length > 0
          ) {
            report.dealflowKernel.push({
              projectId: project.id,
              opened: dealflow.opened.map((one) => ({
                purpose: one.purpose,
                roundId: one.roundId,
                why: one.why,
              })),
              parties: dealflow.filed.parties.map((one) => one.id),
              requirements: dealflow.filed.requirements.map((one) => one.id),
              costs: dealflow.filed.costs.map((one) => one.id),
              structures: dealflow.filed.structures.map((one) => one.id),
              paired: dealflow.paired.map((one) => one.id),
              promoted: dealflow.promoted.map((one) => one.dealId),
              settled: dealflow.filed.settled.map((one) => one.roundId),
            });
          }
        } catch {
          /* a dealflow pass that could not run leaves every row exactly as it was */
        }

        if (!shedKernels) try {
          /*
           * 1a-iv-g. The puzzle products and production kernel.
           *
           * The first kernel here that holds an artifact Brain **made** rather
           * than facts it read somewhere. A puzzle is the one thing in this
           * repository Brain can both produce and prove — it can generate a
           * sudoku and then demonstrate, from the printed grid alone, that it
           * has exactly one solution — and the pass turns that into a catalog,
           * products compiled from it, and the research about who buys them.
           *
           * Its own `try`, for the reason every block around it has one: a
           * puzzle pass that threw must not stop a sprint settling a need,
           * harvesting what already ran, or advancing its map.
           *
           * Nothing it creates bypasses anything. A round is a Russell
           * candidate, and it goes through the archive check, the judgment pass,
           * the compiler, the approval envelope, the evidence gate and all three
           * audit roles exactly as a bucket does. A product that becomes
           * sellable is promoted into a `cash_opportunities` row and pursued by
           * the machinery Cash Mode already has, so there is no second lifecycle
           * here and no second work queue.
           */
          const puzzle = await runPuzzleKernel(project.id);
          if (
            puzzle.opened.length > 0 ||
            puzzle.systems.length > 0 ||
            puzzle.batches.length > 0 ||
            puzzle.compiled.length > 0 ||
            puzzle.promoted.length > 0 ||
            puzzle.filed.formats.length > 0 ||
            puzzle.filed.demand.length > 0 ||
            puzzle.filed.routes.length > 0 ||
            puzzle.filed.economics.length > 0 ||
            puzzle.filed.constraints.length > 0 ||
            puzzle.filed.settled.length > 0
          ) {
            report.puzzleKernel.push({
              projectId: project.id,
              opened: puzzle.opened.map((one) => ({
                purpose: one.purpose,
                roundId: one.roundId,
                why: one.why,
              })),
              formats: puzzle.filed.formats.map((one) => one.id),
              demand: puzzle.filed.demand.map((one) => one.id),
              routes: puzzle.filed.routes.map((one) => one.id),
              economics: puzzle.filed.economics.map((one) => one.id),
              constraints: puzzle.filed.constraints.map((one) => one.id),
              systems: puzzle.systems.map((one) => one.id),
              /*
               * What was made and what was refused, both. A batch that produced
               * nothing because its generator is failing is the more useful
               * half, and reporting only the successes would hide exactly the
               * condition the defect ceiling exists to catch.
               */
              made: puzzle.batches.reduce((sum, one) => sum + one.made.length, 0),
              refused: puzzle.batches.reduce((sum, one) => sum + one.invalid.length, 0),
              blocked: puzzle.batches
                .filter((one) => one.blocked !== null)
                .map((one) => ({ masterId: one.masterId, why: one.blocked as string })),
              compiled: puzzle.compiled.map((one) => one.id),
              promoted: puzzle.promoted.map((one) => one.productId),
              settled: puzzle.filed.settled.map((one) => one.roundId),
            });
          }
        } catch {
          /* a puzzle pass that could not run leaves every row exactly as it was */
        }

        if (!shedKernels) try {
          /*
           * And the long-horizon question the sprints run underneath.
           *
           * §38's kernel answers *where in the economy money is reachable*; this
           * one answers *which machine to build next, and what building it makes
           * possible*. They are independent on purpose — a project may run either,
           * both or neither — so this pass asks about every project rather than
           * only the ones holding a sprint, and one read of
           * `manufacturing_programs` answers it for the many that hold neither.
           *
           * Its own `try`, for the reason every block around it has one: a kernel
           * pass that threw must not stop a sprint settling a need or harvesting
           * what already ran.
           *
           * Nothing it creates bypasses anything. A programme round is a Russell
           * candidate, and it goes through the archive check, the judgment pass,
           * the compiler, the approval envelope, the evidence gate and all three
           * audit roles exactly as a bucket does. And nothing it does can record
           * that this company holds a capability: that is a person's, and there
           * is no path to it from here.
           */
          const programme = await runManufacturingKernel(project.id);
          if (
            programme.opened.length > 0 ||
            programme.absorbed.categories.length > 0 ||
            programme.absorbed.capabilities.length > 0 ||
            programme.absorbed.edges.length > 0 ||
            programme.absorbed.evidence.length > 0 ||
            programme.absorbed.settled.length > 0
          ) {
            report.manufacturingKernel.push({
              projectId: project.id,
              opened: programme.opened.map((one) => ({
                purpose: one.purpose,
                roundId: one.roundId,
                why: one.why,
              })),
              categories: programme.absorbed.categories.map((one) => one.id),
              capabilities: programme.absorbed.capabilities.map((one) => one.id),
              edges: programme.absorbed.edges.map((one) => one.id),
              evidence: programme.absorbed.evidence.map((one) => one.id),
              settled: programme.absorbed.settled.map((one) => one.roundId),
            });
          }
        } catch {
          /* a ladder that could not be advanced is left exactly as it was */
        }

        try {
          /*
           * And the part where Brain acts on what a piece says it needs.
           *
           * Its own `try`, because the two are separate answers with separate
           * remedies: a harvest that threw must not also stop Brain settling a
           * need whose capability has arrived, and the pass that raises needs
           * runs whether or not anything new was discovered this tick.
           *
           * `required_capabilities` was written by the card and read by nothing,
           * so a piece could declare that collecting its money needs a payment
           * processor and reach READY against a Brain that has none and had
           * never been asked. `closeNeed` set a status and resumed nothing,
           * because nothing recorded what had been waiting — a person could
           * answer the same need repeatedly and never learn their answer was
           * recorded and ignored.
           *
           * Derived from rows on every tick rather than hooked to the moment a
           * card changed, which is what reaches the pieces already stranded. It
           * gates nothing: an open need is a valid execution state and Brain
           * carries on around it.
           */
          const operated = await withGoalLimitsMemo(() => operate(project.id));
          for (const failure of operated.failures) {
            report.passFailures.push({ pass: `cash ${failure.step} ${project.id}`, error: failure.error });
          }
          const raised = [
            ...operated.capabilities.raised,
            ...operated.gaps.map((one) => one.needId),
          ];
          if (
            raised.length > 0 ||
            operated.capabilities.settled.length > 0 ||
            operated.continuations.length > 0 ||
            operated.dependentWork.length > 0 ||
            operated.research.applied.length > 0 ||
            operated.proposed.length > 0 ||
            operated.validations.started.length > 0 ||
            operated.validations.settled.length > 0 ||
            operated.monetization.pathsAdded.length > 0 ||
            operated.monetization.moved > 0
          ) {
            report.cashOperations.push({
              projectId: project.id,
              needsRaised: raised,
              needsSettled: operated.capabilities.settled,
              resumed: operated.continuations.filter((one) => one.resumed).map((one) => one.needId),
              dependentWork: operated.dependentWork.map((one) => one.candidateId),
              cardsAnswered: operated.research.applied.map((one) => one.needId),
              termsProposed: operated.proposed.map((one) => one.opportunityId),
              validationsStarted: operated.validations.started.map((one) => one.opportunityId),
              validationsSettled: operated.validations.settled.map(
                (one) => `${one.opportunityId}=${one.to}`,
              ),
              monetizationPathsAdded: operated.monetization.pathsAdded,
              monetizationMoved: operated.monetization.moved,
            });
          }
        } catch (error) {
          // A sprint whose operating pass could not run is left as it was, and the tick says why.
          report.passFailures.push({
            pass: `cash-operate ${project.id}`,
            error: (error instanceof Error ? error.message : String(error)).slice(0, 300),
          });
        }

        try {
          /*
           * Openings that are freelance-marketplace listings are put away with
           * their research (`cash/retireListings.ts`). Derived from rows, so it
           * reaches what was filed before the rule, and idempotent.
           */
          const retired = await retireMarketplaceListings(project.id);
          if (
            retired.archived.length + retired.needsWithdrawn.length + retired.candidatesRejected.length +
              retired.missionsCancelled.length + retired.packetsCancelled.length > 0
          ) {
            report.listingsRetired.push({ projectId: project.id, ...retired });
          }
        } catch {
          /* a retirement pass that could not run is retried next tick */
        }

        try {
          /*
           * Research still running on an opening no live goal may use — one the
           * goal's owner excluded, a closed one, one the owner would have to
           * work physically — is stopped (`cash/retireListings.ts`), so its
           * fleet slots go to openings that can still become a sale.
           */
          await releaseUnworthyResearch(project.id, cashNow());
        } catch {
          /* retried next tick */
        }
      }
    });

    const industryProgress = { projectId: '', phase: 'project list', since: performance.now(), processed: 0, total: 0 };
    const industryPhase = (phase: string) => {
      industryProgress.phase = phase;
      industryProgress.since = performance.now();
    };
    const runIndustryKernel = (projectId: string) => runProjectIndustryKernel(projectId, industryPhase);
    const industryLimit = passLimitMs();
    await runPass(report, 'industry-kernels', async () => {
      const remaining = await runIndustryProjectSlice(async () => {
        // Retry startup provisioning if storage was temporarily unavailable.
        industryPhase('GB2 initialization');
        const gb2 = await provisionSystemCommercialDiscoveryAuthority().catch((error: unknown) => {
          report.passFailures.push({
            pass: 'GB2 initialization',
            error: (error instanceof Error ? error.message : String(error)).slice(0, 300),
          });
          return null;
        });
        industryPhase('project list');
        // Preserve the ordinary sprint discovery entrance before the industry scan.
        // A timed-out project pass still returns here, and later ticks skip its
        // outstanding run without skipping standing discovery.
        const projects = goalProjectsFirst(await listProjects(), await liveGoalProjectIds().catch(() => new Set<string>()));
        const gb2Index = gb2 ? projects.findIndex((project) => project.id === gb2.projectId) : -1;
        if (gb2Index > 0) projects.unshift(...projects.splice(gb2Index, 1));
        industryProgress.total = projects.length;
        return projects;
      }, industrySweepVisited, industryLimit, async (project) => {
        industryProgress.projectId = project.id;
        try {
          const kernel = await runIndustryKernel(project.id);
          if (
            kernel.opened.length > 0 ||
            kernel.absorbed.nodes.length > 0 ||
            kernel.absorbed.constraints.length > 0 ||
            kernel.absorbed.capital.length > 0 ||
            kernel.absorbed.settled.length > 0
          ) {
            report.industryKernel.push({
              projectId: project.id,
              opened: kernel.opened.map((one) => ({
                purpose: one.purpose,
                roundId: one.roundId,
                why: one.why,
              })),
              subjects: kernel.absorbed.nodes.map((one) => one.id),
              constraints: kernel.absorbed.constraints.map((one) => one.id),
              capital: kernel.absorbed.capital.map((one) => one.id),
              settled: kernel.absorbed.settled.map((one) => one.roundId),
            });
          }
          for (const failure of kernel.failures ?? []) {
            report.passFailures.push({ pass: `industry-kernel ${project.id}`, error: failure });
            console.error(`[brain] industry kernel ${project.id}: ${failure}`);
          }
        } catch (error) {
          // Recorded, never swallowed: a silent kernel is how the map stopped growing.
          const message = error instanceof Error ? error.message : String(error);
          report.passFailures.push({ pass: `industry-kernel ${project.id}`, error: message });
          console.error(`[brain] industry kernel ${project.id}: ${message}`);
        } finally {
          industryProgress.processed++;
        }
      });
      if (remaining > 0) (report.deferred ??= []).push(`industry-kernels (${remaining} projects remain in this sweep)`);
    }, industryLimit, () => {
      const { projectId, phase, since, processed, total } = industryProgress;
      return `${phase} ${Math.round((performance.now() - since) / 1000)}s${projectId ? ` on ${projectId} (${processed}/${total} processed)` : ''}`;
    });

    /*
     * Queued research ideas the rows prove obsolete — a withdrawn or answered
     * question, a closed or market-level opening, an ended goal, a duplicate —
     * leave scheduling so the research grant's slots go to live work
     * (`research/backlog.ts`, owner 2026-11-24). Rows are kept; one event per
     * project says which and why. Throttled inside to every thirty minutes.
     */
    try {
      const { retireObsoleteIdeasIfDue } = await import('../research/backlog.ts');
      await retireObsoleteIdeasIfDue();
    } catch {
      /* retried on a later tick */
    }

    /*
     * 1e-iv. Carry asked lenses to a worker, and read the answers back.
     *
     * The frontier's five DERIVED lenses are answered above, from rows. The
     * five ASKED ones are questions only a reader can settle, and this is the
     * path from a person asking one to a validated row — `services/russell/
     * inquiry.ts`, carried by the same bin fleet a Russell turn uses.
     *
     * Dispatch is bounded per tick for the reason every other fire is: a
     * project with five open lenses must not become five simultaneous
     * activations, and the ones left waiting are picked up next tick.
     * `dispatchInquiry` claims with a guarded UPDATE before it creates the bin,
     * so a redelivered tick cannot produce two bins for one question.
     */
    await runPass(report, 'lens-inquiries', async () => {
      for (const inquiry of await pendingInquiries(3)) {
        try {
          await dispatchInquiry(inquiry);
          report.lensInquiries.dispatched += 1;
        } catch {
          /* a lens that could not be dispatched stays REQUESTED and is retried */
        }
      }
      for (const inquiry of await runningInquiries(10)) {
        try {
          const settled = await settleInquiry(inquiry);
          if (settled.state !== 'RUNNING') report.lensInquiries.settled += 1;
        } catch {
          /* an inquiry whose bin could not be read stays RUNNING */
        }
      }
    });

    /*
     * 1f. Park what the packet stopped on.
     *
     * Before the resume step, so a park and its answer cannot be processed in
     * the wrong order within one tick, and before the launch step, so a project
     * whose mission is waiting on a person does not start another one in front
     * of it.
     */
    const parkedStopped = await runPass(report, 'park-stopped', async () => {
      for (const parked of await parkStoppedMissions(cycle.maxEventsPerCycle)) {
        report.needsHuman.push(parked);
      }
    });


    /*
     * 2. Carry out what a person answered.
     *
     * This used to flip the mission back to `RUNNING` and mark the request
     * resumed, which looked like an answering transition and was not one: the
     * *packet* was still stopped, so the next tick parked the mission again.
     * A person could answer the same question forever and never see it move.
     *
     * `resumeAnsweredRequest` performs the decision — the authorization, or the
     * stop — and says whether it succeeded. A request it could not carry out is
     * **put back in front of the person**, because a decision recorded as
     * acted-on and not acted-on is the exact failure this whole path exists to
     * prevent.
     *
     * It used to be left `ANSWERED`, and the comment here said that kept it
     * visible. It did not: `listOpenRequests` selects `state = 'OPEN'`, so the
     * card left Needs You the instant the person clicked and nothing ever
     * happened — the same disappearance, one state along. `reopenAnswered`
     * undoes the answer and narrows the choices to the ones that can still act,
     * so what comes back is a card whose remaining options are true.
     */
    /*
     * 1g. Answer the research parks the standing grant already covers (§80):
     * file what was accepted with its gaps named, or decline what nothing
     * cleared. Before the resume step, so the answer is carried out this tick.
     */
    await runPass(report, 'routine-decisions', async () => {
      const { answerRoutineParks } = await import('./routineDecisions.ts');
      for (const decision of await answerRoutineParks({ limit: 200 })) {
        if (decision.choice) report.routineDecisions.push(decision);
      }
    });
    // The same decision for a park no card was ever opened for (judge parks, packets with no mission).
    await runPass(report, 'unasked-parks', async () => {
      const { answerUnaskedParks } = await import('./routineDecisions.ts');
      for (const decision of await answerUnaskedParks({ limit: 50 })) {
        if (decision.decided) report.routineDecisions.push({ requestId: '', missionId: null, choice: 'RECORD_GAPS', reason: `${decision.orchestrationId}: ${decision.reason}` });
      }
    });

    // A RECORD_GAPS decision whose packet re-parked on spent audit attempts is carried out again.
    await runPass(report, 'refile-decided-parks', async () => {
      const { refileDecidedParks } = await import('./routineDecisions.ts');
      await refileDecidedParks({ limit: 5 });
    });

    await runPass(report, 'answered-requests', async () => {
      // The whole backlog, not one cycle's worth: an answer waiting for a
      // research slot keeps its place, and a window that size would hide a
      // newer answer behind it for ever.
      for (const request of await listAnsweredRequests(500)) {
        const outcome = await resumeAnsweredRequest(request);
        if (outcome.deferred) {
          /*
           * Deferred for a research slot is a wait only while the mission still
           * waits on this answer. Every answer the deferral applies to is carried
           * out through a transition guarded on NEEDS_HUMAN, so once the mission
           * has left it no slot will ever make the answer apply, and deferring
           * it again each cycle kept the card unresolved for ever — the loop the
           * operator kept breaking by hand (43 moot withdrawals in a week).
           * Settled as moot instead, through `reopenAnswered`'s guarded
           * withdrawal and the operator's one `moot` predicate.
           */
          const mission = request.missionId ? await getMission(request.missionId) : null;
          if (mission && mission.state !== 'NEEDS_HUMAN') {
            await settleUnresolvedAnswer(report, request, MISSION_LEFT_NEEDS_YOU);
            continue;
          }
          report.unresolvedAnswers.push({ requestId: request.id, reason: outcome.reason });
          continue;
        }
        if (!outcome.settled) {
          await settleUnresolvedAnswer(report, request, outcome.reason);
          continue;
        }
        if (await markResumed(request.id)) report.resumed.push(request.id);
      }
    });

    /*
     * 2b. A packet that stopped waiting on a person by itself, and plans the
     * envelope refused that it now admits. After the answers above, so a
     * person's decision is never kept waiting behind Brain's own re-asks for
     * the same free research slots.
     */
    await runPass(report, 'unpark-resolved', async () => {
      await reaskRefusedPlans(500);
      await unparkResolvedMissions(cycle.maxEventsPerCycle);
    });

    // 3. Recover what a deadline passed.
    await runPass(report, 'expired-probes', async () => {
      for (const probe of await listExpiredProbes(cycleNow())) {
        const ended = await completeProbe({
          probeId: probe.id,
          outcome: 'UNKNOWN',
          explanation: 'the probe reached its deadline before it could settle the question',
        });
        if (ended) report.expiredProbes.push(probe.id);
      }
    });

    /*
     * 3b. Take the cheap look before committing capacity.
     *
     * A candidate Russell judged `EXPLORE` is one where a bounded look is worth
     * more than a packet, so it gets one — at most one per tick, so a backlog of
     * them cannot turn a tick into a crawl. The probe spends nothing and calls
     * no model; what it buys is the right to *not* spend the allowance a full
     * mission would.
     */
    await runPass(report, 'probes', async () => {
      for (const candidate of await exploring(1)) {
        const opened = await openProbe({
          candidateId: candidate.id,
          question: candidate.statement,
          maxLookups: GENERAL_LIGHT_PROBE_V1.maxLookups,
        });
        if (!opened.ok || !opened.probe) continue;
        // A probe already settled is not run again; `runProbe` is re-entrant and
        // `completeProbe` is guarded, so this is belt and braces rather than the
        // guarantee.
        if (opened.probe.state === 'COMPLETE' || opened.probe.state === 'FAILED') continue;
        const ran = await runProbe({ probeId: opened.probe.id });
        if (ran.ok) report.probed.push(opened.probe.id);
      }
    });

    // A launch that crashed between its steps is finished here rather than at
    // boot only, so a mission half-built at 3am does not wait for a restart.
    await runPass(report, 'repair-launches', async () => {
      await repairLaunches();
    });

    /*
     * Rank what was judged before its envelope declared a rank.
     *
     * Before the launch step, so an idea this moves can take a slot in the same
     * pass rather than waiting one out. Derived from rows, because
     * `judgeCandidate` writes the rank and only ever sees an unjudged
     * candidate — so everything judged earlier would have kept a null ordinal
     * for ever, which is the whole reason this exists rather than the judgment
     * being enough on its own.
     */
    await runPass(report, 'launch-ordinals', async () => {
      for (const id of await applyDeclaredLaunchOrdinals(cycle.maxEventsPerCycle)) {
        report.ranked.push(id);
      }
    });

    // 4. Start at most one thing.
    /*
     * Launch is the one pass that must not run after its guards failed. A
     * lapsed hold reads to `reserve` as a free slot, so launching after the
     * renewal failed could start a mission over the grant's concurrency; and a
     * mission waiting on a person must be parked before another is started in
     * front of it. Skipped this tick, recorded, and asked again next tick.
     */
    if (!renewed || !parkedStopped) {
      report.passFailures.push({
        pass: 'launch',
        error: 'skipped: a pass it depends on (renew-reservations or park-stopped) failed this tick',
      });
    } else await runPass(report, 'launch', async () => {
      const launchable = await nextLaunchable(cycle.maxEventsPerCycle);
      /*
       * Free research slots are filled, not trickled (§98). The cycle's bound
       * stops Russell's own output — a follow-on — from becoming its own input
       * without limit, and it still binds follow-ons. Production, 2026-11-09:
       * 138 launchable ideas beside 88 free grant slots at one launch a tick.
       * Fresh ideas may now take up to SLOT_FILL_PER_TICK of the free slots;
       * `reserve` still refuses any launch over a grant's at-once ceiling.
       *
       * The free slots are counted from this window itself — the ideas it put
       * first because they fit their own grant's free slots — which is the
       * number the capacity reader reports, so the two cannot disagree.
       */
      /*
       * Past the floor, while the tick's launch budget lasts (production
       * 2026-11-25 06:00–09:05Z: 5–10 missions launched every ten minutes,
       * one fill a tick, while the capacity reader counted 43–56 fitting
       * ideas sample after sample). Every slot it can take is a free one in
       * the idea's own grant; `reserve` still refuses past a ceiling.
       */
      const fillMax = databasePressure().state === 'SHEDDING' ? SLOT_FILL_PER_TICK : SLOT_FILL_MAX_PER_TICK;
      const fill = Math.min(fillMax, launchable.filter((entry) => entry.fitsFreeSlot).length);
      const limit = Math.max(cycle.maxLaunchesPerCycle, fill);
      const window = await withReservedBootstrapLaunchTurn(report, launchable, cycle.maxEventsPerCycle);
      const launchStarted = Date.now();
      let started = 0;
      let followOns = 0;
      for (const entry of window) {
        if (entry.followOnOfMissionId && followOns >= cycle.maxLaunchesPerCycle) continue;
        const overBudget =
          started >= Math.max(cycle.maxLaunchesPerCycle, SLOT_FILL_PER_TICK) && Date.now() - launchStarted >= LAUNCH_FILL_BUDGET_MS;
        if (started >= limit || overBudget) {
          // The bound stopped the tick, and the rest stay queued for the next
          // one. Preserved rather than dropped: a candidate that lost a race for
          // a slot has not been decided against.
          report.bounded = true;
          break;
        }
        const outcome = await launch({ ...entry.spec, candidateId: entry.candidateId });
        if (outcome.ok && !outcome.replayed) {
          report.launched.push(outcome.mission!.id);
          started += 1;
          if (entry.followOnOfMissionId) followOns += 1;
          /*
           * And now the parent can be told, because only now does the follow-on
           * have a mission id.
           *
           * `setNextMission` is guarded on `next_mission_id IS NULL`, so a
           * redelivery, a second candidate somebody created by hand, or a replay
           * links nothing: the first one wins and the rest are ordinary
           * no-answers. That guard is what makes "exactly one" a property of the
           * database rather than of this loop running exactly once.
           */
          if (entry.followOnOfMissionId) {
            const linked = await setNextMission({
              missionId: entry.followOnOfMissionId,
              nextMissionId: outcome.mission!.id,
            });
            if (linked) {
              report.linkedNext.push({
                missionId: entry.followOnOfMissionId,
                nextMissionId: outcome.mission!.id,
              });
            }
          }
        } else if (!outcome.ok && outcome.kind === 'ALREADY_RESEARCHED') {
          /*
           * The answering transition for an idea that has nowhere left to go.
           *
           * There used to be a redo step here: a mission that produced nothing
           * sent its idea back to a worker for a different specification. With a
           * compiled specification there is no different one to write, so a redo
           * would be the same search twice — which is exactly what §15 forbids
           * and exactly what production did, three times, in four minutes.
           *
           * So the idea is parked with the run's own recorded reason instead of
           * sitting `QUEUED` while `launch()` refuses it every thirty seconds in
           * silence. `PARKED` has a person's override as its way back, and a
           * compiler change legitimately produces a new specification, which is
           * the other way out. Neither of them is a button somebody has to press
           * to keep the loop honest.
           */
          const parked = await parkResearchedIdea(entry.candidateId, outcome.reason);
          if (parked) report.parked.push({ candidateId: entry.candidateId, reason: parked });
        } else if (!outcome.ok && outcome.refusedBy === 'IN_TOTAL') {
          /*
           * A wall, not a queue, and the difference decides whether a person
           * hears about it.
           *
           * This branch did not exist. A cumulative refusal's reason matches
           * neither prefix below, so it fell through every case and was dropped
           * from the report — a queued idea sat behind a spent ceiling in total
           * silence, on every tick, with the briefing saying nobody was needed.
           *
           * `AT_ONCE` deliberately still falls through: something is running and
           * this starts when it finishes. Reporting that as a blocker would
           * teach a person to ignore the one that is.
           */
          report.parked.push({ candidateId: entry.candidateId, reason: outcome.reason });
        } else if (!outcome.ok && outcome.reason.startsWith('INSUFFICIENT_')) {
          // Reported rather than counted against the launch bound: a parked
          // mission consumed no slot, and a fleet short of a capability must not
          // starve the missions that never asked for it.
          report.parked.push({ candidateId: entry.candidateId, reason: outcome.reason });
        } else if (!outcome.ok && outcome.reason.startsWith('NO_HEALTHY_EXECUTION_SURFACE')) {
          report.parked.push({ candidateId: entry.candidateId, reason: outcome.reason });
        }
      }
    });

    /*
     * Last: every nonterminal bin must have claimable work, live work, a
     * bounded retry, or one decision a person can actually take.
     *
     * `reconcileBins` is that rule and it had no caller outside the operator
     * script, which is how production reached a bin sitting `READY` at 5/5
     * with its packet's remaining audit roles queued and claimable: not
     * dispatchable, so no worker; not terminal, so no report; and nothing
     * anywhere looking. Conservative by construction — it only ever escalates,
     * never completes — so putting it on the tick adds a producer for an
     * existing escalation rather than a new decision.
     */
    await runPass(report, 'reconcile-bins', async () => {
      const reconciled = await reconcileBins();
      report.escalatedBins = reconciled.details.map((detail) => ({
        binId: detail.binId,
        reason: detail.reason,
      }));
    });

    /*
     * And whose capacity each worker is, where a row can prove it.
     *
     * Derived here rather than hooked to the moment a connection completes, for
     * the reason every other reconciliation on this tick is: it reaches the
     * workers already registered, and a hook fixes one entrance while the rows
     * reach every entrance plus the ones already stranded. It authorizes
     * nothing and is wrapped for the same reason the rest of this block is —
     * metadata must never stop a mission writing back.
     */
    await runPass(report, 'worker-ownership', async () => {
      await reconcileWorkerOwnership();
    });

    await observeRussellPass(report, 'complete-cycle', () => completeCycle({
      owner,
      generation,
      cursorAt: cycleNow(),
      // Recorded on the row, so a pass that keeps failing is a reading
      // somebody can take rather than something only the process saw.
      // Prefixed so the projections that turn a failed *tick* into a DEGRADED
      // status on every project's Home can tell it apart: a pass that failed
      // is retried next tick, and its error text is an operator's reading,
      // not something to show every member of every project.
      error:
        report.passFailures.length > 0
          ? `${PASS_FAILURE_PREFIX}${report.passFailures.map((f) => `${f.pass}: ${f.error}`).join(' | ')}`.slice(0, 2000)
          : null,
    }));
    return report;
  } catch (error) {
    await observeRussellPass(report, 'complete-cycle', () => completeCycle({
      owner,
      generation,
      error: error instanceof Error ? error.message : String(error),
    }));
    throw error;
  } finally {
    endProgress();
    endTickReading();
  }
}

/**
 * Missions whose packet may have finished while nobody was looking.
 *
 * Read from rows rather than from an event stream, because §12A is explicit
 * that the observer cannot rely solely on best-effort delivery: a bin event may
 * be swallowed, and a completion nobody heard about must still be noticed. This
 * is that re-derivation, and it is bounded per tick so one pass cannot walk the
 * whole table.
 */
/**
 * Attach the packet's filed document, its audit and its layer to the mission.
 *
 * Separate from the writeback because it is a *reading*, not a decision: it
 * copies ids Brain already holds onto the row that needs them, and returns the
 * mission as it now stands. If the packet has filed nothing yet there is
 * nothing to copy and the mission comes back unchanged, which is the ordinary
 * case on most ticks.
 *
 * **It re-reads every time, and the early return it used to have was half the
 * defect.** Skipping the work once the document and the audit were both
 * non-null is correct exactly while a packet is audited once — and §22's
 * `OTHER_LAYER` handoff is the case where it is not. A re-audited packet has a
 * new verdict and, usually, a new layer; a mission that stopped looking cited
 * the round that said the work belonged somewhere else, and the writeback filed
 * the project's conclusion under it. Non-null is not the same fact as current.
 *
 * The other half was the lookup itself, and `completionLinks.ts` holds both the
 * rule and the account of what it got wrong. It lives there rather than here
 * because the reconciliation of a mission that already wrote back has to apply
 * the identical rule, and two readers of one derivation must not become two
 * derivations.
 */
async function linkFiledWork(mission: RussellMission): Promise<RussellMission> {
  return (await alignMissionLinks(mission)).mission;
}

async function missionsAwaitingWriteback(limit: number): Promise<RussellMission[]> {
  const rows = await getDb().all<{ id: string }>(
    /*
     * Only missions whose packet has ended. `outcomeOf` answers null for every
     * other one, so this filter loses nothing — but without it the window was
     * the oldest-updated live missions Brain-wide, which are the ones still
     * running, and a mission whose packet had ended waited behind them holding
     * its research slot (production 2026-11-17: 41 RUNNING missions, 22–26 live
     * holds against a ceiling of 13).
     */
    // A finished packet with nothing filed yet is left for a later tick by the
    // caller, so those go last and cannot fill the window either.
    `SELECT m.id AS id FROM russell_missions m
       JOIN research_orchestrations o ON o.id = m.orchestration_id
      WHERE m.writeback_at IS NULL
        AND m.state IN ('RUNNING','LAUNCHING','WAITING')
        AND o.status IN ('COMPLETE','COMPLETE_WITH_GAPS','FAILED','CANCELLED')
      ORDER BY CASE WHEN o.status IN ('FAILED','CANCELLED') OR o.document_id IS NOT NULL THEN 0 ELSE 1 END,
               m.updated_at, m.rowid
      LIMIT ?`,
    [Math.max(1, limit)],
  );
  const missions: RussellMission[] = [];
  for (const row of rows) {
    const mission = await getMission(row.id);
    if (mission) missions.push(mission);
  }
  return missions;
}

/*
 * Only rows that could launch, filtered before the window rather than after.
 *
 * `LIMIT` used to apply to every QUEUED candidate in the Brain, and the loop
 * then dropped the ones it could not act on. Two kinds stay QUEUED for ever and
 * can never launch from here, so once fifty of them sat at the front of the
 * order nothing behind them was ever looked at:
 *
 *   - one with no compiled `missionSpec`, skipped without a word;
 *   - one whose idea already has a mission that is live, parked or DONE — a
 *     launch only replays that row (or refuses a DONE one with no state
 *     change), and a launched candidate stays QUEUED by design. Live missions
 *     are repaired by `repairLaunches`, which selects on the mission rather
 *     than on this window, so nothing that pass needs is taken away.
 *
 * Production, 2026-10-01: a hundred QUEUED ideas in one sprint, and every deep
 * dive's candidate sat QUEUED with no mission until the six-hour stall
 * backstop closed it. A FAILED or CANCELLED mission still leaves the idea
 * eligible, because a new specification may launch and an old one is answered
 * by the `ALREADY_RESEARCHED` transition in the launch pass.
 *
 * Shared by `nextLaunchable` and the capacity reader (`launchableByProject`),
 * so "waiting" means the same rows to both.
 */
const LAUNCHABLE_CANDIDATES = `russell_candidates c
      WHERE c.state = 'QUEUED' AND c.project_id IS NOT NULL
        -- The stored readiness when derived (§129); the judgment is read only for a row not yet derived.
        AND COALESCE(c.mission_spec_ready, CASE WHEN c.judgment LIKE '%"missionSpec"%' THEN 1 ELSE 0 END) = 1
        AND NOT EXISTS (
          -- The idea's latest mission, as launch() itself reads it
          -- (latestMissionForCandidate: highest attempt, then newest).
          SELECT 1 FROM russell_missions m
           WHERE m.candidate_id = c.id
             AND m.state NOT IN ('FAILED','CANCELLED')
             AND NOT EXISTS (
               SELECT 1 FROM russell_missions n
                WHERE n.candidate_id = c.id
                  AND (n.attempt > m.attempt
                       OR (n.attempt = m.attempt AND n.created_at > m.created_at))
             )
        )`;

/** One project's launchable ideas beside its research grant's slots, as `launch()` resolves and `reserve` enforces them. */
export interface ProjectLaunchSlots {
  projectId: string;
  /** Ideas that could launch from here, by `nextLaunchable`'s own predicate. */
  waiting: number;
  /** The research grant's at-once ceiling and live holds; null when no grant governs research in this project. */
  slots: { goalId: string; cap: number; live: number } | null;
  /** Slots free now; 0 when there is no grant. */
  free: number;
}

/** Count this project's ideas (optionally one exact idea) by `nextLaunchable`'s predicate. */
export async function launchableInProject(projectId: string, candidateId?: string): Promise<number> {
  const row = await getDb().get<{ n: number | string }>(
    `SELECT COUNT(*) AS n FROM ${LAUNCHABLE_CANDIDATES} AND c.project_id = ?${candidateId === undefined ? '' : ' AND c.id = ?'}`,
    candidateId === undefined ? [projectId] : [projectId, candidateId],
  );
  return Number(row?.n ?? 0);
}

/**
 * Every project with a launchable idea, and how many of its grant's slots are
 * free. The one reading both the launch window and the capacity reader
 * (`engineering/watchdog.ts`) are built on.
 */
export async function launchableByProject(): Promise<ProjectLaunchSlots[]> {
  const rows = await getDb().all<{ project_id: string; n: number | string }>(
    `SELECT c.project_id, COUNT(*) AS n FROM ${LAUNCHABLE_CANDIDATES} GROUP BY c.project_id`,
  );
  const capacity = await researchMissionSlotsByProject(rows.map((row) => row.project_id)).catch(() => null);
  return rows.map((row) => {
    const slots = capacity?.get(row.project_id) ?? null;
    return {
      projectId: row.project_id,
      waiting: Number(row.n),
      slots,
      free: slots ? Math.max(0, slots.cap - slots.live) : 0,
    };
  });
}

export interface LaunchWindowEntry {
  candidateId: string;
  /** The mission this idea follows on from, when it is a follow-on. */
  followOnOfMissionId: string | null;
  /**
   * Whether this idea is one of its project's best ideas that fit the free
   * slots of the project's research grant now — the ones `launch()` will not
   * refuse `AT_ONCE`. The capacity reader counts exactly these.
   */
  fitsFreeSlot: boolean;
  spec: Omit<LaunchInput, 'candidateId'>;
}

/**
 * The next candidates that could become missions, best first.
 *
 * A candidate is launchable only if it already carries a complete mission
 * specification, and the loop still does not compose one here. It is compiled
 * at the moment the idea is judged, by `compileMission`, from the candidate,
 * the person's own message, the archive's answer and the limits of the envelope
 * the project's standing authorization names — deterministically and in code,
 * so the specification has an accountable author and cannot widen its own
 * scope. Reading it back at launch time and composing it at launch time are
 * different things, and only the first happens below.
 *
 * So an unjudged candidate simply is not eligible here, and stays queued until
 * the judgment pass compiles one.
 */
export async function nextLaunchable(
  limit: number,
  projectSlots?: readonly ProjectLaunchSlots[],
): Promise<LaunchWindowEntry[]> {
  /*
   * Ideas that fit a free slot come first, whatever their rank Brain-wide.
   *
   * The window used to be the best `limit` ideas in the whole Brain, and a
   * grant's slots serve only its own project. So once more ideas than the
   * window sat in projects whose grants were full, every tick filled the
   * window with ideas `launch()` refused `AT_ONCE`, and the ideas in projects
   * with free slots — further down the Brain-wide order — were never looked
   * at. Production, 2026-11-15 07:46Z-07:49Z: 504 waiting, 11 of 16 slots
   * running, and the capacity reader saying "3->5 launchable idea(s) have a
   * free slot" sample after sample while none launched.
   *
   * The slots are the ones `launch()` resolves and `reserve` enforces
   * (`launchableByProject`), so this is one predicate with the reader rather
   * than a second opinion. Each project's best ideas up to its free slots are
   * marked and put first; everything else keeps its old order behind them, so
   * an idea refused for another reason (already researched, a spent ceiling)
   * is still reached and answered. `reserve` remains the guarantee.
   *
   * **Among the ideas that fit, each project's best goes before any project's
   * second**, live-goal work ahead of the rest (production 2026-11-25,
   * 08:15-08:53Z: RESEARCH_SLOTS read "43-56 launchable idea(s) have a free
   * slot in their own project's grant" sample after sample, with 819 judged
   * goal ideas never launched and 5-10 missions started every ten minutes).
   * The order across fitting ideas was the Brain-wide rank — goal tier, then
   * priority — and a launch pass starts only so many of them, so a goal with a
   * deeper backlog of better-ranked ideas (price questions and rounds, refilled
   * every plan read) takes a tick's launches while another goal's dives wait
   * for that backlog to empty. Slots are per project, so one project's rank
   * says nothing about another's; the turn each project gets within one tick
   * is what decides whether a goal waits on someone else's.
   */
  // The capacity meter already read these slots to size this window.
  const projects = projectSlots ?? await launchableByProject();
  const budgets = projects.filter((one) => one.free > 0);
  const budgetSql = budgets.length
    ? `CASE c.project_id ${budgets.map(() => 'WHEN ? THEN ?').join(' ')} ELSE 0 END`
    : '0';
  const budgetParams = budgets.flatMap((one) => [one.projectId, one.free]);
  /*
   * The window is ranked on ids and keys only, and each chosen row's judgment is read afterwards by primary key.
   * Selecting `c.judgment` inside the window read every queued candidate's judgment to keep twenty of them
   * (production 2026-12-01: 162 s for `nextLaunchable(20)` over 6,872 queued candidates, §129).
   */
  const ranked = await getDb().all<{
    id: string;
    project_id: string | null;
    follow_on_of_mission_id: string | null;
    fits: number | string;
  }>(
    `SELECT w.id, w.project_id, w.follow_on_of_mission_id,
            CASE WHEN w.rn <= w.budget THEN 1 ELSE 0 END AS fits
       FROM (
         SELECT c.id, c.project_id, c.follow_on_of_mission_id,
                ${goalFirstSql('c')} AS k_goal,
                CASE c.priority
                  WHEN 'MUST_DO' THEN 0 WHEN 'BIG_MOVE' THEN 1 WHEN 'WORTH_DOING' THEN 2
                  WHEN 'EXPLORE' THEN 3 ELSE 4 END AS k_priority,
                COALESCE(c.ordinal, 999) AS k_ordinal,
                c.created_at AS k_created,
                c.rowid AS k_seq,
                ${budgetSql} AS budget,
                ROW_NUMBER() OVER (
                  PARTITION BY c.project_id
                  ORDER BY
                    ${goalFirstSql('c')},
                    CASE c.priority
                      WHEN 'MUST_DO' THEN 0 WHEN 'BIG_MOVE' THEN 1 WHEN 'WORTH_DOING' THEN 2
                      WHEN 'EXPLORE' THEN 3 ELSE 4 END,
                    COALESCE(c.ordinal, 999),
                    c.created_at, c.rowid
                ) AS rn
           FROM ${LAUNCHABLE_CANDIDATES}
       ) w
      ORDER BY CASE WHEN w.rn <= w.budget THEN 0 ELSE 1 END,
               CASE WHEN w.k_goal < ${GOAL_TIER_NONE} THEN 0 ELSE 1 END,
               w.rn,
               w.k_goal, w.k_priority, w.k_ordinal, w.k_created, w.k_seq
      LIMIT ?`,
    [...budgetParams, Math.max(1, limit)],
  );
  const judgments = new Map<string, string>();
  if (ranked.length > 0) {
    for (const row of await getDb().all<{ id: string; judgment: string }>(
      `SELECT id, judgment FROM russell_candidates WHERE id IN (${ranked.map(() => '?').join(', ')})`,
      ranked.map((row) => row.id),
    )) {
      judgments.set(row.id, row.judgment);
    }
  }
  const rows = ranked.map((row) => ({ ...row, judgment: judgments.get(row.id) ?? '{}' }));

  const out: LaunchWindowEntry[] = [];
  /*
   * One mode lookup per project rather than per candidate. The cache lives for
   * this call only: a mode a person reactivates mid-tick is read on the next
   * one, which is ten seconds away.
   */
  const modeByProject = new Map<string, Awaited<ReturnType<typeof getCashMode>>>();
  for (const row of rows) {
    const judgment = parseJson<Record<string, unknown>>(row.judgment, {});
    const spec = judgment['missionSpec'];
    if (!spec || typeof spec !== 'object') continue;

    /*
     * A wound-down sprint launches no new cash discovery.
     *
     * Asked here as well as at the producer, because a guard on one entrance is
     * not a guard: an idea captured while the sprint was active can still be
     * sitting queued when it winds down, and launching it then would be exactly
     * the "new short-cash discovery" the wind-down exists to stop.
     *
     * It is a **skip**, not a refusal: no state moves, no attempt is charged, no
     * reason is written on the candidate. The idea keeps its place and launches
     * by itself the moment the sprint is active again, which is what makes
     * reactivating a decision rather than a recovery. Only a candidate that
     * belongs to a cash opportunity is affected; ordinary research in a project
     * that happens to run a sprint is untouched.
     */
    if (row.project_id) {
      if (!modeByProject.has(row.project_id)) {
        modeByProject.set(row.project_id, await getCashMode(row.project_id));
      }
      const mode = modeByProject.get(row.project_id) ?? null;
      if (!(await launchableUnderCashMode({ candidateId: row.id, mode }))) continue;
    }

    out.push({
      candidateId: row.id,
      followOnOfMissionId: row.follow_on_of_mission_id,
      fitsFreeSlot: Number(row.fits) === 1,
      spec: spec as Omit<LaunchInput, 'candidateId'>,
    });
  }
  return out;
}

// The optional scoped read cannot hold the existing full launch pass or repeat while unsettled.
const RESERVED_STANDING_WINDOW_READ_MS = 5_000;
let deferReservedStandingLaunch = false;

async function reservedStandingLaunchEntry(): Promise<LaunchWindowEntry | null> {
  if (!systemCommercialDiscoveryEnabled()) return null;
  const row = await getDb().get<{ id: string }>(
    `SELECT c.id FROM ${LAUNCHABLE_CANDIDATES} AND c.project_id = ?
       AND EXISTS (
         SELECT 1 FROM industry_rounds r WHERE r.candidate_id = c.id AND r.project_id = c.project_id
           AND r.state = 'OPEN' AND r.cash_mode_id IS NULL
           AND COALESCE(r.opportunity_id, '-') = '-'
           AND ((r.purpose = 'BOOTSTRAP' AND COALESCE(r.node_id, '-') = '-' AND COALESCE(r.bucket_id, '-') = '-')
             OR (r.purpose = 'SCAN' AND r.node_id IS NOT NULL AND r.bucket_id IS NOT NULL))
       ) ORDER BY c.created_at, c.rowid LIMIT 1`,
    [SYSTEM_COMMERCIAL_PROJECT_ID],
  );
  if (!row) return null;

  const slots = await researchMissionSlots(SYSTEM_COMMERCIAL_PROJECT_ID);
  if (!slots || slots.live >= slots.cap) return null;
  const candidate = await getCandidate(row.id);
  if (candidate?.projectId !== SYSTEM_COMMERCIAL_PROJECT_ID || candidate.state !== 'QUEUED') return null;
  const round = await industryRoundForCandidate(candidate.id);
  const envelope = systemCommercialRoundEnvelope(candidate, round);
  const spec = candidate.judgment['missionSpec'] as Partial<LaunchWindowEntry['spec']> | null | undefined;
  if ((round?.purpose !== 'BOOTSTRAP' && round?.purpose !== 'SCAN') ||
    !envelope || !spec || typeof spec !== 'object' || Array.isArray(spec) ||
    spec.projectId !== candidate.projectId || spec.envelopeId !== envelope) return null;
  return { candidateId: candidate.id, followOnOfMissionId: null, fitsFreeSlot: true, spec: spec as LaunchWindowEntry['spec'] };
}

/** Give only the launch pass one alternating turn inside its existing window. */
export async function withReservedBootstrapLaunchTurn(
  report: Pick<TickReport, 'passFailures' | 'deferred'>,
  ordinary: LaunchWindowEntry[],
  windowLimit: number,
  readLimitMs = RESERVED_STANDING_WINDOW_READ_MS,
): Promise<LaunchWindowEntry[]> {
  const ordinaryOnly = deferReservedStandingLaunch;
  deferReservedStandingLaunch = false;
  if (ordinaryOnly || windowLimit <= 0) return ordinary;
  const result: { entry?: LaunchWindowEntry | null } = {};
  const read = await runPass(report, 'reserved-bootstrap-launch-window', async () => {
    result.entry = await reservedStandingLaunchEntry();
  }, readLimitMs);
  if (!read) {
    deferReservedStandingLaunch = true;
    return ordinary;
  }
  const reserved = result.entry;
  if (!reserved || ordinary[0]?.candidateId === reserved.candidateId) return ordinary;
  deferReservedStandingLaunch = true;
  return [reserved, ...ordinary.filter(({ candidateId }) => candidateId !== reserved.candidateId)].slice(0, windowLimit);
}

/**
 * Ideas whose bounded look has finished and whose judgment still says to take
 * one.
 *
 * `FAILED` counts as settled alongside `COMPLETE`: a probe that could not run
 * is an answer about the probe, not a reason to leave the idea in a state
 * nothing reads. What it found — including that it found nothing — goes to the
 * second planning pass, which is where the decision is made.
 *
 * One probe per candidate by construction (`exploring()` opens one only when
 * none exists), and the most recently settled one is taken if that ever stops
 * being true.
 */
async function probedAwaitingDecision(limit: number): Promise<
  {
    candidateId: string;
    probe: { probeId: string; outcome: string; explanation: string };
  }[]
> {
  const rows = await getDb().all<{
    candidate_id: string;
    id: string;
    outcome: string | null;
    explanation: string | null;
  }>(
    `SELECT p.candidate_id, p.id, p.outcome, p.explanation
       FROM russell_probes p
       JOIN russell_candidates c ON c.id = p.candidate_id
      WHERE p.state IN ('COMPLETE','FAILED')
        AND c.priority = 'EXPLORE'
        AND c.state = 'CAPTURED'
      ORDER BY p.completed_at, p.rowid
      LIMIT ?`,
    [Math.max(1, limit)],
  );
  return rows.map((row) => ({
    candidateId: row.candidate_id,
    probe: {
      probeId: row.id,
      // A probe that reached no verdict is `UNKNOWN`, which is a finding. It is
      // never rendered as an absence of evidence about the question.
      outcome: row.outcome ?? 'UNKNOWN',
      explanation: row.explanation ?? 'the look recorded no explanation',
    },
  }));
}

/**
 * Missions that finished, filed, and declared a question they would leave open.
 *
 * Four conditions, and each is doing something:
 *
 *   - `writeback_at IS NOT NULL` — the mission's conclusion is in the archive.
 *     Creating the follow-on before that would send it to be judged against an
 *     archive that does not yet contain the answer it might already have.
 *   - `state = 'DONE'` — a failed mission's follow-on is not a follow-on, it is
 *     a retry, and retries are the repair engine's business.
 *   - `next_mission_id IS NULL` — the parent has not already been linked.
 *   - no candidate already carries this mission id — which is what makes the
 *     step re-entrant rather than a source of duplicates. The parent's link is
 *     not enough on its own: the follow-on idea can exist for many ticks, or
 *     forever, before it launches.
 *
 * The follow-on itself is read from the candidate's own recorded judgment,
 * which is the validated plan a worker wrote. Brain fills in nothing.
 */
async function followOnsToCreate(limit: number): Promise<
  {
    missionId: string;
    projectId: string;
    visibility: RussellVisibility;
    conversationId: string | null;
    followOn: { title: string; question: string; whyNow: string };
  }[]
> {
  const rows = await getDb().all<{
    id: string;
    project_id: string;
    visibility: string;
    conversation_id: string | null;
    judgment: string;
    orchestration_id: string | null;
    audit_id: string | null;
    title: string;
    is_follow_on: number;
  }>(
    /*
     * `c.follow_on_of_mission_id IS NULL` bounds the chain to one generation.
     *
     * It did not need to before: the follow-on was a field a worker declared on
     * the plan, and the second plan simply declared none. A derived follow-on
     * has no such stopping point of its own — a question the report could not
     * settle would produce an idea, whose report could not settle it either,
     * for ever — so the bound is stated here instead of being an accident of
     * what a model happened to write.
     */
    `SELECT m.id, m.project_id, m.visibility, m.conversation_id, c.judgment,
            m.orchestration_id, m.audit_id, m.objective AS title,
            CASE WHEN c.follow_on_of_mission_id IS NULL THEN 0 ELSE 1 END AS is_follow_on
       FROM russell_missions m
       JOIN russell_candidates c ON c.id = m.candidate_id
      WHERE m.state = 'DONE'
        AND m.writeback_at IS NOT NULL
        AND m.next_mission_id IS NULL
        AND c.follow_on_of_mission_id IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM russell_candidates f WHERE f.follow_on_of_mission_id = m.id
        )
      ORDER BY m.writeback_at, m.rowid
      LIMIT ?`,
    [Math.max(1, limit)],
  );

  const out: {
    missionId: string;
    projectId: string;
    visibility: RussellVisibility;
    conversationId: string | null;
    followOn: { title: string; question: string; whyNow: string };
  }[] = [];
  for (const row of rows) {
    const judgment = parseJson<Record<string, unknown>>(row.judgment, {});
    const spec = judgment['missionSpec'];
    const declared =
      spec && typeof spec === 'object'
        ? (spec as Record<string, unknown>)['followOn']
        : null;

    /*
     * Declared if the plan declared one; derived from the packet otherwise.
     *
     * A worker's plan could name the question finishing it would leave open,
     * because a reader of the question can see that. A compiled specification
     * cannot and does not — inventing one would be Brain buying research
     * nobody asked for — so for a compiled mission the follow-on comes from
     * what the finished packet *recorded* as unresolved, which is a fact about
     * the run rather than a prediction about it.
     */
    const followOn =
      declared && typeof declared === 'object'
        ? readDeclared(declared as Record<string, unknown>)
        : await unresolvedFollowOn(row.orchestration_id, row.audit_id, row.title);
    if (!followOn) continue;
    const { title, question, whyNow } = followOn;
    out.push({
      missionId: row.id,
      projectId: row.project_id,
      visibility: row.visibility as RussellVisibility,
      conversationId: row.conversation_id,
      followOn: { title, question, whyNow },
    });
  }
  return out;
}

/** A follow-on a plan declared, re-checked on the way out as well as in. */
function readDeclared(
  body: Record<string, unknown>,
): { title: string; question: string; whyNow: string } | null {
  const title = typeof body['title'] === 'string' ? body['title'].trim() : '';
  const question = typeof body['question'] === 'string' ? body['question'].trim() : '';
  const whyNow = typeof body['whyNow'] === 'string' ? body['whyNow'].trim() : '';
  // The row was written by a validator and is still a stored value something
  // else could have edited; a follow-on with no question is not one.
  return title && question && whyNow ? { title, question, whyNow } : null;
}

/**
 * The question a finished packet recorded that it could not settle.
 *
 * Read from the fragments the run actually blocked on, with the reason the run
 * actually recorded — never from prose about the report and never invented. A
 * packet that settled everything it asked produces nothing here, which is the
 * common case and the correct one: §13 applies to a follow-on exactly as it
 * does to a first question, and the cheapest follow-on is the one that never
 * exists.
 *
 * It is still only an *idea*. It is judged against the archive the parent has
 * just changed, compiled, and refused if the archive now answers it.
 */
async function unresolvedFollowOn(
  orchestrationId: string | null,
  /**
   * The audit that judged this packet, from the mission's own corrected link.
   *
   * `linkFiledWork` sets it to the newest audit of the packet's run before the
   * writeback, and `followOnsToCreate` only selects missions that have written
   * back — so by the time this is asked, the column names the verdict actually
   * performed on the filed report rather than a superseded one.
   */
  auditId: string | null,
  parentObjective: string,
): Promise<{ title: string; question: string; whyNow: string } | null> {
  if (!orchestrationId) return null;
  const orchestration = await getOrchestration(orchestrationId);
  /*
   * The packet's own terminal status is the gate, and only one of them means
   * this.
   *
   * `COMPLETE_WITH_GAPS` is the state a packet reaches when a person authorized
   * it to file with what it could not settle named in the report. A `COMPLETE`
   * packet settled what it asked and leaves nothing open, so it produces no
   * follow-on — which is the common case and the correct one.
   *
   * Read from the status rather than from live fragment rows, and that is a
   * correction. The first version looked for a `BLOCKED` fragment, and by the
   * time a packet is terminal a blocked fragment has usually been repaired into
   * a newer attempt — so `currentFragments` shows the repair, not the failure,
   * and the follow-on never fired. The status is what the packet concluded;
   * the fragments are how it got there.
   */
  if (!orchestration || orchestration.status !== 'COMPLETE_WITH_GAPS') return null;

  /*
   * Which requirement the report did not answer, by the same rule
   * `assessPacket` uses to decide whether the packet covers its goal.
   *
   * A requirement is answered when the archive settled it — `SATISFIED` — or
   * when a fragment carrying its id reached `ACCEPTED`, which means it cleared
   * all seven gate conditions. Anything else in a packet that filed with gaps
   * is a question the report says it did not settle.
   *
   * Two different rules for "answered" in one codebase is how they come to
   * disagree, so this is the same one, and `NOT_REQUIRED` and `OWNED_ELSEWHERE`
   * are excluded here for the reason they are excluded there: they are not
   * research's job.
   */
  const requirements = await listRequirements(orchestrationId);
  const coverage = await listCoverage(orchestrationId);
  const byRequirement = new Map(coverage.map((entry) => [entry.requirementId, entry.status]));
  const answered = new Set(
    (await currentFragments(orchestrationId))
      .filter((fragment) => fragment.status === 'ACCEPTED')
      .flatMap((fragment) => fragment.requirementIds),
  );
  const open = requirements.find((requirement) => {
    if (requirement.necessity !== 'MANDATORY') return false;
    if (requirement.kind === 'OTHER_LAYER' || requirement.kind === 'IRRELEVANT') return false;
    if (answered.has(requirement.id)) return false;
    const status = byRequirement.get(requirement.id);
    return status !== 'SATISFIED' && status !== 'NOT_REQUIRED' && status !== 'OWNED_ELSEWHERE';
  });
  if (open) {
    return {
      title: `Unsettled: ${open.statement.slice(0, 120)}`,
      question: open.statement,
      whyNow:
        `The report filed for "${parentObjective.slice(0, 120)}" records this as unresolved rather ` +
        'than answered, so it is still open.',
    };
  }

  /*
   * Every requirement answered, and the judge still asked for more.
   *
   * That is not a contradiction and it is the shape a *compiled* mission
   * actually reaches. `compileMission` produces exactly one fragment for one
   * idea — deliberately, because a decomposition is a judgement a compiler
   * cannot make — so a packet has one requirement, and a packet that got as far
   * as `COMPLETE_WITH_GAPS` did so with that fragment `ACCEPTED`. Its
   * requirement is therefore answered, the search above finds nothing, and the
   * requirement route can never fire for a mission this Brain creates.
   *
   * `COMPLETE_WITH_GAPS` does not mean "a fragment failed". It means the judge
   * returned a non-advancing verdict, no fragment could be repaired, and a
   * person authorized the packet to file short — so what is outstanding is what
   * the *judge* named, and that is a row rather than prose: `audit_gaps` is the
   * validated structured output §8 allows to reach state, carrying the
   * classification, the bounded question and what answering it would add.
   *
   * Only the two classifications that may legitimately keep research open, and
   * only with a bounded question the judge actually wrote. A `FOUNDATIONAL_GAP`
   * with no question stated is a finding, not a follow-on, and inventing one
   * from its prose is the thing this function has never done.
   */
  if (!auditId) return null;
  const audit = await getAudit(auditId);
  if (!audit) return null;
  const gap = audit.gaps.find(
    (entry) =>
      RESEARCH_JUSTIFYING_GAPS.includes(entry.classification) &&
      (entry.researchQuestion ?? '').trim().length > 0,
  );
  if (!gap) return null;
  return {
    title: `Unsettled: ${gap.title.slice(0, 120)}`,
    question: gap.researchQuestion!.trim(),
    whyNow:
      `The audit of "${parentObjective.slice(0, 120)}" recorded this as a ` +
      `${gap.classification} the filed report does not settle` +
      (gap.expectedContribution ? `: ${gap.expectedContribution.slice(0, 200)}` : '') +
      '. The report was filed with it named rather than answered, so it is still open.',
  };
}

/**
 * Candidates worth a cheap look, that have not had one.
 *
 * The `NOT EXISTS` is what stops the loop probing the same idea every thirty
 * seconds: a candidate with any probe against it — settled, running or failed —
 * is not offered again. Re-probing is a decision somebody makes, not something
 * a timer does.
 */
async function exploring(limit: number): Promise<{ id: string; statement: string }[]> {
  return getDb().all<{ id: string; statement: string }>(
    `SELECT c.id, c.statement FROM russell_candidates c
      WHERE c.priority = 'EXPLORE'
        AND c.state = 'CAPTURED'
        AND NOT EXISTS (SELECT 1 FROM russell_probes p WHERE p.candidate_id = c.id)
      ORDER BY COALESCE(c.ordinal, 999), c.created_at, c.rowid
      LIMIT ?`,
    [Math.max(1, limit)],
  );
}

/**
 * Turn bins a worker has finished, whose person is still waiting.
 *
 * Joined on the pending message rather than on the bin alone, so a turn already
 * applied is not looked at again — and read from rows rather than from an event,
 * because a bin event is best-effort by design and a person waiting for an
 * answer is not something to lose to a swallowed write.
 */
async function answeredTurnBins(limit: number): Promise<string[]> {
  const rows = await getDb().all<{ id: string }>(
    `SELECT b.id FROM bins b
       JOIN russell_messages m
         ON b.created_by_id = 'russell:turn:' || m.id
      WHERE b.completion_contract = 'RUSSELL_TURN_V1'
        AND b.state IN ('COMPLETE','FAILED','CANCELLED')
        AND m.status = 'PENDING'
      ORDER BY b.updated_at, b.rowid
      LIMIT ?`,
    [Math.max(1, limit)],
  );
  return rows.map((row) => row.id);
}

/**
 * Missions launched from a specification this build no longer produces.
 *
 * There is no flag for this and there is deliberately no list of ids. The
 * compiler is deterministic, so the question "was this mission specified by the
 * subsystem that is gone" is decidable by asking it what the idea's
 * specification *is* and comparing. A mission whose objective and reason match
 * the compiler's output is a legitimate attempt whatever went wrong with it;
 * one that does not could not have come from here.
 *
 * Four conditions before the compiler is asked, so the expensive half runs on
 * almost nothing:
 *
 *   - the mission is `FAILED`, `CANCELLED` or `NEEDS_HUMAN`. A live mission is
 *     not interrupted, and `DONE` is answered;
 *   - it filed no document, so nothing was learned and nothing is lost;
 *   - it is the newest for that candidate, so recovery happens once;
 *   - the candidate is still `QUEUED` and carries no person's override, because
 *     a decision somebody made is not re-taken.
 */
async function retiredPlanning(limit: number): Promise<
  { candidateId: string; missionId: string; reason: string }[]
> {
  const rows = await getDb().all<{
    candidate_id: string;
    id: string;
    objective: string;
    why_now: string;
    state: string;
    terminal_reason: string | null;
    waiting_on: string | null;
  }>(
    `SELECT m.candidate_id, m.id, m.objective, m.why_now, m.state, m.terminal_reason, m.waiting_on
       FROM russell_missions m
       JOIN russell_candidates c ON c.id = m.candidate_id
      WHERE m.state IN ('FAILED','CANCELLED','NEEDS_HUMAN')
        AND m.document_id IS NULL
        AND c.state = 'QUEUED'
        AND c.override_user_id IS NULL
        AND m.rowid = (
              SELECT MAX(m2.rowid) FROM russell_missions m2
               WHERE m2.candidate_id = m.candidate_id)
      ORDER BY m.updated_at, m.rowid
      LIMIT ?`,
    [Math.max(1, limit)],
  );

  const out: { candidateId: string; missionId: string; reason: string }[] = [];
  for (const row of rows) {
    const compiled = await compiledSpecificationFor(row.candidate_id);
    // Unknown is not "retired". A candidate the compiler refuses has no
    // specification to compare against, and guessing would retire a mission on
    // the strength of not being able to tell.
    if (!compiled) continue;
    if (specificationKey(row.objective, row.why_now) === compiled) continue;
    out.push({
      candidateId: row.candidate_id,
      missionId: row.id,
      reason:
        row.terminal_reason?.trim() ||
        row.waiting_on?.trim() ||
        'the run ended without recording a reason',
    });
  }
  return out;
}

/** What the compiler says this idea's specification is, or null if it refuses. */
async function compiledSpecificationFor(candidateId: string): Promise<string | null> {
  const candidate = await getCandidate(candidateId);
  if (!candidate?.projectId) return null;
  const project = await getProject(candidate.projectId);
  if (!project) return null;
  const compiled = await compileMission({
    candidate,
    project,
    // The archive count appears in `whyNow`, so it has to be the same number
    // the judgment pass will use. `askArchive` is the one that produces it.
    archive: await archiveCounts(candidate),
  });
  if (!compiled.ok) return null;
  return specificationKey(compiled.mission.spec.objective, compiled.mission.spec.whyNow);
}

async function archiveCounts(
  candidate: RussellCandidate,
): Promise<{ claimsConsidered: number; contradicting: string[] }> {
  const archive = await askArchive(candidate);
  return { claimsConsidered: archive.claimsConsidered, contradicting: archive.contradicting };
}

/**
 * End a mission that ran on a specification this build no longer produces.
 *
 * `FAILED`, guarded on the state it was read in, carrying the packet's or the
 * mission's own words plus one sentence saying what happened to it — so the row
 * still reads as the run it was, and the recovery is legible beside it rather
 * than instead of it. Any open Needs You request about it is withdrawn, because
 * a question about a retired mission is not a decision anybody should be asked
 * to make.
 *
 * Returns false when the mission moved underneath, which is an ordinary lost
 * race rather than an error.
 */
/**
 * Put the packet back in front of the audit, in the layer that now owns it.
 *
 * The first audit judged this document against a layer it has since left, so
 * its verdict is history rather than the packet's current answer. Nothing about
 * that verdict is rewritten and no pass is touched: `auditRoundStartedAt` reads
 * the handoff event and scopes the role lookup by time, so the three roles
 * become outstanding again and the runner enqueues a fresh `PRIMARY` on its own.
 *
 * What this does is the small amount of state that cannot be derived: the
 * packet says it is auditing again, the mission stops saying it is waiting for
 * a person, and the request that asked where to file the document is withdrawn
 * — because the routing answered it. Leaving it open would be asking somebody
 * to decide something Brain has already decided from their own rows.
 *
 * `completedAt` and `failureReason` are cleared for the same reason the status
 * moves: a packet that is auditing has not completed and has not failed, and
 * leaving either set would make the next reader believe a stale thing.
 */
async function reopenAuditRound(
  routed: HandoffOutcome,
): Promise<{ binId: string; refusal: string } | null> {
  if (!routed.documentId || !routed.toLayerId) return null;
  const mission = await missionForDocument(routed.documentId);

  if (mission?.orchestrationId) {
    const packet = await getOrchestration(mission.orchestrationId);
    if (packet && !TERMINAL_ORCHESTRATION.has(packet.status)) {
      /*
       * The previous round's audit items are withdrawn, not left to drain.
       *
       * They ask for an audit of a document against a layer it has left. A
       * worker still holding one would be briefed from current rows and so
       * would produce a *correct* pass — but for a role this round is already
       * enqueueing, which is two passes for one role and one wasted activation.
       * Cancelling is not destroying: the row keeps its id, its attempts and
       * its history, and gains the reason it stopped.
       */
      for (const item of await listWorkItemsForOrchestration(packet.id)) {
        if (item.workType !== 'RESEARCH_AUDIT') continue;
        if (item.state !== 'QUEUED' && item.state !== 'LEASED') continue;
        await cancelWork(
          item.id,
          'The audited document was handed to the layer that owns it, so this asked for an ' +
            'audit against a layer it has left. The audit is running again in the new layer.',
        );
      }
      await updateOrchestration(packet.id, {
        status: 'AUDITING',
        currentPass: 'AUDIT',
        completedAt: null,
        failureReason: null,
      });
    }
  }

  if (mission) {
    /*
     * The mission's layer is not repointed here any more.
     *
     * It was, and only here — so a mission stayed aligned with its document
     * exactly when the Russell loop happened to be the caller. `documents`,
     * `research_orchestrations` and `russell_missions` all carry the same
     * ownership fact, and a routing that moved two of the three left the third
     * to be corrected by whoever noticed. `routeAuditedDocument` now moves all
     * three, so ownership is aligned by the handoff itself rather than by its
     * consumers, and the mission read above already carries the new layer.
     */
    if (mission.state === 'NEEDS_HUMAN') {
      await transitionMission({
        missionId: mission.id,
        from: 'NEEDS_HUMAN',
        to: 'RUNNING',
        waitingOn: null,
      });
    }
    const open = await openRequestFor(mission.id);
    if (open) {
      await withdrawRequest({
        requestId: open.id,
        reason:
          'Withdrawn: the audit named the layer that owns this work, so Brain filed it there ' +
          `as ${routed.canonicalName}. It is being judged again under that layer, and there is ` +
          'nothing here for you to decide.',
      });
    }
  }

  /*
   * And the bin, which is the thing that actually gets a worker sent.
   *
   * This was the third park in one chain and the only one nothing answered.
   * The bin escalated to `NEEDS_HUMAN` because `RESEARCH_PACKET_V1` refused a
   * packet sitting at `NEEDS_HUMAN` — correct at the time. Routing the document
   * resolved exactly that condition, and the packet and the mission were both
   * put back to work above; the bin was left parked, and a parked bin is not
   * dispatchable, so the reopened round's first audit item sat queued and
   * claimable with nobody ever sent for it.
   *
   * §24's sentence a third time: a state that says "waiting for a person" which
   * that person cannot resolve is not waiting, it is stuck. Here it was worse
   * than stuck — the person had already been told, truthfully, that there was
   * nothing left for them to decide.
   *
   * Brain answers it, because Brain is what resolved the condition. Through the
   * same guarded transition an operator uses and with nothing weakened: one
   * source state, a compare-and-swap on the generation, the fence, the budget
   * check, and a `BIN_REOPENED` row naming who answered it and on what
   * evidence. A bin that is not parked, or whose contract still answers
   * `HUMAN`, is left exactly where it is.
   */
  if (mission?.binId) {
    const bin = await getBin(mission.binId);
    if (bin?.state === 'NEEDS_HUMAN') {
      const reopened = await reopenParkedBin({
        binId: bin.id,
        operator: 'russell:other-layer-handoff',
        reason:
          `The audit named the layer that owns this work, so Brain filed the document there as ` +
          `${routed.canonicalName ?? 'its own layer name'} and the audit is running again under ` +
          'that layer. The condition this bin escalated on — a packet waiting for a person — is ' +
          'resolved, and nothing about its attempts or its history is reset.',
      });
      if (!reopened.ok) {
        if (mission.projectId) await recomputeProject(mission.projectId);
        return { binId: bin.id, refusal: reopened.refusal ?? 'REFUSED' };
      }
    }
  }

  if (mission?.projectId) await recomputeProject(mission.projectId);
  return null;
}

/** The Russell mission that filed this document, if one did. */
async function missionForDocument(documentId: string): Promise<RussellMission | null> {
  const row = await getDb().get<{ id: string }>(
    `SELECT m.id AS id
       FROM russell_missions m
       JOIN research_orchestrations o ON o.id = m.orchestration_id
      WHERE o.document_id = ?
      ORDER BY m.created_at DESC, m.rowid DESC
      LIMIT 1`,
    [documentId],
  );
  return row ? await getMission(row.id) : null;
}

async function retirePlanningDefect(input: {
  candidateId: string;
  missionId: string;
  reason: string;
}): Promise<boolean> {
  const mission = await getMission(input.missionId);
  if (!mission) return false;
  const already = mission.state === 'FAILED' || mission.state === 'CANCELLED';

  if (!already) {
    const moved = await transitionMission({
      missionId: mission.id,
      from: mission.state,
      to: 'FAILED',
      terminalReason:
        `${input.reason} — and the specification it ran on was written by the worker-planning ` +
        'subsystem this Brain has retired, so it is superseded by a compiled one rather than ' +
        'counted as an attempt at the idea.',
    });
    if (!moved) return false;
  }

  const open = await openRequestFor(mission.id);
  if (open) {
    await withdrawRequest({
      requestId: open.id,
      reason:
        'Withdrawn: this asked about a mission whose specification was written by the retired ' +
        'worker-planning subsystem. The idea has been specified again by Brain, so there is ' +
        'nothing here for you to decide.',
    });
  }

  await recordEvent({
    projectId: mission.projectId,
    entityType: 'RUSSELL_MISSION',
    entityId: mission.id,
    eventType: 'RUSSELL_MISSION_FAILED',
    payload: {
      orchestrationId: mission.orchestrationId,
      reason: input.reason,
      retiredPlanning: true,
      surface: 'RUSSELL',
    },
  });
  // A mission that was already terminal is still a recovery: what mattered was
  // reaching the idea, and it has been reached.
  return true;
}

/**
 * Ideas captured, never judged, and not already with a worker.
 *
 * `priority IS NULL` is the core of it, because that is precisely the column
 * every downstream selector reads. A merged candidate is excluded — its
 * canonical carries the judgment — and so is one with no project, which there
 * is nothing to judge against.
 *
 * There used to be a `NOT EXISTS` here excluding a candidate whose planning bin
 * was still out with a worker, because judging meant dispatching one and an
 * at-least-once loop must not dispatch twice. Judging is synchronous now, so
 * there is nothing outstanding to wait for — and the clause had become a trap:
 * a candidate carrying a *completed* plan bin from the retired subsystem would
 * have been excluded from being judged for ever, which is the opposite of what
 * it was written to do.
 */
/** An approved goal's own ideas judged per tick on top of the cycle's own count: the floor. */
export const GOAL_JUDGMENTS_PER_TICK = 5;
/** At most this many a tick, past the floor only while `GOAL_JUDGING_BUDGET_MS` lasts. */
export const GOAL_JUDGMENTS_MAX_PER_TICK = 40;
/** How long one tick keeps judging a live goal's ideas past the floor. */
export const GOAL_JUDGING_BUDGET_MS = 45_000;

/**
 * A live goal's unjudged ideas, one project's turn at a time.
 *
 * Oldest-first across the Brain used to mean the goal with the longest backlog
 * was judged first and every newer goal waited for it to empty: a fresh goal's
 * route dives, created hours after another goal's hundreds of questions, came
 * last however few they were. Each project's oldest unjudged goal idea now
 * goes before any project's second (ties by age, so the turn rotates), the
 * goal's own tier order inside a project.
 */
export async function unjudgedGoalIdeas(limit: number, alreadyOffered: string | null = null): Promise<{ id: string }[]> {
  return getDb().all<{ id: string }>(
    `SELECT w.id FROM (
       SELECT c.id, c.created_at AS k_created, c.rowid AS k_seq,
              ROW_NUMBER() OVER (
                PARTITION BY c.project_id
                ORDER BY ${goalFirstSql('c', { knownGoalIdea: true })}, c.created_at, c.rowid
              ) AS rn
         FROM russell_candidates c
        WHERE c.priority IS NULL AND c.state <> 'MERGED' AND c.project_id IS NOT NULL AND ${goalIdeaSql('c')}
          ${alreadyOffered === null ? '' : 'AND c.id <> ?'}
     ) w
     ORDER BY w.rn, w.k_created, w.k_seq
     LIMIT ?`,
    alreadyOffered === null ? [Math.max(0, limit)] : [alreadyOffered, Math.max(0, limit)],
  );
}

async function unjudgedSystemCommercialRound(): Promise<string | null> {
  if (!systemCommercialDiscoveryEnabled()) return null;
  const row = await getDb().get<{ id: string }>(
    `SELECT c.id FROM industry_rounds r JOIN russell_candidates c
       ON c.id = r.candidate_id AND c.project_id = r.project_id
      WHERE r.project_id = ? AND r.state = 'OPEN' AND r.cash_mode_id IS NULL
        AND COALESCE(r.opportunity_id, '-') = '-'
        AND ((r.purpose = 'BOOTSTRAP' AND COALESCE(r.node_id, '-') = '-' AND COALESCE(r.bucket_id, '-') = '-')
          OR (r.purpose = 'SCAN' AND r.node_id IS NOT NULL AND r.bucket_id IS NOT NULL))
        AND c.state = 'CAPTURED' AND c.priority IS NULL
      ORDER BY r.opened_at, r.id LIMIT 1`,
    [SYSTEM_COMMERCIAL_PROJECT_ID],
  );
  if (!row || !(await getActiveSystemCommercialDiscoveryGrant(SYSTEM_COMMERCIAL_PROJECT_ID))) return null;
  const candidate = await getCandidate(row.id);
  if (candidate?.projectId !== SYSTEM_COMMERCIAL_PROJECT_ID || candidate.state !== 'CAPTURED' || candidate.priority !== null) return null;
  const round = await industryRoundForCandidate(candidate.id);
  const envelope = systemCommercialRoundEnvelope(candidate, round);
  return (round?.purpose === 'BOOTSTRAP' && envelope === 'RUSSELL_INDUSTRY_MAP_V1') ||
    (round?.purpose === 'SCAN' && envelope === 'RUSSELL_CASH_DISCOVERY_V1') ? candidate.id : null;
}

// Give the ordinary queue the next turn after a standing offer or failed lookup.
// The existing pass guard serializes these attempts, so this needs no durable queue state.
let deferReservedStanding = false;

async function offerReservedStanding(
  limit: number,
  judge: (id: string) => Promise<void>,
  excluded?: ReadonlySet<string>,
): Promise<{ candidateId: string | null; failure?: { cause: unknown } }> {
  const ordinaryOnly = deferReservedStanding;
  deferReservedStanding = false;
  if (limit <= 0 || ordinaryOnly) return { candidateId: null };

  let candidateId: string | null = null;
  try {
    const id = await unjudgedSystemCommercialRound();
    if (id !== null && !excluded?.has(id)) {
      candidateId = id;
      deferReservedStanding = true;
      await judge(id);
    }
    return { candidateId };
  } catch (cause) {
    deferReservedStanding = true;
    return { candidateId, failure: { cause } };
  }
}

export async function judgeUnjudgedCandidates(limit: number, judge: (id: string) => Promise<void>): Promise<void> {
  const shed = databasePressure().state === 'SHEDDING';
  const goalMax = GOAL_JUDGMENTS_MAX_PER_TICK;
  const goalBudgetMs = shed ? GOAL_JUDGING_BUDGET_MS / 2 : GOAL_JUDGING_BUDGET_MS;
  // A full goal ranking can time out (production 48590676980). Offer the bounded
  // standing turn before the ranked reads so a later failure cannot undo its judgment.
  const standing = await offerReservedStanding(limit, judge);

  const goalIdeas = await unjudgedGoalIdeas(goalMax, standing.candidateId);
  const judgeOrdinary = await prepareOrdinaryJudgments(limit, goalIdeas, standing);
  const started = Date.now();
  let judgedGoal = 0;
  for (const candidate of goalIdeas) {
    if (judgedGoal >= GOAL_JUDGMENTS_PER_TICK && Date.now() - started >= goalBudgetMs) break;
    await judge(candidate.id);
    judgedGoal += 1;
  }
  await judgeOrdinary(judge);
}

/** Snapshot ordinary candidates before goal judging, allowing for a reserved turn already offered. */
export async function prepareOrdinaryJudgments(
  limit: number,
  goalIdeas: { id: string }[],
  offered?: Awaited<ReturnType<typeof offerReservedStanding>>,
): Promise<(judge: (id: string) => Promise<void>) => Promise<void>> {
  const excluded = new Set(goalIdeas.map(({ id }) => id));
  if (offered?.candidateId) excluded.add(offered.candidateId);
  const remaining = limit - (offered?.candidateId ? 1 : 0);
  const ordinary = remaining <= 0 ? [] : (await unjudged(remaining + excluded.size))
    .filter(({ id }) => !excluded.has(id))
    .slice(0, remaining);
  return async (judge) => {
    const standing = offered ?? await offerReservedStanding(limit, judge, excluded);
    const offers = !offered && standing.candidateId !== null
      ? ordinary.filter(({ id }) => id !== standing.candidateId).slice(0, limit - 1)
      : ordinary;
    for (const { id } of offers) await judge(id);
    // Keep a standing failure visible without denying the ordinary fallback.
    if (standing.failure) throw standing.failure.cause;
  };
}

async function unjudged(limit: number): Promise<{ id: string }[]> {
  return getDb().all<{ id: string }>(
    `SELECT c.id FROM russell_candidates c
      WHERE c.priority IS NULL AND c.state <> 'MERGED' AND c.project_id IS NOT NULL
      ORDER BY ${goalFirstSql('c')}, c.created_at, c.rowid
      LIMIT ?`,
    [Math.max(1, limit)],
  );
}

/**
 * Park an idea whose only specification has been researched and produced nothing.
 *
 * The reason is the run's own words when it recorded any, and Brain's sentence
 * about the state otherwise — never an invented account of why the research
 * failed. Guarded on `QUEUED`, so a person who moved it in the meantime wins.
 */
async function parkResearchedIdea(candidateId: string, refusal: string): Promise<string | null> {
  const candidate = await getCandidate(candidateId);
  if (!candidate || candidate.state !== 'QUEUED') return null;
  const previous = await latestMissionForCandidate(candidateId);
  const why = previous?.terminalReason?.trim() || previous?.waitingOn?.trim() || refusal;
  const reason = `Researched once and it produced no report: ${why}`;
  const recorded = await recordJudgment({
    candidateId,
    state: 'PARKED',
    priority: 'PARKED',
    reason,
    judgment: {
      ...candidate.judgment,
      researchedWithoutReport: { missionId: previous?.id ?? null, reason: why },
    },
    supporting: candidate.supporting,
    contradicting: candidate.contradicting,
  });
  return recorded ? reason : null;
}

/*
 * The goal-plan pass runs beside the tick rather than inside it. A plan read is
 * a scenario run of up to twenty seconds plus the searches it opens, and every
 * pass after it — the per-project harvest, judgement, launches — waited for it
 * on every tick, while the plan in turn waited for every pass before it. Both
 * only read rows the other writes, so neither has to wait: the tick starts the
 * pass when none is in flight and moves on, and a failure is recorded on the
 * next tick's row exactly as an inline one was. One in flight per process, as
 * the scenario slot already is.
 */
let goalPlansInFlight: Promise<void> | null = null;
let goalPlansFailure: string | null = null;
let objectiveReliefFailure: string | null = null;
let objectiveReliefGuard: Promise<void> | null = null;

/**
 * The goal-plan pass's own bound. It runs beside the tick and holds nothing the
 * tick waits for, and a quant reconstruction under load can outlast the
 * ordinary five-minute pass bound; marking it hung there only produced "skipped"
 * failures for a plan read that was still progressing.
 */
export const GOAL_PLANS_PASS_LIMIT_MS = 30 * 60_000;

/** When this process started, and how long after it the goal-plan pass waits (the operator's own boot grace is 12 minutes). */
const PROCESS_STARTED_MS = Date.now();
export const GOAL_PLANS_BOOT_GRACE_MS = Number(process.env.BRAIN_GOAL_PLANS_BOOT_GRACE_MS ?? 10 * 60_000);

/**
 * The same boot grace, for the rest of the optional work (§63) and the boot's
 * own re-derivations (production stability, 2026-11-14).
 *
 * Deploy 43641501207 failed one check, after the restart: `/healthz` took
 * 10.2 s while a scenario ran two minutes after boot (the run itself took
 * 15.3 s against 1.0 s before the restart). The restarted process was doing,
 * in exactly that window, the boot's two re-derivations — resuming every
 * pending packet (still running when its 90 s bound passed) and recomputing
 * every project (88 s after the restart against 21 s on the first boot) —
 * beside the self-model scan's thousand-odd row updates at +60 s and every
 * optional Russell pass on the first ticks; it was SHEDDING by +3 min. All of
 * it is derived from rows and loses nothing by starting minutes later, which
 * is the reasoning that put the goal-plan pass behind this grace. So it is the
 * one grace, measured from the one process start; it is not a scheduler.
 *
 * Off under vitest unless a suite sets it, for `stallsFeedPressure`'s reason:
 * a test that runs a tick asserts on the passes it runs.
 */
let optionalBootGraceMs = Number(
  process.env.BRAIN_OPTIONAL_BOOT_GRACE_MS ?? (process.env['VITEST'] ? 0 : GOAL_PLANS_BOOT_GRACE_MS),
);

/** Tests only: set the optional-work boot grace; returns the previous value. */
export function setOptionalBootGraceMs(ms: number): number {
  const previous = optionalBootGraceMs;
  optionalBootGraceMs = ms;
  return previous;
}

/** Milliseconds left of the optional-work boot grace (0 once it has passed). */
export function bootGraceRemainingMs(nowMs = Date.now()): number {
  return Math.max(0, PROCESS_STARTED_MS + optionalBootGraceMs - nowMs);
}

/**
 * Run `work` once the boot grace has passed: now, if it already has. The timer
 * is unref'd, so it never holds a shutting-down process open.
 *
 * `staggerMs` puts one piece of deferred work that much after the grace, so
 * the boot's re-derivations do not all start in the same instant (Deploy
 * 1070: all three were due within fifteen seconds of +10 min).
 */
export const BOOT_GRACE_STAGGER_MS = 2 * 60_000;

export function afterBootGrace(name: string, work: () => void, staggerMs = 0): void {
  const remaining = bootGraceRemainingMs();
  const wait = remaining > 0 ? remaining + staggerMs : 0;
  if (wait <= 0) {
    work();
    return;
  }
  console.log(`  boot: ${name} waits ${Math.round(wait / 1000)}s, until the boot grace has passed`);
  setTimeout(work, wait).unref?.();
}

async function goalPlanningLane<T>(name: 'OBJECTIVE' | 'TARGETED', run: () => Promise<T>): Promise<T> {
  const lane = { name, startedAt: new Date().toISOString() };
  goalPlanningRuntime.lane = lane;
  try {
    return await run();
  } finally {
    if (goalPlanningRuntime.lane === lane) goalPlanningRuntime.lane = null;
    // The lane's read settled (returned or threw): progress inside a pass that may run thirty minutes.
    await stampProgressWithinPass();
  }
}

type GoalPlanningOptions = { maxReads?: number; objectiveRelief?: true };

export function createGoalPlanningPass(
  targeted: typeof advanceGoalPlans = (now, options) => advanceGoalPlans(now, options),
  objective = advanceObjectivePlans,
): (options: GoalPlanningOptions, mayBeginTargeted?: () => boolean) => Promise<void> {
  let objectiveTurn = true;
  const readObjective = async () => {
    try {
      const result = await objective();
      goalPlanningRuntime.lastObjective = {
        at: new Date().toISOString(), outcome: 'RETURNED', read: result.read, goalId: result.goalId,
        verdict: result.verdict, skipped: result.skipped,
        ...(result.selection ? { selection: result.selection } : {}),
      };
      return result;
    } catch (error) {
      let failureKind: ReturnType<typeof classifyInfraFailure> = null;
      try {
        failureKind = classifyInfraFailure(error);
      } catch {
        // Thrown values may have unreadable properties. Preserve the original failure.
      }
      goalPlanningRuntime.lastObjective = {
        at: new Date().toISOString(), outcome: 'THREW', read: null, goalId: null, verdict: null, skipped: null,
        failureKind: failureKind ?? 'UNKNOWN',
      };
      throw error;
    }
  };
  return async (options, mayBeginTargeted) => {
    if (options.objectiveRelief) {
      // Keep the original TARGETED lane visible until it actually settles.
      await readObjective();
      return;
    }
    const pass = goalPlanningRuntime.pass;
    // A full targeted pass may outlast a deploy or the pass bound. Give each
    // lane the first turn in alternation, starting with the objective lane.
    const tryObjective = objectiveTurn;
    objectiveTurn = !objectiveTurn;
    const turn: NonNullable<typeof pass>['ordinaryTurn'] = {
      firstLane: tryObjective ? 'OBJECTIVE' : 'TARGETED',
      maxReads: options.maxReads ?? null,
      objective: 'PENDING',
    };
    if (pass) pass.ordinaryTurn = turn;
    if (tryObjective) {
      turn.objective = 'ATTEMPTED';
      const result = await goalPlanningLane('OBJECTIVE', readObjective);
      if (options.maxReads !== undefined && result.goalId !== null) return;
    }
    // Some goals' failed reads are theirs (GoalReadsFailedError): the planning beside them still runs, and the
    // failure is still the pass's on the cycle row. Anything else ends the pass as before.
    if (mayBeginTargeted && !mayBeginTargeted()) return;
    const failure = await goalPlanningLane('TARGETED', () => {
      const lane = goalPlanningRuntime.lane;
      return targeted(new Date(), {
        ...options,
        mayBegin: mayBeginTargeted,
        onPhase: (phase, goalId) => {
          if (lane) lane.targeted = { phase, startedAt: new Date().toISOString(), goalId: goalId ?? null };
        },
      });
    }).then(
      () => null,
      (error: unknown) => {
        if (error instanceof GoalReadsFailedError) return error;
        if (!tryObjective) {
          turn.objective = 'TARGETED_THROW';
          turn.targetedFailureIsInfra = Boolean(classifyInfraFailure(error));
        }
        throw error;
      },
    );
    if (!tryObjective) {
      if (options.maxReads !== undefined) {
        turn.objective = 'CAPPED_TARGETED';
      } else if (pass?.objectiveRelief) {
        turn.objective = 'PRIOR_RELIEF';
      } else if (mayBeginTargeted && !mayBeginTargeted()) {
        // Targeted work can settle after its guard, but cannot start a new read then.
        turn.objective = 'GUARD_ENDED';
      } else {
        turn.objective = 'ATTEMPTED';
        await goalPlanningLane('OBJECTIVE', readObjective);
      }
    }
    if (failure) throw failure;
  };
}

const runGoalPlanningPass = createGoalPlanningPass();

function recordGoalPlanningFailures(report: Pick<TickReport, 'passFailures'>): void {
  if (goalPlansFailure) {
    report.passFailures.push({ pass: 'goal-plans', error: goalPlansFailure });
    goalPlansFailure = null;
  }
  if (objectiveReliefFailure) {
    report.passFailures.push({ pass: 'goal-plans-objective-relief', error: objectiveReliefFailure });
    objectiveReliefFailure = null;
  }
}

export function startGoalPlans(
  report: Pick<TickReport, 'passFailures' | 'deferred'>,
  run: (options: GoalPlanningOptions, mayBeginTargeted?: () => boolean) => Promise<unknown> = runGoalPlanningPass,
  mode?: 'RELIEF_ONLY',
): boolean {
  const now = new Date();
  const at = now.toISOString();
  const { pass: previous, lane } = goalPlanningRuntime;
  const busy = goalPlansInFlight || (previous?.objectiveRelief && !previous.objectiveRelief.settledAt);
  const relief = previous?.guardEndedWithWorkInFlight && !previous.workSettledAt && lane?.name === 'TARGETED' ? previous : null;
  if (mode === 'RELIEF_ONLY' && (busy || !relief)) return false;
  if (mode !== 'RELIEF_ONLY') recordGoalPlanningFailures(report);
  if (busy) {
    goalPlanningRuntime.checkpoint = { at, decision: 'BUSY' };
    return false;
  }
  if (relief) {
    const settledAt = relief.objectiveRelief?.settledAt;
    const coolingDown = settledAt && now.getTime() - Date.parse(settledAt) < SHEDDING_THROTTLE_INTERVAL_MS;
    if (coolingDown || databasePressure(now.getTime()).state !== 'NORMAL') {
      if (mode !== 'RELIEF_ONLY') goalPlanningRuntime.checkpoint = { at, decision: 'BLOCKED' };
      return false;
    }
    // The timeout still fences the targeted work. A healthy tick can admit one
    // ordinary objective turn after the last one settles and the cooldown passes.
    // The first relief also retires the original deferred objective turn.
    const turn: NonNullable<typeof relief.objectiveRelief> = { startedAt: at, settledAt: null };
    const own: Pick<TickReport, 'passFailures' | 'deferred'> = { passFailures: [], deferred: [] };
    linkRussellProgress(own, report);
    objectiveReliefGuard = runPass(own, 'goal-plans-objective-relief', async () => {
      relief.objectiveRelief = turn;
      try {
        await run({ objectiveRelief: true });
      } finally {
        turn.settledAt = new Date().toISOString();
      }
    }, Math.max(passLimitMs(), GOAL_PLANS_PASS_LIMIT_MS)).then(() => {
      objectiveReliefFailure = own.passFailures[0]?.error ?? null;
    }).finally(() => { objectiveReliefGuard = null; });
    return relief.objectiveRelief === turn;
  }
  /*
   * Under SHEDDING the planning pass is throttled rather than shed (§63): one
   * goal per pass, at most once per throttle interval, never back to back
   * (the in-flight guard above). Planning is itself a stall source, so it must
   * not run freely under pressure — but switching it off left a live goal with
   * one scenario in six hours.
   */
  const decision = throttleUnderPressure('goal-plans');
  if (decision === 'DEFERRED') {
    goalPlanningRuntime.checkpoint = { at, decision: 'THROTTLED' };
    (report.deferred ??= []).push('goal-plans (throttled)');
    return false;
  }
  const options = decision === 'THROTTLED' ? { maxReads: 1 } : {};
  const own: Pick<TickReport, 'passFailures' | 'deferred'> = { passFailures: [], deferred: [] };
  linkRussellProgress(own, report);
  const pass: NonNullable<typeof goalPlanningRuntime.pass> = {
    startedAt: at, workSettledAt: null, guardEndedAt: null, guardEndedWithWorkInFlight: null,
  };
  goalPlansInFlight = runPass(
    own,
    'goal-plans',
    async (mayBegin) => {
      goalPlanningRuntime.checkpoint = { at, decision: 'STARTED' };
      // A later ordinary pass replaces the current heartbeat receipt. Keep
      // its immediate predecessor so guard expiry and relief remain visible.
      goalPlanningRuntime.previousPass = previous ?? undefined;
      goalPlanningRuntime.pass = pass;
      try {
        await run(options, mayBegin);
      } finally {
        pass.workSettledAt = new Date().toISOString();
      }
    },
    Math.max(passLimitMs(), GOAL_PLANS_PASS_LIMIT_MS),
  )
    .then(() => {
      if (goalPlanningRuntime.pass === pass) {
        pass.guardEndedAt = new Date().toISOString();
        pass.guardEndedWithWorkInFlight = pass.workSettledAt === null;
      } else goalPlanningRuntime.checkpoint = { at, decision: 'BLOCKED' };
      const failure = own.passFailures[0];
      if (failure) goalPlansFailure = failure.error;
    })
    .catch(() => undefined)
    .finally(() => {
      goalPlansInFlight = null;
    });
  return false;
}

/** Tests, and a clean stop: the goal-plan pass this process started, settled. */
export async function settleGoalPlans(): Promise<void> {
  await Promise.all([goalPlansInFlight, objectiveReliefGuard]);
}

let timer: ReturnType<typeof setInterval> | null = null;
let running = false;

/**
 * Start ticking.
 *
 * The timer is a convenience, not the mechanism: every tick claims, every claim
 * is fenced, and the cursor is durable — so losing the timer loses throughput
 * and nothing else. Boot calls this after recovery, beside the dispatcher.
 */
export function startRussell(owner: string, intervalMs = RUSSELL_TICK_MS): void {
  if (timer) return;
  russellTimerStartedAt ??= new Date().toISOString();
  timer = setInterval(() => {
    /*
     * One tick at a time, as the dispatcher, the factory loop and the connect
     * loop already do. `claimCycle` refuses another *owner* while the lease is
     * held and lets the same owner claim again, so this timer started a second
     * tick every thirty seconds while the first was still running. On a slow
     * database a tick outlives its interval, ticks stack up in one process, each
     * holds a pool connection, and the pool fills: production read "10/10
     * connection(s) in use, 3 caller(s) waiting" on 2026-09-24, and the tick
     * that could not finish kept being joined by the next.
     */
    // A hang inside a pass is bounded by runPass, so the tick returns; a
    // second tick beside a running one is never started.
    if (running) return;
    running = true;
    void tick(owner)
      .catch(() => {
        // Swallowed here and recorded on the row by `tick` itself. A throwing
        // timer callback would take the process down, and an unattended Brain
        // that dies on one bad tick is worse than one that skips it.
      })
      .finally(() => {
        running = false;
      });
  }, intervalMs);
  timer.unref?.();
}

export function stopRussell(): void {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
}

/** Read where the loop is, for a diagnostic or a projection. */
export async function russellState() {
  return getCycle();
}
