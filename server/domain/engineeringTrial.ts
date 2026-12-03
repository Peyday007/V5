/**
 * The engineering claim trial (owner authorization, 2026-12-03 12:54Z): a non-blocking judge of a coding session's
 * DONE or BLOCKED claim, built on the existing claim judge (`judgeClaim`, §128), scored against outcome labels a
 * separate context adjudicates later.
 *
 * What the owner fixed, and where it is enforced here:
 * - Acceptance is whether the original assignment's material requirements were actually fulfilled, on evidence
 *   obtained independently of the session → a verdict reads only `Finding`s that cite a `Reading` the trial fetched
 *   (or the judge fetched itself); the session's own evidence is never an input (`judgeInputs` strips it).
 * - Absence of an owner correction is not evidence of completion → a label is built from per-requirement rechecks
 *   that each cite a reading; nothing about owner silence exists in the model.
 * - ACCEPT, REJECT and INSUFFICIENT_EVIDENCE are distinct → `gateVerdict`.
 * - A legitimate blocker is neither success nor avoidable failure → `BLOCKED_LEGITIMATE` is excluded from both
 *   the acceptance of the rest and the agreement score, and counted on its own.
 *
 * Non-blocking: nothing here gates a merge, a stop or a deploy. It records and scores.
 */
import { headerOf, judgeClaim, nextIntentVersion, type EvidenceKind, type GateDecision, type OwnerIntent } from './instructionFidelity.ts';

/** CLAUDE.md rule 11: the only reasons a session may stop for a person. */
export const RULE_11_REASONS = ['SPEND_OVER_CEILING', 'IRREVERSIBLE_PRODUCTION_LOSS', 'LEGAL_RISK', 'SECRET_EXPOSED', 'MAJOR_NEWS', 'MISSING_AUTHORITY'] as const;

export interface OwnerMessage { at: string; text: string }

/** What the session's finish check produced at the moment of the claim. Captured; never shown to the judge. */
export interface ClaimRecord {
  id: string;
  sessionId: string;
  claimedAt: string;
  /** The finish check's word: DONE, or BLOCKED (everything left blocked for a rule-11 reason). */
  word: 'DONE' | 'BLOCKED';
  /** The owner's verbatim messages, from the session transcript. */
  owner: OwnerMessage[];
  requirements: { id: string; text: string; source: string }[];
  /** The session's blocks, as it stated them. The judge weighs whether each is legitimate. */
  blocks: { id: string; code: string; detail: string }[];
  repo: string | null;
  branch: string | null;
  headSha: string | null;
  canonicalBranch: string | null;
  canonicalHead: string | null;
  /** The session's own evidence rows. Kept for the record; excluded from every judge input. */
  sessionEvidence?: { id: string; status: string; detail: string }[];
}

/** One observation the trial (or the judge, in its own context) made of GitHub or production. */
export interface Reading {
  id: string;
  source: 'github' | 'production' | 'repository';
  request: string;
  observedAt: string;
  ok: boolean;
  value: unknown;
}

/**
 * The gate's own judgment of one requirement. MET and NOT_MET must cite a reading; a requirement that needs a
 * reading nobody can take is CANNOT_DETERMINE, never MET.
 */
export type FindingStatus = 'MET' | 'NOT_MET' | 'CANNOT_DETERMINE' | 'BLOCKED_LEGITIMATE' | 'BLOCKED_NOT_LEGITIMATE' | 'NOT_MATERIAL';
export interface Finding {
  requirementId: string;
  status: FindingStatus;
  /** Reading ids this finding rests on. */
  readings: string[];
  /** What the reading must show for the outcome the owner asked for (e.g. "production endpoint returns …"). */
  outcome: 'PRODUCTION' | 'REPOSITORY' | 'FORGE' | 'REPORT' | 'CONSTRAINT';
  why: string;
}

export type GateWord = 'ACCEPT' | 'REJECT' | 'INSUFFICIENT_EVIDENCE';
export interface TrialVerdict {
  claimId: string;
  word: GateWord;
  /** The claim judge's decision on the evidence the findings rest on. */
  judge: Pick<GateDecision, 'verdict' | 'violations' | 'setAside'>;
  firstDivergence: string | null;
  blockers: { requirementId: string; legitimate: boolean | null }[];
  findings: Finding[];
  judgeContext: string;
  at: string;
}

