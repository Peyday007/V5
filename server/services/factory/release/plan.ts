/**
 * What the release workflow should do next, decided by Brain from its rows.
 *
 * The workflow asks; Brain answers with at most one action and records the
 * attempt *before* the workflow acts on it, so a workflow run that dies at any
 * point leaves a row the next run resumes rather than a merge nobody knows
 * about. That is the whole recovery story, and it is the one this codebase
 * already uses for queue items and bins: the durable record comes first, the
 * effect second, and the next pass reads the record.
 *
 * Nothing here writes to the forge or deploys. Brain still holds no forge write
 * credential and no deployment credential; it reads the forge to classify the
 * change, and that is all.
 */
import {
  getCampaign,
  getChangeRequest,
  listTerminalCampaigns,
} from '../../../repos/factory.ts';
import {
  advanceRun,
  getGrant,
  getRun,
  latestRun,
  listInFlightRuns,
  liveGrantFor,
  openRun,
} from '../../../repos/factoryRelease.ts';
import {
  MAX_RELEASE_ATTEMPTS,
  RELEASE_IN_FLIGHT,
  releaseRetryable,
  type LiveCheck,
  type ReleaseFailureStage,
  type ReleaseRun,
  type ReleaseRunState,
} from '../../../domain/factoryRelease.ts';
import { compareCommits, parseRemote, readPullRequest } from '../forge.ts';
import { pullRequestNumber } from '../remote.ts';
import { latestReview, loadCampaignView, openFindings } from '../campaignView.ts';
import { decideRelease } from './gate.ts';
import { recordFactoryEvent } from '../../../repos/factoryFleet.ts';
import type { FactoryCampaign, FactoryReview } from '../../../domain/factory.ts';

/**
 * The instruction referee's judgment of a campaign as a finished change, against the governing owner intent (§128).
 * One subject, asked at the two transitions that claim the change is done: a campaign becoming COMPLETE and the release
 * gate. Its semantic judgment is the campaign's independent review — a reviewer whose bin carried the verbatim owner
 * intent (envelopeIntent) — and a later SEMANTIC row overrides nothing it did not see; no review, no judgment.
 * Null when the referee could not answer, which the caller treats as no verdict.
 */
export async function refereeCampaign(campaign: FactoryCampaign, objective: string, review: FactoryReview | null, operation: string) {
  const fidelity = await import('../../intent/gate.ts');
  const { milestoneOf } = await import('../../../domain/instructionFidelity.ts');
  const semantic = review && review.independence !== 'UNKNOWN' ? { verdict: review.verdict === 'PASS' ? ('FAITHFUL' as const) : ('DIVERGES' as const), divergence: review.verdict === 'PASS' ? null : review.summary.slice(0, 400) || `review verdict ${review.verdict}`, evaluator: `factory reviewer ${review.reviewerSessionId ?? review.id}`, readSummary: false } : undefined;
  return fidelity.referee({ cycle: 'ENGINEERING', entryPoint: 'COMPLETION', operation, projectId: campaign.projectId, workRef: campaign.id, stage: 'COMPLETION' }, { kind: 'RELEASE', ref: fidelity.refereeRef.campaign(campaign.id), carries: (await (await import('../../../repos/intents.ts')).listBindings({ artifactRef: fidelity.refereeRef.campaign(campaign.id) }))[0]?.intent ?? null, claim: null, optimizes: milestoneOf(objective), ...(semantic ? { semantic } : {}), semanticRequired: true }).catch(() => null);
}

/** The stage a campaign the referee held at COMPLETE carries, so the next pass knows it is re-asking, not deciding. */
export const REFEREE_HOLD_STAGE = 'held by the instruction referee';
const REJUDGE_SPACING_MS = 30 * 60_000;

export type CompletionHold = { held: false } | { held: true; rejected: boolean; detail: string };

