/**
 * Recurrence and ageing for the shared failure memory: the two transitions its lifecycle lacked.
 *
 *  - **A verified finding that comes back is reopened, not repaired again.** Production, 2026-12-02: EXECUTION_STARVATION
 *    was "repaired and verified" four times in 24 h and STALE_LEASE four times, yet `recovery.reopened` stayed 0 —
 *    each recurrence was a fresh episode with a fresh verified repair, so the mechanism they share was never
 *    investigated. `recurrenceOf` classifies a new occurrence against the closures already VERIFIED: the same code on
 *    the same subject inside the monitoring window, with no different cause recorded, is a REOPEN; anything else is
 *    NEW. `reopenOnRecurrence` writes the REOPENED row against the original finding's work, so its derived stage
 *    (`findingStage`) is no longer VERIFIED, and opens a mechanism investigation through `reportFailure` carrying the
 *    recurrence count.
 *  - **An acknowledgement is not corrective work.** HIGH PUBLISHED_UNREFEREED (wst_5e3a85b8…) sat ACKNOWLEDGED from
 *    2026-11-28 with nothing assigned to correct it. `agedAcknowledgements` names the findings ACKNOWLEDGED longer than
 *    their severity's bound with no corrective assignment, and `escalateAged` routes one to an ENGINEERING_REPAIR
 *    investigation, once per episode.
 *
 * Both extend the existing door (`reportFailure`, `recordFailureEvent`): no new store, scheduler or route. Every write
 * returns normally on failure, as `guard.ts` does — a memory that stopped the work it protects would be the outage.
 */
import type { FindingStage, Severity } from '../../domain/coordinator.ts';
import type { Cycle, Investigation } from '../../domain/failureMemory.ts';
import { AGED_ACKNOWLEDGEMENT_OPERATION } from '../../domain/failureMemory.ts';
import { recordFailureEvent } from '../../repos/failureMemory.ts';
import { reportFailure, type GuardContext } from './guard.ts';

function warn(what: string, error: unknown): void {
  console.warn(`failure memory: ${what}: ${String((error as Error)?.message ?? error).slice(0, 300)}`);
}

// ------------------------------------------------------------------------------------------ recurrence

/** How long after a VERIFIED closure the same failure is a recurrence of it rather than a new episode. */
export const RECURRENCE_WINDOW_MS = 24 * 3_600_000;

/** One occurrence being classified: its failure code, the subject it is about, and what is known of its cause. */
export interface RecurrenceSignal {
  code: string;
  /** The subject the finding is about (a finding key, an operation): two subjects are two failures. */
  key: string;
  mechanismId: string | null;
  /** The cause recorded for it, when one is; a different recorded cause is a different failure. */
  cause: string | null;
}

/** A closure failure memory already recorded as VERIFIED. */
export interface PriorClosure extends RecurrenceSignal {
  verifiedAt: string;
  /** The original finding's work (the repair candidate, the finding key) its REOPENED row is written against. */
  workRef: string | null;
  goalId: string | null;
}

export interface RecurrenceVerdict {
  verdict: 'REOPEN' | 'NEW';
  /** The closure it reopens: the latest matching one inside the window. Null for NEW. */
  prior: PriorClosure | null;
  /** How many VERIFIED closures of this failure fell inside the window — the times it was "fixed" and came back. */
  recurrences: number;
  reason: string;
}

const differs = (a: string | null, b: string | null): boolean => a !== null && b !== null && a !== b;

/**
 * Pure. REOPEN when the same code on the same subject recurs within `windowMs` of a VERIFIED closure and nothing
 * recorded says its cause or mechanism differs; NEW when it is outside the window, a different cause, or nothing was
 * ever verified.
 */
