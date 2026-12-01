import { describe, expect, it } from 'vitest';
import { boundedPlanningReport } from '../server/services/planning/planningMeter.ts';

type Report = Awaited<ReturnType<typeof import('../server/services/planning/planningMeter.ts')['planningReport']>>;
const fake = (goalId: string, ms: number, tag: string) => () => new Promise<Report>((resolve) => setTimeout(() => resolve({ goalId, tag } as unknown as Report), ms));

describe('the planning report within the connector limit (production 2026-12-01: minutes past 60 s)', () => {
  it('returns a read that finishes within the bound as current', async () => {
    const r = await boundedPlanningReport('g-fast', 200, fake('g-fast', 10, 'one'));
    expect(r.freshness.state).toBe('CURRENT');
    expect((r as unknown as { tag: string }).tag).toBe('one');
  });

  it('says the first read is still running, then returns it once complete, then the kept one while a fresh read runs', async () => {
    const first = await boundedPlanningReport('g-slow', 20, fake('g-slow', 80, 'first'));
    expect(first.freshness.state).toBe('READING');
    expect(first).not.toHaveProperty('tag');
    // The same read keeps running: a second call joins it rather than starting another.
    const joined = await boundedPlanningReport('g-slow', 200, fake('g-slow', 10_000, 'never'));
    expect(joined.freshness.state).toBe('CURRENT');
    expect((joined as unknown as { tag: string }).tag).toBe('first');
    const kept = await boundedPlanningReport('g-slow', 20, fake('g-slow', 80, 'second'));
    expect(kept.freshness.state).toBe('KEPT');
    expect((kept as unknown as { tag: string }).tag).toBe('first');
    await new Promise((resolve) => setTimeout(resolve, 100));
    const fresh = await boundedPlanningReport('g-slow', 200, fake('g-slow', 10, 'third'));
    expect((fresh as unknown as { tag: string }).tag).toBe('third');
  });
});
