/**
 * A Russell pass that never settles does not stop the tick.
 *
 * Production 2026-11-06: no tick completed after the 03:34Z restart and no deep
 * dive started for six hours, because the one-tick-at-a-time timer waited on a
 * tick that never returned.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hungRussellPasses, runIndustryProjectSlice, runPass } from '../server/services/russell/loop.ts';

beforeEach(() => {
  process.env['BRAIN_RUSSELL_PASS_LIMIT_MS'] = '1000';
});
afterEach(() => {
  delete process.env['BRAIN_RUSSELL_PASS_LIMIT_MS'];
});

describe('runPass bound', () => {
  it('retains the active stage in the existing timeout reading', async () => {
    let release!: () => void;
    const work = new Promise<void>((resolve) => { release = resolve; });
    const report = { passFailures: [] as { pass: string; error: string }[] };
    try {
      const finished = await runPass(report, 'measured-pass', () => work, 10, () => 'library composition 1s on prj_example (4/88 processed)');
      expect(finished).toBe(false);
      expect(report.passFailures[0]?.error).toMatch(/^library composition 1s on prj_example \(4\/88 processed\): did not settle/);
    } finally {
      release();
    }
  });

  it('records a pass that never settles, goes on, and skips it until it settles', async () => {
    let release: () => void = () => undefined;
    const never = new Promise<void>((resolve) => (release = resolve));
    const report = { passFailures: [] as { pass: string; error: string }[], deferred: [] as string[] };

    const started = Date.now();
    expect(await runPass(report, 'stuck-pass', () => never)).toBe(false);
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(report.passFailures[0]?.error).toMatch(/did not settle/);
    expect(hungRussellPasses()).toContain('stuck-pass');

    let ranAgain = false;
    expect(await runPass(report, 'stuck-pass', async () => { ranAgain = true; })).toBe(false);
    expect(ranAgain).toBe(false);
    expect(report.passFailures[1]?.error).toMatch(/has not settled/);

    expect(await runPass(report, 'other-pass', async () => undefined)).toBe(true);

    release();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(hungRussellPasses()).not.toContain('stuck-pass');
    expect(await runPass(report, 'stuck-pass', async () => { ranAgain = true; })).toBe(true);
    expect(ranAgain).toBe(true);
  });
});

describe('industry project admission within the pass window', () => {
  const projects = [{ id: 'first' }, { id: 'second' }];

  it('charges asynchronous setup time against the project sweep cutoff', async () => {
    let elapsedMs = 0;
    const visited = new Set<string>();
    const remaining = await runIndustryProjectSlice(async () => {
      elapsedMs += 75_000;
      return projects;
    }, visited, 300_000, async () => {
      // The first project completes within the hard deadline but past the
      // cutoff that leaves time for any additional project to settle.
      elapsedMs += 180_000;
    }, () => elapsedMs);

    expect(remaining).toBe(1);
    expect(visited).toEqual(new Set(['first']));
  });

  it('does not begin even the first project once setup exhausts the hard limit', async () => {
    let elapsedMs = 0;
    const visited = new Set(['already finished']);
    const calls: string[] = [];
    const remaining = await runIndustryProjectSlice(async () => {
      elapsedMs += 305_000;
      return projects;
    }, visited, 300_000, async (project) => {
      calls.push(project.id);
    }, () => elapsedMs);

    expect(remaining).toBe(2);
    expect(calls).toEqual([]);
    expect(visited).toEqual(new Set(['already finished']));
  });

  it('keeps making progress when setup has crossed only the soft cutoff', async () => {
    let elapsedMs = 0;
    const visited = new Set<string>();
    const remaining = await runIndustryProjectSlice(async () => {
      elapsedMs += 250_000;
      return projects;
    }, visited, 300_000, async () => {
      elapsedMs += 1_000;
    }, () => elapsedMs);

    expect(remaining).toBe(1);
    expect(visited).toEqual(new Set(['first']));
  });
});