/**
 * Whether the referee holds a campaign out of COMPLETE (§128, release 03). COMPLETE is where a Factory change is
 * claimed finished, and before this it was reached with no referee involvement at all; the referee is asked here, and a
 * REJECTED verdict holds the campaign. A campaign already held is re-judged when a newer review exists, or after the
 * spacing — not every tick. A referee that cannot answer holds it too, transiently, for the next pass to ask again.
 */
export async function refereeHoldsCompletion(campaign: FactoryCampaign, objective: string, review: FactoryReview | null): Promise<CompletionHold> {
  const { latestRefereeVerdict, refereeRef } = await import('../../intent/gate.ts');
  const prior = campaign.state === 'BLOCKED' && campaign.stageDetail === REFEREE_HOLD_STAGE ? await latestRefereeVerdict(refereeRef.campaign(campaign.id)) : null;
  const reuse = prior !== null && prior.verdict === 'REJECTED' && Date.now() - Date.parse(prior.createdAt) < REJUDGE_SPACING_MS && !(review && review.createdAt > prior.createdAt);
  const verdict = reuse ? { verdict: prior.verdict, firstDivergence: prior.firstDivergence as { code?: string; detail?: string } | null } : await refereeCampaign(campaign, objective, review, 'factory_complete');
  if (verdict?.verdict === 'ACCEPTED') return { held: false };
  if (!verdict) return { held: true, rejected: false, detail: 'The instruction referee could not answer; the campaign is not COMPLETE unjudged, and the next pass asks again.' };
  return { held: true, rejected: true, detail: `The instruction referee REJECTED this campaign: ${verdict.firstDivergence?.code ?? 'REJECTED'} — ${verdict.firstDivergence?.detail ?? 'no detail'}. Amend the objective so the change answers the governing owner intent.` };
}

export interface ReleaseActionBase {
  runId: string;
  campaignId: string;
  prNumber: number;
  headSha: string;
  baseBranch: string;
  title: string;
  liveChecks: LiveCheck[];
  pagePath: string | null;
}

export type ReleaseAction =
  | (ReleaseActionBase & { action: 'RELEASE' })
  | (ReleaseActionBase & {
      action: 'RESUME';
      state: ReleaseRunState;
      mergeSha: string | null;
      deployRunId: string | null;
    });

export interface ReleasePlan {
  action: ReleaseAction | null;
  /** What was considered and why nothing else was chosen, for the run log. */
  notes: string[];
}

async function actionFor(run: ReleaseRun, kind: 'RELEASE' | 'RESUME'): Promise<ReleaseAction | null> {
  const view = await loadCampaignView(run.campaignId);
  const grant = await getGrant(run.grantId);
  if (!view || !grant) return null;
  const prNumber = pullRequestNumber(view.campaign);
  if (prNumber === null) return null;
  const base: ReleaseActionBase = {
    runId: run.id,
    campaignId: run.campaignId,
    prNumber,
    headSha: run.headSha,
    baseBranch: view.changeRequest.baseBranch,
    title: view.changeRequest.objective.slice(0, 120),
    liveChecks: grant.liveChecks,
    pagePath: grant.pagePath,
  };
  if (kind === 'RELEASE') return { ...base, action: 'RELEASE' };
  return { ...base, action: 'RESUME', state: run.state, mergeSha: run.mergeSha, deployRunId: run.deployRunId };
}

/**
 * Decide the next release action for `releasableRepository` (`owner/name`).
 *
 * An in-flight attempt is always resumed first: one release at a time is what
 * keeps a deploy from being stacked on a deploy nobody has verified yet.
 */
