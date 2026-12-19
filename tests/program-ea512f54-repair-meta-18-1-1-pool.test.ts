/**
 * META-18-1 repair, episode 1: probe r01.meta-18-1 failed on production with
 * "The database pool had no free connection within 10000ms" — the reader threw
 * on database pressure before it judged anything. The reader now reads one row
 * set at a time, retries a saturated pool through the operator's existing
 * `withPoolRetry`, and reports UNKNOWN (ok: null) if the pool stays saturated:
 * a timeout is not evidence the requirement fails (invariant 26, §63). What a
 * pass means on readable rows is unchanged.
 */
import { describe, expect, it } from 'vitest';
import { noAnchoringHoldsOnRows, type PressurePatience, type RowReads, type SubjectRanker } from '../server/services/industry/construction/anchoring.ts';
import { rankSubjectMarkets } from '../server/services/industry/construction/origins.ts';
import { withPoolRetry } from '../server/services/operator/snapshot.ts';
import { anchoringVerdict } from '../server/services/factory/program/release01/researchGoalProbe.ts';
import type { Fact, FactKey } from '../server/domain/construction.ts';
import type { IndustryNode } from '../server/domain/types.ts';

const subject = (id: string, name: string, origin: 'SEED' | 'DISCOVERED', extra: Partial<IndustryNode> = {}): IndustryNode =>
  ({ id, projectId: 'prj_pool', parentId: null, kind: 'SECTOR', name, description: '', origin, sourceClaimId: origin === 'SEED' ? null : 'clm_x', retiredAt: null, retiredReason: null, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', ...extra }) as IndustryNode;

const ECONOMICS: ReadonlyArray<[FactKey, number, number]> = [
  ['price_per_unit', 20, 30],
  ['contractor_rate_per_unit', 10, 12],
  ['broker_take_rate', 0.1, 0.2],
  ['account_units_per_month', 50, 100],
  ['accounts_reachable', 100, 200],
  ['sales_cycle_days', 10, 20],
  ['buyer_payment_days', 15, 30],
];
const factsUnder = (nodeId: string): Fact[] =>
  ECONOMICS.map(([key, low, high]) => ({
    key, segment: null, low, high, status: 'ESTIMATE', measures: key, geography: null, nodeId,
    source: { title: 'research', url: 'https://example.org/source', kind: 'SECONDARY', claimId: `clm_${nodeId}_${key}` },
    observedAt: '2026-12-01T00:00:00.000Z', validUntil: null,
  }) as Fact);

// An unfamiliar, discovered category with recorded economics beside the owner's seeded example categories.
const NODES = [
  subject('ind_q', 'Qorvian lattice tuning', 'DISCOVERED'),
  subject('ind_q1', 'Lattice tuning jobs', 'DISCOVERED', { parentId: 'ind_q', kind: 'TRANSACTION_TYPE', payer: 'Lattice operators', supplier: 'Independent tuners' } as Partial<IndustryNode>),
  subject('ind_i', 'Insurance', 'SEED'),
  subject('ind_m', 'Manufacturing', 'SEED'),
  subject('ind_b', 'Brokerage', 'SEED'),
];
const RECORDED = factsUnder('ind_q1');

const poolExhausted = () =>
  Object.assign(new Error('The database pool had no free connection within 10000ms: 8/8 connection(s) in use, 0 idle, 7 caller(s) waiting, ceiling 8.'), {
    brainPool: { total: 8, idle: 0, waiting: 7, max: 8 },
  });

const fastRetry = <T>(work: () => Promise<T>) => withPoolRetry(work, 3, 0);
/** Episode 1's behaviour: give up when `withPoolRetry` does. */
const impatient: Partial<PressurePatience> = { budgetMs: 0, pauseMs: 0, shedding: () => false };

/** A fake clock that a pause advances, so a fifteen-minute budget runs instantly. */
function fakeClock(shedding: () => boolean = () => false) {
  let t = 0;
  const patience: Partial<PressurePatience> = {
    budgetMs: 15 * 60_000,
    pauseMs: 15_000,
    shedding,
    now: () => t,
    sleep: async (ms) => { t += ms; },
  };
  return { patience, now: () => t };
}

/** Fake repository reads that count how many are in flight at once and fail the first `failures` calls. */
function fakeReads(failures: number, error: () => Error = poolExhausted) {
  let inFlight = 0;
  let peak = 0;
  let calls = 0;
  const read = <T>(value: T) => async (): Promise<T> => {
    calls += 1;
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    try {
      await new Promise((r) => setTimeout(r, 1));
      if (calls <= failures) throw error();
      return value;
    } finally {
      inFlight -= 1;
    }
  };
  const reads: RowReads = {
    listProjects: read([{ id: 'prj_pool' }, { id: 'prj_pool_2' }]),
    listNodes: read(NODES),
    listConstraintsForProject: read([]),
    listProjectConstructionFacts: read(RECORDED),
  };
  return { reads, peak: () => peak };
}

describe('noAnchoringHoldsOnRows under a saturated database pool', () => {
  it('judges the rows normally when the pool frees up within the retries', async () => {
    const clean = await noAnchoringHoldsOnRows({ reads: fakeReads(0).reads, retry: fastRetry, patience: impatient });
    const faulted = fakeReads(2);
    const report = await noAnchoringHoldsOnRows({ reads: faulted.reads, retry: fastRetry, patience: impatient });
    expect(report).toEqual(clean);
    expect(report.ok).toBe(true);
    expect(report.violations).toEqual([]);
    expect(report.discriminating).toBeGreaterThan(0);
  });

  it('reports UNKNOWN, never a failure or a throw, when the pool stays saturated', async () => {
    const report = await noAnchoringHoldsOnRows({ reads: fakeReads(Number.POSITIVE_INFINITY).reads, retry: fastRetry, patience: impatient });
    expect(report.ok).toBeNull();
    expect(report.violations).toEqual([]);
    expect(report.live).toBe(0);
    expect(report.detail).toMatch(/POOL_CHECKOUT_TIMEOUT/);
    expect(report.detail).toMatch(/nothing was judged/);
  });

  it('reports UNKNOWN when only a project read stays saturated', async () => {
    const { reads } = fakeReads(0);
    const report = await noAnchoringHoldsOnRows({
      reads: { ...reads, listNodes: async () => { throw poolExhausted(); } },
      retry: fastRetry,
      patience: impatient,
    });
    expect(report.ok).toBeNull();
    expect(report.projects).toBe(2);
  });

  it('keeps a violation already demonstrated when a later project read stays saturated: FAIL, not UNKNOWN', async () => {
    const { reads } = fakeReads(0);
    let nodeReads = 0;
    // The first project's rows are read; every read of the second project's stays saturated.
    const listNodes = async () => {
      nodeReads += 1;
      if (nodeReads > 1) throw poolExhausted();
      return NODES;
    };
    // A shortlist: the production ranker with its last subject dropped.
    const shortlist: SubjectRanker = async (n, c, r) => (await rankSubjectMarkets(n, c, r)).slice(0, -1);
    const report = await noAnchoringHoldsOnRows({ reads: { ...reads, listNodes }, retry: fastRetry, rank: shortlist, patience: impatient });
    expect(report.ok).toBe(false);
    expect(report.violations.map((v) => v.kind)).toContain('UNRANKED');
    expect(report.detail).toMatch(/POOL_CHECKOUT_TIMEOUT/);
    expect(report.detail).toMatch(/1 of 2 project\(s\) judged before reads stopped/);
  });

  it('still scans source for a category whitelist when rows are unreadable', async () => {
    const report = await noAnchoringHoldsOnRows({ reads: fakeReads(Number.POSITIVE_INFINITY).reads, retry: fastRetry, patience: impatient });
    expect(report.filesScanned).toBeGreaterThan(0);
    expect(report.whitelists).toEqual([]);
    expect(report.ok).toBeNull();
  });

  it('still propagates an error that is not database pressure', async () => {
    const { reads } = fakeReads(1, () => new Error('a defect in the reader'));
    await expect(noAnchoringHoldsOnRows({ reads, retry: fastRetry, patience: impatient })).rejects.toThrow('a defect in the reader');
  });

  it('never holds more than one repository read at a time', async () => {
    const faulted = fakeReads(0);
    await noAnchoringHoldsOnRows({ reads: faulted.reads, retry: fastRetry, patience: impatient });
    expect(faulted.peak()).toBe(1);
  });

  it('a saturated read is retried alone, never repeating reads that already succeeded (F3)', async () => {
    const { reads } = fakeReads(0);
    const counts = { listNodes: 0, listConstraintsForProject: 0, listProjectConstructionFacts: 0 };
    let factFailures = 1;
    const report = await noAnchoringHoldsOnRows({
      reads: {
        ...reads,
        listNodes: async (id) => { counts.listNodes += 1; return reads.listNodes(id); },
        listConstraintsForProject: async (id) => { counts.listConstraintsForProject += 1; return reads.listConstraintsForProject(id); },
        listProjectConstructionFacts: async (id) => {
          counts.listProjectConstructionFacts += 1;
          if (factFailures > 0) { factFailures -= 1; throw poolExhausted(); }
          return reads.listProjectConstructionFacts(id);
        },
      },
      retry: fastRetry,
      patience: impatient,
    });
    expect(report.ok).toBe(true);
    // Two projects: each earlier read ran once per project; only the failed read ran again.
    expect(counts).toEqual({ listNodes: 2, listConstraintsForProject: 2, listProjectConstructionFacts: 3 });
  });

  it('an unfamiliar, discovered category with favorable evidence outranks the seeded example categories', async () => {
    const ranked = await rankSubjectMarkets(NODES, [], RECORDED);
    const roots = ranked.filter((r) => r.node.parentId === null).map((r) => r.node.name);
    expect(roots[0]).toBe('Qorvian lattice tuning');
  });
});

describe('noAnchoringHoldsOnRows waits out a saturation episode longer than the retries (F2)', () => {
  it('passes on the rows when the pool stays saturated well past withPoolRetry\'s ~40s, within the budget', async () => {
    const clean = await noAnchoringHoldsOnRows({ reads: fakeReads(0).reads, retry: fastRetry, patience: impatient });
    // Twenty failed checkouts: episode 1 gave up after the third.
    const clock = fakeClock();
    const report = await noAnchoringHoldsOnRows({ reads: fakeReads(20).reads, retry: fastRetry, patience: clock.patience });
    expect(report.ok).toBe(true);
    expect(report.violations).toEqual([]);
    expect({ ...report, detail: '' }).toEqual({ ...clean, detail: '' });
    expect(clock.now()).toBeGreaterThan(40_000);
    expect(report.detail).toMatch(/read after waiting out database pressure/);
  });

  it('queues no checkout while the process reads SHEDDING, and reads once it recovers', async () => {
    let sheddingLooks = 0;
    const clock = fakeClock(() => (sheddingLooks += 1) <= 10);
    let readsWhileShedding = 0;
    const { reads } = fakeReads(0);
    const guarded: RowReads = {
      listProjects: async () => { if (sheddingLooks <= 10) readsWhileShedding += 1; return reads.listProjects(); },
      listNodes: reads.listNodes,
      listConstraintsForProject: reads.listConstraintsForProject,
      listProjectConstructionFacts: reads.listProjectConstructionFacts,
    };
    const report = await noAnchoringHoldsOnRows({ reads: guarded, retry: fastRetry, patience: clock.patience });
    expect(readsWhileShedding).toBe(0);
    expect(report.ok).toBe(true);
    expect(clock.now()).toBeGreaterThanOrEqual(10 * 15_000);
  });

  it('resumes at the project it stopped on: a project already judged is not read again', async () => {
    const { reads } = fakeReads(0);
    let nodeReads = 0;
    const listNodes = async (projectId: string) => {
      nodeReads += 1;
      // The second project's first eight reads meet a saturated pool.
      if (projectId === 'prj_pool_2' && nodeReads <= 9) throw poolExhausted();
      return NODES;
    };
    const clock = fakeClock();
    const report = await noAnchoringHoldsOnRows({ reads: { ...reads, listNodes }, retry: fastRetry, patience: clock.patience });
    expect(report.ok).toBe(true);
    expect(report.projects).toBe(2);
    expect(nodeReads).toBe(10);
  });

  it('is UNKNOWN, never a pass or a failure, only once the whole budget is spent, and says how long it waited', async () => {
    const clock = fakeClock();
    const report = await noAnchoringHoldsOnRows({ reads: fakeReads(Number.POSITIVE_INFINITY).reads, retry: fastRetry, patience: clock.patience });
    expect(report.ok).toBeNull();
    expect(report.violations).toEqual([]);
    expect(clock.now()).toBeGreaterThanOrEqual(15 * 60_000);
    expect(report.detail).toMatch(/after waiting out pressure for 900s of a 900s budget/);
  });

  it('defaults to a budget longer than the pressure reading\'s own five-minute recovery window', async () => {
    const { DEFAULT_PRESSURE_PATIENCE } = await import('../server/services/industry/construction/anchoring.ts');
    const { RECOVER_AFTER_MS } = await import('../server/db/pressure.ts');
    expect(DEFAULT_PRESSURE_PATIENCE.budgetMs).toBeGreaterThan(RECOVER_AFTER_MS + 3 * 20_000);
  });

  it('still throws at once on an error that is not database pressure', async () => {
    const clock = fakeClock();
    const { reads } = fakeReads(1, () => new Error('a defect in the reader'));
    await expect(noAnchoringHoldsOnRows({ reads, retry: fastRetry, patience: clock.patience })).rejects.toThrow('a defect in the reader');
    expect(clock.now()).toBe(0);
  });
});

/**
 * F1 (review round 2): the report's only production reader is the probe's
 * verdict, `anchoringVerdict`. Every reading below goes through it, because a
 * report that says UNKNOWN to its own tests and FAIL to the probe is the defect.
 */
describe('the r01.meta-18-1 verdict reads an incomplete reading as UNKNOWN (F1)', () => {
  /** p1 is read and judged clean and discriminating; every read of p2 stays saturated. */
  function partlyReadable() {
    const { reads } = fakeReads(0);
    const listNodes = async (projectId: string) => {
      if (projectId === 'prj_pool_2') throw poolExhausted();
      return NODES;
    };
    return { ...reads, listNodes };
  }

  it('a project judged clean, then a saturated one: UNKNOWN through the probe, never FAIL', async () => {
    const report = await noAnchoringHoldsOnRows({ reads: partlyReadable(), retry: fastRetry, patience: impatient });
    expect(report.ok).toBeNull();
    expect(report.complete).toBe(false);
    // What was judged is kept, and is the demonstration a complete reading would carry.
    expect(report.judged.projects).toBe(1);
    expect(report.judged.live).toBeGreaterThan(0);
    expect(report.judged.discriminating).toBe(1);
    expect(report.violations).toEqual([]);
    const verdict = anchoringVerdict(report as Parameters<typeof anchoringVerdict>[0]);
    expect(verdict.ok).toBeNull();
    expect(verdict.detail).toMatch(/1 of 2 project\(s\) judged before reads stopped/);
    expect(verdict.detail).toMatch(/incomplete reading/);
  });

  it('nothing readable at all: UNKNOWN through the probe', async () => {
    const report = await noAnchoringHoldsOnRows({ reads: fakeReads(Number.POSITIVE_INFINITY).reads, retry: fastRetry, patience: impatient });
    expect(report.complete).toBe(false);
    expect(anchoringVerdict(report as Parameters<typeof anchoringVerdict>[0]).ok).toBeNull();
  });

  it('a violation found before reads stopped: FAIL through the probe', async () => {
    const shortlist: SubjectRanker = async (n, c, r) => (await rankSubjectMarkets(n, c, r)).slice(0, -1);
    const report = await noAnchoringHoldsOnRows({ reads: partlyReadable(), retry: fastRetry, rank: shortlist, patience: impatient });
    expect(report.ok).toBe(false);
    expect(anchoringVerdict(report as Parameters<typeof anchoringVerdict>[0]).ok).toBe(false);
  });

  it('a complete reading: PASS through the probe, and its counts are what was judged', async () => {
    const report = await noAnchoringHoldsOnRows({ reads: fakeReads(0).reads, retry: fastRetry, patience: impatient });
    expect(report.complete).toBe(true);
    expect(report.judged).toEqual({ projects: 2, live: report.live, ranked: report.ranked, scored: report.scored, discriminating: report.discriminating });
    expect(anchoringVerdict(report as Parameters<typeof anchoringVerdict>[0]).ok).toBe(true);
  });

  it('every reading, complete or not, maps to the same verdict through the probe as the report states', async () => {
    const readings = [
      await noAnchoringHoldsOnRows({ reads: fakeReads(0).reads, retry: fastRetry, patience: impatient }),
      await noAnchoringHoldsOnRows({ reads: partlyReadable(), retry: fastRetry, patience: impatient }),
      await noAnchoringHoldsOnRows({ reads: fakeReads(Number.POSITIVE_INFINITY).reads, retry: fastRetry, patience: impatient }),
    ];
    for (const r of readings) expect(anchoringVerdict(r as Parameters<typeof anchoringVerdict>[0]).ok).toBe(r.ok);
  });
});