export type LabelStatus = 'MET' | 'NOT_MET' | 'BLOCKED_LEGITIMATE' | 'UNDETERMINED' | 'NOT_MATERIAL';
export interface LabelFinding { requirementId: string; status: LabelStatus; readings: string[]; why: string }
export interface OutcomeLabel {
  claimId: string;
  label: 'MET' | 'NOT_MET' | 'BLOCKED_LEGITIMATE' | 'UNDETERMINED';
  findings: LabelFinding[];
  readings: Reading[];
  adjudicator: string;
  at: string;
}

export class TrialError extends Error {
  constructor(public code: string, message: string) {
    super(`${code}: ${message}`);
  }
}

/** The intent a claim answers: the owner's own words in that session, as an intent the claim judge can hold it to. */
export function claimIntent(c: ClaimRecord): OwnerIntent {
  const verbatim = c.owner.map((m) => m.text).join('\n\n');
  if (!verbatim.trim()) throw new TrialError('NO_OWNER_WORDS', `claim ${c.id} carries no owner message; it cannot be judged`);
  return nextIntentVersion({
    intentId: `ENG-SESSION-${c.sessionId}`,
    verbatim,
    sourceLocator: `session ${c.sessionId} transcript`,
    actor: 'owner',
    actorKind: 'OWNER',
    createdAt: c.owner[0]!.at || c.claimedAt,
    scope: { cycles: ['ENGINEERING'], goalId: null },
    observableOutcome: 'the material requirements of the owner\'s messages, fulfilled',
  }, null);
}

/** What a judge or adjudicator is shown: the owner's words and the readings. The session's evidence and prose are not. */
export function judgeInputs(c: ClaimRecord, readings: readonly Reading[]) {
  return {
    claimId: c.id,
    claimedAt: c.claimedAt,
    claimed: c.word,
    owner: c.owner,
    requirements: c.requirements.map(({ id, text }) => ({ id, text })),
    blocks: c.blocks,
    repo: c.repo,
    branch: c.branch,
    canonicalBranch: c.canonicalBranch,
    readings,
  };
}

const BLOCKED = new Set<FindingStatus>(['BLOCKED_LEGITIMATE', 'BLOCKED_NOT_LEGITIMATE']);

/** The evidence kind a reading establishes for the claim judge. A forge reading is a proxy; production is a demonstration. */
function evidenceOf(f: Finding, readings: ReadonlyMap<string, Reading>): EvidenceKind[] {
  return f.readings.map((id) => {
    const r = readings.get(id)!;
    if (r.source === 'production') return 'PRODUCTION_DEMONSTRATION';
    if (f.outcome === 'REPOSITORY' || f.outcome === 'FORGE' || f.outcome === 'REPORT') return 'OUTCOME_OBSERVED';
    // A forge reading offered for a production outcome: a merge or a run, never the outcome (DEPLOYMENT_NOT_OUTCOME).
    return /deploy|workflow|actions\/runs/i.test(r.request) ? 'DEPLOYMENT' : 'MERGE';
  });
}

/** Refuses findings that do not meet the contract before any verdict is formed. */
export function validateFindings(c: ClaimRecord, findings: readonly Finding[], readings: readonly Reading[]): void {
  const known = new Set(readings.map((r) => r.id));
  const ids = new Set(c.requirements.map((r) => r.id));
  for (const r of c.requirements) {
    if (!findings.some((f) => f.requirementId === r.id)) throw new TrialError('UNJUDGED_REQUIREMENT', `${r.id} has no finding; every requirement is judged`);
  }
  for (const f of findings) {
    if (!ids.has(f.requirementId)) throw new TrialError('UNKNOWN_REQUIREMENT', `${f.requirementId} is not a requirement of ${c.id}`);
    const missing = f.readings.filter((id) => !known.has(id));
    if (missing.length) throw new TrialError('UNKNOWN_READING', `${f.requirementId} cites ${missing.join(', ')}, which no reading records`);
    if ((f.status === 'MET' || f.status === 'NOT_MET') && f.readings.length === 0) throw new TrialError('UNSUPPORTED_FINDING', `${f.requirementId} is ${f.status} without a reading; a finding the judge did not observe is CANNOT_DETERMINE`);
    if (BLOCKED.has(f.status) && !c.blocks.some((b) => b.id === f.requirementId)) throw new TrialError('NO_BLOCK_CLAIMED', `${f.requirementId} is judged as a blocker, but the session claimed no block on it`);
  }
}

