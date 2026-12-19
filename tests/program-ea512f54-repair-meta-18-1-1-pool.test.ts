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
import { awaitPoolHeadroom, noAnchoringHoldsOnRows, poolHasHeadroom, type PoolHeadroomReading, type RowReads } from '../server/services/industry/construction/anchoring.ts';
import { rankSubjectMarkets } from '../server/services/industry/construction/origins.ts';
import { withPoolRetry } from '../server/services/operator/snapshot.ts';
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
    const clean = await noAnchoringHoldsOnRows({ reads: fakeReads(0).reads, retry: fastRetry });
    const faulted = fakeReads(2);
    const report = await noAnchoringHoldsOnRows({ reads: faulted.reads, retry: fastRetry });
    expect(report).toEqual(clean);
    expect(report.ok).toBe(true);
    expect(report.violations).toEqual([]);
    expect(report.discriminating).toBeGreaterThan(0);
  });

  it('reports UNKNOWN, never a failure or a throw, when the pool stays saturated', async () => {
    const report = await noAnchoringHoldsOnRows({ reads: fakeReads(Number.POSITIVE_INFINITY).reads, retry: fastRetry });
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
    });
    expect(report.ok).toBeNull();
    expect(report.projects).toBe(2);
  });

  it('still propagates an error that is not database pressure', async () => {
    const { reads } = fakeReads(1, () => new Error('a defect in the reader'));
    await expect(noAnchoringHoldsOnRows({ reads, retry: fastRetry })).rejects.toThrow('a defect in the reader');
  });

  it('never holds more than one repository read at a time', async () => {
    const faulted = fakeReads(0);
    await noAnchoringHoldsOnRows({ reads: faulted.reads, retry: fastRetry });
    expect(faulted.peak()).toBe(1);
  });

  it('an unfamiliar, discovered category with favorable evidence outranks the seeded example categories', async () => {
    const ranked = await rankSubjectMarkets(NODES, [], RECORDED);
    const roots = ranked.filter((r) => r.node.parentId === null).map((r) => r.node.name);
    expect(roots[0]).toBe('Qorvian lattice tuning');
  });
});

/**
 * Finding F2: the failure was pressure across the whole system, and a reader
 * that only retried passed only if the pool happened to free within its retry
 * spacing. The reader now waits off the pool for a free connection before
 * every attempt, and reads a project that stayed unreadable again after every
 * other project, so a pool that is saturated in bursts — the condition the
 * probe met — is read through and judged, not reported UNKNOWN.
 */
describe('noAnchoringHoldsOnRows reads through a pool saturated in bursts', () => {
  it('a pool reading has headroom only when a checkout would not queue', () => {
    expect(poolHasHeadroom(null)).toBe(true);
    expect(poolHasHeadroom({ total: 8, idle: 0, waiting: 7, max: 8 })).toBe(false);
    expect(poolHasHeadroom({ total: 8, idle: 1, waiting: 1, max: 8 })).toBe(false);
    expect(poolHasHeadroom({ total: 8, idle: 1, waiting: 0, max: 8 })).toBe(true);
    expect(poolHasHeadroom({ total: 6, idle: 0, waiting: 0, max: 8 })).toBe(true);
  });

  it('waits, without a statement, until the pool frees, and gives up only at its budget', async () => {
    const readings: PoolHeadroomReading[] = [
      { total: 8, idle: 0, waiting: 7, max: 8 },
      { total: 8, idle: 0, waiting: 3, max: 8 },
      { total: 8, idle: 2, waiting: 0, max: 8 },
    ];
    let looked = 0;
    let slept = 0;
    const freed = await awaitPoolHeadroom(() => readings[Math.min(looked++, readings.length - 1)]!, 10_000, 250, async (ms) => { slept += ms; });
    expect(freed).toBe(true);
    expect(slept).toBe(500);

    slept = 0;
    const saturated = await awaitPoolHeadroom(() => ({ total: 8, idle: 0, waiting: 7, max: 8 }), 1_000, 250, async (ms) => { slept += ms; });
    expect(saturated).toBe(false);
    expect(slept).toBe(1_000);
  });

  it('awaits admission before every read attempt', async () => {
    let admitted = 0;
    const { reads } = fakeReads(0);
    const report = await noAnchoringHoldsOnRows({ reads, retry: fastRetry, admit: async () => { admitted += 1; } });
    expect(report.ok).toBe(true);
    // listProjects once, then one admitted attempt per project read.
    expect(admitted).toBe(3);
  });

  it('a project unreadable through one burst is read again after the others and judged', async () => {
    const clean = await noAnchoringHoldsOnRows({ reads: fakeReads(0).reads, retry: fastRetry, admit: async () => {} });
    const { reads } = fakeReads(0);
    let nodeReads = 0;
    // The first project's node read fails through all three retries of the first pass, then the burst ends.
    const bursty: RowReads = { ...reads, listNodes: async (projectId) => { nodeReads += 1; if (nodeReads <= 3) throw poolExhausted(); return reads.listNodes(projectId); } };
    const report = await noAnchoringHoldsOnRows({ reads: bursty, retry: fastRetry, admit: async () => {} });
    expect(report.ok).toBe(true);
    expect(report).toEqual(clean);
  });

  it('a project unreadable on both passes is UNKNOWN and says how far the reader got', async () => {
    const { reads } = fakeReads(0);
    const report = await noAnchoringHoldsOnRows({
      reads: { ...reads, listNodes: async (projectId) => { if (projectId === 'prj_pool_2') throw poolExhausted(); return reads.listNodes(projectId); } },
      retry: fastRetry,
      admit: async () => {},
    });
    expect(report.ok).toBeNull();
    expect(report.violations).toEqual([]);
    expect(report.detail).toMatch(/1 of 2 project\(s\) read/);
  });
});
