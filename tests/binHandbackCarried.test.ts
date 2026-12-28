/**
 * Why a worker gave a bin back reaches whoever holds it next.
 *
 * Recorded failure class ORIGINATED:FAILURE_PATTERN:factory-plan:the-bin-used-
 * all-n-attempts-without-sati: 10 of 24 FACTORY_PLAN bins in seven days parked
 * NEEDS_HUMAN with "No plan was submitted under unit key `plan`". Each holder's
 * reason went only to a BIN_RELEASED event nobody is shown, so every session
 * started blind and the parked bin quoted only the contract's generic refusal.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { freshProject, teardown } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { ensureChangeRequest, patchCampaign } from '../server/repos/factory.ts';
import { createUser, createWorker, setWorkerRouting } from '../server/repos/identity.ts';
import { admitQueued, queueObjective } from '../server/services/factory/line.ts';
import { normalizeReason } from '../server/services/selfmodel/originate.ts';
import {
  createBin,
  getBin,
  listBinEvents,
  MAX_CHECKPOINT_BYTES,
  MAX_REASON_CHARS,
  type BinProof,
} from '../server/repos/bins.ts';
import { checkIn, checkpoint, describeBin, nextItemInBin, reconcileBins, release } from '../server/services/bins/service.ts';
import { enqueueWork } from '../server/repos/workQueue.ts';
import type { BinManifest, Principal } from '../server/domain/types.ts';

type Checkpoint = Record<string, unknown> & { handbacks?: { attempt: number; reason: string }[] };

const REPOSITORY = 'https://github.com/example/handback';

let projectId = '';
let workerId = '';
let binId = '';

beforeEach(async () => {
  projectId = (await freshProject()).project.id;
  workerId = (await createWorker({ name: 'handback-surface', createdByType: 'SYSTEM', createdById: 'test' })).id;
  await setWorkerRouting({
    workerId,
    families: ['FACTORY'],
    repositories: ['example/handback'],
    capabilities: [],
    reason: 'a factory surface',
    setBy: 'test',
  });
  const admin = await createUser({
    email: `handback-${Math.random().toString(36).slice(2, 10)}@test.local`,
    displayName: 'The approver',
    password: 'a-long-enough-password',
    isBrainAdmin: true,
  });
  const { changeRequest } = await ensureChangeRequest({
    projectId,
    submissionKey: `handback-${Math.random().toString(36).slice(2)}`,
    objective: 'Objective',
    expectedOutcome: 'Outcome',
    nonGoals: [],
    acceptanceConditions: [{ id: 'A01', statement: 'it holds', verification: 'npm test', mandatory: true }],
    repository: 'not-a-forge-remote',
    baseBranch: 'production',
    baseSha: 'a'.repeat(40),
    environment: 'LOCAL',
    riskClass: 'LOW',
    mutationScope: ['server/handback/**'],
    deploymentPolicy: 'NONE',
    rollbackRequirement: 'discard the branch',
    verificationCommands: [],
  });
  await queueObjective({ changeRequestId: changeRequest.id, userId: admin.id, priority: 1 });
  const campaignId = (await admitQueued()).admitted[0]!.campaignId;
  await patchCampaign(campaignId, { state: 'EXECUTING' });
  await getDb().run('DELETE FROM bins WHERE factory_campaign_id = ?', [campaignId]);
  binId = (
    await createBin({
      projectId,
      kind: 'FACTORY_PLAN',
      title: 'plan',
      objective: 'Plan the stage.',
      manifest: {
        objective: 'Plan the stage.',
        why: 'handback test',
        lineage: { projectId, layerId: null, goal: null, orchestrationId: null },
        units: [{ key: 'plan', establishes: 'a plan', input: '{}', transform: 'FACTORY_PLAN', dependsOn: [] }],
        acceptableSources: [],
        excludedSources: [],
        evidence: ['a plan'],
        outputs: ['one plan'],
        authorizedActions: ['plan'],
        prohibitedActions: ['anything else'],
        budgetUnits: null,
        retry: { maxAttempts: 3, backoffSeconds: 60 },
        stoppingConditions: ['a plan'],
        repository: {
          remote: REPOSITORY,
          ref: 'main',
          baseSha: 'a'.repeat(40),
          integrationBranch: 'factory/campaign/x',
          pullRequest: null,
        },
      },
      workloadClass: 'FACTORY_PLAN',
      completionContract: 'FACTORY_PLAN_V1',
      createdByType: 'SYSTEM',
      createdById: 'test',
      ready: true,
      maxAttempts: 3,
      factoryCampaignId: campaignId,
    })
  ).id;
});

afterEach(async () => {
  await teardown();
});

function principal(): Principal {
  return {
    type: 'WORKER',
    id: workerId,
    handle: 'handback-surface',
    displayName: 'Test worker',
    isBrainAdmin: false,
    mustChangePassword: false,
    credentialId: `cred-${workerId}`,
    authMethod: 'WORKER_BEARER',
    memberships: [
      { projectId, role: null, scopes: ['queue:read', 'queue:claim', 'factory:execute'], active: true },
    ] as unknown as Principal['memberships'],
    requestId: 'test-request',
  };
}

async function take(): Promise<{ proof: BinProof; checkpoint: Checkpoint | null; attempt: number; manifest: BinManifest }> {
  const answer = await checkIn({ principal: principal(), workerId, sessionRef: `cse_${Math.random()}` });
  if (!answer.assigned) throw new Error(`nothing was assigned: ${JSON.stringify(answer)}`);
  const one = answer.assignment;
  expect(one.binId).toBe(binId);
  return {
    proof: { binId, workerId, leaseId: one.leaseId, leaseGeneration: one.leaseGeneration },
    checkpoint: one.checkpoint as Checkpoint | null,
    attempt: one.attempt,
    manifest: one.manifest,
  };
}

const stored = async () => (await getBin(binId))!.checkpoint as Checkpoint | null;
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');

describe('a worker’s reason for giving a bin back', () => {
  it('is in the checkpoint the next check-in returns, and costs no extra attempt', async () => {
    const first = await take();
    expect(await release(first.proof, 'the base commit could not be fetched')).toBe('OK');
    const second = await take();
    expect(second.checkpoint?.handbacks).toEqual([{ attempt: 1, reason: 'the base commit could not be fetched' }]);
    expect(second.attempt).toBe(2);
  });

  it('is quoted by the decision the exhausted bin becomes, after the same opening words', async () => {
    const reasons = ["couldn't fetch the base", 'the scope has no file', 'the "contract" is unclear'];
    for (const reason of reasons) expect(await release((await take()).proof, reason)).toBe('OK');
    await reconcileBins(projectId);
    const bin = (await getBin(binId))!;
    expect(bin.state).toBe('NEEDS_HUMAN');
    expect(bin.attemptCount).toBe(3);
    const said = bin.terminalReason!;
    expect(said).toMatch(
      /^The bin used all 3 attempts without satisfying FACTORY_PLAN_V1 v1\. Outstanding: No plan was submitted under unit key `plan`/,
    );
    expect(said).toContain('Worker-reported reasons');
    for (const reason of ['couldn’t fetch the base', 'the scope has no file', 'the ”contract” is unclear']) {
      expect(said).toContain(reason);
    }
    expect(said).toMatch(/close it unfinished\.$/);
    expect(normalizeReason(said)).toBe(normalizeReason(said.split(' Worker-reported')[0]!));
  });

  it('never pushes the exhausted reason past its bound or drops its closing sentence', async () => {
    for (let i = 0; i < 3; i += 1) await release((await take()).proof, `${i} ${'long '.repeat(400)}`);
    await reconcileBins(projectId);
    const said = (await getBin(binId))!.terminalReason!;
    expect(said.length).toBeLessThanOrEqual(MAX_REASON_CHARS);
    expect(said).toContain('attempt 3: “2 long');
    expect(said).toMatch(/close it unfinished\.$/);
  });

  it('keeps the holder’s own checkpoint, and a later checkpoint keeps the handbacks', async () => {
    const first = await take();
    expect(await checkpoint(first.proof, { done: ['read the scope'], next: ['write the plan'], note: 'mine' })).toBe('OK');
    await release(first.proof, 'ran low on allowance');
    const second = await take();
    expect(second.checkpoint).toEqual({
      done: ['read the scope'],
      next: ['write the plan'],
      note: 'mine',
      handbacks: [{ attempt: 1, reason: 'ran low on allowance' }],
    });
    expect(await checkpoint(second.proof, { note: 'second' })).toBe('OK');
    expect(await stored()).toEqual({ note: 'second', handbacks: [{ attempt: 1, reason: 'ran low on allowance' }] });
  });

  it('is bounded: an oversized reason or a full checkpoint still releases', async () => {
    const first = await take();
    expect(await release(first.proof, '界'.repeat(20_000))).toBe('OK');
    expect(bytes(await stored())).toBeLessThanOrEqual(MAX_CHECKPOINT_BYTES);
    expect((await stored())?.handbacks).toHaveLength(1);

    // A note that leaves no room: the note stays whole and the handbacks give way.
    const second = await take();
    const note = { note: 'n'.repeat(MAX_CHECKPOINT_BYTES - bytes({ note: '' })) };
    expect(await checkpoint(second.proof, note)).toBe('OK');
    expect(await stored()).toEqual(note);
    expect(await release(second.proof, 'no room for this')).toBe('OK');
    expect(await stored()).toEqual(note);
    expect((await getBin(binId))!.state).toBe('READY');
  });

  it('drops the oldest handbacks first when the note leaves room for only some', async () => {
    await release((await take()).proof, `old ${'o'.repeat(500)}`);
    const second = await take();
    const note = { note: 'n'.repeat(MAX_CHECKPOINT_BYTES - bytes({ note: '' }) - 700) };
    await checkpoint(second.proof, note);
    await release(second.proof, `new ${'w'.repeat(500)}`);
    const after = (await stored())!;
    expect(after['note']).toBe(note.note);
    expect(after.handbacks?.map((one) => one.reason.slice(0, 3))).toEqual(['new']);
  });
});

describe('a planner that releases without ever asking for completion', () => {
  it('was told the blocked shape at check-in and on a re-read, and so is every later holder', async () => {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const held = await take();
      expect(held.attempt).toBe(attempt);
      const reread = (await describeBin(binId))!.manifest;
      expect(reread).toEqual(held.manifest);
      const said = held.manifest.units[0]!.establishes;
      expect(said.startsWith('a plan')).toBe(true);
      expect(said.split('{"units":[],"blocked":{"reason":')).toHaveLength(2);
      expect(said).toContain('brain_bin_complete');
      expect(await release(held.proof, 'the objective cannot be planned')).toBe('OK');
    }
    // Served, not written: the stored manifest is what the bin was created with.
    expect((await getBin(binId))!.manifest.units[0]!.establishes).toBe('a plan');
  });
});

describe('what is not a worker’s finding', () => {
  it('a release without a reason stores nothing', async () => {
    expect(await release((await take()).proof)).toBe('OK');
    expect(await release((await take()).proof, '   ')).toBe('OK');
    expect(await stored()).toBeNull();
    expect((await listBinEvents(binId)).some((event) => event.eventType === 'BIN_CHECKPOINT')).toBe(false);
  });

  it('a release after the lease is lost changes nothing', async () => {
    const first = await take();
    await release(first.proof, 'the real reason');
    expect(await release(first.proof, 'too late')).toBe('NOT_OWNER');
    expect((await stored())?.handbacks).toEqual([{ attempt: 1, reason: 'the real reason' }]);
  });

  it('a handback Brain makes itself is not recorded as one', async () => {
    const held = await take();
    // Work this session may not take: the item is another workload's.
    await enqueueWork({
      projectId,
      binId,
      workType: 'RESEARCH_AUDIT',
      payload: { role: 'PRIMARY' },
      requiredScopes: ['queue:claim'],
      createdByType: 'SYSTEM',
    });
    const answer = await nextItemInBin({ principal: principal(), workerId, proof: held.proof });
    expect(answer).toMatchObject({ held: true, item: null, released: { reason: expect.stringContaining('Handed back by Brain') } });
    expect(await stored()).toBeNull();
  });
});
