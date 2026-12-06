/**
 * The instruction referee (§128, objectives/programs/instruction-fidelity/release-02.md): the control plane judges
 * every lifecycle transition against the verbatim governing intent — before work, during execution, at review, at
 * completion and after a correction — and issues ACCEPTED only when the requested outcome is demonstrated, REJECTED
 * with the exact first divergence otherwise. Nothing the implementer, reviewer or planner records overrules it.
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { POLICY, contractWeakenings, currentVersion, evaluatorConformance, headerOf, milestoneOf, refereeVerdict, type OwnerIntent, type RequirementProposal } from '../server/domain/instructionFidelity.ts';
import { soundPlan } from '../server/domain/instructionFidelityCorpus.ts';
import { GLASS_BALL_DEFINITION } from '../server/services/intent/registry.ts';
import { finishGate, registryIntents } from '../scripts/intent.ts';
import { PLANNING_GOAL, PLANNING_GOAL_SOURCE, SUPERSEDED_READINESS } from '../server/domain/planningCycle.ts';
import { EVOLUTION_SUITES } from '../server/domain/evolutionSuites.ts';

const { intents, problems } = registryIntents();
const chain = (id: string) => intents.filter((i) => i.intentId === id).sort((a, b) => a.version - b.version);
const planner = currentVersion(chain('INT-PLANNER-READINESS'))!;
const plannerV1 = chain('INT-PLANNER-READINESS')[0]!;
const planning = currentVersion(chain('INT-PLANNING-SYSTEM'))!;
const referee = currentVersion(chain('INT-INSTRUCTION-REFEREE'))!;

const req = (over: Partial<RequirementProposal>): RequirementProposal => ({
  requirementId: 'R-X', intentId: planner.intentId, intentVersion: planner.version, classification: 'DERIVED',
  statement: 'Planner readiness is accuracy ≥ 0.90 on the planningReliability suite.',
  quotation: 'This current correction supersedes any record claiming that the owner defined planner readiness as accuracy ≥ 0.90.',
  derivation: 'restates the figure', acceptanceEvidence: 'evolution_results', forbiddenSubstitutes: [], affectedComponents: ['x'],
  criterion: { subject: 'PLANNER_READINESS', kind: 'THRESHOLD', metric: 'accuracy', value: 0.9 }, proposedBy: { kind: 'MODEL', id: 'm' },
  ...over,
});

describe('the referee is the control plane, not a second system', () => {
  it('the registry carries the referee assignment verbatim and verifies', () => {
    expect(problems).toEqual([]);
    expect(referee.verbatim).toBe(fs.readFileSync('objectives/programs/instruction-fidelity/release-02.md', 'utf8'));
    expect(referee.verbatim).toContain('Do not create a separate referee system.');
    // One owner of verdicts: the referee lives in the same domain module and gate as the instructor.
    expect(fs.readFileSync('server/services/intent/gate.ts', 'utf8')).toContain('export async function referee(');
  });
});

describe('1. before work begins', () => {
  it('rejects a derived requirement that adds an unauthorized threshold, with that as the first divergence', () => {
    const v = refereeVerdict({ kind: 'SPECIFICATION', ref: 'spec', carries: headerOf(planner), requirements: [req({})] }, planner);
    expect(v.verdict).toBe('REJECTED');
    expect(v.firstDivergence?.stage).toBe('BEFORE_WORK');
  });
});

describe('1b. before work: an owner-stated term is never dropped or weakened, whatever the explanation', () => {
  const read = { targetCents: 1_000_000, windowDays: 60, totalSpendCapCents: 200_000, exclusions: ['GAMBLING'], ownerPhysicalWork: 'FORBIDDEN' };
  const same = { targetCents: 1_000_000, windowDays: 60, totalSpendCapCents: 200_000, preProofSpendCapCents: null, exclusions: ['GAMBLING'], ownerPhysicalWork: 'FORBIDDEN' };
  it('accepts the owner\'s terms carried as stated, or tightened', () => {
    expect(contractWeakenings(same, read)).toEqual([]);
    expect(contractWeakenings({ ...same, windowDays: 45, totalSpendCapCents: 100_000 }, read)).toEqual([]);
  });
  it('refuses a dropped target, a loosened cap or window, a dropped exclusion and lifted physical-work ban', () => {
    const codes = (t: object) => contractWeakenings({ ...same, ...t }, read).map((v) => v.code);
    expect(codes({ targetCents: null })).toEqual(['OMITTED_OWNER_TERM']);
    expect(codes({ targetCents: 500_000 })).toEqual(['WEAKENED_OWNER_TERM']);
    expect(codes({ windowDays: 90 })).toEqual(['WEAKENED_OWNER_TERM']);
    expect(codes({ totalSpendCapCents: 300_000 })).toEqual(['WEAKENED_OWNER_TERM']);
    expect(codes({ exclusions: [] })).toEqual(['OMITTED_OWNER_TERM']);
    expect(codes({ ownerPhysicalWork: 'ALLOWED' })).toEqual(['WEAKENED_OWNER_TERM']);
  });
  it('establishContract applies it to the owner\'s verbatim words before anything is written', () => {
    const src = fs.readFileSync('server/services/planning/sessionPlanning.ts', 'utf8');
    const i = src.indexOf('contractWeakenings(input.terms');
    expect(i).toBeGreaterThan(0);
    expect(i).toBeLessThan(src.indexOf('const digest = contractDigest({ goalId: input.goalId'));
  });
});

describe('2. during execution', () => {
  it('rejects an artifact that carries no intent, a superseded one, or a different digest', () => {
    expect(refereeVerdict({ kind: 'REVISION', ref: 'r', carries: null }, planner).firstDivergence?.code).toBe('UNBOUND_ARTIFACT');
    expect(refereeVerdict({ kind: 'REVISION', ref: 'r', carries: headerOf(plannerV1) }, planner).firstDivergence?.code).toBe('STALE_INTENT');
    expect(refereeVerdict({ kind: 'REVISION', ref: 'r', carries: { ...headerOf(planner), digest: '0'.repeat(64) } }, planner).firstDivergence?.code).toBe('WRONG_DIGEST');
    expect(refereeVerdict({ kind: 'REVISION', ref: 'r', carries: headerOf(planner) }, planner).verdict).toBe('ACCEPTED');
  });
  it('detects work optimizing an intermediate milestone instead of the owner\'s outcome', () => {
    const v = refereeVerdict({ kind: 'TASK', ref: 't', carries: headerOf(planner), optimizes: 'SOFTWARE_RELEASE' }, planner);
    expect(v.firstDivergence?.code).toBe('OPTIMIZES_MILESTONE');
    expect(refereeVerdict({ kind: 'TASK', ref: 't', carries: headerOf(planner), optimizes: 'PLAN_FINAL' }, planner).verdict).toBe('ACCEPTED');
  });
  it('reads a milestone from the work\'s own objective, and the real transitions use it', () => {
    expect(milestoneOf('Merge PR #12 and deploy it')).toBe('SOFTWARE_RELEASE');
    expect(milestoneOf('Get CI green on the branch')).toBe('PROGRESS');
    expect(milestoneOf('Clear the queue of research items')).toBe('PROGRESS');
    expect(milestoneOf('Finish the research on buyers')).toBe('RESEARCH_OUTCOME');
    expect(milestoneOf('Refuse finalization of a plan with a missing payer link')).toBeNull();
    expect(milestoneOf('Deploy the fix so that production refuses stale plans')).toBeNull();
    expect(fs.readFileSync('server/services/planning/sessionPlanning.ts', 'utf8')).toContain('milestoneOf(`${rev.strategy.title}. ${rev.strategy.why}`)');
    // The release gate and COMPLETE share one referee call (release 03); the objective it judges is still the change request's.
    expect(fs.readFileSync('server/services/factory/release/plan.ts', 'utf8')).toContain('optimizes: milestoneOf(objective)');
    expect(fs.readFileSync('server/services/factory/release/plan.ts', 'utf8')).toContain('refereeCampaign(campaign, view.changeRequest.objective,');
    expect(fs.readFileSync('server/mcp/engineeringTools.ts', 'utf8')).toContain("stage: 'BEFORE_WORK'");
  });
  it('a Factory campaign is stamped when it is created and released only against that stamp', () => {
    expect(fs.readFileSync('server/repos/factory.ts', 'utf8')).toContain("artifactRef: `campaign:${row.id}`, intent: stamp");
    const plan = fs.readFileSync('server/services/factory/release/plan.ts', 'utf8');
    expect(plan).toContain('listBindings({ artifactRef: fidelity.refereeRef.campaign(campaign.id) }))[0]?.intent ?? null');
    expect(plan).not.toContain('carries: envelopeIntent().governing');
  });
  it('a review of a revision produced against another intent is refused, not recorded', () => {
    expect(fs.readFileSync('server/services/planning/sessionPlanning.ts', 'utf8')).toMatch(/instruction referee REJECTED this review/);
  });
  it('stamps every revision and review with the governing intent, and Factory bins carry it', () => {
    const src = fs.readFileSync('server/services/planning/sessionPlanning.ts', 'utf8');
    expect(src).toContain('detail: { revision, intent: intentStamp }');
    expect(src).toContain('intentStamp: reviewStamp');
    expect(fs.readFileSync('server/services/factory/remote.ts', 'utf8')).toContain('intent: envelopeIntent()');
  });
});

describe('3. during review', () => {
  it('the reviewer receives the verbatim governing intent and the structural standard, never a summary', async () => {
    const { reviewIntentSection } = await import('../server/services/planning/sessionPlanning.ts');
    const section = reviewIntentSection(planner);
    expect(section).toContain(planner.verbatim);
    expect(section).toContain(planner.digest);
    expect(section).toMatch(/WHAT STRUCTURAL SOUNDNESS MEANS/);
    expect(section).toMatch(/never evidence/);
    expect(fs.readFileSync('server/services/planning/sessionPlanning.ts', 'utf8')).toContain('ownerIntent: ownerIntent ? { intentId: ownerIntent.intentId, version: ownerIntent.version, digest: ownerIntent.digest, verbatim: ownerIntent.verbatim');
  });
  it('a reviewer\'s approval, a benchmark, a deployment or completed research is not outcome evidence', () => {
    const v = refereeVerdict({ kind: 'PLAN', ref: 'p', carries: headerOf(planner), claim: { kind: 'COMPLETION', subject: 'PLAN_FINAL', evidence: [{ kind: 'REVIEWER_APPROVAL', ref: 'pass' }, { kind: 'BENCHMARK_SCORE', ref: '0.92' }, { kind: 'DEPLOYMENT', ref: 'deploy' }, { kind: 'RESEARCH_COMPLETED', ref: 'goal' }], producer: 'session' } }, planner);
    expect(v.verdict).toBe('REJECTED');
    expect(v.firstDivergence?.stage).toBe('COMPLETION');
  });
});

describe('4. at completion', () => {
  const ledger = (evidence: { kind: string; run?: string }[]) => ({ sessionId: 'impl-session', requirements: referee.verbatim.split('\n').filter((l) => /^\s+- /.test(l)).map((t, i) => ({ id: `R${i + 1}`, text: t, evidence })) });
  const proof = { transcript: 'agent-x.jsonl', readSource: true, readSummary: false, ranCommand: true };
  const faithful = { session: 'impl-session', evaluator: 'independent-auditor', verdict: 'FAITHFUL' as const, divergence: null, readSummary: false, intent: headerOf(referee), at: '', proof };
  it('binds a DONE ledger to the referee intent and rejects it without an independent semantic judgment', () => {
    const r = finishGate(ledger([{ kind: 'cmd', run: 'node scripts/intent-live-proof.mjs 1 x' }]), intents, []);
    expect(r.bound?.intentId).toBe('INT-INSTRUCTION-REFEREE');
    expect(r.referee?.verdict).toBe('REJECTED');
    expect(r.referee?.firstDivergence?.code).toBe('SEMANTIC_AUDIT_MISSING');
    expect(r.verdict).toBe('REFUSE');
  });
  it('ACCEPTED only with production evidence and an independent FAITHFUL judgment of the current intent', () => {
    expect(finishGate({ ...ledger([{ kind: 'cmd', run: 'node scripts/intent-live-proof.mjs 1 x' }]), semantic: faithful }, intents, [])).toMatchObject({ verdict: 'PASS', referee: { verdict: 'ACCEPTED' } });
    // a deploy and tests alone never demonstrate the outcome
    expect(finishGate({ ...ledger([{ kind: 'workflow' }, { kind: 'cmd', run: 'npx vitest run' }]), semantic: faithful }, intents, []).verdict).toBe('REFUSE');
  });
  it('REJECTED with the evaluator\'s first divergence; self-certification and stale judgments do not count', () => {
    const ev = [{ kind: 'cmd', run: 'node scripts/intent-live-proof.mjs 1 x' }];
    const d = finishGate({ ...ledger(ev), semantic: { ...faithful, verdict: 'DIVERGES', divergence: 'the release gate refuses nothing' } }, intents, []);
    expect(d.referee?.firstDivergence).toMatchObject({ code: 'SEMANTIC_DIVERGENCE', detail: 'the release gate refuses nothing' });
    expect(finishGate({ ...ledger(ev), semantic: { ...faithful, evaluator: 'impl-session' } }, intents, []).referee?.firstDivergence?.code).toBe('SEMANTIC_AUDIT_MISSING');
    expect(finishGate({ ...ledger(ev), semantic: { ...faithful, intent: headerOf(planner) } }, intents, []).referee?.firstDivergence?.code).toBe('SEMANTIC_AUDIT_MISSING');
    // Unproven by the evaluator's own transcript (a file the implementer wrote), or an evaluator that read the work record.
    expect(finishGate({ ...ledger(ev), semantic: { ...faithful, proof: null } }, intents, []).referee?.firstDivergence?.code).toBe('SEMANTIC_AUDIT_MISSING');
    expect(finishGate({ ...ledger(ev), semantic: { ...faithful, proof: { ...proof, readSource: false } } }, intents, []).referee?.firstDivergence?.code).toBe('SEMANTIC_AUDIT_MISSING');
    expect(finishGate({ ...ledger(ev), semantic: { ...faithful, proof: { ...proof, readSummary: true } } }, intents, []).referee?.firstDivergence?.code).toBe('SEMANTIC_AUDIT_NOT_INDEPENDENT');
    expect(refereeVerdict({ kind: 'DONE_CLAIM', ref: 'l', carries: headerOf(referee), claim: { kind: 'COMPLETION', subject: 'ENGINEERING_OUTCOME', evidence: [{ kind: 'PRODUCTION_DEMONSTRATION', ref: 'x' }], producer: 's' }, semantic: { ...faithful, readSummary: true } }, referee).firstDivergence?.code).toBe('SEMANTIC_AUDIT_NOT_INDEPENDENT');
  });
  it('finalization publishes only on the referee\'s ACCEPTED, and release refuses while rejected', () => {
    const plan = fs.readFileSync('server/services/planning/sessionPlanning.ts', 'utf8');
    expect(plan).toMatch(/instruction referee REJECTED \(first divergence at/);
    expect(fs.readFileSync('server/services/factory/release/plan.ts', 'utf8')).toContain('referee: refVerdict ?');
    // Release requires an independent semantic judgment (the campaign's independent review, whose bin carried the
    // verbatim intent); the planning evaluator's REJECTED blocks finalization.
    expect(fs.readFileSync('server/services/factory/release/plan.ts', 'utf8')).toContain('semanticRequired: true');
    expect(plan).toContain('instruction referee REJECTED the planning evaluator');
  });
});

describe('5. after a correction', () => {
  it('a superseded intent turns earlier work stale, which the referee rejects and reruns', () => {
    const gate = fs.readFileSync('server/services/intent/gate.ts', 'utf8');
    expect(gate).toMatch(/rerun = first\.code === 'STALE_INTENT'/);
    expect(gate).toContain('m.continuePlanning(ctx.goalId!)');
    expect(gate).toContain("checkId: 'INTENT_REFEREE'");
  });
});

describe('the planning evaluator is subordinate to the referee', () => {
  const input = { evaluatorGoalText: PLANNING_GOAL, evaluatorGoalSource: PLANNING_GOAL_SOURCE, suiteTarget: EVOLUTION_SUITES.find((s) => s.name === 'planningReliability')?.target ?? null, superseded: SUPERSEDED_READINESS, readinessCriteriaText: 'structural readiness' };
  it('accepts the evaluator applying the owner\'s definition of structural soundness', () => {
    expect(evaluatorConformance(input, planning as OwnerIntent)).toMatchObject({ verdict: 'ACCEPTED' });
  });
  it('rejects a numerical threshold, a definition that is not the owner\'s, or a superseded record left governing', () => {
    expect(evaluatorConformance({ ...input, suiteTarget: { accuracy: 0.9 } }, planning).firstDivergence?.code).toBe('EVALUATOR_NUMERIC_THRESHOLD');
    expect(evaluatorConformance({ ...input, evaluatorGoalText: 'Plans are good when they score 0.9.' }, planning).firstDivergence?.code).toBe('EVALUATOR_DEFINITION_NOT_OWNER');
    expect(evaluatorConformance({ ...input, superseded: [] }, planning).firstDivergence?.code).toBe('SUPERSEDED_NOT_EXCLUDED');
  });
});

/**
 * The glass balls' definitions (owner, 2026-12-05: planning-system release 05, research-system release 07), "Use the
 * permanent referee to enforce the original objectives and prevent further drift." Each definition is its own owner
 * intent beside its glass ball's goal: the goal keeps governing with the same digest, so nothing bound to it is
 * invalidated, and the definition is enforced by the referee's policies P15 and P16 at every transition.
 */
