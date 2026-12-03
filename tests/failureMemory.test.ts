/**
 * The shared failure memory's rules (objectives/programs/failure-prevention/release-01.md), pinned on the pure module:
 * the seeded catalog and its evidence levels, structured matching, scoping, each deterministic check (a known bad
 * condition, a valid condition, an unseen variant), the classification and route of an unfamiliar failure, the
 * one-goal engineering path beside the statistical detectors, the preflight and Factory consultation, the report,
 * and the integration audit: every run-time check the catalog names has an active reader in its owner's code.
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  FAILURE_FAMILIES,
  MECHANISMS,
  OBSERVATIONS,
  checkAcceptedConsumed,
  checkBinlessWork,
  checkDependenciesLive,
  checkExhaustedNotSatisfied,
  checkOutcomeProgress,
  checkPriceIsPurchase,
  checkStructuralZero,
  checkTermsSourced,
  classifyFailure,
  failureMemoryReport,
  failureMemoryWeaknesses,
  investigate,
  lessonsFor,
  matchMechanisms,
  relatedFailures,
  type FailureEventView,
  type OpenInvestigation,
} from '../server/domain/failureMemory.ts';
import { planningDefectWeaknesses } from '../server/domain/improvement.ts';
import { factoryEnvelope, preflight } from '../server/domain/engineering.ts';
import { paymentNatureOf } from '../server/domain/paymentNature.ts';
import { progressFromStates } from '../server/services/failureMemory/cycles.ts';

describe('the seeded catalog', () => {
  it('keeps all thirty observations at their evidence level, in eight families, each linked to one mechanism', () => {
    expect(OBSERVATIONS.map((o) => o.id)).toEqual(Array.from({ length: 30 }, (_, i) => `R${String(i + 1).padStart(2, '0')}`));
    expect(Object.keys(FAILURE_FAMILIES)).toEqual(['F01', 'F02', 'F03', 'F04', 'F05', 'F06', 'F07', 'F08']);
    for (const o of OBSERVATIONS) {
      expect(MECHANISMS.some((m) => m.id === o.mechanismId)).toBe(true);
      for (const f of o.families) expect(Object.keys(FAILURE_FAMILIES)).toContain(f);
      expect(o.sources.length).toBeGreaterThan(0);
    }
    // Owner reports stay owner reports: no primary evidence invented, no cause asserted as verified.
    for (const id of ['R18', 'R19', 'R20', 'R21']) expect(OBSERVATIONS.find((o) => o.id === id)).toMatchObject({ evidenceLevel: 'OWNER_REPORT', causeStatus: 'UNKNOWN' });
    // R29 is an observation requiring diagnosis; its mechanism is undiagnosed, not repaired.
    expect(OBSERVATIONS.find((o) => o.id === 'R29')).toMatchObject({ causeStatus: 'UNKNOWN' });
    expect(MECHANISMS.find((m) => m.id === 'M-NO-OUTCOME-PROGRESS')).toMatchObject({ status: 'UNDIAGNOSED', repair: null });
    // One cascade is one cause, not three: the RunPod outage's observations share a cascade.
    expect(new Set(OBSERVATIONS.filter((o) => o.cascade === 'RUNPOD-2026-11-15').map((o) => o.id))).toEqual(new Set(['R09', 'R10', 'R11', 'R12', 'R13']));
    // The historical source documents the assignment names are in the repository.
    for (const f of ['docs/incidents/2026-09-27-airyn-connector-refresh.md', 'docs/incidents/2026-09-27-factory-tick-lock.md', 'docs/incidents/RUNPOD-2026-11-15.md']) expect(fs.existsSync(f)).toBe(true);
  });

  it('keeps observation, hypothesis, cause, repair and prevention distinct, and names how every lesson reopens', () => {
    for (const m of MECHANISMS) {
      expect(m.invariant.length).toBeGreaterThan(10);
      expect(m.reopenWhen.length).toBeGreaterThan(0);
      expect(m.checks.length).toBeGreaterThan(0);
      if (m.causeStatus !== 'CONFIRMED') expect(m.status === 'PREVENTED' || m.status === 'DETECTED' || m.status === 'UNDIAGNOSED' || m.status === 'TEST_GUARDED').toBe(true);
      for (const t of [...m.tests.regression, ...m.tests.changedContext, ...m.tests.mustAllow]) expect(fs.existsSync(t)).toBe(true);
      for (const c of m.checks) if (c.kind === 'TEST_GUARD') expect(fs.existsSync(c.owner)).toBe(true);
    }
  });

  it('carries no goal: nothing goal-specific is a catalog field, so a lesson cannot import one goal\'s terms into another', () => {
    const text = JSON.stringify(MECHANISMS);
    expect(text).not.toMatch(/\bwst_[a-z0-9]+/);
    expect(MECHANISMS.every((m) => m.scope === 'GENERAL')).toBe(true);
    expect(text).not.toMatch(/targetCents"\s*:\s*\d/);
  });
});

describe('the three checks connected to their operating paths (scope at the gate, database pressure, first blocked transition)', () => {
  it('records what the gate refused for scope, and flags a scope failure that was accepted anyway', async () => {
    const { checkScopeAtGate } = await import('../server/domain/failureMemory.ts');
    expect(checkScopeAtGate([]).outcome).toBe('NOT_APPLICABLE');
    expect(checkScopeAtGate([{ claimId: 'a', accepted: true, failedCondition: null }]).outcome).toBe('PASS');
    expect(checkScopeAtGate([{ claimId: 'a', accepted: false, failedCondition: 'SCOPE_MATCH' }])).toMatchObject({ outcome: 'PREVENTED', classification: 'INVALID_EVIDENCE_OR_REASONING' });
    expect(checkScopeAtGate([{ claimId: 'a', accepted: false, failedCondition: 'SOURCE_QUALITY' }]).outcome).toBe('PASS');
    expect(checkScopeAtGate([{ claimId: 'a', accepted: true, failedCondition: 'SCOPE_MATCH' }])).toMatchObject({ outcome: 'DETECTED', classification: 'BROKEN_SOFTWARE_OR_HANDOFF' });
  });
  it('passes while the database answers, and names contention (not the work) when it sheds load', async () => {
    const { checkPressureDeferral } = await import('../server/domain/failureMemory.ts');
    expect(checkPressureDeferral({ state: 'NORMAL', p90Ms: 40 }).outcome).toBe('PASS');
    const shed = checkPressureDeferral({ state: 'SHEDDING', reason: '12 statement(s) the database could not answer', since: '2026-11-30T19:33:00.000Z', p90Ms: 9000, failures: 12 });
    expect(shed).toMatchObject({ outcome: 'DETECTED', classification: 'TRANSIENT_INFRASTRUCTURE' });
    expect(shed.detail).toMatch(/timings include contention/);
  });
  it('a diagnosis that read a code or resource passes; one from the message alone is detected', async () => {
    const { checkFirstBlockedTransition } = await import('../server/domain/failureMemory.ts');
    expect(checkFirstBlockedTransition({ failureCode: 'HOST_FULL', message: 'start refused' }).outcome).toBe('PASS');
    expect(checkFirstBlockedTransition({ resource: 'runpod_pod', message: 'x' }).outcome).toBe('PASS');
    expect(checkFirstBlockedTransition({ message: 'x is not iterable' }).outcome).toBe('DETECTED');
  });
});

describe('an active reader for every rule (a stored rule nobody reads is an integration defect)', () => {
  /** The call each run-time check's owner makes. */
  const READER: Record<string, string> = {
    'ACCEPTED_EVIDENCE_CONSUMED@ACCEPTANCE': 'consumedAtAcceptance',
    'ACCEPTED_EVIDENCE_CONSUMED@COMPLETION': 'planningCompletion',
    'CONTRACT_TERMS_SOURCED@ASSIGNMENT': 'termsSourcedAtAssignment',
    'BINLESS_PLANNING_WORK@MONITORING': 'planningMonitoring',
    'PLAN_READS_EVIDENCE@MONITORING': 'planReadsEvidence(',
    'GOAL_ROUNDS_REPORT@MONITORING': 'goalRoundsReport(',
    'DEPENDENCY_STILL_LIVE@MONITORING': 'planningMonitoring',
    'OUTCOME_PROGRESS@MONITORING': 'Monitoring(',
    'STRUCTURAL_ZERO@COMPLETION': 'researchReportHonest',
    'EXHAUSTED_NOT_SATISFIED@MONITORING': 'reportProgressHonest',
    'ORIGINAL_OUTCOME_BOUND@COMPLETION': 'planningCompletion',
    'PRICE_IS_A_PURCHASE@ACCEPTANCE': 'purchasesOnly',
    'AUTHORITY_AT_PREFLIGHT@PREFLIGHT': 'humanAuthorityRequired',
    'SCOPE_MATCH_AT_GATE@ACCEPTANCE': 'scopeAtAcceptance(',
    'PRESSURE_DEFERRAL@MONITORING': 'pressureCheck(',
    'FIRST_BLOCKED_TRANSITION@RECOVERY': 'checkFirstBlockedTransition(',
    'RECIPE_FITS_CARD@ASSIGNMENT': 'recipeFitsCard(',
    'INTENT_GATE@ASSIGNMENT': 'intentGate(',
    'INTENT_GATE@COMPLETION': 'intentGate(',
    'INTENT_GATE@PREFLIGHT': 'intentGate(',
    'REQUIREMENT_PROVENANCE@ACCEPTANCE': 'validateRequirement(',
    'INTENT_AUDIT@COMPLETION': 'auditAndRoute(',
    'INTENT_REFEREE@ACCEPTANCE': 'referee(',
    'INTENT_REFEREE@COMPLETION': 'referee(',
  };
  it('each run-time check is called from the component the catalog names', () => {
    for (const m of MECHANISMS) {
      for (const c of m.checks.filter((x) => x.kind !== 'TEST_GUARD')) {
        const reader = READER[`${c.id}@${c.entryPoint}`];
        expect(reader, `${c.id}@${c.entryPoint} has no declared reader`).toBeTruthy();
        expect(fs.readFileSync(c.owner, 'utf8').includes(reader!), `${c.owner} does not call ${reader} (${c.id})`).toBe(true);
      }
    }
    // The preflight and the Factory envelope read the catalog; the loop reads the investigations.
    expect(fs.readFileSync('server/domain/engineering.ts', 'utf8')).toContain('relatedFailures(');
    expect(fs.readFileSync('server/mcp/engineeringTools.ts', 'utf8')).toContain('consultAtPreflight');
    expect(fs.readFileSync('server/services/improvement/loop.ts', 'utf8')).toContain('failureMemoryWeaknesses(');
    expect(fs.readFileSync('server/services/goals/plan.ts', 'utf8')).toContain("entryPoint: 'RECOVERY'");
    expect(fs.readFileSync('server/services/research/researchOperation.ts', 'utf8')).toContain("entryPoint: 'RECOVERY'");
    // The research-system reopen's operating paths: the planner read a session runs, the operator's goal snapshot, and
    // every pod creation (bench, diagnosis, upgrade, authorization, the supervisor's restore) go through the same door.
    expect(fs.readFileSync('server/services/planning/sessionPlanning.ts', 'utf8')).toContain("operation: 'brain_planner_read'");
    expect(fs.readFileSync('server/services/operator/snapshot.ts', 'utf8')).toContain("operation: 'operator_snapshot'");
    for (const script of ['scripts/runpod-bench.ts', 'scripts/runpod-diagnose.ts', 'scripts/runpod-upgrade.ts']) expect(fs.readFileSync(script, 'utf8')).toContain('createPod(');
    // Held check counts are written before a process closes its database (server shutdown, the admin command), or a
    // check that ran reads as never invoked (production restarts every few minutes).
    expect(fs.readFileSync('server/index.ts', 'utf8')).toContain('flushChecks()');
    expect(fs.readFileSync('scripts/admin.ts', 'utf8')).toContain('flushChecks()');
  });
});

