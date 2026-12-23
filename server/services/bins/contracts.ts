/**
 * What it takes for a bin to be finished, decided by Brain.
 *
 * The rule this module exists to enforce is one sentence: **a worker's
 * statement that it is done is not evidence that it is done.** So
 * `brain_bin_complete` does not complete anything. It asks for an evaluation,
 * and the evaluation reads durable records — rows and stored bytes — and
 * returns a verdict the worker had no hand in.
 *
 * Three properties every contract must have, and which the tests check by
 * inversion rather than by reading:
 *
 *   - **Deterministic.** The same rows give the same verdict, always. Nothing
 *     here consults a clock, a random source, or a model.
 *   - **Replayable.** Evaluating twice changes nothing and answers the same.
 *     A verdict that could only be obtained once is not auditable.
 *   - **Sourced.** Every reason names the record that was missing or wrong, so
 *     a refusal tells the worker what to do next instead of just saying no.
 *
 * Contracts are versioned because missions outlive code. A bin records which
 * contract and which revision judged it, so a bin completed in March can still
 * be explained in September after the contract has moved on.
 */
import { createHash } from 'node:crypto';
import type { Bin, BinManifest, BinUnitSpec } from '../../domain/types.ts';
import { getBin, listBinUnitResults } from '../../repos/bins.ts';
import { getOrchestration } from '../../repos/research.ts';
import { listWorkItemsForBin, listWorkItemsForOrchestration } from '../../repos/workQueue.ts';
import { getDocument } from '../../repos/documents.ts';
import { listAuditsByRun } from '../../repos/audits.ts';
import { readObject, storageKeyOf } from '../storage.ts';

/** What an evaluation concluded, and why. */
export interface ContractVerdict {
  /** True only when the bin may become COMPLETE. */
  satisfied: boolean;
  /**
   * When not satisfied: whether more work could still satisfy it.
   *
   * `RETRY` means the worker should keep going. `HUMAN` means no amount of
   * further work by this worker can resolve it, and the governing invariant
   * requires exactly one precise decision to be named.
   */
  disposition: 'SATISFIED' | 'RETRY' | 'HUMAN';
  /** Every reason, each naming the record that was missing or wrong. */
  reasons: string[];
  /** What the evaluation actually read, for the report and for replay. */
  observed: Record<string, unknown>;
}

function satisfied(observed: Record<string, unknown>): ContractVerdict {
  return { satisfied: true, disposition: 'SATISFIED', reasons: [], observed };
}

function refuse(
  disposition: 'RETRY' | 'HUMAN',
  reasons: string[],
  observed: Record<string, unknown>,
): ContractVerdict {
  return { satisfied: false, disposition, reasons, observed };
}

export function hashUnitValue(value: string): string {
  return createHash('sha256').update(value.trim()).digest('hex');
}

/* ------------------------------------------------------------------------- */
/* The deterministic transforms a generic bin may declare                     */
/* ------------------------------------------------------------------------- */

/**
 * The named pure functions Brain can run itself.
 *
 * This is what makes `DETERMINISTIC_UNITS_V1` a check rather than an echo. The
 * manifest declares an input and a transform; the worker submits an answer;
 * Brain recomputes the answer from the input and compares. A worker that simply
 * returns what it was given fails, which is exactly the property a test bin
 * needs if it is going to prove anything about completion validation.
 *
 * Small and closed on purpose. A transform registry that could run arbitrary
 * expressions would be a work type meaning "run this", which §19 forbids.
 */
export const UNIT_TRANSFORMS: Record<string, (input: string) => string> = {
  /** The sha-256 of the input, lowercase hex. Cheap, and impossible to guess. */
  sha256: (input) => createHash('sha256').update(input).digest('hex'),
  /** The input reversed. Trivial, and still not the input. */
  reverse: (input) => [...input].reverse().join(''),
  /** How many words the input has, as a decimal string. */
  word_count: (input) => String(input.trim().split(/\s+/).filter(Boolean).length),
  /** The input upper-cased. */
  upper: (input) => input.toUpperCase(),
};

export function isKnownTransform(name: string): boolean {
  return Object.hasOwn(UNIT_TRANSFORMS, name);
}

/* ------------------------------------------------------------------------- */
/* DETERMINISTIC_UNITS_V1                                                     */
/* ------------------------------------------------------------------------- */

/**
 * Every declared unit has a stored result, and Brain's own recomputation agrees.
 *
 * Two refusals are worth telling apart and are told apart here: a unit with no
 * result at all is work still to do (`RETRY`), and a unit whose stored answer
 * is wrong is a worker producing bad output (`RETRY` too, because the correct
 * value can still be submitted — but it is counted separately and the reason
 * says which).
 */
async function evaluateDeterministicUnits(bin: Bin): Promise<ContractVerdict> {
  const units: BinUnitSpec[] = bin.manifest.units ?? [];
  const results = await listBinUnitResults(bin.id);
  const byKey = new Map(results.map((row) => [row.unitKey, row]));

  const missing: string[] = [];
  const wrong: string[] = [];
  const unknownTransform: string[] = [];

  for (const unit of units) {
    const stored = byKey.get(unit.key);
    if (!stored) {
      missing.push(unit.key);
      continue;
    }
    const transform = UNIT_TRANSFORMS[unit.transform];
    if (!transform) {
      // The manifest named something Brain cannot compute, so Brain cannot
      // check it. That is a fault in the bin rather than in the worker, and no
      // amount of further work resolves it.
      unknownTransform.push(`${unit.key} (${unit.transform})`);
      continue;
    }
    if (transform(unit.input).trim() !== stored.value.trim()) wrong.push(unit.key);
  }

  // Distinct content is checked because a bin whose every unit stores the same
  // string is a worker answering by rote. With real transforms over distinct
  // inputs the values differ, so a collision is a signal rather than a rule.
  const distinct = new Set(results.map((row) => row.contentHash)).size;

  const observed = {
    unitsDeclared: units.length,
    resultsStored: results.length,
    distinctValues: distinct,
    missing,
    wrong,
    unknownTransform,
  };

  if (unknownTransform.length > 0) {
    return refuse(
      'HUMAN',
      [
        `The manifest names ${unknownTransform.length} transform(s) Brain cannot compute, so it ` +
          `cannot check the answer: ${unknownTransform.join(', ')}. The bin was authored wrong; ` +
          'no further work by a worker can satisfy it.',
      ],
      observed,
    );
  }
  if (units.length === 0) {
    return refuse(
      'HUMAN',
      ['The manifest declares no units, so there is nothing this contract could verify.'],
      observed,
    );
  }
  const reasons: string[] = [];
  if (missing.length > 0) {
    reasons.push(
      `${missing.length} declared unit(s) have no stored result: ${missing.join(', ')}.`,
    );
  }
  if (wrong.length > 0) {
    reasons.push(
      `${wrong.length} unit(s) stored a value that does not match Brain's own recomputation: ` +
        `${wrong.join(', ')}.`,
    );
  }
  if (reasons.length > 0) return refuse('RETRY', reasons, observed);
  return satisfied(observed);
}

/* ------------------------------------------------------------------------- */
/* RESEARCH_PACKET_V1                                                         */
/* ------------------------------------------------------------------------- */

