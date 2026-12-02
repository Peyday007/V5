/**
 * The record every engineering assignment carries, and the gate that enforces it (release 02, §7–§8).
 *
 * Visibility is not a report written afterwards: an assignment that does not carry its record cannot be
 * dispatched, executed, reviewed, completed or authorized. `admit` is the only way through a transition,
 * and it refuses with the missing fields named. Completion needs outcome evidence; "verified" needs an
 * independent verification; an authorization needs the evidence the level requires.
 *
 * An unknown capability does not block learning: an EXPERIMENT carries its own, smaller record (what is
 * unknown, why it matters, the experiment, its cost, success and failure, the decision it changes) and is
 * admitted on that.
 *
 * A prediction is written before the work and never rewritten: `settle` adds the actual outcome beside it.
 */

export type Transition = 'DISPATCH' | 'EXECUTE' | 'REVIEW' | 'COMPLETE' | 'VERIFY' | 'AUTHORIZE';
export type Route = 'WATCH' | 'FACTORY' | 'EXPERIMENT' | 'OWNER';

export interface Prediction {
  /** Whether the system expects to solve it: YES, NO or UNCERTAIN — never a percentage nobody measured. */
  expectsToSolve: 'YES' | 'NO' | 'UNCERTAIN';
  /** The measured history the expectation rests on. */
  basis: string;
  difficulty: 'LOW' | 'MEDIUM' | 'HIGH';
  durationMinutes: number;
  resources: string;
  dependencies: string[];
  uncertainties: string[];
  madeAt: string;
}

export interface Actual {
  /** RESOLVED: an experiment answered its question (never a correction, never verified behaviour). */
  outcome: 'VERIFIED' | 'DELIVERED_UNVERIFIED' | 'FAILED' | 'BLOCKED' | 'PENDING' | 'RESOLVED';
  durationMinutes: number | null;
  evidence: string;
  at: string;
}

export interface AssignmentRecord {
  id: string;
  system: string;
  route: Route;
  governingObjective: string;
  problem: string;
  evidence: string;
  intendedOutcome: string;
  demonstratedCapabilities: string[];
  unprovenCapabilities: string[];
  approach: string;
  responsible: string;
  /** Files that own the behaviour, where known. */
  ownerPaths?: string[];
  dependencies: string[];
  estimatedMinutes: number;
  estimatedResources: string;
  acceptance: string;
  verificationMethod: string;
  progress: string;
  blockers: string[];
  results: Actual[];
  /** Whether Brain's records already named it (and which), or the survey found it itself. */
  discovery: { independent: boolean; knownAs: string | null };
  prediction: Prediction;
  /** Only for route EXPERIMENT. */
  experiment?: ExperimentRecord;
  /** Only for COMPLETE / VERIFY / AUTHORIZE. */
  outcomeEvidence?: string | null;
  verification?: { by: string; ref: string; detail: string } | null;
  authorization?: { level: number; evidence: string[] } | null;
}

export interface ExperimentRecord {
  unknown: string;
  whyItMatters: string;
  experiment: string;
  expectedMinutes: number;
  expectedResources: string;
  success: string;
  failure: string;
  decisionItChanges: string;
}

const MIN_TEXT = 12;

function text(v: unknown): boolean {
  return typeof v === 'string' && v.trim().length >= MIN_TEXT;
}

/** The fields an EXPERIMENT must state, by name; empty when complete. */
export function experimentGaps(e: ExperimentRecord | undefined): string[] {
  if (!e) return ['experiment'];
  const gaps: string[] = [];
  for (const k of ['unknown', 'whyItMatters', 'experiment', 'expectedResources', 'success', 'failure', 'decisionItChanges'] as const) if (!text(e[k])) gaps.push(`experiment.${k}`);
  if (!(e.expectedMinutes > 0)) gaps.push('experiment.expectedMinutes');
  return gaps;
}

/** The fields an assignment is missing, by name; empty when its record is complete for dispatch. */
export function recordGaps(r: AssignmentRecord): string[] {
  const gaps: string[] = [];
  for (const k of ['governingObjective', 'problem', 'evidence', 'intendedOutcome', 'approach', 'responsible', 'estimatedResources', 'acceptance', 'verificationMethod', 'progress'] as const) {
    if (!text(r[k])) gaps.push(k);
  }
  if (!(r.estimatedMinutes > 0)) gaps.push('estimatedMinutes');
  if (!Array.isArray(r.dependencies)) gaps.push('dependencies');
  if (!Array.isArray(r.blockers)) gaps.push('blockers');
  if (!Array.isArray(r.results)) gaps.push('results');
  if (!Array.isArray(r.demonstratedCapabilities) || !Array.isArray(r.unprovenCapabilities) || r.demonstratedCapabilities.length + r.unprovenCapabilities.length === 0) gaps.push('capabilities');
  const p = r.prediction;
  if (!p || !['YES', 'NO', 'UNCERTAIN'].includes(p.expectsToSolve) || !text(p.basis) || !(p.durationMinutes > 0) || !text(p.resources) || !Array.isArray(p.uncertainties) || !p.madeAt) gaps.push('prediction');
  if (r.route === 'EXPERIMENT') gaps.push(...experimentGaps(r.experiment));
  return gaps;
}

/**
 * The gate at a transition. DISPATCH and EXECUTE need the complete record; REVIEW needs a result to review;
 * COMPLETE needs outcome evidence; VERIFY needs an independent verification; AUTHORIZE needs a level and the
 * evidence for it. An experiment is admitted on its own record, so an unknown never deadlocks learning.
 */
export function admit(r: AssignmentRecord, at: Transition): { ok: true } | { ok: false; refused: string[] } {
  const refused = recordGaps(r);
  if (at === 'REVIEW' && r.results.length === 0) refused.push('results (nothing to review)');
  if ((at === 'COMPLETE' || at === 'VERIFY' || at === 'AUTHORIZE') && !text(r.outcomeEvidence)) refused.push('outcomeEvidence');
  if ((at === 'VERIFY' || at === 'AUTHORIZE') && !(r.verification && text(r.verification.ref) && text(r.verification.detail) && r.verification.by !== r.responsible)) refused.push('verification (independent of the responsible resource)');
  if (at === 'AUTHORIZE' && !(r.authorization && r.authorization.level >= 0 && r.authorization.evidence.length > 0)) refused.push('authorization evidence');
  return refused.length ? { ok: false, refused } : { ok: true };
}

/** Adds the actual result beside the prediction; the prediction itself is never changed. */
export function settle(r: AssignmentRecord, actual: Actual): AssignmentRecord {
  return { ...r, results: [...r.results, actual], prediction: r.prediction };
}

/** How a prediction compared with what happened (§8): right, over- or under-estimated, and the duration error. */
export function predictionError(p: Prediction, a: Actual): { capability: 'CORRECT' | 'OVERESTIMATED' | 'UNDERESTIMATED' | 'UNSETTLED'; durationErrorMinutes: number | null } {
  if (a.outcome === 'PENDING' || a.outcome === 'RESOLVED') return { capability: 'UNSETTLED', durationErrorMinutes: null };
  const solved = a.outcome === 'VERIFIED';
  const capability =
    p.expectsToSolve === 'UNCERTAIN' ? 'UNSETTLED' : p.expectsToSolve === 'YES' ? (solved ? 'CORRECT' : 'OVERESTIMATED') : solved ? 'UNDERESTIMATED' : 'CORRECT';
  return { capability, durationErrorMinutes: a.durationMinutes === null ? null : a.durationMinutes - p.durationMinutes };
}
