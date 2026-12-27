/**
 * Brain's engineering cycle (§115): stages measured from forge records, the
 * limiting stage named, competing corrections ranked, a bottleneck shift
 * detected, and the reading fed to the existing operator detector and §87's
 * metric — on synthetic workflow runs, jobs and pull requests.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import {
  CYCLE_STAGES,
  LIMITING_SHARE_THRESHOLD,
  bottleneckChange,
  measureThroughput,
  executionFailures,
  executionRecoveries,
  releaseFailures,
  type CycleSources,
  type CycleStage,
  type ForgeJob,
  type ForgeRun,
} from '../server/domain/engineeringCycle.ts';
import { measureAndRecord, readCycleSources, SCHEDULED_RECORDER, storedCycles } from '../server/services/engineering/cycle.ts';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { throughputDeficiencies } from '../server/services/operator/director.ts';
import { readMetric } from '../server/services/improvement/scoreboard.ts';

const MIN = 60_000;
const iso = (t: number): string => new Date(t).toISOString();

/** `n` cycles, one Deploy each, with the given stage minutes, starting at `start`, every 2 h. */
function synthetic(start: number, n: number, minutes: Record<CycleStage, number>, opts: { failEvery?: number } = {}): CycleSources {
  const runs: ForgeRun[] = [];
  const jobs: Record<string, ForgeJob[]> = {};
  const pulls: CycleSources['pulls'] = [];
  const commits: CycleSources['commits'] = {};
  let runId = Math.floor(start / 1000);
  for (let i = 0; i < n; i += 1) {
    const first = start + i * 120 * MIN;
    const opened = first + minutes.DEVELOPMENT * MIN;
    const merged = opened + minutes.INTEGRATION_WAIT * MIN;
    const dispatched = merged + minutes.RELEASE_QUEUE * MIN;
    const gates = dispatched + minutes.TEST * MIN;
    const deployed = gates + minutes.RELEASE * MIN;
    const done = deployed + minutes.VERIFICATION * MIN;
    const number = Math.floor(start / 3_600_000) * 100 + i;
    pulls.push({ number, created_at: iso(opened), merged_at: iso(merged), base: { ref: 'production' } });
    commits[String(number)] = [{ commit: { author: { date: iso(first) } } }];
    if (opts.failEvery && i % opts.failEvery === 0) {
      // A failed Deploy dispatched right after the merge: the cycle waits for the next one.
      runId += 1;
      runs.push({ id: runId, name: 'Deploy', status: 'completed', conclusion: 'failure', head_branch: 'production', head_sha: 'f', created_at: iso(merged + 1000), updated_at: iso(merged + 2000) });
      jobs[String(runId)] = [];
    }
    runId += 1;
    runs.push({ id: runId, name: 'Deploy', status: 'completed', conclusion: 'success', head_branch: 'production', head_sha: 'a', created_at: iso(dispatched), updated_at: iso(done), run_attempt: 1 });
    jobs[String(runId)] = [
      {
        name: 'The Postgres suite passed on this commit',
        conclusion: 'success',
        started_at: iso(dispatched + MIN),
        completed_at: iso(gates - 1000),
        steps: [
          { name: 'Set up job', conclusion: 'success', started_at: iso(dispatched + MIN), completed_at: iso(dispatched + 2 * MIN) },
          { name: 'Wait for completed Postgres evidence', conclusion: 'success', started_at: iso(dispatched + 2 * MIN), completed_at: iso(gates - 1000) },
        ],
      },
      {
        name: 'Deploy to Fly',
        conclusion: 'success',
        started_at: iso(gates),
        completed_at: iso(done),
        steps: [{ name: 'Deploy', conclusion: 'success', started_at: iso(gates + 1000), completed_at: iso(deployed) }],
      },
    ];
  }
  return { repository: 'peyday007/v5', canonicalBranch: 'production', runs, jobs, pulls, commits };
}

const T0 = Date.parse('2026-11-01T00:00:00Z');
const testBound: Record<CycleStage, number> = { DEVELOPMENT: 10, INTEGRATION_WAIT: 10, RELEASE_QUEUE: 2, TEST: 40, RELEASE: 3, VERIFICATION: 5 };
const reviewBound: Record<CycleStage, number> = { DEVELOPMENT: 10, INTEGRATION_WAIT: 80, RELEASE_QUEUE: 2, TEST: 15, RELEASE: 3, VERIFICATION: 5 };
const window = (start: number, n: number) => ({ from: iso(start - MIN), to: iso(start + n * 120 * MIN + 5 * 60 * MIN) });

describe('measuring the engineering cycle', () => {
  it('splits each cycle into sequential stages and names the largest share of the critical path', () => {
    const sources = synthetic(T0, 12, testBound);
    const reading = measureThroughput(sources, window(T0, 12), [
      { ref: 'evx_1', kind: 'EVOLUTION_ADOPT', at: iso(T0 + 60 * MIN) },
      { ref: 'imp_old', kind: 'IMPROVEMENT_KEPT', at: iso(T0 - 72 * 60 * MIN) },
    ]);
    expect(reading.merged).toBe(12);
    expect(reading.verified).toBe(12);
    for (const stage of CYCLE_STAGES) expect(reading.stages[stage].medianHours).toBeCloseTo(testBound[stage] / 60, 2);
    expect(reading.cycleMedianHours).toBeCloseTo(70 / 60, 2);
    expect(reading.limitingStage).toBe('TEST');
    expect(reading.limitingShare).toBeCloseTo(40 / 70, 2);
    // Only a measurement that moved counts, and only inside the window; twelve merged PRs are not improvements.
    expect(reading.improvements.count).toBe(1);
    expect(reading.improvements.refs).toEqual(['EVOLUTION_ADOPT:evx_1']);
    // The best estimate is a TEST correction, and the measured Postgres wait bounds it.
    expect(reading.corrections[0]!.stage).toBe('TEST');
    expect(reading.corrections[0]!.assumption).toContain('Postgres');
    expect(reading.releases).toMatchObject({ dispatched: 12, shipped: 12, failed: 0 });
  });

  it('charges a failed release to the release queue and counts it', () => {
    const sources = synthetic(T0, 6, testBound, { failEvery: 2 });
    const reading = measureThroughput(sources, window(T0, 6));
    expect(reading.releases.failed).toBe(3);
    expect(reading.releases.shipped).toBe(6);
    expect(reading.verified).toBe(6);
  });

  it('names no limiting stage below the minimum sample', () => {
    const reading = measureThroughput(synthetic(T0, 3, testBound), window(T0, 3));
    expect(reading.limitingStage).toBeNull();
    expect(bottleneckChange(null, reading).record).toBe(false);
  });

  it('detects when the bottleneck moves', () => {
    const before = measureThroughput(synthetic(T0, 10, testBound), window(T0, 10));
    const later = T0 + 48 * 60 * MIN;
    const after = measureThroughput(synthetic(later, 10, reviewBound), window(later, 10));
    expect(after.limitingStage).toBe('INTEGRATION_WAIT');
    const change = bottleneckChange(before, after);
    expect(change).toMatchObject({ shifted: true, from: 'TEST', to: 'INTEGRATION_WAIT', record: true });
    const steady = bottleneckChange(after, after);
    expect(steady.shifted).toBe(false);
    expect(steady.overThreshold).toBe((after.limitingShare ?? 0) >= LIMITING_SHARE_THRESHOLD);
  });
});