describe('matching by structure, never by wording', () => {
  it('similar words with nothing structural in common match nothing; different symptoms sharing a code and operation match one mechanism', () => {
    expect(matchMechanisms({ text: 'the research metric is zero and the GPU pod refused to start' })).toEqual([]);
    const a = matchMechanisms({ operation: 'apply_research_answers', failureCode: 'ACCEPTED_NOT_CONSUMED' });
    const b = matchMechanisms({ operation: 'report', failureCode: 'STRUCTURAL_ZERO' });
    expect(a[0]!.mechanismId).toBe('M-PRODUCER-CONSUMER');
    expect(b[0]!.mechanismId).toBe('M-PRODUCER-CONSUMER');
    expect(a[0]!.certified).toBe(true);
    // A suggestion is never a certificate: a code without its operation, or an unconfirmed mechanism, certifies nothing.
    expect(matchMechanisms({ failureCode: 'TIMEOUT' }).every((m) => !m.certified)).toBe(true);
    expect(matchMechanisms({ operation: 'oauth_token', failureCode: 'POOL_EXHAUSTED' }).find((m) => m.mechanismId === 'M-DB-CONTENTION')?.certified).toBe(false);
  });

  it('retrieves the lessons for one decision only, and the same general lesson for both cycles', () => {
    const planning = lessonsFor('ACCEPTANCE', 'PLANNING').map((l) => l.check.id);
    const research = lessonsFor('ACCEPTANCE', 'RESEARCH').map((l) => l.check.id);
    expect(planning).toContain('ACCEPTED_EVIDENCE_CONSUMED');
    expect(research).toContain('ACCEPTED_EVIDENCE_CONSUMED');
    expect(planning).toContain('PRICE_IS_A_PURCHASE');
    expect(research).toContain('PRICE_IS_A_PURCHASE');
    expect(lessonsFor('ACCEPTANCE', 'PLANNING').length).toBeLessThan(MECHANISMS.length);
    expect(lessonsFor('ASSIGNMENT', 'PLANNING').map((l) => l.mechanism.id)).toContain('M-INHERITED-CONSTRAINT');
    expect(lessonsFor('ASSIGNMENT', 'RESEARCH').map((l) => l.mechanism.id)).toContain('M-INHERITED-CONSTRAINT');
  });
});

