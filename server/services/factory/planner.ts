/**
 * A plan is a proposal. The server decides whether it is one.
 *
 * §8's rule and §24's rule, at the factory: a model proposes units, and nothing
 * it proposed becomes a row until this module has checked every part of it
 * against the contract a person approved. The checks are deliberately fatal —
 * one bad unit refuses the whole plan — because a partially-installed plan is a
 * dependency graph with holes in it, and a campaign built on one would run
 * happily and produce something nobody asked for.
 *
 * What the validation is actually protecting:
 *
 *   * **Verification commands are chosen, never invented.** A unit's commands
 *     must be a subset of the ones derived from the repository's own scripts. A
 *     model that could name a command could name any command, and the factory
 *     runs them.
 *   * **Owned paths stay inside the approved mutation scope.** A change request
 *     cannot widen its own authority, and a plan is part of the change request's
 *     execution rather than a second grant.
 *   * **The graph is a graph.** Unknown dependency keys, self-edges and cycles
 *     are refused here, because a cycle discovered at run time is a campaign
 *     that waits forever and calls it "blocked on dependencies".
 *   * **Ownership overlap is reported.** Two units that can write the same file
 *     will be serialised by the claim loop; that is safe but wasteful, so the
 *     plan says so and the architect can split differently.
 *   * **Every unit can finish.** A unit whose completion needs a file a unit
 *     *waiting for it* owns is a deadlock that looks like a busy campaign. The
 *     graph questions — scope, forbidden paths, unknown edges, cycles, overlap,
 *     and that one — are asked by `ownership.ts`, the single validator repair
 *     creation and every replan also go through, and a fixable deadlock is
 *     rewritten (the file moved, or the units merged) before anything is
 *     installed. The rewrite is returned beside the plan and recorded as an
 *     event when the plan is installed, so a reader can see what the factory
 *     changed and why.
 */
import { minimumModelClassOf } from '../../domain/engineeringDirector.ts';
import type { CycleReading } from '../../domain/engineeringCycle.ts';
import type {
  FactoryChangeRequest,
  FactoryModelClass,
  FactoryRiskClass,
  FactoryUnitKind,
} from '../../domain/factory.ts';
import {
  addDependency,
  ensureUnit,
  findDependencyCycle,
  getCampaign,
  getChangeRequest,
  getUnitByKey,
  promoteReadyUnits,
  refreshDownstreamCounts,
} from '../../repos/factory.ts';
import { listFactoryEvents, recordFactoryEvent } from '../../repos/factoryFleet.ts';
import { FACTORY_EVENT_KINDS } from './metrics.ts';
import { forbiddenPathsFor } from './forbidden.ts';
import { FactoryError } from './errors.ts';
import {
  rewritePlanGraph,
  validateUnitGraph,
  type OwnershipIssue,
  type PlanRewrite,
} from './ownership.ts';

/** The only shape a proposed unit may have. An unknown field refuses the plan. */
export interface UnitSpec {
  key: string;
  kind: FactoryUnitKind;
  title: string;
  objective: string;
  acceptance: string[];
  ownedPaths: string[];
  requiredContext: string[];
  verification: string[];
  expectedArtifact: string;
  risk: FactoryRiskClass;
  criticalPath: boolean;
  modelClass: FactoryModelClass;
  dependsOn: string[];
  /** Which acceptance conditions this unit serves. */
  serves: string[];
  /**
   * What `shapeSchedule` changed about this unit (a critical-path mark the model
   * did not set). Factory-derived — never read from a
   * proposal — and recorded by installPlan on the PLAN_REWRITTEN ledger beside the
   * ownership rewrites. Absent when the schedule changed nothing about the unit.
   */
  scheduleRewrites?: ScheduleRewrite[];
}

const ALLOWED_UNIT_FIELDS = new Set([
  'key',
  'kind',
  'title',
  'objective',
  'acceptance',
  'ownedPaths',
  'requiredContext',
  'verification',
  'expectedArtifact',
  'risk',
  'criticalPath',
  'modelClass',
  'dependsOn',
  'serves',
]);

