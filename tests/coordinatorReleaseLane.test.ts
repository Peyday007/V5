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
import { freshProject, teardown, type TestProject } from './helpers.ts';
import { assessReleaseLane, sessionsOf, type SuiteRun } from '../server/services/coordinator/coordinator.ts';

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

  it('a red run whose failure list the forge truncated is never read as excluding a test it did not list', () => {
    const v = assessReleaseLane({
      runs: [
        run(1, 'a1', 'success', 0, 'Merge pull request #40 from x/a'),
        run(2, 'b2', 'failure', 10, 'Merge pull request #41 from x/b'),
        run(3, 'c3', 'failure', 20, 'Merge pull request #42 from x/c'),
      ],
      // Run 2 broke more tests than the forge keeps annotations for, so tests/z.test.ts is not among those it listed.
      failures: { 2: ['tests/other.test.ts'], 3: ['tests/z.test.ts'] },
      incomplete: [2],
    });
    const b = v.breakages[0]!;
    expect(b.tests).toEqual(['tests/z.test.ts']);
    expect(b.lastPassedSha).toBe('a1');
    expect(b.breaking).toMatchObject({ pr: 41 });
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

  // R1-SHARD-IDENTITY-UNSTABLE. vitest assigns files to `--shard=N/8` by hashed position in blocks of
  // ceil(files/8), so adding any test file moves others between shards: a shard is no identity across commits.
  const shard = (n: number): string => `The whole suite, against Postgres (shard ${n}/8) (no failing test named)`;

  it('a red shard that names no test (a job timeout) never excludes a test, so a later named failure is not blamed on the next merge', () => {
    // 2026-12-02 mix: run 2's shard 3 hit the 30 s timeouts and named nothing; tests/coordinator.test.ts may have been
    // in it. Run 3 (a merge that only added a test file, moving shard boundaries) names tests/coordinator.test.ts.
    const v = assessReleaseLane({
      runs: [
        run(1, 'a1', 'success', 0, 'Merge pull request #50 from x/a'),
        run(2, 'b2', 'failure', 10, 'Merge pull request #51 from x/b', 'author-51'),
        run(3, 'c3', 'failure', 20, 'Merge pull request #52 from x/adds-a-test-file', 'author-52'),
      ],
      failures: { 2: [shard(3)], 3: ['tests/coordinator.test.ts'] },
    });
    const b = v.breakages.find((x) => x.tests.includes('tests/coordinator.test.ts'))!;
    expect(b.lastPassedSha).toBe('a1');
    expect(b.breaking).toBeNull();
    expect(b.candidates.map((c) => c.pr)).toEqual([51, 52]);
    // Named on one commit only: not proven deterministic, so it is not claimed to be.
    expect(b.classification).toBe('FIRST_FAILURE');
  });

  it('the same shard name failing on consecutive commits is not the same test, so it is never classified deterministic', () => {
    const v = assessReleaseLane({
      runs: [
        run(1, 'a1', 'success', 0, 'Merge pull request #60 from x/a'),
        run(2, 'b2', 'failure', 10, 'Merge pull request #61 from x/b'),
        run(3, 'c3', 'failure', 20, 'Merge pull request #62 from x/c'),
      ],
      failures: { 2: [shard(5)], 3: [shard(5)] },
    });
    expect(v.state).toBe('RED');
    expect(v.breakages.every((b) => b.classification === 'FIRST_FAILURE')).toBe(true);
  });

  it('deterministic is decided per test: a flake in one shard beside a real breakage in another is not merged into it', () => {
    const v = assessReleaseLane({
      runs: [
        run(1, 'a1', 'success', 0, 'Merge pull request #70 from x/a'),
        run(2, 'b2', 'failure', 10, 'Merge pull request #71 from x/b', 'author-71'),
        run(3, 'c3', 'failure', 20, 'Merge pull request #72 from x/c'),
      ],
      failures: { 2: ['tests/coordinator.test.ts', shard(2)], 3: ['tests/coordinator.test.ts', 'tests/dispatchTickStuck.test.ts'] },
    });
    const byTest = Object.fromEntries(v.breakages.flatMap((b) => b.tests.map((t) => [t, b])));
    expect(byTest['tests/coordinator.test.ts']!.classification).toBe('DETERMINISTIC');
    expect(byTest['tests/coordinator.test.ts']!.breaking).toMatchObject({ pr: 71, author: 'author-71' });
    // dispatchTickStuck may have been in run 2's unnamed shard 2, so the range widens — but it was named once only.
    expect(byTest['tests/dispatchTickStuck.test.ts']!.classification).toBe('FIRST_FAILURE');
    expect(byTest['tests/dispatchTickStuck.test.ts']!.breaking).toBeNull();
  });
});