describe('the deterministic checks: a known bad condition, a valid one, an unseen variant', () => {
  it('accepted evidence: consumed passes; nothing accepted and "searched, found nothing" are honest research outcomes; accepted-and-dropped is a broken handoff', () => {
    expect(checkAcceptedConsumed({ needId: 'n', acceptedClaims: 1, applied: true, unanswered: null }).outcome).toBe('PASS');
    expect(checkAcceptedConsumed({ needId: 'n', acceptedClaims: 0, applied: false, unanswered: null })).toMatchObject({ outcome: 'NOT_APPLICABLE', classification: 'INVALID_EVIDENCE_OR_REASONING' });
    expect(checkAcceptedConsumed({ needId: 'n', acceptedClaims: 0, applied: false, unanswered: null, submittedUnanswered: true })).toMatchObject({ outcome: 'NOT_APPLICABLE', classification: 'NEGATIVE_RESEARCH_FINDING' });
    // MISSING_EVIDENCE with a stated reason is not a defect…
    expect(checkAcceptedConsumed({ needId: 'n', acceptedClaims: 2, applied: false, unanswered: { state: 'NO_SUPPORT', detail: 'no figure' } }).outcome).toBe('NOT_APPLICABLE');
    // …but accepted and silently dropped is, whatever label the plan shows.
    expect(checkAcceptedConsumed({ needId: 'n', acceptedClaims: 2, applied: false, unanswered: null })).toMatchObject({ outcome: 'DETECTED', classification: 'BROKEN_SOFTWARE_OR_HANDOFF' });
  });

  it('a price is a purchase: the R18 bounty and an R20 grant are refused; a buyer paying a supplier is allowed', () => {
    const bounty = 'GitHub Inc pays $10,000 per slot for a critical finding in its public bug bounty program';
    const grant = 'The state awards a $5,000 grant to each qualifying small business';
    const sale = 'Independent dental practices pay $750 for a year-end bookkeeping clean-up.';
    const r = (claim: string) => { const n = paymentNatureOf(claim); return checkPriceIsPurchase({ field: 'revenueRange', priceField: true, claimId: 'c', nature: n.nature, cue: n.cue }).outcome; };
    expect(r(bounty)).toBe('PREVENTED');
    expect(r(grant)).toBe('PREVENTED');
    expect(r(sale)).toBe('PASS');
    expect(checkPriceIsPurchase({ field: 'buyerVolume', priceField: false, claimId: 'c', nature: 'GRANT', cue: null }).outcome).toBe('NOT_APPLICABLE');
  });

  it('terms, routes, dependencies, progress and figures', () => {
    expect(checkTermsSourced({ goalId: 'g', mismatches: [], contract: true }).outcome).toBe('PASS');
    expect(checkTermsSourced({ goalId: 'g', mismatches: ['target: the stored goal sets no numerical target, the contract says 100'], contract: true }).outcome).toBe('DETECTED');
    expect(checkBinlessWork([{ id: 'w1', state: 'QUEUED', binId: 'b', workType: 'PLAN_REVIEW' }]).outcome).toBe('PASS');
    expect(checkBinlessWork([{ id: 'w1', state: 'QUEUED', binId: null, workType: 'PLAN_REVIEW' }]).outcome).toBe('DETECTED');
    expect(checkDependenciesLive([{ actionKey: 'a', ref: 'w1', itemState: 'QUEUED' }]).outcome).toBe('PASS');
    expect(checkDependenciesLive([{ actionKey: 'a', ref: 'w1', itemState: 'CANCELLED' }, { actionKey: 'b', ref: 'w2', itemState: null }]).outcome).toBe('DETECTED');
    expect(checkExhaustedNotSatisfied(['m1'], ['a1']).outcome).toBe('PASS');
    expect(checkExhaustedNotSatisfied(['m1'], ['m1']).outcome).toBe('DETECTED');
    expect(checkStructuralZero([{ name: 'activeMinutes', value: 0, activity: 1924 }]).outcome).toBe('DETECTED');
    expect(checkStructuralZero([{ name: 'activeMinutes', value: null, activity: 10 }, { name: 'x', value: 0, activity: 0 }]).outcome).toBe('PASS');
    const p = (s: number, e: number, i: number) => ({ at: `2026-12-01T0${i}:00:00Z`, satisfied: s, exhausted: e });
    expect(checkOutcomeProgress([p(1, 0, 1), p(1, 0, 2)]).outcome).toBe('NOT_APPLICABLE');
    expect(checkOutcomeProgress([p(1, 0, 1), p(2, 0, 2), p(3, 1, 3)]).outcome).toBe('PASS');
    // R29's shape: nothing newly satisfied while exhausted grows — detected, cause left to the investigation.
    expect(checkOutcomeProgress([p(4, 1, 1), p(4, 3, 2), p(4, 5, 3)])).toMatchObject({ outcome: 'DETECTED', classification: 'NEGATIVE_RESEARCH_FINDING' });
  });

  it('derives outcome progress from recorded continuation states', () => {
    const s = progressFromStates([
      { at: '1', unfinished: [{ key: 'a' }, { key: 'b' }], exhausted: [] },
      { at: '2', unfinished: [{ key: 'b' }], exhausted: [] },
      { at: '3', unfinished: [], exhausted: [{ key: 'b' }] },
    ]);
    expect(s).toEqual([{ at: '1', satisfied: 0, exhausted: 0 }, { at: '2', satisfied: 1, exhausted: 0 }, { at: '3', satisfied: 1, exhausted: 1 }]);
  });
});