const PLANNABLE_KINDS: FactoryUnitKind[] = [
  'INTERFACE',
  'IMPLEMENTATION',
  'TEST',
  'MIGRATION',
  'DOCS',
];

export interface PlanValidation {
  ok: boolean;
  units: UnitSpec[];
  errors: string[];
  warnings: string[];
  /** Conditions no unit claims to serve. Not fatal here; fatal at the packet check. */
  uncoveredConditions: string[];
  /** The graph verdict, typed, after any rewrite. `errors` carries the same in words. */
  issues: OwnershipIssue[];
  /**
   * What the factory changed about the proposed graph's ownership to make it completable, in order.
   * The schedule's own changes ride on each unit's `scheduleRewrites`, and installPlan records both.
   */
  rewrites: PlanRewrite[];
}

/**
 * A change `shapeSchedule` made to the proposal. It is a rewrite like the
 * ownership ones and reaches the same PLAN_REWRITTEN ledger at install, so what
 * the factory changed about a plan is read from one place, not partly from a
 * warning string. `from`/`to` are the unit itself (both sides); `paths` is always
 * empty.
 */
export interface ScheduleRewrite {
  action: 'MARK_CRITICAL_PATH';
  reason: 'LONGEST_CHAIN';
  from: string;
  to: string;
  paths: string[];
  detail: string;
}

export type FactoryPlanRewrite = PlanRewrite | ScheduleRewrite;

export const MAX_PLAN_UNITS = 24;

/**
 * Validate a proposed plan against the contract.
 *
 * Returns every error rather than the first, because an architect that has to
 * discover its mistakes one round trip at a time spends the campaign's time on
 * the factory's pedantry.
 */