export function recurrenceOf(signal: RecurrenceSignal, priorClosures: readonly PriorClosure[], nowMs: number, windowMs: number = RECURRENCE_WINDOW_MS): RecurrenceVerdict {
  const sameFailure = priorClosures.filter((p) => p.code === signal.code && p.key === signal.key);
  if (sameFailure.length === 0) return { verdict: 'NEW', prior: null, recurrences: 0, reason: `no VERIFIED closure of ${signal.code} on ${signal.key}` };
  const inWindow = sameFailure.filter((p) => {
    const at = Date.parse(p.verifiedAt);
    return Number.isFinite(at) && at <= nowMs && nowMs - at <= windowMs;
  });
  if (inWindow.length === 0) return { verdict: 'NEW', prior: null, recurrences: 0, reason: `the last VERIFIED closure of ${signal.code} is older than the ${windowMs / 3_600_000} h monitoring window` };
  const sameCause = inWindow.filter((p) => !differs(p.cause, signal.cause) && !differs(p.mechanismId, signal.mechanismId));
  if (sameCause.length === 0) return { verdict: 'NEW', prior: null, recurrences: 0, reason: `${signal.code} recurred inside the window with a different recorded cause or mechanism` };
  const prior = [...sameCause].sort((a, b) => a.verifiedAt.localeCompare(b.verifiedAt)).at(-1)!;
  return {
    verdict: 'REOPEN',
    prior,
    recurrences: sameCause.length,
    reason: `${signal.code} on ${signal.key} recurred ${Math.round((nowMs - Date.parse(prior.verifiedAt)) / 60_000)} min after it was verified (${sameCause.length} verified closure(s) inside the ${windowMs / 3_600_000} h window)`,
  };
}

/**
 * Reopen the verified finding a recurrence belongs to: a REOPENED row against its original work (once per closure),
 * then a mechanism investigation through `reportFailure` naming how often it was "fixed" and came back, so the shared
 * mechanism is investigated instead of another verified repair being recorded.
 */
export async function reopenOnRecurrence(
  ctx: GuardContext & { message?: string },
  verdict: Pick<RecurrenceVerdict, 'prior' | 'recurrences'>,
): Promise<{ reopened: boolean; investigation: Investigation | null }> {
  const prior = verdict.prior;
  if (!prior) return { reopened: false, investigation: null };
  try {
    const goalId = prior.goalId ?? ctx.goalId ?? null;
    const { getDb } = await import('../../db/database.ts');
    const done = await getDb().get<{ id: string }>(
      `SELECT id FROM failure_events WHERE kind = 'REOPENED' AND failure_code = ? AND ${prior.workRef ? 'work_ref = ?' : 'work_ref IS NULL'} AND ${goalId ? 'goal_id = ?' : 'goal_id IS NULL'} AND last_at >= ? LIMIT 1`,
      [prior.code, ...(prior.workRef ? [prior.workRef] : []), ...(goalId ? [goalId] : []), prior.verifiedAt],
    );
    if (done) return { reopened: false, investigation: null };
    const detail = `${prior.code} on ${prior.key} recurred after it was verified at ${prior.verifiedAt}; ${verdict.recurrences} verified closure(s) of it inside the monitoring window`;
    await recordFailureEvent({ kind: 'REOPENED', cycle: ctx.cycle, entryPoint: 'MONITORING', goalId, projectId: ctx.projectId ?? null, mechanismId: prior.mechanismId, operation: ctx.operation, failureCode: prior.code, workRef: prior.workRef, detail, signature: { recurrences: verdict.recurrences, key: prior.key, verifiedAt: prior.verifiedAt } });
    const investigation = await reportFailure(
      {
        cycle: ctx.cycle,
        entryPoint: 'MONITORING',
        goalId,
        operation: ctx.operation,
        failureCode: prior.code,
        classification: 'BROKEN_SOFTWARE_OR_HANDOFF',
        message: `${ctx.message ? `${ctx.message} — ` : ''}recurring failure: ${detail}. Investigate the mechanism these recurrences share, not this occurrence.`,
        workRef: prior.workRef,
      },
      { mechanismId: prior.mechanismId, projectId: ctx.projectId ?? null },
    );
    return { reopened: true, investigation };
  } catch (error) {
    warn(`reopening ${prior.code} on recurrence`, error);
    return { reopened: false, investigation: null };
  }
}

// ------------------------------------------------------------------------------------------- ageing

/** How long a finding may stay ACKNOWLEDGED with no corrective work, by severity. A severity absent here never ages. */
export const ACKNOWLEDGEMENT_SLA_MS: Readonly<Partial<Record<Severity, number>>> = {
  CRITICAL: 4 * 3_600_000,
  HIGH: 24 * 3_600_000,
};

export interface AcknowledgedFinding {
  key: string;
  code: string;
  severity: Severity;
  stage: FindingStage;
  goalId: string | null;
  /** When it became ACKNOWLEDGED (its investigation); the start of this episode. */
  acknowledgedAt: string | null;
  /** The corrective assignment for it (a repair candidate, a work item), when one exists. */
  correctiveRef: string | null;
}

