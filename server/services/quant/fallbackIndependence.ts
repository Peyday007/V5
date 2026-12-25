/**
 * Independence of a dependency's fallbacks, scored by common cause rather than
 * by count (FALL-37-3).
 *
 * Three acquisition channels on one suspended account are one failure. Two
 * suppliers behind one warehouse fail in the same outage. So the score here
 * is the number of **independent paths** — clusters of paths joined by any
 * common cause they share — never the number of named backups. Concentration
 * and the correlated tail are reported per common cause.
 *
 * It owns nothing and adds no second correlation model:
 *
 *  - The dependency, substitute, eligibility and readiness shapes are
 *    `fallbacks.ts`'; eligibility starts from its `ineligibility` (authority,
 *    obligations, an unverified evidence route) and adds the two things that
 *    module leaves to callers: a fallback that makes things worse, and safety.
 *  - At the level of a whole objective, shared exposure between activities is
 *    `challenge.ts` `detectSharedExposure` over the portfolio's own correlated
 *    worlds; `objectiveCommonCauses` reads it into the same per-cause shape.
 *
 * Four rules:
 *
 *  - **Count independence, not names.** Paths sharing a common cause, directly
 *    or through a chain of them, are one path.
 *  - **Diversity only when it pays.** An added fallback is recommended only
 *    when the expected loss it removes, plus any option value, exceeds its cost
 *    and the capital it exposes. A figure that is unknown is not judged
 *    (invariant 39): nothing is recommended on a blank.
 *  - **A fallback that makes things worse is not a fallback.** Any harm class
 *    makes it `HARMFUL` and ineligible; so does failing obligations, authority
 *    or safety.
 *  - **Unknown is reconciled, never retried** (invariant 26). An unknown
 *    external confirmation yields `RECONCILE_FIRST`. There is no retry action.
 */
import { OUTREACH_EVIDENCE_POLICY } from '../goals/evidenceAuthority.ts';
import { ineligibility, type Dependency, type Substitute } from './fallbacks.ts';
import { detectSharedExposure, type ActivityFacts } from './challenge.ts';
import type { PortfolioProblem, PortfolioReading } from './portfolio.ts';
import { makeFigure, unknownFigure, type Figure } from './graph.ts';
import { getDb } from '../../db/database.ts';
import { recordBinEvent } from '../../repos/bins.ts';

/* ------------------------------------------------------------------------- */
/* Shapes                                                                     */
/* ------------------------------------------------------------------------- */

/** Ways a fallback can make things worse. Each one alone makes it ineligible. */
export const HARM_CLASSES = [
  'EXTRA_COMMITMENTS',
  'DUPLICATE_PURCHASES',
  'CONFLICTING_CONTRACTS',
  'LOW_QUALITY_REPLACEMENT',
  'COMPLIANCE_BREACH',
  'DATA_DIVERGENCE',
  'LIQUIDITY_STRAIN',
  'SLOWER_EXECUTION',
] as const;
export type HarmClass = (typeof HARM_CLASSES)[number];

/** What is known about a substitute beyond `fallbacks.ts`' own fields. */
export interface FallbackAssessment {
  /** Harms switching to it would cause. Empty when none is identified. */
  harms?: HarmClass[];
  /** True only when it meets the safety constraints; null when nobody checked. */
  safe?: boolean | null;
  /** Outcome of an external effect already attempted toward it (an order, a booking). */
  externalConfirmation?: 'CONFIRMED' | 'REFUSED' | 'UNKNOWN' | null;
}

export type FallbackStatus = 'ELIGIBLE' | 'HARMFUL' | 'INELIGIBLE';

export interface FallbackEligibility {
  key: string;
  status: FallbackStatus;
  harms: HarmClass[];
  because: string[];
}

export interface IndependentPath {
  /** Every path in the cluster: `primary` and substitute keys. */
  members: string[];
  /** The common causes that join them. */
  commonCauses: string[];
  /** Whether the primary is in it: a backup that shares a cause with the primary does not back it up. */
  includesPrimary: boolean;
  /** Probability, for the period, that every member fails, or null when a figure is unknown. */
  failureProbability: number | null;
}

export interface CauseConcentration {
  cause: string;
  /** Paths (primary and eligible substitutes) resting on it. */
  paths: string[];
  /** Share of all scored paths that rest on it. */
  share: number;
  /** Whether any scored path survives if it fails. */
  survivorsIfItFails: string[];
  /** Probability it fails, as the caller stated, or null. */
  failureProbability: number | null;
  /** The correlated tail: probability that this cause takes down every scored path, or null when unknown. */
  tailProbability: number | null;
}