/**
 * Step 9's controls, reused whole rather than restated.
 *
 * Everything this reads was already decided by the machinery that decided it:
 * the gate accepted the claims, the verification passes recorded their
 * verdicts, the synthesis check refused a report citing anything unaccepted,
 * the three audit roles ran in order and only the judge's structured output
 * reached `recordAudit`. This contract does not re-judge any of that. It
 * establishes that the packet actually reached its own terminal state and that
 * the artifact it claims to have filed exists and has bytes.
 *
 * That last clause is not paranoia. Step 9 spent three deploys on a report that
 * said every document in the project was missing, and the difference between
 * "the row says COMPLETE" and "the bytes are in the store" is exactly the
 * difference §9 draws between a document existing and having been read.
 */
/**
 * The packet states in which a report has actually been filed.
 *
 * `COMPLETE` alone was wrong, and it was wrong in the exact way Step 10's own
 * plan predicted: "a bin that drains but cannot terminalize because a contract
 * is stricter than the work path can satisfy". `COMPLETE_WITH_GAPS` is a
 * terminal state of the packet runner — the judge asked for more, the run had
 * nothing left to attempt, a person had authorized the packet to declare that,
 * and the report was filed and audited anyway. Every other clause below still
 * applies to it unchanged: the document must exist, it must have bytes, an
 * audit must have judged it, and no work item may still be open.
 *
 * Refusing it would mean an honestly short packet could never finish its bin,
 * so an unattended fleet would bounce a worker off that bin on every
 * activation, forever, for a packet that is already over. The contract's job is
 * to establish that the packet reached its own terminal state and filed
 * something readable — not to re-judge the verdict, which §8 gives to the
 * judge and this module must not take back.
 *
 * `FAILED`, `CANCELLED` and `NEEDS_HUMAN` are deliberately absent: none of them
 * files a report, so none of them may complete a bin.
 */
const PACKET_FILED: ReadonlySet<string> = new Set(['COMPLETE', 'COMPLETE_WITH_GAPS']);
const PACKET_TERMINAL: ReadonlySet<string> = new Set([
  'COMPLETE',
  'COMPLETE_WITH_GAPS',
  'FAILED',
  'CANCELLED',
  'NEEDS_HUMAN',
]);

/**
 * Whether `RESEARCH_PACKET_V1` answers HUMAN for a packet in this status,
 * whatever else its rows say.
 *
 * The evaluator's HUMAN disposition is a function of the packet's status alone:
 * waiting for approval, or terminal without having filed. Exported so a caller
 * that only needs that answer — `reopenParkedBin`, asked about every parked bin
 * on every reconcile tick — can have it from one row instead of the work items,
 * the document bytes and the project's whole audit trail. One rule, read by
 * both, so the two cannot come to disagree.
 */
export function researchPacketParks(status: string): boolean {
  return status === 'AWAITING_APPROVAL' || (PACKET_TERMINAL.has(status) && !PACKET_FILED.has(status));
}

const AWAITING_APPROVAL_REASON =
  'The packet is planned and waiting for a person to approve it. Nothing is spent until ' +
  'somebody reads the plan and approves it, so this bin is not work a worker can finish.';

function notFilingReason(status: string): string {
  return (
    `The packet is ${status}, which is not a state it files a report in. A bin is ` +
    'terminal when its packet is, and the packet runner decides that from its own fragments, ' +
    'verdicts and audits.'
  );
}

/** The contract's own sentence for why a packet in this status parks its bin, or null when it does not. */
export function researchPacketParkReason(status: string): string | null {
  if (!researchPacketParks(status)) return null;
  return status === 'AWAITING_APPROVAL' ? AWAITING_APPROVAL_REASON : notFilingReason(status);
}

async function evaluateResearchPacket(bin: Bin): Promise<ContractVerdict> {
  const orchestrationId = bin.orchestrationId;
  if (!orchestrationId) {
    return refuse(
      'HUMAN',
      ['This bin declares RESEARCH_PACKET_V1 but links to no orchestration, so there is no packet to judge.'],
      {},
    );
  }
  const orchestration = await getOrchestration(orchestrationId);
  if (!orchestration) {
    return refuse('HUMAN', [`Orchestration ${orchestrationId} does not exist.`], { orchestrationId });
  }

  const items = await listWorkItemsForOrchestration(orchestrationId);
  const open = items.filter((item) => item.state === 'QUEUED' || item.state === 'LEASED');

  const observed: Record<string, unknown> = {
    orchestrationId,
    orchestrationStatus: orchestration.status,
    workItems: items.length,
    openWorkItems: open.length,
    documentId: orchestration.documentId,
  };

  const reasons: string[] = [];

  // Waiting for a person is not something a worker can retry its way out of.
  //
  // §16 stops a browser-initiated run after planning so somebody can read the
  // plan before anything is spent. For the bin that means the honest verdict is
  // HUMAN, not RETRY: no amount of worker effort advances an unapproved packet,
  // and a bin left RETRYing would bounce a worker off it on every activation,
  // spending the routine's fire budget to be told the same thing again.
  //
  // Refused this way the bin goes NEEDS_HUMAN, which is exactly what it is, and
  // stops being dispatchable — so the fleet is quiet while the plan waits. When
  // the plan is approved the bin is made ready again and the ordinary path
  // takes it from there.
  if (orchestration.status === 'AWAITING_APPROVAL') {
    return refuse('HUMAN', [AWAITING_APPROVAL_REASON], observed);
  }

  if (!PACKET_FILED.has(orchestration.status)) {
    reasons.push(notFilingReason(orchestration.status));
  }
  if (open.length > 0) {
    reasons.push(
      `${open.length} work item(s) in this packet are still queued or leased, so the packet is ` +
        'not finished whatever its status column says.',
    );
  }

  // The artifact, resolved the way every reader in the app resolves it, and
  // read rather than assumed.
  if (!orchestration.documentId) {
    reasons.push('The packet filed no document, so there is no artifact to point at.');
  } else {
    const document = await getDocument(orchestration.documentId);
    if (!document) {
      reasons.push(`The packet names document ${orchestration.documentId}, which does not exist.`);
    } else {
      observed['documentName'] = document.canonicalName;
      // Resolved the way every reader in the app resolves it, rather than by
      // reading the column: a row written before the storage abstraction still
      // resolves through the filesystem path, and a reporter that reads the
      // column calls a document missing that the Brain can serve perfectly well.
      const key = storageKeyOf(document);
      try {
        const bytes = key ? await readObject(key) : null;
        observed['documentBytes'] = bytes?.length ?? 0;
        if (!bytes || bytes.length === 0) {
          reasons.push(
            `The filed document ${document.id} has no bytes in the configured store. A row that ` +
              'says COMPLETE over an artifact nobody can read is the one thing this check exists for.',
          );
        }
      } catch (error) {
        observed['documentBytes'] = null;
        reasons.push(
          `The filed document ${document.id} could not be read from the store: ` +
            `${error instanceof Error ? error.message : String(error)}.`,
        );
      }
    }
  }

  // The audit trail: the packet's own run, read narrowly. Same rows the
  // console's `listAuditsByProject` filtered to this run would give.
  const audits = await listAuditsByRun(bin.projectId, orchestration.runId);
  observed['audits'] = audits.length;
  if (audits.length === 0) {
    reasons.push('No audit was recorded for this packet, so nothing judged the report.');
  }

  if (reasons.length > 0) {
    // A packet that is still running is work in progress; one that has gone
    // terminal without filing cannot be fixed by this worker.
    return refuse(researchPacketParks(orchestration.status) ? 'HUMAN' : 'RETRY', reasons, observed);
  }
  return satisfied(observed);
}

