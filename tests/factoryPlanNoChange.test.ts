/**
 * A Factory plan stage that concludes "nothing should change" ends, instead of
 * being fired until its attempts run out.
 *
 * Production, 2026-11 to 2026-12-03 (engineering survey ENGINEERING-PARKED): fourteen
 * FACTORY_PLAN bins sat NEEDS_HUMAN at 12/12 attempts, every one a BRAIN IMPROVEMENT
 * campaign — e.g. bin_5266b0989b5040489a03 "Outstanding: The plan has no units." and
 * bin_77e578371c394167b985 "No plan was submitted under unit key `plan`" with 0
 * completion refusals. Two causes, both pinned here:
 *
 *   1. The improvement loop's objective says "this is an investigation first … If you
 *      cannot reproduce it, say so … and change nothing", and FACTORY_PLAN_V1 refused
 *      every plan without units (RETRY), so an honest planner had no satisfiable answer.
 *   2. The hourly scope reconciliation treated the parked plan bin's campaign
 *      (BLOCKED UNIT_EXHAUSTED_ATTEMPTS) as a scope problem and regranted +2 and
 *      reopened it every pass up to the ceiling of 12 — while changing nothing.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { freshProject, teardown, type TestProject } from './helpers.ts';
import { createUser, createWorker } from '../server/repos/identity.ts';
import {
  approveChangeRequest,
  ensureCampaign,
  ensureChangeRequest,
  getCampaign,
  listUnits,
  patchCampaign,
} from '../server/repos/factory.ts';
import { assignNextBin, finishBin, getBin, listBins, putBinUnitResult } from '../server/repos/bins.ts';
import { getDb } from '../server/db/database.ts';
import { tickRemoteCampaign } from '../server/services/factory/remoteLoop.ts';
import { evaluateContract } from '../server/services/bins/contracts.ts';
import { reconcileBlockedScopes } from '../server/services/factory/program/unblock.ts';

const OAKWOOD = 'https://github.com/Peyday007/oakwood-junk-removal';
const BASE = 'a'.repeat(40);
const FINDING =
  'Read server/services/x.ts:40-88 at the pinned commit and ran tests/x.test.ts: the recorded failure ' +
  'does not reproduce, because the guard at line 61 already refuses that input.';

let fixture: TestProject;
let realFetch: typeof globalThis.fetch;
let approverId = '';
let campaignId = '';
let workerId = '';

beforeEach(async () => {
  fixture = await freshProject();
  realFetch = globalThis.fetch;
  process.env['BRAIN_FORGE_API_BASE'] = 'https://forge.test';
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (/\/repos\/[^/]+\/[^/]+$/.test(url)) return json({ default_branch: 'main' });
    return json({ message: 'Not Found' }, 404);
  }) as typeof globalThis.fetch;
  approverId = (
    await createUser({
      email: `approver-${Math.random().toString(36).slice(2)}@example.test`,
      displayName: 'An approver',
      password: 'a-long-enough-password',
      isBrainAdmin: true,
      createdByType: 'SYSTEM',
      createdById: 't',
    })
  ).id;
  workerId = (await createWorker({ name: 'planner', createdByType: 'SYSTEM', createdById: 't' })).id;
  const { changeRequest } = await ensureChangeRequest({
    projectId: fixture.project.id,
    submissionKey: 'no-change',
    objective:
      'BRAIN IMPROVEMENT (OPERATOR:RECURRING_OPERATIONAL_FAILURE:x, attempt 1). No cause is established: this ' +
      'is an investigation first. If you cannot reproduce it, say so and change nothing.',
    expectedOutcome: 'The failure class stops recurring.',
    nonGoals: [],
    acceptanceConditions: [
      { id: 'A01', statement: 'a test reproduces the failure class', verification: 'npm test', mandatory: true },
    ],
    repository: OAKWOOD,
    repositoryRoot: '',
    baseBranch: 'main',
    baseSha: BASE,
    environment: 'LOCAL',
    riskClass: 'LOW',
    mutationScope: ['**'],
    deploymentPolicy: 'NONE',
    rollbackRequirement: 'decline',
    verificationCommands: ['npm test'],
  });
  await approveChangeRequest({ changeRequestId: changeRequest.id, via: 'PERSON', userId: approverId, authorityId: null });
  const { campaign } = await ensureCampaign({
    changeRequestId: changeRequest.id,
    projectId: fixture.project.id,
    baseSha: BASE,
    laneTarget: 1,
    laneTargetReason: 'test',
    executionMode: 'REMOTE',
  });
  campaignId = campaign.id;
});

afterEach(async () => {
  globalThis.fetch = realFetch;
  delete process.env['BRAIN_FORGE_API_BASE'];
  await teardown();
});

async function planBins() {
  return (await listBins({ projectId: fixture.project.id })).filter((bin) => bin.kind === 'FACTORY_PLAN');
}

describe('a plan that finds nothing should change', () => {
  it('is told how to say so, is accepted when it does, and ends the campaign with its finding', async () => {
    await tickRemoteCampaign(campaignId);
    const assigned = await assignNextBin({ workerId, projectIds: [fixture.project.id] });
    expect(assigned?.bin.kind).toBe('FACTORY_PLAN');
    // The manifest says the honest answer exists, before the worker has to guess.
    expect(JSON.stringify(assigned!.bin.manifest)).toContain('noChange');

    const put = (value: unknown, hash: string) =>
      putBinUnitResult({
        binId: assigned!.bin.id,
        unitKey: 'plan',
        value: JSON.stringify(value),
        contentHash: hash,
        leaseId: assigned!.leaseId,
        leaseGeneration: assigned!.leaseGeneration,
        submittedBy: workerId,
      });

    // A bare empty plan is still refused — and the refusal names the way out.
    await put({ units: [] }, 'h-empty');
    const empty = await evaluateContract((await getBin(assigned!.bin.id))!);
    expect(empty.satisfied).toBe(false);
    expect(empty.reasons.join(' ')).toContain('"noChange"');

    // A shrug is not a finding.
    await put({ units: [], noChange: { finding: 'nothing to do' } }, 'h-shrug');
    expect((await evaluateContract((await getBin(assigned!.bin.id))!)).satisfied).toBe(false);

    // Units and "nothing to do" at once is not a no-change answer either.
    await put({ units: [{ key: 'x' }], noChange: { finding: FINDING } }, 'h-both');
    expect((await evaluateContract((await getBin(assigned!.bin.id))!)).satisfied).toBe(false);

    // The finding, stated.
    await put({ units: [], noChange: { finding: FINDING } }, 'h-finding');
    const verdict = await evaluateContract((await getBin(assigned!.bin.id))!);
    expect(verdict.satisfied).toBe(true);
    expect(verdict.observed['noChange']).toBe(FINDING);

    const proof = { binId: assigned!.bin.id, leaseId: assigned!.leaseId, leaseGeneration: assigned!.leaseGeneration, workerId };
    expect(await finishBin(proof, { state: 'COMPLETE', reason: 'no change warranted' })).toBe('OK');

    const report = await tickRemoteCampaign(campaignId);
    expect(report.ingested).toContain(`plan:${assigned!.bin.id}`);
    const after = (await getCampaign(campaignId))!;
    expect(after.state).toBe('CANCELLED');
    expect(after.stageDetail).toContain('no change warranted');
    expect(after.stageDetail).toContain('does not reproduce');
    expect(await listUnits(campaignId)).toEqual([]);

    // Nothing is fired again for it.
    await tickRemoteCampaign(campaignId);
    expect(await planBins()).toHaveLength(1);
  });
});

describe('scope reconciliation leaves a parked plan bin it changed nothing for', () => {
  it('does not regrant or reopen it when no scope was widened and no unit regranted', async () => {
    await tickRemoteCampaign(campaignId);
    const [plan] = await planBins();
    expect(plan).toBeTruthy();
    // As production had it: the plan bin spent its attempts and parked; the stage blocked the campaign.
    await getDb().run(
      "UPDATE bins SET state = 'NEEDS_HUMAN', attempt_count = max_attempts, terminal_reason = ? WHERE id = ?",
      ['The bin used all 2 attempts without satisfying FACTORY_PLAN_V1 v1. Outstanding: The plan has no units.', plan!.id],
    );
    await patchCampaign(campaignId, {
      state: 'BLOCKED',
      blockerKind: 'UNIT_EXHAUSTED_ATTEMPTS',
      blockerDetail: `Bin ${plan!.id} (FACTORY_PLAN) is waiting for a person.`,
    });
    const before = (await getBin(plan!.id))!;

    const steps = (await reconcileBlockedScopes(Date.now(), true)).filter((step) => step.campaign === campaignId);

    const after = (await getBin(plan!.id))!;
    expect(after.state).toBe('NEEDS_HUMAN');
    expect(after.maxAttempts).toBe(before.maxAttempts);
    expect(steps.some((step) => step.action === 'REOPEN')).toBe(false);
    expect(steps.find((step) => step.detail.startsWith(plan!.id))?.action).toBe('SKIP');
  });
});
