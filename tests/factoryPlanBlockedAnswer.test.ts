/**
 * A planner that cannot plan has an answer, and it costs one attempt.
 *
 * The recorded failure class (ORIGINATED:FAILURE_PATTERN:factory-plan:the-bin-
 * used-all-n-attempts-without-sati): 10 of 24 plan bins in seven days spent every
 * attempt on "No plan was submitted under unit key `plan`, or it was not valid
 * JSON". Every other Factory stage can report BLOCKED; the plan stage could not, so
 * a session that found the objective unplannable could only hand the bin back for
 * the next one to find the same thing.
 *
 * These drive the real lease, submission and completion path.
 */
import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { freshProject, teardown, type TestProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { createUser, createWorker } from '../server/repos/identity.ts';
import {
  approveChangeRequest,
  ensureCampaign,
  ensureChangeRequest,
  getCampaign,
  listUnits,
  recordAmendment,
  setProjectRepository,
} from '../server/repos/factory.ts';
import { assignNextBin, getBin, type BinProof } from '../server/repos/bins.ts';
import { describeBin, reconcileBins, release, reopenParkedBin, requestCompletion, submitUnit } from '../server/services/bins/service.ts';
import { manifestForHolder } from '../server/services/bins/contracts.ts';
import { createPlanBin } from '../server/services/factory/remote.ts';
import { validatePlan } from '../server/services/factory/planner.ts';
import { tickRemoteCampaign } from '../server/services/factory/remoteLoop.ts';
import { reconcileBlockedScopes } from '../server/services/factory/program/unblock.ts';
import type { FactoryChangeRequest } from '../server/domain/factory.ts';

const BASE = 'a'.repeat(40);
const REASON = 'The approved scope holds only tests/**, and the behaviour lives in server/services/x.ts.';
const NEEDS = 'Add server/services/x.ts to the approved mutation scope.';
const BLOCKED = { units: [], blocked: { reason: REASON, needs: NEEDS } };
const UNIT = {
  key: 'form-contract',
  kind: 'TEST',
  title: 'Assert the form contract',
  objective: 'Assert the quote form posts over https to an absolute endpoint.',
  acceptance: ['the suite fails when the endpoint is relative'],
  ownedPaths: ['test/form.test.js'],
  requiredContext: [],
  verification: ['npm test'],
  expectedArtifact: 'a test file',
  risk: 'LOW',
  criticalPath: true,
  dependsOn: [],
  serves: ['A01'],
};

let fixture: TestProject;
let workerId = '';
let binId = '';
let campaignId = '';
let request: FactoryChangeRequest;

beforeEach(async () => {
  fixture = await freshProject();
  const approver = await createUser({
    email: 'approver@example.test',
    displayName: 'An approver',
    password: 'a-long-enough-password',
    isBrainAdmin: true,
    createdByType: 'SYSTEM',
    createdById: 't',
  });
  workerId = (await createWorker({ name: 'planner', createdByType: 'SYSTEM', createdById: 't' })).id;
  const { changeRequest } = await ensureChangeRequest({
    projectId: fixture.project.id,
    submissionKey: 'plan-blocked',
    objective: 'Guard the quote form against silent breakage.',
    expectedOutcome: 'npm test fails when the form contract breaks.',
    nonGoals: [],
    acceptanceConditions: [
      { id: 'A01', statement: 'the suite asserts the form', verification: 'npm test', mandatory: true },
    ],
    repository: 'https://github.com/Peyday007/oakwood-junk-removal',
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
  request = changeRequest;
  await approveChangeRequest({ changeRequestId: request.id, via: 'PERSON', userId: approver.id, authorityId: null });
  const { campaign } = await ensureCampaign({
    changeRequestId: request.id,
    projectId: fixture.project.id,
    baseSha: BASE,
    laneTarget: 2,
    laneTargetReason: 'test',
    executionMode: 'REMOTE',
  });
  campaignId = campaign.id;
  binId = (await createPlanBin(campaign, request)).id;
});

afterEach(async () => {
  await teardown();
});

async function take(): Promise<BinProof> {
  const assigned = await assignNextBin({ workerId, projectIds: [fixture.project.id] });
  expect(assigned?.bin.id).toBe(binId);
  return { binId, workerId, leaseId: assigned!.leaseId, leaseGeneration: assigned!.leaseGeneration };
}

async function answer(proof: BinProof, value: unknown) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  expect(await submitUnit({ workerId, proof, unitKey: 'plan', value: text })).toMatchObject({ held: true, stored: true });
  return requestCompletion({ workerId, proof });
}

describe('the recorded failure: a planner that cannot plan', () => {
  it('spends every attempt when each session can only hand the bin back', async () => {
    const { maxAttempts } = (await getBin(binId))!;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const proof = await take();
      expect((await requestCompletion({ workerId, proof })).verdict?.disposition).toBe('RETRY');
      expect(await release(proof, REASON)).toBe('OK');
    }
    await reconcileBins();
    const bin = (await getBin(binId))!;
    expect(bin.state).toBe('NEEDS_HUMAN');
    expect(bin.attemptCount).toBe(maxAttempts);
    expect(bin.terminalReason).toMatch(/used all \d+ attempts .*No plan was submitted under unit key `plan`/);
  });

  it('becomes one named decision on the first attempt when the planner answers BLOCKED', async () => {
    const outcome = await answer(await take(), BLOCKED);
    expect(outcome).toMatchObject({ terminal: true, state: 'NEEDS_HUMAN' });
    expect(outcome.verdict).toMatchObject({ satisfied: false, disposition: 'HUMAN' });

    const bin = (await getBin(binId))!;
    expect(bin.state).toBe('NEEDS_HUMAN');
    expect(bin.attemptCount).toBe(1);
    expect(bin.terminalReason).toContain(REASON);
    expect(bin.terminalReason).toContain(NEEDS);
    expect(await listUnits(campaignId)).toHaveLength(0);
  });
});

describe('a blocker nobody has answered stays parked through Brain’s own passes', () => {
  /** What production runs between two assignments: the campaign tick, the hourly unblock, the reconcile. */
  async function brainPasses() {
    await tickRemoteCampaign(campaignId);
    expect(await getCampaign(campaignId)).toMatchObject({ state: 'BLOCKED', blockerKind: 'UNIT_EXHAUSTED_ATTEMPTS' });
    const steps = await reconcileBlockedScopes(Date.now(), true);
    await reconcileBins();
    return steps;
  }

  it('keeps the bin, its one attempt and its reason, however often the passes run', async () => {
    await answer(await take(), BLOCKED);
    // Alone first: the reconcile needs no help from the unblock pass to reopen it.
    await reconcileBins();
    expect((await getBin(binId))!.state).toBe('NEEDS_HUMAN');

    for (let pass = 0; pass < 7; pass += 1) {
      const steps = await brainPasses();
      expect(steps.map((step) => step.action)).not.toContain('REOPEN');
      const bin = (await getBin(binId))!;
      expect(bin).toMatchObject({ state: 'NEEDS_HUMAN', attemptCount: 1 });
      expect(bin.terminalReason).toContain(REASON);
      expect(bin.terminalReason).toContain(NEEDS);
    }
    expect(await assignNextBin({ workerId, projectIds: [fixture.project.id] })).toBeNull();
  });

  it('refuses the approved-program unblock, which gives its own reason', async () => {
    await answer(await take(), BLOCKED);
    const refused = await reopenParkedBin({
      binId,
      operator: 'operator:the-approver',
      reason: 'Program approver reopened a bin parked for scope or capacity, not for the work.',
    });
    expect(refused).toMatchObject({ ok: false, refusal: 'WRONG_STATE' });
    expect(refused.ok ? '' : refused.reason).toContain(NEEDS);
  });

  it('is handed out again once the contract has been amended, and parks again if that was not the answer', async () => {
    await answer(await take(), BLOCKED);
    await recordAmendment({
      changeRequestId: request.id,
      campaignId,
      field: 'mutation_scope',
      oldValue: '["**"]',
      newValue: '["**"]',
      reason: 'the scope was widened',
      actorType: 'PERSON',
      actorId: null,
      affectedWork: [],
      requiresReverification: false,
    });
    await brainPasses();
    expect((await getBin(binId))!.state).toBe('READY');

    const again = { units: [], blocked: { reason: `${REASON} Still true after the amendment.`, needs: NEEDS } };
    await answer(await take(), again);
    await brainPasses();
    expect(await getBin(binId)).toMatchObject({ state: 'NEEDS_HUMAN', attemptCount: 2 });
  });

  it('is asked again only when the hourly pass itself widened the scope, not on every pass after', async () => {
    const repository = 'https://github.com/Peyday007/V5';
    await setProjectRepository({
      projectId: fixture.project.id,
      grantId: 'brain',
      repositoryId: 'peyday007/v5',
      scopeKind: 'WHOLE_REPOSITORY',
      pathScope: ['**'],
      reason: 'the campaign may widen its own scope',
      setBy: 'test',
    });
    await getDb().run('UPDATE factory_change_requests SET repository = ?, mutation_scope = ? WHERE id = ?', [
      repository,
      JSON.stringify(['server/services/quotes/form.ts']),
      request.id,
    ]);
    await answer(await take(), BLOCKED);

    // The pass that widens the contract is an answer the planner has not seen.
    expect(await brainPasses()).toMatchObject([{ action: 'SCOPE' }, { action: 'REOPEN' }]);
    expect((await getBin(binId))!.state).toBe('READY');

    // Said again against the widened contract, it is a person's, and it stays one.
    const again = { units: [], blocked: { reason: `${REASON} Still true of the widened scope.`, needs: NEEDS } };
    await answer(await take(), again);
    for (let pass = 0; pass < 7; pass += 1) {
      const steps = await brainPasses();
      expect(steps.map((step) => step.action)).not.toContain('REOPEN');
      expect(await getBin(binId)).toMatchObject({ state: 'NEEDS_HUMAN', attemptCount: 2 });
    }
  });

  it('still reopens a parked plan bin whose planner reported no blocker', async () => {
    const { maxAttempts } = (await getBin(binId))!;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) await release(await take(), REASON);
    await reconcileBins();
    expect((await getBin(binId))!.state).toBe('NEEDS_HUMAN');
    const steps = await brainPasses();
    expect(steps.map((step) => step.action)).toContain('REOPEN');
    expect((await getBin(binId))!.state).toBe('READY');
  });
});

