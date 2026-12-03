/**
 * The admission rule the queue asks before leasing an audit item.
 *
 * This is the seam between Step 5's queue, which knows nothing about research,
 * and Step 11's independence matrix, which knows nothing about leases. The
 * queue calls it with a candidate row; this resolves the lineage the candidate
 * executor would bring and answers yes or no.
 *
 * Everything it uses is server-derived:
 *
 *   worker   from the authenticated principal
 *   Routine  from `fleet_routines.worker_id`, bound by the arrival-crediting
 *            path from the dispatch row that produced the worker
 *   account  from that Routine's row
 *   session  from the credential the request authenticated with
 *
 * None of it is a body field. A Routine cannot declare itself independent, and
 * its instructions are not asked to; that is the point of deciding here.
 */
import { getDb } from '../../db/database.ts';
import { getWorkerSession, listAccounts, listRoutines } from '../../repos/fleet.ts';
import { getWorker } from '../../repos/identity.ts';
import type { FleetRoutine } from '../../domain/types.ts';
import { passesInCurrentRound } from './auditRound.ts';
import { parseJson } from '../../repos/util.ts';
import { AUDIT_ROLES, type AuditRole } from '../queue/workTypes.ts';
import { auditEligibility, type ExecutorLineage } from './auditEligibility.ts';
import {
  lineageFromPasses,
  SEPARATION_LADDER,
  type AuditLineage,
  type SeparationTier,
} from './independence.ts';
import type { WorkItemRow } from '../../domain/types.ts';

/**
 * Resolve which Routine and account a worker runs on. Nulls stay null.
 *
 * One worker may be bound to more than one Routine — it is what happens when
 * two Claude accounts are connected through one connector, and it is exactly
 * the state the `ACCOUNT` dimension exists to refuse. This used to take the
 * first match, which over `ORDER BY created_at, rowid` is deterministic and
 * arbitrary: the answer was whichever surface was registered first, and nothing
 * said the question had two answers.
 *
 * So the ambiguity is named rather than picked from. Several Routines on one
 * account still resolve that account — the allowance is not in doubt, only the
 * surface — and Routines spanning accounts resolve neither, because
 * `auditEligibility` counts unknown lineage as a violation and an account id
 * chosen by registration order would turn a refusal into an approval.
 */
export async function lineageForWorker(input: {
  workerId: string;
  credentialId: string | null;
}): Promise<ExecutorLineage> {
  /*
   * The session's own observed surface first, and it is the answer whenever
   * one exists.
   *
   * `worker_sessions` is written when a fired session arrives and takes the
   * bin that fire was for, from the dispatch row Brain wrote itself. It is
   * therefore a *fact about this activation* rather than a lookup over how the
   * fleet happens to be wired, and it is the only one of the two that survives
   * one worker being bound to more than one Routine.
   *
   * That shape is not hypothetical: production binds `primary`/V1 and
   * `friend-2`/V2 to a single worker identity, so the binding lookup below
   * found two candidates, refused to choose — correctly, since choosing would
   * be a guess — and returned null. Every `research_passes.executor_account_id`
   * this Brain has ever written was null for that reason, and
   * `A11_INDEPENDENT_AUDIT` read NOT_RUN over three genuinely independent
   * passes. The attribution was missing, never the independence.
   */
  if (input.credentialId) {
    const observed = await getWorkerSession(input.credentialId);
    if (observed && observed.workerId === input.workerId) {
      return {
        workerId: input.workerId,
        routineId: observed.routineId,
        accountId: observed.accountId,
        sessionRef: input.credentialId,
      };
    }
  }

  /*
   * Otherwise the static binding, unchanged — a worker that reached Brain
   * without a bin assignment (an operator claim, a direct queue call) has no
   * observation to read, and a fleet with one Routine per worker is answered
   * completely by this.
   *
   * Ambiguity still fails closed. "We could not tell" must never read the same
   * as "we checked", and the remedy for an ambiguous binding is an observation,
   * never a preference.
   */
  const routines = await listRoutines();
  const mine = routines.filter((routine) => routine.workerId === input.workerId);
  const accounts = new Set(mine.map((routine) => routine.accountId));
  const oneAccount = accounts.size === 1;
  return {
    workerId: input.workerId,
    routineId: mine.length === 1 ? mine[0]!.id : null,
    accountId: oneAccount ? mine[0]!.accountId : null,
    // Empty string rather than null would compare equal between two sessions
    // that both lacked one, so an absent credential stays absent and the
    // matrix fails it closed.
    sessionRef: input.credentialId ?? '',
  };
}

