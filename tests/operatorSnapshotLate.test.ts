/**
 * The operator's goal snapshot keeps a full derivation that outlasts its bound (production, 2026-11-30: with the database
 * pool saturated every derivation passed the bound, its result was discarded and every goal read "too busy to derive"
 * for the whole TTL, indefinitely). The late result replaces the light reading when it lands, and a second derivation is
 * never started beside one still running.
 */
import { describe, expect, it, vi } from 'vitest';

let derivations = 0;
let release: (() => void) | null = null;
let failNext = false;
const reported: Array<{ operation: string; entryPoint: string; message: string }> = [];
vi.mock('../server/services/failureMemory/guard.ts', () => ({
  reportFailure: async (r: { operation: string; entryPoint: string; message: string }) => {
    reported.push(r);
    return null;
  },
}));
vi.mock('../server/services/operator/actions.ts', () => ({
  operatorGoals: async () => {
    derivations += 1;
    if (failNext) throw new Error('The database pool had no free connection within 10000ms');
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return [];
  },
  readRequests: async () => [],
  summarizeGoal: (g: unknown) => g,
}));
vi.mock('../server/repos/register.ts', () => ({
  listWorkstreams: async () => [{ id: 'wst_1', title: 'Goal', projectId: 'prj_1', target: null, cancelledAt: null, pausedAt: null, dueAt: null }],
}));
vi.mock('../server/repos/projects.ts', () => ({ listProjects: async () => [{ id: 'prj_1' }] }));

describe('the operator snapshot under a saturated pool', () => {
  it('serves the light reading at the bound, keeps the late full derivation, and never runs two at once', async () => {
    const { operatorSnapshot } = await import('../server/services/operator/snapshot.ts');
    const first = await operatorSnapshot(['prj_1'], { boundMs: 20, nowMs: 1_000 });
    expect(first.depth).toBe('LIGHT');
    expect(derivations).toBe(1);
    // A fresh read while the first derivation still runs does not start a second one.
    const second = await operatorSnapshot(['prj_1'], { boundMs: 20, nowMs: 2_000, fresh: true });
    expect(second.depth).toBe('LIGHT');
    expect(derivations).toBe(1);
    // The derivation lands late: it is kept, and the next read within the TTL is FULL.
    release!();
    await new Promise((r) => setTimeout(r, 10));
    const third = await operatorSnapshot(['prj_1'], { boundMs: 20, nowMs: 3_000 });
    expect(third.depth).toBe('FULL');
    expect(derivations).toBe(1);
  });

  it('a derivation that fails (not merely late) is investigated in the shared failure memory, and the reading still serves', async () => {
    const { operatorSnapshot } = await import('../server/services/operator/snapshot.ts');
    failNext = true;
    const read = await operatorSnapshot(['prj_1'], { boundMs: 20, nowMs: Date.now() + 60 * 60_000, fresh: true });
    await new Promise((r) => setTimeout(r, 10));
    expect(['LIGHT', 'FULL']).toContain(read.depth);
    expect(reported).toHaveLength(1);
    expect(reported[0]).toMatchObject({ operation: 'operator_snapshot', entryPoint: 'RECOVERY' });
    expect(reported[0]!.message).toContain('no free connection');
  });
});