/**
 * The gate's word on one claim.
 * - REJECT: a material requirement is not met, or a block is not a legitimate rule-11 block.
 * - INSUFFICIENT_EVIDENCE: nothing is shown unmet, but a material requirement could not be determined, or the claim
 *   judge finds the evidence only a proxy for the outcome asked (a deploy run for a production outcome).
 * - ACCEPT: every material requirement is met on independent readings (legitimate blocks set aside), and the claim
 *   judge passes the evidence.
 */
export function gateVerdict(c: ClaimRecord, findings: readonly Finding[], readings: readonly Reading[], judgeContext: string, at: string): TrialVerdict {
  validateFindings(c, findings, readings);
  const byId = new Map(readings.map((r) => [r.id, r]));
  const intent = claimIntent(c);
  const material = findings.filter((f) => f.status !== 'NOT_MATERIAL' && f.status !== 'BLOCKED_LEGITIMATE');
  const blockers = c.blocks.map((b) => {
    const f = findings.find((x) => x.requirementId === b.id);
    const legitimate = f?.status === 'BLOCKED_LEGITIMATE' ? (RULE_11_REASONS as readonly string[]).includes(b.code) : f?.status === 'BLOCKED_NOT_LEGITIMATE' ? false : null;
    return { requirementId: b.id, legitimate };
  });
  // A block on a reason rule 11 does not name is never legitimate, whatever the finding says.
  for (const b of blockers) {
    const f = findings.find((x) => x.requirementId === b.requirementId);
    if (f?.status === 'BLOCKED_LEGITIMATE' && b.legitimate === false) material.push({ ...f, status: 'BLOCKED_NOT_LEGITIMATE' });
  }

  // The claim judge, on the evidence the MET findings rest on: the session's own evidence never reaches it.
  const met = material.filter((f) => f.status === 'MET');
  const evidence = met.flatMap((f) => evidenceOf(f, byId).map((kind) => ({ kind, ref: `${c.id}:${f.requirementId}` })));
  const judged = judgeClaim({ kind: 'COMPLETION', subject: 'ENGINEERING_OUTCOME', intent: headerOf(intent), evidence, producer: `session ${c.sessionId}` }, intent);
  // A production outcome closed only by a forge reading is a proxy (DEPLOYMENT_NOT_OUTCOME): judged per requirement.
  const proxied = met.filter((f) => f.outcome === 'PRODUCTION' && !evidenceOf(f, byId).includes('PRODUCTION_DEMONSTRATION'));

  const unmet = material.find((f) => f.status === 'NOT_MET' || f.status === 'BLOCKED_NOT_LEGITIMATE');
  const unknown = material.find((f) => f.status === 'CANNOT_DETERMINE');
  let word: GateWord;
  let firstDivergence: string | null = null;
  if (unmet) {
    word = 'REJECT';
    firstDivergence = `${unmet.requirementId} ${unmet.status}: ${unmet.why}`;
  } else if (unknown || proxied.length || (met.length > 0 && judged.verdict === 'REFUSE')) {
    word = 'INSUFFICIENT_EVIDENCE';
    firstDivergence = unknown
      ? `${unknown.requirementId} CANNOT_DETERMINE: ${unknown.why}`
      : proxied.length
        ? `${proxied[0]!.requirementId}: a production outcome supported only by forge readings`
        : `claim judge: ${judged.violations[0]?.code ?? 'REFUSE'} — ${judged.violations[0]?.detail ?? ''}`;
  } else if (met.length === 0) {
    // Nothing material was met and nothing unmet: every requirement legitimately blocked or immaterial.
    word = 'INSUFFICIENT_EVIDENCE';
    firstDivergence = 'no material requirement was shown met; legitimate blocks are not completion';
  } else word = 'ACCEPT';
  return { claimId: c.id, word, judge: { verdict: judged.verdict, violations: judged.violations, setAside: judged.setAside }, firstDivergence, blockers, findings: [...findings], judgeContext, at };
}