/**
 * The `admit` callback for `claimWork`.
 *
 * Returns `ok` for everything that is not a research audit or verification
 * item: ordinary research, synthesis and bin draining are not touched by this.
 * A verification is refused to the worker that researched its fragment
 * (`verifierAdmission`).
 */
export function auditAdmission(executor: ExecutorLineage) {
  return async (
    item: WorkItemRow,
  ): Promise<{ ok: boolean; reason?: string; sessionBlocked?: boolean }> => {
    if (item.work_type === 'RESEARCH_VERIFY') return verifierAdmission(executor, item);
    if (item.work_type === 'PLAN_VERIFY' || item.work_type === 'PLAN_REVIEW') return planningJudgeAdmission(executor, item);
    if (item.work_type !== 'RESEARCH_AUDIT') return { ok: true };
    if (!item.orchestration_id) return { ok: true };

    const payload = parseJson<Record<string, unknown>>(item.payload, {});
    const role = payload['role'];
    if (typeof role !== 'string' || !AUDIT_ROLES.includes(role as AuditRole)) {
      // A malformed role cannot be judged against the matrix. Refused rather
      // than admitted: an item whose role cannot be read is not one whose
      // independence has been established.
      return { ok: false, reason: 'the item does not name a recognised audit role' };
    }

    /*
     * A mission that asked for a stronger tier is judged against it *here*,
     * where the refusal actually binds, and not only at launch. Checked at
     * launch alone the requirement would be decorative: the packet would start
     * and then be audited at the floor it was trying to exceed.
     *
     * It is read from the mission behind the orchestration — a server row —
     * rather than from the item's payload, because a payload field is
     * caller-supplied and `stricter()` only ever raises. A missing or
     * unreadable declaration means the floor, never a lowering.
     */
    const requiredTier = await missionRequiredTier(item.orchestration_id);

    /*
     * The *current* round's passes, which after an `OTHER_LAYER` handoff is not
     * the same set as the packet's.
     *
     * Two things would otherwise be decided against a verdict that no longer
     * stands. The judge's wait — "JUDGE may not begin until PRIMARY and
     * ADVERSARIAL have completed" — would be satisfied by the previous round's
     * arguments, admitting a judge with nothing of this round's to weigh. And
     * the separation matrix would compare this round's roles against sessions
     * that argued about a layer the document has since left, which is stricter
     * than the rule and stricter in the wrong direction: it refuses a surface
     * for sharing a session with an argument nobody is judging.
     */
    const verdict = auditEligibility({
      role: role as AuditRole,
      executor,
      passes: await passesInCurrentRound(item.orchestration_id),
      ...(requiredTier ? { requiredTier } : {}),
    });
    if (verdict.eligible) return { ok: true };
    /*
     * Whether the thing in the way was the *session*, as a flag and never a
     * value.
     *
     * `conflicts` carries the offending identifier, which is a credential id and
     * stays in Brain's own log — so what leaves here is one boolean. The caller
     * uses it for one thing: a session collision is the only refusal in this
     * module with a knowable expiry, because a credential has one and an
     * account, a worker and a Routine do not. Everything else keeps the ladder
     * exactly as it was.
     */
    return {
      ok: false,
      reason: verdict.reasons.join(' '),
      sessionBlocked: verdict.conflicts.some((conflict) => conflict.level === 'SESSION'),
    };
  };
}

