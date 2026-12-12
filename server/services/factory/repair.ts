/**
 * A finding becomes work, without anybody carrying it.
 *
 * This is the module that exists to delete a workflow: a review produces
 * findings, and rather than a person reading them, writing a new prompt and
 * pasting them somewhere else, each one becomes a repair unit in the same
 * campaign with the finding attached to it. The loop then runs, integrates and
 * re-reviews it like any other unit.
 *
 * Three rules it keeps:
 *
 *   * **One finding, one repair.** `attachRepair` is a guarded update, so a tick
 *     that runs twice over the same finding queues one unit. A second repair for
 *     one defect is two workers editing the same thing.
 *   * **A repair's ownership comes from the factory, not from the reviewer.** The
 *     paths a reviewer names are evidence of where the defect *showed*; where it
 *     must be *fixed* is resolved by `ownership.ts` — a named test resolves to the
 *     file it tests — and every file is anchored in something the factory holds
 *     (a unit's ownership, a file a person named in the scope, a line the finding
 *     cites) and held to the approved scope. A hint nothing anchors is recorded
 *     and left out; a repair that could not reach its root cause is not created.
 *   * **A repair is a planned second attempt, not a retry.** It carries the
 *     finding's statement and evidence, and the assignment tells the worker what
 *     earlier attempts already tried — so the same failing strategy is not run
 *     again. §15, at the factory.
 */
import type {
  FactoryCampaign,
  FactoryChangeRequest,
  FactoryFinding,
  FactoryRiskClass,
  FactoryWorkUnit,
} from '../../domain/factory.ts';
import {
  ensureUnit,
  getUnit,
  listDependencies,
  listUnits,
  promoteReadyUnits,
  regrantUnitAttempts,
  widenUnitOwnership,
} from '../../repos/factory.ts';
import {
  attachRepair,
  listFactoryEvents,
  listFindings,
  listOpenFindings,
  listUnqueuedFindings,
  recordFactoryEvent,
  resolveFinding,
} from '../../repos/factoryFleet.ts';
import { FACTORY_EVENT_KINDS } from './metrics.ts';
import { forbiddenPathsFor, ownedPathsClearOf, ownershipReachesForbidden } from './forbidden.ts';
import { matchesGlob } from './glob.ts';
import { MAX_UNIT_ATTEMPTS } from './regrant.ts';
import { PROTECTED_VERIFICATION_PATHS } from '../../domain/factoryProgram.ts';
import {
  graphFromRows,
  pathsNamedIn as namedIn,
  resolveRepairScope,
  validateUnitGraph,
  type RepairScope,
} from './ownership.ts';

/** A finding severity that has to be repaired before the campaign can finish. */
export const GATING_SEVERITIES = new Set(['BLOCKER', 'MAJOR']);

/**
 * Pull the paths a reviewer suggested back out of the evidence it wrote.
 *
 * They were appended to the evidence by the review recorder rather than given a
 * column, because they are a hint rather than a fact about the code. Reading them
 * back here keeps the hint exactly as weak as it should be: it can narrow a
 * repair's ownership and it can never widen it.
 */
export function suggestedPathsFrom(finding: FactoryFinding): string[] {
  const match = /Suggested paths:\s*(.+)$/m.exec(finding.evidence);
  if (!match?.[1]) return [];
  return match[1]
    .split(',')
    .map((path) => path.trim())
    .filter((path) => path.length > 0 && !path.startsWith('/') && !path.includes('..'));
}

/**
 * Repository-relative files a finding's own statement names, `path:line` included.
 *
 * Read only when the reviewer suggested no paths. The statement is the defect
 * in the reviewer's words, so a file it names is where the defect is; the
 * evidence is not read, because evidence routinely cites files for context
 * that nobody has to change.
 */
export function pathsNamedIn(text: string): string[] {
  return namedIn(text);
}

/**
 * The exact files an accepted finding requires changing: the reviewer's
 * suggested paths, or — when it suggested none — the files its statement
 * names. Empty when neither names anything, which is a finding about the
 * work in general rather than about a place.
 */
export function requiredPathsFor(finding: FactoryFinding): string[] {
  const suggested = suggestedPathsFrom(finding);
  return suggested.length > 0 ? suggested : pathsNamedIn(finding.statement);
}

export type RepairOwnership = RepairScope;

/**
 * What a repair unit is allowed to touch: the minimum sufficient scope.
 *
 * `ownership.ts` decides, from the finding's evidence and the campaign's own
 * units (their ownership and what each waits for); this reads the hint out of
 * the evidence and hands over the rows. Three outcomes:
 *
 *   * the evidence files, their root cause and the tests that verify it — never
 *     the campaign's whole scope, never the units' union on top;
 *   * `REQUIRED_FILE_NOT_WRITABLE` — a named file the approved scope does not
 *     cover, or the repository forbids. Widening a scope is a person's amendment;
 *     the factory may not grant itself authority (§27);
 *   * `REPAIR_SCOPE_INSUFFICIENT` — the file the defect must be fixed in cannot
 *     be established. Dispatching the repair anyway was the old behaviour, and it
 *     produced a bin that could only weaken a test or BLOCK.
 *
 * A finding that names no file at all falls back to the units' own paths, which
 * serialises the repair against those units rather than letting it roam.
 */
