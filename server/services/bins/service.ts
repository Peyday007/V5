/**
 * What a worker can actually do with a bin, and what Brain does about it.
 *
 * The MCP tools in `binTools.ts` are thin wrappers over this module, which is
 * where the rules live. Three of them are worth stating before the code,
 * because every function below is shaped by them:
 *
 * **1. The worker names nothing.** `checkIn` takes no bin, no project, no
 * packet and no preference. What comes back is whatever the compare-and-swap
 * gave it. There is no argument anywhere here through which a caller could
 * steer itself towards a particular row, which is what makes "no assignment
 * created from information supplied only by the worker" true by construction
 * rather than by review.
 *
 * **2. The bin comes from the lease, and so does everything else.** Once a
 * worker holds a bin, every subsequent call re-derives the bin from the lease
 * proof rather than from a parameter. So `brain_bin_next_item` cannot return an
 * item from another bin, and a unit result cannot be filed against a bin the
 * caller does not own — not because the tool checks, but because the tool never
 * had the opportunity to be told otherwise.
 *
 * **3. Completion is a question, not a statement.** `requestCompletion`
 * evaluates the bin's contract against durable rows and returns the verdict. A
 * worker saying it finished is an input to nothing.
 */
import { brainOnlyMode } from './brainOnly.ts';
import type {
  Bin,
  BinManifest,
  ClaimedWork,
  Principal,
  WorkerScope,
  WorkItem,
  WorkItemRow,
} from '../../domain/types.ts';
import {
  assignNextBin,
  checkpointBin,
  confinementFor,
  countBinEvents,
  finishBin,
  binsWithWithheldUnclaimed,
  creditRefusedAssignments,
  firedSessionForArrival,
  getBin,
  getBinHead,
  heartbeatBin,
  itemLeasesClaimedUnder,
  listBins,
  listBinHeads,
  listBinUnitResults,
  proveBinOwnership,
  putBinUnitResult,
  recordBinEvent,
  recordBinRefusal,
  releaseBin,
  regrantBinAttempts,
  reopenNeedsHumanBin,
  resolveNeedsHumanBin,
  terminateUnleasedBin,
  strandedPinnedBins,
  unpinBin,
  binWorkReady,
  MAX_CHECKPOINT_BYTES,
  MAX_REASON_CHARS,
  type BinProof,
  type ReopenOutcome,
  dispatchExhaustedFor,
} from '../../repos/bins.ts';
import { getOrchestration } from '../../repos/research.ts';
import { recordWorkerArrival } from '../../repos/fleet.ts';
import { auditAdmission, lineageForWorker } from '../research/auditAdmission.ts';
import { distinctSessionPossibleAt } from '../research/sessionWindow.ts';
import {
  asWorkload,
  classifyInfraFailure,
  noteInfraFailure,
  recentInfraFailures,
  type InfraFailureKind,
} from '../../db/infra.ts';
import { databasePoolReadings } from '../../db/database.ts';
import { recordUnservedArrival } from '../infra/incidents.ts';
import {
  claimWork,
  completeWork,
  itemOutputRecorded,
  releaseWork,
  getWorkItemRow,
  listWorkItemsForBin,
  type ClaimScope,
} from '../../repos/workQueue.ts';
import {
  evaluateContract,
  hashUnitValue,
  manifestForHolder,
  parkedPlanBlocker,
  researchPacketParkReason,
  type ContractVerdict,
} from './contracts.ts';
import { getWorkerRouting } from '../../repos/identity.ts';
import { observeFiredSessionArrival } from '../fleet/arrivalIdentity.ts';
import {
  allAdmissions,
  classesForFamilies,
  decideBinRouting,
  derivedFamilies,
  familyOf,
  workloadAdmission,
  WORKLOAD_FAMILIES,
  type WorkerRouting,
  type WorkloadFamily,
} from './routing.ts';

/* ------------------------------------------------------------------------- */
/* Eligibility                                                                */
/* ------------------------------------------------------------------------- */

/**
 * The projects this worker may take work from, rebuilt from live memberships.
 *
 * Read on every call rather than baked into anything, so revoking access takes
 * effect on the next request rather than at the next sign-in. A worker holding
 * the claim scope nowhere gets an empty list, and the caller turns that into
 * the same refusal as an unknown resource — never into "the queue is empty",
 * which would send whoever debugs it looking at the queue.
 */
export function claimableProjects(principal: Principal): ClaimScope[] {
  return principal.memberships
    .filter((membership) => membership.active)
    .filter((membership) => (membership.scopes as WorkerScope[]).includes('queue:claim'))
    .map((membership) => ({
      projectId: membership.projectId,
      scopes: membership.scopes as WorkerScope[],
    }));
}

/* ------------------------------------------------------------------------- */
/* Check in                                                                   */
/* ------------------------------------------------------------------------- */

export interface Assignment {
  binId: string;
  leaseId: string;
  leaseGeneration: number;
  leaseExpiresAt: string;
  takeover: boolean;
  kind: string;
  title: string;
  objective: string;
  rationale: string | null;
  manifest: BinManifest;
  completionContract: string;
  contractVersion: number;
  priority: number;
  projectId: string;
  layerId: string | null;
  orchestrationId: string | null;
  attempt: number;
  maxAttempts: number;
  /** What the previous holder left, when there was one. */
  checkpoint: Record<string, unknown> | null;
  budgetUnits: number | null;
}

export type CheckInResult =
  | { assigned: true; assignment: Assignment }
  | { assigned: false; reason: 'NO_READY_BINS' }
  /**
   * Brain-only mode is on and no Brain-improvement bin is ready for this
   * worker (§84). Whatever else is queued is not Claude's, so the session ends.
   */
  | { assigned: false; reason: 'NO_WORK' }
  /**
   * The session was established and Brain could not finish choosing its work —
   * the database did not answer, or choosing ran past the check-in's time
   * budget. Not a refusal and not "no work": the caller asks again.
   */
  | { assigned: false; reason: 'RETRY_LATER' }
  /**
   * The session Brain fired for one worker arrived through a connector that
   * signs it in as another. A Routine holding two of a person's Brain
   * connectors picks one per session; this one picked the other. Nothing is
   * chosen for it here — the fire was for the registered worker — and it is
   * told to check in again through its other connector, which makes the same
   * session arrive right (`sessionAlsoArrivedRight`) instead of quarantining
   * the surface for one wrong pick.
   */
  | { assigned: false; reason: 'WRONG_CONNECTOR' };

/**
 * How long choosing work may take inside one check-in.
 *
 * The Cowork connector gives up on a call at sixty seconds (§20), and a check-in
 * that runs past that reads to the worker as a dead connector — so the session
 * is established first, and the expensive half is bounded well inside the
 * client's own patience: authentication and the arrival have already been
 * spent out of it, and the reply still has to travel.
 */
export const CHECK_IN_ADMISSION_BUDGET_MS = 25_000;

/** How long recording who arrived may take inside a check-in, out of that budget. */
const ARRIVAL_EVIDENCE_BUDGET_MS = 4_000;

/**
 * Give this worker one bin, or tell it there is nothing.
 *
 * "Nothing to do" is an ordinary answer and has to be a fast, cheap one: a
 * duplicate activation exists precisely so that the losing session finds out
 * immediately and exits. If this were slow, the at-least-once trigger would be
 * expensive rather than merely redundant.
 */
/**
 * May this worker be handed this bin at all?
 *
 * The same admission rule `nextItemInBin` and the MCP claim path already use,
 * asked one boundary earlier — at the moment the bin is *assigned*, which is
 * the moment its attempt is charged.
 *
 * Three deliberate narrownesses:
 *
 *   - **Only work that is claimable right now counts.** A bin whose items are
 *     all held by a live worker is not refused; that is somebody else's lease
 *     running, not this session being ineligible, and the takeover path exists
 *     for it.
 *   - **A drained bin is never refused.** No open work means the holder should
 *     be asking for completion, and a bin that could not be assigned could
 *     never be completed either.
 *   - **One admissible item is enough.** `auditAdmission` returns ok for every
 *     work type that is not a research audit, so this can only ever refuse a
 *     bin whose entire remaining work is audit roles this session may not take.
 *
 * It refuses, never decides *what* the worker gets: the item is still chosen by
 * `claimWork` under the same hook, so this cannot let anything through that the
 * later guard would refuse.
 */
/**
 * The routing scope in force for this worker, right now.
 *
 * Read per request rather than cached, for §17's reason: membership and scopes
 * are read on every request so revoking access lands on the next call rather than
 * at the next sign-in, and a routing scope nobody can narrow in under a process
 * lifetime would be the weaker half of that pair.
 *
 * An unreadable table is **not** an open boundary. It resolves to the derived
 * default, which is this worker's own scopes and no repository work — never to
 * "everything", because the one thing a failure here must not do is hand software
 * work to a research surface.
 */
export async function workerRoutingFor(
  workerId: string,
  principal: Principal,
): Promise<WorkerRouting> {
  const derived: WorkerRouting = {
    workerId,
    families: derivedFamilies(principal),
    repositories: [],
    capabilities: [],
    reason: 'No routing row: the families this worker\'s scopes imply, and no repository work.',
    explicit: false,
  };
  /*
   * A failed read is not "no routing row". It used to be: every error here
   * returned the derived routing, so a pool timeout handed a Factory worker the
   * families its scopes imply and no repositories — its own repository bins
   * were then refused out loud (a refusal row and a deferred fire), the session
   * was told NO_READY_BINS rather than RETRY_LATER, and the derived families
   * could be wider than the explicit row allowed. The error propagates now:
   * inside admission it is the quiet infrastructure skip, and in check-in it is
   * RETRY_LATER with the session recorded as served by nobody.
   */
  {
    const stored = await getWorkerRouting(workerId);
    if (!stored) return derived;
    return {
      workerId,
      families: stored.families.filter((family): family is WorkloadFamily =>
        (WORKLOAD_FAMILIES as readonly string[]).includes(family),
      ),
      repositories: stored.repositories,
      capabilities: stored.capabilities,
      reason: stored.reason,
      explicit: true,
    };
  }
}

/**
 * What the admission rule answers about one bin.
 *
 * `retryNotLaterThan` is the only addition to what this has always returned, and
 * it is an **upper bound on a backoff** rather than a decision: the refusal
 * stands exactly as it did, and a caller that ignores the field behaves exactly
 * as it did too. It is present only for the one refusal that has a knowable
 * expiry — a session that may not take a second audit role on a packet, which
 * stops being that session when its credential does.
 */
export interface BinAdmissionVerdict {
  ok: boolean;
  reason?: string;
  /** An instant, never a credential. Null means "no opinion; use the ladder". */
  retryNotLaterThan?: string | null;
  /** Skip without a refusal row or a fire deferral: a fact about the session's surface, not the bin. */
  quiet?: boolean;
}

export type BinAdmission = (bin: Bin) => Promise<BinAdmissionVerdict>;