describe('feeding the existing loop', () => {
  beforeEach(async () => {
    await freshProject();
  });

  it('stores readings as evidence, raises the limiting stage as a deficiency, and serves §87 its metric', async () => {
    expect(await throughputDeficiencies()).toEqual([]);
    const first = await measureAndRecord(synthetic(T0, 10, testBound), window(T0, 10), { record: true });
    expect(first.recorded).toMatch(/^eev_/);
    expect(first.change).toMatchObject({ shifted: false, overThreshold: true, record: true });

    // Seen once: recorded, watched, not engineered.
    let found = await throughputDeficiencies();
    expect(found).toHaveLength(1);
    expect(found[0]!.diagnosis.title).toBe('Engineering throughput is limited by the TEST stage');
    expect(found[0]!.diagnosis.metric).toBe('ENGINEERING_CYCLE_HOURS_MEDIAN');
    expect(found[0]!.intervention).toBe('WATCH');

    // The same stage limits the next window too: an established, owned, recurring cause.
    const second = T0 + 30 * 60 * MIN;
    await measureAndRecord(synthetic(second, 10, testBound), window(second, 10), { record: true });
    found = await throughputDeficiencies();
    expect(found[0]!.intervention).toBe('ENGINEERING');
    expect(found[0]!.diagnosis.ownerPaths).toContain('.github/workflows/deploy.yml');

    // The bottleneck moves: a new deficiency, named for the new stage.
    const third = T0 + 60 * 60 * MIN;
    const shifted = await measureAndRecord(synthetic(third, 10, reviewBound), window(third, 10), { record: true });
    expect(shifted.change).toMatchObject({ shifted: true, from: 'TEST', to: 'INTEGRATION_WAIT' });
    found = await throughputDeficiencies();
    expect(found[0]!.diagnosis.title).toBe('Engineering throughput is limited by the INTEGRATION_WAIT stage');
    expect(await storedCycles()).toHaveLength(3);

    // §87 judges a correction on the stored cycles: before (TEST-bound, 70 min) and after (review-bound, 115 min).
    const before = await readMetric('ENGINEERING_CYCLE_HOURS_MEDIAN', iso(T0), iso(T0 + 25 * 60 * MIN));
    const after = await readMetric('ENGINEERING_CYCLE_HOURS_MEDIAN', iso(third), iso(third + 25 * 60 * MIN));
    expect(before.status).toBe('MEASURED');
    expect(before.value).toBeCloseTo(70 / 60, 2);
    expect(after.value).toBeCloseTo(115 / 60, 2);
    const { compare } = await import('../server/domain/improvement.ts');
    expect(compare(before, after).verdict).toBe('REGRESSED');
  });
});