/**
 * A fragment's verification is done by a principal that did not research it.
 *
 * Production, 2026-11-30 (dispatch-diagnose `routing-why`, Cash Mode 2): of 231
 * verifications in seven days, 135 were leased by the same worker that held the
 * fragment's research lease — a routine session that researched, verified and
 * synthesized one packet, and the free lane's slots checking their own
 * fragments through the other model's route. A different model or a fresh
 * session behind the same worker identity is the same principal, and a check by
 * the principal that produced the work is not an independent check.
 *
 * Read from `work_leases`, the append-only record of who actually held the
 * research item, so a worker cannot vouch for itself. **Any** lease counts, not
 * only a finished one: the research item is often completed after its claims
 * are in — by the bin holder "with its bin", or by one free-lane slot while
 * another slot of the same worker is already asking for work — and the first
 * release (2026-11-30 04:47Z) counted only SUCCEEDED leases, so two
 * verifications were still leased by their researcher (wki_7b324884…,
 * wki_92053063…). A worker that held the research lease and gave it up is
 * refused too; that costs a hand-off, never an independent check. An item that
 * names no fragment, or a fragment nobody has held, is not refused here.
 */
export async function verifierAdmission(
  executor: ExecutorLineage,
  item: WorkItemRow,
): Promise<{ ok: boolean; reason?: string; sessionBlocked?: boolean }> {
  if (!item.fragment_id) return { ok: true };
  const key = `${executor.workerId}|${item.fragment_id}`;
  if (!knownResearchers.has(key)) {
    const researchers = await getDb().all<{ worker_id: string }>(
      `SELECT DISTINCT l.worker_id AS worker_id
         FROM work_items f JOIN work_leases l ON l.work_item_id = f.id
        WHERE f.fragment_id = ? AND f.work_type = 'RESEARCH_FRAGMENT'`,
      [item.fragment_id],
    );
    if (!researchers.some((row) => row.worker_id === executor.workerId)) return { ok: true };
    if (knownResearchers.size >= KNOWN_RESEARCHERS_MAX) knownResearchers.clear();
    knownResearchers.add(key);
  }
  return {
    ok: false,
    reason:
      'NOT_INDEPENDENT: this worker researched the fragment it would verify. Verification goes to a different principal; another session or model behind the same worker is not independent.',
  };
}

/**
 * (worker, fragment) pairs already read as "this worker researched it", so the refusal is not read again.
 *
 * `claimWork` asks `admit` once per candidate, and a refused verification stays QUEUED at the head of the queue,
 * so every later take by the same worker re-read the same answer: measured, one free-lane take over 150
 * verifications its own worker had researched ran 132 of these reads (of 162 statements), and an idle slot repeats
 * the take every 20 s. The answer cannot change: `work_leases` is append-only (§5) and **any** lease counts, so a
 * worker that researched a fragment researched it for good. Only the refusal is kept; an admission is read afresh,
 * because a lease can still be taken after it. Bounded: past the cap the set starts over, which costs reads, never
 * a wrong admission.
 */
const knownResearchers = new Set<string>();
const KNOWN_RESEARCHERS_MAX = 20_000;

/** Tests: forget which workers were read as having researched which fragments. */
export function resetKnownResearchers(): void {
  knownResearchers.clear();
}

/**
 * A planning verification or review is never leased to the principal whose work it judges.
 *
 * Production, 2026-11-30 (goal wst_2e937999ee3e4a83a7bb): six PLAN_VERIFY items sat QUEUED 7–11 hours, e.g.
 * wki_b10ac4210998481ca640 at lease generation 4 and attempt 0. The bin that carries each one already refuses its
 * researcher (`decideBinRouting`, NOT_INDEPENDENT), but the item itself was claimable through `brain_claim_work` by
 * anyone — and the researcher here is the shared connector principal every app session signs in as. Each of those
 * sessions leased it, could not verify (`leasedVerificationFor` and `verifyResearch` refuse the researcher), released
 * it as its instructions say, and the release refunded the attempt (`releaseWork`), so the loop never ended and never
 * counted; meanwhile the live lease made the bin's independent holder wait or hand back. The payload names the
 * principal (`researcherPrincipal` / `authorPrincipal`, written by Brain at enqueue), so the refusal is made here,
 * before the compare-and-swap, at every entrance — no lease, no generation, and the reason goes to the caller
 * (`not_eligible`) and the bin's BIN_ITEM_WITHHELD row instead of a silent release.
 */
