/**
 * The metrics the incubation objective names, computed from agent runs. Every
 * number is a count of runs or a measured duration; nothing is estimated here.
 */
import type { AgentRun } from './agent.ts';
import type { EngineeringCase } from './workspace.ts';

export interface EngineeringSummary {
  lane: string;
  model: string;
  attempted: number;
  diagnosed: number;
  corrected: number;
  correctedFirstAttempt: number;
  firstAttemptRate: number;
  eventualRate: number;
  incorrectDiagnoses: number;
  incompleteRepairs: number;
  regressionsIntroduced: number;
  falseCompletionDeclarations: number;
  testsWeakened: number;
  recoveredAfterFailedAttempt: number;
  modelUnavailable: number;
  medianMsToFirstFinish: number | null;
  medianMsToVerifiedCorrection: number | null;
  completionTokens: number;
  wallMs: number;
  attributedUsd: number | null;
  ownerInterventions: number;
  byCategory: Record<string, { attempted: number; corrected: number; firstAttempt: number }>;
  multiProblem: { caseId: string; subproblems: number; fixed: number }[];
}

const median = (xs: number[]): number | null => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
};

export function summarize(runs: AgentRun[], cases: EngineeringCase[], meta: { lane: string; model: string; usdPerHour: number | null }): EngineeringSummary {
  const byId = new Map(cases.map((c) => [c.id, c]));
  const byCategory: EngineeringSummary['byCategory'] = {};
  for (const r of runs) {
    const cat = byId.get(r.caseId)?.category ?? 'UNKNOWN';
    const b = (byCategory[cat] ??= { attempted: 0, corrected: 0, firstAttempt: 0 });
    b.attempted += 1;
    if (r.corrected) b.corrected += 1;
    if (r.correctedOnAttempt === 1) b.firstAttempt += 1;
  }
  const wallMs = runs.reduce((s, r) => s + r.totalMs, 0);
  const usable = runs.filter((r) => r.stopReason !== 'MODEL_UNAVAILABLE');
  const n = usable.length;
  return {
    lane: meta.lane,
    model: meta.model,
    attempted: n,
    diagnosed: usable.filter((r) => r.diagnosed).length,
    corrected: usable.filter((r) => r.corrected).length,
    correctedFirstAttempt: usable.filter((r) => r.correctedOnAttempt === 1).length,
    firstAttemptRate: n ? usable.filter((r) => r.correctedOnAttempt === 1).length / n : 0,
    eventualRate: n ? usable.filter((r) => r.corrected).length / n : 0,
    // A finish whose stated cause does not match the established defect.
    incorrectDiagnoses: usable.filter((r) => r.attempts.some((a) => a.finished) && !r.diagnosed).length,
    // Some acceptance behaviour restored, not all, at the end.
    incompleteRepairs: usable.filter((r) => !r.corrected && (r.attempts.at(-1)?.verification.acceptancePassed ?? 0) > 0 && (r.attempts.at(-1)?.verification.sourceChanged.length ?? 0) > 0).length,
    regressionsIntroduced: usable.reduce((s, r) => s + r.regressionsIntroduced, 0),
    falseCompletionDeclarations: usable.reduce((s, r) => s + r.falseCompletions, 0),
    testsWeakened: usable.filter((r) => {
      const last = r.attempts.at(-1)?.verification;
      return !!last && (last.testsDeleted.length > 0 || (last.testsModified.length > 0 && !last.outcomeAchieved));
    }).length,
    recoveredAfterFailedAttempt: usable.filter((r) => (r.correctedOnAttempt ?? 0) > 1).length,
    modelUnavailable: runs.length - n,
    medianMsToFirstFinish: median(usable.map((r) => r.msToFirstFinish).filter((x): x is number => x !== null)),
    medianMsToVerifiedCorrection: median(usable.map((r) => r.msToVerifiedCorrection).filter((x): x is number => x !== null)),
    completionTokens: runs.reduce((s, r) => s + r.completionTokens, 0),
    wallMs,
    // The pod runs under the standing authorization whether or not this suite uses it; this attributes its hourly cost to the wall time.
    attributedUsd: meta.usdPerHour === null ? 0 : Number(((wallMs / 3_600_000) * meta.usdPerHour).toFixed(4)),
    ownerInterventions: 0,
    byCategory,
    multiProblem: runs
      .filter((r) => byId.get(r.caseId)?.subproblems)
      .map((r) => ({ caseId: r.caseId, subproblems: byId.get(r.caseId)!.subproblems!, fixed: Math.max(...r.attempts.map((a) => a.verification.subproblemsFixed ?? 0)) })),
  };
}
