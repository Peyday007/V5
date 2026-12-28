/**
 * The probe reader for META-18-1 (S-0191, S-0192): no anchoring to the owner's
 * example categories, and an unfamiliar category can outrank familiar ones.
 *
 * Read-only. For every project it reads the live industry map and its
 * constraints through the existing repositories, ranks them exactly as a
 * goal's discovery does (`rankSubjectMarkets`), and demonstrates on those rows:
 *
 * 1. every live subject is ranked — no shortlist, fixed count or quota;
 * 2. the order is label-invariant — each subject's evidence, scored again with
 *    its label replaced by a neutral token, keeps its place, and the order the
 *    production ranker gave is the order its evidence earns;
 * 3. seed origin confers no advantage — the same rows ranked with every origin
 *    set to SEED, and again to DISCOVERED, give the same order and scores;
 * 4. the criteria each place rests on are economics, scale, time to cash,
 *    capital, feasibility and risk, each a finite reading on every subject.
 *
 * It also scans `server/services/industry` for a category whitelist: a
 * constant holding the example categories, or named as an allow-list,
 * shortlist or quota. None may narrow the search.
 *
 * Each subject's evidence is its subtree on the map and the facts research
 * filed under that subtree (`subjectEvidence`, the read `rankSubjectMarkets`
 * makes); since W-9 no reference pack is looked up by a map subject's name.
 * The label is still replaced in the assembled evidence rather than on the
 * node, so the demonstration asks exactly the requirement's question — does
 * the score read the name — whatever the evidence was assembled from.
 *
 * No table, scheduler, store or authority path: it reads rows the industry,
 * construction-fact and project repositories already serve and writes nothing.
 */
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { listConstraintsForProject, listNodes } from '../../../repos/industry.ts';
import { listProjectConstructionFacts } from '../../../repos/construction.ts';
import { listProjects } from '../../../repos/projects.ts';
import type { IndustryNode, OpportunityConstraint } from '../../../domain/types.ts';
import type { Fact, IndustryEvidence } from '../../../domain/construction.ts';
import { marketOfEvidence, rankMarkets, rankSubjectMarkets, subjectEvidence, type MarketCandidate, type MarketCriteria, type RankedSubject } from './origins.ts';

/** The criteria a place in the ranking rests on, and the reading of each (META-18-1). */
export const RANKING_CRITERIA = {
  economics: 'monthlyContributionUsd',
  scale: 'monthlyContributionUsd',
  'time to cash': 'timeFactor',
  capital: 'capitalFactor',
  feasibility: 'feasibility',
  risk: 'riskFactor',
} as const satisfies Record<string, keyof MarketCriteria>;
export type RankingCriterion = keyof typeof RANKING_CRITERIA;

/** The owner's example categories (S-0191). Named only so the scan can prove no constant narrows the search to them. */
const EXAMPLE_CATEGORY = /^(?:insurance\s+)?(?:brokerage|subcontract(?:ing|or|ors)?|distribution|insurance|manufactur(?:e|ing|er|ers))$/i;
const WHITELIST_NAME = /(?:WHITE_?LIST|ALLOW_?LIST|SHORT_?LIST|ALLOWED_(?:INDUSTR|CATEGOR|SUBJECT)|PREFERRED_(?:INDUSTR|CATEGOR|SUBJECT)|(?:INDUSTRY|CATEGORY)_(?:QUOTA|LIST|WHITELIST)|FAMILIAR_(?:INDUSTR|CATEGOR))/i;

export type AnchoringViolationKind = 'UNRANKED' | 'LABEL_ANCHORED' | 'RANKER_DIVERGED' | 'ORIGIN_ADVANTAGE' | 'CRITERIA_MISSING' | 'WHITELIST';

export interface AnchoringViolation {
  kind: AnchoringViolationKind;
  projectId: string | null;
  detail: string;
}

export interface WhitelistFinding {
  file: string;
  constant: string;
  why: string;
}