/* ------------------------------------------------------------------------- */
/* The registry                                                               */
/* ------------------------------------------------------------------------- */

type Evaluator = (bin: Bin) => Promise<ContractVerdict>;

/* ------------------------------------------------------------------------- */
/* SURFACE_PROBE_V1                                                           */
/* ------------------------------------------------------------------------- */

/**
 * What a worker may report about one host, and nothing else.
 *
 * Step 10's real research packet failed because the worker's execution surface
 * could not reach the sources. "Blocked" was the only word available for that,
 * and it is four different facts wearing one label:
 *
 *   HOST_NOT_ALLOWED    the worker's own environment refused the host outright
 *   ORIGIN_REJECTED     the host answered, and refused this client
 *   ROBOTS_RESTRICTED   the host's robots policy excludes automated retrieval
 *   OTHER_FAILURE       something else — DNS, TLS, a timeout, a 5xx
 *   RETRIEVED           the document came back
 *
 * They lead to different actions. The first says the surface is still closed
 * and nothing downstream should be attempted. The middle three say the surface
 * is open and *this* publisher will not serve a robot, so an equally
 * authorized publisher of the same primary law should be used instead. Only
 * the last says research can proceed against that host. Collapsing them is how
 * a fixable configuration and an unfixable source get the same shrug.
 */
export const SURFACE_PROBE_OUTCOMES = [
  'RETRIEVED',
  'HOST_NOT_ALLOWED',
  'ORIGIN_REJECTED',
  'ROBOTS_RESTRICTED',
  'OTHER_FAILURE',
] as const;

export type SurfaceProbeOutcome = (typeof SURFACE_PROBE_OUTCOMES)[number];

export interface SurfaceProbeReading {
  unitKey: string;
  host: string;
  outcome: SurfaceProbeOutcome;
  detail: string;
  recordedAt: string;
  submittedBy: string | null;
}

/**
 * The first token of a stored unit value, if it is one of the five.
 *
 * A value that does not begin with a known outcome is not a probe reading, and
 * is reported as unrecognised rather than guessed at. The rest of the line is
 * free text: the URL, the status code, the byte count, whatever the worker saw.
 */
export function parseProbeOutcome(value: string): SurfaceProbeOutcome | null {
  const first = value.trim().split(/\s+/, 1)[0]?.toUpperCase() ?? '';
  return (SURFACE_PROBE_OUTCOMES as readonly string[]).includes(first)
    ? (first as SurfaceProbeOutcome)
    : null;
}

/**
 * Every declared host has a reading, and every reading is one of the five.
 *
 * **Brain does not judge whether the probe succeeded, and must not.** Whether a
 * government website serves a robot today is not something this platform can
 * establish by asserting it; the only honest thing a contract can require is
 * that a worker actually looked at every host it was asked about and recorded
 * what it saw, in a vocabulary that cannot be fudged into meaning something
 * else later. A probe bin in which every host came back HOST_NOT_ALLOWED is a
 * *satisfied* bin carrying bad news, and reporting bad news is the job.
 *
 * What consumes the readings is `readSurfaceProbe`, and what decides anything
 * on the strength of them is the operator action that cites the bin.
 */
async function evaluateSurfaceProbe(bin: Bin): Promise<ContractVerdict> {
  const units: BinUnitSpec[] = bin.manifest.units ?? [];
  const results = await listBinUnitResults(bin.id);
  const byKey = new Map(results.map((row) => [row.unitKey, row]));

  const missing: string[] = [];
  const unrecognised: string[] = [];
  const outcomes: Record<string, string> = {};

  for (const unit of units) {
    const stored = byKey.get(unit.key);
    if (!stored) {
      missing.push(unit.key);
      continue;
    }
    const outcome = parseProbeOutcome(stored.value);
    if (!outcome) {
      unrecognised.push(unit.key);
      continue;
    }
    outcomes[unit.key] = outcome;
  }

  const observed = {
    hostsDeclared: units.length,
    readingsStored: results.length,
    missing,
    unrecognised,
    outcomes,
    vocabulary: [...SURFACE_PROBE_OUTCOMES],
  };

  if (units.length === 0) {
    return refuse(
      'HUMAN',
      ['The manifest declares no hosts to probe, so there is nothing this contract could verify.'],
      observed,
    );
  }
  const reasons: string[] = [];
  if (missing.length > 0) {
    reasons.push(`${missing.length} declared host(s) have no reading: ${missing.join(', ')}.`);
  }
  if (unrecognised.length > 0) {
    reasons.push(
      `${unrecognised.length} reading(s) do not begin with one of ` +
        `${SURFACE_PROBE_OUTCOMES.join(', ')}: ${unrecognised.join(', ')}. A probe result that ` +
        'cannot be read as one of those is not a result.',
    );
  }
  if (reasons.length > 0) return refuse('RETRY', reasons, observed);
  return satisfied(observed);
}

/**
 * The readings a probe bin holds, for whoever has to act on them.
 *
 * Returns them whatever the bin's state: a half-finished probe still tells you
 * something, and a caller that needs the bin to be COMPLETE can check that
 * itself rather than being handed nothing.
 */
export async function readSurfaceProbe(bin: Bin): Promise<SurfaceProbeReading[]> {
  const units: BinUnitSpec[] = bin.manifest.units ?? [];
  const byKey = new Map((await listBinUnitResults(bin.id)).map((row) => [row.unitKey, row]));
  const readings: SurfaceProbeReading[] = [];
  for (const unit of units) {
    const stored = byKey.get(unit.key);
    if (!stored) continue;
    const outcome = parseProbeOutcome(stored.value);
    if (!outcome) continue;
    readings.push({
      unitKey: unit.key,
      host: unit.input,
      outcome,
      detail: stored.value.trim().slice(outcome.length).trim(),
      recordedAt: stored.createdAt,
      submittedBy: stored.submittedBy,
    });
  }
  return readings;
}


/* ------------------------------------------------------------------------- */
/* FACTORY_PLAN_V1 and FACTORY_UNITS_V1                                       */
/* ------------------------------------------------------------------------- */

/** Shorter than this, a blocker names nothing a person could act on. */
const MIN_PLAN_BLOCKER_CHARS = 24;
/** Each half of a blocker is quoted into a bounded reason; the stored row keeps it whole. */
const MAX_PLAN_BLOCKER_QUOTE = 700;

/**
 * Said in the manifest a planner is served and in every no-plan refusal. Without it a planner that found the objective
 * unplannable had only `brain_bin_release`, and the bin was handed out again until
 * its attempts ran out on "No plan was submitted" (production, 2026-12: 10 of 24
 * plan bins in seven days).
 */