describe('investigation, familiar or never seen', () => {
  it('classifies the six kinds and routes each to its owner; a never-seen exception is investigated as a defect, not dropped', () => {
    expect(classifyFailure({ message: 'Connection terminated due to connection timeout' })).toBe('TRANSIENT_INFRASTRUCTURE');
    // Production, 2026-12-01: pool exhaustion was investigated as broken software; it is contention (M-DB-CONTENTION).
    expect(classifyFailure({ message: 'The database pool had no free connection within 10000ms: 8/8 connection(s) in use, 0 idle, 16 caller(s) waiting, ceiling 8.' })).toBe('TRANSIENT_INFRASTRUCTURE');
    expect(classifyFailure({ message: 'type fp8e4nv not supported in this architecture' })).toBe('CAPABILITY_CONFIGURATION_MISMATCH');
    expect(classifyFailure({ message: 'MISSING_AUTHORITY: CONTACT_BUYER needs the owner' })).toBe('MISSING_INFORMATION_OR_OWNER_AUTHORITY');
    expect(classifyFailure({ message: 'the research ended: NO_SUPPORT' })).toBe('NEGATIVE_RESEARCH_FINDING');
    expect(classifyFailure({ message: 'claim rejected: scope does not match' })).toBe('INVALID_EVIDENCE_OR_REASONING');
    const unseen = investigate({ cycle: 'RESEARCH', entryPoint: 'RECOVERY', goalId: 'g', operation: 'research_funnel', message: 'p.advanced is not iterable' });
    expect(unseen).toMatchObject({ classification: 'BROKEN_SOFTWARE_OR_HANDOFF', familiar: false, route: 'ENGINEERING_REPAIR', independentWorkContinues: true });
    expect(unseen.firstBlockedTransition).toMatch(/research_funnel/);
    expect(investigate({ cycle: 'PLANNING', entryPoint: 'RECOVERY', goalId: 'g', operation: 'continue_planning', message: 'ETIMEDOUT' }).route).toBe('WAIT_AND_RESUME');
    expect(investigate({ cycle: 'RESEARCH', entryPoint: 'ACCEPTANCE', goalId: 'g', operation: 'verify_research', message: 'unanswered', classification: 'NEGATIVE_RESEARCH_FINDING' }).route).toBe('RESEARCH_REMAINS_OPEN');
  });

  it('never repeats an unchanged input without end: the third recurrence reassesses the strategy', () => {
    expect(investigate({ cycle: 'PLANNING', entryPoint: 'RECOVERY', goalId: 'g', operation: 'continue_planning', message: 'x is undefined', priorSameInput: 3 }).route).toBe('REASSESS_STRATEGY');
  });

  it('a confirmed broken-software blocker on one live goal is engineering work now; research outcomes and owner needs are not', () => {
    const o = (over: Partial<OpenInvestigation>): OpenInvestigation => ({ key: 'k', goalId: 'wst_g', goalLive: true, classification: 'BROKEN_SOFTWARE_OR_HANDOFF', failureCode: 'ACCEPTED_EVIDENCE_CONSUMED', mechanismId: 'M-PRODUCER-CONSUMER', cycle: 'PLANNING', detail: 'accepted, not applied', occurrences: 1, firstAt: 't', lastAt: 't', repaired: false, ...over });
    const w = failureMemoryWeaknesses([o({})]);
    expect(w).toHaveLength(1);
    expect(w[0]).toMatchObject({ key: 'FAILURE:wst_g:M-PRODUCER-CONSUMER:ACCEPTED_EVIDENCE_CONSUMED', severity: 'HIGH', kind: 'FAILURE_MEMORY_BLOCKER' });
    expect(failureMemoryWeaknesses([o({ classification: 'NEGATIVE_RESEARCH_FINDING' }), o({ classification: 'MISSING_INFORMATION_OR_OWNER_AUTHORITY' }), o({ goalLive: false }), o({ repaired: true })])).toEqual([]);
    // The statistical detector still needs three goals: it is kept for broad prioritization, and is not the only path.
    expect(planningDefectWeaknesses([{ cls: 'X', n: 5, samples: [], goals: 1 }], 10)).toEqual([]);
  });
});