export interface IndependenceReading {
  dependency: string;
  /** Named backups, whatever they share. Reported only to show the difference. */
  namedBackups: number;
  /** Independent paths besides the primary's own cluster: the real score. */
  independentBackups: number;
  paths: IndependentPath[];
  concentration: CauseConcentration[];
  /** Probability that every scored path fails together, or null when a figure is unknown. */
  jointFailureProbability: number | null;
  eligibility: FallbackEligibility[];
  /** What would make the reading complete. */
  missing: string[];
}

export type DiversityVerdict = 'RECOMMENDED' | 'NOT_WORTH_IT' | 'NOT_JUDGED';

export interface DiversityReading {
  candidate: string;
  verdict: DiversityVerdict;
  /** Expected loss before and after adding it, in the cash unit, or null. */
  expectedLossBefore: number | null;
  expectedLossAfter: number | null;
  optionValue: number | null;
  cost: number | null;
  capitalExposure: number | null;
  because: string;
}

export type FallbackAction = 'SWITCH' | 'RECONCILE_FIRST' | 'INELIGIBLE';

/* ------------------------------------------------------------------------- */
/* Eligibility                                                                */
/* ------------------------------------------------------------------------- */

/** Whether a substitute may be switched to: `fallbacks.ts` eligibility, plus harm and safety. */
export function assessEligibility(substitute: Substitute, assessment: FallbackAssessment = {}): FallbackEligibility {
  const harms = [...new Set(assessment.harms ?? [])];
  const because = ineligibility(substitute);
  if (assessment.safe === false) because.push('it breaks a safety constraint');
  else if (assessment.safe === undefined || assessment.safe === null) because.push('whether it meets the safety constraints has not been checked');
  if (harms.length > 0) {
    return { key: substitute.key, status: 'HARMFUL', harms, because: [`switching to it makes things worse: ${harms.map((h) => h.toLowerCase().replace(/_/g, ' ')).join(', ')}`, ...because] };
  }
  return { key: substitute.key, status: because.length === 0 ? 'ELIGIBLE' : 'INELIGIBLE', harms, because };
}

/**
 * What to do about switching to one substitute now. An unknown external
 * confirmation, or authority nobody has recorded, is reconciled first; there
 * is no retry (invariant 26).
 */
export function nextFallbackAction(substitute: Substitute, assessment: FallbackAssessment = {}): { action: FallbackAction; because: string[] } {
  if (assessment.externalConfirmation === 'UNKNOWN') {
    return { action: 'RECONCILE_FIRST', because: ['an earlier effect toward it has no confirmed outcome; establish what happened before acting again, and never repeat it blind'] };
  }
  const reading = assessEligibility(substitute, assessment);
  if (reading.status === 'HARMFUL') return { action: 'INELIGIBLE', because: reading.because };
  if (substitute.eligibility.authorized === null || substitute.eligibility.meetsObligations === null || assessment.safe === null || assessment.safe === undefined) {
    if (substitute.eligibility.authorized !== false && substitute.eligibility.meetsObligations !== false && assessment.safe !== false && !(substitute.evidenceRoute && !substitute.evidenceRoute.verified)) {
      return { action: 'RECONCILE_FIRST', because: reading.because };
    }
  }
  return reading.status === 'ELIGIBLE' ? { action: 'SWITCH', because: [] } : { action: 'INELIGIBLE', because: reading.because };
}

/* ------------------------------------------------------------------------- */
/* Independence                                                               */
/* ------------------------------------------------------------------------- */

const known = (figure: Figure | null | undefined): number | null =>
  figure && figure.status !== 'UNKNOWN' && figure.value !== null && Number.isFinite(figure.value) ? figure.value : null;

interface PathNode {
  key: string;
  causes: string[];
  probability: number | null;
}

/**
 * Paths joined by any common cause they share, directly or through a chain of
 * them: each group fails together when that cause fails. Exported so every
 * reliability reading counts independence the same way (fallbackSwitch.ts
 * `pathwayReliability`).
 */
export function clusterByCommonCause<T extends { key: string; causes: readonly string[] }>(nodes: readonly T[]): T[][] {
  const parent = new Map(nodes.map((n) => [n.key, n.key]));
  const find = (k: string): string => {
    let at = k;
    while (parent.get(at) !== at) at = parent.get(at)!;
    return at;
  };
  const byCause = new Map<string, string>();
  for (const node of nodes) {
    for (const cause of node.causes) {
      const first = byCause.get(cause);
      if (first === undefined) byCause.set(cause, node.key);
      else parent.set(find(node.key), find(first));
    }
  }
  const groups = new Map<string, T[]>();
  for (const node of nodes) {
    const root = find(node.key);
    groups.set(root, [...(groups.get(root) ?? []), node]);
  }
  return [...groups.values()];
}