export interface SubjectCheck {
  live: number;
  ranked: number;
  /** Ranked subjects whose evidence gives them a score above zero. */
  scored: number;
  /**
   * Whether the evidence decides this project's order: at least two subjects
   * with different scores. When every score is equal (typically all zero, no
   * economics recorded) the order is the row order, and label-invariance and
   * origin-neutrality hold trivially — they demonstrate nothing.
   */
  discriminating: boolean;
  violations: AnchoringViolation[];
}

export interface AnchoringReport {
  /** null is UNKNOWN: not every row could be read (the pool stayed saturated) and no violation was found in what was. */
  ok: boolean | null;
  detail: string;
  projects: number;
  /**
   * Whether every project's rows were read. `live`, `ranked`, `scored` and
   * `discriminating` count a complete reading only: when it is not complete
   * they are 0, because no field-wide demonstration exists, and what was judged
   * before reads stopped is in `judged`. The probe's verdict (`anchoringVerdict`)
   * reads "nothing demonstrated" as UNKNOWN, so a partial reading can never
   * become a FAIL by counting the projects it did manage to read.
   */
  complete: boolean;
  live: number;
  ranked: number;
  /** Ranked subjects scored above zero by their evidence. */
  scored: number;
  /** Projects whose order the evidence decides (two or more distinct scores); a pass needs at least one. */
  discriminating: number;
  /** What was judged on rows, complete or not: equal to the counts above when `complete`. */
  judged: { projects: number; live: number; ranked: number; scored: number; discriminating: number };
  /** Live subjects a person seeded, and those Brain discovered: both are ranked by the same criteria. */
  seeded: number;
  discovered: number;
  criteria: RankingCriterion[];
  filesScanned: number;
  whitelists: WhitelistFinding[];
  violations: AnchoringViolation[];
}

/** The ranker under test; production passes `rankSubjectMarkets`, a test may pass one that misbehaves. */
export type SubjectRanker = (nodes: readonly IndustryNode[], constraints: readonly OpportunityConstraint[], recorded: readonly Fact[]) => Promise<RankedSubject[]>;
/** How one subject's evidence becomes a market; production uses `marketOfEvidence` over its commercial roles. */
export type EvidenceScorer = (key: string, evidence: IndustryEvidence) => MarketCandidate;

export interface CheckOptions {
  rank?: SubjectRanker;
  score?: EvidenceScorer;
  /** The project's recorded construction facts; each subject reads those filed under its own subtree. */
  recorded?: readonly Fact[];
}

const orderOf = (ranked: readonly RankedSubject[]) => ranked.map((r) => r.node.id);
const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

async function defaultScorer(): Promise<EvidenceScorer> {
  const { commercialRoles } = await import('./roles.ts');
  return (key, evidence) => marketOfEvidence(key, evidence, commercialRoles(evidence));
}

/**
 * The four demonstrations on one project's rows. Reads nothing beyond its
 * arguments and writes nothing; the ranker and scorer default to production's.
 */