export function ownershipForRepair(
  finding: FactoryFinding,
  changeRequest: FactoryChangeRequest,
  units: FactoryWorkUnit[],
  forbiddenPaths: string[] = [],
  dependsOn: Map<string, string[]> = new Map(),
): RepairOwnership {
  return resolveRepairScope({
    suggested: suggestedPathsFrom(finding),
    statement: finding.statement,
    evidence: finding.evidence,
    category: finding.category,
    mutationScope: changeRequest.mutationScope,
    forbiddenPaths,
    units: units
      // Earlier repairs included: a file only a previous repair owned is still
      // something this campaign has already been trusted to change.
      .filter((unit) => unit.state !== 'CANCELLED' && unit.state !== 'SUPERSEDED')
      .map((unit) => ({ unitKey: unit.unitKey, ownedPaths: unit.ownedPaths, dependsOn: dependsOn.get(unit.unitKey) ?? [] })),
  });
}

/** The blocker sentence for findings whose repair could not be given a sufficient scope. */
export function ownershipBlockedDetail(needs: RepairResult['ownershipBlocked']): string {
  return (
    needs.map((need) => `${need.findingKey}: ${need.detail}`).join(' — ') +
    ' A repair is not created that could not reach the file the defect must be fixed in.'
  );
}

/** The blocker sentence for findings whose repair needs a person's amendment first. */
export function amendmentNeededDetail(
  needs: RepairResult['needsAmendment'],
  changeRequestId: string,
): string {
  const lines = needs.map((need) => {
    const parts = [];
    if (need.outsideScope.length > 0) parts.push(`outside the approved scope: ${need.outsideScope.join(', ')}`);
    if (need.forbidden.length > 0) parts.push(`forbidden in this repository: ${need.forbidden.join(', ')}`);
    return `${need.findingKey} requires ${parts.join('; ')}`;
  });
  const missing = [...new Set(needs.flatMap((need) => need.outsideScope))];
  return (
    `${lines.join(' — ')}. A repair is not created for a file it may not change. ` +
    (missing.length > 0
      ? `Amend the scope to add exactly ${missing.join(', ')} ` +
        `(factory amend --change-request ${changeRequestId} --field mutation_scope); ` +
        'the next tick queues the repair by itself.'
      : 'A forbidden file cannot be granted by an amendment; retire the finding or the campaign.')
  );
}

/**
 * The repair unit's key, unique to this finding. Finding keys are numbered per
 * review, so a second review's `F1` is not the first review's `F1`. Keyed only by
 * `findingKey`, the second finding was attached to the first finding's
 * INTEGRATED unit and marked REPAIRED on a commit that never touched it
 * (production 2026-11-11, fcp_ef7bb04a: a MAJOR entry-point finding closed by
 * the CRLF repair). A key another finding's repair already holds gets a suffix.
 */
export function repairUnitKey(
  finding: Pick<FactoryFinding, 'id' | 'findingKey'>,
  units: Pick<FactoryWorkUnit, 'unitKey' | 'repairsFindingId'>[],
): string {
  const full = `repair-${finding.findingKey}`;
  const takenByOther = (key: string) =>
    units.some((unit) => unit.unitKey === key && unit.repairsFindingId !== finding.id);
  if (!takenByOther(full.slice(0, 60))) return full.slice(0, 60);
  for (let n = 2; ; n += 1) {
    const key = `${full.slice(0, 55)}-${n}`;
    if (!takenByOther(key)) return key;
  }
}

function riskForSeverity(severity: FactoryFinding['severity']): FactoryRiskClass {
  if (severity === 'BLOCKER') return 'HIGH';
  if (severity === 'MAJOR') return 'MEDIUM';
  return 'LOW';
}

export interface RepairResult {
  queued: { findingId: string; unitId: string; unitKey: string }[];
  skipped: { findingId: string; reason: string }[];
  /** Findings left unqueued because a file they require is outside the approved scope. */
  needsAmendment: { findingId: string; findingKey: string; outsideScope: string[]; forbidden: string[] }[];
  /**
   * Findings left unqueued because the file their repair must change could not be
   * established, or the repair failed the canonical validator. No bin exists for them.
   */
  ownershipBlocked: { findingId: string; findingKey: string; reason: string; detail: string }[];
}