export function validatePlan(
  proposed: unknown,
  changeRequest: FactoryChangeRequest,
  options: { maxUnits?: number } = {},
): PlanValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const maxUnits = options.maxUnits ?? MAX_PLAN_UNITS;
  /*
   * What no unit may own here: the universal set, plus anything this repository's
   * own grant adds.
   *
   * It used to be the grant's list *or nothing*, so a repository with no grant
   * forbade nothing — the local bootstrap path, and also every future repository
   * whose grant forgot to restate the list. A protection that is copied per
   * repository is one that will be missing from one of them, so it moved into the
   * envelope as a floor a grant may add to and cannot subtract from.
   */
  const forbiddenHere = forbiddenPathsFor(changeRequest.repository);

  if (typeof proposed !== 'object' || proposed === null || Array.isArray(proposed)) {
    return { ok: false, units: [], errors: ['The plan is not an object.'], warnings, uncoveredConditions: [], issues: [], rewrites: [] };
  }
  const raw = (proposed as { units?: unknown }).units;
  if (!Array.isArray(raw)) {
    return { ok: false, units: [], errors: ['The plan has no `units` array.'], warnings, uncoveredConditions: [], issues: [], rewrites: [] };
  }
  if (raw.length === 0) {
    return { ok: false, units: [], errors: ['The plan has no units.'], warnings, uncoveredConditions: [], issues: [], rewrites: [] };
  }
  if (raw.length > maxUnits) {
    errors.push(`The plan has ${raw.length} units; the ceiling is ${maxUnits}.`);
  }

  const units: UnitSpec[] = [];
  const keys = new Set<string>();

  raw.forEach((entry, index) => {
    const where = `unit ${index + 1}`;
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      errors.push(`${where} is not an object.`);
      return;
    }
    const record = entry as Record<string, unknown>;

    for (const field of Object.keys(record)) {
      if (!ALLOWED_UNIT_FIELDS.has(field)) {
        errors.push(`${where} has an unknown field \`${field}\`.`);
      }
    }

    const key = String(record['key'] ?? '').trim();
    if (!/^[a-z0-9][a-z0-9-]{2,60}$/.test(key)) {
      errors.push(`${where} has an unusable key \`${key}\`; use a kebab-case slug.`);
      return;
    }
    if (keys.has(key)) {
      errors.push(`${where} repeats the key \`${key}\`.`);
      return;
    }
    keys.add(key);

    const kind = String(record['kind'] ?? '') as FactoryUnitKind;
    if (!PLANNABLE_KINDS.includes(kind)) {
      errors.push(`${key}: \`${kind}\` is not a kind a plan may create.`);
    }

    const objective = String(record['objective'] ?? '').trim();
    if (objective.length < 24) {
      errors.push(`${key}: the objective does not say enough for a worker to act on.`);
    }

    const acceptance = asStringArray(record['acceptance']);
    if (acceptance.length === 0) {
      errors.push(`${key}: no acceptance statements. A unit nobody can judge is not a unit.`);
    }

    const ownedPaths = asStringArray(record['ownedPaths']);
    if (ownedPaths.length === 0) {
      errors.push(`${key}: owns no paths, so the integrator cannot hold its diff to anything.`);
    }
    // Climbing, the approved scope and the forbidden list are graph questions,
    // asked once for every unit by `validateUnitGraph` below.

    const verification = asStringArray(record['verification']);
    for (const command of verification) {
      if (!changeRequest.verificationCommands.includes(command)) {
        errors.push(
          `${key}: \`${command}\` is not one of the repository's verification commands. A plan ` +
            'chooses from them; it does not invent them.',
        );
      }
    }

    const dependsOn = asStringArray(record['dependsOn']);

    const risk = String(record['risk'] ?? 'MEDIUM') as FactoryRiskClass;
    const modelClass = String(record['modelClass'] ?? 'FAST') as FactoryModelClass;

    units.push({
      key,
      kind: PLANNABLE_KINDS.includes(kind) ? kind : 'IMPLEMENTATION',
      title: String(record['title'] ?? key).slice(0, 200),
      objective,
      acceptance,
      ownedPaths,
      requiredContext: asStringArray(record['requiredContext']),
      verification,
      expectedArtifact: String(record['expectedArtifact'] ?? '').slice(0, 500),
      risk: (['LOW', 'MEDIUM', 'HIGH'] as string[]).includes(risk) ? risk : 'MEDIUM',
      criticalPath: record['criticalPath'] === true,
      // An objective routed to the strongest class (§109) holds every unit there, whatever the plan said.
      modelClass: modelClass === 'STRONGEST' || minimumModelClassOf(changeRequest.objective) === 'STRONGEST' ? 'STRONGEST' : 'FAST',
      dependsOn,
      serves: asStringArray(record['serves']),
    });
  });

  /*
   * The graph, asked of the one validator and rewritten where a deadlock can be
   * removed without inventing the plan. Run even when a unit already failed its
   * own checks, so the architect hears every error in one round trip.
   */
  const ctx = { mutationScope: changeRequest.mutationScope, forbiddenPaths: forbiddenHere };
  const rewritten = rewritePlanGraph(units, ctx);
  const rewriting = errors.length === 0;
  const finalUnits = rewriting ? rewritten.units : units;
  const verdict = rewriting ? rewritten.verdict : validateUnitGraph(units, ctx);
  const rewrites = rewriting ? rewritten.rewrites : [];
  for (const issue of verdict.issues) {
    // Not rewriting because of another error: a deadlock the factory would fix by
    // itself is not something to send the architect back for.
    if (!rewriting && issue.reason === 'MUTATION_OWNED_BY_DEPENDENT') continue;
    if (issue.fatal) errors.push(issue.detail);
    else warnings.push(issue.detail);
  }
  if (rewriting && rewritten.unresolved) {
    errors.push(
      'The factory could not rewrite this plan so that every unit can finish without one owning ' +
        'what another needs; restructure the units so no unit owns a file a unit it waits for must change.',
    );
  }
  // Only over a graph that is about to install: a refused plan has nothing to schedule.
  if (errors.length === 0) {
    const shaped = shapeSchedule(finalUnits);
    for (const rewrite of shaped.rewrites) warnings.push(`Rewritten: ${rewrite.detail}`);
    if (shaped.warning) warnings.push(shaped.warning);
  }
  for (const rewrite of rewrites) warnings.push(`Rewritten: ${rewrite.detail}`);

  const served = new Set(finalUnits.flatMap((unit) => unit.serves));
  const uncoveredConditions = changeRequest.acceptanceConditions
    .filter((condition) => condition.mandatory && !served.has(condition.id))
    .map((condition) => condition.id);

  return {
    ok: errors.length === 0,
    units: finalUnits,
    errors,
    warnings,
    uncoveredConditions,
    issues: verdict.issues,
    rewrites,
  };
}

