import { describe, expect, it } from 'vitest';
import { deepeningOrder } from '../server/domain/discoveryDeepening.ts';
import type { CashOpportunity, IndustryNode, IndustryRound } from '../server/domain/types.ts';
import { BARREN_ROUNDS, SEARCH_BUCKETS } from '../server/services/cash/discovery.ts';
import { allocate } from '../server/services/industry/allocate.ts';
import { coverageOf, type GraphSnapshot } from '../server/services/industry/graph.ts';

const T0 = '2026-11-01T00:00:00.000Z';
function node(id: string, name: string): IndustryNode {
  return { id, projectId: 'prj_t', parentId: null, kind: 'SECTOR', name, description: null, origin: 'DISCOVERED', sourceClaimId: null, retiredAt: null, retiredReason: null, createdAt: T0, updatedAt: T0 };
}
let roundSeq = 0;
function round(input: Partial<IndustryRound> & Pick<IndustryRound, 'purpose'>): IndustryRound {
  roundSeq += 1;
  return { id: `irn_${roundSeq}`, projectId: 'prj_t', cashModeId: null, nodeId: null, bucketId: null, opportunityId: null, round: 1, candidateId: `cand_${roundSeq}`, state: 'HARVESTED', openedAt: T0, harvestedAt: T0, found: 0, createdAt: T0, updatedAt: T0, ...input };
}
function snapshotOf(nodes: IndustryNode[], rounds: IndustryRound[], opportunities: CashOpportunity[] = []): GraphSnapshot {
  return {
    projectId: 'prj_t',
    at: '2026-11-01T06:00:00.000Z',
    nodes,
    rounds,
    coverage: coverageOf(nodes, rounds, opportunities, []),
    bootstrap: { asked: true, open: false, found: 3 },
    opportunities,
    constraints: [],
  };
}

describe('higher-yield subjects are asked first', () => {
  const bucket = SEARCH_BUCKETS[0]!.id;
  const de = node('ind_de', 'Commercial laundry services in Germany');
  const tx = node('ind_tx', 'Dental laboratories in Texas');
  const ke = node('ind_ke', 'Cold-chain logistics in Kenya');
  // Four rounds so far, so neither of the next two picks is the reserved exploration pick.
  const rounds = [
    round({ purpose: 'BOOTSTRAP', found: 3 }),
    round({ purpose: 'BOOTSTRAP', round: 2, found: 0 }),
    round({ purpose: 'SCAN', nodeId: de.id, bucketId: bucket, found: 1 }),
    round({ purpose: 'SCAN', nodeId: tx.id, bucketId: bucket, found: 4 }),
  ];
  const deepen = new Map([
    [de.id, { bucketId: bucket, gaps: [] }],
    [tx.id, { bucketId: bucket, gaps: [] }],
  ]);

  it('deepens before never-asked ground, the higher-yield subject first', () => {
    const signals = {
      goalsReaching: new Map<string, number>(),
      goalReachedAt: new Map<string, string>(),
      unpriced: new Map<string, number>(),
      deepen,
      yields: new Map([
        [de.id, { openings: 1, useful: 0, exploit: false }],
        [tx.id, { openings: 4, useful: 2, exploit: true }],
      ]),
    };
    const plan = allocate({ snapshot: snapshotOf([de, tx, ke], rounds), slots: 2, capitalDecomposed: new Set(), signals, purposes: ['SCAN'] });
    expect(plan.asks.map((one) => one.nodeId)).toEqual([tx.id, de.id]);
    expect(plan.asks.every((one) => one.deepens)).toBe(true);
    // The never-asked subject waits for a free slot; it is not dropped.
    expect(plan.declined.some((one) => one.subject === ke.name)).toBe(true);
  });

  it('follows the yield, not the order the subjects were written in', () => {
    const signals = {
      goalsReaching: new Map<string, number>(),
      goalReachedAt: new Map<string, string>(),
      unpriced: new Map<string, number>(),
      deepen,
      yields: new Map([
        [de.id, { openings: 6, useful: 3, exploit: true }],
        [tx.id, { openings: 4, useful: 0, exploit: false }],
      ]),
    };
    const plan = allocate({ snapshot: snapshotOf([de, tx, ke], rounds), slots: 1, capitalDecomposed: new Set(), signals, purposes: ['SCAN'] });
    expect(plan.asks.map((one) => one.nodeId)).toEqual([de.id]);
  });

  it('orders by exploit, then useful openings, then openings; non-deepening subjects keep the caller order', () => {
    const a = { deepens: true, exploit: false, yield: { openings: 9, useful: 0 } };
    const b = { deepens: true, exploit: true, yield: { openings: 1, useful: 1 } };
    const c = { deepens: false, exploit: true, yield: { openings: 50, useful: 50 } };
    expect(deepeningOrder(b, a)).toBeLessThan(0);
    expect(deepeningOrder(a, c)).toBeLessThan(0);
    expect(deepeningOrder(c, { ...c })).toBe(0);
  });
});

it('uses distinct discoveries for standing relevance and watch reopening', () => {
  const parent = node('ind_parent', 'Commercial laundry services');
  const watched = { ...node('ind_watched', 'Industrial textile servicing'), parentId: parent.id };
  const rounds = [
    round({ purpose: 'BOOTSTRAP', found: 2 }),
    round({ purpose: 'MAP', nodeId: watched.id }),
    ...SEARCH_BUCKETS.slice(0, BARREN_ROUNDS).map((bucket) => round({
      purpose: 'SCAN', nodeId: watched.id, bucketId: bucket.id,
    })),
  ];
  const old = {
    id: 'opening_old',
    cashModeId: null,
    industryNodeId: parent.id,
    duplicateOfId: null,
    createdAt: T0,
    state: 'DISCOVERED',
  } as CashOpportunity;
  const linked = { ...old, id: 'opening_new', duplicateOfId: old.id, createdAt: '2026-11-01T01:00:00.000Z' };
  const plan = (opportunity: CashOpportunity, standing: boolean) => allocate({
    snapshot: snapshotOf([parent, watched], rounds, [old, opportunity]),
    slots: 2,
    capitalDecomposed: new Set(),
    purposes: ['SCAN'],
    standing,
  });

  const duplicate = plan(linked, true);
  expect(duplicate.asks.some((ask) => ask.nodeId === watched.id)).toBe(false);
  expect(duplicate.asks.find((ask) => ask.nodeId === parent.id)).toMatchObject({
    score: { relevance: 0.25 },
    why: expect.stringContaining('1 opening already came from it'),
  });

  const distinct = plan({ ...linked, duplicateOfId: null }, true);
  expect(distinct.asks.find((ask) => ask.nodeId === watched.id)?.why).toContain('a neighbouring subject produces an opening');
  expect(distinct.asks.find((ask) => ask.nodeId === parent.id)?.score?.relevance).toBe(0.5);

  const sprint = plan(linked, false);
  expect(sprint.asks.find((ask) => ask.nodeId === watched.id)?.why).toContain('a neighbouring subject produces an opening');
  expect(sprint.asks.find((ask) => ask.nodeId === parent.id)?.score?.relevance).toBe(0.5);
});