/**
 * Turn every open finding into a repair unit, exactly once.
 *
 * MINOR findings are queued too but at a lower priority and without gating the
 * campaign, because a nit that blocks a release is a nit that gets waived by
 * somebody in a hurry — and a waiver nobody recorded is how a standard erodes.
 */
export async function queueRepairs(
  campaign: FactoryCampaign,
  changeRequest: FactoryChangeRequest,
  options: { gatingOnly?: boolean } = {},
): Promise<RepairResult> {
  // Only findings that have no repair yet. A finding whose repair is queued is
  // still unresolved, so it belongs in the open set — but it does not need a
  // second repair unit, and `attachRepair` would refuse one anyway.
  //
  // `gatingOnly` is for a review round after the first: a repair changes the
  // commit, a changed commit is reviewed again, and a re-review that queued a
  // repair for every new nit would never end. A later round's MINOR findings
  // stay open and are listed on the pull request as remaining limitations.
  const findings = (await listUnqueuedFindings(campaign.id)).filter(
    (finding) => !options.gatingOnly || GATING_SEVERITIES.has(finding.severity),
  );
  const units = await listUnits(campaign.id);
  const dependencies = await listDependencies(campaign.id);
  const result: RepairResult = { queued: [], skipped: [], needsAmendment: [], ownershipBlocked: [] };
  const forbiddenPaths = forbiddenPathsFor(changeRequest.repository);
  const graph = graphFromRows(units, dependencies);
  const dependsOn = new Map(graph.map((unit) => [unit.key, unit.dependsOn]));
  const alreadyBlocked = new Set(
    findings.length === 0
      ? []
      : (await listFactoryEvents(campaign.id, { kinds: [FACTORY_EVENT_KINDS.repairOwnershipBlocked] }))
          .map((event) => `${String(event.detail['findingId'])}:${String(event.detail['reason'])}`),
  );

  const blockOwnership = async (finding: FactoryFinding, reason: string, detail: string, extra: Record<string, unknown>) => {
    result.ownershipBlocked.push({ findingId: finding.id, findingKey: finding.findingKey, reason, detail });
    if (alreadyBlocked.has(`${finding.id}:${reason}`)) return;
    alreadyBlocked.add(`${finding.id}:${reason}`);
    await recordFactoryEvent({
      campaignId: campaign.id,
      kind: FACTORY_EVENT_KINDS.repairOwnershipBlocked,
      evidenceClass: 'DERIVED',
      detail: { findingId: finding.id, findingKey: finding.findingKey, reason, detail, ...extra },
    });
  };

  for (const finding of findings) {
    if (isAffirmationFinding(finding)) {
      await settleAsAffirmation(campaign.id, finding);
      result.skipped.push({ findingId: finding.id, reason: 'AFFIRMATION' });
      continue;
    }
    if (isPlatformProcessFinding(finding)) {
      await settleAsPlatformOwed(campaign.id, finding, 'it is about how the factory ran this campaign, not about the work it built');
      result.skipped.push({ findingId: finding.id, reason: 'PLATFORM_PROCESS' });
      continue;
    }
    if (isProbeFinding(finding)) {
      // The judge is the program's to write (§96, §97); the requirement stays unverified until it passes.
      const note =
        'owed by the program, not this campaign: the acceptance probe is defined only in the protected ' +
        'verification module; the requirement stays unverified until its probe passes on production';
      if (await resolveFinding(finding.id, 'ACCEPTED_LIMITATION', note)) {
        await recordFactoryEvent({
          campaignId: campaign.id,
          kind: FACTORY_EVENT_KINDS.repairOwnershipBlocked,
          evidenceClass: 'DERIVED',
          detail: { findingId: finding.id, findingKey: finding.findingKey, reason: 'PROBE_OWED_BY_PROGRAM', detail: note },
        });
      }
      result.skipped.push({ findingId: finding.id, reason: 'PROBE_OWED_BY_PROGRAM' });
      continue;
    }
    const ownership = ownershipForRepair(finding, changeRequest, units, forbiddenPaths, dependsOn);
    if (!ownership.ok) {
      if (
        ownership.reason === 'REQUIRED_FILE_NOT_WRITABLE' &&
        ownership.forbidden.length === 0 &&
        ownership.outsideScope.length > 0 &&
        ownership.outsideScope.every(isProtectedVerificationPath)
      ) {
        /*
         * A program's acceptance probe is the judge of the campaign, and only
         * the protected module defines it (§96, §97), so no grant could ever let
         * a repair write it and the campaign would wait forever (production
         * 2026-11-11: money-d0-p0 and transaction-lifecycle-d0-p1 parked on
         * "probes.ts is outside the approved scope"). The finding is the program
         * owner's, recorded as such; nothing is lost, because a requirement whose
         * probe does not pass on production is never PRODUCTION_VERIFIED.
         */
        const note =
          `owed by the program, not this campaign: ${ownership.outsideScope.join(', ')} is the protected ` +
          'verification path; the requirement stays unverified until its probe passes on production';
        if (await resolveFinding(finding.id, 'ACCEPTED_LIMITATION', note)) {
          await recordFactoryEvent({
            campaignId: campaign.id,
            kind: FACTORY_EVENT_KINDS.repairOwnershipBlocked,
            evidenceClass: 'DERIVED',
            detail: { findingId: finding.id, findingKey: finding.findingKey, reason: 'PROBE_OWED_BY_PROGRAM', detail: note, outsideScope: ownership.outsideScope },
          });
        }
        result.skipped.push({ findingId: finding.id, reason: 'PROBE_OWED_BY_PROGRAM' });
        continue;
      }
      if (ownership.reason === 'REQUIRED_FILE_NOT_WRITABLE') {
        result.needsAmendment.push({
          findingId: finding.id,
          findingKey: finding.findingKey,
          outsideScope: ownership.outsideScope,
          forbidden: ownership.forbidden,
        });
      } else {
        await blockOwnership(finding, ownership.reason, ownership.detail, {
          evidenceFiles: ownership.evidenceFiles,
          rejectedHints: ownership.rejectedHints,
        });
      }
      continue;
    }
    const unitKey = repairUnitKey(finding, units);
    // A glob inherited from the units may reach a forbidden file; it is listed out instead.
    ownership.ownedPaths = ownedPathsClearOf(ownership.ownedPaths, forbiddenPaths);

    /*
     * The same validator the planner uses, over the campaign as installed plus
     * this repair. Only an issue naming the repair stops it: a legacy graph's
     * own problems are that graph's, and must not strand a repair that is fine.
     */
    const verdict = validateUnitGraph(
      [
        ...graph.filter((unit) => unit.key !== unitKey),
        {
          key: unitKey,
          kind: 'REPAIR',
          ownedPaths: ownership.ownedPaths,
          dependsOn: [],
          acceptance: [],
          mustReach: ownership.rootCauseFiles,
        },
      ],
      { mutationScope: changeRequest.mutationScope, forbiddenPaths },
    );
    const refusal = verdict.issues.find((issue) => issue.fatal && issue.units.includes(unitKey));
    if (refusal) {
      await blockOwnership(finding, refusal.reason, refusal.detail, { ownedPaths: ownership.ownedPaths });
      continue;
    }

    const { unit } = await ensureUnit({
      campaignId: campaign.id,
      unitKey,
      kind: 'REPAIR',
      role: 'IMPLEMENTER',
      title: `Repair: ${finding.statement.slice(0, 80)}`,
      objective:
        `A reviewer found this and your job is to make it untrue:\n\n${finding.statement}\n\n` +
        `Their evidence: ${finding.evidence}\n\n` +
        'Fix the cause rather than the symptom. Weakening a test, deleting an assertion or ' +
        'skipping a check is a worse outcome than the finding.',
      acceptance: [
        `The finding is no longer true: ${finding.statement}`,
        'No test was weakened, skipped or deleted to achieve it.',
        ...(finding.acceptanceConditionId
          ? [`Acceptance condition ${finding.acceptanceConditionId} is satisfied.`]
          : []),
      ],
      ownedPaths: ownership.ownedPaths,
      requiredContext: [],
      verification: changeRequest.verificationCommands.slice(0, 2),
      expectedArtifact: 'a commit that makes the finding untrue, and a test that would catch it',
      risk: riskForSeverity(finding.severity),
      criticalPath: finding.severity === 'BLOCKER',
      priority: finding.severity === 'BLOCKER' ? 9 : finding.severity === 'MAJOR' ? 7 : 3,
      modelClass: finding.severity === 'BLOCKER' ? 'STRONGEST' : 'FAST',
      maxAttempts: 3,
      repairsFindingId: finding.id,
      // A repair runs against the integration branch as it stands, so it has no
      // dependency to wait for — which is what lets repairs run in parallel with
      // each other when their ownership does not overlap.
      state: 'READY',
    });

    const attached = await attachRepair(finding.id, unit.id);
    if (!attached) {
      result.skipped.push({
        findingId: finding.id,
        reason: 'A repair is already attached to this finding.',
      });
      continue;
    }

    result.queued.push({ findingId: finding.id, unitId: unit.id, unitKey });
    await recordFactoryEvent({
      campaignId: campaign.id,
      unitId: unit.id,
      kind: FACTORY_EVENT_KINDS.repairQueued,
      evidenceClass: 'MEASURED',
      detail: {
        findingKey: finding.findingKey,
        severity: finding.severity,
        unitKey,
        ownedPaths: ownership.ownedPaths.slice(0, 20),
        ownershipDerivedFrom: ownership.derivedFrom,
        widenedBeyondUnits: ownership.beyondUnits,
        evidenceFiles: ownership.evidenceFiles,
        rootCauseFiles: ownership.rootCauseFiles,
        verificationFiles: ownership.verificationFiles,
        rejectedHints: ownership.rejectedHints,
        gating: GATING_SEVERITIES.has(finding.severity),
      },
    });
  }

  await promoteReadyUnits(campaign.id);
  return result;
}