describe('the authoring session of a merge (R2-DIRECT-SESSION-AUTHOR-UNROUTED)', () => {
  it('is read from the Claude-Session trailer, in either the URL or the provider form, and a login is never one', () => {
    expect(sessionsOf('coordinator: x\n\nCo-Authored-By: Claude <noreply@anthropic.com>\nClaude-Session: https://claude.ai/code/session_01AbC')).toEqual(['session_01AbC']);
    expect(sessionsOf('fix\n\nClaude-Session: cse_01AbC')).toEqual(['session_01AbC']);
    expect(sessionsOf('Merge pull request #1518 from Peyday007/coordinator-x')).toEqual([]);
    expect(sessionsOf('mentions Claude-Session: https://claude.ai/code/session_x inline')).toEqual([]);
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
const shardJob = (id: number, shard: number, conclusion: string) => ({ id, name: `The whole suite, against Postgres (shard ${shard}/8)`, status: 'completed', conclusion });
// What the suite's `--reporter=github-actions` leaves on a red shard's check run, as the forge returns it: one failure
// annotation per failed test (its file, relative to the repository), plus the runner's own exit-code annotation.
const testAnnotation = (path: string, title: string) => ({ path, start_line: 12, end_line: 12, annotation_level: 'failure', title, message: 'AssertionError: expected false to be true' });
const exitAnnotation = { path: '.github', start_line: 1, end_line: 1, annotation_level: 'failure', title: '', message: 'Process completed with exit code 1.' };

describe('the coordinator reads the canonical suite and routes a red one (SYNTHETIC journey)', () => {
  const saved = { token: process.env['BRAIN_FORGE_TOKEN'], base: process.env['BRAIN_FORGE_API_BASE'] };
  let fixture: TestProject;
  beforeAll(async () => {
    fixture = await freshProject();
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
    // tests/coordinator.test.ts is in shard 3 on d7d8f57 and in shard 4 on e3e3e3e: vitest assigns files to shards by
    // hashed position, so a merge that adds or removes any test file moves others between shards. The failing TEST is
    // the identity that survives; a shard name is not.
    const jobs: Record<string, unknown[]> = { '102': [shardJob(5102, 3, 'failure'), shardJob(6102, 4, 'success')], '103': [shardJob(5103, 3, 'success'), shardJob(6103, 4, 'failure')] };
    const annotations: Record<string, unknown[]> = {
      '5102': [testAnnotation('tests/coordinator.test.ts', 'tests/coordinator.test.ts > the coordinator > routes once'), exitAnnotation],
      '6103': [testAnnotation('tests/coordinator.test.ts', 'tests/coordinator.test.ts > the coordinator > routes once'), exitAnnotation],
    };
    const pulls = [{ number: 1518, user: { login: 'planning-session' }, title: 'coordinator: x', merge_commit_sha: 'd7d8f57bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', merged_at: new Date().toISOString(), base: { ref: 'production' } }];
    const routes = (runs: unknown[]) => (p: string): Reply | null => {
      if (p.startsWith('/repos/Peyday007/V5/actions/runs?')) return { status: 200, body: { total_count: runs.length, workflow_runs: p.includes('page=1') ? runs : [] } };
      const m = /^\/repos\/Peyday007\/V5\/actions\/runs\/(\d+)\/jobs/.exec(p);
      if (m) return { status: 200, body: { jobs: jobs[m[1]!] ?? [] } };
      const a = /^\/repos\/Peyday007\/V5\/check-runs\/(\d+)\/annotations/.exec(p);
      if (a) return { status: 200, body: annotations[a[1]!] ?? [] };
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
    // The failing test is recorded, not the shard that happened to hold it, and one breakage spans both commits.
    expect(f!.detail).toContain('Failing: tests/coordinator.test.ts');
    expect(f!.detail).not.toContain('shard');
    expect(first.view.findings.filter((x) => x.subject.includes('CANONICAL_SUITE_RED'))).toHaveLength(1);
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

  it('A03: a breaking merge Brain\'s Factory produced is delivered to that campaign — its own ledger and its project — not only named in prose', async () => {
    const { createUser } = await import('../server/repos/identity.ts');
    const { ensureChangeRequest, approveChangeRequest, ensureCampaign, patchCampaign } = await import('../server/repos/factory.ts');
    const { recordFactoryEvent } = await import('../server/repos/factoryFleet.ts');
    const { getDb } = await import('../server/db/database.ts');
    const approver = await createUser({ email: `approver-${Math.random().toString(36).slice(2)}@example.test`, displayName: 'An approver', password: 'a-long-enough-password', isBrainAdmin: true, createdByType: 'SYSTEM', createdById: 't' });
    const { changeRequest } = await ensureChangeRequest({
      projectId: fixture.project.id, submissionKey: `release-lane-author-${Math.random()}`, objective: 'coordinator: x', expectedOutcome: 'x', nonGoals: [],
      acceptanceConditions: [{ id: 'A01', statement: 'x', verification: 'npm test', mandatory: true }], repository: 'https://github.com/Peyday007/V5', repositoryRoot: '',
      baseBranch: 'production', baseSha: 'a'.repeat(40), environment: 'LOCAL', riskClass: 'LOW', mutationScope: ['**'], deploymentPolicy: 'NONE', rollbackRequirement: 'revert', verificationCommands: ['npm test'],
    });
    await approveChangeRequest({ changeRequestId: changeRequest.id, via: 'PERSON', userId: approver.id, authorityId: null });
    const { campaign } = await ensureCampaign({ changeRequestId: changeRequest.id, projectId: fixture.project.id, baseSha: 'a'.repeat(40), laneTarget: 1, laneTargetReason: 'test', executionMode: 'REMOTE' });
    await patchCampaign(campaign.id, { prRef: '#1618' });
    await recordFactoryEvent({ campaignId: campaign.id, sessionId: 'cse_author_session', kind: 'UNIT_SUBMITTED' });

    const svc = await import('../server/services/coordinator/coordinator.ts');
    svc.resetCoordinatorForTests();
    const runs = [
      ghRun(201, '1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'success', 50, 1617, 'session-a'),
      ghRun(202, '2222222bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'failure', 40, 1618, 'session-b'),
      ghRun(203, '3333333ccccccccccccccccccccccccccccccccc', 'failure', 30, 1619, 'session-c'),
    ];
    const jobs: Record<string, unknown[]> = { '202': [shardJob(5202, 2, 'failure')], '203': [shardJob(5203, 2, 'failure')] };
    const annotations: Record<string, unknown[]> = {
      '5202': [testAnnotation('tests/release-lane-author.test.ts', 'tests/release-lane-author.test.ts > breaks'), exitAnnotation],
      '5203': [testAnnotation('tests/release-lane-author.test.ts', 'tests/release-lane-author.test.ts > breaks'), exitAnnotation],
    };
    const pulls = [{ number: 1618, user: { login: 'Peyday007' }, title: 'factory: x', merge_commit_sha: '2222222bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', head: { ref: `factory/campaign/${campaign.id}` }, base: { ref: 'production' } }];
    vi.stubGlobal('fetch', forge((p) => {
      if (p.startsWith('/repos/Peyday007/V5/actions/runs?')) return { status: 200, body: { total_count: runs.length, workflow_runs: p.includes('page=1') ? runs : [] } };
      const m = /^\/repos\/Peyday007\/V5\/actions\/runs\/(\d+)\/jobs/.exec(p);
      if (m) return { status: 200, body: { jobs: jobs[m[1]!] ?? [] } };
      const a = /^\/repos\/Peyday007\/V5\/check-runs\/(\d+)\/annotations/.exec(p);
      if (a) return { status: 200, body: annotations[a[1]!] ?? [] };
      if (p.startsWith('/repos/Peyday007/V5/pulls?')) return { status: 200, body: pulls };
      return null;
    }));
    const pass = (await svc.coordinatorPass(Date.now() + 240_000))!;
    const f = pass.view.findings.find((x) => x.subject.includes('CANONICAL_SUITE_RED') && x.subject.includes('2222222'));
    expect(f, `findings: ${pass.view.findings.map((x) => x.subject).join(', ')}; missing: ${pass.partial.join('; ')}`).toBeDefined();
    expect(pass.routed).toContain(f!.key);

    // Delivered to the authoring program's own ledger, naming the sessions that worked it.
    const ledger = await getDb().all<{ detail: string }>(`SELECT detail FROM factory_events WHERE campaign_id = ? AND kind = 'CANONICAL_SUITE_BROKEN'`, [campaign.id]);
    expect(ledger).toHaveLength(1);
    const delivered = JSON.parse(ledger[0]!.detail) as { findingKey: string; authorSessions: string[] };
    expect(delivered.findingKey).toBe(f!.key);
    expect(delivered.authorSessions).toEqual(['cse_author_session']);
    // Investigated on that program's project, with the campaign as its work reference.
    const inv = await getDb().all<{ project_id: string | null }>(`SELECT project_id FROM failure_events WHERE kind = 'INVESTIGATION' AND work_ref = ?`, [campaign.id]);
    expect(inv.map((r) => r.project_id)).toContain(campaign.projectId);
    // And the routing row records where it went, not only who was named.
    const row = await getDb().get<{ payload: string }>(`SELECT payload FROM project_events WHERE event_type = 'COORDINATION_FINDING' AND entity_id = ?`, [`coord-finding.${f!.key}`]);
    expect((JSON.parse(row!.payload) as { deliveredTo: { campaignId: string }[] }).deliveredTo.map((d) => d.campaignId)).toEqual([campaign.id]);

    // Routed once: a second pass on the same red suite delivers nothing again.
    svc.resetCoordinatorForTests();
    await svc.coordinatorPass(Date.now() + 300_000);
    expect(await getDb().all(`SELECT id FROM factory_events WHERE campaign_id = ? AND kind = 'CANONICAL_SUITE_BROKEN'`, [campaign.id])).toHaveLength(1);
  }, 120_000);

  it('R2: a breaking merge by a direct session (no Factory campaign) is delivered to that session, read from its commits\' trailers — and a session that worked a campaign is delivered to that campaign', async () => {
    const { createUser } = await import('../server/repos/identity.ts');
    const { ensureChangeRequest, approveChangeRequest, ensureCampaign } = await import('../server/repos/factory.ts');
    const { recordFactoryEvent } = await import('../server/repos/factoryFleet.ts');
    const { getDb } = await import('../server/db/database.ts');
    // A campaign whose pull request Brain never recorded (no pr_ref), worked by session cse_01FactorySess.
    const approver = await createUser({ email: `approver-${Math.random().toString(36).slice(2)}@example.test`, displayName: 'An approver', password: 'a-long-enough-password', isBrainAdmin: true, createdByType: 'SYSTEM', createdById: 't' });
    const { changeRequest } = await ensureChangeRequest({
      projectId: fixture.project.id, submissionKey: `release-lane-session-${Math.random()}`, objective: 'x', expectedOutcome: 'x', nonGoals: [],
      acceptanceConditions: [{ id: 'A01', statement: 'x', verification: 'npm test', mandatory: true }], repository: 'https://github.com/Peyday007/V5', repositoryRoot: '',
      baseBranch: 'production', baseSha: 'b'.repeat(40), environment: 'LOCAL', riskClass: 'LOW', mutationScope: ['**'], deploymentPolicy: 'NONE', rollbackRequirement: 'revert', verificationCommands: ['npm test'],
    });
    await approveChangeRequest({ changeRequestId: changeRequest.id, via: 'PERSON', userId: approver.id, authorityId: null });
    const { campaign } = await ensureCampaign({ changeRequestId: changeRequest.id, projectId: fixture.project.id, baseSha: 'b'.repeat(40), laneTarget: 1, laneTargetReason: 'test', executionMode: 'REMOTE' });
    await recordFactoryEvent({ campaignId: campaign.id, sessionId: 'cse_01FactorySess', kind: 'UNIT_SUBMITTED' });

    const svc = await import('../server/services/coordinator/coordinator.ts');
    svc.resetCoordinatorForTests();
    // 2026-12-02 shape: PR #1718 (a direct session) and PR #1719 (a session that worked a campaign) both land after
    // green, and the one completed red run cannot separate them, so both authors are told.
    const runs = [
      ghRun(301, '4444444aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'success', 50, 1717, 'session-a'),
      { ...ghRun(302, '5555555bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'cancelled', 40, 1718, 'Peyday007') },
      ghRun(303, '6666666ccccccccccccccccccccccccccccccccc', 'failure', 30, 1719, 'Peyday007'),
    ];
    const jobs: Record<string, unknown[]> = { '303': [shardJob(5303, 1, 'failure')] };
    const annotations: Record<string, unknown[]> = { '5303': [testAnnotation('tests/release-lane-session.test.ts', 'tests/release-lane-session.test.ts > breaks'), exitAnnotation] };
    const pulls = [
      { number: 1718, user: { login: 'Peyday007' }, title: 'direct: x', merge_commit_sha: '5555555bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', head: { ref: 'claude/direct-x' }, base: { ref: 'production' } },
      { number: 1719, user: { login: 'Peyday007' }, title: 'factory session: y', merge_commit_sha: '6666666ccccccccccccccccccccccccccccccccc', head: { ref: 'claude/factory-y' }, base: { ref: 'production' } },
    ];
    const commits: Record<string, unknown[]> = {
      '1718': [{ sha: 'c1', commit: { message: 'direct: x\n\nCo-Authored-By: Claude <noreply@anthropic.com>\nClaude-Session: https://claude.ai/code/session_01DirectSess' } }],
      '1719': [{ sha: 'c2', commit: { message: 'y\n\nClaude-Session: https://claude.ai/code/session_01FactorySess' } }],
    };
    vi.stubGlobal('fetch', forge((p) => {
      if (p.startsWith('/repos/Peyday007/V5/actions/runs?')) return { status: 200, body: { total_count: runs.length, workflow_runs: p.includes('page=1') ? runs : [] } };
      const m = /^\/repos\/Peyday007\/V5\/actions\/runs\/(\d+)\/jobs/.exec(p);
      if (m) return { status: 200, body: { jobs: jobs[m[1]!] ?? [] } };
      const a = /^\/repos\/Peyday007\/V5\/check-runs\/(\d+)\/annotations/.exec(p);
      if (a) return { status: 200, body: annotations[a[1]!] ?? [] };
      const c = /^\/repos\/Peyday007\/V5\/pulls\/(\d+)\/commits/.exec(p);
      if (c) return { status: 200, body: commits[c[1]!] ?? [] };
      if (p.startsWith('/repos/Peyday007/V5/pulls?')) return { status: 200, body: pulls };
      return null;
    }));
    const pass = (await svc.coordinatorPass(Date.now() + 360_000))!;
    const f = pass.view.findings.find((x) => x.subject.includes('CANONICAL_SUITE_RED') && x.subject.includes('6666666'));
    expect(f, `findings: ${pass.view.findings.map((x) => x.subject).join(', ')}; missing: ${pass.partial.join('; ')}`).toBeDefined();
    expect(pass.routed).toContain(f!.key);
    expect(f!.evidence.some((e) => e.startsWith('author_unresolved'))).toBe(false);

    // The direct session: investigated with the session itself as the work reference.
    const direct = await getDb().all<{ project_id: string | null }>(`SELECT project_id FROM failure_events WHERE kind = 'INVESTIGATION' AND work_ref = ?`, ['session:session_01DirectSess']);
    expect(direct.length).toBe(1);
    // The session that worked a campaign Brain never tied to the PR: delivered to that campaign's own ledger.
    const ledger = await getDb().all<{ detail: string }>(`SELECT detail FROM factory_events WHERE campaign_id = ? AND kind = 'CANONICAL_SUITE_BROKEN'`, [campaign.id]);
    expect(ledger).toHaveLength(1);
    expect((JSON.parse(ledger[0]!.detail) as { authorSessions: string[] }).authorSessions).toEqual(['cse_01FactorySess']);
    const row = await getDb().get<{ payload: string }>(`SELECT payload FROM project_events WHERE event_type = 'COORDINATION_FINDING' AND entity_id = ?`, [`coord-finding.${f!.key}`]);
    const deliveredTo = (JSON.parse(row!.payload) as { deliveredTo: { kind: string; sessionRef: string | null; campaignId: string | null }[] }).deliveredTo;
    expect(deliveredTo).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'SESSION', sessionRef: 'session_01DirectSess' }),
      expect.objectContaining({ kind: 'FACTORY_CAMPAIGN', campaignId: campaign.id, sessionRef: 'session_01FactorySess' }),
    ]));

    // Routed once.
    svc.resetCoordinatorForTests();
    await svc.coordinatorPass(Date.now() + 420_000);
    expect(await getDb().all(`SELECT id FROM failure_events WHERE kind = 'INVESTIGATION' AND work_ref = ?`, ['session:session_01DirectSess'])).toHaveLength(1);
  }, 120_000);

  it('a merge with neither a Brain record nor a session trailer is still said to be unresolved, never guessed from its login', async () => {
    const svc = await import('../server/services/coordinator/coordinator.ts');
    svc.resetCoordinatorForTests();
    const runs = [
      ghRun(401, '7777777aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'success', 50, 1817, 'session-a'),
      ghRun(402, '8888888bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'failure', 40, 1818, 'Peyday007'),
    ];
    vi.stubGlobal('fetch', forge((p) => {
      if (p.startsWith('/repos/Peyday007/V5/actions/runs?')) return { status: 200, body: { total_count: runs.length, workflow_runs: p.includes('page=1') ? runs : [] } };
      if (/\/actions\/runs\/402\/jobs/.test(p)) return { status: 200, body: { jobs: [shardJob(5402, 1, 'failure')] } };
      if (/\/check-runs\/5402\/annotations/.test(p)) return { status: 200, body: [testAnnotation('tests/release-lane-anon.test.ts', 'x'), exitAnnotation] };
      if (/\/pulls\/1818\/commits/.test(p)) return { status: 200, body: [{ sha: 'c', commit: { message: 'no trailer here' } }] };
      if (p.startsWith('/repos/Peyday007/V5/pulls?')) return { status: 200, body: [] };
      return null;
    }));
    const pass = (await svc.coordinatorPass(Date.now() + 480_000))!;
    const f = pass.view.findings.find((x) => x.subject.includes('CANONICAL_SUITE_RED') && x.subject.includes('8888888'));
    expect(f).toBeDefined();
    expect(f!.evidence.some((e) => e.startsWith('author_unresolved'))).toBe(true);
    expect(f!.evidence.some((e) => e.startsWith('author_program'))).toBe(false);
  }, 120_000);
});