describe('the engineering preflight and every Factory bin read the memory', () => {
  it('shows the mechanisms a change touches, with their fix, tests and reopening conditions', () => {
    const p = preflight({ objective: 'repair the research answer application', changedPaths: ['server/services/cash/answers.ts'] });
    const ids = p.knownFailures.map((k) => k.mechanismId);
    expect(ids).toEqual(expect.arrayContaining(['M-PRODUCER-CONSUMER', 'M-QUANTITY-MEANING']));
    expect(p.knownFailures.find((k) => k.mechanismId === 'M-QUANTITY-MEANING')!.observations).toEqual(['R18', 'R19', 'R20', 'R21']);
    expect(p.reasons.join(' ')).toMatch(/Failure memory/);
    expect(preflight({ objective: 'docs', changedPaths: ['docs/README.md'] }).knownFailures).toEqual([]);
    expect(factoryEnvelope({ role: 'IMPLEMENT', paths: ['server/services/cheap/runpodRestore.ts'], verificationCommands: [] }).knownFailures.map((k) => k.mechanismId)).toContain('M-CONFIG-HARDWARE');
    expect(relatedFailures([])).toEqual([]);
  });
});

describe('the report', () => {
  it('counts consulted lessons, executed checks, prevented/detected/repaired/unresolved, resumed work and overhead; lists checks nobody invoked', () => {
    const e = (over: Partial<FailureEventView>): FailureEventView => ({ mechanismId: 'M-QUANTITY-MEANING', kind: 'CHECKED', cycle: 'RESEARCH', entryPoint: 'ACCEPTANCE', checkId: 'PRICE_IS_A_PURCHASE', goalId: 'g', classification: null, failureCode: null, detail: null, occurrences: 3, overheadMs: 6, lastAt: '2026-12-01T00:00:00Z', ...over });
    const r = failureMemoryReport([
      e({}),
      e({ kind: 'PREVENTED', occurrences: 1 }),
      e({ kind: 'INVESTIGATION', mechanismId: 'M-PRODUCER-CONSUMER', checkId: null, classification: 'BROKEN_SOFTWARE_OR_HANDOFF', failureCode: 'ACCEPTED_EVIDENCE_CONSUMED', occurrences: 1 }),
      e({ kind: 'RESUMED', checkId: null, detail: 'planning continued', occurrences: 1 }),
    ], { cycle: 'RESEARCH' });
    expect(r).toMatchObject({ checksExecuted: 3, prevented: 1, investigations: 1, lessonsInCatalog: MECHANISMS.length, observationsSeeded: 30 });
    expect(r.lessonsConsulted).toEqual(['M-QUANTITY-MEANING']);
    expect(r.unresolved).toHaveLength(1);
    expect(r.resumedWork).toHaveLength(1);
    expect(r.overhead.checkMs).toBe(6);
    expect(r.neverInvoked).toContain('ACCEPTED_EVIDENCE_CONSUMED@ACCEPTANCE/RESEARCH');
    expect(r.neverInvoked).not.toContain('PRICE_IS_A_PURCHASE@ACCEPTANCE/RESEARCH');
    // A quiet window never erases a lesson: the catalog is counted whatever the rows say.
    expect(failureMemoryReport([]).lessonsInCatalog).toBe(MECHANISMS.length);
  });
});