const PLAN_BLOCKED_SHAPE =
  'If no plan can be made, do not leave without answering: submit ' +
  '{"units":[],"blocked":{"reason":"what stops a plan, and what you checked","needs":"the one ' +
  'change that would make it plannable"}} under the same key.';

/**
 * The manifest as the holder is shown it: a plan bin's `plan` unit also says that a
 * blocked answer exists. The refusals reach only a worker that asks for completion,
 * and one that finds the objective unplannable and releases directly never does.
 *
 * Added when the manifest is served rather than when it is written, so bins already
 * queued say it too and the shape stays beside the evaluator that reads it.
 */
export function manifestForHolder(bin: Pick<Bin, 'completionContract' | 'manifest'>): BinManifest {
  if (bin.completionContract !== 'FACTORY_PLAN_V1') return bin.manifest;
  return {
    ...bin.manifest,
    units: (bin.manifest.units ?? []).map((unit) =>
      unit.key === 'plan'
        ? {
            ...unit,
            establishes:
              `${unit.establishes}\n\n${PLAN_BLOCKED_SHAPE} Then call brain_bin_complete, which records the ` +
              'blocker for a person to decide. This is for an objective you read the repository for and found ' +
              'unplannable; if only your own session cannot continue, release the bin with the reason.',
          }
        : unit,
    ),
  };
}

/** The planner's blocker, or null when the proposal is a plan (or claims to be one). */
function planBlockerOf(proposal: unknown): { reason: string; needs: string } | null {
  if (!proposal || typeof proposal !== 'object' || Array.isArray(proposal)) return null;
  const { units, blocked } = proposal as { units?: unknown; blocked?: unknown };
  if (blocked === undefined || blocked === null) return null;
  // Units and a blocker together is a plan, and `validatePlan` judges it.
  if (units !== undefined && !(Array.isArray(units) && units.length === 0)) return null;
  const body = (typeof blocked === 'object' ? blocked : {}) as Record<string, unknown>;
  const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
  return { reason: text(body['reason']), needs: text(body['needs']) };
}

/** The halves of a blocker that say too little to act on; empty when it is usable. */
function thinHalves(blocker: { reason: string; needs: string }): ('reason' | 'needs')[] {
  return (['reason', 'needs'] as const).filter((key) => blocker[key].length < MIN_PLAN_BLOCKER_CHARS);
}

function quotePlanBlocker(blocker: { reason: string; needs: string }): string {
  return (
    `${blocker.reason.slice(0, MAX_PLAN_BLOCKER_QUOTE)} ` +
    `Needs: ${blocker.needs.slice(0, MAX_PLAN_BLOCKER_QUOTE)}`
  );
}

/**
 * The blocker a parked plan bin is waiting on, and whether the contract has been
 * amended since it was reported. Null when the last holder left none.
 *
 * Asked of a parked bin, where `evaluateFactoryPlan` cannot answer: it says HUMAN
 * only to the holder. Finishing or releasing advances the generation by one, so
 * the last holder's row is the one exactly one behind.
 */
export async function parkedPlanBlocker(
  bin: Pick<Bin, 'id' | 'state' | 'leaseGeneration' | 'completionContract'>,
): Promise<{ quoted: string; amendedSince: boolean } | null> {
  if (bin.completionContract !== 'FACTORY_PLAN_V1' || bin.state !== 'NEEDS_HUMAN') return null;
  const stored = (await listBinUnitResults(bin.id)).find((row) => row.unitKey === 'plan');
  if (!stored || stored.leaseGeneration !== bin.leaseGeneration - 1) return null;
  let proposal: unknown;
  try {
    proposal = JSON.parse(stored.value);
  } catch {
    return null;
  }
  const blocker = planBlockerOf(proposal);
  if (!blocker || thinHalves(blocker).length > 0) return null;

  const { getCampaign, listAmendments } = await import('../../repos/factory.ts');
  // The callers hold a head, which does not carry the campaign.
  const campaignId = (await getBin(bin.id))?.factoryCampaignId;
  const campaign = campaignId ? await getCampaign(campaignId) : null;
  const amendments = campaign ? await listAmendments(campaign.changeRequestId) : [];
  return {
    quoted: quotePlanBlocker(blocker),
    amendedSince: amendments.some((one) => one.createdAt >= stored.createdAt),
  };
}

/**
 * A proposed decomposition, judged by the validator that will have to install it.
 *
 * The structural check alone would be almost worthless here: a plan is refused for
 * an unknown field, an invented verification command, a path outside the approved
 * scope, a dependency cycle or a mandatory condition no unit serves, and a worker
 * told only "that was not an object" would have to guess which. So the evaluator
 * runs `validatePlan` — the same function that installs it — and hands the
 * worker its reasons verbatim.
 *
 * `RETRY` rather than `HUMAN` for every refusal: a plan is a proposal, and a
 * worker that read the repository can propose a better one. Two things are a
 * decision for a person: a campaign whose contract has vanished, and a planner that
 * read the repository and named what stops any plan (`planBlockerOf`).
 */
async function evaluateFactoryPlan(bin: Bin): Promise<ContractVerdict> {
  const { validatePlan } = await import('../factory/planner.ts');
  const { getCampaign, getChangeRequest } = await import('../../repos/factory.ts');

  const campaignId = bin.factoryCampaignId;
  if (!campaignId) {
    return refuse('HUMAN', ['This plan bin names no campaign, so there is nothing to plan for.'], {});
  }
  const campaign = await getCampaign(campaignId);
  const changeRequest = campaign ? await getChangeRequest(campaign.changeRequestId) : null;
  if (!campaign || !changeRequest) {
    return refuse(
      'HUMAN',
      ['The campaign or its approved contract could not be read, so a plan cannot be judged.'],
      { campaignId },
    );
  }

  // Absent and unparseable are different faults with different remedies.
  const stored = (await listBinUnitResults(bin.id)).find((row) => row.unitKey === 'plan');
  if (!stored) {
    return refuse(
      'RETRY',
      [
        'No plan was submitted under unit key `plan`. Submit the decomposition with ' +
          `brain_bin_submit_unit and Brain will tell you whether it is installable. ${PLAN_BLOCKED_SHAPE}`,
      ],
      { campaignId, planSubmitted: false },
    );
  }
  let proposal: unknown;
  try {
    proposal = JSON.parse(stored.value);
  } catch (error) {
    return refuse(
      'RETRY',
      [
        'The value submitted under unit key `plan` is not valid JSON ' +
          `(${error instanceof Error ? error.message : String(error)}). Submit the JSON object alone. ` +
          PLAN_BLOCKED_SHAPE,
      ],
      { campaignId, planSubmitted: true },
    );
  }

  const blocker = planBlockerOf(proposal);
  if (blocker) {
    const thin = thinHalves(blocker);
    if (thin.length > 0) {
      return refuse(
        'RETRY',
        thin.map(
          (key) =>
            `The blocked answer's \`${key}\` is missing or says too little to act on ` +
            `(at least ${MIN_PLAN_BLOCKER_CHARS} characters).`,
        ),
        { campaignId, planBlocked: false },
      );
    }
    const quoted = quotePlanBlocker(blocker);
    /*
     * Only the holder that said it may park the bin with it. The row outlives the
     * lease, so a blocker somebody has since answered would otherwise park the
     * reopened bin again before its next worker had looked.
     */
    if (bin.state === 'LEASED' && stored.leaseGeneration === bin.leaseGeneration) {
      return refuse('HUMAN', [`The planner reports that no plan can be made: ${quoted}`], {
        campaignId,
        planBlocked: true,
      });
    }
    return refuse(
      'RETRY',
      [
        `No plan was submitted in this assignment; an earlier planner reported: ${quoted} Check whether ` +
          'that still holds. If it does not, submit the plan. If it does, submit the blocked answer again ' +
          'with what you checked.',
      ],
      { campaignId, planBlocked: false, earlierBlocker: true },
    );
  }

  const validation = validatePlan(proposal, changeRequest);
  /*
   * A plan that leaves a mandatory acceptance condition to nobody is refused here
   * as it is on the local plane (`architect.ts`). The comment above always said
   * so and the code only reported it: `uncoveredConditions` rode along in the
   * verdict's detail while the plan installed with the gap, which is a campaign
   * silently smaller than its contract — and, under a program, a requirement
   * dropped between the program's plan and the campaign's (§96).
   */
  const uncovered = validation.uncoveredConditions.map(
    (id) => `No unit serves mandatory acceptance condition ${id}; every mandatory condition must be served by some unit.`,
  );
  if (!validation.ok || uncovered.length > 0) {
    return refuse('RETRY', [...validation.errors, ...uncovered], {
      campaignId,
      unitsProposed: validation.units.length,
      uncoveredConditions: validation.uncoveredConditions,
    });
  }
  return satisfied({
    campaignId,
    unitsProposed: validation.units.length,
    warnings: validation.warnings,
  });
}

