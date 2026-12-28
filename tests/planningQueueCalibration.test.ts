import { afterEach, expect, it, vi } from 'vitest';
import { createWorker } from '../server/repos/identity.ts';
import { claimWork, completeWork, enqueueWork, getWorkItem, listLeases, releaseWork } from '../server/repos/workQueue.ts';
import { planningDurationSamples } from '../server/services/planning/planningMeter.ts';
import { freshProject, teardown } from './helpers.ts';

afterEach(async () => {
  vi.useRealTimers();
  await teardown();
});

it('calibrates first-claim wait from one-lease items, excluding refunded handbacks', async () => {
  const { project } = await freshProject();
  const worker = await createWorker({ name: 'meter-test-worker', createdByType: 'SYSTEM', createdById: 'test' });
  vi.useFakeTimers({ toFake: ['Date'] });
  const at = (minutes: number) => new Date(Date.parse('2026-12-10T12:00:00Z') + minutes * 60_000);
  const clock = (minutes: number) => vi.setSystemTime(at(minutes));
  const enqueue = async () => await enqueueWork({
    projectId: project.id, workType: 'PLAN_CONTINUE', payload: {}, requiredScopes: ['queue:claim'], createdByType: 'SYSTEM',
  });
  const claim = async (expectedId: string) => {
    const [lease] = await claimWork({
      workerId: worker.id, workTypes: ['PLAN_CONTINUE'], scopes: [{ projectId: project.id, scopes: ['queue:claim'] }],
    });
    expect(lease?.workItemId).toBe(expectedId);
    return { ...lease!, workerId: worker.id };
  };

  clock(0);
  const single = await enqueue();
  clock(3);
  const onlyClaim = await claim(single.id);
  clock(5);
  expect(await completeWork(onlyClaim)).toMatchObject({ ok: true });

  clock(10);
  const handedBack = await enqueue();
  clock(12);
  const firstClaim = await claim(handedBack.id);
  clock(14);
  expect(await releaseWork(firstClaim, 'the first worker handed the lease back')).toMatchObject({ ok: true });
  clock(19);
  const finalClaim = await claim(handedBack.id);
  clock(20);
  expect(await completeWork(finalClaim)).toMatchObject({ ok: true });

  expect(await getWorkItem(handedBack.id)).toMatchObject({ state: 'SUCCEEDED', attemptCount: 1, leaseGeneration: 2 });
  expect((await listLeases(handedBack.id)).map((lease) => [lease.claimedAt, lease.outcome])).toEqual([
    [at(12).toISOString(), 'RELEASED'], [at(19).toISOString(), 'SUCCEEDED'],
  ]);

  const observed = await planningDurationSamples(at(21));
  expect(observed.queueSamples).toEqual([{ kind: 'PLAN_CONTINUE', minutes: 3 }]);
  expect(observed.samples).toMatchObject([
    { kind: 'PLAN_CONTINUE', minutes: 1, failed: false }, { kind: 'PLAN_CONTINUE', minutes: 2, failed: false },
  ]);
});