describe('PLAN_READS_EVIDENCE: validated evidence reaches a live goal\'s plan (production 2026-12-03)', () => {
  const H = 3_600_000;
  const now = Date.parse('2026-12-03T01:00:00.000Z');
  it('is pure: detects evidence unread past the bound, passes within it, and never judges a paused goal', async () => {
    const { checkPlanReadsEvidence, PLAN_EVIDENCE_LAG_MS } = await import('../server/domain/failureMemory.ts');
    const unread = { count: 3, earliestAt: new Date(now - PLAN_EVIDENCE_LAG_MS - H).toISOString() };
    expect(checkPlanReadsEvidence({ goalId: 'wst_a', live: true, lastAssessedAt: '2026-11-26T05:40:04.336Z', unread, now }).outcome).toBe('DETECTED');
    expect(checkPlanReadsEvidence({ goalId: 'wst_a', live: false, lastAssessedAt: '2026-11-26T05:40:04.336Z', unread, now }).outcome).toBe('NOT_APPLICABLE');
    expect(checkPlanReadsEvidence({ goalId: 'wst_a', live: true, lastAssessedAt: null, unread: { count: 1, earliestAt: new Date(now - H).toISOString() }, now }).outcome).toBe('PASS');
    expect(checkPlanReadsEvidence({ goalId: 'wst_a', live: true, lastAssessedAt: '2026-12-02T20:49:02.905Z', unread: { count: 0, earliestAt: null }, now }).outcome).toBe('PASS');
  });

  it('reads the rows: a live goal whose stored assessment predates validated evidence by more than the bound is DETECTED; a fresh one passes', async () => {
    const { freshProject } = await import('./helpers.ts');
    const { getDb } = await import('../server/db/database.ts');
    const { createWorkstream } = await import('../server/repos/register.ts');
    const { listLayers } = await import('../server/repos/layers.ts');
    const { createRun } = await import('../server/repos/runs.ts');
    const { createOrchestration } = await import('../server/repos/research.ts');
    const { planReadsEvidence } = await import('../server/services/failureMemory/cycles.ts');
    const { project } = await freshProject();
    const layerId = (await listLayers(project.id))[0]!.id;
    const run = await createRun({ projectId: project.id, layerId, runType: 'FOUNDATION', status: 'PLANNED', provider: 'WORKER', prompt: 'q' });
    const orchestration = await createOrchestration({ projectId: project.id, layerId, runId: run.id, title: 't', assignment: 'a', provider: 'WORKER', autoApprove: false });
    const goal = (await createWorkstream({ projectId: project.id, title: 'Collect $10,000', intent: 'Collect cash.', purpose: 'REVENUE_DIRECT', createdByUserId: null })).id;
    await getDb().run('UPDATE workstreams SET target_metric = ?, target_amount_cents = ?, target_project_id = ? WHERE id = ?', ['COLLECTED_CASH', 1_000_000, project.id, goal]);
    const reading = (id: string, at: string) => getDb().run(
      `INSERT INTO goal_plan_readings (id, workstream_id, digest, scenario_model_id, scenario_run_id, verdict, chosen_strategy, strategies, next_test, forecast, created_at) VALUES (?, ?, ?, NULL, NULL, 'NEEDS_EVIDENCE', NULL, '[]', NULL, '{}', ?)`,
      [id, goal, id, at],
    );
    await reading('gpr_week_old', '2026-11-26T05:40:04.336Z');
    const accepted = new Date(now - 10 * H).toISOString();
    for (const i of [0, 1, 2]) {
      await getDb().run(
        `INSERT INTO research_fragments (id, orchestration_id, project_id, layer_id, fragment_index, fragment_key, question, status, accepted_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'q', 'ACCEPTED', ?, ?, ?)`,
        [`frg_pre_${i}`, orchestration.id, project.id, layerId, i, `f${i}`, accepted, accepted, accepted],
      );
    }
    const stale = await planReadsEvidence(goal, project.id, now);
    expect(stale.outcome).toBe('DETECTED');
    expect(stale.detail).toContain('3 validated evidence item(s)');
    // Paused by its owner: not read by design, never a finding.
    await getDb().run('UPDATE workstreams SET paused_at = ? WHERE id = ?', ['2026-11-26T06:39:52.000Z', goal]);
    expect((await planReadsEvidence(goal, project.id, now)).outcome).toBe('NOT_APPLICABLE');
    await getDb().run('UPDATE workstreams SET paused_at = NULL WHERE id = ?', [goal]);
    // Read after the evidence: passes.
    await reading('gpr_fresh', new Date(now - 4 * H).toISOString());
    expect((await planReadsEvidence(goal, project.id, now)).outcome).toBe('PASS');
  });
});

