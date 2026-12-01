/**
 * A saved source that changes moves what rested on it (research-system release 02, item 12), on real rows:
 * the prior version is kept, the changed passage is recorded, the claims citing the page are judged against the new
 * text (retained when their quoted passage is still there, invalidated when it is gone), every opening whose card
 * rests on an invalidated claim is reopened through the reconsideration queue, and the goal planning on the project
 * is told. Each read is recorded as SOURCE_READ (saved or network, characters).
 */
import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { capture } from '../server/services/cash/opportunities.ts';
import { getDb } from '../server/db/database.ts';
import { createRun } from '../server/repos/runs.ts';
import { createOrchestration } from '../server/repos/research.ts';
import { recordEvidenceFact } from '../server/repos/cashCardFacts.ts';
import { readSourceSaved, resetSavedReadStats } from '../server/services/sources/snapshots.ts';
import { judgeClaimAgainstChange, propagateSourceChange } from '../server/services/sources/changes.ts';
import type { SourceRead } from '../server/services/sources/access.ts';

const URL_A = 'https://pricing.example.test/plans';
const OLD = 'Our Starter plan costs $49 per month for up to 3 users. Annual billing saves 20 percent. Support is by email.';
const NEW = 'Our Starter plan costs $59 per month for up to 3 users. Annual billing saves 20 percent. Support is by email.';

let projectId = '';
let userId = '';

function page(text: string): (url: string) => Promise<SourceRead> {
  return async (url) =>
    ({ readable: true, requestedUrl: url, finalUrl: url, status: 200, contentType: 'text/html', retrievedAt: new Date().toISOString(), sha256: createHash('sha256').update(text).digest('hex'), text, truncated: false, totalChars: text.length, method: 'direct', attempts: [] }) as unknown as SourceRead;
}

async function claimCiting(text: string, excerpt: string): Promise<string> {
  const layer = await getDb().all<{ id: string }>('SELECT id FROM layers WHERE project_id = ? LIMIT 1', [projectId]);
  const run = await createRun({ projectId, layerId: layer[0]!.id, runType: 'FOUNDATION', provider: 'WORKER' });
  const orchestration = await createOrchestration({ projectId, layerId: layer[0]!.id, runId: run.id, title: 'pricing', assignment: 'pricing', provider: 'WORKER' });
  const id = `clm_${Math.random().toString(36).slice(2, 12)}`;
  await getDb().run(
    `INSERT INTO research_claims
       (id, orchestration_id, fragment_id, pass_id, pass_key, claim, source_url, source_title, source_publisher, source_date,
        evidence_excerpt, evidence_locator, evidence_lane, retrieved_at, confidence, contradiction_state, contradiction_note,
        validation_state, validation_detail, sourced, derived, derived_from, accepted, content_hash, created_at)
     VALUES (?, ?, NULL, NULL, 'RESEARCH', ?, ?, NULL, NULL, NULL, ?, NULL, 'lane-1', ?, 0.9, 'UNCHALLENGED', NULL, 'VALID', NULL, 1, 0, '[]', 1, ?, ?)`,
    [id, orchestration.id, text, URL_A, excerpt, '2026-11-01T00:00:00.000Z', `hash-${id}`, '2026-11-01T00:00:00.000Z'] as never[],
  );
  return id;
}