export async function binAdmission(input: {
  workerId: string;
  principal: Principal;
  /** The session the arriving worker reported, for the review-independence floor. */
  sessionRef?: string | null;
  /** The routing already read for this request, so check-in does not read it twice. */
  routing?: WorkerRouting;
}): Promise<BinAdmission> {
  const lineage = await lineageForWorker({
    workerId: input.workerId,
    credentialId: input.principal.credentialId,
  });
  const admit = auditAdmission(lineage);
  const routing = input.routing ?? (await workerRoutingFor(input.workerId, input.principal));
  return async (bin: Bin): Promise<BinAdmissionVerdict> => {
    /*
     * Scope first, and every dimension of it, before anything else is asked.
     *
     * `assignNextBin` already keeps another family's work out of the candidate
     * list, and this is the same decision asked of the bin in hand — because the
     * query can narrow by the bin's own `workload_class` and cannot reach the
     * repository inside its manifest. Two readers of one rule
     * (`decideBinRouting`) rather than two rules, for the reason `auditRound.ts`
     * is one module: a boundary enforced by one of two readers is worse than
     * none, because the two disagree about the same worker.
     */
    const scoped = decideBinRouting({ bin, principal: input.principal, routing });
    if (!scoped.ok) {
      return {
        ok: false,
        reason:
          `${scoped.refusal}: ${scoped.reason ?? 'out of this worker\'s routing scope'} ` +
          'Routing scope is a row an operator wrote; it is not something a worker can widen.',
      };
    }

    /*
     * A capability check, from the one row that can answer it — and the third
     * correction at this seam, recorded rather than quietly applied.
     *
     * Two earlier checks read the wrong rows and refused the only surface that
     * could do the work, and the comment that stood here concluded Brain cannot
     * tell which surface has arrived: the static worker → Routine binding names
     * whichever Routine is enabled, and `worker_sessions` is keyed by a
     * per-connector credential. Both are true and neither is the row that
     * answers. **Brain fired the session**, and the dispatch row it wrote names
     * the Routine and the provider session it produced (`routineRefsForSession`).
     * A session that finished one bin checks in again and is offered the next —
     * which is how, on 2026-09-26, the plan session of a read-only Factory
     * surface was handed an implementation bin, pushed, was refused 403, and
     * spent the unit's attempts; six units of one campaign and a repair unit of
     * another retired that way while a surface that could push stood idle.
     *
     * So: when the arriving session traces to Routines Brain fired, and none of
     * them declares every capability this bin needs, the bin is skipped —
     * quietly, costing nothing and deferring nothing, so the router can fire a
     * surface that can do it. It fails **open** everywhere it cannot tell: no
     * reported session, a session Brain did not fire, a Routine no longer on the
     * table. §27's rule stands — fail closed where the unknown could record
     * something false, fail open where it could only waste a fire — and this is
     * the case where the answer is known.
     */
    const needed = bin.requiredCapabilities ?? [];
    if (needed.length > 0 && input.sessionRef) {
      const { routineRefsForSession } = await import('../../repos/bins.ts');
      const { getRoutineByRef } = await import('../../repos/fleet.ts');
      const refs = await routineRefsForSession(input.sessionRef);
      if (refs.length > 0) {
        const routines = await Promise.all(refs.map((ref) => getRoutineByRef(ref)));
        const known = routines.filter((routine): routine is NonNullable<typeof routine> => routine !== null);
        const { DELIVERY_PROBE_CLASS, WRITE_CAPABILITY } = await import('../dispatch/router.ts');
        const { repositoryIdOf } = await import('./routing.ts');
        /*
         * A declared `repository-write` counts unless the Routine's own session
         * was recorded refused a push to this bin's repository — the router's
         * rule, asked again for the session that finished one bin and asks for the
         * next. No reading at all is provisional, and is admitted.
         */
        const writeRepository =
          needed.includes(WRITE_CAPABILITY) && bin.workloadClass !== DELIVERY_PROBE_CLASS
            ? repositoryIdOf(bin)
            : null;
        const readings = writeRepository
          ? await (await import('../../repos/deliveryProofs.ts')).deliveryReadings()
          : null;
        const able = known.some(
          (routine) =>
            needed.every((cap) => routine.capabilities.includes(cap)) &&
            (!readings || !writeRepository || readings.get(routine.id)?.get(writeRepository) !== 'FAILED'),
        );
        if (known.length === refs.length && !able) {
          return {
            ok: false,
            quiet: true,
            reason:
              `This session was started by ${known.map((routine) => routine.name).join(', ')}, which does not ` +
              `declare ${needed.join(' and ')}` +
              (readings ? ` without a recorded push refusal for ${writeRepository}` : '') +
              '; the bin is left for a surface that does.',
          };
        }
      }
    }

    /*
     * And source research is not handed to a session whose Routine cannot reach
     * the web — the router's `webBlocked` rule, asked of the session that
     * finished one bin and asks for the next. Quiet, like the capability skip:
     * the bin is left for a surface that can read sources, and this session is
     * offered the audits and syntheses it can do. Open wherever it cannot tell.
     */
    if (input.sessionRef && familyOf(bin) === 'RESEARCH') {
      const { routineRefsForSession, binNeedsWeb } = await import('../../repos/bins.ts');
      const refs = await routineRefsForSession(input.sessionRef).catch(() => [] as string[]);
      if (refs.length > 0) {
        const { getRoutineByRef } = await import('../../repos/fleet.ts');
        const { networkBlockedRoutines } = await import('../dispatch/candidates.ts');
        const routines = await Promise.all(refs.map((ref) => getRoutineByRef(ref)));
        const blocked = await networkBlockedRoutines(Date.now()).catch(() => new Set<string>());
        const allBlocked =
          routines.every((routine) => routine !== null) &&
          routines.every((routine) => routine !== null && blocked.has(routine.id));
        if (allBlocked && (await binNeedsWeb(bin).catch(() => false))) {
          return {
            ok: false,
            quiet: true,
            reason:
              'This session was started by a Routine whose sessions recently could not reach the web, ' +
              'and this bin\'s open work reads sources; it is left for a surface that can.',
          };
        }
      }
    }

    /*
     * A factory review is refused here, before the lease, for §23's reason.
     *
     * A session that implemented part of a campaign must not be handed the bin
     * that judges it. Checked at assignment rather than only when the verdict
     * arrives, because a refusal after the fact costs the bin an attempt and
     * hands the same bin straight back to the same session — the loop §23's
     * `bin_session_refusals` exists to stop. The verdict is checked again before
     * storage anyway: a lease can expire and be retaken, so eligible at claim
     * time is not eligible at submit time.
     */
    if (bin.kind === 'FACTORY_REVIEW' && bin.factoryCampaignId) {
      const { reviewLineage } = await import('../factory/remote.ts');
      /*
       * The session the worker reported, and the worker from the principal.
       *
       * I wrote the opposite first — the credential, never the `session_ref`,
       * because that field is telemetry and a decision taken on it would be a
       * worker declaring itself independent. The reasoning was right and the
       * premise was wrong: **the credential is per-connector, not per-session**,
       * so every session this account fires presents the same one and comparing
       * credentials would make every reviewer look like the implementer. The
       * finest identity this surface exposes is the provider session id the
       * worker reports, validated against the presenting worker — which is
       * exactly what §24's own independence evidence settles for, and it says so.
       */
      /*
       * And when the worker reported none, the session Brain itself fired.
       *
       * `session_ref` is an *optional* argument on `brain_check_in`, so a worker
       * that simply omits it was refused every review — silently, and with nothing
       * in `bin_session_refusals` to say so, because that table is keyed by the
       * session that is missing. A fired reviewer did exactly that in production:
       * Brain chose the surface, fired it, the provider created the session, and
       * the bin sat `READY` at nought attempts with no row naming a reason.
       *
       * `firedSessionForArrival` is strictly stronger than the reported value
       * rather than a softening of the floor: it is Brain's own record of which
       * session it fired for this bin at this generation, which is where §24 says
       * a session identity comes from. The worker's value is still preferred when
       * present, because a scheduled arrival Brain did not fire has no dispatch row
       * — and if neither exists the floor still fails closed.
       */
      const reportedSession =
        input.sessionRef ??
        (await firedSessionForArrival(bin.id, bin.leaseGeneration, input.principal.credentialId));
      const lineage = await reviewLineage(bin.factoryCampaignId, {
        sessionId: reportedSession,
        workerId: input.workerId,
        credentialId: input.principal.credentialId,
      });
      if (!lineage.ok) return { ok: false, reason: lineage.reason ?? 'not independent of the work' };
      /*
       * A second look at the same commit is a different reviewer. Production,
       * 2026-11-11, authority-d0-p0: the same session was dealt the round-3
       * review of 99d2e019 four times and answered CHANGES_REQUIRED each time,
       * so no independent verdict could ever be gathered and its own finding
       * ("one session receives repeated review bins") parked the campaign. A
       * session that already reviewed the commit under review is refused here,
       * before the lease, so the refusal costs the bin nothing.
       */
      if (reportedSession) {
        const { getCampaign } = await import('../../repos/factory.ts');
        const { listReviews } = await import('../../repos/factoryFleet.ts');
        const campaign = await getCampaign(bin.factoryCampaignId);
        const head = campaign ? campaign.integrationSha ?? campaign.baseSha : null;
        const already = head
          ? (await listReviews(bin.factoryCampaignId)).some(
              (review) => review.reviewerSessionId === reportedSession && review.reviewedSha === head,
            )
          : false;
        if (already) {
          return {
            ok: false,
            reason:
              `Session ${reportedSession} has already reviewed ${String(head).slice(0, 12)} for this ` +
              'campaign; another look at the same commit is a different reviewer.',
          };
        }
      }
    }

    /*
     * A blueprint audit is refused to the session that produced the reading.
     *
     * The same guard as the factory review directly above, at the third kind of
     * work that needs it, and deliberately written as its own branch rather than
     * folded into that one: the two resolve *what the reviewer must be separate
     * from* through entirely different rows — a campaign's implementing sessions
     * there, a source's extraction bin here — and a shared branch would have to
     * take the union of both, which is a wider refusal than either rule states.
     *
     * The session is preferred from what the worker reported and falls back to
     * Brain's own dispatch row, exactly as the review does and for the same
     * reason: `session_ref` is optional on `brain_check_in`, and a worker that
     * omits it must not be silently refused every audit with nothing anywhere
     * naming why.
     */
    if (bin.kind === 'CAPABILITY_AUDIT') {
      const { capabilityAuditLineage, extractionBinForAudit } = await import(
        '../capability/independence.ts'
      );
      const reportedSession =
        input.sessionRef ??
        (await firedSessionForArrival(bin.id, bin.leaseGeneration, input.principal.credentialId));
      const lineage = await capabilityAuditLineage({
        extractionBinId: await extractionBinForAudit(bin.id),
        reviewer: { sessionId: reportedSession, workerId: input.workerId },
      });
      if (!lineage.ok) {
        return {
          ok: false,
          reason: lineage.reason ?? 'not independent of the reading it would judge',
          // The refusal is about *which session turned up*, and that has an
          // expiry: the connector's access token bounds when a distinct session
          // can first exist. The ladder is untouched and only clamped to it, so
          // Brain stops waiting longer than the answer is true for.
          retryNotLaterThan: await distinctSessionPossibleAt(input.principal.credentialId),
        };
      }
    }

    const now = new Date().toISOString();
    const items = await listWorkItemsForBin(confinementFor(bin));
    /*
     * Claimable by the claim's own reading (`CLAIMABLE_SQL`): available now,
     * or a lapsed lease, and under the item's own attempt ceiling. This used to
     * count every QUEUED item, whatever its backoff or ceiling, so a bin whose
     * items the claim would never hand out read as admissible here.
     */
    const claimable = items.filter(
      (item) =>
        item.attemptCount < item.maxAttempts &&
        ((item.state === 'QUEUED' && item.availableAt <= now) ||
          (item.state === 'LEASED' && item.leaseExpiresAt !== null && item.leaseExpiresAt <= now)),
    );
    if (claimable.length === 0) {
      /*
       * A research packet's bin is a container and its work is its queue items
       * (`workReadySql`). When it has open items and none of them can be
       * claimed by anybody right now — every one held by another live lease,
       * on a backoff, or past its ceiling — an assignment hands the session
       * nothing and charges the bin an attempt for it. Production, 2026-11-24:
       * `bin_8db9ec91086843b99067` was assigned while the packet's audit items
       * were leased elsewhere, each assignment withheld NOT_CLAIMABLE and was
       * released, and the bin parked at 5/5 while its packet was still
       * AUDITING. Skipped quietly, as losing the race is: no attempt, no
       * refusal row, no fire deferral — the dispatcher already does not fire
       * at it, and the next check-in after an item frees takes it. A bin with
       * no open items at all is unchanged (a filed packet still needs one
       * session to close its bin, and a packet between stages is advanced by
       * the drain).
       */
      const open = items.some((item) => item.state === 'QUEUED' || item.state === 'LEASED');
      if (bin.completionContract === 'RESEARCH_PACKET_V1' && open) {
        return {
          ok: false,
          quiet: true,
          reason: 'Every open item in this bin is held by another lease, waiting on a backoff, or past its ceiling.',
        };
      }
      return { ok: true };
    }

    /*
     * The same rule the drain claims by (`holderAdmission`): workload scope —
     * which carries brain-only mode at the item level — then audit
     * independence. This asked audit independence alone, so an item the drain
     * refuses for its workload was admitted here, the bin was assigned and
     * charged, and Brain handed it straight back.
     */
    const scope = workloadAdmission(routing);
    const reasons: string[] = [];
    let sessionBlocked = false;
    let independenceAsked = false;
    for (const item of claimable) {
      const row = await getWorkItemRow(item.id);
      if (!row) return { ok: true }; // Unreadable is not ineligible.
      const scoped = await scope(row);
      if (!scoped.ok) {
        if (scoped.reason) reasons.push(`${item.workType}: ${scoped.reason}`);
        continue;
      }
      independenceAsked = true;
      const verdict = await admit(row);
      if (verdict.ok) return { ok: true };
      if (verdict.reason) reasons.push(`${item.workType}: ${verdict.reason}`);
      if (verdict.sessionBlocked) sessionBlocked = true;
    }
    /*
     * A refusal that is only about *which session turned up* has an expiry, and
     * the backoff should not outlive it.
     *
     * This is the whole of the correction, and its shape is deliberately small:
     * the refusal is unchanged, the ladder is unchanged, and the only new fact
     * is an upper bound the repository clamps to. Every other kind of refusal —
     * routing scope, factory review lineage, a stronger separation tier the
     * fleet cannot supply — has no such expiry and passes null, so it behaves
     * exactly as it did.
     *
     * See `services/research/sessionWindow.ts` for why this is a bound rather
     * than a rotation: Brain could revoke the credential and have the connector
     * refresh in seconds, and that would let one model context come back under a
     * second session id and take the role it was just refused.
     */
    if (!independenceAsked) {
      // Refused on this worker's workload scope alone: a fact about the worker,
      // not the bin, so skipped quietly like the capability skip above — no
      // refusal row and no fire deferral to hold back a worker that serves it.
      return {
        ok: false,
        quiet: true,
        reason: reasons.length > 0 ? reasons.join(' ') : 'Out of this worker\'s workload scope.',
      };
    }
    const retryNotLaterThan = sessionBlocked
      ? await distinctSessionPossibleAt(input.principal.credentialId)
      : null;
    return {
      ok: false,
      reason:
        reasons.length > 0
          ? reasons.join(' ')
          : 'No item this bin still has open is admissible for this session.',
      retryNotLaterThan,
    };
  };
}

