import { afterEach, expect, it, vi } from 'vitest';
import { reportStandingEvidenceLineage } from '../scripts/packet-report.ts';
import { getDb } from '../server/db/database.ts';
import { SYSTEM_COMMERCIAL_PROJECT_ID } from '../server/domain/systemCommercialScope.ts';
import type { IdempotencyOperation, ResearchClaim, ResearchFragment, ResearchOrchestration, ResearchPass, WorkItem } from '../server/domain/types.ts';
import { listFragments } from '../server/repos/research.ts';

vi.mock('../server/db/database.ts', async (importOriginal) => ({
  ...await importOriginal<typeof import('../server/db/database.ts')>(),
  getDb: vi.fn(),
}));
vi.mock('../server/repos/research.ts', async (importOriginal) => ({
  ...await importOriginal<typeof import('../server/repos/research.ts')>(),
  listFragments: vi.fn(),
}));

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

const packet = { id: 'packet', projectId: SYSTEM_COMMERCIAL_PROJECT_ID } as ResearchOrchestration;
const completedAt = '2026-12-12T10:00:00.000Z';
const claims = [
  { fragmentId: 'old', accepted: false } as ResearchClaim,
  { fragmentId: 'new', accepted: true } as ResearchClaim,
];
const researchPass = {
  id: 'research-pass', fragmentId: 'new', attempt: 2, status: 'COMPLETE', passKey: 'TARGETED',
  executorWorkerId: 'researcher', executorSessionRef: 'research-session', completedAt,
} as ResearchPass;
const verifierPass = {
  ...researchPass, id: 'verify-pass', passKey: 'VERIFICATION', executorWorkerId: 'verifier',
  executorSessionRef: 'verify-session',
} satisfies ResearchPass;
const researchItem = { id: 'research-item', fragmentId: 'new', workType: 'RESEARCH_FRAGMENT' } as WorkItem;
const verifierItem = { ...researchItem, id: 'verify-item', workType: 'RESEARCH_VERIFY' } satisfies WorkItem;
const researchEffect = { state: 'SUCCEEDED', resultRef: researchPass.id, workItemId: researchItem.id, leaseGeneration: 1 } as IdempotencyOperation;
const verifierEffect = { ...researchEffect, resultRef: verifierPass.id, workItemId: verifierItem.id } satisfies IdempotencyOperation;
const researchReceipt = {
  id: 'research-receipt', work_item_id: researchItem.id, worker_id: 'researcher', session_ref: 'research-session',
  lease_id: null, lease_generation: null, at: completedAt, reason: 'model route-a', measures: '{"servedBy":["alias-a"],"reportedModels":["backend-a"]}',
};
const verifierReceipt = {
  ...researchReceipt, id: 'verify-receipt', work_item_id: verifierItem.id, worker_id: 'verifier',
  session_ref: 'verify-session', reason: 'model route-b', measures: '{"servedBy":["alias-b"],"reportedModels":["backend-b"]}',
};

const researchLease = {
  id: 'research-lease', work_item_id: researchItem.id, worker_id: 'researcher', lease_generation: 1,
  claimed_at: '2026-12-12T09:59:30.000Z', ended_at: completedAt, outcome: 'SUCCEEDED',
};
const verifierLease = { ...researchLease, id: 'verify-lease', work_item_id: verifierItem.id, worker_id: 'verifier' };
const reassignedLease = { ...verifierLease, id: 'replay-lease', lease_generation: 2,
  claimed_at: '2026-12-12T10:02:00.000Z', ended_at: '2026-12-12T10:02:01.000Z' };

function fixture(receipts: typeof researchReceipt[], leases = [researchLease, verifierLease]) {
  vi.mocked(listFragments).mockResolvedValue([
    { id: 'old', attempt: 1, status: 'BLOCKED', parentFragmentId: null } as ResearchFragment,
    { id: 'new', attempt: 2, status: 'ACCEPTED', parentFragmentId: 'old' } as ResearchFragment,
  ]);
  const all = vi.fn().mockResolvedValueOnce(receipts).mockResolvedValueOnce(leases);
  vi.mocked(getDb).mockReturnValue({ all } as unknown as ReturnType<typeof getDb>);
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  return { all, lines: () => log.mock.calls.map(([line]) => line) };
}