/**
 * Software, judged by asking the repository rather than the worker.
 *
 * One contract serves both the implementation bins and the review bins, because
 * the thing being checked is the same in both: *is there a structurally valid
 * report for every unit this bin declared*. What differs is what a report is, and
 * that is decided by the bin's kind rather than by anything the worker says about
 * itself.
 *
 * For an implementation bin the check goes further than structure and asks the
 * forge whether the branch is really at the commit reported and whether the files
 * that moved are inside the paths the unit declared. That is the whole of how
 * §27's rule — a worker's summary is never evidence — survives Brain not having
 * the checkout. A forge that cannot be read is a refusal, never an assumption.
 *
 * `RETRY` throughout, with one exception: a report that is structurally wrong in a
 * way a worker can fix is a retry, and a bin whose campaign has gone is a person's
 * problem.
 */
async function evaluateFactoryUnits(bin: Bin): Promise<ContractVerdict> {
  const declared = (bin.manifest.units ?? []).map((unit) => unit.key);
  const observedBase = { kind: bin.kind, declared: declared.length };

  if (bin.kind === 'FACTORY_REVIEW') {
    const { readReviewReport } = await import('../factory/remote.ts');
    const review = await readReviewReport(bin.id);
    if (!review.ok) {
      return refuse('RETRY', review.errors, observedBase);
    }
    return satisfied({
      ...observedBase,
      verdict: review.value.verdict,
      findings: review.value.findings.length,
    });
  }

  const { readUnitReports, verifyUnitReport, remoteBranchFor, binBaseOf, declaredBranchFor } =
    await import('../factory/remote.ts');
  const { getCampaign, getChangeRequest, listUnits } = await import('../../repos/factory.ts');
  const { parseRemote } = await import('../factory/forge.ts');

  const campaignId = bin.factoryCampaignId;
  const campaign = campaignId ? await getCampaign(campaignId) : null;
  const changeRequest = campaign ? await getChangeRequest(campaign.changeRequestId) : null;
  if (!campaign || !changeRequest) {
    return refuse(
      'HUMAN',
      ['The campaign or its approved contract could not be read, so this work cannot be judged.'],
      observedBase,
    );
  }
  const repository = parseRemote(changeRequest.repository);
  if (!repository) {
    return refuse(
      'HUMAN',
      [
        `"${changeRequest.repository}" is not a repository this Brain can read, so nothing a ` +
          'worker pushes to it could be verified.',
      ],
      observedBase,
    );
  }

  const { reports, problems } = await readUnitReports(bin.id);
  const reasons = [...problems];
  const missing = declared.filter((key) => !reports.has(key));
  if (missing.length > 0) {
    reasons.push(
      `No result has been submitted for: ${missing.join(', ')}. Every unit this bin declared ` +
        'needs one, including a unit you are reporting as BLOCKED.',
    );
  }

  const units = await listUnits(campaign.id);
  const verifiedUnits: string[] = [];
  const blocked: string[] = [];
  for (const key of declared) {
    const report = reports.get(key);
    if (!report) continue;
    if (report.outcome === 'BLOCKED') {
      // A declared blockage is a legitimate outcome of a bin rather than a
      // failure of it: the unit keeps its reason and the campaign decides what
      // to do. It is not verified against the forge, because nothing was pushed.
      blocked.push(key);
      continue;
    }
    const unit = units.find((candidate) => candidate.unitKey === key);
    if (!unit) {
      reasons.push(`This bin declared unit "${key}", which the campaign no longer has.`);
      continue;
    }
    const verdict = await verifyUnitReport(
      repository,
      {
        // The branch this bin handed out, read back from it. Deriving the name
        // here would make the judgement depend on the unit's attempt counter,
        // which moves for reasons that have nothing to do with this report.
        branch: declaredBranchFor(bin, key) ?? remoteBranchFor(campaign, unit),
        // The base this bin was created against, not the campaign's head now: a
        // round that has integrated since would make the range wrong and the
        // ownership question unanswerable.
        baseSha: binBaseOf(bin, campaign),
        ownedPaths: unit.ownedPaths,
      },
      report,
    );
    if (!verdict.ok) {
      reasons.push(...verdict.problems);
      continue;
    }
    verifiedUnits.push(key);
  }

  const observed = {
    ...observedBase,
    submitted: reports.size,
    verifiedByForge: verifiedUnits.length,
    blocked: blocked.length,
  };
  if (reasons.length > 0) return refuse('RETRY', reasons, observed);
  return satisfied(observed);
}


/**
 * An integration, judged by asking the repository whether it carries the work.
 *
 * The same shape as the unit contract and a different question. A unit is asked
 * whether it stayed inside its own paths; an integration is asked whether the
 * campaign's one branch now contains every unit branch it claims and touched
 * nothing outside the union of their paths. Both are answered by the forge,
 * because the alternative is taking a worker's word about a tree Brain does not
 * have.
 *
 * A BLOCKED integration **satisfies** the bin. That is deliberate and is the
 * remote shape of the local integrator rolling a failed merge back: the honest
 * outcome of a conflict or a red verification is that the branch did not move,
 * and a worker that reported it correctly did its job. What happens next is the
 * campaign's decision — the units are reopened with the reason — and making the
 * bin fail instead would spend its attempts on a correct report.
 */