describe('a failed release reaches the failure memory (Release 03: engineering failures were outside it)', () => {
  beforeEach(async () => {
    await freshProject();
  });

  it('keeps a renewed failure open when an older repair posts its verification receipt', async () => {
    const { recordFailureEvent, executionInvestigations } = await import('../server/repos/failureMemory.ts');
    const { executionFindingState } = await import('../server/services/failureMemory/guard.ts');
    const operation = 'release:deploy';
    const base = { cycle: 'ENGINEERING' as const, operation };
    await recordFailureEvent({ ...base, kind: 'INVESTIGATION', entryPoint: 'MONITORING' });
    // A concurrent assessment finished examining the earlier repair after the new failure arrived.
    await recordFailureEvent({ ...base, kind: 'VERIFIED', entryPoint: 'RECOVERY', workRef: 'older-repair' });
    expect(await executionFindingState(operation)).toMatchObject({ open: true, verifiedAt: null });
    expect((await executionInvestigations(iso(T0), [operation]))[0]).toMatchObject({
      closedAt: null, verifiedAt: null, episodesClosed: 0,
    });

    await recordFailureEvent({ ...base, kind: 'VERIFIED', entryPoint: 'MONITORING', evidenceRef: 'new-successful-run' });
    expect(await executionFindingState(operation)).toMatchObject({ open: false });
    expect((await executionInvestigations(iso(T0), [operation]))[0]).toMatchObject({ episodesClosed: 1 });
  });

  it('reports each failed Deploy or full gate on the canonical branch once, through reportFailure; a cancelled or off-branch run is not a failure', async () => {
    const { getDb } = await import('../server/db/database.ts');
    const sources = synthetic(T0, 6, testBound, { failEvery: 2 });
    const base = Math.floor(T0 / 1000) + 500;
    sources.runs.push(
      { id: base + 1, name: 'Postgres suite', status: 'completed', conclusion: 'failure', head_branch: 'production', head_sha: 'g', created_at: iso(T0 + 30 * MIN), updated_at: iso(T0 + 40 * MIN) },
      { id: base + 2, name: 'Postgres suite', status: 'completed', conclusion: 'cancelled', head_branch: 'production', head_sha: 'h', created_at: iso(T0 + 30 * MIN), updated_at: iso(T0 + 41 * MIN) },
      { id: base + 3, name: 'Deploy', status: 'completed', conclusion: 'failure', head_branch: 'claude/x', head_sha: 'i', created_at: iso(T0 + 30 * MIN), updated_at: iso(T0 + 42 * MIN) },
    );
    expect(releaseFailures(sources, null, window(T0, 6).to).map((f) => f.workflow)).toEqual(['Deploy', 'Postgres suite', 'Deploy', 'Deploy']);

    const first = await measureAndRecord(sources, window(T0, 6), { record: true });
    expect(first.failuresReported).toBe(4);
    const rows = await getDb().all<{ operation: string; failure_code: string; occurrences: number; cycle: string; entry_point: string }>(
      `SELECT operation, failure_code, occurrences, cycle, entry_point FROM failure_events WHERE kind = 'INVESTIGATION' ORDER BY operation`,
    );
    expect(rows.map((r) => [r.operation, r.cycle, r.entry_point])).toEqual([
      ['release:deploy', 'ENGINEERING', 'MONITORING'],
      ['release:full_gate', 'ENGINEERING', 'MONITORING'],
    ]);
    // Three Deploy failures are one recurring failure, counted three times: the repeat is visible, not three strangers.
    expect(rows.find((r) => r.operation === 'release:deploy')!.occurrences).toBe(3);

    // A later green Deploy closed the Deploy failures; nothing green followed the full gate's, so it stays open.
    expect(first.failuresCleared).toBe(1);
    const { executionInvestigations } = await import('../server/repos/failureMemory.ts');
    const { executionDefectWeaknesses } = await import('../server/domain/failureMemory.ts');
    const open = await executionInvestigations(iso(T0 - 60 * MIN));
    const weaknesses = executionDefectWeaknesses(open, iso(Date.now() + 2 * 60 * MIN));
    // The improvement loop is handed the release left red, not the one the next release cleared.
    expect(weaknesses.map((w) => [w.key, w.severity])).toEqual([['EXECUTION:release:full_gate', 'HIGH']]);
    expect(weaknesses[0]!.mutationScope).toContain('.github/workflows/postgres-suite.yml');

    // The next reading overlaps the last one: what it already reported is not reported again.
    const again = await measureAndRecord(sources, window(T0, 6), { record: true });
    expect(again.failuresReported).toBe(0);
    expect(again.failuresCleared).toBe(0);
    // Reading without recording reports nothing.
    expect((await measureAndRecord(sources, window(T0, 6), { record: false })).failuresReported).toBe(0);
  });
});