/**
 * The schedule a validated graph actually implies, rather than the one the model said.
 *
 * Each round of a dependency chain is one implement-and-integrate round, and the
 * claim order (`orderCandidates`) puts `criticalPath` units first. That flag used
 * to be taken from the proposal verbatim, so lanes went to whatever side units the
 * model guessed were critical while the head of the longest chain waited. Here, in
 * place:
 *
 *   * every unit on a longest dependency chain is marked `criticalPath`, OR-ed
 *     with the model's flag (a flag the model set is never cleared);
 *   * the serial depth (rounds) is returned as a warning.
 *
 * The proposal's edges are installed exactly as given. An edge already implied by
 * the unit's other dependencies changes nothing the scheduler reads — promotion
 * waits on those same units anyway, `downstream_count` is a transitive set, and
 * the longest chain is a function of reachability — so removing one would be a
 * rewrite of the model's plan with no effect on cycle time.
 *
 * Assumes an acyclic graph with known keys, which `validatePlan` has established
 * before this runs. Exported for the test.
 */
export function shapeSchedule(units: UnitSpec[]): {
  serialDepth: number;
  rewrites: ScheduleRewrite[];
  warning: string | null;
} {
  const byKey = new Map(units.map((unit) => [unit.key, unit]));
  const depsOf = (unit: UnitSpec): string[] => [...new Set(unit.dependsOn)].filter((key) => byKey.has(key));

  const depth = new Map<string, number>();
  const depthOf = (key: string, trail: Set<string> = new Set()): number => {
    const known = depth.get(key);
    if (known !== undefined) return known;
    const unit = byKey.get(key);
    let rounds = 1;
    if (unit && !trail.has(key)) {
      trail.add(key);
      for (const dep of depsOf(unit)) rounds = Math.max(rounds, depthOf(dep, trail) + 1);
      trail.delete(key);
    }
    depth.set(key, rounds);
    return rounds;
  };
  const serialDepth = units.reduce((max, unit) => Math.max(max, depthOf(unit.key)), 0);

  // Walk back from every chain end at full depth through dependencies exactly one round shallower.
  const onLongest = new Set<string>();
  const stack = units.filter((unit) => depthOf(unit.key) === serialDepth).map((unit) => unit.key);
  while (stack.length > 0) {
    const key = stack.pop()!;
    if (onLongest.has(key)) continue;
    onLongest.add(key);
    const unit = byKey.get(key)!;
    for (const dep of depsOf(unit)) if (depthOf(dep) === depthOf(key) - 1) stack.push(dep);
  }
  const rewrites: ScheduleRewrite[] = [];
  // A single-round plan has no chain to prioritise; every unit starts at once.
  if (serialDepth > 1) {
    for (const unit of units) {
      if (!onLongest.has(unit.key) || unit.criticalPath) continue;
      unit.criticalPath = true;
      rewrites.push({
        action: 'MARK_CRITICAL_PATH',
        reason: 'LONGEST_CHAIN',
        from: unit.key,
        to: unit.key,
        paths: [],
        detail: `${unit.key} marked critical path: it lies on the longest chain of ${serialDepth} serial round(s).`,
      });
    }
  }

  for (const unit of units) {
    const own = rewrites.filter((rewrite) => rewrite.from === unit.key);
    if (own.length > 0) unit.scheduleRewrites = own;
  }

  if (serialDepth <= 1) return { serialDepth, rewrites, warning: null };
  const warning =
    `The plan runs in ${serialDepth} serial implement-and-integrate round(s); critical path: ` +
    `${units.filter((unit) => onLongest.has(unit.key)).map((unit) => unit.key).join(', ')}.`;
  return { serialDepth, rewrites, warning };
}