/** How many more attempts a widened repair gets. */
export const WIDENED_REPAIR_ATTEMPTS = 3;

/**
 * A repair that ran out of attempts because it did not own the files it had to
 * change, put back once with those files.
 *
 * The repair's ownership is derived from the finding, and for an unwired
 * mechanism the finding names the mechanism while the fix is its caller — a
 * file nobody named. Production, fcp_0b8d9fcc, 2026-10-30: the repair owned
 * `server/repos/cashDecisions.ts`, spent three attempts, and each worker said
 * exactly which files the fix needed. `factory regrant-unit --add-owned-paths`
 * answers it, but only when a person reads the blocker; this answers it on the
 * tick, from the worker's own words, with the same bounds.
 *
 * What it may add is narrow: concrete files the worker's own failure detail
 * names, each inside the scope a person approved and none the repository
 * forbids. So nothing here widens the contract — it moves a repair to files the
 * contract already allows. Once per unit, recorded, held to the same validator
 * as every other unit, with the failure history left on the row.
 */
export async function widenExhaustedRepairs(
  campaign: FactoryCampaign,
  changeRequest: FactoryChangeRequest,
): Promise<{ unitKey: string; added: string[] }[]> {
  const units = await listUnits(campaign.id);
  const candidates = units.filter(
    (unit) => unit.kind === 'REPAIR' && unit.state === 'FAILED' && unit.repairsFindingId && unit.failureDetail,
  );
  if (candidates.length === 0) return [];
  const already = new Set(
    (await listFactoryEvents(campaign.id, { kinds: [FACTORY_EVENT_KINDS.repairScopeWidened] })).map((event) =>
      String(event.detail['unitId']),
    ),
  );
  const forbiddenPaths = forbiddenPathsFor(changeRequest.repository);
  const dependencies = await listDependencies(campaign.id);
  const widened: { unitKey: string; added: string[] }[] = [];

  for (const unit of candidates) {
    if (already.has(unit.id)) continue;
    const added = pathsNamedIn(unit.failureDetail ?? '').filter(
      (path) =>
        !unit.ownedPaths.includes(path) &&
        changeRequest.mutationScope.some((glob) => matchesGlob(path, glob)) &&
        ownershipReachesForbidden(path, forbiddenPaths) === null,
    );
    if (added.length === 0) continue;
    const ownedPaths = [...unit.ownedPaths, ...added];
    const verdict = validateUnitGraph(
      [
        ...graphFromRows(units, dependencies).filter((row) => row.key !== unit.unitKey),
        { key: unit.unitKey, kind: 'REPAIR', ownedPaths, dependsOn: [], acceptance: [] },
      ],
      { mutationScope: changeRequest.mutationScope, forbiddenPaths },
    );
    if (verdict.issues.some((issue) => issue.fatal && issue.units.includes(unit.unitKey))) continue;
    const maxAttempts = Math.min(MAX_UNIT_ATTEMPTS, unit.maxAttempts + WIDENED_REPAIR_ATTEMPTS);
    if (maxAttempts <= unit.attempt) continue;
    if (!(await widenUnitOwnership(unit.id, ownedPaths))) continue;
    const moved = (await regrantUnitAttempts({ unitId: unit.id, maxAttempts })).raised;
    if (!moved) continue;
    await recordFactoryEvent({
      campaignId: campaign.id,
      unitId: unit.id,
      kind: FACTORY_EVENT_KINDS.repairScopeWidened,
      evidenceClass: 'DERIVED',
      detail: { unitId: unit.id, unitKey: unit.unitKey, added, from: unit.maxAttempts, to: maxAttempts },
    });
    widened.push({ unitKey: unit.unitKey, added });
  }
  return widened;
}

