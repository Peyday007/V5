/**
 * Open-world construction (ARCH-01, with OPP-03 and COM-13-1; §81, §82, §92, §93).
 *
 * Existing knowledge is a resource, not the limit of options. Given what the
 * rows already hold, this asks which commercial roles could exist on each flow
 * that no record represents yet, constructs a business for each through the
 * one construction path (`constructBusinesses` → `solveEconomics`, ranked by
 * `viabilityRank`), and evaluates it. Nothing here is a catalog lookup, a fixed
 * play list or a goal-specific script: the role vocabulary is `roles.ts`'s
 * (seeds plus whatever the evidence records), the businesses are `businesses.ts`'s
 * positions, and the economics are `economics.ts`'s, so an arrangement nobody
 * has a row for is produced and scored exactly like one somebody has.
 *
 * Evaluation reads the evidence's observed facts, so it adapts when those
 * change: `adaptationToRecorded` compares a subject's reading without and with
 * the cash, demand, price, capacity and financing facts actually recorded
 * against its goals, and `adaptation` reports what moved. `withObserved` is a
 * pure what-if for callers and tests; the probe never uses it.
 *
 * Pure, except `openWorldHoldsOnRows`, which only reads. No store, scheduler or
 * authority path: the held records are read through the existing repositories.
 */
import type { Fact, FactKey, IndustryEvidence } from '../../../domain/construction.ts';
import type { CashOpportunity, IndustryNode } from '../../../domain/types.ts';
import { constructBusinesses, positionKey, type Business } from './businesses.ts';
import { solveEconomics, type BusinessEconomics } from './economics.ts';
import { viabilityRank } from './strategy.ts';
import { rolesForFlow, type CommercialRole } from './roles.ts';
import { opportunityField, type FieldInput, type OpportunitySeed } from './origins.ts';
import type { assembleEvidence as assembleEvidenceFn, evidenceFromMap } from './service.ts';

/** What the rows already hold, as text: a role is represented when a record names it. */
export interface HeldRecords {
  texts: string[];
}

export function heldFromRows(nodes: Pick<IndustryNode, 'name' | 'description' | 'retiredAt'>[], opportunities: Pick<CashOpportunity, 'title' | 'industry'>[]): HeldRecords {
  const texts: string[] = [];
  for (const n of nodes) if (!n.retiredAt) texts.push(`${n.name} ${n.description ?? ''}`.toLowerCase());
  for (const o of opportunities) texts.push(`${o.title} ${o.industry ?? ''}`.toLowerCase());
  return { texts };
}

/** The words of a role's label that identify it (e.g. "broker", "reseller"), longest first. */
function roleTerms(role: CommercialRole): string[] {
  return role.label
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((w) => w.length >= 5)
    .sort((a, b) => b.length - a.length);
}

export function represented(role: CommercialRole, held: HeldRecords): boolean {
  const terms = roleTerms(role);
  if (terms.length === 0) return false;
  return held.texts.some((t) => terms.some((w) => t.includes(w)));
}

export interface OpenArrangement {
  flowKey: string;
  roleId: string;
  roleLabel: string;
  roleOrigin: CommercialRole['origin'];
  /** The business constructed for the role, through the existing construction path. */
  business: Pick<Business, 'key' | 'label' | 'position' | 'segmentName' | 'excluded'>;
  viability: BusinessEconomics['viability'];
  rank: number;
  /** Monthly contribution at the middle case; null when unpriced. */
  midContribution: number | null;
  /** Days to the first collected dollar, working capital tied up and people doing the work, at the middle case. */
  midFirstCashDays: number | null;
  midWorkingCapital: number | null;
  midWorkers: number | null;
  unpriced: FactKey[];
  /** Field seeds whose category or prompt touches this flow's industry — the origins it answers. */
  seeds: Pick<OpportunitySeed, 'key' | 'origin'>[];
}

export interface OpenWorldReading {
  industry: string;
  flows: number;
  rolesConsidered: number;
  representedRoles: string[];
  arrangements: OpenArrangement[];
}

const ACCOUNTS = 3;

/** The longest a reading holds the process before other work gets a turn (`cash/construct.ts` slices construction the same way). */
const SLICE_MS = 25;

const yieldToLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** A reading in small steps: one segment's businesses, one business solved, or one flow's roles each. */
type Steps<T> = Generator<void, T, void>;

/** Run every step now, for callers that are themselves synchronous. */
function runNow<T>(steps: Steps<T>): T {
  for (;;) {
    const next = steps.next();
    if (next.done) return next.value;
  }
}

/** Run the steps in slices of `SLICE_MS`, letting whatever else is queued run between them. */
async function runInSlices<T>(steps: Steps<T>): Promise<T> {
  let started = performance.now();
  for (;;) {
    const next = steps.next();
    if (next.done) return next.value;
    if (performance.now() - started >= SLICE_MS) {
      await yieldToLoop();
      started = performance.now();
    }
  }
}

type Evaluated = { business: Business; econ: BusinessEconomics };

/**
 * The best business for a set of positions, optionally for one payer. The
 * businesses are filed once by position and payer, so a role looks up only the
 * ones that can express it instead of scanning them all for every role on
 * every flow — a cost that grew with flows times segments. The same positions
 * and payer have the same answer on every flow, so it is found once.
 */
class BusinessIndex {
  readonly #byPosition = new Map<string, { at: number; business: Business }[]>();
  readonly #byPayer = new Map<string, { at: number; business: Business }[]>();
  readonly #solved = new Map<Business, BusinessEconomics>();
  readonly #best = new Map<string, Evaluated | null>();
  readonly #evidence: IndustryEvidence;