/**
 * What the planner's schedule is judged on, measured rather than asserted.
 *
 * `shapeSchedule` can only shorten a Factory campaign's DEVELOPMENT stage (first
 * commit → pull request opened, §115), and only when ready units outnumber free
 * lanes. The forge-wide DEVELOPMENT median mixes every merged pull request, most
 * of which no Factory planner touched, so it cannot say whether a planner change
 * moved anything. This reads the Factory campaigns' own share from a stored cycle
 * reading (`developmentByOrigin`, domain/engineeringCycle.ts) and compares it with
 * a target in minutes.
 *
 *   * MEASURED — at least one Factory campaign's cycle is in the reading;
 *     `withinTarget` is its median against the target.
 *   * NOT_MEASURED — none is (no Factory pull request shipped in the window, or
 *     the reading predates origins, or its pull requests carry no head branch).
 *     `withinTarget` is null: an absent measurement is never read as a pass or a
 *     fail (invariant 39), and the forge-wide figure is not substituted for it.
 */
export interface PlannerCycleReading {
  state: 'MEASURED' | 'NOT_MEASURED';
  targetMinutes: number;
  /** Factory campaign cycles whose DEVELOPMENT stage was measured. */
  samples: number;
  medianMinutes: number | null;
  p90Minutes: number | null;
  withinTarget: boolean | null;
  /** Cycles whose origin the reading could not tell; they are counted for no one. */
  unattributed: number;
  /** The forge-wide DEVELOPMENT median, shown beside — never instead of — the Factory share. */
  allOriginsMedianMinutes: number | null;
  /**
   * Whether this reading can speak to a planner change's effect at all, given
   * when that change landed (`changeLandedAt`):
   *
   *   * AFTER_CHANGE — the whole window starts at or after it: the only kind of
   *     reading that can show the change moved DEVELOPMENT.
   *   * BASELINE — the whole window ends before it: what the line did without
   *     the change. A baseline within target says the target was already met,
   *     never that the change met it.
   *   * SPANS_CHANGE — the window straddles it: mixed, attributable to neither.
   *   * NOT_ASSESSED — no landing time was given, so nothing is attributed.
   *
   * `withinTarget` is the measurement; this is what it may be cited as.
   */
  attribution: PlannerChangeAttribution;
  detail: string;
}

export type PlannerChangeAttribution = 'AFTER_CHANGE' | 'BASELINE' | 'SPANS_CHANGE' | 'NOT_ASSESSED';

/** Where a reading's window sits against a change's landing time (ISO-8601 UTC strings compare in order). */
export function plannerChangeAttribution(window: { from: string; to: string }, changeLandedAt?: string | null): PlannerChangeAttribution {
  if (!changeLandedAt) return 'NOT_ASSESSED';
  const landed = Date.parse(changeLandedAt);
  const from = Date.parse(window.from);
  const to = Date.parse(window.to);
  if (![landed, from, to].every(Number.isFinite)) return 'NOT_ASSESSED';
  if (from >= landed) return 'AFTER_CHANGE';
  if (to <= landed) return 'BASELINE';
  return 'SPANS_CHANGE';
}

const ATTRIBUTION_NOTE: Record<PlannerChangeAttribution, string> = {
  AFTER_CHANGE: '',
  BASELINE: ' This reading predates the change and is its baseline: it cannot show the change\'s effect.',
  SPANS_CHANGE: ' This reading spans the change and cannot be attributed to it or to the line without it.',
  NOT_ASSESSED: '',
};

