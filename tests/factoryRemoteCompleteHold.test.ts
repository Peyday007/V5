/**
 * Step 5 of the hosted campaign tick: a campaign that is reviewed, integrated and
 * delivered becomes COMPLETE only when the instruction referee accepts it (§128,
 * release 03).
 *
 * Every earlier test of the hosted loop reached COMPLETE with the referee
 * accepting, so nothing noticed if the hold in `runRemoteTick` was skipped
 * entirely (bench/engineering/safeguards.ts, FACTORY-REMOTE-COMPLETE-HOLD).
 * These drive the real entry point, `tickRemoteCampaign`, over real rows, and
 * read the verdict from the real `refereeHoldsCompletion`:
 *
 *  - a review with `independence: 'UNKNOWN'` carries no semantic judgment, so
 *    the referee REJECTS (SEMANTIC_AUDIT_MISSING) and the campaign is BLOCKED;
 *  - a referee that cannot answer holds the campaign out of COMPLETE without
 *    blocking it — produced by making the referee's own call fail, which
 *    `refereeCampaign` turns into "no verdict";
 *  - a session-separated PASS review is ACCEPTED, and the campaign completes.
 *
 * The forge is never reached: `fetch` is stubbed to refuse, and nothing on this
 * path needs it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const seams = vi.hoisted(() => ({ refereeFails: false }));

vi.mock('../server/services/intent/gate.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/services/intent/gate.ts')>();
  return {
    ...actual,
    referee: async (...args: Parameters<typeof actual.referee>) => {
      if (seams.refereeFails) throw new Error('the referee could not be reached');
      return await actual.referee(...args);
    },
  };
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { freshProject, teardown, type TestProject } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { approveObjective, submitObjective } from '../server/services/factory/contract.ts';
import { run } from '../server/services/factory/git.ts';
import { ensureCampaign, ensureUnit, getCampaign, patchCampaign } from '../server/repos/factory.ts';
import { recordReview } from '../server/repos/factoryFleet.ts';
import { getDb } from '../server/db/database.ts';
import { tickRemoteCampaign } from '../server/services/factory/remoteLoop.ts';
import { REFEREE_HOLD_STAGE } from '../server/services/factory/release/plan.ts';
import type { FactoryChangeRequest, FactoryIndependenceTier } from '../server/domain/factory.ts';

const REMOTE = 'https://github.com/Peyday007/V5';
const HEAD = 'c'.repeat(40);

let fixture: TestProject;
let repoRoot: string;
let adminId: string;

async function makeRepository(): Promise<string> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-complete-hold-repo-'));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'subject', scripts: {} }));
  fs.mkdirSync(path.join(root, 'client'), { recursive: true });
  fs.writeFileSync(path.join(root, 'client', 'one.txt'), 'one\n');
  await run('git', ['init', '-b', 'main'], { cwd: root });
  await run('git', ['config', 'user.email', 'factory@test'], { cwd: root });
  await run('git', ['config', 'user.name', 'Factory Test'], { cwd: root });
  await run('git', ['add', '-A'], { cwd: root });
  await run('git', ['commit', '-m', 'initial', '--no-verify'], { cwd: root });
  return root;
}

beforeEach(async () => {
  seams.refereeFails = false;
  fixture = await freshProject();
  repoRoot = await makeRepository();
  adminId = (
    await createUser({
      email: 'factory-complete-hold-admin@test.local',
      displayName: 'Factory Complete Hold Admin',
      password: 'a-long-enough-password',
      isBrainAdmin: true,
    })
  ).id;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('{}', { status: 404 })),
  );
});

afterEach(async () => {
  seams.refereeFails = false;
  vi.unstubAllGlobals();
  await teardown();
  fs.rmSync(repoRoot, { recursive: true, force: true });
});

async function approved(): Promise<FactoryChangeRequest> {
  const submitted = await submitObjective({
    projectId: fixture.project.id,
    objective: 'Show a friendly greeting line on the Build page.',
    expectedOutcome: 'The Build page shows the greeting.',
    acceptanceConditions: [{ statement: 'the Build page shows the greeting', verification: 'open the page' }],
    repositoryRoot: repoRoot,
    mutationScope: ['client/**'],
  });
  const done = await approveObjective({ changeRequestId: submitted.changeRequest.id, via: 'PERSON', userId: adminId });
  expect(done.ok).toBe(true);
  await getDb().run('UPDATE factory_change_requests SET repository = ? WHERE id = ?', [REMOTE, done.changeRequest.id]);
  return { ...done.changeRequest, repository: REMOTE };
}

/**
 * A hosted campaign at step 5: its one unit integrated at HEAD, a PASS review of
 * HEAD with the given independence and no findings, its delivery bin made by the
 * loop itself and its pull request recorded — and not yet COMPLETE.
 */