export async function checkIn(input: {
  principal: Principal;
  workerId: string;
  sessionRef?: string | null;
  leaseMs?: number;
  /** Test seam: the instant choosing work must stop. */
  deadline?: number;
}): Promise<CheckInResult> {
  const startedAt = Date.now();
  const deadline = input.deadline ?? startedAt + CHECK_IN_ADMISSION_BUDGET_MS;
  // Past half the budget, check-in stops trying to *make* work (CON-1).
  const deriveCutoff = startedAt + Math.max(0, deadline - startedAt) / 2;
  /*
   * Two phases, and the boundary between them is the fix for a check-in that
   * timed out at sixty seconds because a research audit query did.
   *
   * ESTABLISHING — this function is entered on the control plane (`plane:
   * 'CONTROL'` on the tool). Crediting the arrival is one indexed UPDATE, and a
   * worker proving it is here must never wait behind work selection for it.
   *
   * CHOOSING — everything after the arrival steps back out to the workload pool
   * and is bounded: a candidate whose admission throws on an infrastructure
   * failure, or that is reached after the deadline, is skipped quietly (no
   * refusal row, no fire deferral, no attempt), and if that leaves the session
   * with nothing the answer is RETRY_LATER rather than an exception. The
   * session is recorded as having arrived either way, so its fire is never
   * charged as a no-show (`services/infra/incidents.ts`).
   */
  try {
    await recordWorkerArrival(input.workerId);
  } catch (error) {
    const kind = classifyInfraFailure(error);
    if (kind) {
      // The session got as far as Brain and Brain could not write that it had:
      // a control-plane failure on the arrival path, and this session's own
      // evidence of arriving. The worker is answered INFRA_RETRYABLE.
      noteInfraFailure(kind, 'check_in:establish');
      noteSessionUnserved(input, kind);
    }
    throw error;
  }
  const choosing = { infra: null as InfraFailureKind | null, deferred: false };
  try {
    /*
     * Who arrived, for the fire that started this session. Recorded before any
     * work is chosen, because the case it exists for — a Routine whose Claude
     * configuration selects another worker's connector — is exactly the session
     * that will be offered nothing, and an arrival that took no bin used to
     * leave no row at all (`services/fleet/arrivalIdentity.ts`). Never throws.
     */
    // Bounded: evidence must not spend the admission budget a session's work needs.
    let evidenceLost: InfraFailureKind | null = null;
    let verdict: Awaited<ReturnType<typeof observeFiredSessionArrival>> | null = null;
    const evidence = asWorkload(() =>
      observeFiredSessionArrival({
        workerId: input.workerId,
        credentialId: input.principal.credentialId ?? null,
        sessionRef: input.sessionRef ?? null,
      }),
    ).then((value) => {
      verdict = value;
      return value;
    });
    // Abandoned past its budget, it finishes (or fails) in the background, observed.
    evidence.catch(() => undefined);
    try {
      await beforeDeadline(evidence, Math.min(deadline, Date.now() + ARRIVAL_EVIDENCE_BUDGET_MS));
    } catch (error) {
      // Lost evidence of arriving: noted where it was felt, and — if this
      // session then gets nothing — recorded as an unserved arrival, so the
      // no-show pass does not charge the surface for Brain's own failure. A
      // session that is assigned work has its arrival on the assignment.
      const kind = classifyInfraFailure(error);
      if (kind) {
        noteInfraFailure(kind, 'check_in:arrival');
        evidenceLost = kind;
      }
    }
    // Fired for another worker: redirect rather than serve this identity's queue.
    if ((verdict as Awaited<ReturnType<typeof observeFiredSessionArrival>> | null)?.kind === 'WRONG_WORKER') {
      return { assigned: false, reason: 'WRONG_CONNECTOR' };
    }
    /*
     * The infrastructure failure is caught *inside* the workload scope (CON-7).
     * `noteInfraFailure` records the plane current when it is called, and the
     * catch used to sit outside `asWorkload`, so a workload-pool exhaustion felt
     * while choosing work was counted as `CONTROL:POOL_CHECKOUT_TIMEOUT` — the
     * report then blamed the reserved control pool for the workload pool's
     * condition, which sends a reader to the wrong half of the adapter.
     */
    const result = await asWorkload(async (): Promise<CheckInResult | InfraFailureKind> => {
      try {
        return await chooseWork(input, deadline, choosing, deriveCutoff);
      } catch (error) {
        const kind = classifyInfraFailure(error);
        if (!kind) throw error;
        noteInfraFailure(kind, 'check_in:choose');
        return kind;
      }
    });
    if (typeof result === 'string') {
      noteSessionUnserved(input, result);
      return { assigned: false, reason: 'RETRY_LATER' };
    }
    if (!result.assigned && evidenceLost && !(choosing.infra || choosing.deferred)) {
      noteSessionUnserved(input, evidenceLost);
    }
    if (!result.assigned && (choosing.infra || choosing.deferred)) {
      noteSessionUnserved(input, choosing.infra ?? 'CHECK_IN_BUDGET');
      return { assigned: false, reason: 'RETRY_LATER' };
    }
    if (!result.assigned && result.reason === 'NO_READY_BINS' && (await brainOnlyModeOrOn())) {
      return { assigned: false, reason: 'NO_WORK' };
    }
    return result;
  } catch (error) {
    const kind = classifyInfraFailure(error);
    if (!kind) throw error;
    noteInfraFailure(kind, 'check_in:choose');
    noteSessionUnserved(input, kind);
    return { assigned: false, reason: 'RETRY_LATER' };
  }
}

/** The mode, read once for the answer's wording; an unreadable switch reads as ON. */
async function brainOnlyModeOrOn(): Promise<boolean> {
  try {
    return await brainOnlyMode();
  } catch {
    return true;
  }
}

/** How recently an infrastructure failure must have been felt to count as pressure. */
const PRESSURE_WINDOW_MS = 60_000;

/**
 * Is the database under pressure right now, read from what this process
 * already measures (`databasePoolReadings`, `recentInfraFailures`) rather than
 * asked with another query. A caller waiting for a connection, or any
 * infrastructure failure felt in the last minute, is pressure. On SQLite there
 * is no pool, so only the second half can answer.
 */
export function databaseUnderPressure(now = Date.now()): boolean {
  const pools = databasePoolReadings();
  if (pools && (pools.workload.waiting > 0 || (pools.control?.waiting ?? 0) > 0)) return true;
  return recentInfraFailures(new Date(now - PRESSURE_WINDOW_MS).toISOString()).length > 0;
}

/**
 * The gate between a check-in's deadline and the compare-and-swap that hands
 * out a lease (CON-1).
 *
 * `assignNextBin` reads its candidates and then swaps, and the read is the slow
 * half under a degraded database. Racing the whole call against the deadline
 * would be wrong in the one way that matters: an abandoned call could still win
 * a swap after the worker was told RETRY_LATER, leaving a bin LEASED to a
 * session that believes it holds nothing, with an attempt spent. So the race is
 * made safe instead of avoided. Every swap is preceded by an admission verdict
 * (`assignNextBin` takes the hook and only swaps on `ok`), so the gate sits on
 * that verdict:
 *
 *   - once the deadline passes the gate closes, and every later admission is a
 *     quiet skip — no swap can begin after that instant;
 *   - an admission that said yes before the gate closed marks a swap as
 *     *committing*, and the check-in waits for it to finish rather than
 *     answering, so a lease taken is always a lease reported (§53);
 *   - the next admission call, or the call returning, is how the gate learns
 *     that committing swap concluded.
 *
 * Nothing about fencing changes: the swap is still the one guarded UPDATE.
 */
async function assignBefore(
  input: Omit<Parameters<typeof assignNextBin>[0], 'admit'>,
  admit: BinAdmission,
  deadline: number,
): Promise<Awaited<ReturnType<typeof assignNextBin>> | typeof TIMED_OUT> {
  const gate: {
    closed: boolean;
    committing: { settle: () => void; settled: Promise<typeof TIMED_OUT> } | null;
  } = { closed: false, committing: null };
  const concluded = (): void => {
    gate.committing?.settle();
    gate.committing = null;
  };
  const gated: BinAdmission = async (bin) => {
    concluded(); // asked again, so any swap admitted before lost its race
    if (gate.closed) {
      return { ok: false, quiet: true, reason: 'The check-in ran out of time to choose work.' };
    }
    const verdict = await admit(bin);
    if (!verdict.ok) return verdict;
    if (gate.closed) {
      return { ok: false, quiet: true, reason: 'The check-in ran out of time to choose work.' };
    }
    let settle!: () => void;
    const settled = new Promise<typeof TIMED_OUT>((resolve) => {
      settle = () => resolve(TIMED_OUT);
    });
    gate.committing = { settle, settled };
    return verdict;
  };
  const work = assignNextBin({ ...input, admit: gated });
  // Abandoned past the deadline, it finishes in the background and is observed.
  work.catch(() => undefined);
  const first = await beforeDeadline(work, deadline);
  if (first !== TIMED_OUT) return first;
  gate.closed = true;
  if (!gate.committing) return TIMED_OUT; // no admitted swap exists, and none can begin
  return Promise.race([work, gate.committing.settled]);
}

/** A session that arrived and could not be served, for the no-show pass. */
function noteSessionUnserved(
  input: { workerId: string; sessionRef?: string | null },
  kind: InfraFailureKind | 'CHECK_IN_BUDGET',
): void {
  recordUnservedArrival({ workerId: input.workerId, sessionRef: input.sessionRef ?? null, kind });
}

/**
 * Skip a candidate whose admission cannot be answered now, instead of failing
 * the whole check-in. Quiet, exactly as losing the compare-and-swap is.
 */