export function plannerCycleReading(
  reading: Pick<CycleReading, 'from' | 'to' | 'stages' | 'cycles' | 'developmentByOrigin'>,
  targetMinutes: number,
  options: { changeLandedAt?: string | null } = {},
): PlannerCycleReading {
  const toMinutes = (h: number | null | undefined): number | null =>
    h === null || h === undefined ? null : Math.round(h * 600) / 10;
  const byOrigin = reading.developmentByOrigin;
  const factory = byOrigin?.FACTORY ?? { samples: 0, medianHours: null, p90Hours: null };
  const unattributed = byOrigin ? byOrigin.UNKNOWN.samples : reading.cycles.length;
  const allOriginsMedianMinutes = toMinutes(reading.stages.DEVELOPMENT?.medianHours ?? null);
  const window = `${reading.from}..${reading.to}`;
  const attribution = plannerChangeAttribution(reading, options.changeLandedAt);
  if (factory.samples === 0 || factory.medianHours === null) {
    return {
      state: 'NOT_MEASURED',
      targetMinutes,
      samples: 0,
      medianMinutes: null,
      p90Minutes: null,
      withinTarget: null,
      unattributed,
      allOriginsMedianMinutes,
      attribution,
      detail:
        `No Factory campaign cycle was measured in ${window}` +
        (unattributed > 0 ? ` (${unattributed} cycle(s) carried no head branch to attribute)` : '') +
        `; the planner's effect on DEVELOPMENT against ${targetMinutes} min is not established by this reading.`,
    };
  }
  const medianMinutes = toMinutes(factory.medianHours)!;
  const withinTarget = medianMinutes <= targetMinutes;
  return {
    state: 'MEASURED',
    targetMinutes,
    samples: factory.samples,
    medianMinutes,
    p90Minutes: toMinutes(factory.p90Hours),
    withinTarget,
    unattributed,
    allOriginsMedianMinutes,
    attribution,
    detail:
      `Factory campaign DEVELOPMENT median ${medianMinutes} min over ${factory.samples} cycle(s) in ${window}, ` +
      `${withinTarget ? 'within' : 'over'} the ${targetMinutes} min target` +
      (allOriginsMedianMinutes === null ? '.' : ` (all origins: ${allOriginsMedianMinutes} min).`) +
      ATTRIBUTION_NOTE[attribution],
  };
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string').map((item) => item.trim());
}

/* ------------------------------------------------------------------------- */
/* Installing                                                                 */
/* ------------------------------------------------------------------------- */

export interface InstallResult {
  created: number;
  existing: number;
  promoted: number;
  cycle: string[] | null;
}

/**
 * Write a validated plan into the campaign.
 *
 * Idempotent by unit key, so a tick that runs twice, a resumed planner and a
 * crash between the units and their edges all converge on the same graph rather
 * than forking it. The cycle check runs again over the *installed* rows, because
 * a repair unit added later could close a loop the original plan did not have.
 */