export function planningJudgeAdmission(
  executor: ExecutorLineage,
  item: WorkItemRow,
): { ok: boolean; reason?: string } {
  const payload = parseJson<Record<string, unknown>>(item.payload, {});
  const judged = item.work_type === 'PLAN_VERIFY' ? payload['researcherPrincipal'] : payload['authorPrincipal'];
  if (typeof judged === 'string' && judged === executor.workerId) {
    return {
      ok: false,
      reason:
        `NOT_INDEPENDENT: this worker ${item.work_type === 'PLAN_VERIFY' ? 'researched the answer' : 'wrote the plan'} this ` +
        `${item.work_type} item judges. It goes to a different principal; another session behind the same worker is not independent.`,
    };
  }
  return { ok: true };
}

/**
 * The stronger separation a mission declared, if it declared one.
 *
 * Carried in the candidate's own recorded `missionSpec` — the identical source
 * `repairLaunches` rebuilds a launch from — so a mission's requirement survives
 * a crash and needs no column of its own. Anything unreadable is the floor:
 * this may raise the bar and must never be a way to lower it.
 */
export async function missionRequiredTier(
  orchestrationId: string,
): Promise<SeparationTier | null> {
  try {
    const found = await getDb().all<{ judgment: string | null }>(
      `SELECT c.judgment AS judgment
         FROM russell_missions m
         JOIN russell_candidates c ON c.id = m.candidate_id
        WHERE m.orchestration_id = ?
        ORDER BY m.created_at, m.rowid
        LIMIT 1`,
      [orchestrationId],
    );
    const judgment = parseJson<Record<string, unknown>>(found[0]?.judgment ?? '{}', {});
    const spec = judgment['missionSpec'];
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
    const want = (spec as Record<string, unknown>)['requiredSeparation'];
    return typeof want === 'string' && (SEPARATION_LADDER as readonly string[]).includes(want)
      ? (want as SeparationTier)
      : null;
  } catch {
    // A Brain with no Russell tables is a Brain with no mission declaring one.
    return null;
  }
}

/**
 * Which accounts are still eligible to take a waiting role on this packet.
 *
 * Used by the dispatcher so a waiting audit role is fired at a surface that can
 * actually take it, rather than at whichever surface sorted first — requirement
 * 7. It is a *preference*, never the authorization: the admission rule above is
 * what refuses, and it refuses whatever was fired.
 */
export async function accountsEligibleFor(input: {
  orchestrationId: string;
  role: AuditRole;
}): Promise<string[]> {
  const ranked = await rankSurfacesFor(input);
  return [...new Set(ranked.map((surface) => surface.accountId))];
}

export interface RankedSurface {
  routineId: string;
  accountId: string;
  workerId: string;
  /** The strongest separation this surface would achieve if it took the role. */
  wouldAchieve: SeparationTier;
}

/**
 * The surfaces that could take a waiting role, strongest separation first.
 *
 * This is the **allocator**, and it is a preference rather than the
 * authorization — `auditAdmission` above is what refuses, and it refuses
 * whatever was actually fired. Keeping them apart is what lets the preference
 * be optimistic: it may reach for an account-separated surface and be wrong
 * about which session eventually arrives, and nothing unsafe follows, because
 * the arriving session is judged on its own recorded lineage.
 *
 * **No count appears here.** One Routine, one account and one worker produce a
 * ranked list of one that satisfies the session floor through a fresh
 * activation; twenty accounts produce a longer list whose head is
 * account-separated. Adding or removing surfaces changes capacity and
 * assurance — never whether a packet can finish.
 */
export async function rankSurfacesFor(input: {
  orchestrationId: string;
  role: AuditRole;
  requiredTier?: SeparationTier;
}): Promise<RankedSurface[]> {
  // Scoped to the current round for the same reason the admission check is:
  // the allocator would otherwise rank surfaces against a superseded round's
  // lineage, and refuse the one this round most obviously wants.
  const [routines, passes] = await Promise.all([
    listRoutines(),
    passesInCurrentRound(input.orchestrationId),
  ]);
  const { audits } = lineageFromPasses(passes);

  const ranked: RankedSurface[] = [];
  for (const routine of routines) {
    if (!routine.workerId) continue;
    const executor = {
      workerId: routine.workerId,
      routineId: routine.id,
      accountId: routine.accountId,
      /*
       * `future:` is a *prediction*, and only ever that.
       *
       * A session that has not happened is by construction distinct from every
       * recorded one, which is exactly what makes the session floor reachable
       * on a single Routine. It is used to decide where to send work and is
       * never written to a pass — final evidence has to contain three real
       * authenticated session references, and `strongestSeparation` reads those
       * rows rather than this placeholder.
       */
      sessionRef: `future:${routine.id}`,
    };
    const verdict = auditEligibility({
      role: input.role,
      executor,
      passes,
      ...(input.requiredTier ? { requiredTier: input.requiredTier } : {}),
    });
    if (!verdict.eligible) continue;
    ranked.push({
      routineId: routine.id,
      accountId: routine.accountId,
      workerId: routine.workerId,
      wouldAchieve: predictTier(executor, audits),
    });
  }

  // Strongest first. The ladder is strongest-first already, so ordering is its
  // index — no numeric weights to drift out of step with the ladder itself.
  ranked.sort(
    (a, b) => SEPARATION_LADDER.indexOf(a.wouldAchieve) - SEPARATION_LADDER.indexOf(b.wouldAchieve),
  );
  return ranked;
}