function bounded(
  admit: BinAdmission,
  deadline: number,
  choosing: { infra: InfraFailureKind | null; deferred: boolean },
): BinAdmission {
  return async (bin) => {
    if (Date.now() >= deadline) {
      choosing.deferred = true;
      return { ok: false, quiet: true, reason: 'The check-in ran out of time to choose work.' };
    }
    try {
      /*
       * Bounded by what is left of the budget. Admission only reads, so a
       * verdict abandoned here changes nothing: the candidate is skipped as
       * losing the race would skip it, and the read finishes harmlessly.
       */
      const verdict = await beforeDeadline(admit(bin), deadline);
      if (verdict === TIMED_OUT) {
        choosing.deferred = true;
        return { ok: false, quiet: true, reason: 'The check-in ran out of time to choose work.' };
      }
      return verdict;
    } catch (error) {
      const kind = classifyInfraFailure(error);
      if (!kind) throw error;
      noteInfraFailure(kind, 'check_in:admission');
      choosing.infra = kind;
      return { ok: false, quiet: true, reason: 'Admission could not be read just now.' };
    }
  };
}

const TIMED_OUT = Symbol('timed out');

/** `work`, or TIMED_OUT if the deadline passes first. Only for reads. */
async function beforeDeadline<T>(work: Promise<T>, deadline: number): Promise<T | typeof TIMED_OUT> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), Math.max(0, deadline - Date.now()));
    timer.unref?.();
  });
  try {
    return await Promise.race([work, expired]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function chooseWork(
  input: { principal: Principal; workerId: string; sessionRef?: string | null; leaseMs?: number },
  deadline: number,
  choosing: { infra: InfraFailureKind | null; deferred: boolean },
  deriveCutoff: number,
): Promise<CheckInResult> {
  /*
   * The arrival is credited first, and unconditionally.
   *
   * A session that authenticated and asked for work has arrived. Whether Brain
   * had a bin for it is a completely separate fact, and conflating the two made
   * "arrived and found nothing" — the *expected* answer for the losing half of
   * a duplicate activation — indistinguishable from "never started". See
   * `recordWorkerArrival`.
   */
  const scopes = claimableProjects(input.principal);
  if (scopes.length === 0) return { assigned: false, reason: 'NO_READY_BINS' };

  /*
   * The families this worker serves, resolved before anything is offered.
   *
   * Passed into the query rather than only checked afterwards: the candidate list
   * is capped, so a queue holding another family's work would otherwise push this
   * worker's own work off the end and the check-in would truthfully report "no
   * work" while its work sat ready. That is the defect one altitude up from the
   * one this boundary exists for.
   */
  /*
   * Every read before the swap is bounded by the same deadline as admission
   * (CON-1). The routing row and the admission rule are reads, so abandoning one
   * past the deadline changes nothing; the session is answered RETRY_LATER and
   * the read finishes harmlessly. The admission rule is built once and shared by
   * both assignment passes: it used to be built twice, and to read the routing
   * row a second and third time, all of it outside the budget.
   */
  const routing = await beforeDeadline(workerRoutingFor(input.workerId, input.principal), deadline);
  if (routing === TIMED_OUT) {
    choosing.deferred = true;
    return { assigned: false, reason: 'NO_READY_BINS' };
  }
  const families = classesForFamilies(routing.families);
  const admission = await beforeDeadline(
    binAdmission({
      workerId: input.workerId,
      principal: input.principal,
      sessionRef: input.sessionRef ?? null,
      routing,
    }),
    deadline,
  );
  if (admission === TIMED_OUT) {
    choosing.deferred = true;
    return { assigned: false, reason: 'NO_READY_BINS' };
  }
  const assignment = {
    workerId: input.workerId,
    credentialId: input.principal.credentialId,
    projectIds: scopes.map((scope) => scope.projectId),
    sessionRef: input.sessionRef ?? null,
    leaseMs: input.leaseMs,
    families,
  };

  /*
   * Asked before the assignment charges an attempt. A bin whose only open work
   * this session may not take is skipped, costs the bin nothing, and earns a
   * recorded refusal plus a fire backoff — so the next arrival is a fresh
   * session rather than the same one a second later.
   */
  let assigned = await assignBefore(assignment, bounded(admission, deadline, choosing), deadline);
  if (assigned === TIMED_OUT) {
    choosing.deferred = true;
    return { assigned: false, reason: 'NO_READY_BINS' };
  }
  if (!assigned) {
    // Past the budget, deriving more work is the part to give up first.
    if (Date.now() >= deadline) {
      choosing.deferred = true;
      return { assigned: false, reason: 'NO_READY_BINS' };
    }
    /*
     * Nothing was ready — so derive once before saying so, and look again.
     *
     * A factory stage becomes available only when a tick reads what the last one
     * finished. `startFactoryRemoteLoop` does that every twenty seconds; a worker
     * that finished a stage and checked in again inside those twenty seconds was
     * told NO_WORK and ended, and the next stage waited an hour for the next
     * activation. So the derivation runs here, on the read path, once, scoped to
     * the caller's projects, and the assignment is retried.
     *
     * **But it is the factory tick, which is the source of the hottest
     * `factory_campaigns` statements (INF-6d), and it is the part of a slow
     * check-in that made it slower (CON-1).** So it is skipped once half the
     * budget is spent — a check-in already that slow is answered RETRY_LATER
     * and asks again, by which time the loop has ticked — and skipped while the
     * database is under pressure, where the loop's own timer is the cheaper
     * place for the same work. Skipping it loses nothing: the tick is
     * idempotent by rows, and the next check-in or the next loop pass makes
     * exactly what this one would have.
     */
    if (Date.now() >= deriveCutoff) {
      choosing.deferred = true;
      return { assigned: false, reason: 'NO_READY_BINS' };
    }
    if (databaseUnderPressure()) return { assigned: false, reason: 'NO_READY_BINS' };
    // Bounded by what is left of the budget. The tick is idempotent and guarded
    // by its own compare-and-swap, so one that outlives this wait simply
    // finishes in the background and the next check-in sees what it made.
    const derivedOrLate = await beforeDeadline(deriveReadyWork(scopes.map((scope) => scope.projectId)), deadline);
    if (derivedOrLate === TIMED_OUT) choosing.deferred = true;
    const derived = derivedOrLate === true;
    if (!derived) return { assigned: false, reason: 'NO_READY_BINS' };
    const retried = await assignBefore(assignment, bounded(admission, deadline, choosing), deadline);
    if (retried === TIMED_OUT) {
      choosing.deferred = true;
      return { assigned: false, reason: 'NO_READY_BINS' };
    }
    if (!retried) return { assigned: false, reason: 'NO_READY_BINS' };
    assigned = retried;
  }

  const { bin } = assigned;
  return {
    assigned: true,
    assignment: {
      binId: bin.id,
      leaseId: assigned.leaseId,
      leaseGeneration: assigned.leaseGeneration,
      leaseExpiresAt: assigned.leaseExpiresAt,
      takeover: assigned.takeover,
      kind: bin.kind,
      title: bin.title,
      objective: bin.objective,
      rationale: bin.rationale,
      manifest: manifestForHolder(bin),
      completionContract: bin.completionContract,
      contractVersion: bin.contractVersion,
      priority: bin.priority,
      projectId: bin.projectId,
      layerId: bin.layerId,
      orchestrationId: bin.orchestrationId,
      attempt: bin.attemptCount,
      maxAttempts: bin.maxAttempts,
      checkpoint: bin.checkpoint,
      budgetUnits: bin.budgetUnits,
    },
  };
}

/**
 * Run the factory's own derivation once for these projects, and say whether
 * anything was created.
 *
 * Deliberately narrow. It ticks remote campaigns in the caller's scopes and
 * nothing else: no Russell tick, no dispatch fire, no research orchestration. The
 * tick is idempotent by rows and guarded by its own compare-and-swap, so a loop
 * tick already in flight declines rather than colliding — and a campaign that has
 * nothing to hand out creates nothing, which is the `false` that stops this
 * becoming a second attempt at the same empty answer.
 *
 * A failure here is not the caller's problem: the worker asked whether there was
 * work, and "we could not derive any" and "there is none" are the same answer to
 * that question. The loop will try again on its own timer, so this swallowing is a
 * missed opportunity rather than a lost transition.
 */
async function deriveReadyWork(projectIds: string[]): Promise<boolean> {
  if (projectIds.length === 0) return false;
  try {
    const { tickAllRemoteCampaigns } = await import('../factory/remoteLoop.ts');
    const scoped = new Set(projectIds);
    const reports = await tickAllRemoteCampaigns({ projectIds: scoped });
    return reports.some((report) => report.created.length > 0 && scoped.has(report.projectId));
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------------- */
/* Draining                                                                   */
/* ------------------------------------------------------------------------- */

export type NextItemResult =
  | { held: false }
  | { held: true; item: ClaimedWork }
  | {
      held: true;
      item: null;
      binHasOpenWork: boolean;
      /** Set when Brain handed the bin back because nothing left in it is this session's to do. */
      released?: { reason: string };
      /** When the open work is only waiting, the earliest instant worth asking again. */
      retryAfterMs?: number | null;
    };

/**
 * What the open work left in a bin means for the session holding it.
 *
 * `WAIT` — something here this session may yet take: an item on a backoff, an
 * item another lease still holds, or one this session is itself working.
 * `NOT_THIS_SESSION` — every open item is one the admission rule refuses this
 * session (audit independence, routing scope), so no amount of waiting or
 * retrying inside this activation advances it; another session can.
 * `NONE` — nothing is open, or what is open is past its own attempt ceiling.
 *
 * Production, 2026-10-20: in 24 hours the two working accounts were assigned
 * 507 bins, had 43 completions accepted and 261 refused, and handed back 402,
 * while calling `brain_bin_next_item` 1 380 times. A research packet's bin
 * carries every stage of the packet, and §23 forbids one session from holding
 * two audit roles or reviewing what it wrote — so a session that finished the
 * stage it could do was told "wait briefly and ask again" about work it may
 * never take, then "fix it and ask again" by a completion it could not fix,
 * and only then gave the bin back. Saying which case it is ends that loop.
 */
export type SessionOpenWork =
  | { kind: 'NONE' }
  | { kind: 'WAIT'; retryAfterMs: number }
  | { kind: 'NOT_THIS_SESSION'; reason: string };

const MIN_WAIT_MS = 15_000;
const MAX_WAIT_MS = 120_000;

async function openWorkForSession(
  bin: Bin,
  input: { workerId: string; proof: BinProof },
  admit: (row: WorkItemRow) => Promise<{ ok: boolean; reason?: string }>,
): Promise<SessionOpenWork> {
  const items = await listWorkItemsForBin(confinementFor(bin));
  const now = Date.now();
  let soonest: number | null = null;
  const refused: string[] = [];
  for (const item of items) {
    if (item.state !== 'QUEUED' && item.state !== 'LEASED') continue;
    const leaseLive =
      item.state === 'LEASED' && item.leaseExpiresAt !== null && new Date(item.leaseExpiresAt).getTime() > now;
    // A live lease is work in progress whatever its attempt count. The ceiling
    // check used to come first, so an item claimed on its last attempt was
    // invisible here: the bin read as "another session's", was handed back,
    // and the handback released the very item that was being worked.
    if (!leaseLive && item.attemptCount >= item.maxAttempts) continue;
    if (leaseLive) {
      // Its own item in progress, or another lease that will end: either way, waiting is right.
      const at = item.workerId === input.workerId ? now : new Date(item.leaseExpiresAt!).getTime();
      soonest = soonest === null ? at : Math.min(soonest, at);
      continue;
    }
    const row = await getWorkItemRow(item.id);
    if (!row) {
      soonest = soonest === null ? now : Math.min(soonest, now); // unreadable is not ineligible
      continue;
    }
    const verdict = await admit(row);
    if (!verdict.ok) {
      refused.push(`${item.workType}: ${verdict.reason ?? 'not admissible for this session'}`);
      continue;
    }
    const at = Math.max(now, new Date(item.availableAt).getTime());
    soonest = soonest === null ? at : Math.min(soonest, at);
  }
  if (soonest !== null) {
    return { kind: 'WAIT', retryAfterMs: Math.min(MAX_WAIT_MS, Math.max(MIN_WAIT_MS, soonest - now)) };
  }
  if (refused.length > 0) {
    return {
      kind: 'NOT_THIS_SESSION',
      reason:
        'Handed back by Brain: the work left in this bin is for a different session. ' +
        [...new Set(refused)].slice(0, 5).join(' | '),
    };
  }
  return { kind: 'NONE' };
}

/** The admission rule a bin holder's claims are judged by, built once per call. */
async function holderAdmission(input: { workerId: string; principal: Principal }) {
  return allAdmissions([
    workloadAdmission(await workerRoutingFor(input.workerId, input.principal)),
    auditAdmission(
      await lineageForWorker({
        workerId: input.workerId,
        credentialId: input.principal.credentialId,
      }),
    ),
  ]);
}

/**
 * The next unit of work inside the bin this worker holds.
 *
 * The bin is re-derived from the lease proof, so the filter passed to
 * `claimWork` is a server-held fact rather than a caller-supplied one. A worker
 * cannot reach another bin's queue through this call because it has no way to
 * say which bin it means.
 *
 * Returning `item: null` with `binHasOpenWork: false` is how a worker learns
 * the bin is drained and it should ask for completion. `binHasOpenWork: true`
 * with no item means something is claimable-but-not-yet — a dependency, a
 * backoff — and the worker should wait and ask again rather than concluding it
 * is finished.
 */
export async function nextItemInBin(input: {
  principal: Principal;
  workerId: string;
  proof: BinProof;
  leaseMs?: number;
}): Promise<NextItemResult> {
  const bin = await proveBinOwnership(input.proof);
  if (!bin) return { held: false };

  const scopes = claimableProjects(input.principal).filter(
    (scope) => scope.projectId === bin.projectId,
  );
  if (scopes.length === 0) return { held: true, item: null, binHasOpenWork: false };

  // Same admission rule as the MCP claim path. A worker draining a bin is
  // still a worker, and an audit item inside that bin is still an audit item —
  // a guard on one entrance only is not a guard.
  // Both rules, as at every other entrance: the workload scope this worker is
  // registered for, then audit independence. A worker draining a bin is still
  // a worker, and an audit item inside that bin is still an audit item.
  const admit = await holderAdmission(input);
  const claimOnce = () => claimWork({
    admit,
    workerId: input.workerId,
    credentialId: input.principal.credentialId,
    scopes,
    // The only filter, and it comes from the lease.
    bin: confinementFor(bin),
    limit: 1,
    leaseMs: input.leaseMs,
  });
  let claimed = await settleRecorded(await claimOnce(), input, claimOnce);
  /*
   * Nothing claimable: let the packet move first, then ask once more.
   *
   * The runner is what retires an audit role already argued in this round and
   * what enqueues the next stage once the last one finished — and it ran only
   * when something else advanced the packet. A holder that finished a stage and
   * asked for the next was told to wait for a tick, or handed the bin back over
   * an item that was in fact settled. Best-effort and idempotent: the same
   * advance the tick runs.
   */
  if (claimed.length === 0 && bin.orchestrationId) {
    try {
      const { advancePacket } = await import('../research/packetRunner.ts');
      await advancePacket(bin.orchestrationId);
      claimed = await settleRecorded(await claimOnce(), input, claimOnce);
    } catch {
      // The tick is the fallback; a drain must never fail because an optimisation did.
    }
  }

  if (claimed.length > 0) {
    const first = claimed[0]!;
    await recordBinEvent({
      eventType: 'BIN_ITEM_CLAIMED',
      binId: bin.id,
      projectId: bin.projectId,
      orchestrationId: bin.orchestrationId,
      workItemId: first.workItemId,
      workerId: input.workerId,
      leaseId: input.proof.leaseId,
      leaseGeneration: input.proof.leaseGeneration,
      // The item lease this bin lease took: what a handback may give back.
      measures: { workType: first.workType, itemLeaseId: first.leaseId },
      outcome: 'CLAIMED',
    });
    return { held: true, item: first };
  }

  const items = await listWorkItemsForBin(confinementFor(bin));
  const open = items.filter((item) => item.state === 'QUEUED' || item.state === 'LEASED');
  if (open.length > 0) await recordWithheld(bin, input, open, admit);
  if (open.length === 0) return { held: true, item: null, binHasOpenWork: false };

  const view = await openWorkForSession(bin, input, admit);
  if (view.kind === 'NOT_THIS_SESSION') {
    // Nothing this activation can do will advance the bin, and another session
    // can: give it back now, so it is fired for one, and this session asks for
    // other work instead of spinning on it.
    const outcome = await handBack(bin, input.proof, view.reason);
    if (outcome === 'OK') {
      return { held: true, item: null, binHasOpenWork: true, released: { reason: view.reason } };
    }
    return { held: false };
  }
  return {
    held: true,
    item: null,
    binHasOpenWork: true,
    retryAfterMs: view.kind === 'WAIT' ? view.retryAfterMs : null,
  };
}

/**
 * An item whose output already committed is finished, not work.
 *
 * Items released before handbacks completed recorded work are still QUEUED in
 * production with their output on record; handing one out costs a session a
 * claim and a release (median 65s) and finishes nothing. Brain holds the lease
 * it just took, so it completes the item itself and claims again — bounded, so
 * a drain can never loop on this.
 */
async function settleRecorded(
  claimed: ClaimedWork[],
  input: { workerId: string },
  claimAgain: () => Promise<ClaimedWork[]>,
): Promise<ClaimedWork[]> {
  let current = claimed;
  for (let round = 0; round < 5 && current.length > 0; round += 1) {
    const first = current[0]!;
    let recorded = false;
    try {
      recorded = await itemOutputRecorded({ id: first.workItemId, workType: first.workType });
    } catch {
      return current;
    }
    if (!recorded) return current;
    await completeWork(
      {
        workItemId: first.workItemId,
        workerId: input.workerId,
        leaseId: first.leaseId,
        leaseGeneration: first.leaseGeneration,
      },
      { summary: 'Completed by Brain on claim: its output was already recorded.' },
    );
    current = await claimAgain();
  }
  return current;
}

/**
 * Why a worker holding a bin with open work was handed nothing.
 *
 * This branch used to record nothing at all, and production is what showed
 * that mattered. `bin_75bea12e15534ba4b93f` had a `RESEARCH_AUDIT` item
 * `QUEUED` and `claimable now`, workers were dispatched at it and took it,
 * and every one of them was handed nothing and went away. From the outside
 * that is indistinguishable from a worker that never arrived, from a
 * dispatcher that never fired, and from an item nobody wants — three
 * different faults with three different remedies, and no way to tell which.
 *
 * The refusal a *caller* sees is deliberately uninformative, and stays so.
 * This is Brain's own ledger, which is where the reason belongs: §23 makes an
 * audit admission refusal indistinguishable from losing a race **to the
 * worker**, not to the operator reading rows afterwards.
 *
 * What it may say is bounded by what `auditEligibility` already guarantees
 * about its own `reasons` — they name the pair and the dimension and never a
 * value, because the session dimension is a credential identifier. Nothing
 * here adds to that: no credential, no payload, no item content.
 *
 * Never throws, and bounded to a handful of items: a diagnostic that could
 * fail a drain would be worse than the blindness it cures.
 */
async function recordWithheld(
  bin: Bin,
  input: { workerId: string; principal: Principal; proof: BinProof },
  open: WorkItem[],
  /*
   * The holder's own rule — workload scope, then audit independence — which is
   * the rule the claim that just returned nothing used. This classified by
   * audit independence alone, so a workload refusal (brain-only mode at the
   * item level) was written NOT_CLAIMABLE, and `creditRefusedAssignments`,
   * which gives back exactly the assignments Brain's admission refused, never
   * saw it: production's `bin_8db9ec91086843b99067` spent all five attempts
   * that way.
   */
  admit: (row: WorkItemRow) => Promise<{ ok: boolean; reason?: string }>,
): Promise<void> {
  try {
    const reasons: string[] = [];
    for (const item of open.slice(0, 5)) {
      const row = await getWorkItemRow(item.id);
      if (!row) continue;
      const verdict = await admit(row);
      if (!verdict.ok && verdict.reason) reasons.push(`${item.workType}: ${verdict.reason}`);
    }
    await recordBinEvent({
      eventType: 'BIN_ITEM_WITHHELD',
      binId: bin.id,
      projectId: bin.projectId,
      orchestrationId: bin.orchestrationId,
      workerId: input.workerId,
      leaseId: input.proof.leaseId,
      leaseGeneration: input.proof.leaseGeneration,
      measures: { openItems: open.length, refusedItems: reasons.length },
      outcome: reasons.length > 0 ? 'REFUSED_BY_ADMISSION' : 'NOT_CLAIMABLE',
      reason:
        reasons.length > 0
          ? reasons.join(' | ')
          : 'The bin has open work that this worker could not claim, and the admission rule did ' +
            'not refuse it — so the item was not claimable for another reason: not yet available, ' +
            'held by another lease, or out of scope.',
    });
  } catch {
    // Deliberately swallowed, for the reason recordBinEvent swallows its own.
  }
}

/* ------------------------------------------------------------------------- */
/* Unit results                                                               */
/* ------------------------------------------------------------------------- */

export type SubmitUnitResult =
  | { held: false }
  | {
      held: true;
      stored: boolean;
      alreadyStored: boolean;
      unknownUnit: boolean;
      /** True when this replaced a different value the same unit already held. */
      corrected: boolean;
      /** Set when the value was refused for its size, with the limit and what arrived. */
      tooLarge?: { limit: number; received: number };
    };

/**
 * Store one unit's answer against the bin this worker holds.
 *
 * Refuses a unit key the manifest never declared, rather than storing it. A
 * result for a unit nobody asked for cannot satisfy any contract, and silently
 * keeping it would let a worker appear productive while the declared units went
 * unanswered.
 */
export async function submitUnit(input: {
  workerId: string;
  proof: BinProof;
  unitKey: string;
  value: string;
  workItemId?: string | null;
}): Promise<SubmitUnitResult> {
  const bin = await proveBinOwnership(input.proof);
  if (!bin) return { held: false };

  const declared = (bin.manifest.units ?? []).some((unit) => unit.key === input.unitKey);
  if (!declared) {
    return { held: true, stored: false, alreadyStored: false, unknownUnit: true, corrected: false };
  }

  const outcome = await putBinUnitResult({
    binId: bin.id,
    unitKey: input.unitKey,
    workItemId: input.workItemId ?? null,
    value: input.value,
    contentHash: hashUnitValue(input.value),
    leaseId: input.proof.leaseId,
    leaseGeneration: input.proof.leaseGeneration,
    submittedBy: input.workerId,
  });

  await recordBinEvent({
    eventType: 'BIN_UNIT_SUBMITTED',
    binId: bin.id,
    projectId: bin.projectId,
    workItemId: input.workItemId ?? null,
    workerId: input.workerId,
    leaseId: input.proof.leaseId,
    leaseGeneration: input.proof.leaseGeneration,
    // The replaced hash goes into the append-only record. That is what keeps a
    // correction from being a silent overwrite: this table holds the current
    // value, the event history holds every value the unit ever had.
    measures: {
      unitKey: input.unitKey,
      bytes: input.value.length,
      ...(outcome.previousHash ? { replacedContentHash: outcome.previousHash } : {}),
    },
    outcome: outcome.tooLarge
      ? 'REFUSED'
      : outcome.corrected
        ? 'CORRECTED'
        : outcome.stored
          ? 'STORED'
          : 'DUPLICATE',
  });

  return {
    held: true,
    stored: outcome.stored,
    // A refusal is not "already stored". Reporting it as one is what made the
    // truncation unrecoverable: the worker had no way to tell a duplicate
    // submission from an answer Brain would not take.
    alreadyStored: !outcome.stored && !outcome.tooLarge,
    unknownUnit: false,
    corrected: outcome.corrected,
    ...(outcome.tooLarge ? { tooLarge: outcome.tooLarge } : {}),
  };
}

/* ------------------------------------------------------------------------- */
/* Completion                                                                 */
/* ------------------------------------------------------------------------- */

export interface CompletionOutcome {
  held: boolean;
  terminal: boolean;
  state: 'COMPLETE' | 'NEEDS_HUMAN' | null;
  verdict: ContractVerdict | null;
  /** Signals worth recording even when the verdict was satisfied. */
  signals: string[];
  /** Set when the bin was handed back because its remaining work is another session's. */
  released?: { reason: string };
}

/**
 * Ask Brain whether the bin is finished.
 *
 * The worker is not consulted. `evaluateContract` reads durable records and
 * answers, and only a satisfied verdict reaches `finishBin`.
 *
 * The signals below are the cheap "is this worker telling the truth" checks. On
 * their own none of them is proof of anything, which is why none of them can
 * refuse a completion: they are recorded, and a pattern of them is what a human
 * would look at. Refusal is the contract's job and the contract's alone.
 */
export async function requestCompletion(input: {
  workerId: string;
  proof: BinProof;
  /** Present on the MCP path; lets a refusal this session cannot fix become a handback. */
  principal?: Principal;
}): Promise<CompletionOutcome> {
  const bin = await proveBinOwnership(input.proof);
  if (!bin) return { held: false, terminal: false, state: null, verdict: null, signals: [] };

  const verdict = await evaluateContract(bin);
  const signals = await completionSignals(bin);

  if (!verdict.satisfied) {
    const reason = verdict.reasons.join(' ');
    /*
     * A RETRY whose only remedy is work another session must do is not a
     * refusal this worker can act on. Recording it as one, and answering "fix
     * it and ask again", is what made a finished activation spin before giving
     * the bin back — so Brain gives it back here, with the contract's own
     * reasons on the release, and the worker checks in for other work.
     */
    if (verdict.disposition === 'RETRY' && input.principal) {
      const view = await openWorkForSession(
        bin,
        input,
        await holderAdmission({ workerId: input.workerId, principal: input.principal }),
      );
      if (view.kind === 'NOT_THIS_SESSION') {
        const released = `${view.reason} Contract: ${reason}`;
        const outcome = await handBack(bin, input.proof, released);
        if (outcome !== 'OK') return { held: false, terminal: false, state: null, verdict, signals };
        return { held: true, terminal: false, state: null, verdict, signals, released: { reason: released } };
      }
    }
    await recordBinRefusal(input.proof, reason);

    // A refusal a worker cannot act on is a stall, and the governing invariant
    // forbids one. When the contract says no further work can satisfy it, the
    // bin becomes a named human decision rather than a loop.
    if (verdict.disposition === 'HUMAN') {
      await finishBin(input.proof, {
        state: 'NEEDS_HUMAN',
        reason: `A person must decide: ${reason}`,
      });
      return { held: true, terminal: true, state: 'NEEDS_HUMAN', verdict, signals };
    }
    return { held: true, terminal: false, state: null, verdict, signals };
  }

  await recordBinEvent({
    eventType: 'BIN_COMPLETION_ACCEPTED',
    binId: bin.id,
    projectId: bin.projectId,
    orchestrationId: bin.orchestrationId,
    workerId: input.workerId,
    leaseId: input.proof.leaseId,
    leaseGeneration: input.proof.leaseGeneration,
    measures: { ...verdict.observed, signals },
    outcome: 'COMPLETE',
  });

  const outcome = await finishBin(input.proof, {
    state: 'COMPLETE',
    reason: `${bin.completionContract} v${bin.contractVersion} evaluated true.`,
  });
  if (outcome !== 'OK') {
    return { held: false, terminal: false, state: null, verdict, signals };
  }
  /*
   * A finished factory stage makes the next one available *now*.
   *
   * The same argument the `checkIn` derivation above rests on, one step earlier:
   * a stage becomes available only when a tick reads what the last one finished,
   * and the timer is the wrong place to answer a question that has just been
   * answered. A worker that completes a bin and then ends — which is the ordinary
   * shape once its own work is done — leaves the next stage waiting on the loop.
   *
   * Best-effort and idempotent: it is the same tick the loop runs, guarded by its
   * own compare-and-swap, so a tick already in flight simply declines and the loop
   * picks it up twenty seconds later. Completion has already been recorded above,
   * so nothing here can make the bin's own outcome depend on it.
   */
  await advanceFactoryAfter(bin);
  return { held: true, terminal: true, state: 'COMPLETE', verdict, signals };
}

/**
 * Tick the campaign a finished bin belonged to, and try to place what it created.
 *
 * Two calls rather than one, because they answer different questions: the tick
 * decides what the campaign now needs, and the dispatch pass gives it to somebody.
 * Without the second, a stage created here would still wait for the dispatcher's
 * next ten-second wake — which is not long, but it is a wait for no reason at the
 * exact moment Brain already knows there is work.
 *
 * Dynamic imports for the reason `deriveReadyWork` uses them: the factory and the
 * dispatcher both read bins, and importing either at the top of this module would
 * make the cycle real.
 */
async function advanceFactoryAfter(bin: Bin): Promise<void> {
  /*
   * Scoped to the campaign this bin belongs to, read from the bin's own column.
   *
   * The first version ticked every live campaign, which is what the loop does —
   * right for a timer that has no idea what changed, and wrong here, where the
   * one thing that changed is known. A completion is on somebody's critical path
   * and must not pay for every other campaign in the Brain.
   */
  const campaignId = bin.factoryCampaignId;
  if (!campaignId) return;
  try {
    const { tickRemoteCampaign } = await import('../factory/remoteLoop.ts');
    const report = await tickRemoteCampaign(campaignId);
    if (report.created.length === 0) return;
    const { dispatchTickIfIdle } = await import('../dispatch/loop.ts');
    // This campaign's project only: one person's completion must not pay for
    // firing everybody's queue inside their MCP call. The loop fires the rest,
    // and a pass already in flight is that loop — this one then declines.
    await dispatchTickIfIdle({ projectIds: [bin.projectId] });
  } catch {
    // The loop is the fallback for every one of these, and it runs in twenty
    // seconds. A completion must never fail because an optimisation did.
  }
}

/**
 * Cheap tells that a run may not have been real work.
 *
 * Recorded, never enforced. Each of these has an innocent explanation — a
 * genuinely tiny bin finishes fast and touches nothing — so treating any of
 * them as a refusal would fail honest work. What they are good for is being
 * counted: a fleet where this fires constantly is a fleet worth looking at.
 */
async function completionSignals(bin: Bin): Promise<string[]> {
  const signals: string[] = [];

  const claims = await countBinEvents(bin.id, 'BIN_ITEM_CLAIMED');
  const submissions = await countBinEvents(bin.id, 'BIN_UNIT_SUBMITTED');
  if (claims === 0 && submissions === 0) {
    signals.push('NO_RECORDED_WORK');
  }

  if (bin.leasedAt) {
    const heldMs = Date.now() - new Date(bin.leasedAt).getTime();
    if (heldMs < 5_000 && (bin.manifest.units ?? []).length > 1) {
      signals.push('SUSPICIOUSLY_FAST');
    }
  }

  const results = await listBinUnitResults(bin.id);
  if (results.length > 1) {
    const distinct = new Set(results.map((row) => row.contentHash)).size;
    if (distinct === 1) signals.push('IDENTICAL_SUBMISSIONS');
    if (results.some((row) => row.value.trim().length === 0)) signals.push('EMPTY_SUBMISSION');
  }

  if (signals.length > 0) {
    await recordBinEvent({
      eventType: 'BIN_QUALITY_SIGNAL',
      binId: bin.id,
      projectId: bin.projectId,
      outcome: signals.join(','),
      measures: { claims, submissions, results: results.length },
    });
  }
  return signals;
}

/* ------------------------------------------------------------------------- */
/* Heartbeat, checkpoint, release                                             */
/* ------------------------------------------------------------------------- */

export async function heartbeat(proof: BinProof, leaseMs?: number) {
  return await heartbeatBin(proof, leaseMs);
}

/**
 * Why a worker gave the bin back, carried in the checkpoint the next holder reads.
 *
 * The reason used to reach only the BIN_RELEASED event, which no later holder is
 * shown, so every session met the same dead end from the beginning until the
 * attempts ran out and the bin parked quoting only its contract's generic refusal.
 */
interface Handback {
  attempt: number;
  reason: string;
}

const MAX_HANDBACKS = 5;
const MAX_HANDBACK_REASON_CHARS = 600;

/** Oldest first. Anything that is not a recorded handback is ignored. */
function handbacksIn(checkpoint: Record<string, unknown> | null): Handback[] {
  const recorded = checkpoint?.['handbacks'];
  if (!Array.isArray(recorded)) return [];
  return recorded.filter(
    (one): one is Handback =>
      typeof one === 'object' &&
      one !== null &&
      typeof (one as Handback).attempt === 'number' &&
      typeof (one as Handback).reason === 'string',
  );
}

/** The note with as many of the newest handbacks as fit; the note itself is never cut. */
function withHandbacks(note: Record<string, unknown>, handbacks: Handback[]): Record<string, unknown> {
  for (let kept = handbacks.slice(-MAX_HANDBACKS); kept.length > 0; kept = kept.slice(1)) {
    const merged = { ...note, handbacks: kept };
    if (Buffer.byteLength(JSON.stringify(merged), 'utf8') <= MAX_CHECKPOINT_BYTES) return merged;
  }
  return note;
}

function clipped(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Best-effort: a reason that cannot be stored must never keep the bin from being released. */
async function recordHandback(bin: Bin, proof: BinProof, reason: string): Promise<void> {
  try {
    const { handbacks: _carried, ...note } = bin.checkpoint ?? {};
    const merged = withHandbacks(note, [
      ...handbacksIn(bin.checkpoint),
      { attempt: bin.attemptCount, reason: clipped(reason, MAX_HANDBACK_REASON_CHARS) },
    ]);
    if ('handbacks' in merged) await checkpointBin(proof, merged);
  } catch {
    // The release that follows still records the reason on its event.
  }
}

/**
 * The handbacks as one sentence of at most `room` characters, newest first; ''
 * when there are none. Straight quotes are replaced because the failure-pattern
 * grouping removes quoted spans before it reads a reason's opening words, and an
 * apostrophe in a worker's text could pair with one there.
 */
function describeHandbacks(checkpoint: Record<string, unknown> | null, room: number): string {
  const handbacks = handbacksIn(checkpoint).reverse();
  if (handbacks.length === 0) return '';
  const plain = (text: string) => text.replace(/\s+/g, ' ').replace(/'/g, '’').replace(/"/g, '”');
  const said = handbacks.map((one) => `attempt ${one.attempt}: “${plain(one.reason)}”`).join('; ');
  const text = ` Worker-reported reasons for handing it back, newest first: ${said}.`;
  return room < 120 ? '' : clipped(text, room);
}

export async function checkpoint(proof: BinProof, note: Record<string, unknown>) {
  // A new note replaces the last holder's, but not what earlier holders reported.
  const carried = handbacksIn((await proveBinOwnership(proof))?.checkpoint ?? null);
  return await checkpointBin(proof, withHandbacks(note, carried));
}

export async function release(proof: BinProof, reason?: string | null) {
  const bin = await proveBinOwnership(proof);
  if (!bin) return await releaseBin(proof, reason);
  // Here and not in `handBack`: Brain's own handbacks are not worker findings.
  const said = reason?.trim();
  if (said) await recordHandback(bin, proof, said);
  return await handBack(bin, proof, reason ?? null);
}

/**
 * Give a bin back, and the item leases its holder took inside it.
 *
 * A bin release left those item leases live — a research item's for up to an
 * hour — so the next session handed the bin found its next item "not
 * claimable", waited, and handed the bin back too (production, 2026-10-20:
 * "Fragment item still not claimable after ~N minutes … a live lease from an
 * earlier worker"). The holder is giving the work up, so its items go back
 * with it, each by `releaseWork`'s own ownership proof and attempt refund. A
 * late submission from that holder still lands idempotently by work item, and a
 * late completion matches nothing.
 */
async function handBack(bin: Bin, proof: BinProof, reason: string | null) {
  try {
    /*
     * Only the item leases *this bin lease* took. The first version released
     * every live lease in the bin's reach held by the same worker id — and a
     * worker id is shared by several Claude accounts, while a packet's untagged
     * items are reachable from every bin built for it. So one session handing
     * back released another session's research mid-flight (production,
     * 2026-10-20 18:20–22:08Z: 87 leases "Released with its bin", successes
     * from ~25/h to ~7/h). The claim event names the item lease it took, so the
     * set is exact; a claim recorded before that field existed is left to
     * expire, which is what happened before handbacks released anything.
     */
    const ours = await itemLeasesClaimedUnder(bin.id, proof.leaseId);
    if (ours.size === 0) return await releaseBin(proof, reason);
    let completed = false;
    const items = await listWorkItemsForBin(confinementFor(bin));
    const nowMs = Date.now();
    for (const item of items) {
      if (
        item.state !== 'LEASED' ||
        !item.leaseId ||
        !ours.has(item.leaseId) ||
        item.workerId !== proof.workerId ||
        !item.leaseId ||
        !item.leaseExpiresAt ||
        new Date(item.leaseExpiresAt).getTime() <= nowMs
      ) {
        continue;
      }
      const itemProof = {
        workItemId: item.id,
        workerId: proof.workerId,
        leaseId: item.leaseId,
        leaseGeneration: item.leaseGeneration,
      };
      /*
       * Finished work is completed, not put back. Production, 2026-10-20
       * 16:40–23:56Z: 132 of 133 released leases belonged to items whose
       * output had already committed — the holder submitted, then handed the
       * bin back before `brain_complete_work`. Released, the item went back to
       * QUEUED with its attempt refunded, the next session claimed settled
       * work, found it recorded, and released it again.
       */
      if (await itemOutputRecorded(item)) {
        await completeWork(itemProof, {
          summary: 'Completed with its bin: its output was already recorded.',
        });
        completed = true;
        continue;
      }
      await releaseWork(itemProof, 'Released with its bin, so the next holder can take it at once.');
    }
    if (completed && bin.orchestrationId) {
      const { advancePacket } = await import('../research/packetRunner.ts');
      await advancePacket(bin.orchestrationId);
    }
  } catch {
    // The bin release below is what matters; an item lease left behind still expires.
  }
  return await releaseBin(proof, reason);
}

/* ------------------------------------------------------------------------- */
/* The governing invariant                                                    */
/* ------------------------------------------------------------------------- */

export interface ReconcileReport {
  examined: number;
  /** Bins that are fine: something is claimable, live, or retrying. */
  healthy: number;
  /** Bins turned into one precise human decision. */
  escalated: number;
  details: Array<{ binId: string; disposition: string; reason: string }>;
}

/**
 * Every nonterminal bin must have claimable work, live work, a bounded
 * automatic retry, or one precise human decision that can actually resolve it.
 *
 * An unexplained nonterminal bin with an empty queue is a defect, and this pass
 * is what makes that statement checkable rather than aspirational. It is the
 * same rule the packet runner already applies to orchestrations, lifted one
 * level: a mission nobody is working and nobody can work has to say which of
 * the four situations it is in.
 *
 * Deliberately conservative. It only ever escalates — it never quietly marks
 * anything complete — because the one thing worse than a stalled bin is a
 * stalled bin reported as finished.
 */
/** How long a bin may stay pinned to an out-of-service Routine before the pin is released (a recovery probe settles in minutes). */
export const STRANDED_PIN_AFTER_MS = 6 * 60 * 60_000;

export async function reconcileBins(projectId?: string): Promise<ReconcileReport> {
  /*
   * Correct the accounting before judging the bin by it.
   *
   * A bin charged for assignments Brain refused itself was being measured
   * against a number that overstated what it had spent — and in production that
   * number is what retired it. So the credit runs first, over parked bins too:
   * the bin at 100/100 was parked *because* of the miscount, and a pass that
   * only looked at live bins could never reach the one the defect stranded.
   *
   * `creditRefusedAssignments` is derived from append-only events and is
   * idempotent per generation, so this is safe to run on every tick for ever.
   */
  const chargeable = await listBinHeads({
    projectId,
    states: ['DRAFT', 'READY', 'LEASED', 'NEEDS_HUMAN'],
    limit: 500,
  });
  // One statement for the page: only bins with a withheld, unclaimed
  // generation can be credited anything, so only those are asked.
  const creditable = await binsWithWithheldUnclaimed(chargeable.map((bin) => bin.id));
  const closedWithPacket: ReconcileReport['details'] = [];
  for (const bin of chargeable) {
    const credited = creditable.has(bin.id) ? await creditRefusedAssignments(bin.id) : 0;

    /*
     * And the answering transition. §24: a state that says "waiting for a
     * person" which that person cannot resolve is not waiting, it is stuck —
     * and this one was worse, because the condition it escalated on was
     * Brain's own arithmetic. Having corrected it, Brain answers the park it
     * caused, through the same guarded transition an operator uses.
     *
     * **Derived from the bin's current budget, not from this pass having
     * moved it**, and that is a correction. It used to return early on
     * `credited === 0`, so the reopen could only ever happen in the same pass
     * as the credit — and if the two came apart for any reason, the bin was
     * left parked for ever with a full budget and a resolved condition, which
     * is the exact defect the reopen exists to answer.
     *
     * Production had one: `bin_dcb7564ba5e840b3aac3` sat at `NEEDS_HUMAN`
     * reading *"used all 5 attempts"* with `attempts 0/5`, while its packet was
     * `AUDITING` with two claimable audit items and nothing anywhere able to
     * send a worker for them. Deriving the condition from rows reaches it; the
     * moment does not.
     *
     * It cannot loop and it adds no ceiling. The bin becomes dispatchable
     * again, spends its attempts the ordinary way if the work still cannot be
     * finished, parks again with the budget genuinely exhausted, and is then
     * not selected — because `attemptCount >= maxAttempts` is the guard. And
     * `reopenParkedBin` still refuses anything whose contract answers HUMAN.
     */
    if (bin.state !== 'NEEDS_HUMAN') continue;
    /*
     * A parked research bin whose packet was CANCELLED is waiting on nobody.
     *
     * The contract parks a bin HUMAN when its packet is terminal without having
     * filed, which is right for a FAILED packet a person may redo. A CANCELLED
     * packet is the opposite fact: whoever asked the question stopped wanting
     * the answer (`concludeAbandonedParks`, a person's STOP), so "a person must
     * decide" about it is a decision with no answer. Production, 2026-10-13:
     * `bin_2b9db512cef74f4ba518` under the cancelled `orc_c576fa7b25b348c69249`,
     * re-asked and refused on every tick since 2026-10-07. The bin follows its
     * packet to CANCELLED, guarded on the generation, keeping every event and
     * attempt; if the packet is ever restored, the launch builds it a new bin.
     */
    if (bin.completionContract === 'RESEARCH_PACKET_V1' && bin.orchestrationId) {
      const packet = await getOrchestration(bin.orchestrationId);
      if (packet?.status === 'CANCELLED') {
        const reason =
          `Its packet ${packet.id} was cancelled, so nobody is waiting on this bin and there is ` +
          'nothing for a person to decide. Closed with its packet; every attempt and event keeps its row.';
        if (await resolveNeedsHumanBin(bin.id, bin.leaseGeneration, 'CANCELLED', reason)) {
          closedWithPacket.push({ binId: bin.id, disposition: 'CLOSED_WITH_PACKET', reason });
        }
        continue;
      }
    }
    const now = await getBinHead(bin.id);
    if (!now || now.state !== 'NEEDS_HUMAN' || now.attemptCount >= now.maxAttempts) continue;
    await reopenParkedBin({
      binId: now.id,
      operator: 'brain:admission-accounting',
      reason:
        (credited > 0
          ? `${credited} assignment(s) were charged to this bin for arrivals Brain's own audit ` +
            'independence guard refused. Those are not attempts the bin spent, and they have ' +
            'been credited back from the recorded events. '
          : 'This bin escalated on an exhausted assignment budget that is no longer exhausted: ' +
            `${now.attemptCount} of ${now.maxAttempts} are spent. `) +
        'The condition it stopped on is resolved, so there is nothing here for a person to ' +
        'decide. Nothing was reset: every refusal and every attempt keeps its row.',
    });
  }

  /*
   * A pin to a Routine routing will never fire is released (§118): a stale
   * probe is closed — what it was to prove about that surface is moot while the
   * surface is out of service — and any other pinned work is unpinned, so it
   * routes to whichever eligible Routine is free. No single Routine holds a
   * bin indefinitely.
   */
  if (!projectId) {
    const before = new Date(Date.now() - STRANDED_PIN_AFTER_MS).toISOString();
    for (const stranded of await strandedPinnedBins(before)) {
      const why =
        `Pinned to Routine ${stranded.pinnedRoutineId}, which is ${stranded.routineState ?? 'gone'} and is never fired by routing, ` +
        `so the pin could only hold this bin for ever.`;
      if (stranded.kind === 'DETERMINISTIC_CHECK') {
        const reason = `${why} A probe of a surface that is out of service proves nothing; closed. Every event keeps its row.`;
        if (await terminateUnleasedBin(stranded.id, stranded.leaseGeneration, 'CANCELLED', reason)) {
          closedWithPacket.push({ binId: stranded.id, disposition: 'CLOSED_STRANDED_PIN', reason });
        }
      } else if (await unpinBin(stranded.id, stranded.leaseGeneration, `${why} Unpinned so any eligible Routine may take it.`)) {
        closedWithPacket.push({ binId: stranded.id, disposition: 'UNPINNED', reason: why });
      }
    }
  }

  const page = await listBinHeads({
    projectId,
    states: ['DRAFT', 'READY', 'LEASED'],
    limit: 500,
  });
  /*
   * The exhausted bins are the ones this pass exists to act on, and a page in
   * priority order is not guaranteed to reach them: production 2026-11-10 had
   * 500 READY research bins ahead of two exhausted Factory bins, which stayed
   * READY at 2/2 — neither assignable nor a decision — and held a chain of
   * three campaigns for ten hours. They are read on their own as well.
   */
  const seen = new Set(page.map((bin) => bin.id));
  const exhausted = (
    await listBinHeads({ projectId, states: ['READY', 'LEASED'], exhausted: true, limit: 500 })
  ).filter((bin) => !seen.has(bin.id));
  const bins = [...page, ...exhausted];
  const report: ReconcileReport = { examined: bins.length, healthy: 0, escalated: 0, details: [...closedWithPacket] };

  for (const bin of bins) {
    // Live work. Somebody holds it and the lease has not run out.
    if (bin.state === 'LEASED' && bin.leaseExpiresAt && new Date(bin.leaseExpiresAt) > new Date()) {
      report.healthy += 1;
      continue;
    }

    // An expired lease is claimable work by construction, and the attempt
    // budget is what bounds it. Either is a healthy answer.
    const assignable = bin.attemptCount < bin.maxAttempts;
    /*
     * A READY research bin whose packet already ended FAILED or CANCELLED, with
     * no work in it a worker could claim, is a shell: no session can do
     * anything inside it, and the goal it belongs to kept reading "Brain fires
     * the next free Routine at" it. Production, 2026-11-23: the $10K goal's
     * fifteen READY bins (`bin_50218154c55c4ddaa1c7` and siblings, READY since
     * 2026-11-03, attempts 0/5) each held only CANCELLED and FAILED work items
     * under a FAILED mission, so twelve routines sat beside them. The bin
     * follows its packet to CANCELLED, guarded on the generation, keeping every
     * event; the goal's own continuation then asks for research that can run.
     */
    if (bin.state === 'READY' && bin.completionContract === 'RESEARCH_PACKET_V1' && bin.orchestrationId && !(await binWorkReady(bin))) {
      const packet = await getOrchestration(bin.orchestrationId);
      if (packet && (packet.status === 'FAILED' || packet.status === 'CANCELLED')) {
        const reason =
          `Its packet ${packet.id} is ${packet.status} and holds no work a worker can claim, so there is nothing in this ` +
          'bin for any session to do. Closed with its packet; every attempt and event keeps its row.';
        if (await terminateUnleasedBin(bin.id, bin.leaseGeneration, 'CANCELLED', reason)) {
          report.details.push({ binId: bin.id, disposition: 'CLOSED_WITH_PACKET', reason });
          continue;
        }
      }
    }
    if (bin.state === 'READY' && assignable) {
      /*
       * Assignable is not the same fact as reachable. A READY bin whose intent
       * gave up on unanswered fires and has spent its revivals will never be
       * fired again, so it is not healthy — it is reported by name, and left
       * READY so a worker that checks in on its own can still take it.
       */
      if (await dispatchExhaustedFor(bin.id, bin.leaseGeneration)) {
        report.details.push({
          binId: bin.id,
          disposition: 'DISPATCH_EXHAUSTED',
          reason:
            "Brain's only intent for this bin at its generation gave up through every re-arm it allows " +
            '(its last failure is on the intent). ' +
            'Check the fleet with `npm run fleet -- show`; a surface that is repaired is fired ' +
            'at by the next intent this bin earns.',
        });
        continue;
      }
      report.healthy += 1;
      continue;
    }
    if (bin.state === 'LEASED' && assignable) {
      report.healthy += 1; // expired, and another worker may take it over
      continue;
    }
    if (bin.state === 'DRAFT') {
      // Not yet dispatchable, and nothing will dispatch it. That is a decision
      // waiting on whoever is authoring it, and it is named as one.
      report.healthy += 1;
      continue;
    }

    // Out of attempts and nobody holds it. Nothing further will happen on its
    // own, so it becomes exactly one decision with the reason attached.
    // The one bin this pass acts on is read whole; the page was read as heads.
    const full = await getBin(bin.id);
    if (!full) continue;
    /*
     * Unless its packet is still being worked. A research bin whose packet has
     * not ended and whose items are held by live leases elsewhere is
     * progressing: each item that completes credits the bin an attempt
     * (`creditBinAttempt`), which makes it assignable again. Production,
     * 2026-11-24: `bin_8db9ec91086843b99067` was parked NEEDS_HUMAN "the packet
     * is AUDITING" while its audit items were leased to other workers — a
     * person asked to decide about work that was moving. Left as it is and
     * named; if the leases lapse with nothing completed, the next pass
     * escalates it exactly as before.
     */
    if (full.completionContract === 'RESEARCH_PACKET_V1' && full.orchestrationId) {
      const packet = await getOrchestration(full.orchestrationId);
      const ended =
        !packet || ['COMPLETE', 'COMPLETE_WITH_GAPS', 'FAILED', 'CANCELLED'].includes(packet.status);
      const nowIso = new Date().toISOString();
      const held = ended
        ? false
        : (await listWorkItemsForBin(confinementFor(full))).some(
            (item) => item.state === 'LEASED' && item.leaseExpiresAt !== null && item.leaseExpiresAt > nowIso,
          );
      if (held) {
        report.healthy += 1;
        report.details.push({
          binId: bin.id,
          disposition: 'WORK_IN_PROGRESS_ELSEWHERE',
          reason:
            `Its packet ${full.orchestrationId} is ${packet!.status} and has items under live leases, so it is ` +
            'progressing; each completed item gives this bin an attempt back. Not a decision for a person.',
        });
        continue;
      }
    }
    const verdict = await evaluateContract(full);
    /*
     * Not a decision for a person when the only thing outstanding is the
     * forge's own read budget, or nothing at all. Production 2026-11-09/10:
     * fifteen program campaigns drained Brain's unauthenticated 60 reads an
     * hour, every integration reported "the forge's read rate limit is spent
     * … not a fault in the work", the attempts ran out on that alone, and the
     * stage parked waiting for a person who had nothing to decide. One more
     * attempt is granted instead, so a worker reports again once it resets.
     */
    if (forgeOnly(verdict)) {
      const regranted = await regrantBinAttempts({
        binId: full.id,
        maxAttempts: full.maxAttempts + 1,
        reason: 'Attempts spent while the forge refused reads for its rate limit, or with nothing outstanding; not spent on the work failing.',
      });
      if (regranted.raised) {
        report.details.push({ binId: bin.id, disposition: 'RETRY_FORGE', reason: verdict.reasons[0] ?? 'nothing outstanding' });
        continue;
      }
    }
    const outstanding =
      `The bin used all ${full.maxAttempts} attempts without satisfying ` +
      `${full.completionContract} v${full.contractVersion}. ` +
      (verdict.reasons.length > 0
        ? `Outstanding: ${verdict.reasons.join(' ')}`
        : 'The contract reported no outstanding reason, which is itself worth reading.');
    const decide =
      ' Decide whether to raise its attempt budget, change its manifest, or close it unfinished.';
    const reason =
      outstanding +
      describeHandbacks(full.checkpoint, MAX_REASON_CHARS - outstanding.length - decide.length) +
      decide;

    const escalated = await terminateUnleasedBin(bin.id, bin.leaseGeneration, 'NEEDS_HUMAN', reason);
    if (escalated) {
      report.escalated += 1;
      report.details.push({ binId: bin.id, disposition: 'NEEDS_HUMAN', reason });
    } else {
      /*
       * The generation moved between the read and the write, so somebody
       * assigned it. Ordinary — and this branch used to absorb a great deal
       * more than that. While `terminateUnleasedBin` matched READY and DRAFT
       * only, every exhausted bin whose lease had merely *lapsed* landed here
       * and was counted healthy for ever. It is now the race it claims to be,
       * and it re-reads rather than asserting, so a bin that genuinely did not
       * move is reported as the defect it is instead of as a busy moment.
       */
      const after = await getBin(bin.id);
      if (after && after.leaseGeneration === bin.leaseGeneration) {
        report.details.push({
          binId: bin.id,
          disposition: 'UNRESOLVED',
          reason:
            `This bin is ${after.state} at ${after.attemptCount}/${after.maxAttempts} attempts and ` +
            'could not be turned into a decision. Nothing assigned it, so this is not a race. ' +
            'It is reported rather than retried, because a pass that silently absorbed it is ' +
            'how it came to be invisible.',
        });
      }
      report.healthy += 1;
    }
  }
  return report;
}

/** Read a bin without holding it. For reports and the acceptance harness. */
/**
 * Answering a bin's escalation, with the one precondition the bin's own
 * contract implies.
 *
 * `reopenNeedsHumanBin` is the state machine's guard: one source state, a
 * compare-and-swap, a fence, a budget check, an audit row. This adds the
 * question that guard cannot ask, because a repository must not know what a
 * contract means: **a `RESEARCH_PACKET_V1` bin is only worth reopening if its
 * packet has actually moved.**
 *
 * Without it the operator's remedy for "the contract refused because the packet
 * was not terminal" would be to reopen the bin and let a worker discover the
 * same thing — spending an activation out of a routine's hourly fire budget to
 * be told what the row already says. Worse, it would be a loop: refuse, park,
 * reopen, refuse.
 *
 * It does not re-judge the verdict, the evidence or the gaps, and it must never
 * become a second opinion about whether a packet is finished. It asks
 * `evaluateContract` — the same evaluator the completion path runs — and
 * refuses only what that answers `HUMAN` to. An earlier version asked whether
 * the packet was terminal instead, which is a *proxy* for that question and
 * gets it wrong for a packet that has legitimately gone back to work; see the
 * comment at the check itself.
 */
/** A verdict whose only outstanding reason is the forge's read rate limit, or none at all. */
export function forgeOnly(verdict: Pick<ContractVerdict, 'reasons' | 'disposition'>): boolean {
  if (verdict.disposition === 'HUMAN') return false;
  return verdict.reasons.every((reason) => /read rate limit is spent/.test(reason));
}

export async function reopenParkedBin(input: {
  binId: string;
  operator: string;
  reason: string;
}): Promise<ReopenOutcome> {
  // The head is enough to decide most reopens; the whole row is read only for
  // the contract, which is the one reader that needs it.
  const bin = await getBinHead(input.binId);
  if (!bin) return { ok: false, refusal: 'NOT_FOUND', reason: `No bin ${input.binId}.` };

  const evidence: Record<string, unknown> = { contract: bin.completionContract };
  if (bin.completionContract === 'RESEARCH_PACKET_V1') {
    const orchestrationId = bin.orchestrationId;
    if (!orchestrationId) {
      return {
        ok: false,
        refusal: 'WRONG_STATE',
        reason:
          `Bin ${input.binId} declares RESEARCH_PACKET_V1 and links to no orchestration, so there ` +
          'is no packet whose state could have changed.',
      };
    }
    const orchestration = await getOrchestration(orchestrationId);
    if (!orchestration) {
      return {
        ok: false,
        refusal: 'WRONG_STATE',
        reason: `Orchestration ${orchestrationId} does not exist.`,
      };
    }

    /*
     * The question is "would this bin park again immediately", and it is asked
     * of the contract rather than approximated.
     *
     * This used to require the packet to be **terminal**, on the reasoning that
     * reopening otherwise "would spend an activation to be refused by the same
     * contract for the same reason". The reasoning was right and the proxy was
     * wrong, in the one direction that matters: `RESEARCH_PACKET_V1` refuses a
     * *running* packet with `RETRY`, which is the ordinary in-progress answer
     * and leaves the bin working — only a packet that has gone terminal without
     * filing, or one waiting for approval, refuses with `HUMAN` and parks it.
     *
     * An `OTHER_LAYER` handoff is exactly the case the proxy got wrong. The bin
     * parked because the packet was `NEEDS_HUMAN`; routing the document to the
     * layer that owns it resolved that and put the packet back to `AUDITING`.
     * So the escalation is answered and the packet is legitimately not
     * terminal — and the old guard refused, leaving a bin that says "waiting
     * for a person" which no person could resolve. §24's own sentence, at a
     * third altitude, and the remedy is the same: an escalation needs an
     * answering transition, and it must be guarded rather than absent.
     *
     * Asking `evaluateContract` is strictly narrower than the old rule *and*
     * strictly more accurate: `AWAITING_APPROVAL`, a failed packet, a cancelled
     * one and a packet that filed nothing all still refuse, by name, with the
     * contract's own words.
     */
    /*
     * The HUMAN answer is a function of the packet's status alone, so it is
     * asked of the row already in hand before the whole contract is. A parked
     * bin whose packet has not moved is the ordinary case on every reconcile
     * tick, and asking the full contract there read the packet's work items,
     * its document's bytes from the store and its project's whole audit trail
     * — measured as the largest single source of database egress — to refuse
     * exactly what this refuses. Same rule, one reader (`researchPacketParkReason`).
     */
    const parked = researchPacketParkReason(orchestration.status);
    if (parked) {
      return {
        ok: false,
        refusal: 'WRONG_STATE',
        reason:
          `Packet ${orchestrationId} is ${orchestration.status}, and its completion contract ` +
          `still answers HUMAN: ${parked} Reopening would spend an activation ` +
          'to be refused for the same reason.',
      };
    }
    const full = await getBin(bin.id);
    if (!full) return { ok: false, refusal: 'NOT_FOUND', reason: `No bin ${input.binId}.` };
    const verdict = await evaluateContract(full);
    evidence['orchestrationId'] = orchestrationId;
    evidence['orchestrationStatus'] = orchestration.status;
    evidence['documentId'] = orchestration.documentId;
    evidence['auditId'] = orchestration.auditId;
    evidence['verdict'] = orchestration.verdict;
    evidence['contractDisposition'] = verdict.disposition;
    if (verdict.disposition === 'HUMAN') {
      return {
        ok: false,
        refusal: 'WRONG_STATE',
        reason:
          `Packet ${orchestrationId} is ${orchestration.status}, and its completion contract ` +
          `still answers HUMAN: ${verdict.reasons.join(' ')} Reopening would spend an activation ` +
          'to be refused for the same reason.',
      };
    }
  }

  /*
   * A planner's blocker is answered by a person's reopen or by an amended contract,
   * never by a pass of Brain's own. Left to those passes the bin was handed out until
   * its attempts ran out: this module's reconcile reopened it on every tick, and the
   * Factory's hourly unblock raised its budget to 12 and reopened it as "parked for
   * scope". That pass signs with the approver's id, so its claim is what is checked:
   * it holds only when the contract has moved since the planner spoke.
   */
  const blocker = await parkedPlanBlocker(bin);
  if (blocker) {
    evidence['planBlockerAmendedSince'] = blocker.amendedSince;
    const byBrain = input.operator.startsWith('brain:') || /\bparked for scope\b/.test(input.reason);
    if (byBrain && !blocker.amendedSince) {
      return {
        ok: false,
        refusal: 'WRONG_STATE',
        reason:
          `Bin ${bin.id} is waiting on what its planner reported, and the contract has not been ` +
          `amended since: ${blocker.quoted}`,
      };
    }
  }

  return await reopenNeedsHumanBin({
    binId: bin.id,
    leaseGeneration: bin.leaseGeneration,
    operator: input.operator,
    reason: input.reason,
    resolutionEvidence: evidence,
  });
}

/** The bin as its holder reads it, so a re-read says what check-in said. */
export async function describeBin(binId: string): Promise<Bin | null> {
  const bin = await getBin(binId);
  return bin && { ...bin, manifest: manifestForHolder(bin) };
}