describe('a blocked answer is held to a standard and never satisfies the contract', () => {
  it.each([
    ['needs', { units: [], blocked: { reason: REASON } }],
    ['needs', { units: [], blocked: { reason: REASON, needs: 'scope' } }],
    ['reason', { units: [], blocked: { reason: '   ', needs: NEEDS } }],
    ['reason', { blocked: 'no' }],
  ])('refuses one with no usable %s, and leaves the worker holding the bin', async (field, value) => {
    const outcome = await answer(await take(), value);
    expect(outcome).toMatchObject({ terminal: false, verdict: { satisfied: false, disposition: 'RETRY' } });
    expect(outcome.verdict!.reasons.join(' ')).toContain(`\`${field}\``);
    expect((await getBin(binId))!.state).toBe('LEASED');
  });

  it('keeps both halves of a very long blocker in the stored reason', async () => {
    await answer(await take(), {
      units: [],
      blocked: { reason: `${REASON} ${'r'.repeat(9_000)}`, needs: `${NEEDS} ${'n'.repeat(9_000)}` },
    });
    const { terminalReason } = (await getBin(binId))!;
    expect(terminalReason).toContain(REASON);
    expect(terminalReason).toContain(NEEDS);
  });

  it('judges a proposal carrying units as a plan, whatever it also says', async () => {
    const outcome = await answer(await take(), { units: [UNIT], blocked: BLOCKED.blocked });
    expect(outcome).toMatchObject({ terminal: true, state: 'COMPLETE' });
  });
});