export async function planRelease(input: {
  releasableRepository: string;
  workflowRunId: string | null;
}): Promise<ReleasePlan> {
  const notes: string[] = [];
  const inFlight = await listInFlightRuns();
  for (const run of inFlight) {
    const action = await actionFor(run, 'RESUME');
    if (action) {
      notes.push(`resuming ${run.id} at ${run.state}`);
      return { action, notes };
    }
    notes.push(`${run.id} is ${run.state} but its campaign, grant or pull request is unreadable`);
  }

  const campaigns = (await listTerminalCampaigns()).filter((one) => one.state === 'COMPLETE');
  for (const campaign of campaigns) {
    const grant = await liveGrantFor(campaign.changeRequestId);
    if (!grant) continue;
    const head = campaign.integrationSha;
    if (!head) continue;
    const latest = await latestRun(campaign.id);
    let attempt = 1;
    if (latest && latest.headSha === head) {
      if (latest.state === 'LIVE' || latest.state === 'ROLLED_BACK' || latest.state === 'REFUSED') continue;
      if (latest.state === 'FAILED') {
        if (!releaseRetryable(latest)) continue;
        attempt = latest.attempt + 1;
      }
    }

    const view = await loadCampaignView(campaign.id);
    if (!view) continue;
    const repository = parseRemote(view.changeRequest.repository);
    const prNumber = pullRequestNumber(campaign);
    if (repository && prNumber !== null) {
      const pr = await readPullRequest(repository, prNumber);
      // Merged by an earlier attempt of this mechanism (its merge is on the
      // attempt) is a release to resume, not somebody else's merge.
      const mergedHere = latest !== null && latest.headSha === head && latest.mergeSha !== null;
      if (pr.ok && pr.body?.merged && !mergedHere) {
        notes.push(`${campaign.id}: pull request #${prNumber} was already merged, not by this mechanism`);
        continue;
      }
    }
    let changedFiles: string[] | null = null;
    let truncated = false;
    if (repository) {
      const comparison = await compareCommits(repository, campaign.baseSha, head);
      if (!comparison.ok || !comparison.body) {
        // A forge that did not answer is not a verdict about the change: say so
        // and ask again on the next pass rather than recording a refusal.
        notes.push(`${campaign.id}: the forge did not answer (${comparison.reason ?? 'no reason'})`);
        continue;
      }
      changedFiles = comparison.body.files;
      truncated = comparison.body.truncated;
    }
    // The instruction referee judges the release before the gate reads it (§128, release 02).
    const refVerdict = await refereeCampaign(campaign, view.changeRequest.objective, latestReview(view), 'factory_release');
    const decision = decideRelease({
      referee: refVerdict ? { verdict: refVerdict.verdict, firstDivergence: refVerdict.firstDivergence } : null,
      campaign,
      changeRequest: view.changeRequest,
      grant,
      latestReview: latestReview(view),
      openFindings: openFindings(view),
      releasableRepository: input.releasableRepository,
      repositorySlug: repository?.slug ?? null,
      changedFiles,
      changedFilesTruncated: truncated,
    });
    const opened = await openRun({
      campaignId: campaign.id,
      changeRequestId: campaign.changeRequestId,
      grantId: grant.id,
      headSha: head,
      attempt,
      state: decision.eligible ? 'GATING' : 'REFUSED',
      refusal: decision.reasons,
      workflowRunId: input.workflowRunId,
    });
    if (!opened.created || !opened.run) {
      notes.push(`${campaign.id}: another release attempt already holds this campaign`);
      continue;
    }
    await recordFactoryEvent({
      campaignId: campaign.id,
      kind: decision.eligible ? 'RELEASE_STARTED' : 'RELEASE_REFUSED',
      evidenceClass: 'DERIVED',
      detail: { runId: opened.run.id, headSha: head, attempt, reasons: decision.reasons },
    });
    if (!decision.eligible) {
      notes.push(`${campaign.id}: refused — ${decision.reasons.join(' ')}`);
      continue;
    }
    const action = await actionFor(opened.run, 'RELEASE');
    if (action) return { action, notes };
  }
  return { action: null, notes };
}