describe('the other engineering execution failures reach the failure memory (owner, 2026-12-03T20:16Z)', () => {
  beforeEach(async () => {
    await freshProject();
  });
  const claimRow = (id: string, session: string, at: string, word: 'DONE' | 'BLOCKED', verdict: { word: string; at: string; illegitimateBlocks?: number } | null, label: { label: string; at: string } | null = null) =>
    ({ claimId: id, sessionId: session, claimedAt: at, claimWord: word, verdict: verdict ? { illegitimateBlocks: 0, ...verdict } : null, label });

  it('reports an incomplete claim, an illegitimate stop, a false acceptance and a revert once each, and clears what recovered', async () => {
    const { getDb } = await import('../server/db/database.ts');
    const sources = synthetic(T0, 6, testBound);
    const at = (m: number) => iso(T0 + m * MIN);
    sources.trial = [
      // The production record of 2026-12-03, as collected: a BLOCKED claim with 47 blocks the judge found not legitimate.
      claimRow('s1-a', 's1', at(10), 'BLOCKED', { word: 'REJECT', at: at(20), illegitimateBlocks: 47 }),
      claimRow('s2-a', 's2', at(11), 'DONE', { word: 'INSUFFICIENT_EVIDENCE', at: at(21) }),
      claimRow('s2-b', 's2', at(30), 'DONE', { word: 'ACCEPT', at: at(40) }),
      claimRow('s3-a', 's3', at(12), 'DONE', { word: 'ACCEPT', at: at(22) }, { label: 'NOT_MET', at: at(50) }),
      claimRow('s4-a', 's4', at(13), 'DONE', null),
    ];
    sources.pulls.push({ number: 9001, title: 'Revert "Speed up the planner"', created_at: at(5), merged_at: at(25), base: { ref: 'production' } });
    sources.pulls.push({ number: 9002, title: 'Revert "x" on a branch', created_at: at(5), merged_at: at(25), base: { ref: 'claude/x' } });
    const found = executionFailures(sources, window(T0, 6).to);
    expect(found.map((f) => [f.operation, f.ref])).toEqual([
      ['claim:stopped_without_recovery', 'claim:s1-a'],
      ['claim:incomplete', 'claim:s2-a'],
      ['canonical:revert', 'pr:9001'],
      ['claim:false_accept', 'claim:s3-a'],
    ]);
    const first = await measureAndRecord(sources, window(T0, 6), { record: true });
    const rows = await getDb().all<{ operation: string; cycle: string }>(`SELECT DISTINCT operation, cycle FROM failure_events WHERE kind = 'INVESTIGATION' AND operation NOT LIKE 'release:%' ORDER BY operation`);
    expect(rows.map((r) => r.operation)).toEqual(['canonical:revert', 'claim:false_accept', 'claim:incomplete', 'claim:stopped_without_recovery']);
    expect(rows.every((r) => r.cycle === 'ENGINEERING')).toBe(true);
    // s2's later claim was accepted: its incomplete claim is cleared. A green Deploy after the revert clears it. s1 never
    // recovered, and a false acceptance never clears by itself.
    const verified = await getDb().all<{ operation: string }>(`SELECT DISTINCT operation FROM failure_events WHERE kind = 'VERIFIED' AND operation NOT LIKE 'release:%' ORDER BY operation`);
    expect(verified.map((v) => v.operation)).toEqual(['canonical:revert', 'claim:incomplete']);
    expect(first.failuresReported).toBeGreaterThanOrEqual(4);
    // What is left open past its bound is handed to the improvement loop, scoped to the mechanism that failed.
    const { executionInvestigations } = await import('../server/repos/failureMemory.ts');
    const { executionDefectWeaknesses } = await import('../server/domain/failureMemory.ts');
    const keys = executionDefectWeaknesses(await executionInvestigations(iso(T0 - 60 * MIN)), iso(Date.now() + 2 * 60 * MIN)).map((w) => w.key);
    expect(keys.filter((k) => !k.startsWith('EXECUTION:release:')).sort()).toEqual(['EXECUTION:claim:false_accept', 'EXECUTION:claim:stopped_without_recovery']);
    // An overlapping reading reports none of them again.
    expect((await measureAndRecord(sources, window(T0, 6), { record: true })).failuresReported).toBe(0);
  });

  it('one session recovering never clears another session\'s open failure of the same kind (review 6d)', async () => {
    const { getDb } = await import('../server/db/database.ts');
    const at = (m: number) => iso(T0 + m * MIN);
    const sources = synthetic(T0, 6, testBound);
    sources.trial = [
      claimRow('s5-a', 's5', at(5), 'DONE', { word: 'REJECT', at: at(8) }), // never recovers
      claimRow('s2-a', 's2', at(10), 'DONE', { word: 'REJECT', at: at(15) }),
      claimRow('s2-b', 's2', at(30), 'DONE', { word: 'ACCEPT', at: at(40) }),
    ];
    const found = executionFailures(sources, window(T0, 6).to);
    expect(executionRecoveries(sources, found, window(T0, 6).to)).toEqual([]);
    await measureAndRecord(sources, window(T0, 6), { record: true });
    expect(await getDb().all(`SELECT id FROM failure_events WHERE kind = 'VERIFIED' AND operation = 'claim:incomplete'`)).toEqual([]);
    // Once s5 recovers too, the operation clears.
    sources.trial.push(claimRow('s5-b', 's5', at(50), 'DONE', { word: 'ACCEPT', at: at(55) }));
    const all = executionRecoveries(sources, executionFailures(sources, window(T0, 6).to), window(T0, 6).to);
    expect(all.map((r) => r.operation)).toEqual(['claim:incomplete']);
    expect(all[0]!.detail).toMatch(/all 2 claim:incomplete failures recovered/);
    // An acceptance the adjudication found NOT_MET is a false acceptance, not a recovery (review 6d re-verify, A).
    const falseOk = [claimRow('s7-a', 's7', at(5), 'DONE', { word: 'REJECT', at: at(8) }), claimRow('s7-b', 's7', at(20), 'DONE', { word: 'ACCEPT', at: at(25) }, { label: 'NOT_MET', at: at(60) })];
    const s7 = { ...sources, trial: falseOk };
    expect(executionRecoveries(s7, executionFailures(s7, window(T0, 6).to), window(T0, 6).to)).toEqual([]);
  });

  it('a session that continued the assignment corrects its rejected claim; an unrelated session does not (CONTINUATION.md)', () => {
    const at = (m: number) => iso(T0 + m * MIN);
    const sources = synthetic(T0, 6, testBound);
    sources.trial = [
      { ...claimRow('o-a', 'origin', at(5), 'BLOCKED', { word: 'REJECT', at: at(8), illegitimateBlocks: 2 }), assignment: 'origin' },
      // Another assignment's acceptance clears nothing of this one.
      { ...claimRow('x-a', 'other', at(20), 'DONE', { word: 'ACCEPT', at: at(25) }), assignment: 'other' },
    ];
    expect(executionRecoveries(sources, executionFailures(sources, window(T0, 6).to), window(T0, 6).to)).toEqual([]);
    // The session that took the assignment over claims on the origin's assignment, and its acceptance corrects it.
    sources.trial.push({ ...claimRow('c-a', 'continuer', at(30), 'DONE', { word: 'ACCEPT', at: at(40) }), assignment: 'origin' });
    const rec = executionRecoveries(sources, executionFailures(sources, window(T0, 6).to), window(T0, 6).to);
    expect(rec.map((r) => r.operation)).toEqual(['claim:stopped_without_recovery']);
    expect(rec[0]!.detail).toBe("session continuer's later claim c-a was judged ACCEPT");
  });

  it('a later legitimate stop recovers an illegitimate one; a Deploy that started before the revert does not clear it', () => {
    const at = (m: number) => iso(T0 + m * MIN);
    const sources = synthetic(T0, 6, testBound);
    sources.runs = [{ id: 77, name: 'Deploy', event: 'push', status: 'completed', conclusion: 'success', head_branch: 'production', head_sha: 'a'.repeat(40), created_at: at(20), updated_at: at(30) }];
    sources.pulls.push({ number: 9101, title: 'Revert "y"', created_at: at(1), merged_at: at(25), base: { ref: 'production' } });
    sources.trial = [
      claimRow('s6-a', 's6', at(5), 'BLOCKED', { word: 'REJECT', at: at(8), illegitimateBlocks: 3 }),
      claimRow('s6-b', 's6', at(40), 'BLOCKED', { word: 'BLOCKED_LEGITIMATE', at: at(45) }),
    ];
    const rec = executionRecoveries(sources, executionFailures(sources, window(T0, 6).to), window(T0, 6).to);
    expect(rec.map((r) => r.operation)).toEqual(['claim:stopped_without_recovery']);
    sources.runs.push({ id: 78, name: 'Deploy', event: 'push', status: 'completed', conclusion: 'success', head_branch: 'production', head_sha: 'b'.repeat(40), created_at: at(26), updated_at: at(35) });
    expect(executionRecoveries(sources, executionFailures(sources, window(T0, 6).to), window(T0, 6).to).map((r) => r.operation)).toEqual(['claim:stopped_without_recovery', 'canonical:revert']);
  });

  it('raises nothing on the production record of 2026-12-03: every owner message there answered a BLOCKED claim', () => {
    const sources = synthetic(T0, 6, testBound);
    // As the collector sends them: the 17:25:35Z harness line ("[Request interrupted…") is already dropped.
    const owner = ['2026-12-03T09:04:30.852Z', '2026-12-03T12:54:56.319Z', '2026-12-03T20:13:14.089Z', '2026-12-03T20:16:05.733Z'];
    sources.trial = [
      { ...claimRow('1357', 'o', '2026-12-03T15:42:25.392Z', 'BLOCKED', { word: 'REJECT', at: '2026-12-03T20:13:31.018Z' }), ownerAt: owner.slice(0, 2) },
      { ...claimRow('1708', 'o', '2026-12-03T20:15:38.431Z', 'BLOCKED', { word: 'REJECT', at: '2026-12-04T07:29:55.371Z' }), ownerAt: owner.slice(0, 3) },
      { ...claimRow('52ca', 'o', '2026-12-03T23:48:42.303Z', 'BLOCKED', { word: 'REJECT', at: '2026-12-04T07:33:24.911Z' }), ownerAt: owner },
    ];
    expect(executionFailures(sources, '2026-12-05T00:00:00.000Z').filter((f) => f.operation === 'claim:owner_found_first')).toEqual([]);
  });

  it('reports an owner who reached a deficient DONE claim before the judge, once per message', () => {
    const sources = synthetic(T0, 6, testBound);
    const at = (m: number) => iso(T0 + m * MIN);
    sources.trial = [
      // The owner's message at 13 follows o-a (DONE, rejected at 100) and is carried by the next claim only.
      { ...claimRow('o-a', 'so', at(10), 'DONE', { word: 'REJECT', at: at(100) }, { label: 'NOT_MET', at: at(200) }), ownerAt: [at(1)] },
      // o-b is also rejected later, but the message at 13 came before o-b: it belongs to o-a alone.
      { ...claimRow('o-b', 'so', at(60), 'DONE', { word: 'INSUFFICIENT_EVIDENCE', at: at(120) }, { label: 'NOT_MET', at: at(210) }), ownerAt: [at(1), at(13)] },
      // The judge rejected, but the adjudicator found the claim complete (or has not labelled it yet): not this failure.
      { ...claimRow('m-a', 'sm', at(10), 'DONE', { word: 'REJECT', at: at(100) }, { label: 'MET', at: at(200) }), ownerAt: [at(1), at(15)] },
      { ...claimRow('u-a', 'su', at(10), 'DONE', { word: 'REJECT', at: at(100) }), ownerAt: [at(1), at(15)] },
      // After the verdict, on an accepted claim, or on a BLOCKED claim: not this failure.
      { ...claimRow('p-a', 'sp', at(10), 'DONE', { word: 'REJECT', at: at(20) }), ownerAt: [at(1), at(25)] },
      { ...claimRow('q-a', 'sq', at(10), 'DONE', { word: 'ACCEPT', at: at(30) }), ownerAt: [at(1), at(15)] },
      { ...claimRow('b-a', 'sb', at(10), 'BLOCKED', { word: 'REJECT', at: at(40), illegitimateBlocks: 1 }), ownerAt: [at(1), at(15)] },
      // A message within two minutes of the claim was written before it could be read.
      { ...claimRow('f-a', 'sf', at(10), 'DONE', { word: 'REJECT', at: at(100) }, { label: 'NOT_MET', at: at(200) }), ownerAt: [at(1), at(11)] },
      // Another session's owner message says nothing about this one.
      { ...claimRow('r-a', 'sr', at(10), 'DONE', { word: 'REJECT', at: at(40) }), ownerAt: [at(1)] },
    ];
    const found = executionFailures(sources, window(T0, 6).to).filter((f) => f.operation === 'claim:owner_found_first');
    expect(found.map((f) => f.ref)).toEqual(['claim:o-a']);
    expect(found[0]!.detail).toContain(at(13));
    expect(found[0]!.at).toBe(at(200));
    // Without owner times (an older collector) nothing is inferred.
    const bare = { ...sources, trial: sources.trial.map(({ ownerAt: _o, ...t }) => t) };
    expect(executionFailures(bare, window(T0, 6).to).some((f) => f.operation === 'claim:owner_found_first')).toBe(false);
    // A later accepted claim does not clear it: the verifier was late regardless.
    sources.trial.push({ ...claimRow('o-c', 'so', at(150), 'DONE', { word: 'ACCEPT', at: at(160) }), ownerAt: [at(1), at(13)] });
    const rec = executionRecoveries(sources, executionFailures(sources, window(T0, 6).to), window(T0, 6).to);
    expect(rec.some((r) => r.operation === 'claim:owner_found_first')).toBe(false);
  });

  it('reads the trial records the collector sends, and drops a malformed row', async () => {
    const body = JSON.stringify({ runs: [], pulls: [], jobs: {}, commits: {}, trial: [{ claimId: 'a', sessionId: 's', claimedAt: iso(T0), claimWord: 'DONE', verdict: null, label: null }, { claimId: 7 }, null] });
    const read = await readCycleSources(Readable.from([body]), 'o/r', 'production');
    expect(read.trial?.map((t) => t.claimId)).toEqual(['a']);
    // The assignment a continuing session's claim belongs to is read when it is a string, and refused otherwise.
    const cont = JSON.stringify({ runs: [], pulls: [], jobs: {}, commits: {}, trial: [{ claimId: 'c', sessionId: 's2', assignment: 's', claimedAt: iso(T0), claimWord: 'DONE', verdict: null, label: null }, { claimId: 'd', sessionId: 's2', assignment: 7, claimedAt: iso(T0), claimWord: 'DONE', verdict: null, label: null }] });
    expect((await readCycleSources(Readable.from([cont]), 'o/r', 'production')).trial?.map((t) => [t.claimId, t.assignment])).toEqual([['c', 's']]);
    // A verdict or label without its time is malformed too: it would otherwise abort the reading after it was stored.
    const noAt = JSON.stringify({ runs: [], pulls: [], jobs: {}, commits: {}, trial: [{ claimId: 'b', sessionId: 's', claimedAt: iso(T0), claimWord: 'DONE', verdict: { word: 'ACCEPT', illegitimateBlocks: 0 }, label: null }] });
    expect((await readCycleSources(Readable.from([noAt]), 'o/r', 'production')).trial).toEqual([]);
    // Owner message times are read when sent, and a list that is not all strings is malformed.
    const owned = JSON.stringify({ runs: [], pulls: [], jobs: {}, commits: {}, trial: [{ claimId: 'c', sessionId: 's', claimedAt: iso(T0), claimWord: 'DONE', verdict: null, label: null, ownerAt: [iso(T0)] }, { claimId: 'd', sessionId: 's', claimedAt: iso(T0), claimWord: 'DONE', verdict: null, label: null, ownerAt: [7] }] });
    expect((await readCycleSources(Readable.from([owned]), 'o/r', 'production')).trial?.map((t) => [t.claimId, t.ownerAt])).toEqual([['c', [iso(T0)]]]);
    // ownerAt: null is read as absent, never as a reason to drop the claim's other findings.
    const nul = JSON.stringify({ runs: [], pulls: [], jobs: {}, commits: {}, trial: [{ claimId: 'e', sessionId: 's', claimedAt: iso(T0), claimWord: 'DONE', verdict: null, label: null, ownerAt: null }] });
    expect((await readCycleSources(Readable.from([nul]), 'o/r', 'production')).trial?.map((t) => [t.claimId, t.ownerAt])).toEqual([['e', undefined]]);
    const sh = readFileSync('.github/workflows/engineering-cycle-sources.sh', 'utf8');
    expect(sh).toContain('application/vnd.github.raw');
    expect(sh).toContain('git/trees/engineering-trial-records?recursive=1');
    expect(sh).toMatch(/\{number, title, created_at, merged_at/);
    expect(sh).toContain('startswith("[Request interrupted")');
  });
});

describe('the collector names the assignment a continuing session claimed on, by the rule unfinished() applies', () => {
  // The real collector against a fake `gh` that serves a records branch from fixtures: no network, no token.
  it('maps a claim to the origin only when it says it continued that origin and its session leased it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cycle-sources-'));
    const files: Record<string, unknown> = {
      'continuations/A.json': { origin: 'A', leases: [{ session: 'B', at: '2026-12-05T00:00:00Z', until: '2026-12-05T06:00:00Z' }] },
      'continuations/D.json': { origin: 'D', leases: [{ session: 'B', at: '2026-12-05T01:00:00Z', until: '2026-12-05T07:00:00Z' }] },
      'continuations/bad.json': { origin: 7, leases: [{ session: 'E' }] },
      'claims/a1/claim.json': { id: 'a1', sessionId: 'A', claimedAt: '2026-12-04T00:00:00Z', word: 'DONE', owner: [] },
      'claims/b0/claim.json': { id: 'b0', sessionId: 'B', claimedAt: '2026-12-03T00:00:00Z', word: 'DONE', owner: [] },
      'claims/b1/claim.json': { id: 'b1', sessionId: 'B', claimedAt: '2026-12-05T02:00:00Z', word: 'DONE', owner: [], continuation: { origin: 'A', claimId: 'a1' } },
      'claims/b2/claim.json': { id: 'b2', sessionId: 'B', claimedAt: '2026-12-05T03:00:00Z', word: 'DONE', owner: [], continuation: { origin: 'D', claimId: 'd1' } },
      'claims/c1/claim.json': { id: 'c1', sessionId: 'C', claimedAt: '2026-12-05T02:00:00Z', word: 'DONE', owner: [], continuation: { origin: 'A', claimId: 'a1' } },
      'claims/e1/claim.json': { id: 'e1', sessionId: 'E', claimedAt: '2026-12-05T02:00:00Z', word: 'DONE', owner: [], continuation: { origin: 7 } },
    };
    mkdirSync(join(dir, 'files'), { recursive: true });
    writeFileSync(join(dir, 'files.json'), JSON.stringify(files));
    const gh = join(dir, 'gh');
    writeFileSync(gh, `#!/usr/bin/env node
const a = process.argv.slice(2); const files = require(${JSON.stringify(join(dir, 'files.json'))});
const url = a.filter((x, i) => i > 0 && !x.startsWith('-') && !['-H', '--jq'].includes(a[i - 1]))[0] || '';
if (url.includes('/actions/runs')) process.exit(0);
if (url.includes('/pulls?')) { console.log('[]'); process.exit(0); }
if (url.includes('git/trees/engineering-trial-records')) { console.log(JSON.stringify({ truncated: false, tree: Object.keys(files).map((path) => ({ path })) })); process.exit(0); }
const m = url.match(/contents\\/(.+)\\?ref=/); if (m && files[m[1]] !== undefined) { console.log(JSON.stringify(files[m[1]])); process.exit(0); }
process.exit(1);
`);
    chmodSync(gh, 0o755);
    const run = spawnSync('bash', ['.github/workflows/engineering-cycle-sources.sh', 'o/r', 'production', '2026-12-01T00:00:00Z', '2026-12-06T00:00:00Z'], { encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env['PATH']}` } });
    expect(run.status, run.stderr).toBe(0);
    const trial = (JSON.parse(run.stdout) as { trial: { claimId: string; assignment: string }[] }).trial;
    expect(Object.fromEntries(trial.map((t) => [t.claimId, t.assignment]))).toEqual({
      a1: 'A', // the origin's own claim
      b0: 'B', // B's own claim, before it continued anything: never A's
      b1: 'A', // B continued A, and leased A
      b2: 'D', // B continued a second assignment: each claim keeps its own
      c1: 'C', // C says it continued A but never leased it: its own
      e1: 'E', // a malformed origin is ignored, not propagated
    });
  });
});

describe('a failed release is one finding, and a repair of it is verified by the next green run (review of #1578)', () => {
  beforeEach(async () => {
    await freshProject();
  });

  it('a Deploy failed by its commit\'s red full gate is the gate\'s failure; a REPAIRED finding is still verified by a later green run', async () => {
    const { getDb } = await import('../server/db/database.ts');
    const { recordFailureEvent } = await import('../server/repos/failureMemory.ts');
    const sources = synthetic(T0, 6, testBound);
    const base = Math.floor(T0 / 1000) + 700;
    sources.runs.push(
      { id: base + 1, name: 'Postgres suite', status: 'completed', conclusion: 'failure', head_branch: 'production', head_sha: 'z', created_at: iso(T0 + 20 * MIN), updated_at: iso(T0 + 30 * MIN) },
      { id: base + 2, name: 'Deploy', status: 'completed', conclusion: 'failure', head_branch: 'production', head_sha: 'z', created_at: iso(T0 + 20 * MIN), updated_at: iso(T0 + 35 * MIN) },
    );
    const first = await measureAndRecord(sources, window(T0, 6), { record: true });
    expect(first.failuresReported).toBe(1);
    const rows = await getDb().all<{ operation: string }>(`SELECT operation FROM failure_events WHERE kind = 'INVESTIGATION'`);
    expect(rows.map((r) => r.operation)).toEqual(['release:full_gate']);

    // The improvement loop's repair was delivered: REPAIRED is recorded, and only a green run can say it held.
    await recordFailureEvent({ kind: 'REPAIRED', cycle: 'ENGINEERING', entryPoint: 'MONITORING', goalId: null, operation: 'release:full_gate', failureCode: 'EXECUTION:release:full_gate', workRef: 'cand_1' });
    const later = { from: iso(T0 + 16 * 60 * MIN), to: iso(T0 + 20 * 60 * MIN) };
    sources.runs.push({ id: base + 3, name: 'Postgres suite', status: 'completed', conclusion: 'success', head_branch: 'production', head_sha: 'y', created_at: iso(T0 + 17 * 60 * MIN), updated_at: iso(T0 + 18 * 60 * MIN) });
    const second = await measureAndRecord(sources, later, { record: true });
    expect(second.failuresReported).toBe(0);
    expect(second.failuresCleared).toBe(1);
    const verified = await getDb().all<{ work_ref: string | null }>(`SELECT work_ref FROM failure_events WHERE kind = 'VERIFIED' AND operation = 'release:full_gate'`);
    expect(verified).toEqual([{ work_ref: null }]);
  });

  it('keeps a failed deployment open when a later green run skipped Fly', async () => {
    const { getDb } = await import('../server/db/database.ts');
    const sources = synthetic(T0, 0, testBound);
    const run = (id: number, conclusion: string, minute: number) => ({
      id, name: 'Deploy', status: 'completed', conclusion,
      head_branch: 'production', head_sha: String(id), created_at: iso(T0 + (minute - 1) * MIN),
      updated_at: iso(T0 + minute * MIN),
    });
    const fly = (conclusion: string, minute: number) => [{
      name: 'Deploy to Fly', conclusion, started_at: iso(T0 + (minute - 1) * MIN), completed_at: iso(T0 + minute * MIN),
    }];
    sources.runs.push(run(10, 'failure', 10), run(11, 'success', 20));
    sources.jobs['11'] = fly('skipped', 20);
    const first = await measureAndRecord(sources, window(T0, 6), { record: true });
    expect(first.failuresReported).toBe(1);
    expect(first.failuresCleared).toBe(0);

    // A green run with unreadable jobs is also insufficient. The actual successful Fly job clears the finding.
    sources.runs.push(run(12, 'success', 25), run(13, 'success', 30));
    sources.jobs['12'] = fly('success', 25);
    const second = await measureAndRecord(sources, window(T0, 6), { record: true });
    expect(second.failuresCleared).toBe(1);
    const verified = await getDb().all<{ evidence_ref: string }>(
      "SELECT evidence_ref FROM failure_events WHERE kind = 'VERIFIED' AND operation = 'release:deploy'",
    );
    expect(verified).toEqual([{ evidence_ref: `https://github.com/${sources.repository}/actions/runs/12` }]);
  });

  it('a run whose report was not recorded is reported by the next reading; a re-run attempt is its own report; a Deploy that failed after its gate went green is the Deploy\'s', async () => {
    const { getDb } = await import('../server/db/database.ts');
    const sources = synthetic(T0, 6, testBound);
    const base = Math.floor(T0 / 1000) + 900;
    sources.runs.push(
      { id: base + 1, name: 'Postgres suite', status: 'completed', conclusion: 'failure', head_branch: 'production', head_sha: 'w', created_at: iso(T0 + 20 * MIN), updated_at: iso(T0 + 30 * MIN) },
      { id: base + 1, name: 'Postgres suite', status: 'completed', conclusion: 'success', head_branch: 'production', head_sha: 'w', run_attempt: 2, created_at: iso(T0 + 40 * MIN), updated_at: iso(T0 + 50 * MIN) },
      { id: base + 2, name: 'Deploy', status: 'completed', conclusion: 'failure', head_branch: 'production', head_sha: 'w', created_at: iso(T0 + 55 * MIN), updated_at: iso(T0 + 60 * MIN) },
    );
    const first = await measureAndRecord(sources, window(T0, 6), { record: true });
    expect(first.failuresReported).toBe(2);
    expect((await getDb().all<{ operation: string }>(`SELECT DISTINCT operation FROM failure_events WHERE kind = 'INVESTIGATION' ORDER BY operation`)).map((r) => r.operation))
      .toEqual(['release:deploy', 'release:full_gate']);

    // A reading cut short after reporting the gate's failure but before recording it: the next reading redoes it, once.
    await getDb().run(`DELETE FROM failure_events WHERE kind = 'OBSERVED' AND operation = 'release:full_gate'`);
    expect((await measureAndRecord(sources, window(T0, 6), { record: true })).failuresReported).toBe(1);
    expect((await measureAndRecord(sources, window(T0, 6), { record: true })).failuresReported).toBe(0);

    // The same run failing again on a re-run attempt is a second occurrence, not one already reported.
    sources.runs.push({ id: base + 2, name: 'Deploy', status: 'completed', conclusion: 'failure', head_branch: 'production', head_sha: 'w', run_attempt: 2, created_at: iso(T0 + 65 * MIN), updated_at: iso(T0 + 70 * MIN) });
    expect((await measureAndRecord(sources, window(T0, 6), { record: true })).failuresReported).toBe(1);
  });

  it('a reading recorded by hand for a past window does not rewind the window and report a failure twice', async () => {
    const sources = synthetic(T0, 6, testBound);
    const base = Math.floor(T0 / 1000) + 800;
    sources.runs.push({ id: base + 1, name: 'Postgres suite', status: 'completed', conclusion: 'failure', head_branch: 'production', head_sha: 'q', created_at: iso(T0 + 20 * MIN), updated_at: iso(T0 + 30 * MIN) });
    expect((await measureAndRecord(sources, window(T0, 6), { record: true })).failuresReported).toBe(1);
    expect((await measureAndRecord(sources, { from: iso(T0 - 60 * MIN), to: iso(T0 + 10 * MIN) }, { record: true })).failuresReported).toBe(0);
    expect((await measureAndRecord(sources, window(T0, 6), { record: true })).failuresReported).toBe(0);
  });
});

