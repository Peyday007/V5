/**
 * A verification refused to the worker that researched its fragment is read once, not once per take.
 *
 * `claimWork` asks `admit` per candidate, and a refused verification stays at the head of the queue, so each
 * later take re-read the same append-only answer. Production 2026-12-03 04:12Z: the free lane held "Brain
 * database saturated" with 5,576 items waiting; one take over 150 self-researched verifications measured 132
 * of these reads of its 162 statements, repeated by every idle slot every 20 s.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject, type TestProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { createRun } from '../server/repos/runs.ts';
import { createFragments, createOrchestration } from '../server/repos/research.ts';
import { claimWork, enqueueWork, releaseWork } from '../server/repos/workQueue.ts';
import { workType } from '../server/services/queue/workTypes.ts';
import { resetKnownResearchers, verifierAdmission } from '../server/services/research/auditAdmission.ts';
import type { ExecutorLineage } from '../server/services/research/auditEligibility.ts';
import type { WorkItemRow } from '../server/domain/types.ts';
import { createWorker } from '../server/repos/identity.ts';

let play: TestProject;
let researcher = '';
let other = '';

beforeEach(async () => {
  play = await freshProject();
  resetKnownResearchers();
  const make = async (name: string) => (await createWorker({ name, workerType: 'MCP', createdByType: 'SYSTEM', createdById: 'test' })).id;
  researcher = await make('researcher');
  other = await make('other');
});

async function verificationOf(researcher: string, refund = false): Promise<WorkItemRow> {
  const layerId = (await play.layerByName('Monetization Logic')).id;
  const run = await createRun({ projectId: play.project.id, layerId, runType: 'FOUNDATION', status: 'PLANNED', provider: 'WORKER', prompt: 'p' });
  const orchestration = await createOrchestration({ projectId: play.project.id, layerId, runId: run.id, title: 'Wage', assignment: 'wage', provider: 'WORKER', autoApprove: false });
  const [fragment] = await createFragments([{
    orchestrationId: orchestration.id, projectId: play.project.id, layerId, fragmentIndex: 0, fragmentKey: 'wage',
    question: 'What is the US median hourly wage of a receptionist?', geography: 'United States', timeframe: '2024',
    population: 'Receptionists', definitions: 'Median hourly wage',
    requiredEvidence: [{ id: 'wage', description: 'official wage statistic', necessity: 'REQUIRED' }],
    acceptableSourceTypes: [], excludedSourceTypes: [], completionCriteria: ['one figure'], dependsOn: [], minIndependentSources: 1, status: 'QUEUED',
  }]);
  const def = workType('RESEARCH_FRAGMENT');
  await enqueueWork({ projectId: play.project.id, workType: 'RESEARCH_FRAGMENT', payload: def.validate({}), requiredScopes: def.requiredScopes, orchestrationId: orchestration.id, fragmentId: fragment!.id, createdByType: 'SYSTEM' });
  const leased = await claimWork({ workerId: researcher, scopes: [{ projectId: play.project.id, scopes: [...def.requiredScopes] }], workTypes: ['RESEARCH_FRAGMENT'], limit: 1 });
  expect(leased).toHaveLength(1);
  if (refund) {
    expect(await releaseWork({ ...leased[0]!, workerId: researcher }, 'Foreground producer returned its lease'))
      .toMatchObject({ ok: true, item: { attemptCount: 0 } });
  }
  const verify = await enqueueWork({ projectId: play.project.id, workType: 'RESEARCH_VERIFY', payload: {}, requiredScopes: ['queue:claim'], orchestrationId: orchestration.id, fragmentId: fragment!.id, createdByType: 'SYSTEM' });
  return (await getDb().get<WorkItemRow>('SELECT * FROM work_items WHERE id = ?', [verify.id]))!;
}

/** Count the researcher reads `fn` issues. */
async function researcherReads(fn: () => Promise<unknown>): Promise<number> {
  const db = getDb() as unknown as Record<'all', (sql: string, params?: unknown[]) => Promise<unknown[]>>;
  const original = db.all;
  let reads = 0;
  db.all = (sql, params) => {
    if (sql.includes('JOIN work_leases l ON l.work_item_id = f.id')) reads += 1;
    return original.call(db, sql, params);
  };
  try {
    await fn();
  } finally {
    db.all = original;
  }
  return reads;
}

const as = (workerId: string): ExecutorLineage => ({ workerId, routineId: null, accountId: null, sessionRef: '' });

describe('verifierAdmission reads a refusal once', () => {
  it('refuses the researcher on every take, and reads the leases only the first time', async () => {
    const item = await verificationOf(researcher);
    const first = await verifierAdmission(as(researcher), item);
    expect(first.ok).toBe(false);
    expect(first.reason).toMatch(/^NOT_INDEPENDENT/);
    const repeated = await researcherReads(async () => {
      for (let take = 0; take < 5; take += 1) expect((await verifierAdmission(as(researcher), item)).ok).toBe(false);
    });
    expect(repeated).toBe(0);
    // The refusal is the researcher's alone: another worker is still admitted to the same verification.
    expect((await verifierAdmission(as(other), item)).ok).toBe(true);
  });

  it('only refuses the producer even after their only research lease is refunded', async () => {
    const item = await verificationOf(researcher, true);
    expect(await verifierAdmission(as(researcher), item))
      .toMatchObject({ ok: false, reason: expect.stringMatching(/^NOT_INDEPENDENT/) });
    expect(await verifierAdmission(as(other), item)).toMatchObject({ ok: true });
  });

  it('never keeps an admission: a worker that leases the fragment later is refused at once', async () => {
    const item = await verificationOf(researcher);
    expect((await verifierAdmission(as(other), item)).ok).toBe(true);
    // The other worker now holds a lease on the same fragment's research (any lease counts).
    const def = workType('RESEARCH_FRAGMENT');
    await enqueueWork({ projectId: play.project.id, workType: 'RESEARCH_FRAGMENT', payload: def.validate({}), requiredScopes: def.requiredScopes, orchestrationId: item.orchestration_id, fragmentId: item.fragment_id, createdByType: 'SYSTEM' });
    expect(await claimWork({ workerId: other, scopes: [{ projectId: play.project.id, scopes: [...def.requiredScopes] }], workTypes: ['RESEARCH_FRAGMENT'], limit: 1 })).toHaveLength(1);
    const after = await verifierAdmission(as(other), item);
    expect(after.ok).toBe(false);
    expect(after.reason).toMatch(/^NOT_INDEPENDENT/);
  });
});