beforeEach(async () => {
  projectId = (await freshProject()).project.id;
  resetSavedReadStats();
  userId = (await createUser({ email: `src-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
  expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Maximize usable cash.' })).ok).toBe(true);
});

describe('judging a claim against a changed page (pure)', () => {
  it('retains a passage still on the page, invalidates one that is gone, and cannot judge one never quoted from it', () => {
    expect(judgeClaimAgainstChange('Annual billing saves 20 percent', OLD, NEW)).toBe('RETAINED');
    expect(judgeClaimAgainstChange('Starter plan costs $49 per month', OLD, NEW)).toBe('INVALIDATED');
    expect(judgeClaimAgainstChange('a sentence the page never said', OLD, NEW)).toBe('UNJUDGED');
    expect(judgeClaimAgainstChange(null, OLD, NEW)).toBe('UNJUDGED');
  });
});

describe('a saved source changes on a real project', () => {
  it('keeps the prior version, records the diff, invalidates the moved claim, reopens its opening and tells the planning goal', async () => {
    const captured = await capture({ projectId, actorRef: userId, ownerUserId: userId, title: 'Resell Starter seats', mechanism: 'EXPLICIT_PAID_REQUEST', currency: 'USD' });
    if (!captured.ok) throw new Error(captured.reason);
    const opportunityId = captured.value.id;
    const priceClaim = await claimCiting('The Starter plan costs $49 per month', 'Our Starter plan costs $49 per month for up to 3 users.');
    const termClaim = await claimCiting('Annual billing saves 20 percent', 'Annual billing saves 20 percent.');
    await recordEvidenceFact({ projectId, opportunityId, field: 'price', value: 'USD 49/month', claimId: priceClaim });
    await recordEvidenceFact({ projectId, opportunityId, field: 'paymentTerms', value: 'annual saves 20%', claimId: termClaim });
    const { createWorkstream } = await import('../server/repos/register.ts');
    const goal = await createWorkstream({ projectId, title: 'Goal', intent: 'Goal', purpose: 'REVENUE_DIRECT', createdByUserId: userId });
    const goalId = goal.id;
    await getDb().run('UPDATE workstreams SET target_project_id = ? WHERE id = ?', [projectId, goalId] as never[]);

    // First read saves the page; a second within the window answers from the save with no network read.
    const first = await readSourceSaved(URL_A, { caller: 'test', projectId, read: page(OLD) });
    expect(first.saved).toMatchObject({ reused: false, changed: false });
    let networkCalls = 0;
    const reused = await readSourceSaved(URL_A, { caller: 'test', projectId, read: async (u) => { networkCalls += 1; return page(OLD)(u); } });
    expect(reused.saved?.reused).toBe(true);
    expect(networkCalls).toBe(0);

    // A forced refresh finds a different text: a new version beside the old, with the changed passage.
    const changed = await readSourceSaved(URL_A, { caller: 'test', projectId, maxAgeMs: 0, read: page(NEW) });
    expect(changed.saved?.changed).toBe(true);
    expect(changed.saved?.previous?.snapshotId).toBe(first.saved!.snapshotId);
    expect(changed.saved?.previous?.diff).toContain('59');
    const versions = await getDb().all<{ id: string; superseded_at: string | null }>('SELECT id, superseded_at FROM source_snapshots ORDER BY created_at');
    expect(versions).toHaveLength(2);
    expect(versions[0]!.superseded_at).not.toBeNull();

    // The propagation runs beside the read; run it directly to await its result on the same rows.
    const impact = await propagateSourceChange({ urlKey: (await import('../server/services/sources/snapshots.ts')).urlKeyOf(URL_A)!, previous: { snapshotId: first.saved!.snapshotId, text: OLD }, current: { snapshotId: changed.saved!.snapshotId, text: NEW }, diff: changed.saved!.previous!.diff });
    expect(impact).not.toBeNull();
    expect(impact!.invalidated).toEqual([priceClaim]);
    expect(impact!.retained).toEqual([termClaim]);
    expect(impact!.reopened).toEqual([{ projectId, opportunityId }]);
    expect(impact!.goalsNotified).toContain(goalId);
    const stale = await getDb().get<{ invalidation_met_at: string | null; invalidation_note: string | null }>('SELECT invalidation_met_at, invalidation_note FROM research_claims WHERE id = ?', [priceClaim]);
    expect(stale!.invalidation_met_at).not.toBeNull();
    expect(stale!.invalidation_note).toContain(changed.saved!.snapshotId);
    const kept = await getDb().get<{ invalidation_met_at: string | null; claim: string }>('SELECT invalidation_met_at, claim FROM research_claims WHERE id = ?', [termClaim]);
    expect(kept!.invalidation_met_at).toBeNull();
    const told = await getDb().all<{ kind: string }>("SELECT kind FROM workstream_events WHERE workstream_id = ? AND kind = 'RESEARCH_SOURCE_CHANGED'", [goalId]);
    expect(told.length).toBeGreaterThanOrEqual(1);

    // Every read was recorded against the project: one saved, two from the network.
    await new Promise((r) => setTimeout(r, 50));
    const reads = await getDb().all<{ payload: string }>("SELECT payload FROM project_events WHERE project_id = ? AND event_type = 'SOURCE_READ'", [projectId]);
    const from = reads.map((r) => (JSON.parse(r.payload) as { from: string }).from).sort();
    expect(from).toEqual(['NETWORK', 'NETWORK', 'SAVED']);
  });
});
