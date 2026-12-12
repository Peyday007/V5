/**
 * One project's industry kernel step, for the tick.
 *
 * ---------------------------------------------------------------------------
 * Derived on the tick, never hooked to a moment
 * ---------------------------------------------------------------------------
 *
 * Everything here is re-derived from rows on every pass: a hook fixes one
 * entrance and a derivation reaches every entrance plus everything already
 * stranded. A tick that dies halfway leaves rows the next one reads correctly,
 * and two instances running it produce one round, because the arbiter is a
 * unique index rather than a check-then-write.
 *
 * ---------------------------------------------------------------------------
 * Two authorities, and each one's off switch stops only its own rounds
 * ---------------------------------------------------------------------------
 *
 * Growing Brain's map of the economy is a standing capability, not a cash
 * sprint's (W-1, docs/INTELLIGENCE-RECOVERY-2026-11-14.md). So a pass runs
 * under one of two authorities:
 *
 * - **SPRINT** — an ACTIVE Cash Mode sprint. Its rounds are filed under the
 *   sprint, carry its objective, ask every purpose, and stop when a person
 *   winds the sprint down (`launchableUnderCashMode`).
 * - **STANDING** — no active sprint, and a live standing research grant other
 *   than the sprint's own (§80's grant shape). Its rounds are filed with no
 *   sprint (`cash_mode_id` NULL, migration 150), carry the neutral standing
 *   context line, and ask the structural questions and the opening search
 *   (`STANDING_PURPOSES`, GB2): what a standing search finds is filed with no
 *   sprint (migration 171) by the `harvest` this pass runs where the project
 *   holds no sprint row. Revoking or letting that grant expire is what stops it. The sprint's
 *   own grant never counts here, because a person winding the sprint down has
 *   said to stop the discovery that grant carried. It runs only in a project
 *   that already holds economic work — a sprint row, a map, or a live money
 *   goal — or whose administrator explicitly granted standing commercial
 *   discovery. Generic research authority cannot start an empty economy map.
 *
 * Absorbing runs whatever the authority says: filing what research already
 * found is not new discovery, the spending happened when it ran.
 *
 * ---------------------------------------------------------------------------
 * Bounded by concurrency and by database pressure, and by nothing else
 * ---------------------------------------------------------------------------
 *
 * There is no lifetime quota (§24). How many questions may be open at once is
 * `kernelConcurrency`: a floor plus the research surfaces sitting idle,
 * capped by the grant the rounds launch under. Under database pressure (§63)
 * the sprint kernel keeps running, as the tick has always let it, and the
 * standing kernel opens nothing: it is optional work whose output nobody is
 * waiting on this minute. The pressure reading is read here, never changed.
 */
import { getCashMode } from '../../repos/cashMode.ts';
import { listCapitalForProject, openIndustryRoundsByCandidate } from '../../repos/industry.ts';
import { listGoals, liveGoalNamed } from '../../repos/russellAuthority.ts';
import { listWorkstreams } from '../../repos/register.ts';
import { databasePressure } from '../../db/pressure.ts';
import { discoveryAllowed } from '../cash/lifecycle.ts';
import { harvest, SEARCH_BUCKETS } from '../cash/discovery.ts';
import { yieldBalance } from '../cash/discoveryYield.ts';
import { MAX_GAP_ROUNDS, deepens, standingCarriedGaps } from '../../domain/discoveryDeepening.ts';
import { CASH_DISCOVERY_AUTHORITY_NAME } from '../cash/discoveryAuthority.ts';
import { RESEARCH_WORK_CLASS } from '../russell/launch.ts';
import {
  allocate,
  kernelConcurrency,
  NO_SIGNALS,
  type Ask,
  type SubjectSignals,
} from './allocate.ts';
import { absorb, backfillClaimFacts, mapPricedPayers, openAsks, type Absorbed, type OpenedRound } from './expand.ts';
import { graphSnapshot, type GraphSnapshot } from './graph.ts';
import { hasEconomicContext, standingCommercialScope } from './standingScope.ts';
import { getActiveSystemCommercialDiscoveryGrant, isSystemCommercialDiscoveryProject } from './systemCommercialAuthority.ts';
import type { CashMode, IndustryRoundPurpose, RussellGoal } from '../../domain/types.ts';
import type { Workstream } from '../../domain/register.ts';