async function evaluateFactoryIntegration(bin: Bin): Promise<ContractVerdict> {
  const { readIntegrationReport, verifyIntegrationReport, binBaseOf, integrationUnitsFor } = await import(
    '../factory/remote.ts'
  );
  const { getCampaign, getChangeRequest, listUnits } = await import('../../repos/factory.ts');
  const { parseRemote } = await import('../factory/forge.ts');

  const campaignId = bin.factoryCampaignId;
  const campaign = campaignId ? await getCampaign(campaignId) : null;
  const changeRequest = campaign ? await getChangeRequest(campaign.changeRequestId) : null;
  if (!campaign || !changeRequest) {
    return refuse(
      'HUMAN',
      ['The campaign or its approved contract could not be read, so an integration cannot be judged.'],
      { kind: bin.kind },
    );
  }
  const repository = parseRemote(changeRequest.repository);
  if (!repository) {
    return refuse(
      'HUMAN',
      [`"${changeRequest.repository}" is not a repository this Brain can read.`],
      { kind: bin.kind },
    );
  }

  const report = await readIntegrationReport(bin.id);
  if (!report.ok) return refuse('RETRY', report.errors, { kind: bin.kind });

  if (report.value.outcome === 'BLOCKED') {
    return satisfied({
      kind: bin.kind,
      outcome: 'BLOCKED',
      conflicts: report.value.conflicts.length,
      failedCommands: report.value.commands.filter((command) => command.exitCode !== 0).length,
    });
  }

  const units = await listUnits(campaign.id);
  const implemented = units
    .filter((unit) => unit.state === 'IMPLEMENTED' && unit.headSha !== null)
    .map((unit) => ({
      unitKey: unit.unitKey,
      headSha: unit.headSha as string,
      ownedPaths: unit.ownedPaths,
    }));

  const verdict = await verifyIntegrationReport(
    repository,
    {
      integrationBranch: campaign.integrationBranch,
      baseSha: binBaseOf(bin, campaign),
      units: integrationUnitsFor(bin, implemented),
    },
    report.value,
  );
  const observed = {
    kind: bin.kind,
    merged: report.value.merged.length,
    carried: verdict.carried.length,
    filesForgeReported: verdict.files.length,
  };
  if (!verdict.ok) return refuse('RETRY', verdict.problems, observed);
  return satisfied(observed);
}

/**
 * A delivery, judged by reading the pull request back.
 *
 * The one fact that matters is whether a person can now read this campaign's work
 * at a request whose head is the commit Brain integrated — so that is read from
 * the forge, and the worker's account of having done it contributes nothing but
 * the number to look up. A report that names a *different* request than the one
 * this campaign updates is refused: opening a second request beside the one
 * somebody is already reading is the failure this check exists for.
 */
async function evaluateFactoryDelivery(bin: Bin): Promise<ContractVerdict> {
  const { readDeliveryReport, verifyDelivery, pullRequestNumber } = await import(
    '../factory/remote.ts'
  );
  const { getCampaign, getChangeRequest } = await import('../../repos/factory.ts');
  const { parseRemote } = await import('../factory/forge.ts');

  const campaignId = bin.factoryCampaignId;
  const campaign = campaignId ? await getCampaign(campaignId) : null;
  const changeRequest = campaign ? await getChangeRequest(campaign.changeRequestId) : null;
  if (!campaign || !changeRequest) {
    return refuse(
      'HUMAN',
      ['The campaign or its approved contract could not be read, so a delivery cannot be judged.'],
      { kind: bin.kind },
    );
  }
  const repository = parseRemote(changeRequest.repository);
  if (!repository) {
    return refuse(
      'HUMAN',
      [`"${changeRequest.repository}" is not a repository this Brain can read.`],
      { kind: bin.kind },
    );
  }

  const report = await readDeliveryReport(bin.id);
  if (!report.ok) return refuse('RETRY', report.errors, { kind: bin.kind });
  if (report.value.outcome === 'BLOCKED') {
    // A delivery nobody could perform is a fact about the worker's surface — a
    // missing permission, a repository that refuses the push — and no number of
    // retries changes it. It is a person's to resolve, and the reason is recorded.
    return refuse('HUMAN', [report.value.blockedReason ?? 'The delivery was reported blocked.'], {
      kind: bin.kind,
      outcome: 'BLOCKED',
    });
  }

  const verdict = await verifyDelivery(
    repository,
    {
      headSha: campaign.integrationSha ?? campaign.baseSha,
      baseBranch: changeRequest.baseBranch,
      pullRequest: pullRequestNumber(campaign),
    },
    report.value,
  );
  const observed = { kind: bin.kind, pullRequest: verdict.number, action: report.value.action };
  if (!verdict.ok) return refuse('RETRY', verdict.problems, observed);
  return satisfied(observed);
}

/**
 * One independent review or verification on the app-session planning path, answered.
 *
 * The bin carries exactly one PLAN_REVIEW or PLAN_VERIFY queue item, and that item can only be completed once its
 * holder's review (or verification) is recorded against the exact revision (or research answer) it names — the
 * completion guard in `brain_complete_work`. So the bin is finished exactly when its item is: the verdict itself is
 * read by the planning adapter, never here.
 */
async function evaluatePlanReview(bin: Bin): Promise<ContractVerdict> {
  const items = await listWorkItemsForBin({ id: bin.id, orchestrationId: null });
  const open = items.filter((item) => item.state !== 'SUCCEEDED' && item.state !== 'CANCELLED');
  const observed = { items: items.length, open: open.length };
  if (items.length === 0) return refuse('HUMAN', ['The bin carries no review item, so there is nothing to review.'], observed);
  if (open.length) {
    return refuse('RETRY', [`The ${open.map((item) => item.workType).join(', ')} item is not complete: claim it with brain_bin_next_item, record brain_planning_review (or brain_planning_verify_research), then brain_complete_work.`], observed);
  }
  return satisfied(observed);
}

const EVALUATORS: Record<string, Evaluator> = {
  DETERMINISTIC_UNITS_V1: evaluateDeterministicUnits,
  BLUEPRINT_EXTRACTION_V1: evaluateBlueprintExtraction,
  BLUEPRINT_AUDIT_V1: evaluateBlueprintAudit,
  RESEARCH_PACKET_V1: evaluateResearchPacket,
  SURFACE_PROBE_V1: evaluateSurfaceProbe,
  PLAN_REVIEW_V1: evaluatePlanReview,
  RUSSELL_TURN_V1: evaluateRussellTurn,
  RUSSELL_LENS_V1: evaluateRussellLens,
  FACTORY_PLAN_V1: evaluateFactoryPlan,
  FACTORY_UNITS_V1: evaluateFactoryUnits,
  FACTORY_INTEGRATION_V1: evaluateFactoryIntegration,
  FACTORY_DELIVERY_V1: evaluateFactoryDelivery,
  DESIGN_REVIEW_V1: evaluateDesignReview,
  DESIGN_RENDER_V1: evaluateDesignRender,
  FACTORY_DELIVERY_PROBE_V1: async (bin) =>
    (await import('../dispatch/deliveryProof.ts')).evaluateDeliveryProbe(bin),
};