export async function installPlan(
  campaignId: string,
  units: UnitSpec[],
  options: { priorityBase?: number; rewrites?: FactoryPlanRewrite[] } = {},
): Promise<InstallResult> {
  let created = 0;
  let existing = 0;

  /*
   * The same validator again, over exactly what is about to become rows. Every
   * caller ran `validatePlan` first; this is what makes a caller that did not —
   * or a retry carrying the proposal rather than the validation — unable to
   * install a graph a worker could never finish. Refused whole, before a row.
   */
  const campaign = await getCampaign(campaignId);
  const changeRequest = campaign ? await getChangeRequest(campaign.changeRequestId) : null;
  if (changeRequest) {
    // The same derivation `validatePlan` uses, so the two cannot disagree.
    const verdict = validateUnitGraph(units, {
      mutationScope: changeRequest.mutationScope,
      forbiddenPaths: forbiddenPathsFor(changeRequest.repository),
    });
    const fatal = verdict.issues.filter((issue) => issue.fatal);
    if (fatal.length > 0) {
      throw new FactoryError(
        `The plan cannot be installed: ${fatal.map((issue) => `${issue.reason} — ${issue.detail}`).join(' ')}`,
        { issues: fatal },
      );
    }
  }


  for (const spec of units) {
    const { unit, created: isNew } = await ensureUnit({
      campaignId,
      unitKey: spec.key,
      kind: spec.kind,
      role: spec.kind === 'INTERFACE' ? 'IMPLEMENTER' : 'IMPLEMENTER',
      title: spec.title,
      objective: spec.objective,
      acceptance: spec.acceptance,
      ownedPaths: spec.ownedPaths,
      requiredContext: spec.requiredContext,
      verification: spec.verification,
      expectedArtifact: spec.expectedArtifact,
      risk: spec.risk,
      criticalPath: spec.criticalPath,
      priority: (options.priorityBase ?? 5) + (spec.criticalPath ? 2 : 0),
      modelClass: spec.modelClass,
      maxAttempts: spec.risk === 'HIGH' ? 4 : 3,
      state: 'BLOCKED',
    });
    if (isNew) {
      created += 1;
      await recordFactoryEvent({
        campaignId,
        unitId: unit.id,
        kind: FACTORY_EVENT_KINDS.unitPlanned,
        evidenceClass: 'MEASURED',
        detail: {
          unitKey: spec.key,
          kind: spec.kind,
          ownedPaths: spec.ownedPaths,
          dependsOn: spec.dependsOn,
          serves: spec.serves,
          criticalPath: spec.criticalPath,
        },
      });
    } else {
      existing += 1;
    }
  }

  for (const spec of units) {
    const unit = await getUnitByKey(campaignId, spec.key);
    if (!unit) continue;
    for (const dependencyKey of spec.dependsOn) {
      const dependency = await getUnitByKey(campaignId, dependencyKey);
      if (!dependency) continue;
      await addDependency(campaignId, unit.id, dependency.id, `${spec.key} needs ${dependencyKey}`);
    }
  }

  /*
   * What the factory changed about the proposal, recorded once per change and
   * idempotent by the ledger itself rather than by whether units existed — a
   * crash between the units and these rows is finished by the next call.
   */
  const allRewrites: FactoryPlanRewrite[] = [
    ...(options.rewrites ?? []),
    ...units.flatMap((spec) => spec.scheduleRewrites ?? []),
  ];
  const recorded = new Set(
    allRewrites.length === 0
      ? []
      : (await listFactoryEvents(campaignId, { kinds: [FACTORY_EVENT_KINDS.planRewritten] })).map(
          (event) =>
            `${String(event.detail['action'])}:${String(event.detail['from'])}:${String(event.detail['to'])}:` +
            `${[...((event.detail['paths'] as string[] | undefined) ?? [])].sort().join(',')}`,
        ),
  );
  {
    for (const rewrite of allRewrites.filter(
      (r) => !recorded.has(`${r.action}:${r.from}:${r.to}:${[...r.paths].sort().join(',')}`),
    )) {
      await recordFactoryEvent({
        campaignId,
        kind: FACTORY_EVENT_KINDS.planRewritten,
        evidenceClass: 'DERIVED',
        detail: {
          action: rewrite.action,
          reason: rewrite.reason,
          from: rewrite.from,
          to: rewrite.to,
          paths: rewrite.paths,
          detail: rewrite.detail,
        },
      });
    }
  }

  await refreshDownstreamCounts(campaignId);

  const cycle = await findDependencyCycle(campaignId);
  if (cycle) return { created, existing, promoted: 0, cycle };

  const promoted = await promoteReadyUnits(campaignId);
  for (const unit of promoted) {
    await recordFactoryEvent({
      campaignId,
      unitId: unit.id,
      kind: FACTORY_EVENT_KINDS.unitReady,
      evidenceClass: 'MEASURED',
      detail: { unitKey: unit.unitKey, reason: 'dependencies integrated' },
    });
  }

  return { created, existing, promoted: promoted.length, cycle: null };
}
