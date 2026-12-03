/**
 * The canonical release lane (finding ENG-RELEASE-LANE; objectives/programs/autonomous-engineering/
 * REPORT-2026-12-02-delegation.md, "Observed while releasing").
 *
 * On 2026-12-02 nothing reached Fly from 10:31 to ~14:10 UTC: the canonical Postgres suite was red, PR #1518 had made
 * `tests/coordinator.test.ts` fail deterministically (9cf1860 green, d7d8f57 red), and Brain neither detected the red
 * suite nor routed the breaking merge to its author — `readCoordinatorInputs` read nothing about the canonical
 * branch's CI. These tests reproduce that failure class with SYNTHETIC forge replies shaped like the real ones.
 *
 * Pure: the bisect from the last green commit to the breaking merge, the deterministic-versus-flake classification,
 * and that a cancelled run is never evidence. Journey: one coordinator pass reads the forge, records the red suite as
 * a team-reported finding naming the merge and its author, routes it once to failure memory, and closes it when the
 * suite is green again; an unreadable forge is recorded as missing, never as healthy.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { freshProject, teardown } from './helpers.ts';
import { assessReleaseLane, type SuiteRun } from '../server/services/coordinator/coordinator.ts';

const run = (id: number, sha: string, conclusion: string | null, minute: number, message: string, author = 'someone', status = 'completed'): SuiteRun => ({
  id, headSha: sha, status, conclusion, createdAt: new Date(Date.parse('2026-12-02T10:00:00Z') + minute * 60_000).toISOString(), message, author,
});

describe('assessing the canonical Postgres suite (pure)', () => {
  it('2026-12-02: bisects the red suite to PR #1518 between green 9cf1860 and red d7d8f57, names its author, and calls a repeated failure deterministic', () => {
    const v = assessReleaseLane({
      runs: [
        run(46860000001, '9cf1860aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'success', 0, 'Merge pull request #1517 from Peyday007/a', 'session-a'),
        run(46866825183, 'd7d8f57bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'failure', 20, 'Merge pull request #1518 from Peyday007/coordinator-x', 'session-b'),
        run(46870000003, 'e3e3e3e3cccccccccccccccccccccccccccccccc', 'failure', 40, 'Merge pull request #1520 from Peyday007/c', 'session-c'),
      ],
      failures: {
        46866825183: ['tests/coordinator.test.ts'],
        46870000003: ['tests/coordinator.test.ts'],
      },
      pulls: [{ number: 1518, author: 'planning-session', title: 'coordinator: x', mergeSha: 'd7d8f57bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' }],
    });
    expect(v.state).toBe('RED');
    expect(v.breakages).toHaveLength(1);
    const b = v.breakages[0]!;
    expect(b.tests).toEqual(['tests/coordinator.test.ts']);
    expect(b.lastPassedSha).toBe('9cf1860aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    expect(b.firstFailedSha).toBe('d7d8f57bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
    expect(b.breaking).toMatchObject({ sha: 'd7d8f57bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', pr: 1518, author: 'planning-session' });
    // Failed on two consecutive completed canonical runs: deterministic, never re-run as a flake.
    expect(b.classification).toBe('DETERMINISTIC');
    expect(b.failedRuns).toEqual([46866825183, 46870000003]);
  });

  it('a single red followed by green is a suspected flake, and the lane is green', () => {
    const v = assessReleaseLane({
      runs: [
        run(1, 'a1', 'success', 0, 'Merge pull request #1 from x/a'),
        run(2, 'b2', 'failure', 10, 'Merge pull request #2 from x/b'),
        run(3, 'c3', 'success', 20, 'Merge pull request #3 from x/c'),
      ],
      failures: { 2: ['tests/dispatchTickStuck.test.ts'] },
    });
    expect(v.state).toBe('GREEN');
    expect(v.breakages).toEqual([]);
    expect(v.suspectedFlakes).toEqual([{ test: 'tests/dispatchTickStuck.test.ts', runId: 2, sha: 'b2' }]);
  });

  it('a first failure is not yet classified, and a second cause on a later merge is bisected separately', () => {
    const v = assessReleaseLane({
      runs: [
        run(1, 'a1', 'success', 0, 'Merge pull request #10 from x/a'),
        run(2, 'b2', 'failure', 10, 'Merge pull request #11 from x/b', 'author-11'),
        run(3, 'c3', 'failure', 20, 'Merge pull request #12 from x/c', 'author-12'),
      ],
      failures: { 2: ['tests/one.test.ts'], 3: ['tests/one.test.ts', 'tests/integrationRegistry.test.ts'] },
    });
    expect(v.state).toBe('RED');
    const byTest = Object.fromEntries(v.breakages.flatMap((b) => b.tests.map((t) => [t, b])));
    expect(byTest['tests/one.test.ts']!.breaking).toMatchObject({ pr: 11, author: 'author-11' });
    expect(byTest['tests/one.test.ts']!.classification).toBe('DETERMINISTIC');
    expect(byTest['tests/integrationRegistry.test.ts']!.breaking).toMatchObject({ pr: 12, author: 'author-12' });
    expect(byTest['tests/integrationRegistry.test.ts']!.classification).toBe('FIRST_FAILURE');
  });

  it('cancelled or superseded runs are never evidence: they neither turn the lane green nor separate the candidates', () => {
    const v = assessReleaseLane({
      runs: [
        run(1, 'a1', 'success', 0, 'Merge pull request #20 from x/a'),
        run(2, 'b2', 'cancelled', 10, 'Merge pull request #21 from x/b'),
        run(3, 'c3', 'failure', 20, 'Merge pull request #22 from x/c'),
        run(4, 'd4', 'cancelled', 30, 'Merge pull request #23 from x/d'),
        run(5, 'e5', null, 40, 'Merge pull request #24 from x/e', 'x', 'in_progress'),
      ],
      failures: { 3: ['tests/x.test.ts'] },
    });
    expect(v.state).toBe('RED');
    const b = v.breakages[0]!;
    // #21's run was cancelled, so #21 and #22 cannot be told apart: both are named, neither is guessed.
    expect(b.breaking).toBeNull();
    expect(b.candidates.map((c) => c.pr)).toEqual([21, 22]);
    expect(assessReleaseLane({ runs: [run(1, 'a1', 'cancelled', 0, 'm')], failures: {} }).state).toBe('UNKNOWN');
  });

  it('a red run whose failures could not be read is never read as excluding a test, so the range only widens', () => {
    const v = assessReleaseLane({
      runs: [
        run(1, 'a1', 'success', 0, 'Merge pull request #30 from x/a'),
        run(2, 'b2', 'failure', 10, 'Merge pull request #31 from x/b'),
        run(3, 'c3', 'failure', 20, 'Merge pull request #32 from x/c'),
      ],
      failures: { 3: ['tests/y.test.ts'] },
    });
    const b = v.breakages[0]!;
    expect(b.firstFailedSha).toBe('b2');
    expect(b.breaking).toMatchObject({ pr: 31 });
  });
});

// ------------------------------------------------------------------------------------------------- journey

type Reply = { status: number; body: unknown };
function forge(routes: (path: string) => Reply | null) {
  return vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const r = routes(url.pathname + url.search) ?? { status: 404, body: { message: 'Not Found' } };
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });
  });
}
const ghRun = (id: number, sha: string, conclusion: string | null, minutesAgo: number, pr: number, author: string, status = 'completed') => ({
  id, name: 'Postgres suite', head_branch: 'production', head_sha: sha, status, conclusion, event: 'push',
  created_at: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
  head_commit: { message: `Merge pull request #${pr} from Peyday007/branch-${pr}`, author: { name: author } },
});
const shardJob = (shard: number, conclusion: string) => ({ name: `The whole suite, against Postgres (shard ${shard}/8)`, status: 'completed', conclusion });

describe('the coordinator reads the canonical suite and routes a red one (SYNTHETIC journey)', () => {
  const saved = { token: process.env['BRAIN_FORGE_TOKEN'], base: process.env['BRAIN_FORGE_API_BASE'] };
  beforeAll(async () => {
    await freshProject();
    process.env['BRAIN_FORGE_TOKEN'] = 'synthetic-test-token';
    process.env['BRAIN_FORGE_API_BASE'] = 'https://forge.test';
  }, 120_000);
  afterEach(() => { vi.unstubAllGlobals(); });
  afterAll(async () => {
    if (saved.token === undefined) delete process.env['BRAIN_FORGE_TOKEN']; else process.env['BRAIN_FORGE_TOKEN'] = saved.token;
    if (saved.base === undefined) delete process.env['BRAIN_FORGE_API_BASE']; else process.env['BRAIN_FORGE_API_BASE'] = saved.base;
    await teardown();
  });

  it('a red canonical suite becomes one finding naming the breaking merge and its author, routed once, closed when green', async () => {
    const svc = await import('../server/services/coordinator/coordinator.ts');
    svc.resetCoordinatorForTests();
    const red = [
      ghRun(101, '9cf1860aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'success', 90, 1517, 'session-a'),
      ghRun(102, 'd7d8f57bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'failure', 60, 1518, 'session-b'),
      ghRun(103, 'e3e3e3e3cccccccccccccccccccccccccccccccc', 'failure', 30, 1520, 'session-c'),
      { ...ghRun(900, 'ffff', 'success', 20, 1, 'x'), name: 'Deploy' },
    ];
    const jobs: Record<string, unknown[]> = { '102': [shardJob(3, 'failure'), shardJob(4, 'success')], '103': [shardJob(3, 'failure'), shardJob(4, 'success')] };
    const pulls = [{ number: 1518, user: { login: 'planning-session' }, title: 'coordinator: x', merge_commit_sha: 'd7d8f57bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', merged_at: new Date().toISOString(), base: { ref: 'production' } }];
    const routes = (runs: unknown[]) => (p: string): Reply | null => {
      if (p.startsWith('/repos/Peyday007/V5/actions/runs?')) return { status: 200, body: { total_count: runs.length, workflow_runs: p.includes('page=1') ? runs : [] } };
      const m = /^\/repos\/Peyday007\/V5\/actions\/runs\/(\d+)\/jobs/.exec(p);
      if (m) return { status: 200, body: { jobs: jobs[m[1]!] ?? [] } };
      if (p.startsWith('/repos/Peyday007/V5/pulls?')) return { status: 200, body: pulls };
      return null;
    };
    vi.stubGlobal('fetch', forge(routes(red)));
    const first = (await svc.coordinatorPass(Date.now()))!;
    const f = first.view.findings.find((x) => x.code === 'TEAM_REPORTED_FINDING' && x.subject.includes('CANONICAL_SUITE_RED'));
    expect(f, `findings: ${first.view.findings.map((x) => x.subject).join(', ')}; missing: ${first.partial.join('; ')}`).toBeDefined();
    expect(f!.detail).toContain('#1518');
    expect(f!.detail).toContain('planning-session');
    expect(f!.detail).toContain('DETERMINISTIC');
    expect(f!.detail).toContain('The whole suite, against Postgres (shard 3/8)');
    expect(f!.nextAction).toContain('planning-session');
    expect(first.routed).toContain(f!.key);
    // Routed once: the next pass on the same red suite routes nothing new for it.
    svc.resetCoordinatorForTests();
    const again = (await svc.coordinatorPass(Date.now() + 60_000))!;
    expect(again.routed).not.toContain(f!.key);

    // The suite goes green on the tip: the finding clears.
    vi.stubGlobal('fetch', forge(routes([...red, ghRun(104, 'f4f4', 'success', 5, 1521, 'session-d')])));
    svc.resetCoordinatorForTests();
    const green = (await svc.coordinatorPass(Date.now() + 120_000))!;
    expect(green.view.findings.find((x) => x.key === f!.key)).toBeUndefined();
  }, 120_000);

  it('an unreadable forge is recorded as missing, never as a healthy lane', async () => {
    const svc = await import('../server/services/coordinator/coordinator.ts');
    svc.resetCoordinatorForTests();
    vi.stubGlobal('fetch', forge(() => ({ status: 500, body: {} })));
    const r = (await svc.coordinatorPass(Date.now() + 180_000))!;
    expect(r.partial.some((m) => m.startsWith('canonical Postgres suite'))).toBe(true);
  }, 120_000);
});