it('reportStandingEvidenceLineage renders exactly bound receipts and separates the two principals and models', async () => {
  const { all, lines } = fixture([
    researchReceipt, verifierReceipt,
    { ...verifierReceipt, id: 'wrong-worker', worker_id: 'researcher' },
    { ...verifierReceipt, id: 'wrong-session', session_ref: 'research-session' },
    { ...verifierReceipt, id: 'too-early', at: '2026-12-12T09:59:59.000Z' },
    { ...verifierReceipt, id: 'wrong-item', work_item_id: researchItem.id },
  ]);
  await reportStandingEvidenceLineage(packet, claims, [researchPass, verifierPass], [researchItem, verifierItem], [researchEffect, verifierEffect]);
  expect(listFragments).toHaveBeenCalledWith(packet.id);
  expect(all).toHaveBeenCalledWith(expect.stringContaining("e.outcome = 'SUBMITTED'"),
    [packet.id, packet.projectId, packet.projectId, packet.id]);
  expect(lines()).toEqual([
    '',
    'STANDING EVIDENCE ATTEMPTS (2)',
    '  attempt 1 old BLOCKED parent — · claims 1 stored, 0 accepted',
    '  attempt 2 new ACCEPTED parent old · claims 1 stored, 1 accepted',
    `    RESEARCH_FRAGMENT pass=research-pass item=research-item worker=researcher completed=${completedAt} receipt=research-receipt asked=route-a served=[alias-a] reported=[backend-a]`,
    `    RESEARCH_VERIFY pass=verify-pass item=verify-item worker=verifier completed=${completedAt} receipt=verify-receipt asked=route-b served=[alias-b] reported=[backend-b]`,
  ]);
});

it.each([
  { cause: 'missing effect', items: [verifierItem], effects: [] },
  { cause: 'wrong pass', items: [verifierItem], effects: [{ ...verifierEffect, resultRef: researchPass.id }] },
  { cause: 'wrong role', items: [{ ...verifierItem, workType: 'RESEARCH_FRAGMENT' } as WorkItem], effects: [verifierEffect] },
  { cause: 'wrong fragment', items: [{ ...verifierItem, fragmentId: 'old' }], effects: [verifierEffect] },
])('reportStandingEvidenceLineage does not pair a receipt with $cause', async ({ items, effects }) => {
  const { lines } = fixture([verifierReceipt]);
  await reportStandingEvidenceLineage(packet, claims, [verifierPass], items, effects);
  expect(lines().at(-1)).toBe(
    `    RESEARCH_VERIFY pass=verify-pass item=— worker=verifier completed=${completedAt} · no linked native submission receipt`,
  );
  expect(lines().join('\n')).not.toContain('receipt=verify-receipt');
});

it('reportStandingEvidenceLineage does not read or report another project', async () => {
  const { all, lines } = fixture([researchReceipt]);
  await reportStandingEvidenceLineage({ ...packet, projectId: 'ordinary-project' }, claims, [researchPass], [researchItem], [researchEffect]);
  expect(listFragments).not.toHaveBeenCalled();
  expect(all).not.toHaveBeenCalled();
  expect(lines()).toEqual([]);
});

it('reportStandingEvidenceLineage refuses a later replay by the same verifier and deterministic session', async () => {
  const replay = { ...verifierReceipt, id: 'replay', at: '2026-12-12T10:02:01.000Z',
    reason: 'model later-route', measures: '{"reportedModels":["later-backend"]}' };
  const { lines } = fixture([replay], [verifierLease, reassignedLease]);
  await reportStandingEvidenceLineage(packet, claims, [verifierPass], [verifierItem], [verifierEffect]);
  expect(lines().at(-1)).toContain('no linked native submission receipt');
  expect(lines().join('\n')).not.toContain('later-backend');
});

it('reportStandingEvidenceLineage keeps the original receipt and excludes the next claim boundary', async () => {
  const next = { ...verifierReceipt, id: 'boundary', at: reassignedLease.claimed_at };
  const { lines } = fixture([verifierReceipt, next], [verifierLease, reassignedLease]);
  await reportStandingEvidenceLineage(packet, claims, [verifierPass], [verifierItem], [verifierEffect]);
  expect(lines().at(-1)).toContain('receipt=verify-receipt');
  expect(lines().join('\n')).not.toContain('receipt=boundary');
});

it.each([
  { cause: 'no lease', leases: [] },
  { cause: 'a released lease', leases: [{ ...verifierLease, outcome: 'RELEASED' }] },
  { cause: 'a different generation', leases: [{ ...verifierLease, lease_generation: 2 }] },
])('reportStandingEvidenceLineage leaves model provenance unknown with $cause', async ({ leases }) => {
  const { lines } = fixture([verifierReceipt], leases);
  await reportStandingEvidenceLineage(packet, claims, [verifierPass], [verifierItem], [verifierEffect]);
  expect(lines().at(-1)).toContain('no linked native submission receipt');
  expect(lines().join('\n')).not.toContain('backend-b');
});

it('reportStandingEvidenceLineage leaves two otherwise plausible receipts unresolved', async () => {
  const { lines } = fixture([verifierReceipt, { ...verifierReceipt, id: 'duplicate' }]);
  await reportStandingEvidenceLineage(packet, claims, [verifierPass], [verifierItem], [verifierEffect]);
  expect(lines().at(-1)).toContain('no linked native submission receipt');
  expect(lines().join('\n')).not.toContain('backend-b');
});