/**
 * A failing verification command is a defect, and defects become work.
 *
 * The final check runs on the whole merged tree, so it catches what no single
 * unit could: two units that each passed and broke each other. When it fails,
 * the campaign must not simply be re-reviewed — the previous review judged a
 * tree that no longer passes, and re-reading its verdict would cycle forever
 * without producing anything. Nor is a model asked for an opinion about it: an
 * exit code is a fact the factory observed, so the finding is authored from the
 * observation.
 *
 * Keyed by the command, so the same failing command produces one repair however
 * many times the verification is run.
 */
export async function queueVerificationRepair(
  campaign: FactoryCampaign,
  changeRequest: FactoryChangeRequest,
  failure: { command: string; exitCode: number; tail: string },
): Promise<
  | { ok: true; unitId: string; unitKey: string; created: boolean }
  | { ok: false; unitKey: string; reason: string; detail: string }
> {
  const slug = failure.command.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const unitKey = `repair-verification-${slug}`.slice(0, 60);
  const units = await listUnits(campaign.id);
  const live = units.filter((unit) => unit.state !== 'CANCELLED' && unit.state !== 'SUPERSEDED');
  /*
   * The campaign's own work, and never the mutation scope: two units broke each
   * other, so the fix is inside what they owned. The old fallback to the whole
   * scope was a repair that could write anywhere the contract could. Held to the
   * same validator as every other unit.
   */
  const forbiddenPaths = forbiddenPathsFor(changeRequest.repository);
  const ownedPaths = ownedPathsClearOf([...new Set(live.flatMap((unit) => unit.ownedPaths))], forbiddenPaths);
  if (ownedPaths.length === 0) {
    return {
      ok: false, unitKey, reason: 'REPAIR_SCOPE_INSUFFICIENT',
      detail: `\`${failure.command}\` fails and the campaign has no unit whose work the fix could be in.`,
    };
  }
  const verdict = validateUnitGraph(
    [
      ...graphFromRows(units, await listDependencies(campaign.id)).filter((unit) => unit.key !== unitKey),
      { key: unitKey, kind: 'REPAIR', ownedPaths, dependsOn: [], acceptance: [] },
    ],
    { mutationScope: changeRequest.mutationScope, forbiddenPaths },
  );
  const refusal = verdict.issues.find((issue) => issue.fatal && issue.units.includes(unitKey));
  if (refusal) return { ok: false, unitKey, reason: refusal.reason, detail: refusal.detail };

  const { unit, created } = await ensureUnit({
    campaignId: campaign.id,
    unitKey,
    kind: 'REPAIR',
    role: 'IMPLEMENTER',
    title: `Repair: \`${failure.command}\` fails on the merged tree`,
    objective:
      `The campaign's own verification command \`${failure.command}\` exits ${failure.exitCode} ` +
      'on the integration branch. Every unit passed its own checks, so this is something two ' +
      'of them did to each other. Make the command pass.\n\nWhat it printed:\n\n' +
      failure.tail.slice(-2000) +
      '\n\nFix the cause. Do not weaken, skip or delete a test, and do not remove the command.',
    acceptance: [
      `\`${failure.command}\` exits 0 on the merged tree`,
      'no test was weakened, skipped or deleted to achieve it',
    ],
    ownedPaths,
    requiredContext: [],
    verification: [failure.command],
    expectedArtifact: 'a commit that makes the command pass',
    risk: 'HIGH',
    criticalPath: true,
    priority: 9,
    modelClass: 'STRONGEST',
    maxAttempts: 3,
    state: 'READY',
  });

  if (created) {
    await recordFactoryEvent({
      campaignId: campaign.id,
      unitId: unit.id,
      kind: FACTORY_EVENT_KINDS.repairQueued,
      evidenceClass: 'MEASURED',
      detail: {
        unitKey,
        source: 'FINAL_VERIFICATION',
        command: failure.command,
        exitCode: failure.exitCode,
      },
    });
  }
  await promoteReadyUnits(campaign.id);
  return { ok: true, unitId: unit.id, unitKey, created };
}