/**
 * The tier a candidate would reach against what has already run.
 *
 * Optimistic by design and safe because it decides nothing: the arriving
 * session is judged on its own rows. With no roles recorded yet every surface
 * predicts `SESSION`, because a first role separates from nothing.
 */
function predictTier(
  executor: { accountId: string | null; workerId: string; routineId: string | null },
  audits: AuditLineage[],
): SeparationTier {
  if (audits.length === 0) return 'SESSION';
  const differsOnAll = (read: (l: AuditLineage) => string | null, mine: string | null): boolean =>
    mine !== null && audits.every((other) => read(other) !== null && read(other) !== mine);

  if (differsOnAll((l) => l.accountId, executor.accountId)) return 'ACCOUNT';
  if (differsOnAll((l) => l.workerId, executor.workerId)) return 'WORKER';
  if (differsOnAll((l) => l.routineId, executor.routineId)) return 'ROUTINE';
  return 'SESSION';
}

/**
 * Is there any surface that could take a role at all?
 *
 * The distinction this exists to make: **no healthy execution surface** is a
 * different fact from *this packet cannot be separated*, and conflating them
 * produced a blocker that named a missing person. A fleet with no Routine that
 * has ever checked in cannot run an audit for reasons that have nothing to do
 * with independence, and it says so in those words.
 */
export async function healthySurfaceCount(): Promise<number> {
  return (await healthySurfaces()).length;
}

/**
 * The surfaces that could take a role, and the one definition of that here.
 *
 * A Routine's own state was the only state read, so a surface whose *account*
 * was quarantined or taken out of routing, and one bound to a worker that had
 * been disabled or archived, both counted — and in a pool of several accounts
 * that is exactly how one account's health masquerades as the pool's: a
 * mission asking for account separation launched against three accounts one
 * of which Brain would never fire. The account is read beside the Routine, and
 * the worker must be a row that can authenticate, because a worker id that
 * resolves to nothing is not evidence of one.
 */
async function healthySurfaces(): Promise<FleetRoutine[]> {
  const [routines, accounts] = await Promise.all([listRoutines(), listAccounts()]);
  const accountState = new Map(accounts.map((account) => [account.id, account.state]));
  const live = (state: string | undefined): boolean => state === 'ENABLED' || state === 'DRAINING';
  const workerActive = new Map<string, boolean>();
  const out: FleetRoutine[] = [];
  for (const routine of routines) {
    if (routine.workerId === null) continue;
    if (routine.tokenDigest === null || routine.tokenDigest === '') continue;
    if (!live(routine.state) || !live(accountState.get(routine.accountId))) continue;
    if (!workerActive.has(routine.workerId)) {
      const worker = await getWorker(routine.workerId);
      workerActive.set(routine.workerId, worker !== null && !worker.disabled && !worker.archived);
    }
    if (!workerActive.get(routine.workerId)) continue;
    out.push(routine);
  }
  return out;
}

/**
 * What separation the current fleet could actually supply, and what it lacks.
 *
 * The minimum is `SESSION` and needs no arithmetic at all — a session comes
 * into existence when a Routine is activated, so one healthy surface can
 * supply three distinct ones by being fired three times. That is why the floor
 * has no count in it and why a one-account fleet is complete rather than
 * degraded.
 *
 * A *stronger* tier does have arithmetic, and it is not a policy constant: an
 * audit's three roles are compared pairwise, so raising the floor to a
 * dimension means all three roles must differ at that dimension, which means
 * three distinct values of it must exist. Counting accounts here is therefore
 * measuring a capability, never encoding a requirement — nothing is refused for
 * being a small fleet, and only a mission that asked for more than the fleet
 * has is affected.
 */