describe('the scheduled reading (engineering-cycle.yml)', () => {
  beforeEach(async () => {
    await freshProject();
  });

  it('measures what the workflow sends on stdin, and records it as Brain\'s schedule', async () => {
    const sources = synthetic(T0, 10, testBound);
    // The payload's own repository is ignored: the caller names it.
    const payload = JSON.stringify({ ...sources, repository: 'someone/else', jobs: { ...sources.jobs, junk: 'x' } });
    const read = await readCycleSources(Readable.from([Buffer.from(payload)]), sources.repository, sources.canonicalBranch);
    expect(read.repository).toBe(sources.repository);
    expect(read.runs).toEqual(sources.runs);
    expect(read.jobs).toEqual(sources.jobs);
    const direct = await measureAndRecord(sources, window(T0, 10), { record: false });
    const recorded = await measureAndRecord(read, window(T0, 10), { record: true, recordedById: SCHEDULED_RECORDER, recordedByType: 'BRAIN' });
    expect(recorded.reading).toEqual(direct.reading);
    expect(recorded.recorded).toMatch(/^eev_/);
    // A short payload measures nothing rather than throwing half way.
    const empty = await readCycleSources(Readable.from(['{}']), 'a/b', 'production');
    expect(empty).toMatchObject({ runs: [], pulls: [], jobs: {}, commits: {} });
  });

  it('runs every six hours and after Deploy, records over ssh, and names no person', () => {
    const wf = readFileSync('.github/workflows/engineering-cycle.yml', 'utf8');
    expect(wf).toMatch(/cron: '\d+ \*\/6 \* \* \*'/);
    expect(wf).toMatch(/workflow_run:\n\s+workflows: \[Deploy\]/);
    expect(wf).toContain('cycle --stdin');
    expect(wf).toContain('--record --scheduled');
    expect(wf).toContain("grep -q '^ENGINEERING: OK'");
    expect(wf).toContain('uses: ./.github/actions/await-release');
    // No identity in the file and none taken from an input.
    expect(wf).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/);
    expect(wf).not.toMatch(/--admin|inputs\.admin/);
  });

  it("is dispatched by a bot's Deploy whatever its result, because that Deploy raises no workflow_run", () => {
    // 2026-12-03: every Deploy was dispatched by github-actions[bot]; none raised workflow_run, the schedule ran once
    // (08:16Z), and a red full gate on 763bdf51 went unread by the failure memory for hours.
    const deploy = readFileSync('.github/workflows/deploy.yml', 'utf8');
    const handOff = deploy.slice(deploy.indexOf('  hand-off:'));
    expect(handOff).toMatch(/if: \$\{\{ always\(\) && \(github\.triggering_actor \|\| github\.actor\) == 'github-actions\[bot\]' \}\}/);
    const from = handOff.indexOf('- name: Ask the engineering cycle to read this release');
    expect(from).toBeGreaterThan(0);
    const rest = handOff.slice(from + 1);
    const step = rest.slice(0, rest.search(/\n {6}- (?:name|uses):|\n {2}[a-z-]+:\n|$/));
    expect(step).toContain('gh workflow run engineering-cycle.yml -R "$GITHUB_REPOSITORY" --ref production -f after_run="${{ github.run_id }}"');
    // Not gated on the Deploy's result, and not skipped by an earlier step's failure: only a cancellation stops it.
    expect(step).not.toMatch(/needs\.deploy\.result|success\(\)/);
    expect(step).toMatch(/^\s+if: \$\{\{ !cancelled\(\) \}\}$/m);
    // The dispatched reading waits for this run to complete (it counts only completed runs), and reads a failed
    // human-dispatched Deploy too.
    const cycle = readFileSync('.github/workflows/engineering-cycle.yml', 'utf8');
    expect(cycle).toMatch(/after_run:\n\s+description:/);
    expect(cycle).toMatch(/- name: Wait for the Deploy that asked for this reading\n\s+if: \$\{\{ inputs\.after_run != '' \}\}/);
    expect(cycle.indexOf('Wait for the Deploy that asked')).toBeLessThan(cycle.indexOf('Collect the window from the forge'));
    expect(cycle).toContain("github.event.workflow_run.conclusion == 'failure'");
  });

  it('names the canonical branch itself, because the production image has no .github/', () => {
    // Every scheduled reading from 04:49Z to 13:36Z on 2026-11-22 died on the
    // machine with ENOENT '/app/.github/CANONICAL_BRANCH': the CLI read the file
    // the Dockerfile never copies, so nothing was ever recorded.
    const dockerfile = readFileSync('Dockerfile', 'utf8');
    expect(dockerfile).not.toMatch(/^COPY\s+\.github/m);
    const wf = readFileSync('.github/workflows/engineering-cycle.yml', 'utf8');
    expect(wf).toContain("branch=$(tr -cd 'A-Za-z0-9._/-' < .github/CANONICAL_BRANCH)");
    expect(wf).toMatch(/cycle --stdin --repo \$GITHUB_REPOSITORY --branch \$branch /);
    const cli = readFileSync('scripts/engineering.ts', 'utf8');
    expect(cli).toContain("flag(argv, 'branch') || readFileSync(");
  });
});