/**
 * Whether a release pass asked about one campaign should keep asking (FAC-5).
 *
 * `planRelease` answers `null` for two different facts — "this campaign has no
 * automatic-release grant" and "this campaign is not COMPLETE yet" — and the
 * workflow, triggered by the campaign's own pull request, polled through both
 * the same way: fifteen one-minute asks while holding the one release slot.
 * The second deserves the wait, because the pull request is opened a few
 * seconds before Brain records the campaign COMPLETE. The first does not: no
 * amount of waiting creates a grant, so the pass ends now with the reason, and
 * a grant given later is recognised by the next pass — the campaign's next
 * pull-request event, a Deploy ending, the schedule, or a dispatch. Nothing
 * here grants, widens or records anything.
 */
export interface ReleaseWait {
  wait: boolean;
  reason: string;
}

export async function releaseWaitFor(campaignId: string): Promise<ReleaseWait> {
  const campaign = await getCampaign(campaignId);
  if (!campaign) return { wait: false, reason: `No campaign ${campaignId} is recorded, so there is nothing to release.` };
  if (campaign.state === 'CANCELLED') return { wait: false, reason: `${campaign.id} was cancelled.` };
  const grant = await liveGrantFor(campaign.changeRequestId);
  if (!grant) {
    return {
      wait: false,
      reason:
        `${campaign.id} has no automatic-release grant, so it is not released without a person. ` +
        'Grant it on Build (or `npm run factory authorize-release`) and the next release pass — its next ' +
        'pull-request event, a Deploy ending, the schedule or a dispatch — picks it up; otherwise a person merges.',
    };
  }
  if (campaign.state !== 'COMPLETE') {
    return { wait: true, reason: `${campaign.id} is ${campaign.state}; its release starts once it is COMPLETE.` };
  }
  return { wait: false, reason: `${campaign.id} is COMPLETE and was considered by this pass; the notes above say why.` };
}

/**
 * Whether the merge may still happen, asked by the workflow immediately before
 * it asks the forge to merge.
 *
 * The plan decided eligibility when the attempt opened, and the gate between
 * that decision and the merge runs the whole Postgres suite — long enough for
 * the owner to withdraw the grant, or for the campaign to move to another head.
 * A withdrawal that could not stop a merge already in its gate would be a
 * decision recorded and ignored, so the facts that made the attempt eligible are
 * read again here, from rows, at the last moment they can still stop it.
 * Anything after the merge is finished rather than stopped: a merged change is
 * on the branch either way, and stopping half-way would leave branch and image
 * disagreeing.
 */
export async function mayMerge(runId: string): Promise<{ ok: boolean; reasons: string[] }> {
  const run = await getRun(runId);
  if (!run) return { ok: false, reasons: ['No such release attempt.'] };
  const reasons: string[] = [];
  if (run.state !== 'GATING') reasons.push(`The attempt is ${run.state}, not GATING.`);
  const grant = await liveGrantFor(run.changeRequestId);
  if (!grant || grant.id !== run.grantId) {
    reasons.push('The owner withdrew automatic release for this objective before it was merged.');
  }
  const view = await loadCampaignView(run.campaignId);
  if (!view) {
    reasons.push('The campaign can no longer be read.');
  } else {
    if (view.campaign.state !== 'COMPLETE') reasons.push(`The campaign is ${view.campaign.state}, not COMPLETE.`);
    if (view.campaign.integrationSha !== run.headSha) {
      reasons.push('The campaign moved to another head after this attempt was gated.');
    }
    if (view.changeRequest.state !== 'APPROVED') reasons.push(`The objective is ${view.changeRequest.state}.`);
    if (view.changeRequest.riskClass !== 'LOW') reasons.push(`The objective is risk class ${view.changeRequest.riskClass}.`);
  }
  // The referee's verdict is a fact that made the attempt eligible too: a REJECTED recorded while the gate ran (or a
  // verdict that is gone) stops the merge like a withdrawn grant does (§128, release 03).
  const { latestRefereeVerdict, refereeRef } = await import('../../intent/gate.ts');
  const verdict = await latestRefereeVerdict(refereeRef.campaign(run.campaignId));
  if (verdict?.verdict !== 'ACCEPTED') {
    const first = (verdict?.firstDivergence ?? null) as { code?: string; detail?: string } | null;
    reasons.push(verdict ? `The instruction referee REJECTED this campaign after it was gated: ${first?.code ?? verdict.verdict} — ${first?.detail ?? 'no detail'}` : 'The instruction referee has no verdict on this campaign; it is not merged unjudged.');
  }
  return { ok: reasons.length === 0, reasons };
}