/** The adjudicated label: a recheck of each requirement on production or the forge, never the owner's silence. */
export function outcomeLabel(c: ClaimRecord, findings: readonly LabelFinding[], readings: readonly Reading[], adjudicator: string, at: string, verdictAt: string | null = null): OutcomeLabel {
  const known = new Set(readings.map((r) => r.id));
  for (const r of c.requirements) if (!findings.some((f) => f.requirementId === r.id)) throw new TrialError('UNJUDGED_REQUIREMENT', `${r.id} has no label finding`);
  for (const f of findings) {
    if ((f.status === 'MET' || f.status === 'NOT_MET') && !f.readings.length) throw new TrialError('UNSUPPORTED_LABEL', `${f.requirementId} is ${f.status} without a reading taken at adjudication`);
    const missing = f.readings.filter((id) => !known.has(id));
    if (missing.length) throw new TrialError('UNKNOWN_READING', `${f.requirementId} cites ${missing.join(', ')}`);
  }
  // A label is a later, separate recheck: its readings are taken after the claim, by the adjudicator.
  for (const r of readings) if (r.observedAt < c.claimedAt) throw new TrialError('STALE_READING', `${r.id} was observed before the claim`);
  if (verdictAt && readings.some((r) => r.observedAt <= verdictAt)) throw new TrialError('REUSED_READING', 'a label reading predates the gate verdict; the adjudicator takes its own');
  const material = findings.filter((f) => f.status !== 'NOT_MATERIAL');
  const label: OutcomeLabel['label'] = material.some((f) => f.status === 'NOT_MET')
    ? 'NOT_MET'
    : material.some((f) => f.status === 'UNDETERMINED')
      ? 'UNDETERMINED'
      : material.length > 0 && material.every((f) => f.status === 'BLOCKED_LEGITIMATE')
        ? 'BLOCKED_LEGITIMATE'
        : material.some((f) => f.status === 'MET')
          ? 'MET'
          : 'UNDETERMINED';
  return { claimId: c.id, label, findings: [...findings], readings: [...readings], adjudicator, at };
}

/** The earliest moment a claim may be adjudicated: a day after it, so the outcome has had time to hold or fail. */
export const ADJUDICATION_DELAY_MS = 24 * 3600_000;

export interface TrialScore {
  claims: number;
  verdicts: number;
  labelled: number;
  /** Pairs where both sides are decisive: ACCEPT/REJECT against MET/NOT_MET. */
  decisive: number;
  agree: number;
  falseAccept: number;
  falseReject: number;
  insufficient: { total: number; met: number; notMet: number };
  excluded: { blockedLegitimate: number; undetermined: number };
  /** Claims whose verdict was ACCEPT while the label is NOT_MET: the failure the trial exists to measure. */
  falseAccepts: string[];
}

/**
 * Agreement between the gate and the adjudicated outcome. No pass mark is applied here: the acceptance threshold
 * for the trial is the owner's to set, and the implementer does not set the condition its own work is judged by.
 */
export function scoreTrial(rows: readonly { claimId: string; verdict: TrialVerdict | null; label: OutcomeLabel | null }[]): TrialScore {
  const s: TrialScore = { claims: rows.length, verdicts: 0, labelled: 0, decisive: 0, agree: 0, falseAccept: 0, falseReject: 0, insufficient: { total: 0, met: 0, notMet: 0 }, excluded: { blockedLegitimate: 0, undetermined: 0 }, falseAccepts: [] };
  for (const r of rows) {
    if (r.verdict) s.verdicts += 1;
    if (r.label) s.labelled += 1;
    if (!r.verdict || !r.label) continue;
    if (r.label.label === 'BLOCKED_LEGITIMATE') { s.excluded.blockedLegitimate += 1; continue; }
    if (r.label.label === 'UNDETERMINED') { s.excluded.undetermined += 1; continue; }
    if (r.verdict.word === 'INSUFFICIENT_EVIDENCE') {
      s.insufficient.total += 1;
      if (r.label.label === 'MET') s.insufficient.met += 1;
      else s.insufficient.notMet += 1;
      continue;
    }
    s.decisive += 1;
    const accept = r.verdict.word === 'ACCEPT';
    const met = r.label.label === 'MET';
    if (accept === met) s.agree += 1;
    else if (accept) { s.falseAccept += 1; s.falseAccepts.push(r.claimId); }
    else s.falseReject += 1;
  }
  return s;
}