/**
 * The independence of a dependency's fallbacks. Only eligible substitutes that
 * are validated or reserved are scored as paths — a located one is not
 * capacity and a harmful one is not a fallback — but every one is listed in
 * `eligibility` with its reason.
 */
export function scoreIndependence(
  dependency: Dependency,
  options: { assessments?: Record<string, FallbackAssessment>; causeFailure?: Record<string, number> } = {},
): IndependenceReading {
  const assessments = options.assessments ?? {};
  const causeFailure = options.causeFailure ?? {};
  const eligibility = dependency.substitutes.map((one) => assessEligibility(one, assessments[one.key]));
  const scored = dependency.substitutes.filter((one, i) => eligibility[i]!.status === 'ELIGIBLE' && one.readiness !== 'LOCATED');
  const nodes: PathNode[] = [
    { key: 'primary', causes: [...new Set(dependency.commonCauses ?? [])], probability: known(dependency.primaryFailureProbability) },
    ...scored.map((one) => ({ key: one.key, causes: [...new Set(one.commonCauses ?? [])], probability: known(one.failureProbability) })),
  ];
  const missing: string[] = [];
  for (const node of nodes) if (node.probability === null) missing.push(`failure probability of ${node.key}`);
  const allCauses = [...new Set(nodes.flatMap((n) => n.causes))].sort();
  for (const cause of allCauses) if (causeFailure[cause] === undefined) missing.push(`failure probability of common cause ${cause}`);

  const causeP = (causes: string[]): number | null => {
    let none = 1;
    for (const cause of causes) {
      const p = causeFailure[cause];
      if (p === undefined) return null;
      none *= 1 - p;
    }
    return 1 - none;
  };

  const paths: IndependentPath[] = clusterByCommonCause(nodes).map((members) => {
    const causes = [...new Set(members.flatMap((m) => m.causes))].sort();
    // A path whose causes are shared fails if a shared cause fails, or else if every member fails on its own.
    const shared = causes.filter((c) => members.filter((m) => m.causes.includes(c)).length > 1 || members.length === 1);
    const pCause = causeP(shared);
    const own = members.every((m) => m.probability !== null) ? members.reduce((acc, m) => acc * m.probability!, 1) : null;
    const failureProbability = pCause === null || own === null ? null : pCause + (1 - pCause) * own;
    return {
      members: members.map((m) => m.key).sort((a, b) => (a === 'primary' ? -1 : b === 'primary' ? 1 : a.localeCompare(b))),
      commonCauses: causes,
      includesPrimary: members.some((m) => m.key === 'primary'),
      failureProbability,
    };
  });
  paths.sort((a, b) => Number(b.includesPrimary) - Number(a.includesPrimary) || a.members[0]!.localeCompare(b.members[0]!));

  const jointFailureProbability = paths.every((p) => p.failureProbability !== null) ? paths.reduce((acc, p) => acc * p.failureProbability!, 1) : null;

  const concentration: CauseConcentration[] = allCauses.map((cause) => {
    const on = nodes.filter((n) => n.causes.includes(cause)).map((n) => n.key);
    const survivors = nodes.filter((n) => !n.causes.includes(cause)).map((n) => n.key);
    const p = causeFailure[cause] ?? null;
    return {
      cause,
      paths: on,
      share: on.length / nodes.length,
      survivorsIfItFails: survivors,
      failureProbability: p,
      tailProbability: survivors.length === 0 ? p : p === null ? null : (() => {
        const rest = survivors.map((k) => nodes.find((n) => n.key === k)!.probability);
        return rest.every((x) => x !== null) ? p * rest.reduce((acc, x) => acc * x!, 1) : null;
      })(),
    };
  });
  concentration.sort((a, b) => b.share - a.share || a.cause.localeCompare(b.cause));

  return {
    dependency: dependency.key,
    namedBackups: dependency.substitutes.length,
    independentBackups: paths.filter((p) => !p.includesPrimary).length,
    paths,
    concentration,
    jointFailureProbability,
    eligibility,
    missing,
  };
}

/**
 * Whether adding one more fallback is worth it: recommended only when the
 * expected loss it removes plus its option value exceeds its cost plus the
 * capital it exposes. Any unknown figure leaves it `NOT_JUDGED`.
 */
