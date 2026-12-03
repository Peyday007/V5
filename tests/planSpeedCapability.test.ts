/**
 * OPERATOR:CAPABILITY_BELOW_TARGET:7d7577170cccb661 — "planSpeed p50ms 11514.9 vs target 9696.12".
 *
 * The deficiency was commissioned against server/services/planning/planningMeter.ts (and
 * server/services/goals/planningReport.ts). This test characterises why no change there can move
 * the figure: the planSpeed suite times `evaluateGoalPortfolio` + `reconstructPlan`
 * (bench/planSpeed/index.ts `runPlan`), and neither module is anywhere in the import graph of
 * that timed path. A CPU profile of one run at db70d58 (2,000 worlds, 14.1 s) put 0% of samples
 * in either file; the time is in quant/portfolio.ts `evaluateWorlds` (~14% self),
 * goals/portfolio.ts `drawDemandWorlds`/`demandWorlds` (~13%) and reasoning/variables.ts
 * `fastReading`/`sweepVariables` (~10%). The fix belongs to those owners, re-commissioned with
 * their paths; this test fails if the meter or the report ever joins the timed path, at which
 * point a change in them could matter and the commission's scope would be right.
 *
 * Correction (review finding F4): the same local run read reachDelta -0.0504 (reach 0.8348 against
 * the 0.8852 reference). The suite's declared guard is reachDelta with tolerance 0.01
 * (server/domain/evolutionSuites.ts), not the 0.03 the first commit cited — 0.03 is the runner's
 * own per-case pass bound (bench/planSpeed/index.ts REACH_TOLERANCE), which is looser than the
 * guard it serves. The evaluator applies the guard as a regression of reachDelta from the baseline
 * result's (server/domain/evolution.ts guards loop; BASELINE.md records 0), so the observation breaches the declared guard by five times its tolerance and is
 * a guard deficiency of its own (the plan read is no longer the baseline's plan), separate from the
 * p50ms miss; the last test below pins both figures so the record cannot drift back.
 */
import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve, relative } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { EVOLUTION_SUITES } from '../server/domain/evolutionSuites.ts';
import { REACH_TOLERANCE, REFERENCE_REACH } from '../bench/planSpeed/index.ts';
import { meetsTarget, targetValue } from '../server/domain/evolution.ts';

// Any load of the commissioned modules during the timed run is recorded: the planner reaches the meter only through a
// dynamic import inside server/services/goals/plan.ts (`recordPlanningForecast`), so a load means it ran.
const loaded = vi.hoisted(() => [] as string[]);
vi.mock('../server/services/planning/planningMeter.ts', async (orig) => {
  loaded.push('planningMeter');
  return orig();
});
vi.mock('../server/services/goals/planningReport.ts', async (orig) => {
  loaded.push('planningReport');
  return orig();
});

const ROOT = resolve(import.meta.dirname, '..');

/** Runtime (non-type-only) relative imports of a TypeScript module. */
function runtimeImports(file: string): string[] {
  const src = readFileSync(file, 'utf8');
  const out: string[] = [];
  const re = /^\s*(import|export)\s+(type\s+)?[^'";]*?from\s+['"](\.[^'"]+)['"]/gm;
  for (let m = re.exec(src); m; m = re.exec(src)) {
    if (m[2]) continue;
    out.push(resolve(dirname(file), m[3]!));
  }
  const dyn = /import\(\s*['"](\.[^'"]+)['"]\s*\)/g;
  for (let m = dyn.exec(src); m; m = dyn.exec(src)) out.push(resolve(dirname(file), m[1]!));
  return out.filter((p) => existsSync(p));
}

function reach(entry: string): Set<string> {
  const seen = new Set<string>();
  const stack = [resolve(ROOT, entry)];
  while (stack.length) {
    const f = stack.pop()!;
    if (seen.has(f)) continue;
    seen.add(f);
    stack.push(...runtimeImports(f));
  }
  return new Set([...seen].map((f) => relative(ROOT, f)));
}