export interface KernelPass {
  /** Rounds opened this pass, each carrying why the allocator chose it. */
  opened: OpenedRound[];
  /** What the finished rounds established. */
  absorbed: Absorbed;
  /** Considered and not asked, with the reason. Reported, never acted on. */
  declined: { subject: string; why: string }[];
  /** The map as it stood when the decision was made. */
  nodes: number;
  openRounds: number;
  /** Which authority this pass ran under; null when none allowed opening. */
  basis?: KernelBasis | null;
  /** The asks chosen, with their score parts, before they were opened. */
  asks?: Ask[];
  /** §82 transfer asks chosen this pass (W-8): a held precedent's design carried to another population. */
  transfers?: Ask[];
  /** What failed this pass, in words. A failure in one step no longer stops the others. */
  failures?: string[];
  /** Facts for the construction filed this pass from claims research already held (F3). */
  backfilled?: number;
  /** Buyer populations put on the map this pass from priced openings' payers (`mapPricedPayers`). */
  payersMapped?: number;
  /** Arrangements the standing library pass stored or refreshed this pass, with no goal behind them. */
  libraryStored?: number;
  /** Openings this pass's own `harvest` filed with no sprint row (GB2); runDiscovery harvests a sprint's. */
  harvested?: number;
}

export type KernelBasis = 'SPRINT' | 'STANDING';

/** What may open kernel rounds in a project, and under whose name. */
export interface KernelAuthority {
  allowed: boolean;
  basis: KernelBasis | null;
  /** The sprint row rounds are filed under; null under the standing grant. */
  cashModeId: string | null;
  /** The sprint's objective; null under the standing grant (neutral wording). */
  objective: string | null;
  /** The concurrency of the grant the rounds launch under; null when unknown. */
  grantCap: number | null;
  /** Which purposes this authority asks. */
  purposes: readonly IndustryRoundPurpose[] | undefined;
  /** Whether the live grant explicitly covers starting an empty economy map. */
  commercialBootstrap?: boolean;
  /** In words, always naming what would change the answer. */
  reason: string;
}

/**
 * What the standing authority asks: the structural questions, and — since GB2
 * (2026-12-05) — the opening search. Discovery is the Brain's, not a sprint's
 * (§34): a standing SCAN is worded neutrally (where money is made in the
 * subject, through any mechanism and in any market), and `harvest` files what
 * it finds with no sprint. CAPITAL stays the sprint's: it decomposes an opening
 * a sprint already holds.
 */
export const STANDING_PURPOSES: readonly IndustryRoundPurpose[] = Object.freeze(['BOOTSTRAP', 'MAP', 'SCAN']);
const SYSTEM_PROJECT_CASH_MODE = 'The dedicated commercial discovery project requires a goal-free project without Cash Mode.';

const NOTHING_ABSORBED: Absorbed = { nodes: [], constraints: [], capital: [], settled: [], refused: [] };

const EMPTY: KernelPass = {
  opened: [],
  absorbed: NOTHING_ABSORBED,
  declined: [],
  nodes: 0,
  openRounds: 0,
  basis: null,
};

/**
 * The live standing research grant the world map may run under: STANDING,
 * ACTIVE, started, unexpired, allowing RESEARCH, and not the sprint's own.
 */
export function standingWorldGrant(goals: readonly RussellGoal[], now: string): RussellGoal | null {
  return (
    goals.find((goal) => liveStandingResearchGrant(goal, now) && goal.name !== CASH_DISCOVERY_AUTHORITY_NAME) ?? null
  );
}

function liveStandingResearchGrant(goal: RussellGoal, now: string): boolean {
  return (goal.purpose ?? 'STANDING') === 'STANDING' &&
    goal.state === 'ACTIVE' &&
    goal.startsAt <= now &&
    (!goal.expiresAt || goal.expiresAt > now) &&
    goal.allowedWork.includes(RESEARCH_WORK_CLASS);
}

async function readKernelStandingScope(projectId: string, now: string, resolvedGrant?: RussellGoal) {
  if (await isSystemCommercialDiscoveryProject(projectId)) {
    const system = await getActiveSystemCommercialDiscoveryGrant(projectId);
    const grant = system && liveStandingResearchGrant(system, now) &&
      (!resolvedGrant || resolvedGrant.id === system.id) ? system : null;
    return { grant, scope: { authorized: grant !== null, required: true } };
  }
  const history = await listGoals(projectId);
  const standing = standingWorldGrant(history, now);
  const grant = standing && resolvedGrant
    ? history.find((goal) => goal.id === resolvedGrant.id && liveStandingResearchGrant(goal, now)) ?? null
    : standing;
  return { grant, scope: await standingCommercialScope(projectId, history, grant) };
}