  constructor(evidence: IndustryEvidence, businesses: readonly Business[]) {
    this.#evidence = evidence;
    businesses.forEach((business, at) => {
      if (business.excluded) return;
      const key = positionKey(business.position);
      push(this.#byPosition, key, { at, business });
      push(this.#byPayer, JSON.stringify([key, business.segment.actorId]), { at, business });
    });
  }

  /** A business's economics depend on it and the evidence, never on the role or flow asking: solved once. */
  #solve(b: Business): BusinessEconomics {
    let econ = this.#solved.get(b);
    if (!econ) {
      econ = solveEconomics(b, this.#evidence, { accounts: ACCOUNTS });
      this.#solved.set(b, econ);
    }
    return econ;
  }

  *best(role: CommercialRole, segmentId: string | null): Steps<Evaluated | null> {
    const keys = [...new Set(role.positions.map((p) => positionKey(p.position)))].sort();
    const asked = JSON.stringify([segmentId, keys]);
    const known = this.#best.get(asked);
    if (known !== undefined) return known;
    // A flow's role is paid by that flow's payer, when the evidence names one.
    const candidates = keys.flatMap((k) => (segmentId === null ? this.#byPosition.get(k) : this.#byPayer.get(JSON.stringify([k, segmentId]))) ?? []);
    // In construction order: of two equal businesses the first constructed is kept.
    candidates.sort((a, b) => a.at - b.at);
    let best: Evaluated | null = null;
    for (const { business } of candidates) {
      const econ = this.#solve(business);
      const r = best ? viabilityRank(econ) - viabilityRank(best.econ) : -1;
      if (!best || r < 0 || (r === 0 && (econ.mid?.contribution ?? -Infinity) > (best.econ.mid?.contribution ?? -Infinity))) best = { business, econ };
      yield;
    }
    this.#best.set(asked, best);
    return best;
  }
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const held = map.get(key);
  if (held) held.push(value);
  else map.set(key, [value]);
}

function* openWorldSteps(evidence: IndustryEvidence, held: HeldRecords, seeds: OpportunitySeed[]): Steps<OpenWorldReading> {
  // One segment at a time, in order: the same list `constructBusinesses(evidence)` returns whole.
  const businesses: Business[] = [];
  for (const segment of evidence.segments) {
    for (const b of constructBusinesses({ ...evidence, segments: [segment] })) businesses.push(b);
    yield;
  }
  const index = new BusinessIndex(evidence, businesses);
  const industry = evidence.industry.toLowerCase();
  const touching = seeds
    .filter((s) => (s.category ?? '').toLowerCase().includes(industry) || s.prompt.toLowerCase().includes(industry))
    .map((s) => ({ key: s.key, origin: s.origin }));
  // Whether a record names a role depends on its label alone, and the labels repeat on every flow.
  const named = new Map<string, boolean>();
  const representedRoles: string[] = [];
  const arrangements: OpenArrangement[] = [];
  let considered = 0;
  for (const [i, flow] of evidence.flows.entries()) {
    const set = rolesForFlow(evidence, flow, i);
    yield;
    for (const role of set.roles) {
      considered += 1;
      let isHeld = named.get(role.label);
      if (isHeld === undefined) {
        isHeld = represented(role, held);
        named.set(role.label, isHeld);
        yield;
      }
      if (isHeld) {
        representedRoles.push(role.key);
        continue;
      }
      if (role.occupiable.answer === 'NO') continue;
      const found = yield* index.best(role, set.segmentId);
      if (!found) continue;
      arrangements.push({
        flowKey: set.flowKey,
        roleId: role.roleId,
        roleLabel: role.label,
        roleOrigin: role.origin,
        business: { key: found.business.key, label: found.business.label, position: found.business.position, segmentName: found.business.segmentName, excluded: found.business.excluded },
        viability: found.econ.viability,
        rank: viabilityRank(found.econ),
        midContribution: found.econ.mid?.contribution ?? null,
        midFirstCashDays: found.econ.mid?.firstCashDays ?? null,
        midWorkingCapital: found.econ.mid?.workingCapital ?? null,
        midWorkers: found.econ.mid?.workers ?? null,
        unpriced: found.econ.unpriced,
        seeds: touching,
      });
    }
  }
  yield;
  arrangements.sort((a, b) => a.rank - b.rank || (b.midContribution ?? -Infinity) - (a.midContribution ?? -Infinity) || a.roleId.localeCompare(b.roleId));
  return { industry: evidence.industry, flows: evidence.flows.length, rolesConsidered: considered, representedRoles, arrangements };
}

/**
 * Roles on every flow that no held record represents, each constructed and
 * evaluated. Pure: same evidence and records, same reading. Synchronous, so it
 * holds the process for the whole reading; an async caller uses
 * `inSlices.openWorld`, which reads the same.
 */
export function openWorld(evidence: IndustryEvidence, held: HeldRecords, seeds: OpportunitySeed[] = []): OpenWorldReading {
  return runNow(openWorldSteps(evidence, held, seeds));
}

/* ------------------------------------------------------------- adaptation */

/** The observed inputs a change in cash, demand, prices, capacity or financing moves. */
export const OBSERVED_INPUTS = {
  PRICE: ['price_per_unit'],
  DEMAND: ['account_units_per_month', 'accounts_reachable'],
  CAPACITY: ['units_per_capacity_day', 'supply_available'],
  FINANCING: ['buyer_payment_days', 'supplier_payment_days'],
  CASH: ['overhead_per_month'],
} as const satisfies Record<string, readonly FactKey[]>;
export type ObservedInput = keyof typeof OBSERVED_INPUTS;

/**
 * The evidence with an observed change overlaid, in memory: every fact for the
 * input's keys is scaled by `factor`. A key with no fact gains an OBSERVED one
 * only when `set` gives its value — an absent figure is never invented.
 */
export function withObserved(evidence: IndustryEvidence, input: ObservedInput, change: { factor?: number; set?: { low: number; high: number } }): IndustryEvidence {
  const keys = new Set<FactKey>(OBSERVED_INPUTS[input]);
  const facts: Fact[] = evidence.facts.map((f) => {
    if (!keys.has(f.key)) return f;
    if (change.set) return { ...f, low: change.set.low, high: change.set.high, status: 'OBSERVED' };
    const k = change.factor ?? 1;
    return { ...f, low: f.low * k, high: f.high * k, status: 'OBSERVED' };
  });
  if (change.set) {
    for (const key of keys) {
      if (facts.some((f) => f.key === key)) continue;
      facts.push({ key, segment: null, low: change.set.low, high: change.set.high, status: 'OBSERVED', source: { title: `observed ${input.toLowerCase()} change`, url: null, kind: 'OPERATOR' }, measures: key });
    }
  }
  return { ...evidence, facts };
}

function figures(a: OpenArrangement): string {
  const n = (x: number | null) => (x === null ? 'null' : String(Math.round(x * 100) / 100));
  // What is still unpriced is part of the evaluation: observing a figure that was unknown moves it.
  return `${a.business.key}:${a.viability}:${n(a.midContribution)}:${n(a.midFirstCashDays)}:${n(a.midWorkingCapital)}:${n(a.midWorkers)}:${[...a.unpriced].sort().join(',')}`;
}

function signature(r: OpenWorldReading): string {
  return r.arrangements.map((a) => `${a.flowKey}:${a.roleId}:${figures(a)}`).join('|');
}

/** Whether, and how, the evaluation moved when an observed input changed. */
export function adaptation(before: OpenWorldReading, after: OpenWorldReading): { changed: boolean; detail: string } {
  const changed = signature(before) !== signature(after);
  // One arrangement per role on a flow, so each is looked up rather than searched for.
  const id = (a: OpenArrangement) => JSON.stringify([a.flowKey, a.roleId]);
  const was = new Map(before.arrangements.map((a) => [id(a), a]));
  const moved = after.arrangements.filter((a) => {
    const b = was.get(id(a));
    return !b || figures(b) !== figures(a);
  });
  return { changed, detail: changed ? `${moved.length} arrangement(s) re-evaluated` : 'no arrangement moved' };
}

/* ------------------------------------------------------- recorded observations */

const OBSERVED_KEYS = new Set<FactKey>(Object.values(OBSERVED_INPUTS).flat());

/** Which observed input a recorded fact moves, or null when it moves none. */
export function observedInputOf(key: FactKey): ObservedInput | null {
  for (const [input, keys] of Object.entries(OBSERVED_INPUTS) as [ObservedInput, readonly FactKey[]][]) if (keys.includes(key)) return input;
  return null;
}

interface RecordedInput {
  text: string;
  industry: string;
  map: ReturnType<typeof evidenceFromMap>;
  recorded: Fact[];
}

export interface RecordedAdaptation {
  before: OpenWorldReading;
  after: OpenWorldReading;
  observed: Fact[];
  inputs: ObservedInput[];
  changed: boolean;
  detail: string;
}

function* adaptationSteps(input: RecordedInput, assemble: typeof assembleEvidenceFn, held: HeldRecords, seeds: OpportunitySeed[]): Steps<RecordedAdaptation> {
  const observed = input.recorded.filter((f) => OBSERVED_KEYS.has(f.key));
  const rest = input.recorded.filter((f) => !OBSERVED_KEYS.has(f.key));
  const common = { text: input.text, industry: input.industry, geography: null, map: input.map };
  const before = yield* openWorldSteps(assemble({ ...common, recorded: rest }), held, seeds);
  yield;
  const after = observed.length ? yield* openWorldSteps(assemble({ ...common, recorded: input.recorded }), held, seeds) : before;
  yield;
  const inputs = [...new Set(observed.map((f) => observedInputOf(f.key)).filter((x): x is ObservedInput => x !== null))].sort();
  const moved = observed.length ? adaptation(before, after) : { changed: false, detail: 'no observed cash, demand, price, capacity or financing row recorded' };
  return { before, after, observed, inputs, changed: moved.changed, detail: moved.detail };
}

/**
 * How a subject's evaluation reacts to what was actually recorded: the reading
 * without the recorded cash, demand, price, capacity and financing facts, and
 * the reading with them. Both come from the same rows — nothing is invented,
 * scaled or overlaid; a subject with no such row recorded has no adaptation to
 * show, and says so. Pure.
 */
export function adaptationToRecorded(input: RecordedInput, assemble: typeof assembleEvidenceFn, held: HeldRecords, seeds: OpportunitySeed[] = []): RecordedAdaptation {
  return runNow(adaptationSteps(input, assemble, held, seeds));
}

/**
 * The same two readings for async callers, handing the process back every
 * `SLICE_MS`. Held whole, a large subject outlasted the pool's 10 s checkout
 * timeout, and callers waiting for a connection failed.
 */
export const inSlices = {
  openWorld: (evidence: IndustryEvidence, held: HeldRecords, seeds: OpportunitySeed[] = []): Promise<OpenWorldReading> =>
    runInSlices(openWorldSteps(evidence, held, seeds)),
  adaptationToRecorded: (input: RecordedInput, assemble: typeof assembleEvidenceFn, held: HeldRecords, seeds: OpportunitySeed[] = []): Promise<RecordedAdaptation> =>
    runInSlices(adaptationSteps(input, assemble, held, seeds)),
};

/* ------------------------------------------------------------------ the probe */

/**
 * Read-only check for the r01.arch-01 probe: on the production industry maps,
 * at least one arrangement whose role no record represents is constructed and
 * evaluated, and its evaluation moves with the cash, demand, price, capacity
 * or financing facts actually recorded against the goals that work that
 * subject (`construction_facts`). No figure is invented and nothing is written:
 * a Brain with no such recorded row fails the probe and says so.
 */
export async function openWorldHoldsOnRows(): Promise<{ ok: boolean; detail: string }> {
  const { getDb } = await import('../../../db/database.ts');
  const { listNodes, listConstraintsForProject } = await import('../../../repos/industry.ts');
  const { listOpportunities } = await import('../../../repos/cashPortfolio.ts');
  const { listWorkstreams } = await import('../../../repos/register.ts');
  const { listConstructionFacts } = await import('../../../repos/construction.ts');
  const { assembleEvidence, evidenceFromMap, subtreeFor } = await import('./service.ts');
  const { interpretIntent } = await import('./intent.ts');
  const projects = await getDb().all<{ project_id: string }>(
    `SELECT DISTINCT project_id FROM industry_nodes WHERE retired_at IS NULL ORDER BY project_id`,
    [],
  );
  let arrangements = 0;
  let subjects = 0;
  let observedRows = 0;
  let adapted = 0;
  let example = '';
  let adaptedExample = '';
  for (const { project_id: projectId } of projects) {
    // One read at a time: a check shares the pool with the work it is checking.
    const nodes = await listNodes(projectId);
    const constraints = await listConstraintsForProject(projectId);
    const opportunities = await listOpportunities({ projectId });
    const goals = await listWorkstreams({ projectIds: [projectId] });
    const held = heldFromRows(nodes, opportunities);
    const field: FieldInput = { nodes, opportunities, goals: [], constraints };
    const seeds = opportunityField(field);
    // The subjects each of this project's goals works, read the way goalConstruction reads them.
    const goalSubjects: { roots: Set<string>; recorded: Fact[] }[] = [];
    for (const g of goals.filter((x) => x.projectId === projectId)) {
      const industry = interpretIntent([g.intent, g.outcome].filter(Boolean).join(' ')).industry;
      const roots = new Set(subtreeFor(nodes, industry).filter((n) => n.parentId === null).map((n) => n.id));
      if (roots.size === 0) continue;
      const recorded = await listConstructionFacts(g.id);
      if (recorded.length) goalSubjects.push({ roots, recorded });
    }
    for (const root of nodes.filter((n) => n.parentId === null && !n.retiredAt)) {
      const map = evidenceFromMap(subtreeFor(nodes, root.name), constraints);
      if (map.flows.length === 0) continue;
      await yieldToLoop();
      const recorded = goalSubjects.filter((g) => g.roots.has(root.id)).flatMap((g) => g.recorded);
      const reacted = await inSlices.adaptationToRecorded({ text: root.name, industry: root.name, map, recorded }, assembleEvidence, held, seeds);
      const reading = reacted.after;
      if (reading.arrangements.length === 0) continue;
      subjects += 1;
      arrangements += reading.arrangements.length;
      observedRows += reacted.observed.length;
      if (reacted.changed) {
        adapted += 1;
        if (!adaptedExample) adaptedExample = `"${root.name}" re-evaluated on ${reacted.observed.length} recorded ${reacted.inputs.join('/').toLowerCase()} row(s): ${reacted.detail}`;
      }
      if (!example) {
        const a = reading.arrangements[0]!;
        example = `"${root.name}": ${a.roleLabel} as ${a.business.label} (${a.viability})`;
      }
    }
  }
  if (arrangements === 0) return { ok: false, detail: 'no production industry map yields a role that no record represents, so no open-world arrangement could be constructed' };
  if (observedRows === 0) return { ok: false, detail: `${arrangements} open-world arrangement(s) constructed, but no cash, demand, price, capacity or financing fact is recorded against a goal working those subjects, so no adaptation to observed change can be shown` };
  if (adapted === 0) return { ok: false, detail: `${arrangements} open-world arrangement(s) constructed and ${observedRows} observed row(s) recorded, but no evaluation moved with them` };
  return { ok: true, detail: `${arrangements} arrangement(s) for roles no record represents, across ${subjects} subject(s); ${adapted} re-evaluated on recorded observations; e.g. ${example}; ${adaptedExample}` };
}

/* ------------------------------------------------------- the running consumer */

/**
 * What a goal round asked from an open-world arrangement records about it:
 * the role, the business constructed for it and its evaluation, so the round's
 * opening event says exactly which unrepresented arrangement it set out to test.
 */
export interface OpenWorldRecord {
  subject: string;
  flowKey: string;
  roleId: string;
  roleOrigin: CommercialRole['origin'];
  businessKey: string;
  viability: BusinessEconomics['viability'];
  midContribution: number | null;
  unpriced: FactKey[];
}

/** One open-world arrangement as a goal search angle (ARCH-01). */
export interface OpenWorldLensSeed {
  /** Subject, flow and role: one per arrangement. */
  key: string;
  subject: string;
  angle: string;
  record: OpenWorldRecord;
}

/**
 * The arrangements a subject's reading constructed, each as the question a
 * goal round asks: find who would transact through this role, and the figures
 * that confirm or refute its evaluation. In the reading's own order (best
 * evaluated first) and never filtered by role or industry. Pure.
 */
export function openWorldLensSeeds(subject: string, reading: OpenWorldReading): OpenWorldLensSeed[] {
  return reading.arrangements.map((a) => {
    const money = a.midContribution === null ? 'its contribution is not yet priced' : `about USD ${Math.round(a.midContribution)} a month of contribution at the middle case`;
    const unpriced = a.unpriced.length ? `; still unknown: ${a.unpriced.join(', ')}` : '';
    const payer = a.business.segmentName ? ` paid by ${a.business.segmentName}` : '';
    const angle =
      `an arrangement no record in Brain holds yet: the ${a.roleLabel} position in ${subject}${payer}, constructed as "${a.business.label}" and evaluated ${a.viability.toLowerCase()} (${money}${unpriced}). ` +
      'Find buyers and suppliers who would actually transact through that position, and the published figures that confirm or refute that evaluation';
    return {
      key: `open:${subject.toLowerCase()}:${a.flowKey}:${a.roleId}`,
      subject,
      angle,
      record: {
        subject,
        flowKey: a.flowKey,
        roleId: a.roleId,
        roleOrigin: a.roleOrigin,
        businessKey: a.business.key,
        viability: a.viability,
        midContribution: a.midContribution,
        unpriced: [...a.unpriced],
      },
    };
  });
}

/**
 * The open-world lens seeds of every subject on a project's industry map: each
 * root's flows read as evidence, the roles no held record represents constructed
 * and evaluated by `openWorld`. Reads nothing itself — the caller passes the
 * rows it already loaded — so cash discovery consumes it in the pass it
 * already runs, with no store or scheduler of its own.
 */
export async function openWorldLensSeedsFor(input: {
  nodes: IndustryNode[];
  constraints: Parameters<typeof evidenceFromMap>[1];
  opportunities: Pick<CashOpportunity, 'title' | 'industry'>[];
  seeds?: OpportunitySeed[];
}): Promise<OpenWorldLensSeed[]> {
  // Imported when used: the construction service reaches the goal modules, which reach discovery.
  const { assembleEvidence, evidenceFromMap: fromMap, subtreeFor } = await import('./service.ts');
  const held = heldFromRows(input.nodes, input.opportunities);
  const out: OpenWorldLensSeed[] = [];
  for (const root of input.nodes.filter((n) => n.parentId === null && !n.retiredAt)) {
    const map = fromMap(subtreeFor(input.nodes, root.name), input.constraints);
    if (map.flows.length === 0) continue;
    await yieldToLoop();
    const evidence = assembleEvidence({ text: root.name, industry: root.name, geography: null, map, recorded: [] });
    out.push(...openWorldLensSeeds(root.name, await inSlices.openWorld(evidence, held, input.seeds ?? [])));
  }
  return out;
}