describe('GOAL_ROUNDS_REPORT: a live goal\'s research rounds end with a report (production 2026-12-03, dfx_7d5218be66c4)', () => {
  it('is pure: detects a goal whose settled rounds are mostly ABANDONED, passes a mostly harvested one, and judges nothing from too little', async () => {
    const { checkGoalRoundsReport, GOAL_ROUNDS_MIN_SETTLED } = await import('../server/domain/failureMemory.ts');
    expect(checkGoalRoundsReport({ goalId: 'wst_a', live: true, harvested: 0, abandoned: 129, examples: ['cdr_1'] })).toMatchObject({ outcome: 'DETECTED', classification: 'BROKEN_SOFTWARE_OR_HANDOFF' });
    expect(checkGoalRoundsReport({ goalId: 'wst_a', live: true, harvested: 3, abandoned: 1 }).outcome).toBe('PASS');
    expect(checkGoalRoundsReport({ goalId: 'wst_a', live: true, harvested: 2, abandoned: 2 }).outcome).toBe('PASS');
    expect(checkGoalRoundsReport({ goalId: 'wst_a', live: true, harvested: 0, abandoned: GOAL_ROUNDS_MIN_SETTLED - 1 }).outcome).toBe('NOT_APPLICABLE');
    expect(checkGoalRoundsReport({ goalId: 'wst_a', live: false, harvested: 0, abandoned: 50 }).outcome).toBe('NOT_APPLICABLE');
  });

  it('reads the rows: the goal\'s own rounds settled in the window, never another goal\'s or an old one', async () => {
    const { freshProject } = await import('./helpers.ts');
    const { getDb } = await import('../server/db/database.ts');
    const { createWorkstream } = await import('../server/repos/register.ts');
    const { createUser } = await import('../server/repos/identity.ts');
    const { activate } = await import('../server/services/cash/lifecycle.ts');
    const { getCashMode } = await import('../server/repos/cashMode.ts');
    const { openRound, closeRound } = await import('../server/repos/cashDiscovery.ts');
    const { goalRoundsReport } = await import('../server/services/failureMemory/cycles.ts');
    const { project } = await freshProject();
    const user = await createUser({ email: `rounds-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' });
    expect((await activate({ projectId: project.id, ownerUserId: user.id, actorUserId: user.id, objective: 'Collect cash.' })).ok).toBe(true);
    const mode = (await getCashMode(project.id))!;
    const goal = (await createWorkstream({ projectId: project.id, title: 'Collect $10,000', intent: 'Collect cash.', purpose: 'REVENUE_DIRECT', createdByUserId: null })).id;
    const other = (await createWorkstream({ projectId: project.id, title: 'Another goal', intent: 'Collect cash.', purpose: 'REVENUE_DIRECT', createdByUserId: null })).id;
    let n = 0;
    const settle = async (goalId: string, to: 'HARVESTED' | 'ABANDONED') => {
      n += 1;
      const { round } = await openRound({ projectId: project.id, cashModeId: mode.id, bucketId: `goal-${goalId}-ind-ind_${n}`, mechanism: 'DEMAND', round: 1, candidateId: `rcn_rounds_${n}` });
      expect(await closeRound({ id: round.id, to, found: 0 })).toBe(true);
      return round.id;
    };
    for (let i = 0; i < 5; i += 1) await settle(goal, 'ABANDONED');
    await settle(goal, 'HARVESTED');
    // Another goal's harvested rounds do not dilute this one's.
    for (let i = 0; i < 6; i += 1) await settle(other, 'HARVESTED');
    const now = Date.now() + 60_000;
    const broken = await goalRoundsReport(goal, project.id, now);
    expect(broken.outcome).toBe('DETECTED');
    expect(broken.detail).toContain('5 of 6');
    expect((await goalRoundsReport(other, project.id, now)).outcome).toBe('PASS');
    // Paused by its owner: not judged.
    await getDb().run('UPDATE workstreams SET paused_at = ? WHERE id = ?', [new Date().toISOString(), goal]);
    expect((await goalRoundsReport(goal, project.id, now)).outcome).toBe('NOT_APPLICABLE');
    await getDb().run('UPDATE workstreams SET paused_at = NULL WHERE id = ?', [goal]);
    // Eight days later every one of them is outside the window.
    expect((await goalRoundsReport(goal, project.id, now + 8 * 24 * 3_600_000)).outcome).toBe('NOT_APPLICABLE');
  });
});
