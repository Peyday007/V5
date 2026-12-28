/**
 * FACTORY_PLAN_V1 reads what a worker actually submitted.
 *
 * The recorded failure class (ORIGINATED:FAILURE_PATTERN:factory-plan:the-bin-
 * used-all-n-attempts-without-sati): five plan bins in seven days spent every
 * attempt on "No plan was submitted under unit key `plan`, or it was not valid
 * JSON" and went NEEDS_HUMAN. One sentence covered two different failures, and
 * a plan a model habitually wraps — a code fence, a JSON string, a sentence in
 * front — was refused as if it were absent, on every attempt.
 *
 * These tests drive the real contract against a real plan bin. The wrappings
 * are unwrapped and the plan is still judged by `validatePlan`, so an invalid
 * plan is refused for its own errors exactly as before.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { freshProject, teardown, type TestProject } from './helpers.ts';
import { createUser, createWorker } from '../server/repos/identity.ts';
import { approveChangeRequest, ensureCampaign, ensureChangeRequest, listUnits } from '../server/repos/factory.ts';
import { assignNextBin, finishBin, listBins, putBinUnitResult } from '../server/repos/bins.ts';
import { listFactoryEvents } from '../server/repos/factoryFleet.ts';
import { evaluateContract, readSubmittedPlan } from '../server/services/bins/contracts.ts';
import { tickRemoteCampaign } from '../server/services/factory/remoteLoop.ts';

const REMOTE = 'https://github.com/Peyday007/oakwood-junk-removal';
const BASE = 'a'.repeat(40);

let fixture: TestProject;
let realFetch: typeof globalThis.fetch;
let workerId = '';
let campaignId = '';

/** A forge that knows the repository and nothing else, which is all a plan tick reads. */
function stubForge(): void {
  globalThis.fetch = (async (input: unknown): Promise<Response> => {
    const url = String(input);
    const json = (body: unknown, status = 200): Response =>
      new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (/\/repos\/[^/]+\/[^/]+$/.test(url)) return json({ default_branch: 'main' });
    return json({ message: 'Not Found' }, 404);
  }) as typeof globalThis.fetch;
}

const VALID_PLAN = {
  units: [
    {
      key: 'form-contract',
      kind: 'TEST',
      title: 'Assert the form contract',
      objective: 'Assert the quote form posts over https to an absolute endpoint.',
      acceptance: ['the suite fails when the endpoint is relative'],
      ownedPaths: ['test/form.test.js'],
      requiredContext: [],
      verification: ['npm test'],
      expectedArtifact: 'a test',
      risk: 'LOW',
      criticalPath: true,
      dependsOn: [],
      serves: ['A01'],
    },
  ],
};