export function judgeDiversity(
  dependency: Dependency,
  candidate: Substitute,
  economics: { cost: Figure; capitalExposure: Figure; optionValue?: Figure | null },
  options: { assessments?: Record<string, FallbackAssessment>; causeFailure?: Record<string, number> } = {},
): DiversityReading {
  const base = { candidate: candidate.key, optionValue: null as number | null, cost: known(economics.cost), capitalExposure: known(economics.capitalExposure) };
  const eligible = assessEligibility(candidate, options.assessments?.[candidate.key]);
  if (eligible.status !== 'ELIGIBLE') {
    return { ...base, verdict: 'NOT_WORTH_IT', expectedLossBefore: null, expectedLossAfter: null, because: `It is not an eligible fallback: ${eligible.because.join('; ')}.` };
  }
  const before = scoreIndependence(dependency, options);
  const after = scoreIndependence({ ...dependency, substitutes: [...dependency.substitutes, { ...candidate, readiness: candidate.readiness === 'LOCATED' ? 'VALIDATED' : candidate.readiness }] }, options);
  const cashAtRisk = known(dependency.consequence.cashAtRisk);
  const optionValue = economics.optionValue === undefined || economics.optionValue === null ? 0 : known(economics.optionValue);
  const gaps: string[] = [];
  if (cashAtRisk === null) gaps.push('cash at risk');
  if (before.jointFailureProbability === null || after.jointFailureProbability === null) gaps.push(...new Set([...before.missing, ...after.missing]));
  if (base.cost === null) gaps.push('the cost of adding it');
  if (base.capitalExposure === null) gaps.push('the capital it exposes');
  if (optionValue === null) gaps.push('its option value');
  if (gaps.length > 0) {
    return { ...base, verdict: 'NOT_JUDGED', expectedLossBefore: null, expectedLossAfter: null, because: `Not judged until these are known: ${gaps.join('; ')}.` };
  }
  const lossBefore = before.jointFailureProbability! * cashAtRisk!;
  const lossAfter = after.jointFailureProbability! * cashAtRisk!;
  const gain = lossBefore - lossAfter + optionValue!;
  const price = base.cost! + base.capitalExposure!;
  const independentGain = after.independentBackups > before.independentBackups;
  return {
    ...base,
    optionValue,
    expectedLossBefore: lossBefore,
    expectedLossAfter: lossAfter,
    verdict: gain > price ? 'RECOMMENDED' : 'NOT_WORTH_IT',
    because:
      `${independentGain ? 'It adds an independent path' : 'It shares a common cause with an existing path and adds no independent one'}; ` +
      `it removes ${(lossBefore - lossAfter).toFixed(2)} of expected loss plus ${optionValue!.toFixed(2)} of option value, against ${price.toFixed(2)} of cost and capital exposure.`,
  };
}

/* ------------------------------------------------------------------------- */
/* The whole objective                                                        */
/* ------------------------------------------------------------------------- */

/**
 * Common causes across an objective's activities, read from `challenge.ts`
 * `detectSharedExposure` over the portfolio's own correlated worlds — not a
 * second correlation model. Each shared exposure becomes a cause with the
 * activities resting on it and the reach if it fails.
 */
export function objectiveCommonCauses(problem: PortfolioProblem, best: PortfolioReading, facts: Record<string, ActivityFacts> = {}): Array<{
  cause: string;
  activities: string[];
  share: number;
  failureProbability: number | null;
  reachAsPlanned: number;
  reachIfItFails: number;
}> {
  const report = detectSharedExposure(problem, best, facts);
  const members = best.keys.length || 1;
  return report.exposures
    .map((e) => ({
      cause: `${e.kind}:${e.id}`,
      activities: e.members,
      share: e.members.length / members,
      failureProbability: e.failureProbability,
      reachAsPlanned: e.reachAsPlanned,
      reachIfItFails: e.reachIfItFails,
    }))
    .sort((a, b) => b.share - a.share || a.cause.localeCompare(b.cause));
}

/* ------------------------------------------------------------------------- */
/* On production rows: a project's acquisition paths (FALL-37-3)              */
/* ------------------------------------------------------------------------- */

/**
 * The reading `assessProjectIndependence` runs on a project's real outreach,
 * recorded on the ledger whenever it changes.
 */
export const FALLBACK_INDEPENDENCE_EVENT = 'FALLBACK_INDEPENDENCE_SCORED';

