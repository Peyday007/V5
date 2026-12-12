import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IndustryRound } from '../server/domain/types.ts';
import { SEARCH_BUCKETS } from '../server/services/cash/discovery.ts';
import type { GraphSnapshot } from '../server/services/industry/graph.ts';
import { deepeningSignals } from '../server/services/industry/kernel.ts';
import { roundGaps } from '../server/services/research/goalContinuation.ts';

vi.mock('../server/services/research/goalContinuation.ts', () => ({ roundGaps: vi.fn() }));

const nodeId = 'ind_test_subject';
const repeatedGap = 'Which insurance requirements apply to operators?';
const newGap = 'Who owns the equipment used for fulfillment?';

function scan(round: number, bucketId = SEARCH_BUCKETS[0]!.id): IndustryRound {
  const id = `${bucketId}-${round}`;
  const at = new Date(Date.UTC(2026, 11, round)).toISOString();
  return {
    id,
    projectId: 'prj_test',
    cashModeId: null,
    nodeId,
    purpose: 'SCAN',
    bucketId,
    opportunityId: null,
    round,
    candidateId: id,
    state: 'HARVESTED',
    openedAt: at,
    harvestedAt: at,
    found: 0,
    createdAt: at,
    updatedAt: at,
  };
}

function snapshot(rounds: IndustryRound[]): GraphSnapshot {
  return {
    projectId: 'prj_test',
    at: '2026-12-09T00:00:00.000Z',
    nodes: [],
    rounds,
    coverage: [],
    bootstrap: { asked: false, open: false, found: null },
    opportunities: [],
    constraints: [],
  };
}

describe('standing follow-up gap recurrence', () => {
  const older = scan(3);
  const previous = scan(4);
  const current = scan(5);
  const otherBucket = scan(3, SEARCH_BUCKETS[1]!.id);

  const storedGaps = new Map<string, string[]>();

  beforeEach(() => {
    storedGaps.clear();
    vi.mocked(roundGaps).mockImplementation(async (ids) =>
      new Map(ids.flatMap<[string, string[]]>((id) => {
        const gaps = storedGaps.get(id);
        return gaps ? [[id, gaps]] : [];
      })),
    );
  });

  it('stops a recurring gap while carrying a new gap from a later round', async () => {
    storedGaps.set(older.candidateId, [repeatedGap]);
    storedGaps.set(previous.candidateId, [repeatedGap.toLowerCase()]);
    storedGaps.set(current.candidateId, [repeatedGap, newGap]);

    const signals = await deepeningSignals(snapshot([current, previous, older]));

    expect(signals.deepen?.get(nodeId)?.gaps).toEqual([newGap]);
  });

  it('keeps a gap eligible when its earlier appearance belongs to another bucket', async () => {
    storedGaps.set(otherBucket.candidateId, [repeatedGap]);
    storedGaps.set(previous.candidateId, [repeatedGap]);
    storedGaps.set(current.candidateId, [repeatedGap]);

    const signals = await deepeningSignals(snapshot([current, previous, otherBucket]));

    expect(signals.deepen?.get(nodeId)?.gaps).toEqual([repeatedGap]);
  });

  it('keeps a gap eligible when an earlier packet did not report it as unresolved', async () => {
    storedGaps.set(older.candidateId, [newGap]);
    storedGaps.set(previous.candidateId, [repeatedGap]);
    storedGaps.set(current.candidateId, [repeatedGap]);

    const signals = await deepeningSignals(snapshot([current, previous, older]));

    expect(signals.deepen?.get(nodeId)?.gaps).toEqual([repeatedGap]);
  });
});