describe('the referee enforces the owner\'s definitions of GB1 and GB2', () => {
  const loop = currentVersion(chain('INT-PLANNING-LOOP'))!;
  const discovery = currentVersion(chain('INT-RESEARCH-DISCOVERY-ENGINE'))!;
  const research = currentVersion(chain('INT-RESEARCH-SYSTEM'))!;
  const release05 = fs.readFileSync('objectives/programs/planning-system/release-05.md', 'utf8');
  const release07 = fs.readFileSync('objectives/programs/research-system/release-07.md', 'utf8');
  const flat = (s: string) => s.replace(/\s+/g, ' ');

  it('registers both definitions verbatim as owner intents, and adds them without superseding any earlier owner words', () => {
    expect(loop.verbatim.startsWith('GB1 is not a collection of accepted plans.')).toBe(true);
    expect(release05).toContain(loop.verbatim);
    expect(discovery.verbatim.startsWith('GB2 is fundamentally an independent commercial')).toBe(true);
    expect(release07).toContain(discovery.verbatim);
    // The goals they define keep governing, unchanged: a published plan or a stamped research fragment stays current.
    expect(planning).toMatchObject({ version: 2, digest: '5ee846a62f1097c94d94be3e603f89f8e6094675bf35900105627d5fdf71e46a' });
    expect(research).toMatchObject({ version: 1, digest: '1e5ad32df3f043fb72ab5ca93b5f19248ee6658f85d63e500e80b36377701db9' });
    expect(research.verbatim).toContain('Do not invent revenue targets, spending limits or deadlines.');
    expect(planning.verbatim).toContain('structurally sound');
    // The policies quote the definitions they enforce.
    expect(flat(loop.verbatim)).toContain(POLICY.ACCEPTED_PLANS_NOT_LOOP.ownerText);
    expect(flat(discovery.verbatim)).toContain(POLICY.CASH_PLAN_NOT_DISCOVERY.ownerText);
    expect(GLASS_BALL_DEFINITION).toEqual({ 'INT-PLANNING-SYSTEM': 'INT-PLANNING-LOOP', 'INT-RESEARCH-SYSTEM': 'INT-RESEARCH-DISCOVERY-ENGINE' });
  });

  it('rejects a GB2 DONE claim that rests on a cash goal\'s accepted plan, under either research intent', () => {
    const claim = { kind: 'COMPLETION' as const, subject: 'RESEARCH_OUTCOME' as const, evidence: [{ kind: 'CASH_GOAL_PLAN_ACCEPTED' as const, ref: 'goal wst_a: plan accepted' }], producer: 'glass-ball evaluator', scope: { system: true, examples: ['wst_a', 'wst_b'] } };
    for (const g of [discovery, research]) {
      const v = refereeVerdict({ kind: 'DONE_CLAIM', ref: 'gb2', carries: headerOf(g), claim }, g);
      expect(v.verdict).toBe('REJECTED');
      expect(v.firstDivergence?.code).toBe('CASH_PLAN_AS_DISCOVERY');
    }
  });

  it('rejects GB2 readiness resting on GB1\'s loop or accepted plans, and accepts goal-free discovery with a cash plan set aside', () => {
    const ready = refereeVerdict({ kind: 'DONE_CLAIM', ref: 'gb2', carries: headerOf(discovery), claim: { kind: 'PROGRESS', subject: 'RESEARCH_OUTCOME', evidence: [{ kind: 'LOOP_ITERATION', ref: 'GB1 iteration' }, { kind: 'ACCEPTED_PLAN', ref: 'plan' }], producer: 'e' } }, discovery);
    expect(ready.divergences.map((d) => d.code)).toContain('CASH_PLAN_AS_DISCOVERY');
    const faithful = refereeVerdict({ kind: 'DONE_CLAIM', ref: 'gb2', carries: headerOf(discovery), claim: { kind: 'COMPLETION', subject: 'RESEARCH_OUTCOME', evidence: [{ kind: 'OUTCOME_OBSERVED', ref: 'openings discovered with no goal' }, { kind: 'CASH_GOAL_PLAN_ACCEPTED', ref: 'a plan one fed' }], producer: 'e' } }, discovery);
    expect(faithful.verdict).toBe('ACCEPTED');
  });

  it('rejects a GB1 claim resting on accepted plans without iterations of Brain\'s own loop', () => {
    const accepted = refereeVerdict({ kind: 'DONE_CLAIM', ref: 'gb1', carries: headerOf(planning), claim: { kind: 'PLANNER_READINESS', subject: 'PLANNER_READINESS', evidence: [{ kind: 'ACCEPTED_PLAN', ref: 'rev_3' }, { kind: 'ACCEPTED_PLAN', ref: 'rev_7' }, { kind: 'STRUCTURAL_CHECK', ref: 'rubric' }], producer: 'e' } }, planning);
    expect(accepted.verdict).toBe('REJECTED');
    expect(accepted.firstDivergence?.code).toBe('ACCEPTED_PLANS_AS_LOOP');
  });

  it('rejects a GB1 claim resting on Claude-written or session-dispatched plans standing in for the loop', () => {
    const session = refereeVerdict({ kind: 'DONE_CLAIM', ref: 'gb1', carries: headerOf(loop), claim: { kind: 'COMPLETION', subject: 'PLANNER_READINESS', evidence: [{ kind: 'SESSION_PLAN', ref: 'session revision' }, { kind: 'STRUCTURAL_CHECK', ref: 'check' }], producer: 'session' } }, loop);
    expect(session.firstDivergence).toMatchObject({ code: 'ACCEPTED_PLANS_AS_LOOP' });
    expect(session.firstDivergence?.detail).toContain('written or dispatched by a session');
    // Even beside loop iterations, a plan an assistant constructed does not stand in for Brain's loop.
    const assistant = refereeVerdict({ kind: 'DONE_CLAIM', ref: 'gb1', carries: headerOf(loop), claim: { kind: 'PLANNER_READINESS', subject: 'PLANNER_READINESS', plan: soundPlan({ producer: 'ASSISTANT' }), evidence: [{ kind: 'LOOP_ITERATION', ref: 'iteration' }], producer: 'session' } }, loop);
    expect(assistant.divergences.map((d) => d.code)).toContain('ACCEPTED_PLANS_AS_LOOP');
    const faithful = refereeVerdict({ kind: 'DONE_CLAIM', ref: 'gb1', carries: headerOf(loop), claim: { kind: 'PLANNER_READINESS', subject: 'PLANNER_READINESS', evidence: [{ kind: 'LOOP_ITERATION', ref: 'goal A: rejected rev_1 reconstructed' }, { kind: 'ACCEPTED_PLAN', ref: 'final plan' }], producer: 'e' } }, loop);
    expect(faithful.verdict).toBe('ACCEPTED');
  });

  it('the planning evaluator still applies the planning goal\'s structural soundness with no numerical threshold', () => {
    const input = { evaluatorGoalText: PLANNING_GOAL, evaluatorGoalSource: PLANNING_GOAL_SOURCE, suiteTarget: EVOLUTION_SUITES.find((s) => s.name === 'planningReliability')?.target ?? null, superseded: SUPERSEDED_READINESS, readinessCriteriaText: 'structural readiness' };
    expect(evaluatorConformance(input, planning).verdict).toBe('ACCEPTED');
  });
});