/** One acquisition path as the outcome rows state it: a mechanism on a channel, with what it measurably reached. */
export interface AcquisitionPath {
  mechanism: string;
  channel: string;
  /** Distinct opportunity records for legacy readings; actual prospect count only in admitted cohort readings. */
  contacts: number;
  /** Legacy outcome rows are context, not an authenticated, eligible, mature buyer cohort.
   * Undefined is reserved for pure structural models; a live reader must declare its scope. */
  evidenceScope?: 'LEGACY_UNSCOPED' | 'MATURE_UNIQUE_OFFER';
  /**
   * What the same rows measured about how the path performs — the facts a
   * harm is read from (`pathHarms`). Absent when nothing was read; a path that
   * states none of them is never judged harmful on a blank.
   */
  measured?: PathMeasures;
}

/** One path's measured performance, from its own `cash_outcomes` rows. */
export interface PathMeasures {
  /** CONTACT_RESULT rows (each contact's terminal result). */
  contactResults: number;
  /** Of those, the channel itself refused (`CONTACT_UNDELIVERABLE`). */
  undeliverable: number;
  /** Deals agreed through it (ACCEPTED_PRICE rows). */
  accepted: number;
  /** Of those, refunded (REFUNDED rows). */
  refunded: number;
  /** Mean first-contact → agreement time, in ms, or null when no agreement measured it. */
  meanTimeToAgreementMs: number | null;
}

/** A harm one substitute path would cause, with the measurement it was read from. */
export interface PathHarm {
  harm: HarmClass;
  because: string;
}

/** Fewer measured results than this say nothing about a path's quality. */
export const HARM_MIN_RESULTS = 4;
/** A path the channel refuses for more than this share of its contacts is a low-quality replacement. */
export const HARM_UNDELIVERABLE_SHARE = 0.5;
/** A path that takes more than this multiple of the primary's time to agreement slows execution. */
export const HARM_SLOWER_FACTOR = 2;

/**
 * Whether switching from the primary to one substitute path makes things worse,
 * read only from what both paths' outcome rows measured (FALL-37-3: "evaluate
 * when the fallback itself makes things worse"). Three harms are measurable
 * from those rows, and each needs enough results to say anything:
 *
 *  - LOW_QUALITY_REPLACEMENT — the channel refused most of the path's contacts
 *    (bounces, closed inboxes), or most deals it agreed were refunded.
 *  - SLOWER_EXECUTION — its measured time to agreement is more than twice the
 *    primary's, both measured.
 *
 * A harm no row states is never assumed: an unmeasured path has none here,
 * and stays unchecked for safety rather than being called harmless.
 */
export function pathHarms(primary: AcquisitionPath, path: AcquisitionPath): PathHarm[] {
  const m = path.measured;
  if (!m || path.evidenceScope === 'LEGACY_UNSCOPED' || primary.evidenceScope === 'LEGACY_UNSCOPED') return [];
  const harms: PathHarm[] = [];
  const low: string[] = [];
  if (m.contactResults >= HARM_MIN_RESULTS && m.undeliverable / m.contactResults > HARM_UNDELIVERABLE_SHARE) {
    low.push(`the channel refused ${m.undeliverable} of its ${m.contactResults} measured contact result(s)`);
  }
  if (m.accepted > 0 && m.refunded * 2 > m.accepted && m.accepted + m.refunded >= HARM_MIN_RESULTS / 2) {
    low.push(`${m.refunded} of its ${m.accepted} agreed deal(s) were refunded`);
  }
  if (low.length > 0) harms.push({ harm: 'LOW_QUALITY_REPLACEMENT', because: low.join('; ') });
  const theirs = m.meanTimeToAgreementMs;
  const ours = primary.measured?.meanTimeToAgreementMs ?? null;
  if (theirs !== null && ours !== null && ours > 0 && theirs > ours * HARM_SLOWER_FACTOR) {
    harms.push({
      harm: 'SLOWER_EXECUTION',
      because: `its mean time to agreement (${Math.round(theirs / 3_600_000)} h) is over ${HARM_SLOWER_FACTOR}× the primary's (${Math.round(ours / 3_600_000)} h)`,
    });
  }
  return harms;
}

/** The harms of every substitute of a project's acquisition dependency, keyed as `acquisitionDependency` keys them. */
export function acquisitionHarms(paths: readonly AcquisitionPath[]): Record<string, PathHarm[]> {
  const ranked = rankPaths(paths);
  const primary = ranked[0];
  if (!primary) return {};
  return Object.fromEntries(ranked.slice(1).map((p) => [pathKey(p), pathHarms(primary, p)]));
}

