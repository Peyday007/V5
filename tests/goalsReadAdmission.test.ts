import { beforeEach, expect, it } from 'vitest';
import { getDb } from '../server/db/database.ts';
import { admitGoalsRead, settleClosedGoalsRead } from '../server/repos/goalsReadAdmission.ts';
import { freshProject } from './helpers.ts';

const first = { runId: '101', attempt: 1, revision: 'a'.repeat(40), machine: 'a'.repeat(14) };
const second = { ...first, runId: '102', machine: 'b'.repeat(14) };

beforeEach(async () => {
  await freshProject();
});

async function clearLegacyInTest(): Promise<void> {
  await getDb().run("UPDATE goals_read_admission SET settled_at = 'test' WHERE id = 'legacy-hold'");
}

it('starts held and cannot settle the legacy hold with a claim', async () => {
  expect(await admitGoalsRead(first)).toBeNull();
  expect(await settleClosedGoalsRead({
    id: 'legacy-hold', identity: { runId: '', attempt: 0, revision: '', machine: '' },
  })).toBe(false);
  expect(await admitGoalsRead(second)).toBeNull();
});

it('admits one racing machine and retains the claim without an expiry', async () => {
  await clearLegacyInTest();
  const claims = await Promise.all([admitGoalsRead(first), admitGoalsRead(second)]);
  expect(claims.filter(Boolean)).toHaveLength(1);
  const winner = claims.find((claim) => claim !== null)!;
  expect(await admitGoalsRead({ ...first, runId: '103' })).toBeNull();
  expect(await settleClosedGoalsRead({
    ...winner, identity: { ...winner.identity, machine: 'c'.repeat(14) },
  })).toBe(false);
  expect(await admitGoalsRead({ ...first, runId: '103' })).toBeNull();
  expect(await settleClosedGoalsRead(winner)).toBe(true);
});

it('rejects replay after closing and prevents stale settlement of a new claim', async () => {
  await clearLegacyInTest();
  const old = (await admitGoalsRead(first))!;
  expect(await settleClosedGoalsRead(old)).toBe(true);
  expect(await admitGoalsRead(first)).toBeNull();
  const next = (await admitGoalsRead({ ...first, attempt: 2 }))!;
  expect(next.id).not.toBe(old.id);
  expect(await settleClosedGoalsRead(old)).toBe(false);
  expect(await admitGoalsRead(second)).toBeNull();
  expect(await settleClosedGoalsRead(next)).toBe(true);
  expect(await admitGoalsRead(second)).not.toBeNull();
});