beforeEach(async () => {
  fixture = await freshProject();
  realFetch = globalThis.fetch;
  process.env['BRAIN_FORGE_API_BASE'] = 'https://forge.test';
  stubForge();
  const approverId = (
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
    submissionKey: 'plan-parse',
    objective: 'Guard the quote form against silent breakage.',
    expectedOutcome: 'npm test fails when the form contract breaks.',
    nonGoals: [],
    acceptanceConditions: [
      { id: 'A01', statement: 'the suite asserts the form', verification: 'npm test', mandatory: true },
    ],
    repository: REMOTE,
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
    laneTarget: 2,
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

/** Take the campaign's plan bin, optionally store `value` under `plan`, and judge it. */
async function judgePlan(value: string | null) {
  await tickRemoteCampaign(campaignId);
  const assigned = await assignNextBin({ workerId, projectIds: [fixture.project.id] });
  expect(assigned?.bin.kind).toBe('FACTORY_PLAN');
  if (value !== null) {
    await putBinUnitResult({
      binId: assigned!.bin.id,
      unitKey: 'plan',
      value,
      contentHash: `h-${Math.random()}`,
      leaseId: assigned!.leaseId,
      leaseGeneration: assigned!.leaseGeneration,
    });
  }
  const bin = (await listBins({ projectId: fixture.project.id })).find((b) => b.id === assigned!.bin.id)!;
  return evaluateContract(bin);
}

describe('FACTORY_PLAN_V1 reads a plan the way a worker wrote it', () => {
  const plain = JSON.stringify(VALID_PLAN);
  const wrapped: Record<string, string> = {
    'a ```json fence': '```json\n' + JSON.stringify(VALID_PLAN, null, 2) + '\n```',
    'a double-encoded JSON string': JSON.stringify(plain),
    'a line of prose in front': 'Here is the plan:\n' + plain,
  };

  it('satisfies a plain valid plan, as before', async () => {
    const verdict = await judgePlan(plain);
    expect(verdict.reasons).toEqual([]);
    expect(verdict.satisfied).toBe(true);
  });

  for (const [label, value] of Object.entries(wrapped)) {
    it(`satisfies a valid plan wrapped in ${label} (was refused as "No plan was submitted")`, async () => {
      const verdict = await judgePlan(value);
      expect(verdict.reasons).toEqual([]);
      expect(verdict.satisfied).toBe(true);
    });
  }

  it('says no plan was submitted, and how to submit one, when there is no row', async () => {
    const verdict = await judgePlan(null);
    expect(verdict.satisfied).toBe(false);
    expect(verdict.disposition).toBe('RETRY');
    expect(verdict.reasons.join(' ')).toContain('No plan was submitted under unit key `plan`');
    expect(verdict.reasons.join(' ')).toContain('brain_bin_submit_unit');
    expect(verdict.reasons.join(' ')).not.toContain('not valid JSON');
    expect(verdict.observed['planSubmitted']).toBe(false);
  });

  it('quotes the parse error, distinctly, when the row is not JSON', async () => {
    const verdict = await judgePlan('{"units": [ { "key": "cut-off-mid-obj');
    expect(verdict.satisfied).toBe(false);
    expect(verdict.disposition).toBe('RETRY');
    const reasons = verdict.reasons.join(' ');
    expect(reasons).toContain('is not valid JSON (');
    expect(reasons).toContain('no code fence');
    expect(reasons).not.toContain('No plan was submitted');
    expect(verdict.observed['planSubmitted']).toBe(true);
    expect(typeof verdict.observed['parseError']).toBe('string');
  });

  it('still refuses an invalid plan for validatePlan’s own errors, even when it was wrapped', async () => {
    const invalid = {
      units: [{ ...VALID_PLAN.units[0]!, verification: ['npm run something-invented'] }],
    };
    const verdict = await judgePlan('```json\n' + JSON.stringify(invalid) + '\n```');
    expect(verdict.satisfied).toBe(false);
    expect(verdict.reasons.join(' ')).toContain('is not one of the repository');
  });
});

/**
 * The recorded failure is not "the contract said no" — it is "the campaign never
 * got its units". A satisfied verdict is half of that journey: the bin completes,
 * and the next tick reads the same row again to install the plan. If that second
 * reader is stricter than the contract, a wrapped plan satisfies the bin and then
 * installs nothing. So each wrapping is carried to the end: contract, completion,
 * tick, and the units and PLAN_INSTALLED row the campaign actually needs.
 */
describe('a wrapped plan that satisfies the contract is installed by the next tick', () => {
  const plain = JSON.stringify(VALID_PLAN);
  const cases: Record<string, string> = {
    'a plain object': plain,
    'a ```json fence': '```json\n' + JSON.stringify(VALID_PLAN, null, 2) + '\n```',
    'a double-encoded JSON string': JSON.stringify(plain),
    'a line of prose in front': 'Here is the plan:\n' + plain,
  };

  for (const [label, value] of Object.entries(cases)) {
    it(`installs the units of a plan submitted as ${label}`, async () => {
      await tickRemoteCampaign(campaignId);
      const assigned = await assignNextBin({ workerId, projectIds: [fixture.project.id] });
      expect(assigned?.bin.kind).toBe('FACTORY_PLAN');
      const proof = {
        binId: assigned!.bin.id,
        leaseId: assigned!.leaseId,
        leaseGeneration: assigned!.leaseGeneration,
        workerId,
      };
      await putBinUnitResult({
        binId: proof.binId,
        unitKey: 'plan',
        value,
        contentHash: `h-${Math.random()}`,
        leaseId: proof.leaseId,
        leaseGeneration: proof.leaseGeneration,
      });
      const bin = (await listBins({ projectId: fixture.project.id })).find((b) => b.id === proof.binId)!;
      const verdict = await evaluateContract(bin);
      expect(verdict.reasons).toEqual([]);
      expect(verdict.satisfied).toBe(true);
      expect(await finishBin(proof, { state: 'COMPLETE', reason: 'planned' })).toBe('OK');

      await tickRemoteCampaign(campaignId);
      expect((await listUnits(campaignId)).map((unit) => unit.unitKey)).toEqual(['form-contract']);
      expect(await listFactoryEvents(campaignId, { kinds: ['PLAN_INSTALLED'] })).toHaveLength(1);
    });
  }
});

describe('readSubmittedPlan', () => {
  it('returns a plain object untouched and refuses arrays, scalars and empties', () => {
    expect(readSubmittedPlan('{"units":[]}')).toEqual({ ok: true, value: { units: [] } });
    expect(readSubmittedPlan('[1,2]').ok).toBe(false);
    expect(readSubmittedPlan('42').ok).toBe(false);
    expect(readSubmittedPlan('   ').ok).toBe(false);
  });
});

describe('FACTORY_PLAN_V1 source layout', () => {
  it('keeps each docblock directly above the function it documents', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(new URL('../server/services/bins/contracts.ts', import.meta.url), 'utf8');
    // The evaluator's own docblock must be immediately followed by the evaluator,
    // not by another function's docblock.
    expect(source).toMatch(
      /contract has vanished is a decision for a person\.\n \*\/\nasync function evaluateFactoryPlan\(/,
    );
    expect(source).toMatch(
      /worker is told what is wrong with what it sent\.\n \*\/\nexport function readSubmittedPlan\(/,
    );
    expect(source).not.toMatch(/\*\/\n\/\*\*\n \* Read a submitted plan/);
  });
});