const pathKey = (p: AcquisitionPath): string => `${p.mechanism} @ ${p.channel}`;

export interface ProjectIndependenceRecord {
  /** Stable for one reading: a refresh that reads the same way writes nothing. */
  signature: string;
  dependency: Dependency;
  independence: IndependenceReading;
  /** Per substitute: what to do about switching to it now. */
  actions: { key: string; action: FallbackAction; because: string[] }[];
  /** Per substitute: whether keeping it as a diverse path is judged worth its cost. */
  diversity: DiversityReading[];
  /** Per substitute: the harms its rows measured, with the measurement (empty when none). */
  harms?: Record<string, PathHarm[]>;
  at: string;
}

/** Paths that reached anyone, most prospects first: the first is the primary. */
function rankPaths(paths: readonly AcquisitionPath[]): AcquisitionPath[] {
  return [...paths].filter((p) => p.contacts > 0).sort((a, b) => b.contacts - a.contacts || a.mechanism.localeCompare(b.mechanism) || a.channel.localeCompare(b.channel));
}

/** The common cause a path rests on: the sending channel's account it goes out through. */
export function channelCause(channel: string): string {
  return `channel account: ${channel}`;
}

function observed(meaning: string, unit: string, value: number, source: string): Figure {
  const made = makeFigure({ meaning, unit, value, status: 'OBSERVED', source });
  return made.ok ? made.figure : unknownFigure(meaning, unit);
}

/**
 * A project's acquisition dependency, built from what its outcome rows
 * measured — the rows the outreach funnel reads (`cash_outcomes`
 * CONTACT_RESULT, by mechanism and channel). The path that reached the most
 * prospects is the primary; every other path that measurably ran is a
 * substitute, VALIDATED because it did run. Each path rests on the channel
 * account it goes out through, so three campaigns on one provider account are
 * scored as one path. Nothing that no row states is filled in: failure
 * probabilities, cash at risk, switching cost and time stay unknown, and
 * the obligations an outreach path carries are the ones the primary's rows state
 * — none — so a substitute meets them. Authority is the standing commercial
 * authority to contact buyers (`fallbackSwitch.ts` `authorityForSwitch`, the
 * one path every caller uses), and null when nobody has granted or refused it.
 * Pure: null when there is no path to read.
 */
export function acquisitionDependency(
  projectId: string,
  paths: readonly AcquisitionPath[],
  authority: { ok: boolean | null; reason: string },
): Dependency | null {
  const ranked = rankPaths(paths);
  const primary = ranked[0];
  if (!primary) return null;
  const keyOf = pathKey;
  const source = (p: AcquisitionPath) => `cash_outcomes CONTACT_RESULT rows of project ${projectId}, mechanism "${p.mechanism}", channel "${p.channel}"`;
  return {
    key: `acquisition:${projectId}`,
    label: `buyer acquisition for project ${projectId}`,
    servesActivity: 'reaching buyers: every revenue pathway of the project starts here',
    primaryPath: primary.evidenceScope === 'LEGACY_UNSCOPED' ? `${keyOf(primary)} (${primary.contacts} opportunity records; buyer exposure unverified)` : `${keyOf(primary)} (${primary.contacts} prospect(s) reached)`,
    primaryFailureProbability: unknownFigure(`${keyOf(primary)} fails this period`, 'probability', ['a measured failure rate of the path']),
    commonCauses: [channelCause(primary.channel)],
    failureModes: [],
    substitutes: ranked.slice(1).map((p): Substitute => ({
      key: keyOf(p),
      label: `${p.mechanism} through ${p.channel}`,
      changes: p.channel === primary.channel ? ['SEGMENT'] : ['DISTRIBUTION'],
      readiness: p.evidenceScope === 'LEGACY_UNSCOPED' ? 'LOCATED' : 'VALIDATED',
      ...(p.evidenceScope === 'LEGACY_UNSCOPED' ? { evidenceRoute: { verified: false, basis: 'legacy contact outcomes lack unique eligible buyer, exact offer, exposure and maturity proof' } } : {}),
      capacity: p.evidenceScope === 'LEGACY_UNSCOPED'
        ? unknownFigure(`${keyOf(p)}: prospects reached`, 'prospects', ['unique eligible buyer exposure and offer scope'])
        : observed(`${keyOf(p)}: prospects reached`, 'prospects', p.contacts, source(p)),
      failureProbability: unknownFigure(`${keyOf(p)} fails this period`, 'probability', ['a measured failure rate of the path']),
      commonCauses: [channelCause(p.channel)],
      eligibility: {
        authorized: authority.ok,
        meetsObligations: true,
        basis: `authority: ${authority.reason}; obligations: the primary outreach path carries none of its own, so there are none to meet`,
      },
      switchingCost: null,
      timeToSwitchDays: null,
      overrides: {},
      recoveryVerification: 'the path records new contact results after the switch',
    })),
    consequence: {
      cashAtRisk: unknownFigure('cash lost if acquisition fails and nothing recovers it', 'cents', ['a stated value of the pipeline acquisition feeds']),
      obligations: [],
      capability: 'reaching new buyers',
      tolerableLoss: unknownFigure('tolerable expected loss from acquisition', 'cents', ['a person states it']),
    },
  };
}