export async function checkSubjects(
  projectId: string | null,
  nodes: readonly IndustryNode[],
  constraints: readonly OpportunityConstraint[],
  options: CheckOptions = {},
): Promise<SubjectCheck> {
  const rank = options.rank ?? rankSubjectMarkets;
  const score = options.score ?? (await defaultScorer());
  const recorded = options.recorded ?? [];
  const violations: AnchoringViolation[] = [];
  const live = nodes.filter((n) => !n.retiredAt);
  if (live.length === 0) return { live: 0, ranked: 0, scored: 0, discriminating: false, violations };
  const ranked = await rank(nodes, constraints, recorded);
  const order = orderOf(ranked);

  // (1) Every live subject ranked, once: no shortlist, fixed count or quota.
  const liveIds = new Set(live.map((n) => n.id));
  const rankedIds = new Set(order);
  const missing = live.filter((n) => !rankedIds.has(n.id)).length;
  const extra = order.filter((id) => !liveIds.has(id)).length;
  if (missing > 0 || extra > 0 || rankedIds.size !== order.length) {
    violations.push({ kind: 'UNRANKED', projectId, detail: `${live.length} live subject(s), ${order.length} ranked (${missing} left out, ${extra} not live, ${order.length - rankedIds.size} repeated)` });
  }

  // (2) Label-invariance: the order each subject's evidence earns does not move when its label is a neutral token.
  const width = String(live.length).length;
  const labelled: MarketCandidate[] = [];
  const neutral: MarketCandidate[] = [];
  const idOfKey = new Map<string, string>();
  for (const [index, node] of live.entries()) {
    const evidence = await subjectEvidence(live, node, constraints, recorded);
    const key = `${String(index).padStart(width, '0')}:${node.id}`;
    idOfKey.set(key, node.id);
    labelled.push(score(key, evidence));
    const renamed = JSON.parse(JSON.stringify(evidence)) as IndustryEvidence;
    renamed.industry = `subject-${String(index).padStart(width, '0')}`;
    neutral.push(score(key, renamed));
  }
  const earned = rankMarkets(labelled).map((m) => idOfKey.get(m.key)!);
  const unlabelled = rankMarkets(neutral).map((m) => idOfKey.get(m.key)!);
  if (!same(earned, unlabelled)) {
    const moved = earned.filter((id, i) => unlabelled[i] !== id).length;
    violations.push({ kind: 'LABEL_ANCHORED', projectId, detail: `${moved} of ${earned.length} subject(s) change place when their label is replaced by a neutral token` });
  }
  if (missing === 0 && extra === 0 && !same(order, earned)) {
    const moved = order.filter((id, i) => earned[i] !== id).length;
    violations.push({ kind: 'RANKER_DIVERGED', projectId, detail: `${moved} of ${order.length} subject(s) sit where their evidence does not put them` });
  }

  // (3) Seed origin confers no advantage: every origin set to SEED, then to DISCOVERED, ranks the same.
  for (const origin of ['SEED', 'DISCOVERED'] as const) {
    const flipped = await rank(nodes.map((n) => ({ ...n, origin })), constraints, recorded);
    const scores = ranked.map((r) => r.criteria.score);
    const flippedScores = flipped.map((r) => r.criteria.score);
    if (!same(orderOf(flipped), order) || !same(flippedScores.map(String), scores.map(String))) {
      violations.push({ kind: 'ORIGIN_ADVANTAGE', projectId, detail: `ranking every subject as ${origin} changes the order or the scores` });
    }
  }

  // (4) Each place rests on the stated criteria, each a finite reading.
  const lacking = new Set<string>();
  for (const r of ranked) {
    for (const [criterion, field] of Object.entries(RANKING_CRITERIA)) {
      const v = (r.criteria as Partial<MarketCriteria>)[field];
      if (typeof v !== 'number' || !Number.isFinite(v)) lacking.add(criterion);
    }
  }
  if (lacking.size > 0) violations.push({ kind: 'CRITERIA_MISSING', projectId, detail: `no finite reading for ${[...lacking].join(', ')}` });

  const scores = ranked.map((r) => r.criteria.score).filter((v) => Number.isFinite(v));
  const scored = scores.filter((v) => v > 0).length;
  const discriminating = new Set(scores).size >= 2;
  return { live: live.length, ranked: order.length, scored, discriminating, violations };
}

/**
 * Constants in source that would narrow the search to named categories: an
 * array or Set literal holding two or more of the owner's example categories,
 * or a constant named as an allow-list, shortlist or category quota. Pure.
 */