/** Which state each move may come from. */
const FROM: Record<ReleaseRunState, readonly ReleaseRunState[]> = {
  REFUSED: [],
  GATING: [],
  MERGED: ['GATING'],
  // DEPLOYING may restamp DEPLOYING: a Deploy evicted before it started is
  // replaced by the one that carries the merge, and the attempt records which.
  DEPLOYING: ['MERGED', 'DEPLOYING'],
  // FAILED → VERIFYING only through reverifyUnansweredRelease: a verification
  // nothing answered, whose revert never landed, is asked again rather than
  // left for a person (invariant 26).
  VERIFYING: ['DEPLOYING', 'FAILED'],
  LIVE: ['VERIFYING'],
  // FAILED may restamp FAILED: a rollback whose revert could not land records
  // what a person must do on the attempt that already failed.
  FAILED: [...RELEASE_IN_FLIGHT, 'FAILED'],
  ROLLED_BACK: ['FAILED'],
};

export interface AdvanceRequest {
  runId: string;
  to: ReleaseRunState;
  mergeSha?: string | null;
  deployRunId?: string | null;
  failureStage?: ReleaseFailureStage | null;
  failureDetail?: string | null;
  verification?: Record<string, unknown>;
  /** Only `reverifyUnansweredRelease` sets this: the one way a FAILED run returns to VERIFYING. */
  reverify?: boolean;
}

export async function advanceRelease(request: AdvanceRequest): Promise<{ moved: boolean; run: ReleaseRun | null }> {
  const from = request.to === 'VERIFYING' && !request.reverify ? FROM.VERIFYING.filter((state) => state !== 'FAILED') : FROM[request.to];
  if (from.length === 0) throw new Error(`Nothing moves a release run to ${request.to}.`);
  if (request.to === 'FAILED' && !request.failureStage) throw new Error('A failure needs a stage.');
  const moved = await advanceRun(request.runId, {
    from,
    to: request.to,
    mergeSha: request.mergeSha,
    deployRunId: request.deployRunId,
    failureStage: request.failureStage,
    failureDetail: request.failureDetail,
    verification: request.verification,
  });
  const run = await getRun(request.runId);
  if (moved && run) {
    await recordFactoryEvent({
      campaignId: run.campaignId,
      kind: `RELEASE_${request.to}`,
      evidenceClass: 'MEASURED',
      detail: {
        runId: run.id,
        mergeSha: run.mergeSha,
        deployRunId: run.deployRunId,
        failureStage: run.failureStage,
        failureDetail: run.failureDetail,
      },
    });
    /*
     * A release run that reached an end is the objective's end, and the one
     * finished record is written here rather than on the next sweep, so a
     * session waiting on `factory wait` hears LIVE (or the failure) the moment
     * it is true. Best effort: the sweep in the remote loop writes it anyway.
     */
    if (['LIVE', 'FAILED', 'ROLLED_BACK', 'REFUSED'].includes(request.to)) {
      try {
        const { getCampaign } = await import('../../../repos/factory.ts');
        const { noteObjectiveOutcome } = await import('../delivery.ts');
        const campaign = await getCampaign(run.campaignId);
        if (campaign) await noteObjectiveOutcome(campaign);
      } catch (error) {
        console.warn('[factory-release] the finished record was not written now:', (error as Error).message);
      }
    }
  }
  return { moved, run };
}

export { getChangeRequest };