/**
 * Close out the findings whose repair landed.
 *
 * A finding is REPAIRED when its unit is INTEGRATED — which means the repair's
 * diff was inside its ownership and the verification passed on the merged tree.
 * It is not repaired because a worker said so. A repair unit that exhausted its
 * attempts leaves the finding open with that recorded, because a defect nobody
 * fixed is not a defect that went away.
 */
export async function reconcileRepairs(campaignId: string): Promise<{
  repaired: number;
  stillOpen: number;
  exhausted: { findingId: string; unitKey: string }[];
}> {
  const findings = await listOpenFindings(campaignId);
  const queued = findings.filter((finding) => finding.repairUnitId !== null);
  let repaired = 0;
  const exhausted: { findingId: string; unitKey: string }[] = [];

  for (const finding of queued) {
    if (!finding.repairUnitId) continue;
    const unit = await getUnit(finding.repairUnitId);
    if (!unit) continue;
    if (unit.state === 'INTEGRATED') {
      const moved = await resolveFinding(
        finding.id,
        'REPAIRED',
        `Repaired by ${unit.unitKey} at ${unit.headSha ?? 'unknown'} and verified on the merged tree.`,
      );
      if (moved) {
        repaired += 1;
        await recordFactoryEvent({
          campaignId,
          unitId: unit.id,
          kind: FACTORY_EVENT_KINDS.findingResolved,
          evidenceClass: 'MEASURED',
          detail: { findingKey: finding.findingKey, unitKey: unit.unitKey, state: 'REPAIRED' },
        });
      }
    } else if (unit.state === 'FAILED') {
      exhausted.push({ findingId: finding.id, unitKey: unit.unitKey });
    }
  }

  const remaining = await listOpenFindings(campaignId);
  return { repaired, stillOpen: remaining.length, exhausted };
}