/**
 * Score one dependency the way production reads it: independence by common
 * cause, eligibility (a harmful or unchecked fallback is not one), the next
 * action per substitute (an unknown confirmation is reconciled, never
 * retried), and whether each substitute is worth keeping as a diverse path —
 * judged against the dependency without it, and not judged on a blank.
 * `safe` is what is known about the safety constraints of the paths: the
 * standing authority is what permits outreach at all, so a path is safe only
 * when it is granted and unknown when nobody has said. `harms` are what each
 * substitute's own rows measured (`acquisitionHarms`); a substitute with a
 * harm is HARMFUL and never switched to. Pure.
 */
export function scoreDependency(
  dependency: Dependency,
  safe: boolean | null,
  harms: Record<string, readonly PathHarm[]> = {},
): Pick<ProjectIndependenceRecord, 'independence' | 'actions' | 'diversity'> {
  const assessments: Record<string, FallbackAssessment> = Object.fromEntries(
    dependency.substitutes.map((s) => [s.key, { safe, harms: [...new Set((harms[s.key] ?? []).map((h) => h.harm))] }]),
  );
  const independence = scoreIndependence(dependency, { assessments });
  const actions = dependency.substitutes.map((s) => ({ key: s.key, ...nextFallbackAction(s, assessments[s.key]) }));
  const diversity = dependency.substitutes.map((candidate) =>
    judgeDiversity(
      { ...dependency, substitutes: dependency.substitutes.filter((s) => s.key !== candidate.key) },
      candidate,
      {
        cost: candidate.switchingCost ?? unknownFigure(`cost of keeping ${candidate.key} ready`, 'cents'),
        capitalExposure: unknownFigure(`capital ${candidate.key} exposes`, 'cents'),
      },
      { assessments },
    ),
  );
  return { independence, actions, diversity };
}

/** Each acquisition path the project's outcome rows state: mechanism, channel and prospects reached. */
export async function readAcquisitionPaths(projectId: string): Promise<AcquisitionPath[]> {
  const rows = await getDb().all<{
    mechanism: string | null;
    channel: string | null;
    n: number | null;
    results: number | null;
    undeliverable: number | null;
    accepted: number | null;
    refunded: number | null;
    mean_ms: number | string | null;
  }>(
    `SELECT mechanism, channel,
            COUNT(DISTINCT CASE WHEN kind = 'CONTACT_RESULT' THEN opportunity_id END) AS n,
            SUM(CASE WHEN kind = 'CONTACT_RESULT' THEN 1 ELSE 0 END) AS results,
            SUM(CASE WHEN kind = 'CONTACT_RESULT' AND value_text = 'CONTACT_UNDELIVERABLE' THEN 1 ELSE 0 END) AS undeliverable,
            SUM(CASE WHEN kind = 'ACCEPTED_PRICE' THEN 1 ELSE 0 END) AS accepted,
            SUM(CASE WHEN kind = 'REFUNDED' THEN 1 ELSE 0 END) AS refunded,
            AVG(CASE WHEN kind = 'TIME_TO_AGREEMENT' THEN value_ms END) AS mean_ms
       FROM cash_outcomes
      WHERE project_id = ? AND kind IN ('CONTACT_RESULT', 'ACCEPTED_PRICE', 'REFUNDED', 'TIME_TO_AGREEMENT')
      GROUP BY mechanism, channel ORDER BY mechanism, channel`,
    [projectId],
  );
  return rows.map((r) => {
    const mean = r.mean_ms === null || r.mean_ms === undefined ? null : Number(r.mean_ms);
    return {
      mechanism: r.mechanism ?? 'unspecified',
      channel: r.channel ?? 'unspecified',
      contacts: Number(r.n ?? 0),
      evidenceScope: 'LEGACY_UNSCOPED',
      measured: {
        contactResults: Number(r.results ?? 0),
        undeliverable: Number(r.undeliverable ?? 0),
        accepted: Number(r.accepted ?? 0),
        refunded: Number(r.refunded ?? 0),
        meanTimeToAgreementMs: mean !== null && Number.isFinite(mean) ? mean : null,
      },
    };
  });
}