/** Whether a goal is live: not archived, cancelled or paused. */
function liveGoal(goal: Workstream): boolean {
  return !goal.archivedAt && !goal.cancelledAt && !goal.pausedAt;
}

/**
 * Which authority, if any, may open kernel rounds in this project now.
 *
 * `mode` and `goals` may be passed by a caller that has already read them.
 */
export async function kernelAuthority(
  projectId: string,
  input: { mode?: CashMode | null; now?: string } = {},
): Promise<KernelAuthority> {
  const now = input.now ?? new Date().toISOString();
  const mode = input.mode !== undefined ? input.mode : await getCashMode(projectId);
  if (mode && await isSystemCommercialDiscoveryProject(projectId)) {
    return {
      allowed: false,
      basis: null,
      cashModeId: null,
      objective: null,
      grantCap: null,
      purposes: undefined,
      reason: SYSTEM_PROJECT_CASH_MODE,
    };
  }
  if (mode?.state === 'ACTIVE') {
    const grant = await liveGoalNamed(projectId, CASH_DISCOVERY_AUTHORITY_NAME);
    return {
      allowed: true,
      basis: 'SPRINT',
      cashModeId: mode.id,
      objective: mode.objective,
      grantCap: grant?.maxConcurrent ?? null,
      purposes: undefined,
      reason: 'Cash Mode is active.',
    };
  }
  const { grant, scope } = await readKernelStandingScope(projectId, now);
  if (scope.required && !scope.authorized) {
    return {
      allowed: false,
      basis: null,
      cashModeId: null,
      objective: null,
      grantCap: null,
      purposes: undefined,
      reason: 'Continuing this neutral economy map requires live standing commercial discovery authority.',
    };
  }
  if (!grant) {
    const sprint = mode ? `${(await discoveryAllowed(projectId)).reason} ` : '';
    return {
      allowed: false,
      basis: null,
      cashModeId: null,
      objective: null,
      grantCap: null,
      purposes: undefined,
      reason:
        `${sprint}No standing research grant other than the sprint's own is live, so nothing may be ` +
        'spent mapping the economy here; a person granting one resumes it.',
    };
  }
  return {
    allowed: true,
    basis: 'STANDING',
    cashModeId: null,
    objective: null,
    grantCap: grant.maxConcurrent,
    purposes: STANDING_PURPOSES,
    commercialBootstrap: scope.authorized,
    reason: `The standing research grant "${grant.name}" (${grant.id}) authorizes growing the map with no sprint.`,
  };
}

/** How long a project whose back-fill filed nothing waits before it is read again (F3). */
export const BACKFILL_EVERY_MS = 15 * 60_000;
const backfillIdleAt = new Map<string, number>();
/** For tests: forget when each project's back-fill last found nothing. */
export function resetBackfillIdle(): void {
  backfillIdleAt.clear();
}

/**
 * Why a pass returns at once for this project — before absorbing and before
 * the back-fill — or null when it goes on. Read-only; the census reports it.
 *
 * Cheap for the many projects with no economic work at all: no sprint row,
 * no map, no round still to absorb, and no grant for a neutral bootstrap.
 */
export async function kernelSkips(projectId: string, mode: CashMode | null): Promise<string | null> {
  if (mode) return await isSystemCommercialDiscoveryProject(projectId) ? SYSTEM_PROJECT_CASH_MODE : null;
  const { grant, scope } = await readKernelStandingScope(projectId, new Date().toISOString());
  const nothingToAbsorb = async () => (await openIndustryRoundsByCandidate(projectId)).size === 0;
  if (scope.required && !scope.authorized) {
    return (await nothingToAbsorb())
      ? 'the neutral economy map requires live standing commercial discovery authority'
      : null;
  }
  if (!grant) {
    // Two reads for the ordinary project: no sprint, no grant, nothing still running.
    if (await nothingToAbsorb()) return 'no cash mode row, no standing world grant, and no open industry round to absorb';
  } else if (!scope.authorized && !(await hasEconomicContext(projectId, mode)) && (await nothingToAbsorb())) {
    return 'no cash mode row; a standing grant is live but the project has no map, no money goal, no open round and no explicit standing commercial discovery scope';
  }
  return null;
}