/**
 * Repair units whose failure does not stand in the way of finishing.
 *
 * A review that PASSes still queues repairs for its MINOR findings, and those
 * repairs are ordinary units with ordinary attempts. When one retires FAILED the
 * campaign used to stop at `UNIT_EXHAUSTED_ATTEMPTS` for ever — production,
 * fcp_0d2f161801a94944a18d, 2026-10-30: review PASS, five of six units
 * integrated, and a MINOR repair whose worker reported three times, correctly,
 * that making the finding untrue would break the contract's own acceptance
 * condition. Nothing could answer it short of retiring the campaign.
 *
 * A failed repair of a **non-gating** finding is therefore set aside rather than
 * blocking: the finding stays OPEN — it is not repaired and is never reported as
 * repaired — so the pull request lists it as a remaining limitation and a
 * person reads it there. A gating finding's failed repair still blocks, exactly
 * as before.
 */
export async function nonGatingFailedRepairIds(campaignId: string): Promise<Set<string>> {
  await settleProgramOwedRepairs(campaignId);
  const findings = await listFindings(campaignId);
  return new Set(
    findings
      .filter(
        (finding) =>
          finding.repairUnitId !== null &&
          (finding.state === 'ACCEPTED_LIMITATION' ||
            (['OPEN', 'REPAIR_QUEUED'].includes(finding.state) && !GATING_SEVERITIES.has(finding.severity))),
      )
      .map((finding) => finding.repairUnitId as string),
  );
}

/** What a repair worker writes when the fix it was given lives on the program's protected verification path. */
const PROGRAM_OWED_FAILURE = /protected (probes module|verification path)|server\/services\/factory\/program\/probes\.ts/i;

/**
 * What a repair worker writes when closing the finding needs a schema change —
 * a migration in both chains and the row type — that no repair of this
 * campaign owns (production 2026-11-17, ventures-d0-p3-prep: eight attempts,
 * each reporting that an expected-return figure needs "a new column or table
 * (server/db/migrations/NNN_*.sql and server/db/pg-migrations/NNN_*.sql …)").
 * A migration's file name is not known before it is written, so no grant of
 * exact paths can reach it, and the campaign parked for good.
 */
const SCHEMA_OWED_FAILURE = /server\/db\/(pg-)?migrations\/|new (column|table)/i;

/**
 * A repair that spent every attempt because its fix is the program's own probe
 * (production 2026-11-11: factory-program-d0, telemetry-d0-p1 — twelve attempts
 * each, every worker reporting the probe lives on the protected path) is the
 * program's finding, settled as `queueRepairs` settles one before a repair
 * exists. The requirement stays unverified until its probe passes.
 */
export async function settleProgramOwedRepairs(campaignId: string): Promise<string[]> {
  const settled: string[] = [];
  for (const finding of await gatingFindings(campaignId)) {
    if (!finding.repairUnitId) continue;
    const unit = await getUnit(finding.repairUnitId);
    if (!unit || unit.state !== 'FAILED' || unit.attempt < unit.maxAttempts) continue;
    if (isAffirmationFinding(finding)) {
      if (await settleAsAffirmation(campaignId, finding)) settled.push(finding.id);
      continue;
    }
    if (isPlatformProcessFinding(finding)) {
      if (await settleAsPlatformOwed(campaignId, finding, `${unit.unitKey} spent every attempt on the factory's own machinery`)) settled.push(finding.id);
      continue;
    }
    const detail = unit.failureDetail ?? '';
    const owedFor = PROGRAM_OWED_FAILURE.test(detail)
      ? 'the fix is the protected verification path'
      : SCHEMA_OWED_FAILURE.test(detail)
        ? 'the fix needs a schema change and a producer this campaign does not own'
        : null;
    if (!owedFor) continue;
    const note = `owed by the program, not this campaign: ${unit.unitKey} spent every attempt because ${owedFor}; the requirement stays unverified until its probe passes on production`;
    if (!(await resolveFinding(finding.id, 'ACCEPTED_LIMITATION', note))) continue;
    await recordFactoryEvent({
      campaignId,
      kind: FACTORY_EVENT_KINDS.repairOwnershipBlocked,
      evidenceClass: 'DERIVED',
      detail: { findingId: finding.id, findingKey: finding.findingKey, reason: 'PROBE_OWED_BY_PROGRAM', detail: note, unitKey: unit.unitKey },
    });
    settled.push(finding.id);
  }
  return settled;
}

/**
 * Findings that still stand in the way of finishing.
 *
 * Read from rows rather than from the last review's verdict, because a review is
 * a statement about one commit and a campaign moves. A blocker whose repair
 * failed is still a blocker.
 */