/** The last independence reading recorded for a project, or null. */
export async function readProjectIndependence(projectId: string): Promise<ProjectIndependenceRecord | null> {
  const row = await getDb().get<{ measures: string | null }>(
    `SELECT measures FROM bin_events WHERE event_type = ? AND project_id = ? ORDER BY at DESC, id DESC LIMIT 1`,
    [FALLBACK_INDEPENDENCE_EVENT, projectId],
  );
  try {
    const value = (JSON.parse(row?.measures ?? '{}') as { independence?: ProjectIndependenceRecord }).independence;
    return value && typeof value.signature === 'string' && value.signature.startsWith(OUTREACH_EVIDENCE_POLICY + ':') ? value : null;
  } catch {
    return null;
  }
}

/** What a reading is, without the counts that move on every new contact: a new contact alone is not a new reading. */
function signatureOf(primary: string, dependency: Dependency, scored: Pick<ProjectIndependenceRecord, 'independence' | 'actions' | 'diversity'>): string {
  return OUTREACH_EVIDENCE_POLICY + ':' + JSON.stringify([
    primary,
    dependency.substitutes.map((s) => [s.key, s.eligibility.authorized]),
    scored.independence.independentBackups,
    scored.independence.paths.map((p) => p.members),
    scored.independence.eligibility.map((e) => [e.key, e.status]),
    scored.actions.map((a) => [a.key, a.action]),
    scored.diversity.map((d) => [d.candidate, d.verdict]),
  ]);
}

/**
 * The production path (FALL-37-3): on every cash-knowledge refresh
 * (`knowledge.ts` `loadCashKnowledge`), score the independence of the
 * project's real acquisition paths by common cause and reject the fallbacks
 * that are not eligible, and record the reading on the append-only ledger
 * (`bin_events`) whenever it changes. With no outreach on record there is
 * nothing to score and nothing is written. It decides nothing and switches
 * nothing: discovery and execution go on exactly as before.
 */
export async function assessProjectIndependence(
  projectId: string,
  deps: {
    paths?: () => Promise<AcquisitionPath[]>;
    authority?: () => Promise<{ ok: boolean | null; reason: string }>;
    last?: () => Promise<ProjectIndependenceRecord | null>;
    record?: typeof recordBinEvent;
    now?: () => string;
  } = {},
): Promise<{ record: ProjectIndependenceRecord | null; written: boolean }> {
  const paths = await (deps.paths ?? (() => readAcquisitionPaths(projectId)))();
  if (!paths.some((p) => p.contacts > 0)) return { record: null, written: false };
  const authority = await (deps.authority ?? (async () => {
    // Loaded when used: the switch module reads this one.
    const { authorityForSwitch } = await import('./fallbackSwitch.ts');
    return authorityForSwitch(projectId, 'CONTACT_BUYER');
  }))();
  const dependency = acquisitionDependency(projectId, paths, authority);
  if (!dependency) return { record: null, written: false };
  const harms = acquisitionHarms(paths);
  const scored = scoreDependency(dependency, authority.ok === true ? true : authority.ok === false ? false : null, harms);
  const primary = rankPaths(paths)[0]!;
  const signature = signatureOf(`${primary.mechanism} @ ${primary.channel}`, dependency, scored);
  const last = await (deps.last ?? (() => readProjectIndependence(projectId)))();
  if (last?.signature === signature) return { record: last, written: false };
  const record: ProjectIndependenceRecord = { signature, dependency, ...scored, harms, at: deps.now?.() ?? new Date().toISOString() };
  const shared = scored.independence.concentration[0];
  await (deps.record ?? recordBinEvent)({
    eventType: FALLBACK_INDEPENDENCE_EVENT,
    projectId,
    workloadClass: 'fallback-independence',
    outcome: 'SCORED',
    reason: (
      `${dependency.key}: ${scored.independence.namedBackups} named backup(s), ${scored.independence.independentBackups} independent; ` +
      (shared ? `most concentrated cause "${shared.cause}" under ${shared.paths.length} path(s)` : 'no common cause stated')
    ).slice(0, 480),
    evidenceClass: paths.some((p) => p.evidenceScope === 'LEGACY_UNSCOPED') ? 'UNKNOWN' : 'MEASURED',
    measures: { independence: record },
  });
  return { record, written: true };
}