describe('a blocker that has been answered does not park the bin again', () => {
  it('is quoted to the next holder, whose plan then satisfies the contract', async () => {
    await answer(await take(), BLOCKED);
    const reopened = await reopenParkedBin({ binId, operator: 'test', reason: 'the scope was widened' });
    expect(reopened.ok).toBe(true);

    const proof = await take();
    const early = await requestCompletion({ workerId, proof });
    expect(early).toMatchObject({ terminal: false, verdict: { satisfied: false, disposition: 'RETRY' } });
    expect(early.verdict!.reasons.join(' ')).toContain(REASON);

    expect(await answer(proof, { units: [UNIT] })).toMatchObject({ terminal: true, state: 'COMPLETE' });
  });
});

describe('the other refusals say which fault it was', () => {
  it('tells an absent plan from an unparseable one, and states the blocked shape in both', async () => {
    const proof = await take();
    const absent = (await requestCompletion({ workerId, proof })).verdict!.reasons.join(' ');
    const garbled = (await answer(proof, '{"units": [ {"key": "cut-o')).verdict!.reasons.join(' ');

    expect(absent).toContain('No plan was submitted');
    expect(absent).not.toContain('not valid JSON');
    expect(garbled).toContain('not valid JSON (');
    expect(garbled).not.toContain('No plan was submitted');
    for (const reason of [absent, garbled]) expect(reason).toContain('{"units":[],"blocked":{"reason":');
  });

  it('still refuses an ordinary bad plan with exactly what validatePlan says', async () => {
    const proof = await take();
    for (const bad of [{ units: [] }, { units: [{ ...UNIT, verification: ['npm run invented'] }] }, [1]]) {
      const { verdict } = await answer(proof, bad);
      const expected = validatePlan(bad, request);
      expect(expected.errors.length).toBeGreaterThan(0);
      expect(verdict!.disposition).toBe('RETRY');
      expect(verdict!.reasons.slice(0, expected.errors.length)).toEqual(expected.errors);
    }
  });
});

describe('the manifest says a blocked answer exists before anything is refused', () => {
  it('states a shape the contract accepts, beside the ordinary plan shape', async () => {
    const proof = await take();
    const said = (await describeBin(binId))!.manifest.units.find((unit) => unit.key === 'plan')!.establishes;
    expect(said).toContain('{"units":[{"key"');
    const shape = JSON.parse(/\{"units":\[\],"blocked":\{[^}]*\}\}/.exec(said)![0]);
    // The shape as shown, with its two texts filled in, is read as a blocker.
    expect(Object.keys(shape.blocked)).toEqual(['reason', 'needs']);
    Object.assign(shape.blocked, { reason: REASON, needs: NEEDS });
    expect(await answer(proof, shape)).toMatchObject({ terminal: true, state: 'NEEDS_HUMAN' });
    expect((await getBin(binId))!.terminalReason).toContain(NEEDS);
  });

  it('leaves every other contract’s manifest exactly as it was written', async () => {
    const { manifest } = (await getBin(binId))!;
    expect(manifestForHolder({ completionContract: 'FACTORY_UNITS_V1', manifest })).toBe(manifest);
  });
});