export async function gatingFindings(campaignId: string): Promise<FactoryFinding[]> {
  const findings = await listOpenFindings(campaignId);
  return findings.filter((finding) => GATING_SEVERITIES.has(finding.severity));
}

/**
 * A file only the program's protected verification module may change. A finding
 * often names a path short of the repository root ("factory/program/probes.ts"
 * on production, 2026-11-11, capacity-d0-p0), so the path is also read as the
 * tail of a protected one: completed by each leading part of a protected glob.
 */
export function isProtectedVerificationPath(path: string): boolean {
  const clean = path.replace(/^\.?\//, '');
  return PROTECTED_VERIFICATION_PATHS.some((glob) => {
    if (glob === clean || matchesGlob(clean, glob) || glob.endsWith(`/${clean}`)) return true;
    const parts = glob.replace(/\/\*\*$/, '').split('/');
    for (let i = 1; i < parts.length; i += 1) {
      if (matchesGlob(`${parts.slice(0, i).join('/')}/${clean}`, glob)) return true;
    }
    return false;
  });
}

/**
 * A finding about the factory's own process — how review bins were dealt, how
 * sessions were routed — rather than about the work the campaign built
 * (production 2026-11-11, authority-d0-p0: DISPATCH, "one session receives
 * repeated review bins", repaired three times by a unit that could only touch
 * cash/ and was told the fix was in the dispatcher). The platform owns it; the
 * campaign's code is judged on its own findings.
 */
export function isPlatformProcessFinding(finding: Pick<FactoryFinding, 'category'>): boolean {
  return /^(process|dispatch|platform|factory)$/i.test((finding.category ?? '').trim());
}

async function settleAsPlatformOwed(campaignId: string, finding: FactoryFinding, why: string): Promise<boolean> {
  const note = `owed by the platform, not this campaign: ${why}; recorded for the factory's own improvement`;
  if (!(await resolveFinding(finding.id, 'ACCEPTED_LIMITATION', note))) return false;
  await recordFactoryEvent({
    campaignId,
    kind: FACTORY_EVENT_KINDS.repairOwnershipBlocked,
    evidenceClass: 'DERIVED',
    detail: { findingId: finding.id, findingKey: finding.findingKey, reason: 'PLATFORM_PROCESS', detail: note, statement: finding.statement.slice(0, 500) },
  });
  return true;
}

/** A finding that a program's acceptance probe is missing or unregistered, by its own key or category. */
export function isProbeFinding(finding: Pick<FactoryFinding, 'findingKey' | 'category'>): boolean {
  return /probe/i.test(finding.findingKey) || /probe/i.test(finding.category ?? '');
}

/**
 * A reviewer's statement that an acceptance condition holds, recorded as a
 * finding (production 2026-12-04, fcp_ff0f359f repair-F5: "A02 holds on the
 * reviewed SHA.", evidence every command exiting 0). The repair assignment is
 * "make it untrue" while its acceptance is "A02 is satisfied", so no worker can
 * ever meet it, and the unit was re-dealt attempt after attempt (a6, a7…) while
 * the idle-capacity defect it sat beside went unrepaired. A statement that a
 * named condition holds, with nothing in it saying otherwise, is the review's
 * PASS for that condition and not a defect: it is settled, never repaired. A
 * statement with any negation ("A02 does not hold", "A02 holds except…") is a
 * finding and is repaired as one — no defect is ever settled by this.
 */
const AFFIRMED_CONDITION =
  /^\s*(?:acceptance\s+condition\s+)?[A-Z]{1,3}-?\d{1,4}\s+(?:holds|passes|is\s+(?:satisfied|met|true))\b[^.;]*\.?\s*$/i;
const DISSENT = /\b(?:not|no|never|fails?|failed|failing|broken|missing|except|but|however|unless|only|partial(?:ly)?|violat\w*|regress\w*)\b|n't/i;

export function isAffirmationFinding(finding: Pick<FactoryFinding, 'statement'>): boolean {
  const statement = finding.statement ?? '';
  return AFFIRMED_CONDITION.test(statement) && !DISSENT.test(statement);
}

async function settleAsAffirmation(campaignId: string, finding: FactoryFinding): Promise<boolean> {
  const note = `not a defect: the reviewer affirmed that ${finding.acceptanceConditionId ?? 'the condition'} holds ("${finding.statement.slice(0, 200)}"); recorded as that condition's pass, not repaired`;
  if (!(await resolveFinding(finding.id, 'REJECTED', note))) return false;
  await recordFactoryEvent({
    campaignId,
    kind: FACTORY_EVENT_KINDS.repairOwnershipBlocked,
    evidenceClass: 'DERIVED',
    detail: { findingId: finding.id, findingKey: finding.findingKey, reason: 'AFFIRMATION', detail: note },
  });
  return true;
}