export interface AgedAcknowledgement {
  finding: AcknowledgedFinding;
  ageMs: number;
  slaMs: number;
}

/** Pure. The findings ACKNOWLEDGED longer than their severity's bound with no corrective assignment, oldest first. */
export function agedAcknowledgements(findings: readonly AcknowledgedFinding[], slaBySeverity: Readonly<Partial<Record<Severity, number>>> = ACKNOWLEDGEMENT_SLA_MS, nowMs: number = Date.now()): AgedAcknowledgement[] {
  const out: AgedAcknowledgement[] = [];
  for (const finding of findings) {
    if (finding.stage !== 'ACKNOWLEDGED' || finding.correctiveRef || !finding.acknowledgedAt) continue;
    const slaMs = slaBySeverity[finding.severity];
    if (slaMs === undefined) continue;
    const at = Date.parse(finding.acknowledgedAt);
    if (!Number.isFinite(at)) continue;
    const ageMs = nowMs - at;
    if (ageMs > slaMs) out.push({ finding, ageMs, slaMs });
  }
  return out.sort((a, b) => b.ageMs - a.ageMs);
}

/** Open corrective work the improvement loop holds (an `improvement_candidates` row with no decision yet). */
export interface OpenCorrectiveWork {
  id: string;
  weaknessKey: string;
}

/**
 * Pure. The corrective assignment an acknowledged finding already has, read from the improvement loop's open
 * candidates: the failure-memory blocker on the finding's goal and code (`FAILURE:<goal>:<mechanism>:<code>`, any
 * attempt `#N`), or a candidate whose weakness key names the finding itself. Null when nothing is assigned — only then
 * is an aged acknowledgement escalated, so work already under way is not investigated a second time.
 */
export function correctiveRefFor(finding: Pick<AcknowledgedFinding, 'key' | 'code' | 'goalId'>, open: readonly OpenCorrectiveWork[]): string | null {
  for (const c of open) {
    const base = c.weaknessKey.replace(/#\d+$/, '');
    if (finding.goalId && base.startsWith(`FAILURE:${finding.goalId}:`) && base.endsWith(`:${finding.code}`)) return c.id;
    if (finding.key && c.weaknessKey.includes(finding.key)) return c.id;
  }
  return null;
}

/** The operation an aged acknowledgement is investigated under (declared beside its reader, `executionInvestigations`). */
export { AGED_ACKNOWLEDGEMENT_OPERATION } from '../../domain/failureMemory.ts';

/**
 * Route one aged acknowledgement to corrective work: an ENGINEERING_REPAIR investigation through `reportFailure`,
 * against the finding, at most once per episode (an episode starts when it was acknowledged).
 */
export async function escalateAged(ctx: { cycle: Cycle; projectId?: string | null }, aged: AgedAcknowledgement): Promise<{ escalated: boolean; investigation: Investigation | null }> {
  const f = aged.finding;
  try {
    const { getDb } = await import('../../db/database.ts');
    const done = await getDb().get<{ id: string }>(
      `SELECT id FROM failure_events WHERE kind = 'INVESTIGATION' AND operation = ? AND work_ref = ? AND last_at >= ? LIMIT 1`,
      [AGED_ACKNOWLEDGEMENT_OPERATION, f.key, f.acknowledgedAt ?? ''],
    );
    if (done) return { escalated: false, investigation: null };
    const investigation = await reportFailure(
      {
        cycle: ctx.cycle,
        entryPoint: 'MONITORING',
        goalId: f.goalId,
        operation: AGED_ACKNOWLEDGEMENT_OPERATION,
        failureCode: f.code,
        classification: 'BROKEN_SOFTWARE_OR_HANDOFF',
        message: `${f.severity} ${f.code} (${f.key}) has been ACKNOWLEDGED since ${f.acknowledgedAt} — ${Math.round(aged.ageMs / 3_600_000)} h, past its ${Math.round(aged.slaMs / 3_600_000)} h bound — with no corrective work assigned`,
        workRef: f.key,
      },
      { projectId: ctx.projectId ?? null },
    );
    return { escalated: investigation !== null, investigation };
  } catch (error) {
    warn(`escalating aged acknowledgement ${f.key}`, error);
    return { escalated: false, investigation: null };
  }
}
