import { SYSTEM_COMMERCIAL_PROJECT_ID } from '../server/domain/systemCommercialScope.ts';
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


it('keeps a standing terminal writeback during an in-flight visit and spends one revisit per sweep', async () => {
  const standing = { id: SYSTEM_COMMERCIAL_PROJECT_ID };
  const ordinary = [{ id: 'first' }, { id: 'second' }];
  const visited = new Set<string>();
  const standingRevisit = { pending: false, used: false };
  const visits: string[] = [];
  let elapsed = 0;
  let enter!: () => void;
  let release!: () => void;
  const entered = new Promise<void>((resolve) => { enter = resolve; });
  const held = new Promise<void>((resolve) => { release = resolve; });
  const slice = () => {
    elapsed = 0;
    return runIndustryProjectSlice(async () => [standing, ...ordinary], visited, 300_000, async (project) => {
      visits.push(project.id);
      if (visits.length === 1) {
        enter();
        await held;
      }
      elapsed += 250_000;
    }, () => elapsed, standingRevisit);
  };
  const first = slice();
  await entered;
  standingRevisit.pending = true;
  release();
  expect(await first).toBe(2);
  expect(await slice()).toBe(2);
  expect(standingRevisit.used).toBe(true);
  standingRevisit.pending = true;
  expect(await slice()).toBe(1);
  expect(await slice()).toBe(0);
  expect(visits).toEqual([standing.id, standing.id, ordinary[0]!.id, ordinary[1]!.id]);
  expect(standingRevisit).toEqual({ pending: false, used: false });
});