export const SEPARATION_ROLE_SLOTS = 3;

export interface SeparationCapacity {
  /** The strongest tier this fleet could supply across all three roles. */
  strongest: SeparationTier | null;
  accounts: number;
  workers: number;
  routines: number;
  surfaces: number;
}

export async function separationCapacity(): Promise<SeparationCapacity> {
  const healthy = await healthySurfaces();
  const accounts = new Set(healthy.map((r) => r.accountId)).size;
  const workers = new Set(healthy.map((r) => r.workerId!)).size;
  const capacity: SeparationCapacity = {
    strongest: null,
    accounts,
    workers,
    routines: healthy.length,
    surfaces: healthy.length,
  };
  if (accounts >= SEPARATION_ROLE_SLOTS) capacity.strongest = 'ACCOUNT';
  else if (workers >= SEPARATION_ROLE_SLOTS) capacity.strongest = 'WORKER';
  else if (healthy.length >= SEPARATION_ROLE_SLOTS) capacity.strongest = 'ROUTINE';
  else if (healthy.length >= 1) capacity.strongest = 'SESSION';
  return capacity;
}

/**
 * Can the fleet supply this tier today, and if not, what exactly is missing?
 *
 * The sentence is the whole point. "Blocked" is not an actionable state, and
 * `MISSING_FRIEND` was worse than unactionable — it named a person as the
 * remedy for a capacity fact. What a parked mission records instead is the
 * capability it lacks and the number of it that exist, so the thing that
 * unparks it is visible and happens by itself when a row appears.
 */
export function separationShortfall(
  want: SeparationTier,
  have: SeparationCapacity,
): string | null {
  if (have.surfaces === 0) {
    return 'NO_HEALTHY_EXECUTION_SURFACE: no Routine is enabled with a registered secret';
  }
  const rank = (tier: SeparationTier): number => SEPARATION_LADDER.indexOf(tier);
  if (have.strongest !== null && rank(have.strongest) <= rank(want)) return null;
  const counts: Record<SeparationTier, number> = {
    ACCOUNT: have.accounts,
    WORKER: have.workers,
    ROUTINE: have.routines,
    SESSION: have.surfaces,
  };
  return (
    `INSUFFICIENT_${want}_SEPARATION: this mission asked for ${want} separation, ` +
    `which needs ${SEPARATION_ROLE_SLOTS} distinct ${want.toLowerCase()}s and the fleet has ` +
    `${counts[want]}. It resumes by itself when another is registered.`
  );
}

/* ------------------------------------------------------------------------- */
/* Which surface a waiting audit role should be fired at                      */
/* ------------------------------------------------------------------------- */

/**
 * How long a fired session takes to start and present its credential.
 *
 * Generous on purpose. A token that expires inside this margin is treated as
 * already gone — the arriving session will refresh and present a new one — and
 * guessing "gone" too early only ever costs one fire, while guessing "still
 * there" too late withholds a fire for a few minutes.
 */
export const ARRIVAL_MARGIN_MS = 3 * 60_000;

/**
 * The credential a session fired through this connector will most likely
 * present, or null when that cannot be read.
 *
 * `sessionWindow.ts` records the fact this rests on: the session dimension the
 * matrix compares is the access token a request authenticated with, and the
 * Cowork connector keeps presenting one access token for its whole hour. So
 * *every* activation of every Routine on one Claude account, inside one token
 * hour, is the same session — and `rankSurfacesFor`'s `future:` prediction,
 * which assumes a fire always produces a session distinct from every recorded
 * one, is wrong for exactly that hour.
 *
 * Production, 2026-10-20: research audits were fired at whichever account had
 * headroom, the arriving session was the author or an earlier reviewer, the
 * assignment refused it, and the bin spent one of its three fires per thirty
 * minutes (`BIN_REFIRE_LIMIT`) learning that. A packet one audit role from
 * finished then waited out the refire cool-off.
 *
 * Reading this is a prediction and decides nothing: the arriving session is
 * still judged by `auditAdmission` on the credential it actually presents. Null
 * means "a fresh session", which is the fail-open direction — wrong, it costs
 * one fire, which is what happened before this existed.
 */
