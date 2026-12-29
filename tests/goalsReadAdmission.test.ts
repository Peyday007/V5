import { beforeEach, expect, it } from 'vitest';
import { getDb } from '../server/db/database.ts';
import { admitGoalsRead, settleClosedGoalsRead, settleLegacyGoalsRead } from '../server/repos/goalsReadAdmission.ts';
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

it('clears only the exact legacy sentinel once and keeps its replacement evidence', async () => {
  const receipt = {
    legacyRun: '52426729851',
    legacyAttempt: 1,
    legacyRevision: '9514c5433397e82e96a8607e069bb579b64711e3',
    machine: '8d99e47ae63de8',
    launchedAt: '2026-12-29T01:53:27.429Z',
    replacedAt: '2026-12-29T06:29:22.676Z',
    deployRun: '52459774615',
    deployAttempt: 1,
    deployedRevision: 'bb7708738e9efcd3f6709b49219ce9775d547813',
  };
  await expect(settleLegacyGoalsRead({ ...receipt, machine: second.machine })).rejects.toThrow('Invalid legacy');
  await expect(settleLegacyGoalsRead({ ...receipt, replacedAt: receipt.launchedAt })).rejects.toThrow('Invalid legacy');
  expect(await admitGoalsRead(first)).toBeNull();
  const results = await Promise.all([settleLegacyGoalsRead(receipt), settleLegacyGoalsRead(receipt)]);
  expect(results.filter(Boolean)).toHaveLength(1);
  const stored = await getDb().get<{ replacement_receipt: string }>(
    "SELECT replacement_receipt FROM goals_read_admission WHERE id = 'legacy-hold'",
  );
  expect(JSON.parse(stored!.replacement_receipt)).toEqual(receipt);
  expect(await admitGoalsRead(first)).not.toBeNull();
  expect(await settleLegacyGoalsRead(receipt)).toBe(false);
  expect(await admitGoalsRead(second)).toBeNull();
});

it('binds the protected verifier output to the exact serving revision', async () => {
  const { parseReplacementReceipt } = await import('../scripts/settleLegacyGoalsRead.ts');
  const revision = 'b'.repeat(40);
  const wire = Buffer.from(JSON.stringify({
    legacy_run: 52426729851, legacy_attempt: 1, legacy_revision: 'a'.repeat(40),
    machine: 'a'.repeat(14), launch_at: '2026-12-29T01:53:27.429Z',
    replacement_at: '2026-12-29T06:29:22.676Z', deploy_run: 52459774615,
    deploy_attempt: 1, deployed_revision: revision,
  })).toString('base64');
  expect(parseReplacementReceipt(wire, revision)).toMatchObject({
    legacyRun: '52426729851', deployRun: '52459774615', deployedRevision: revision,
  });
  expect(() => parseReplacementReceipt(wire, 'c'.repeat(40))).toThrow();
  expect(() => parseReplacementReceipt('invalid!', revision)).toThrow();
});