export function findCategoryWhitelists(files: ReadonlyArray<{ path: string; text: string }>): WhitelistFinding[] {
  const found: WhitelistFinding[] = [];
  const decl = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=\s*(?:new\s+Set\s*(?:<[^>]*>)?\(\s*)?\[([^\]]*)\]/g;
  for (const f of files) {
    for (const m of f.text.matchAll(decl)) {
      const name = m[1]!;
      const literals = [...m[2]!.matchAll(/(['"`])([^'"`]*)\1/g)].map((s) => s[2]!.trim());
      const examples = literals.filter((s) => EXAMPLE_CATEGORY.test(s));
      if (examples.length >= 2) found.push({ file: f.path, constant: name, why: `holds example categories ${examples.join(', ')}` });
      else if (WHITELIST_NAME.test(name)) found.push({ file: f.path, constant: name, why: 'named as a category allow-list, shortlist or quota' });
    }
  }
  return found;
}

/** Every TypeScript source file under a directory, this reader excluded (it names the examples in order to look for them). */
async function sourcesUnder(root: string, dir: string, self: string): Promise<Array<{ path: string; text: string }>> {
  const out: Array<{ path: string; text: string }> = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await sourcesUnder(root, full, self)));
    else if (entry.name.endsWith('.ts') && full !== self) out.push({ path: relative(root, full), text: await readFile(full, 'utf8') });
  }
  return out;
}

/** The repository reads the probe reader makes; a test may substitute them. */
export interface RowReads {
  listProjects: () => Promise<Array<{ id: string }>>;
  listNodes: (projectId: string) => Promise<IndustryNode[]>;
  listConstraintsForProject: (projectId: string) => Promise<OpportunityConstraint[]>;
  listProjectConstructionFacts: (projectId: string) => Promise<Fact[]>;
}

/**
 * How long the reader waits out database pressure before it says UNKNOWN.
 *
 * Episode 1 of this repair gave up after `withPoolRetry`'s three attempts —
 * about 40 s — and a saturation episode on production lasts longer than that:
 * the pressure reading itself (§63) does not leave SHEDDING until five
 * continuous healthy minutes. A reader with less patience than the episode it
 * meets reports UNKNOWN every time it runs during one, so the probe could pass
 * only in the gaps. The reader now waits the episode out — without queueing a
 * checkout while the process reads SHEDDING, and resuming at the project it
 * stopped on rather than starting again — for up to `budgetMs` in all.
 */
export interface PressurePatience {
  /** Total time, across the whole reading, the reader may spend waiting on pressure. */
  budgetMs: number;
  /** The pause between looks at the pressure reading or between failed checkouts. */
  pauseMs: number;
  /** Whether the process currently reads SHEDDING; production asks `databasePressure()` (no database touched). */
  shedding?: () => Promise<boolean> | boolean;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** Past the pressure reading's own recovery window (5 min) plus the episode before it, measured from 2026-11-30's saturations. */
export const DEFAULT_PRESSURE_PATIENCE: PressurePatience = { budgetMs: 15 * 60_000, pauseMs: 15_000 };

export interface RowReadOptions {
  reads?: Partial<RowReads>;
  /** How a read is retried while the pool is saturated; production uses the operator's `withPoolRetry`. */
  retry?: <T>(work: () => Promise<T>) => Promise<T>;
  /** How long to wait out a saturation episode around those retries; `DEFAULT_PRESSURE_PATIENCE` unless a test substitutes one. */
  patience?: Partial<PressurePatience>;
  /** The ranker judged on each project's rows; production's `rankSubjectMarkets` unless a test substitutes one. */
  rank?: SubjectRanker;
}

const DEFAULT_READS: RowReads = {
  listProjects: () => listProjects(),
  listNodes: (projectId) => listNodes(projectId),
  listConstraintsForProject: (projectId) => listConstraintsForProject(projectId),
  listProjectConstructionFacts: (projectId) => listProjectConstructionFacts(projectId) as Promise<Fact[]>,
};

async function defaultRetry<T>(work: () => Promise<T>): Promise<T> {
  const { withPoolRetry } = await import('../../operator/snapshot.ts');
  return withPoolRetry(work);
}

async function processSheds(): Promise<boolean> {
  const { databasePressure } = await import('../../../db/pressure.ts');
  return databasePressure().state === 'SHEDDING';
}

/** The pressure the reader waited out, for the report. */
interface PressureWait {
  waitedMs: number;
  pauses: number;
}

/**
 * `retry(work)`, but a saturation episode longer than the retries is waited
 * out rather than reported: while the process reads SHEDDING no checkout is
 * queued at all (one more caller in the queue is part of the pressure), and a
 * read that still fails on pressure is tried again after a pause — until the
 * reading's shared budget is spent, when the last pressure error is thrown for
 * the caller to report as UNKNOWN. Any other error is thrown at once.
 */
async function patiently<T>(
  work: () => Promise<T>,
  retry: <U>(w: () => Promise<U>) => Promise<U>,
  patience: Required<PressurePatience>,
  startedAt: number,
  wait: PressureWait,
): Promise<T> {
  const { classifyInfraFailure } = await import('../../../db/infra.ts');
  const spent = () => patience.now() - startedAt >= patience.budgetMs;
  const pause = async () => {
    const before = patience.now();
    await patience.sleep(patience.pauseMs);
    wait.waitedMs += patience.now() - before;
    wait.pauses += 1;
  };
  for (;;) {
    while (!spent() && (await patience.shedding())) await pause();
    try {
      return await retry(work);
    } catch (err) {
      if (!classifyInfraFailure(err) || spent()) throw err;
      await pause();
    }
  }
}

/**
 * A read that still failed on database pressure after its retries is not
 * evidence the requirement fails (invariant 26), nor evidence against a failure
 * already demonstrated: it names what went unread so the caller can stop reading
 * rows while keeping every violation it has. Any other error returns null so the
 * caller rethrows it.
 */
async function pressureNote(err: unknown): Promise<string | null> {
  const { classifyInfraFailure } = await import('../../../db/infra.ts');
  const kind = classifyInfraFailure(err);
  if (!kind) return null;
  const message = err instanceof Error ? err.message : String(err);
  return `rows unreadable under database pressure (${kind}): ${message}`;
}

/**
 * Reads every project's live industry map through the existing repositories
 * and reports whether META-18-1 holds on it. Writes nothing. Holds only when
 * there is at least one live subject to demonstrate on, every one is ranked,
 * the order is label-invariant, seed origin confers no advantage, every place
 * rests on the stated criteria, and no category whitelist exists in source.
 */
export async function noAnchoringHoldsOnRows(options: RowReadOptions = {}): Promise<AnchoringReport> {
  const reads = { ...DEFAULT_READS, ...(options.reads ?? {}) };
  const retry = options.retry ?? defaultRetry;
  const patience: Required<PressurePatience> = {
    shedding: processSheds,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
    ...DEFAULT_PRESSURE_PATIENCE,
    ...(options.patience ?? {}),
  } as Required<PressurePatience>;
  const startedAt = patience.now();
  const wait: PressureWait = { waitedMs: 0, pauses: 0 };
  const read = <T>(work: () => Promise<T>) => patiently(work, retry, patience, startedAt, wait);
  let projects: Array<{ id: string }> = [];
  // Set when rows stopped being readable: what was judged before stays judged.
  let unread: string | null = null;
  try {
    projects = await read(() => reads.listProjects());
  } catch (err) {
    unread = await pressureNote(err);
    if (!unread) throw err;
  }
  const violations: AnchoringViolation[] = [];
  let live = 0;
  let ranked = 0;
  let scored = 0;
  let discriminating = 0;
  let seeded = 0;
  let discovered = 0;
  const score = await defaultScorer();
  let judgedProjects = 0;
  for (const p of projects) {
    if (unread) break;
    // One read at a time, so this reader never holds more than one pool
    // connection; a saturated pool is retried by the existing owner (§61, §63).
    // Each read is retried on its own, so a timeout on one never repeats a read
    // that already succeeded and adds no load to a pool that is already full.
    let nodes: IndustryNode[];
    let constraints: OpportunityConstraint[];
    let recorded: Fact[];
    try {
      nodes = await read(() => reads.listNodes(p.id));
      constraints = await read(() => reads.listConstraintsForProject(p.id));
      recorded = await read(() => reads.listProjectConstructionFacts(p.id));
    } catch (err) {
      unread = await pressureNote(err);
      if (!unread) throw err;
      break;
    }
    for (const n of nodes) if (!n.retiredAt) { if (n.origin === 'SEED') seeded += 1; else discovered += 1; }
    const check = await checkSubjects(p.id, nodes, constraints, { score, recorded, rank: options.rank });
    live += check.live;
    ranked += check.ranked;
    scored += check.scored;
    if (check.discriminating) discriminating += 1;
    violations.push(...check.violations);
    judgedProjects += 1;
  }

  const self = new URL(import.meta.url).pathname;
  const industryDir = join(self, '..', '..');
  const repoRoot = join(industryDir, '..', '..', '..');
  let files: Array<{ path: string; text: string }> = [];
  let scanError: string | null = null;
  try {
    files = await sourcesUnder(repoRoot, industryDir, self);
  } catch (err) {
    scanError = err instanceof Error ? err.message : String(err);
  }
  const whitelists = findCategoryWhitelists(files);
  for (const w of whitelists) violations.push({ kind: 'WHITELIST', projectId: null, detail: `${w.file}: ${w.constant} ${w.why}` });

  const criteria = Object.keys(RANKING_CRITERIA) as RankingCriterion[];
  const counts: Partial<Record<AnchoringViolationKind, number>> = {};
  for (const v of violations) counts[v.kind] = (counts[v.kind] ?? 0) + 1;
  // A pass must demonstrate something: an order the evidence decides somewhere, not only row order.
  // A demonstrated violation is a failure whatever went unread; with none found,
  // unread rows leave the requirement UNKNOWN rather than holding (invariant 26).
  const ok = violations.length > 0 ? false : unread ? null : live > 0 && discriminating > 0 && scanError === null;
  const detail =
    (unread ? `${unread}; ${judgedProjects} of ${projects.length} project(s) judged before reads stopped${judgedProjects === 0 ? ' (nothing was judged on rows)' : ''}, after waiting out pressure for ${Math.round(wait.waitedMs / 1000)}s of a ${Math.round(patience.budgetMs / 1000)}s budget; ` : '') +
    (!unread && wait.pauses > 0 ? `read after waiting out database pressure for ${Math.round(wait.waitedMs / 1000)}s (${wait.pauses} pause(s)); ` : '') +
    `${ranked} of ${live} live subject(s) ranked across ${projects.length} project(s) (${seeded} seeded, ${discovered} discovered); ` +
    `${scored} scored above zero, ${discriminating} project(s) whose order the evidence decides; ` +
    `criteria: ${criteria.join(', ')}; ` +
    (scanError ? `source scan failed: ${scanError}; ` : `${files.length} industry source file(s) scanned, ${whitelists.length} category whitelist(s); `) +
    (violations.length === 0 ? 'order label-invariant and origin-neutral' : `violations: ${Object.entries(counts).map(([k, n]) => `${k}=${n}`).join(', ')} — ${violations.slice(0, 5).map((v) => v.detail).join('; ')}`) +
    (unread
      ? '; incomplete reading: nothing is demonstrated field-wide until every project is read'
      : live === 0
      ? '; no live subject to demonstrate on'
      : discriminating === 0
        ? '; vacuous: no project has two subjects its evidence scores differently, so the order is row order and the invariance demonstrates nothing'
        : '');
  const judged = { projects: judgedProjects, live, ranked, scored, discriminating };
  // An incomplete reading demonstrates nothing field-wide: its counts are 0, so
  // every reader of the report, the probe's verdict included, sees UNKNOWN and
  // never a FAIL made of the projects that happened to be read (invariant 26).
  const shown = unread ? { live: 0, ranked: 0, scored: 0, discriminating: 0 } : { live, ranked, scored, discriminating };
  return { ok, detail, projects: projects.length, complete: !unread, ...shown, judged, seeded, discovered, criteria, filesScanned: files.length, whitelists, violations };
}
