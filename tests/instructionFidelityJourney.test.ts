/**
 * The instruction-fidelity control plane on a real (throwaway) database (§128): boot seeds the owner intents from the
 * registry, verified against the preserved owner release files; a supersession invalidates every artifact bound to
 * the old version, once, with its reason, keeping history; requirements are kept accepted or refused, and a refusal is
 * a first-class failure-memory event (M-INSTRUCTION-DRIFT) routed to the owner of the defective interpretation; a
 * stored version edited outside the repository is detected and governs nothing; and a restart preserves it all.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let dir = '';
let dbFile = '';

async function openDb(file: string) {
  const { closeDatabase, initDatabase } = await import('../server/db/database.ts');
  await closeDatabase({ drainMs: 50 });
  await initDatabase({ dbPath: file });
}

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'intent-'));
  dbFile = path.join(dir, 'brain.db');
  await openDb(dbFile);
}, 120_000);

afterAll(async () => {
  const { closeDatabase } = await import('../server/db/database.ts');
  await closeDatabase({ drainMs: 50 });
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('owner intents in the database', () => {
  it('boot seeds every registry version, and the stored digests are the registry\'s', async () => {
    const gate = await import('../server/services/intent/gate.ts');
    // Production as it stood before the owner's 2026-12-05 definitions: the registry without GB1's and GB2's intents.
    const before = path.join(dir, 'before');
    fs.cpSync('objectives', path.join(before, 'objectives'), { recursive: true });
    const old = gate.readRegistry();
    // The registry only ever grows at its end, so everything from GB1's intent on arrived later.
    old.intents = old.intents.slice(0, old.intents.findIndex((i) => i.intentId === gate.PLANNING_LOOP_INTENT));
    fs.writeFileSync(path.join(before, gate.REGISTRY_PATH), JSON.stringify(old));
    const seeded = await gate.seedOwnerIntents(before);
    expect(seeded.problems).toEqual([]);
    expect(seeded.inserted).toEqual(['INT-PLANNER-READINESS v1', 'INT-PLANNER-READINESS v2', 'INT-PLANNING-SYSTEM v1', 'INT-PLANNING-SYSTEM v2', 'INT-FINANCIAL-90 v1', 'INT-INSTRUCTION-FIDELITY v1', 'INT-INSTRUCTION-REFEREE v1', 'INT-RESEARCH-SYSTEM v1', 'INT-COORDINATOR v1']);
    // Work in flight under the glass balls' goals: a published plan and a dispatched research fragment.
    await gate.bindArtifact('PLAN', 'final:wst_inflight:rev_1', [], gate.PLANNING_SYSTEM_INTENT);
    await gate.bindArtifact('SPECIFICATION', `${gate.FRAGMENT_STAMP}frg_inflight`, [], gate.RESEARCH_INTENT);
    const { listFailureEvents } = await import('../server/repos/failureMemory.ts');
    const invalidatedBefore = (await listFailureEvents({ kinds: ['INVALIDATED'], mechanismIds: ['M-INSTRUCTION-DRIFT'] })).length;
    // The definitions arrive as intents of their own: the goals keep governing, so nothing in flight goes stale.
    const definitions = await gate.seedOwnerIntents();
    // An instruction registered after them (owner, 2026-12-06: on the judge's review) is seeded behind them; each one's
    // digest is checked against the registry below, so this list does not have to be edited for every registration.
    expect(definitions).toMatchObject({ invalidated: 0, problems: [] });
    expect(definitions.inserted.slice(0, 2)).toEqual(['INT-PLANNING-LOOP v1', 'INT-RESEARCH-DISCOVERY-ENGINE v1']);
    expect(definitions.inserted.slice(2).every((x) => /^INT-[A-Z0-9-]+ v\d+$/.test(x))).toBe(true);
    expect((await listFailureEvents({ kinds: ['INVALIDATED'], mechanismIds: ['M-INSTRUCTION-DRIFT'] })).length).toBe(invalidatedBefore);
    for (const ref of ['final:wst_inflight:rev_1', `${gate.FRAGMENT_STAMP}frg_inflight`]) expect((await gate.fidelityStatus({ artifactRef: ref })).bindings.map((b) => b.state)).toEqual(['CURRENT']);
    const reg = gate.readRegistry();
    const { intents } = await gate.storedIntents();
    for (const decl of reg.intents) decl.versions.forEach((v, i) => expect(intents.find((x) => x.intentId === decl.intentId && x.version === i + 1)?.digest).toBe(v.digest));
    // Idempotent: a second boot inserts nothing and invalidates nothing new.
    const again = await gate.seedOwnerIntents();
    expect(again).toMatchObject({ inserted: [], invalidated: 0, problems: [] });
  });

  it('the supersession invalidated the 0.90-based readiness artifacts once, with why, and keeps their rows', async () => {
    const gate = await import('../server/services/intent/gate.ts');
    const st = await gate.fidelityStatus();
    expect(st.governing.find((g) => g.intentId === gate.PLANNER_INTENT)?.version).toBe(2);
    const stale = st.bindings.filter((b) => b.state === 'STALE');
    expect(stale.map((b) => b.kind)).toEqual(expect.arrayContaining(['SPECIFICATION', 'TEST', 'READINESS_RESULT', 'COMPLETION_CLAIM', 'FORECAST']));
    expect(stale[0]!.reason).toMatch(/superseded by v2/);
    const { listFailureEvents } = await import('../server/repos/failureMemory.ts');
    const inv = (await listFailureEvents({ kinds: ['INVALIDATED'], mechanismIds: ['M-INSTRUCTION-DRIFT'] }));
    expect(inv.length).toBe(stale.length);
    expect(st.conflicts.length).toBe(stale.length);
  });

  it('a refused requirement is kept with its refusal and recorded as a prevented instruction drift; a valid one governs', async () => {
    const gate = await import('../server/services/intent/gate.ts');
    const gov = (await gate.governing())!;
    const bad = await gate.proposeRequirement({ requirementId: 'J-BAD', intentId: gov.intentId, intentVersion: gov.version, classification: 'DERIVED', statement: 'Planner readiness is accuracy ≥ 0.90.', quotation: 'This current correction supersedes any record claiming that the owner defined planner readiness as accuracy ≥ 0.90.', derivation: 'restated', acceptanceEvidence: 'e', forbiddenSubstitutes: [], affectedComponents: ['docs/COMPLETION-SPEC.md'], criterion: { subject: 'PLANNER_READINESS', kind: 'THRESHOLD', metric: 'accuracy', value: 0.9 }, proposedBy: { kind: 'MODEL', id: 'spec-writer' } }, { cycle: 'PLANNING' });
    expect(bad.decision.validity).toBe('REFUSED');
    expect(bad.decision.violations[0]!.routeTo).toBe('docs/COMPLETION-SPEC.md');
    const good = await gate.proposeRequirement({ requirementId: 'J-GOOD', intentId: gov.intentId, intentVersion: gov.version, classification: 'DERIVED', statement: 'A plan missing a transaction link is not finalized.', quotation: 'missing transaction links', derivation: 'a named critical defect', acceptanceEvidence: 'finalize refuses', forbiddenSubstitutes: [], affectedComponents: ['x'], proposedBy: { kind: 'MODEL', id: 'm' } }, { cycle: 'PLANNING' });
    expect(good.decision).toMatchObject({ validity: 'VALID', governs: true });
    const { listFailureEvents } = await import('../server/repos/failureMemory.ts');
    const prevented = await listFailureEvents({ kinds: ['PREVENTED'], mechanismIds: ['M-INSTRUCTION-DRIFT'] });
    expect(prevented.some((e) => e.checkId === 'REQUIREMENT_PROVENANCE' && /J-BAD/.test(e.detail ?? ''))).toBe(true);
    const st = await gate.fidelityStatus();
    expect(st.requirements.find((r) => r.requirementId === 'J-BAD')).toMatchObject({ validity: 'REFUSED', governs: false });
    expect(st.requirements.find((r) => r.requirementId === 'J-GOOD')).toMatchObject({ validity: 'VALID', governs: true });
  });

  it('the gate refuses a stale and a proxy claim, allows a sound one, and records each in the shared failure memory', async () => {
    const gate = await import('../server/services/intent/gate.ts');
    const { headerOf } = await import('../server/domain/instructionFidelity.ts');
    const v1 = (await gate.storedIntents()).intents.find((i) => i.intentId === gate.PLANNER_INTENT && i.version === 1)!;
    const stale = await gate.intentGate({ cycle: 'PLANNING', entryPoint: 'COMPLETION', operation: 't' }, { kind: 'COMPLETION', subject: 'PLANNER_READINESS', intent: headerOf(v1), evidence: [{ kind: 'STRUCTURAL_CHECK', ref: 'x' }], producer: 'spec' });
    expect(stale.violations.map((v) => v.code)).toContain('STALE_INTENT');
    const proxy = await gate.intentGate({ cycle: 'ENGINEERING', entryPoint: 'COMPLETION', operation: 't' }, { kind: 'COMPLETION', subject: 'ENGINEERING_OUTCOME', evidence: [{ kind: 'DEPLOYMENT', ref: 'deploy' }, { kind: 'MERGE', ref: 'pr' }], producer: 'session' });
    expect(proxy.violations.map((v) => v.code)).toContain('DEPLOYMENT_AS_OUTCOME');
    const ok = await gate.intentGate({ cycle: 'RESEARCH', entryPoint: 'ASSIGNMENT', operation: 't' }, { kind: 'DISPATCH', subject: 'RESEARCH_OUTCOME', evidence: [], producer: 'funnel' });
    expect(ok.verdict).toBe('PASS');
    const { listFailureEvents } = await import('../server/repos/failureMemory.ts');
    const rows = await listFailureEvents({ mechanismIds: ['M-INSTRUCTION-DRIFT'] });
    expect(rows.filter((e) => e.kind === 'PREVENTED' && e.checkId === 'INTENT_GATE').length).toBeGreaterThanOrEqual(2);
    expect(rows.some((e) => e.kind === 'CHECKED' && e.checkId === 'INTENT_GATE' && e.cycle === 'RESEARCH')).toBe(true);
  });

  it('the referee keeps every verdict, routes a rejection with its first divergence, and refuses self-certified semantics', async () => {
    const gate = await import('../server/services/intent/gate.ts');
    const { headerOf } = await import('../server/domain/instructionFidelity.ts');
    const all = (await gate.storedIntents()).intents;
    const v1 = all.find((i) => i.intentId === gate.PLANNER_INTENT && i.version === 1)!;
    const gov = (await gate.governing(gate.PLANNER_INTENT))!;
    const ctx = { cycle: 'PLANNING' as const, entryPoint: 'COMPLETION' as const, operation: 'finalize_plan', stage: 'COMPLETION' as const };
    // A plan produced against the superseded intent is REJECTED as stale, kept, and routed in the failure memory.
    const stale = await gate.referee(ctx, { kind: 'PLAN', ref: 'plan:g1:rev_old', carries: headerOf(v1), claim: null });
    expect(stale).toMatchObject({ verdict: 'REJECTED', firstDivergence: { code: 'STALE_INTENT', stage: 'EXECUTION' } });
    expect((await gate.latestRefereeVerdict('plan:g1:rev_old'))?.verdict).toBe('REJECTED');
    const { listFailureEvents } = await import('../server/repos/failureMemory.ts');
    const routed = await listFailureEvents({ mechanismIds: ['M-INSTRUCTION-DRIFT'] });
    expect(routed.some((e) => JSON.stringify(e).includes('STALE_INTENT') && JSON.stringify(e).includes('plan:g1:rev_old'))).toBe(true);
    // After the correction the rerun work carries the governing intent and is ACCEPTED; the rejection stays as history.
    const fixed = await gate.referee(ctx, { kind: 'PLAN', ref: 'plan:g1:rev_old', carries: headerOf(gov), claim: null });
    expect(fixed.verdict).toBe('ACCEPTED');
    const { listVerdicts } = await import('../server/repos/intents.ts');
    expect((await listVerdicts({ subjectRef: 'plan:g1:rev_old' })).map((v) => v.verdict)).toEqual(['ACCEPTED', 'REJECTED']);
    // Semantic fidelity is never self-certified; an independent DIVERGES judgment makes the next verdict REJECTED.
    expect(await gate.recordSemanticVerdict({ subjectKind: 'RELEASE', subjectRef: 'campaign:c1', producer: 'svc-a/s1', evaluator: 'svc-a', verdict: 'FAITHFUL', divergence: null, readSummary: false })).toMatchObject({ recorded: false });
    expect(await gate.recordSemanticVerdict({ subjectKind: 'RELEASE', subjectRef: 'campaign:c1', producer: 'svc-a/s1', evaluator: 'svc-b', verdict: 'FAITHFUL', divergence: null, readSummary: true })).toMatchObject({ recorded: false });
    expect(await gate.recordSemanticVerdict({ subjectKind: 'RELEASE', subjectRef: 'campaign:c1', producer: 'svc-a/s1', evaluator: 'svc-b', verdict: 'DIVERGES', divergence: 'ships a dashboard instead of the refusal', readSummary: false })).toMatchObject({ recorded: true });
    const release = await gate.referee({ cycle: 'ENGINEERING', entryPoint: 'COMPLETION', operation: 'factory_release', stage: 'COMPLETION' }, { kind: 'RELEASE', ref: 'campaign:c1', carries: headerOf(gov), claim: null });
    expect(release.firstDivergence).toMatchObject({ code: 'SEMANTIC_DIVERGENCE', detail: 'ships a dashboard instead of the refusal' });
    // The planning evaluator applies the owner's structural standard, as the referee confirms.
    expect((await gate.refereePlanningEvaluator()).verdict).toBe('ACCEPTED');
  });

  it('a stored version edited outside the repository breaks its chain and governs nothing; a restart keeps the rest', async () => {
    const { getDb } = await import('../server/db/database.ts');
    await getDb().run(`UPDATE owner_intents SET verbatim = verbatim || ' (accuracy ≥ 0.90)' WHERE intent_id = 'INT-INSTRUCTION-FIDELITY' AND version = 1`);
    await openDb(dbFile);
    const gate = await import('../server/services/intent/gate.ts');
    gate.forgetIntentCache();
    const { broken } = await gate.storedIntents();
    expect(broken.map((b) => b.intentId)).toContain('INT-INSTRUCTION-FIDELITY');
    expect(await gate.governing(gate.FIDELITY_INTENT)).toBeNull();
    // The planner intent survived the restart untouched and still governs.
    expect((await gate.governing(gate.PLANNER_INTENT))?.version).toBe(2);
    const reseed = await gate.seedOwnerIntents();
    expect(reseed.problems.join(' ')).toMatch(/INT-INSTRUCTION-FIDELITY v1: stored digest no longer recomputes/);
  });
});