async function deliveredCampaign(independence: FactoryIndependenceTier): Promise<string> {
  const changeRequest = await approved();
  const { campaign } = await ensureCampaign({
    changeRequestId: changeRequest.id,
    projectId: fixture.project.id,
    baseSha: changeRequest.baseSha,
    laneTarget: 1,
    laneTargetReason: 'initial',
    executionMode: 'REMOTE',
  });
  await ensureUnit({
    campaignId: campaign.id,
    unitKey: 'greeting',
    kind: 'IMPLEMENTATION',
    role: 'IMPLEMENTER',
    title: 'Greeting line',
    objective: 'Show the greeting.',
    acceptance: ['the Build page shows the greeting'],
    ownedPaths: ['client/**'],
    requiredContext: [],
    verification: [],
    expectedArtifact: 'a commit',
    state: 'INTEGRATED',
  });
  await patchCampaign(campaign.id, { state: 'REVIEWING', integrationSha: HEAD });
  await recordReview({
    campaignId: campaign.id,
    round: 1,
    scope: 'CAMPAIGN',
    unitId: null,
    reviewerSessionId: 's-review',
    reviewedSha: HEAD,
    verdict: 'PASS',
    summary: 'read it against the contract',
    independence,
    findings: [],
  });

  // Step 4 makes the delivery bin; the worker that takes it records the request.
  const assembling = await tickRemoteCampaign(campaign.id);
  expect(assembling.created.some((one) => one.startsWith('deliver:'))).toBe(true);
  expect((await getCampaign(campaign.id))?.state).toBe('ASSEMBLING');
  await patchCampaign(campaign.id, { prUrl: `${REMOTE}/pull/77`, prRef: '#77' });
  return campaign.id;
}

describe('the hosted tick asks the referee before COMPLETE (§128, release 03)', () => {
  it('holds the campaign out of COMPLETE, unblocked, when the referee cannot answer', async () => {
    const id = await deliveredCampaign('SESSION_SEPARATED');
    seams.refereeFails = true;

    const report = await tickRemoteCampaign(id);

    const after = await getCampaign(id);
    expect(after?.state).not.toBe('COMPLETE');
    expect(after?.state).not.toBe('BLOCKED');
    expect(after?.finishedAt ?? null).toBeNull();
    expect(report.state).not.toBe('COMPLETE');
    expect(report.notes.join(' ')).toMatch(/referee could not answer/);
  });

  it('blocks the campaign as a contradictory contract when the referee REJECTS it', async () => {
    // No semantic judgment (independence UNKNOWN): the real referee REJECTS.
    const id = await deliveredCampaign('UNKNOWN');

    const report = await tickRemoteCampaign(id);

    const after = await getCampaign(id);
    expect(after?.state).toBe('BLOCKED');
    expect(after?.blockerKind).toBe('CONTRADICTORY_CONTRACT');
    expect(after?.stageDetail).toBe(REFEREE_HOLD_STAGE);
    expect(after?.blockerDetail).toMatch(/REJECTED this campaign: SEMANTIC_AUDIT_MISSING/);
    expect(after?.finishedAt ?? null).toBeNull();
    expect(report.state).toBe('BLOCKED');
    expect(report.stage).toBe(REFEREE_HOLD_STAGE);
    expect(report.notes.join(' ')).toMatch(/REJECTED this campaign/);

    // Held on the next pass too: the stored REJECTED verdict is reused, not re-asked into COMPLETE.
    const again = await tickRemoteCampaign(id);
    expect(again.state).toBe('BLOCKED');
    expect((await getCampaign(id))?.state).toBe('BLOCKED');
  });

  it('completes the campaign when the referee ACCEPTS it (control)', async () => {
    const id = await deliveredCampaign('SESSION_SEPARATED');

    const report = await tickRemoteCampaign(id);

    const after = await getCampaign(id);
    expect(after?.state).toBe('COMPLETE');
    expect(after?.finishedAt).not.toBeNull();
    expect(report.state).toBe('COMPLETE');
  });
});