describe('planSpeed capability deficiency (OPERATOR:CAPABILITY_BELOW_TARGET:7d7577170cccb661)', () => {
  it('reads the recorded miss against the suite\'s own declared target', () => {
    const suite = EVOLUTION_SUITES.find((s) => s.name === 'planSpeed')!;
    expect(suite.primaryMetric).toBe('p50ms');
    expect(suite.direction).toBe('LOWER');
    // The target is relative to a baseline (0.6×), so 9696.12 is a 40% speed-up demanded of a ~16.2 s baseline:
    // an optimisation target for the reconstruction's engine, not a regression in a reporting module.
    expect(suite.target).toEqual({ baselineFactor: 0.6 });
    // The recorded miss is judged by Brain's own target functions (server/domain/evolution.ts), not by comparing two
    // literals: the first production baseline 16160.2 ms is the one the recorded target implies (9696.12 / 0.6; the
    // baseline row itself is in production, not the repository), and the recorded p50 must fail the suite's real check.
    const firstBaseline = 16160.2;
    expect(targetValue(suite, firstBaseline)).toBeCloseTo(9696.12, 2);
    expect(meetsTarget(suite, 11514.9, firstBaseline)).toBe(false);
    // The same check passes at the target and is unresolved without a baseline, so the miss above is the function's
    // verdict on the recorded figure rather than a check that cannot pass.
    expect(meetsTarget(suite, 9696.12, firstBaseline)).toBe(true);
    expect(meetsTarget(suite, 11514.9, null)).toBeNull();
  });

  it('the timed path reaches the engine modules the profile names; the meter only through plan.ts, never the report', () => {
    const graph = reach('bench/planSpeed/index.ts');
    for (const hot of [
      'server/services/goals/portfolio.ts',
      'server/services/goals/reconstruction.ts',
      'server/services/quant/portfolio.ts',
      'server/services/goals/reasoning/variables.ts',
    ]) {
      expect(graph.has(hot), `${hot} on the timed path`).toBe(true);
    }
    expect(graph.has('server/services/goals/planningReport.ts')).toBe(false);
    // The meter is in the static graph (goals/portfolio → quant/knowledge → goals/plan), but plan.ts imports it only
    // dynamically, inside the function that records a forecast — never at module load.
    const planSrc = readFileSync(resolve(ROOT, 'server/services/goals/plan.ts'), 'utf8');
    expect(planSrc).not.toMatch(/^\s*import\s+(?!type\b)[^;]*from\s+['"]\.\.\/planning\/planningMeter\.ts['"]/m);
  });

  it('a real timed run (runPlan) never loads planningMeter or planningReport', async () => {
    const { runPlan } = await import('../bench/planSpeed/index.ts');
    const { GOAL_10K_PLAN } = await import('../bench/planSpeed/fixture.ts');
    const before = loaded.length;
    const run = await runPlan(GOAL_10K_PLAN, 150, false);
    expect(run.ms).toBeGreaterThan(0);
    expect(loaded.slice(before)).toEqual([]);
  }, 120_000);

  it('the observed reachDelta is judged against the declared guard (0.01), not the runner\'s looser pass bound (0.03)', () => {
    const suite = EVOLUTION_SUITES.find((s) => s.name === 'planSpeed')!;
    const guard = suite.guards.find((g) => g.metric === 'reachDelta')!;
    expect(guard).toEqual({ metric: 'reachDelta', direction: 'HIGHER', tolerance: 0.01 });
    // The runner's own per-case bound differs from the declared guard; the guard is the one the evaluator applies.
    expect(REACH_TOLERANCE).toBe(0.03);
    expect(REACH_TOLERANCE).toBeGreaterThan(guard.tolerance);

    const observed = { reach: 0.8348, reference: REFERENCE_REACH['goal10k-23']! };
    expect(observed.reference).toBe(0.8852);
    const delta = Math.round((observed.reach - observed.reference) * 10_000) / 10_000;
    expect(delta).toBe(-0.0504);
    // Breaches the declared guard (and, more loosely, the runner's bound): a guard deficiency in its own right.
    expect(delta).toBeLessThan(-guard.tolerance);
    expect(Math.abs(delta) / guard.tolerance).toBeGreaterThan(5);
    expect(delta).toBeLessThan(-REACH_TOLERANCE);
  });
});