export async function runIndustryKernel(projectId: string, onPhase?: (phase: string) => void): Promise<KernelPass> {
  onPhase?.('eligibility');
  const mode = await getCashMode(projectId);
  if ((await kernelSkips(projectId, mode)) !== null) return EMPTY;

  /*
   * Absorb first, deliberately: what a settled round filed changes what the
   * allocator sees, and allocating first would make every discovery a tick late.
   * A finding that will not absorb must not stop the map growing (2026-11-02).
   */
  const failures: string[] = [];
  /*
   * File what the standing opening searches found (GB2). A project with a
   * sprint row is harvested by `runDiscovery`; one with none never reached
   * `harvest`, so a standing SCAN's openings would have been asked and never
   * filed. Here, before absorbing, for the same reason absorbing comes first:
   * a round settles on the openings filed from it. `harvest` itself refuses
   * with no sprint row and no live standing grant.
   */
  let harvested = 0;
  let standingHarvestPending = false;
  if (!mode) {
    onPhase?.('harvest');
    try {
      const harvestLimit = 10;
      harvested = (await harvest({ projectId, limit: harvestLimit })).length;
      standingHarvestPending = harvested >= harvestLimit;
    } catch (error) {
      standingHarvestPending = true;
      failures.push(`harvest: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  onPhase?.('absorb');
  let absorbed: Absorbed;
  try {
    absorbed = await absorb({ projectId, deferScanSettlement: standingHarvestPending });
  } catch (error) {
    failures.push(`absorb: ${error instanceof Error ? error.message : String(error)}`);
    absorbed = NOTHING_ABSORBED;
  }

  /*
   * File construction facts from claims research already holds (F3), in a
   * small batch, under either authority or none: it is absorbing, not new
   * discovery. Optional work, so it yields to database pressure (§63), and a
   * failure is reported and never stops the pass. At most once per
   * `BACKFILL_EVERY_MS` per project while it files nothing, so a project with
   * nothing left to file does not reread its cards every tick.
   */
  let backfilled = 0;
  let payersMapped = 0;
  const lastEmpty = backfillIdleAt.get(projectId);
  if (databasePressure().state !== 'SHEDDING' && (lastEmpty === undefined || Date.now() - lastEmpty >= BACKFILL_EVERY_MS)) {
    /*
     * First, a priced opening whose payer no buyer type names becomes one, so
     * the back-fill below can file its price this very pass (2026-11-15:
     * production's 49 priced payers matched none of its 11 buyer types).
     */
    onPhase?.('payer mapping');
    try {
      const mapped = await mapPricedPayers(projectId);
      payersMapped = mapped.created.length;
      failures.push(...mapped.failures.map((one) => `map payer: ${one}`));
    } catch (error) {
      failures.push(`map payers: ${error instanceof Error ? error.message : String(error)}`);
    }
    onPhase?.('fact backfill');
    try {
      const pass = await backfillClaimFacts(projectId);
      backfilled = pass.filed.length + pass.refiled.length;
      if (backfilled === 0 && payersMapped === 0) backfillIdleAt.set(projectId, Date.now());
      else backfillIdleAt.delete(projectId);
    } catch (error) {
      failures.push(`backfill: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /*
   * Grow the arrangement library from the map with no goal behind it (owner,
   * 2026-11-24): composition, not discovery, so it runs under either authority
   * or none, yields to pressure inside, and never stops the pass.
   */
  onPhase?.('library composition');
  let libraryStored = 0;
  try {
    const { standingLibraryPass } = await import('../cash/arrangementLibrary.ts');
    const library = await standingLibraryPass(projectId);
    libraryStored = library.created + library.updated;
  } catch (error) {
    failures.push(`library: ${error instanceof Error ? error.message : String(error)}`);
  }

  onPhase?.('map snapshot');
  const snapshot = await graphSnapshot(projectId);
  const counts = {
    nodes: snapshot.nodes.filter((one) => one.retiredAt === null).length,
    openRounds: snapshot.rounds.filter((one) => one.state === 'OPEN').length,
  };
  onPhase?.('authority');
  const authority = await kernelAuthority(projectId, { mode });
  if (!authority.allowed) {
    return {
      opened: [],
      absorbed,
      declined: [{ subject: 'every subject on the map', why: authority.reason }],
      ...counts,
      basis: null,
      failures,
      backfilled,
      payersMapped,
      libraryStored,
      harvested,
    };
  }
  if (authority.basis === 'STANDING') {
    if (!authority.commercialBootstrap && !(await hasEconomicContext(projectId, mode, counts.nodes))) {
      return { ...EMPTY, absorbed, ...counts, failures, backfilled, payersMapped, libraryStored, harvested };
    }
    if (databasePressure().state === 'SHEDDING') {
      return {
        opened: [],
        absorbed,
        declined: [
          {
            subject: 'every subject on the map',
            why:
              'The database is shedding optional work (§63), and the standing map is optional: ' +
              'it opens again on the first tick at NORMAL.',
          },
        ],
        ...counts,
        basis: 'STANDING',
        failures,
        backfilled,
        payersMapped,
        libraryStored,
        harvested,
      };
    }
  }

  onPhase?.('allocation');
  const cap = kernelConcurrency({ spare: await spareSurfaces(projectId), grantCap: authority.grantCap });
  const plan = await planFrom(snapshot, { cap, purposes: authority.purposes, standing: authority.basis === 'STANDING' });
  /*
   * The §82 transfer (W-8), under either authority and with no live goal: a
   * design a held opening shows working, carried to a buyer population on the
   * map that is not its own, asked as a hypothesis. In the slots the plan
   * leaves free; while none is open, one slot is held for one, taken from the
   * plan's lowest-ranked ask — the same reservation role questions get.
   */
  onPhase?.('transfer');
  let planned = plan.asks;
  let transfers: Ask[] = [];
  try {
    const { precedentsIn, transferAsks, transferOfBucket } = await import('./transfer.ts');
    const precedents = await precedentsIn(snapshot);
    if (precedents.length > 0) {
      const free = cap - counts.openRounds - planned.length;
      const transferOpen = snapshot.rounds.some((one) => one.state === 'OPEN' && transferOfBucket(one.bucketId) !== null);
      const reserve = !transferOpen && free <= 0 && planned.length >= 2 && counts.openRounds + 1 <= cap;
      transfers = transferAsks({ snapshot, precedents, limit: reserve ? 1 : free });
      if (reserve && transfers.length > 0) planned = planned.slice(0, Math.max(0, cap - counts.openRounds - 1));
    }
  } catch (error) {
    failures.push(`transfer: ${error instanceof Error ? error.message : String(error)}`);
  }
  onPhase?.('open rounds');
  let opened: OpenedRound[] = [];
  try {
    opened = await openAsks({
      projectId,
      asks: [...transfers, ...planned],
      snapshot,
      filing: { cashModeId: authority.cashModeId, objective: authority.objective },
      cap,
    });
  } catch (error) {
    failures.push(`open: ${error instanceof Error ? error.message : String(error)}`);
  }

  return {
    opened,
    absorbed,
    declined: plan.declined,
    ...counts,
    basis: authority.basis,
    asks: planned,
    transfers,
    failures,
    backfilled,
    payersMapped,
    libraryStored,
    harvested,
  };
}

/**
 * The allocation for one snapshot, with the free slots counted from it.
 *
 * Exported separately from the pass that acts on it so that a person — or a
 * test — can ask *what would Brain do next* without anything being created.
 * The signals (goals reaching each subject, unpriced positions) are read here
 * so the plan a person reads is the plan the pass would make.
 */
export async function planFrom(
  snapshot: GraphSnapshot,
  options: { cap?: number; purposes?: readonly IndustryRoundPurpose[]; signals?: SubjectSignals; standing?: boolean } = {},
): Promise<{ asks: Ask[]; declined: { subject: string; why: string }[] }> {
  const openRounds = snapshot.rounds.filter((one) => one.state === 'OPEN').length;
  const capital = await listCapitalForProject(snapshot.projectId);
  const cap = options.cap ?? kernelConcurrency({ spare: 0, grantCap: null });
  return allocate({
    snapshot,
    slots: Math.max(0, cap - openRounds),
    capitalDecomposed: new Set(capital.map((one) => one.opportunityId)),
    signals: options.signals ?? (await subjectSignals(snapshot)),
    purposes: options.purposes,
    standing: options.standing,
  });
}

/** Idle research surfaces this project may use; null when unreadable (lifts nothing). */
async function spareSurfaces(projectId: string): Promise<number | null> {
  try {
    const { cashSpareSurfaces } = await import('../cash/researchRoom.ts');
    return await cashSpareSurfaces(projectId);
  } catch {
    return null;
  }
}

/** Recheck the standing scope when compiling or launching an industry round. */
export async function mayRunStandingIndustry(
  projectId: string,
  rootQuestion: boolean,
  resolvedGrant?: RussellGoal,
): Promise<boolean> {
  const { grant, scope } = await readKernelStandingScope(projectId, new Date().toISOString(), resolvedGrant);
  if (!grant) return false;
  return scope.authorized || (!scope.required && (!rootQuestion || await hasEconomicContext(projectId)));
}

/**
 * What the allocator reads beside the snapshot: which live goals reach each
 * subject, and how many facts leave the positions in each subject's subtree
 * unpriced. A failure reads as no signal — never as a favourable one.
 */
export async function subjectSignals(snapshot: GraphSnapshot): Promise<SubjectSignals> {
  if (snapshot.nodes.length === 0) return NO_SIGNALS;
  const goalsReaching = new Map<string, number>();
  const goalReachedAt = new Map<string, string>();
  try {
    const { interpretIntent } = await import('./construction/intent.ts');
    const { subtreeFor } = await import('./construction/service.ts');
    const goals = (await listWorkstreams({ projectIds: [snapshot.projectId] })).filter(
      (goal) => goal.projectId === snapshot.projectId && liveGoal(goal),
    );
    for (const goal of goals) {
      const text = [goal.title, goal.intent, goal.outcome].filter(Boolean).join(' ');
      const industry = interpretIntent(text).industry;
      for (const node of subtreeFor(snapshot.nodes, industry)) {
        goalsReaching.set(node.id, (goalsReaching.get(node.id) ?? 0) + 1);
        const held = goalReachedAt.get(node.id);
        if (!held || goal.createdAt > held) goalReachedAt.set(node.id, goal.createdAt);
      }
    }
  } catch {
    /* no goal signal */
  }
  return { goalsReaching, goalReachedAt, unpriced: await unpricedBySubject(snapshot), ...(await deepeningSignals(snapshot)) };
}

/** Opening states past a bare signal: the card is complete or better, so somebody's payment is evidenced. */
const USEFUL_OPENING_STATES = new Set(['EVIDENCE_CARD', 'READY', 'EXECUTING', 'DELIVERING', 'COLLECTED']);

/**
 * GB2 deepening, read beside the snapshot: per subject, its last settled
 * opening search, whether it deepens (`deepens`: finished and filed something,
 * or left a mandatory requirement unresolved, `roundGaps`), and what its
 * searches yielded, ranked through `yieldBalance` exactly as a goal's ways of
 * looking are. A failure reads as nothing to deepen — never as a favourable signal.
 */
export async function deepeningSignals(snapshot: GraphSnapshot): Promise<Pick<SubjectSignals, 'deepen' | 'yields'>> {
  const standingScans = snapshot.rounds.filter((round) => round.cashModeId === null && round.purpose === 'SCAN');
  if (standingScans.length === 0) return {};
  try {
    const listed = new Set(SEARCH_BUCKETS.map((one) => one.id));
    const last = new Map<string, (typeof snapshot.rounds)[number]>();
    for (const round of standingScans) {
      if (!round.nodeId || !round.bucketId || !listed.has(round.bucketId) || round.state === 'OPEN') continue;
      const held = last.get(round.nodeId);
      const at = (one: typeof round) => one.harvestedAt ?? one.openedAt;
      if (!held || at(round) > at(held)) last.set(round.nodeId, round);
    }
    const harvested = [...last.values()]
      .filter((one) => one.state === 'HARVESTED')
      .sort((a, b) => (b.harvestedAt ?? '').localeCompare(a.harvestedAt ?? ''));
    const { roundGaps } = await import('../research/goalContinuation.ts');
    const gaps = await roundGaps(harvested.map((one) => one.candidateId));

    // Compare a named gap with the preceding harvested rounds for its own
    // subject and mechanism. Round numbers count work, not repetitions of a
    // particular requirement. Keep the existing bounded gap reads and only
    // consult history when the current packet could exhaust a gap.
    const historySize = MAX_GAP_ROUNDS - 1;
    const histories = new Map<string, typeof standingScans>();
    for (const round of standingScans) {
      if (!round.nodeId || round.state !== 'HARVESTED') continue;
      const current = last.get(round.nodeId);
      if (!current || current.round < MAX_GAP_ROUNDS || !gaps.has(current.candidateId) ||
          round.bucketId !== current.bucketId || round.round >= current.round) continue;
      const history = histories.get(current.candidateId) ?? [];
      history.push(round);
      history.sort((a, b) => b.round - a.round);
      if (history.length > historySize) history.pop();
      histories.set(current.candidateId, history);
    }
    const previousGaps = await roundGaps(harvested.flatMap((round) => {
      const history = histories.get(round.candidateId);
      return history?.length === historySize ? history.map((one) => one.candidateId) : [];
    })).catch(() => new Map<string, string[]>());
    const deepen = new Map<string, { bucketId: string; gaps: readonly string[] }>();
    for (const [nodeId, round] of last) {
      const current = gaps.get(round.candidateId) ?? [];
      const previous = (histories.get(round.candidateId) ?? []).map((one) => previousGaps.get(one.candidateId) ?? []);
      const left = standingCarriedGaps(current, previous);
      if (deepens(round, left)) deepen.set(nodeId, { bucketId: round.bucketId!, gaps: left });
    }
    // What each subject's searches yielded, as `discoveryYield` rows keyed by subject, through `yieldBalance`.
    const rows = new Map<string, { key: string; rounds: number; failedRounds: number; fragments: number; openings: number; useful: number; qualified: number; duplicates: number }>();
    for (const round of standingScans) {
      if (!round.nodeId) continue;
      const row = rows.get(round.nodeId) ?? { key: round.nodeId, rounds: 0, failedRounds: 0, fragments: 0, openings: 0, useful: 0, qualified: 0, duplicates: 0 };
      row.rounds += 1;
      if (round.state === 'ABANDONED') row.failedRounds += 1;
      rows.set(round.nodeId, row);
    }
    for (const opening of snapshot.opportunities) {
      if (opening.cashModeId !== null) continue;
      const row = opening.industryNodeId ? rows.get(opening.industryNodeId) : undefined;
      if (!row) continue;
      if (opening.duplicateOfId) row.duplicates += 1;
      else {
        row.openings += 1;
        if (USEFUL_OPENING_STATES.has(opening.state)) row.useful += 1;
      }
    }
    const balance = yieldBalance({ byMethod: [...rows.values()], bySource: [] });
    const exploit = new Set(balance.exploit);
    const yields = new Map([...rows.values()].map((row) => [row.key, { openings: row.openings, useful: row.useful, exploit: exploit.has(row.key) }]));
    return { deepen, yields };
  } catch {
    return {};
  }
}

/**
 * Distinct unpriced fact keys over the open positions of each root's subtree,
 * credited to every subject in it. The construction engine is pure but not
 * cheap, so the reading is kept until the map, its constraints or its openings
 * change.
 */
async function unpricedBySubject(snapshot: GraphSnapshot): Promise<Map<string, number>> {
  const fingerprint = [
    snapshot.nodes.length,
    snapshot.nodes.reduce((newest, one) => (one.updatedAt > newest ? one.updatedAt : newest), ''),
    snapshot.constraints.length,
    snapshot.opportunities.length,
  ].join('|');
  const held = unpricedMemo.get(snapshot.projectId);
  if (held && held.fingerprint === fingerprint) return held.reading;
  const reading = new Map<string, number>();
  try {
    const { assembleEvidence, evidenceFromMap, subtreeFor } = await import('./construction/service.ts');
    const { heldFromRows, openWorld } = await import('./construction/openWorld.ts');
    const records = heldFromRows(snapshot.nodes, snapshot.opportunities);
    const roots = snapshot.nodes.filter((one) => one.parentId === null && one.retiredAt === null);
    for (const root of roots) {
      const subtree = subtreeFor(snapshot.nodes, root.name);
      const map = evidenceFromMap(subtree, snapshot.constraints);
      if (map.flows.length === 0) continue;
      const evidence = assembleEvidence({ text: root.name, industry: root.name, geography: null, map, recorded: [] });
      const keys = new Set<string>();
      for (const one of openWorld(evidence, records).arrangements) for (const key of one.unpriced) keys.add(key);
      for (const node of subtree) reading.set(node.id, Math.max(reading.get(node.id) ?? 0, keys.size));
    }
  } catch {
    /* no pricing signal */
  }
  unpricedMemo.set(snapshot.projectId, { fingerprint, reading });
  return reading;
}
const unpricedMemo = new Map<string, { fingerprint: string; reading: Map<string, number> }>();