/**
 * One design review, answered.
 *
 * Shallow, for `evaluateRussellLens`' reason and with the same consequence: this
 * decides only whether the *bin* may finish, and every judgement about whether a
 * finding survives happens in `services/design/judge.ts` after the lease is
 * gone. Validating the findings here would charge an attempt against a worker
 * whose review was fine and whose third finding named a field this contract does
 * not define.
 *
 * A `CLEAN` verdict with an empty `findings` array is a **pass**. "I read it and
 * there is nothing worth changing" is the answer a healthy screen has, and a
 * contract that refused it would be paying for pessimism — the same mistake in
 * the opposite direction from the one the lens evaluator names.
 */
async function evaluateDesignReview(bin: Bin): Promise<ContractVerdict> {
  const results = await listBinUnitResults(bin.id);
  const submitted = results.find((row) => row.unitKey === 'design_review');
  const observed = { unitsSubmitted: results.length, hasReview: Boolean(submitted) };

  if (!submitted) {
    return refuse(
      'RETRY',
      ['No review was submitted, so nothing was judged about the rendered surfaces.'],
      observed,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(submitted.value);
  } catch {
    return refuse('RETRY', ['The review was not valid JSON.'], observed);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return refuse('RETRY', ['The review was not a structured object.'], observed);
  }
  const body = parsed as Record<string, unknown>;
  if (body['verdict'] !== 'CLEAN' && body['verdict'] !== 'CHANGES_REQUIRED') {
    return refuse(
      'RETRY',
      ['The review named no verdict, so it does not say whether anything should change.'],
      observed,
    );
  }
  if (!Array.isArray(body['findings'])) {
    return refuse('RETRY', ['The review carried no "findings" array.'], observed);
  }
  return satisfied(observed);
}

/**
 * One render, submitted.
 *
 * Shallow, for `evaluateDesignReview`' reason: this decides only whether the
 * *bin* may finish, and every judgement about whether a capture is believed
 * happens in `services/design/render.ts` after the lease is gone — a worker
 * whose eighteen captures were fine and whose nineteenth named an undeclared
 * width should not lose an attempt to a check that could have been made later.
 *
 * An **empty** capture list is refused here rather than later, and that is the
 * one thing this evaluator is really for. A render that produced nothing is a
 * blocker naming what stopped it — no browser, a product that would not start,
 * an address that 404ed — and an empty submission accepted as complete would
 * read downstream as a screen with nothing wrong with it. That is the silent
 * success this whole kernel exists not to produce.
 */
async function evaluateDesignRender(bin: Bin): Promise<ContractVerdict> {
  const results = await listBinUnitResults(bin.id);
  const submitted = results.find((row) => row.unitKey === 'design_render');
  const observed = { unitsSubmitted: results.length, hasRender: Boolean(submitted) };

  if (!submitted) {
    return refuse(
      'RETRY',
      ['No render was submitted, so Brain still has no picture of what it built.'],
      observed,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(submitted.value);
  } catch {
    return refuse('RETRY', ['The render was not valid JSON.'], observed);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return refuse('RETRY', ['The render was not a structured object.'], observed);
  }
  const captures = (parsed as Record<string, unknown>)['captures'];
  if (!Array.isArray(captures)) {
    return refuse('RETRY', ['The render carried no "captures" array.'], observed);
  }
  if (captures.length === 0) {
    return refuse(
      'RETRY',
      [
        'The render submitted no captures. Nothing rendered is a blocker naming what stopped it, ' +
          'never an empty result: an empty one reads as a screen with nothing wrong.',
      ],
      { ...observed, captures: 0 },
    );
  }
  return satisfied({ ...observed, captures: captures.length });
}

/**
 * One conversation turn: is there a proposal, and is it structurally a proposal?
 *
 * Structure only, deliberately. Whether the proposal may *do* what it names is
 * decided later by `validateProposal`, against the conversation owner's
 * authority — and the contract evaluator has no principal, so a check here
 * would either be authorization without an authorizer or a second, weaker copy
 * of the real one. Both are worse than a narrow check that says what it checks.
 *
 * What it does refuse is an empty or unparseable submission, because a bin that
 * passed with nothing in it would resolve a person's question with silence.
 */
async function evaluateRussellTurn(bin: Bin): Promise<ContractVerdict> {
  const results = await listBinUnitResults(bin.id);
  const submitted = results.find((row) => row.unitKey === 'proposal');
  const observed = { unitsSubmitted: results.length, hasProposal: Boolean(submitted) };

  if (!submitted) {
    // RETRY, not HUMAN: the worker can still submit one, and a bin refused to a
    // person for a missing submission would put a queue in front of a question
    // that only needed asking again.
    return refuse(
      'RETRY',
      ['No proposal was submitted, so there is nothing to answer the person with.'],
      observed,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(submitted.value);
  } catch {
    return refuse('RETRY', ['The proposal was not valid JSON.'], observed);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return refuse('RETRY', ['The proposal was not a structured object.'], observed);
  }
  if (typeof (parsed as Record<string, unknown>)['action'] !== 'string') {
    return refuse('RETRY', ['The proposal named no action.'], observed);
  }
  return satisfied(observed);
}

/**
 * One discovery lens, answered.
 *
 * Deliberately shallow, and the shallowness is the design. This decides only
 * whether the *bin* may finish — whether something answering the question
 * arrived at all — and every judgement about whether a finding is real happens
 * in `services/russell/inquiry.ts`, after the lease is gone. Putting the
 * validation here would make a worker's bin fail because its findings did not
 * survive, which would charge an attempt against a worker that answered
 * correctly and found nothing.
 *
 * An empty `findings` array is therefore a **pass**: "I looked and there is
 * nothing" is the answer this lens most often has, and a contract that refused
 * it would be paying for optimism.
 */
async function evaluateRussellLens(bin: Bin): Promise<ContractVerdict> {
  const results = await listBinUnitResults(bin.id);
  const submitted = results.find((row) => row.unitKey === 'lens_findings');
  const observed = { unitsSubmitted: results.length, hasFindings: Boolean(submitted) };

  if (!submitted) {
    return refuse('RETRY', ['No findings were submitted, so the lens was not answered.'], observed);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(submitted.value);
  } catch {
    return refuse('RETRY', ['The findings were not valid JSON.'], observed);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return refuse('RETRY', ['The findings were not a structured object.'], observed);
  }
  if (!Array.isArray((parsed as Record<string, unknown>)['findings'])) {
    return refuse('RETRY', ['The reply carried no "findings" array.'], observed);
  }
  return satisfied(observed);
}

/* ------------------------------------------------------------------------- */
/* BLUEPRINT_EXTRACTION_V1 / BLUEPRINT_AUDIT_V1                               */
/* ------------------------------------------------------------------------- */

/**
 * Every declared section has a submission, and each one is structurally one.
 *
 * Structure only, and the shallowness is the design — the same argument
 * `evaluateRussellLens` makes. Whether a definition is *faithful* to the source
 * is what the independent audit decides, and whether it is well-formed is what
 * `validateFacultyDefinition` decides after the lease is gone. Judging either
 * here would charge an attempt against a worker whose reading was fine and
 * whose quote happened to be paraphrased, and it would make the worker's own
 * `brain_bin_complete` fail its ownership proof.
 *
 * What it does refuse is a section nobody answered. A bin that passed with
 * units missing would let a partial reading look like a complete one, and the
 * count of sections is exactly what makes coverage checkable at all.
 */
async function evaluateBlueprintExtraction(bin: Bin): Promise<ContractVerdict> {
  return await evaluateDeclaredSubmissions(bin, {
    what: 'section',
    requiredKeys: ['definition', 'quote'],
  });
}

/**
 * Every proposed definition has a verdict, and each one is structurally one.
 *
 * The verdict's *value* is matched exactly in `settleAudit`, against a closed
 * set, and only `FAITHFUL` promotes. This establishes that the audit happened
 * at all — a bin that completed with no verdicts would leave every candidate
 * unjudged, and an unjudged candidate is not promoted, so the bin would have
 * cost a fire and moved nothing.
 */
async function evaluateBlueprintAudit(bin: Bin): Promise<ContractVerdict> {
  return await evaluateDeclaredSubmissions(bin, {
    what: 'candidate',
    requiredKeys: ['verdict', 'reason'],
  });
}

/**
 * The half both blueprint contracts share.
 *
 * One function rather than two near-identical ones, because two readers of one
 * rule disagree eventually — which is a sentence this codebase has had to write
 * about `reconcileRepairs`, `reconcileAcceptedFragment` and `sentences()`
 * already.
 */
async function evaluateDeclaredSubmissions(
  bin: Bin,
  spec: { what: string; requiredKeys: string[] },
): Promise<ContractVerdict> {
  const units: BinUnitSpec[] = bin.manifest.units ?? [];
  const results = await listBinUnitResults(bin.id);
  const byKey = new Map(results.map((row) => [row.unitKey, row]));

  const missing: string[] = [];
  const malformed: string[] = [];

  for (const unit of units) {
    const stored = byKey.get(unit.key);
    if (!stored) {
      missing.push(unit.key);
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(stored.value);
    } catch {
      malformed.push(`${unit.key} (not valid JSON)`);
      continue;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      malformed.push(`${unit.key} (not a structured object)`);
      continue;
    }
    const record = parsed as Record<string, unknown>;
    const absent = spec.requiredKeys.filter((key) => record[key] === undefined);
    if (absent.length > 0) malformed.push(`${unit.key} (no ${absent.join(', ')})`);
  }

  const observed = {
    unitsDeclared: units.length,
    resultsStored: results.length,
    missing,
    malformed,
  };

  if (units.length === 0) {
    return refuse(
      'HUMAN',
      [
        `The manifest declares no ${spec.what}s, so there is nothing this contract could ` +
          'verify. A bin with no standard is satisfied vacuously, which is worse than refused.',
      ],
      observed,
    );
  }

  const reasons: string[] = [];
  if (missing.length > 0) {
    reasons.push(
      `${missing.length} declared ${spec.what}(s) have no submission: ${missing.join(', ')}.`,
    );
  }
  if (malformed.length > 0) {
    reasons.push(
      `${malformed.length} submission(s) are not structurally usable: ${malformed.join(', ')}.`,
    );
  }
  if (reasons.length > 0) return refuse('RETRY', reasons, observed);
  return satisfied(observed);
}

/**
 * Whether a contract has an evaluator wired to it.
 *
 * Exported because a declared contract with no evaluator is a real and invisible
 * state: `evaluateContract` refuses every bin under one, so it is declared and
 * unreachable rather than broken in a way anything would notice. The self-model
 * asks this to tell a mechanism from a name in a list — and it reads the same
 * `EVALUATORS` map the evaluation uses, rather than a second list that would
 * eventually disagree with it.
 */
export function hasEvaluator(contract: string): boolean {
  return Object.hasOwn(EVALUATORS, contract);
}

/**
 * Evaluate a bin's contract.
 *
 * The only entry point, and the only thing allowed to conclude that a bin is
 * finished. An unknown contract is a refusal rather than a pass: a bin whose
 * standard cannot be evaluated is satisfied vacuously otherwise, which is the
 * outcome this whole module exists to prevent.
 */
export async function evaluateContract(bin: Bin): Promise<ContractVerdict> {
  const evaluator = EVALUATORS[bin.completionContract];
  if (!evaluator) {
    return refuse(
      'HUMAN',
      [
        `No evaluator is registered for completion contract "${bin.completionContract}", so this ` +
          'bin cannot be judged. It is refused rather than passed: a mission with no standard is ' +
          'satisfied vacuously, which is worse than being refused.',
      ],
      { completionContract: bin.completionContract },
    );
  }
  return await evaluator(bin);
}

/**
 * Whether a manifest can be dispatched at all.
 *
 * This used to say it was *checked before a bin goes READY*, and nothing in the
 * repository called it — a guard described as running that did not run, which
 * is worse than an absent one because a reader concludes a bin is validated and
 * stops looking. The factory calls it now, at its own five entrances
 * (`createFactoryBin`), where refusing costs nothing: no fire, no attempt, no
 * activation. **Every other kernel's bins still reach `evaluateContract`
 * unvalidated**, and that is stated rather than quietly fixed — `createBin` is
 * shared by all of them, and wiring a refusal into it is a decision for whoever
 * owns those lanes rather than a side effect of a factory audit.
 */
export function manifestProblems(
  contract: string,
  manifest: BinManifest,
): string[] {
  const problems: string[] = [];
  if (!EVALUATORS[contract]) {
    problems.push(`"${contract}" is not a registered completion contract.`);
  }
  if (!manifest.objective || manifest.objective.trim().length === 0) {
    problems.push('The manifest has no objective, so nothing says what the bin is for.');
  }
  if (contract === 'DETERMINISTIC_UNITS_V1') {
    if ((manifest.units ?? []).length === 0) {
      problems.push('DETERMINISTIC_UNITS_V1 requires at least one declared unit.');
    }
    const keys = new Set<string>();
    for (const unit of manifest.units ?? []) {
      if (keys.has(unit.key)) problems.push(`Unit key "${unit.key}" is declared twice.`);
      keys.add(unit.key);
      if (!isKnownTransform(unit.transform)) {
        problems.push(
          `Unit "${unit.key}" names transform "${unit.transform}", which Brain cannot compute — ` +
            'so it could never check the answer.',
        );
      }
    }
  }
  if (contract === 'RESEARCH_PACKET_V1' && !manifest.lineage?.orchestrationId) {
    problems.push('RESEARCH_PACKET_V1 requires the manifest to name the orchestration it drives.');
  }
  if (contract === 'SURFACE_PROBE_V1') {
    if ((manifest.units ?? []).length === 0) {
      problems.push('SURFACE_PROBE_V1 requires at least one declared host to probe.');
    }
    const hosts = new Set<string>();
    for (const unit of manifest.units ?? []) {
      if (hosts.has(unit.key)) problems.push(`Probe key "${unit.key}" is declared twice.`);
      hosts.add(unit.key);
      if (!unit.input || unit.input.trim().length === 0) {
        problems.push(`Probe "${unit.key}" names no host, so there is nothing to reach for.`);
      }
    }
  }
  return problems;
}