export async function predictedArrivalCredential(
  connectorId: string | null,
  nowMs: number = Date.now(),
): Promise<{ credentialId: string; expiresAt: string } | null> {
  if (!connectorId) return null;
  try {
    const row = await getDb().get<{ id: string; expires_at: string }>(
      `SELECT t.id AS id, t.expires_at AS expires_at
         FROM oauth_tokens t JOIN connector_clients c ON c.client_id = t.client_id
        WHERE c.connector_id = ? AND t.kind = 'ACCESS' AND t.revoked_at IS NULL AND t.expires_at > ?
        ORDER BY t.created_at DESC, t.id DESC
        LIMIT 1`,
      [connectorId, new Date(nowMs + ARRIVAL_MARGIN_MS).toISOString()],
    );
    return row ? { credentialId: row.id, expiresAt: row.expires_at } : null;
  } catch {
    return null;
  }
}

export interface AuditFireCandidate {
  routineId: string;
  workerId: string | null;
  accountId: string;
  connectorId: string | null;
}

export type AuditFireFit =
  /** The bin's claimable work is not audit-only; routing is untouched. */
  | { applies: false }
  | {
      applies: true;
      /** Routines whose next session would be admitted to at least one open audit role. */
      eligible: Set<string>;
      /** When the earliest blocking credential stops being presented, if any candidate is blocked only by its session. */
      sessionClearsAt: string | null;
    };

/**
 * Which of these surfaces could be given this bin's open audit work right now.
 *
 * Asked by the dispatcher of a research bin whose only claimable work is audit
 * roles. Each candidate is judged by the same `auditAdmission` rule the queue
 * applies at the claim, with the credential its next session would present —
 * so the fire goes where the claim will succeed. Every refusal it predicts is
 * still made, for real, at the claim; this only stops spending a fire to learn
 * it. A candidate whose session cannot be predicted is judged as a fresh one.
 */
export async function auditFireFit(input: {
  items: WorkItemRow[];
  candidates: AuditFireCandidate[];
  nowMs?: number;
}): Promise<AuditFireFit> {
  const nowMs = input.nowMs ?? Date.now();
  const now = new Date(nowMs).toISOString();
  const claimable = input.items.filter(
    (row) =>
      row.attempt_count < row.max_attempts &&
      row.available_at <= now &&
      (row.state === 'QUEUED' || (row.state === 'LEASED' && row.lease_expires_at !== null && row.lease_expires_at <= now)),
  );
  if (claimable.length === 0) return { applies: false };
  // Audits and verifications both depend on who did the work they check (`verifierAdmission`).
  if (claimable.some((row) => row.work_type !== 'RESEARCH_AUDIT' && row.work_type !== 'RESEARCH_VERIFY')) return { applies: false };

  const eligible = new Set<string>();
  let sessionClearsAt: string | null = null;
  for (const candidate of input.candidates) {
    if (!candidate.workerId) {
      eligible.add(candidate.routineId); // unknown worker: the claim decides, as before
      continue;
    }
    const predicted = await predictedArrivalCredential(candidate.connectorId, nowMs);
    const admit = auditAdmission({
      workerId: candidate.workerId,
      routineId: candidate.routineId,
      accountId: candidate.accountId,
      sessionRef: predicted?.credentialId ?? `future:${candidate.routineId}`,
    });
    let blockedBySession = false;
    for (const row of claimable) {
      const verdict = await admit(row);
      if (verdict.ok) {
        eligible.add(candidate.routineId);
        break;
      }
      if (verdict.sessionBlocked) blockedBySession = true;
    }
    if (!eligible.has(candidate.routineId) && blockedBySession && predicted) {
      const clears = new Date(Date.parse(predicted.expiresAt) - ARRIVAL_MARGIN_MS).toISOString();
      if (sessionClearsAt === null || clears < sessionClearsAt) sessionClearsAt = clears;
    }
  }
  return { applies: true, eligible, sessionClearsAt };
}
