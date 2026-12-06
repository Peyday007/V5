/**
 * The instruction-fidelity control plane, pure (§128, objectives/programs/instruction-fidelity/release-01.md):
 * the registry is the owner's words verbatim and its digests recompute; a tampered chain governs nothing; OWNER is a
 * textual test a model cannot pass with its own words; the historical regression corpus is refused and its valid
 * controls pass; the independent audit reads the owner's words first; the finish gate refuses stale and proxy DONE.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { describe, expect, it } from 'vitest';
import {
  auditIntent,
  bindingStates,
  headerOf,
  intentDigest,
  judgeClaim,
  nextIntentVersion,
  numbersIn,
  sentencesOf,
  structuralDefects,
  validateRequirement,
  verifyChain,
  type RequirementProposal,
} from '../server/domain/instructionFidelity.ts';
import { CORPUS, runCorpus, soundPlan } from '../server/domain/instructionFidelityCorpus.ts';
import { FIDELITY_INTENT, PLANNER_INTENT, chainsFromRegistry, envelopeIntent, readRegistry } from '../server/services/intent/registry.ts';
import { EXEMPTIONS_FILE, EXEMPTIONS_SHA256, exemptionKey, exemptionsOf, finishGate, loadExemptions, moneyGoalFixture, registryIntents, requirementAsk, type RequirementAsk } from '../scripts/intent.ts';
import { finalizationClaim, producerOf, readingOfRevision } from '../server/services/intent/planning.ts';
import type { GoalContract, PlanRevision } from '../server/domain/sessionPlanning.ts';

const { intents, problems, planner, fidelity, planningLoop, discovery } = registryIntents();
const governing = [...planner].sort((a, b) => b.version - a.version)[0]!;

describe('A. immutable owner intent', () => {
  it('the registry verifies: every version is verbatim in its pinned owner release file and its digest recomputes', () => {
    expect(problems).toEqual([]);
    expect(planner.map((i) => i.version)).toEqual([1, 2]);
    expect(fidelity?.version).toBe(1);
    const release = fs.readFileSync('objectives/programs/instruction-fidelity/release-01.md', 'utf8');
    // The owner's correction, preserved verbatim as the governing intent.
    expect(governing.verbatim).toContain('Brain must reliably produce structurally sound, executable and defensible plans across unfamiliar objectives.');
    expect(governing.verbatim).toContain('This current correction supersedes any record claiming that the owner defined planner readiness as accuracy ≥ 0.90.');
    expect(release).toContain(governing.verbatim);
    expect(governing.supersedesVersion).toBe(1);
    expect(governing.prevDigest).toBe(planner.find((i) => i.version === 1)!.digest);
    for (const i of intents) expect(i.actorKind).toBe('OWNER');
  });
  it('a model-written document cannot be an intent source, and a changed release file or text is refused', () => {
    const reg = readRegistry();
    const spec = structuredClone(reg);
    spec.intents[0]!.versions[1]!.source = 'docs/COMPLETION-SPEC.md';
    expect(chainsFromRegistry(spec).problems.join(' ')).toMatch(/not a preserved owner release file/);
    const edited = structuredClone(reg);
    edited.intents[0]!.versions[1]!.verbatim = edited.intents[0]!.versions[1]!.verbatim.replace('structurally sound', 'accuracy ≥ 0.90');
    expect(chainsFromRegistry(edited).problems.join(' ')).toMatch(/not in objectives\/programs\/instruction-fidelity\/release-01.md/);
    const pinned = structuredClone(reg);
    pinned.intents[0]!.versions[1]!.sourceSha256 = '0'.repeat(64);
    expect(chainsFromRegistry(pinned).problems.join(' ')).toMatch(/changed since it was pinned/);
  });
  it('a stored version edited after the fact breaks the chain and governs nothing', () => {
    expect(verifyChain(planner).ok).toBe(true);
    const tampered = planner.map((i) => (i.version === 2 ? { ...i, verbatim: i.verbatim.replace('Financial probability is not', 'Financial probability is') } : i));
    expect(verifyChain(tampered)).toMatchObject({ ok: false });
    expect(verifyChain(tampered).broken[0]!.reason).toMatch(/digest does not recompute/);
  });
  it('only an owner instruction creates a version', () => {
    expect(() => nextIntentVersion({ ...governing, actorKind: 'MODEL' as 'OWNER' }, null)).toThrow(/NOT_OWNER/);
    expect(intentDigest(governing)).toBe(governing.digest);
  });
});

describe('B. requirement provenance', () => {
  const base = (over: Partial<RequirementProposal>): RequirementProposal => ({ requirementId: 'R', intentId: PLANNER_INTENT, intentVersion: governing.version, classification: 'DERIVED', statement: 's', quotation: null, derivation: 'd', acceptanceEvidence: 'e', forbiddenSubstitutes: [], affectedComponents: ['c'], proposedBy: { kind: 'MODEL', id: 'm' }, ...over });
  it('OWNER is the owner\'s words verbatim; a model\'s paraphrase labelled OWNER is refused', () => {
    const q = 'Financial probability is not the definition of planner readiness.';
    expect(validateRequirement(base({ classification: 'OWNER', statement: q, quotation: q }), planner).governs).toBe(true);
    const para = validateRequirement(base({ classification: 'OWNER', statement: 'Readiness is not a probability.', quotation: q }), planner);
    expect(para.violations.map((v) => v.code)).toContain('OWNER_LABEL_ON_NON_OWNER_TEXT');
  });
  it('a requirement with no valid source, or on a superseded version, governs nothing', () => {
    expect(validateRequirement(base({ intentId: 'INT-NOPE' }), planner)).toMatchObject({ governs: false, validity: 'REFUSED' });
    expect(validateRequirement(base({ intentVersion: 1, quotation: 'Brain must take an owner’s objective through discovery' }), planner)).toMatchObject({ governs: false, validity: 'STALE' });
  });
  it('historical constraints and examples are recorded but never govern', () => {
    const d = validateRequirement(base({ classification: 'HISTORICAL', statement: 'the 10K goal had a $2,000 budget', criterion: { subject: 'GOAL_BUDGET', kind: 'VALUE', value: 2000 } }), planner);
    expect(d).toMatchObject({ accepted: true, governs: false });
  });
  it('reads numbers as the owner wrote them', () => {
    expect(numbersIn('$2,000 and 90% and ≥ 0.90 and $1')).toEqual([2000, 0.9, 0.9, 1]);
    expect(sentencesOf('- one.\n2. Two. Three')).toEqual(['one.', 'Two.', 'Three']);
  });
});

describe('D. the historical regression corpus', () => {
  const rows = runCorpus({ planner, fidelity: fidelity!, moneyGoal: moneyGoalFixture(), planningLoop, discovery });
  it('covers the fifteen mutations the owner listed and the valid controls', () => {
    expect(CORPUS.filter((c) => c.id.startsWith('MUT-'))).toHaveLength(15);
    expect(CORPUS.filter((c) => c.id.startsWith('CTRL-')).length).toBeGreaterThanOrEqual(3);
    // The glass balls' definitions (owner, 2026-12-05): each drift refused, and each faithful reading accepted.
    expect(CORPUS.filter((c) => c.id.startsWith('GB-')).map((c) => c.id)).toEqual(['GB-01', 'GB-02', 'GB-03', 'GB-04']);
    expect(CORPUS.filter((c) => /^CTRL-GB/.test(c.id)).map((c) => c.id)).toEqual(['CTRL-GB1', 'CTRL-GB2']);
  });
  it('a definition case run without its intent is a miss, never a pass', () => {
    const without = runCorpus({ planner, fidelity: fidelity!, moneyGoal: moneyGoalFixture() }).filter((r) => /GB/.test(r.id));
    expect(without.every((r) => !r.ok)).toBe(true);
  });
  for (const r of rows) {
    it(`${r.id} ${r.title} → ${r.expect}`, () => {
      expect({ id: r.id, got: r.got, codes: r.codes }).toMatchObject({ id: r.id, got: r.expect });
    });
  }
});

describe('C. precedence and invalidation', () => {
  it('artifacts bound to the superseded version are stale with the reason; history is kept', () => {
    const v1 = planner.find((i) => i.version === 1)!;
    const states = bindingStates([
      { id: 'b1', artifactKind: 'SPECIFICATION', artifactRef: 'COMPLETION-SPEC v1', intent: headerOf(v1), requirementIds: [], createdAt: '' },
      { id: 'b2', artifactKind: 'PLAN', artifactRef: 'final', intent: headerOf(governing), requirementIds: [], createdAt: '' },
      { id: 'b3', artifactKind: 'COMPLETION_CLAIM', artifactRef: 'x', intent: headerOf(governing), requirementIds: ['BAD'], createdAt: '' },
    ], planner, new Set(['BAD']));
    expect(states.map((s) => s.state)).toEqual(['STALE', 'CURRENT', 'STALE']);
    expect(states[0]!.reason).toMatch(/superseded by v2/);
    expect(states[2]!.reason).toMatch(/BAD/);
  });
  it('the registry records the 0.90-based planner-readiness artifacts against v1, so they are invalidated', () => {
    const reg = readRegistry();
    expect(reg.bindings.filter((b) => b.version === 1).map((b) => b.artifactKind)).toEqual(expect.arrayContaining(['SPECIFICATION', 'TEST', 'READINESS_RESULT', 'COMPLETION_CLAIM', 'FORECAST']));
  });
});

describe('E. the independent audit', () => {
  it('reads the owner\'s words first and reports omissions, additions, proxies, conflicts, weakening and unsupported completion', () => {
    const r = auditIntent({
      intent: governing,
      requirements: [
        { requirementId: 'A', intentId: PLANNER_INTENT, intentVersion: 2, classification: 'DERIVED', statement: 'Plans should ideally be sound.', quotation: 'Brain must reliably produce structurally sound, executable and defensible plans across unfamiliar objectives.', derivation: 'd', acceptanceEvidence: 'e', forbiddenSubstitutes: [], affectedComponents: ['x'], proposedBy: { kind: 'MODEL', id: 'm' } },
        { requirementId: 'B', intentId: PLANNER_INTENT, intentVersion: 2, classification: 'DERIVED', statement: 'readiness ≥ 0.9', quotation: 'This current correction supersedes any record claiming that the owner defined planner readiness as accuracy ≥ 0.90.', derivation: 'd', acceptanceEvidence: 'e', forbiddenSubstitutes: [], affectedComponents: ['y'], criterion: { subject: 'PLANNER_READINESS', kind: 'THRESHOLD', metric: 'accuracy', value: 0.9 }, proposedBy: { kind: 'MODEL', id: 'm' } },
      ],
      artifact: { kind: 'PLAN', ref: 'plan', components: [], plan: soundPlan({ steps: [] }) },
      completion: { kind: 'COMPLETION', subject: 'PLANNER_READINESS', intent: headerOf(governing), evidence: [{ kind: 'DEPLOYMENT', ref: 'deploy' }], producer: 'session' },
    });
    const kinds = new Set(r.findings.map((f) => f.kind));
    for (const k of ['OMITTED', 'PROXY_SUBSTITUTION', 'WEAKENED', 'UNSUPPORTED_COMPLETION'] as const) expect(kinds.has(k), k).toBe(true);
    expect(r.verdict).toBe('FAIL');
    expect(r.findings.find((f) => f.kind === 'PROXY_SUBSTITUTION')!.routeTo).toBe('y');
    expect(auditIntent.length).toBe(1); // one input object, and it has no field for an implementer's summary
  });
  it('passes a faithful set: OWNER requirements for every sentence and an outcome-evidenced completion', () => {
    const reqs = sentencesOf(governing.verbatim).map((s, i): RequirementProposal => ({ requirementId: `O${i}`, intentId: PLANNER_INTENT, intentVersion: 2, classification: 'OWNER', statement: s, quotation: s, derivation: null, acceptanceEvidence: 'production', forbiddenSubstitutes: [], affectedComponents: ['x'], proposedBy: { kind: 'OWNER', id: 'owner' } }));
    const r = auditIntent({ intent: governing, requirements: reqs, artifact: { kind: 'PLAN', ref: 'plan', components: [], plan: soundPlan() }, completion: { kind: 'COMPLETION', subject: 'PLAN_FINAL', intent: headerOf(governing), evidence: [{ kind: 'PRODUCTION_DEMONSTRATION', ref: 'live' }], producer: 'p' } });
    expect(r.findings).toEqual([]);
    expect(r.covered).toBe(r.ownerSentences);
  });
});

describe('F. integration points share the one gate', () => {
  it('the planning reading: a session-authored revision is ASSISTANT, and a missing chain link blocks finalization', () => {
    const contract = { terms: { ownerPhysicalWork: 'FORBIDDEN', exclusions: [] } } as unknown as GoalContract;
    const rev = {
      revisionId: 'rev', goalId: 'g', author: { kind: 'APP_SESSION', id: 's', model: null }, stance: 'EXECUTABLE', strategy: { title: 't', opportunityIds: ['o'], why: '' },
      alternatives: [{ title: 'a', why: 'b' }], steps: [
        { id: 'reach', kind: 'REACH', label: 'r', performer: 'BRAIN', costCents: 0, day: 1, dependsOn: null, evidence: ['card'] },
        { id: 'deliver', kind: 'DELIVER', label: 'd', performer: 'PROVIDER', costCents: 100, day: 3, dependsOn: 'reach', evidence: ['card'] },
        { id: 'collect', kind: 'COLLECT', label: 'c', performer: 'BRAIN', costCents: 0, day: 5, dependsOn: 'deliver', evidence: ['card'] },
      ],
      quantities: [], chain: [{ opportunityId: 'o', missing: ['CONVERSION'] }], validation: { proof: 'p', stop: [], continue: [] }, noPlan: null,
    } as unknown as PlanRevision;
    expect(producerOf(rev)).toBe('ASSISTANT');
    const ok = judgeClaim({ ...finalizationClaim(rev, contract, { checkProblems: 0, reviewPassed: true, qualifies: true }), intent: headerOf(governing) }, governing);
    expect(ok.verdict).toBe('PASS');
    expect(readingOfRevision(rev, contract, { checkProblems: 0, reviewPassed: true }).producer).toBe('ASSISTANT');
    const broken = { ...rev, chain: [{ opportunityId: 'o', missing: ['REACHABLE_BUYER', 'FULFILMENT'] }] } as PlanRevision;
    const refused = judgeClaim({ ...finalizationClaim(broken, contract, { checkProblems: 0, reviewPassed: true, qualifies: true }), intent: headerOf(governing) }, governing);
    expect(refused.verdict).toBe('REFUSE');
    expect(refused.violations.map((v) => v.code)).toContain('APPROVAL_AS_EVIDENCE');
    expect(structuralDefects(readingOfRevision(broken, contract, { checkProblems: 0, reviewPassed: true }), []).map((d) => d.detail).join(' ')).toMatch(/no payer.*no reach|no reach/);
  });
  it('every cycle calls the same gate: planning, research, engineering, Factory and the finish checker', () => {
    const calls: [string, string][] = [
      ['server/services/planning/sessionPlanning.ts', "operation: 'establish_contract'"],
      ['server/services/planning/sessionPlanning.ts', "planningContextFull(goalId)"],
      ['server/services/planning/sessionPlanning.ts', "operation: 'submit_revision'"],
      ['server/services/planning/sessionPlanning.ts', "operation: 'record_review'"],
      ['server/services/planning/sessionPlanning.ts', "operation: 'finalize_plan'"],
      ['server/services/planning/planningMeter.ts', "operation: 'planning_report'"],
      ['server/services/research/researchOperation.ts', "operation: 'research_funnel'"],
      ['server/services/research/researchOperation.ts', "operation: 'plan_handoff'"],
      ['server/services/research/researchOperation.ts', "operation: 'research_report'"],
      ['server/services/research/submission.ts', "operation: 'evidence_acceptance'"],
      ['server/services/research/packetRunner.ts', "operation: 'research_completion'"],
      ['server/repos/cashPortfolio.ts', "operation: 'opportunity_creation'"],
      ['server/mcp/engineeringTools.ts', "operation: 'engineering_preflight'"],
      ['server/services/factory/remote.ts', 'intent: envelopeIntent()'],
      ['server/services/factory/prompts.ts', '${intentSection()}'],
      ['server/services/factory/delivery.ts', "operation: 'factory_objective_finished'"],
      ['.claude/hooks/finish-job.mjs', "'scripts/intent.ts', 'finish-gate'"],
      ['server/services/planning/sessionPlanning.ts', 'auditAndRoute('],
      ['server/services/planning/sessionPlanning.ts', 'contractTermViolations('],
      ['scripts/engineering.ts', 'intent: envelopeIntent()'],
    ];
    for (const [file, needle] of calls) expect(fs.readFileSync(file, 'utf8').includes(needle), `${file} → ${needle}`).toBe(true);
    // One implementation: no second copy of the policies anywhere.
    expect(fs.readFileSync('server/services/intent/gate.ts', 'utf8')).toContain('judgeClaim(');
    expect(envelopeIntent().governing).toEqual(headerOf(governing));
    expect(envelopeIntent().policySource?.intentId).toBe(FIDELITY_INTENT);
  });
  it('the finish gate refuses a stale or proxy-based DONE, and accepts a production-evidenced one', () => {
    const v1 = planner.find((i) => i.version === 1)!;
    // Bound by its own words: a ledger whose requirements are the superseded version's sentences is stale.
    const stale = finishGate({ requirements: [{ id: 'R1', text: v1.verbatim, evidence: [{ kind: 'http' }] }] }, intents, []);
    expect(stale.verdict).toBe('REFUSE');
    expect(stale.refusals.join(' ')).toMatch(/STALE_INTENT/);
    expect(finishGate({ requirements: [], intent: { ...headerOf(governing), digest: 'f'.repeat(64) } }, intents, []).refusals.join(' ')).toMatch(/WRONG_DIGEST/);
    const proxy = finishGate({ requirements: [{ id: 'R1', text: '2. Verify production serves the release.', evidence: [{ kind: 'workflow' }, { kind: 'cmd', cmd: 'gh run view https://github.com/x/y/actions/runs/1' }] }] }, intents, []);
    expect(proxy.verdict).toBe('REFUSE');
    expect(proxy.refusals[0]).toMatch(/Software deployment is not owner-outcome completion/);
    // The ledger stores a command as `run`: a production proof read that way counts, a local test does not.
    // (release 02) A DONE claim bound to an owner intent is ACCEPTED only after an independent semantic judgment of it.
    const fid = intents.filter((i) => i.intentId === FIDELITY_INTENT).sort((a, b) => b.version - a.version)[0]!;
    const semantic = { session: 's', evaluator: 'independent', verdict: 'FAITHFUL' as const, divergence: null, readSummary: false, intent: headerOf(fid), at: '', proof: { transcript: 'agent-x.jsonl', readSource: true, readSummary: false, ranCommand: true } };
    const prodProof = { sessionId: 's', requirements: [{ id: 'R1', text: 'Verify production serves the release.', evidence: [{ kind: 'cmd', run: 'node scripts/intent-live-proof.mjs 1 x' }] }] };
    expect(finishGate(prodProof, intents, []).referee?.firstDivergence?.code).toBe('SEMANTIC_AUDIT_MISSING');
    expect(finishGate({ ...prodProof, semantic }, intents, []).verdict).toBe('PASS');
    expect(finishGate({ requirements: [{ id: 'R1', text: 'Verify production serves the release.', evidence: [{ kind: 'cmd', run: 'npx vitest run tests/x.test.ts' }] }] }, intents, []).verdict).toBe('REFUSE');
    // This assignment's own ledger binds to INT-INSTRUCTION-FIDELITY by its words.
    const own0 = { sessionId: 's', requirements: [{ id: 'R1', text: '- Software deployment is not owner-outcome completion.', evidence: [{ kind: 'http' }] }, { id: 'R2', text: '2. Verify production serves the release.', evidence: [{ kind: 'http' }] }] };
    const own = finishGate(own0, intents, []);
    expect(own.bound?.intentId).toBe(FIDELITY_INTENT);
    expect(own.verdict).toBe('REFUSE');
    expect(finishGate({ ...own0, semantic }, intents, []).verdict).toBe('PASS');
  });
});

describe('what a requirement asks for decides its evidence, not an isolated word (owner ruling 2026-12-03T20:16Z)', () => {
  // Exempt: refused by the keyword rule whatever their evidence, and judged non-demands by independent review.
  const exempt: [string, RequirementAsk][] = [
    ['7. Defer documentation-only production merges until\nthey can be included without unnecessary deployment\nactivity.', 'CONSTRAINT'],
    ['When the owner returns, provide: Distinguish production functionality, staged\nimplementation and unverified claims.', 'REPORT'],
    ['- What was independently demonstrated.', 'REPORT'],
    ['Avoid excessive production queries.', 'CONSTRAINT'],
    ['Use typecheck and the impacted tests while developing.', 'NONE'],
  ];
  // Strict, as before the correction: owner sentences, and every phrasing two independent reviews (2026-12-03) showed a
  // word rule exempting. A sentence nobody reviewed is never exempt, however it is worded.
  const strict: [string, RequirementAsk][] = [
    ['Reviewers must actively identify: Preserve existing production functionality and both glass-ball objectives.', 'PRODUCTION'],
    ['Verify production serves the release.', 'PRODUCTION'],
    ['Reviewers must actively identify: Verify that the work can resume after an\ninterruption using an authorized execution carrier\nthat survives the current session.', 'OPERATIONAL'],
    ['- Demonstrated continuation across independent sessions.', 'OPERATIONAL'],
    ['Demonstrate the actual intended engineering outcome.', 'OPERATIONAL'],
    ...[
      'Do not stop until production serves the release.', 'Do not declare it done without production evidence.', 'Never claim success without verifying production.',
      'Do not declare it done if production does not serve the release.', 'Stop only when it is live.', 'Do not rely on tests alone, verify on production.',
      'Do not merely merge — the fix must be live in production.', "Don't stop at a PR, get it live in production.", 'Avoid regressions: production must keep serving every goal.',
      'Never leave production broken.', 'Never let production stop serving the planner.', 'Do not deliberately disrupt production.', 'Do not take production offline.',
      'Provide a production deployment that serves the new planner.', 'Include the fix in production.', 'Show me the planner working in production.',
      'State, with production evidence, that the planner works.', 'List every route that production serves, and verify each one returns 200.',
      'Report when production serves the release.', 'Tell me once production serves the release.', '- Which production routes work.', '- Whether existing fixes reached production.',
      'Never skip the production deploy.', 'Do not skip the live demonstration.', 'Do not forget to deploy to production.', 'Do not delay the production release.',
      'Defer the docs merge and deploy the fix to production.', 'Report and fix any production errors.', 'List the production routes and deploy them.',
      'Do not declare done anything that does not work in production.', 'Do not ship anything that is not live.', '#1 Make the planner live on production.',
      'Report the production URL that serves the new planner.', 'Do not stop at a PR and get it live.', 'List the fixes – all live in production.',
      'Production acceptance: Avoid excessive production queries.',
    ].map((t): [string, RequirementAsk] => [t, 'PRODUCTION']),
    ...[
      'Report the demonstrated continuation across independent sessions.', '- Whether the release resumed correctly across sessions.', 'Never accept a claim that was not demonstrated.',
      'Whether the work resumed in a new session.', '- How the carrier resumes work after an interruption.',
      'Acceptance demonstration: - What was independently demonstrated.',
      // A lead-in the list never reviewed is part of the sentence (third review, 2026-12-03): no collision.
      'Show on the deployed site: What outcomes were demonstrated.', 'Demo on fly.dev: - What has been directly demonstrated.',
      'Instead of reporting, show it working: What was independently demonstrated.',
    ].map((t): [string, RequirementAsk] => [t, 'OPERATIONAL']),
    ['Ensure the opposite of this old rule: Do not integrate them into production yet.', 'PRODUCTION'],
  ];
  it.each([...exempt, ...strict])('%s → %s', (text, ask) => expect(requirementAsk(text)).toBe(ask));

  it('uses the exemption list only at its reviewed digest', () => {
    expect(createHash('sha256').update(fs.readFileSync(EXEMPTIONS_FILE)).digest('hex')).toBe(EXEMPTIONS_SHA256);
    expect(exemptionsOf().problem).toBeNull();
    // A list one byte different exempts nothing and says so; a missing one too (re-verification, 2026-12-03).
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exempt-'));
    const changed = path.join(dir, 'list.json');
    fs.writeFileSync(changed, fs.readFileSync(EXEMPTIONS_FILE, 'utf8') + '\n');
    const read = loadExemptions(changed);
    expect(read.map.size).toBe(0);
    expect(read.problem).toMatch(/differs from its reviewed digest/);
    expect(loadExemptions(path.join(dir, 'absent.json')).problem).toMatch(/missing/);
    expect(loadExemptions(EXEMPTIONS_FILE).map.size).toBe(34);
  });

  it('exempts only reviewed sentences: each entry carries its review, and none is a sentence the reviews held strict', () => {
    const { exemptions } = JSON.parse(fs.readFileSync(EXEMPTIONS_FILE, 'utf8')) as { exemptions: { text: string; ask: string; why: string }[] };
    expect(exemptions.length).toBeLessThan(40);
    for (const e of exemptions) {
      expect(e.why.trim().length, e.text).toBeGreaterThan(20);
      expect(requirementAsk(e.text), e.text).toBe(e.ask);
    }
    const keys = new Set(exemptions.map((e) => exemptionKey(e.text)));
    for (const [t] of strict) expect(keys.has(exemptionKey(t)), t).toBe(false);
  });

  it('the finish gate exempts reviewed sentences only, and adds no kind of evidence', () => {
    // Only the evidence refusals: a sentence that binds to a registered intent also asks the referee, which is tested above.
    const gate = (reqs: { text: string; evidence: { kind: string; run?: string }[] }[]) => {
      const g = finishGate({ requirements: reqs.map((r, i) => ({ id: `R${i + 1}`, ...r })) }, intents, []);
      return { refusals: g.refusals.filter((x) => !x.startsWith('REFEREE')) };
    };
    const tests = [{ kind: 'cmd', run: 'npx vitest run tests/x.test.ts' }];
    const records = [{ kind: 'cmd', run: 'git fetch -q origin engineering-trial-records' }];
    const probe = { text: 'Verify production serves the release.', evidence: [{ kind: 'http' }] };
    expect(gate([{ text: '7. Defer documentation-only production merges until they can be included without unnecessary deployment activity.', evidence: tests }, probe]).refusals).toEqual([]);
    expect(gate([{ text: '- What was independently demonstrated.', evidence: [{ kind: 'file' }] }, probe]).refusals).toEqual([]);
    expect(gate([{ text: '- Demonstrated continuation across independent sessions.', evidence: tests }, probe]).refusals.join(' ')).toMatch(/R1: asks for a behaviour demonstrated in operation/);
    expect(gate([{ text: '- Demonstrated continuation across independent sessions.', evidence: records }, probe]).refusals.join(' ')).toMatch(/R1: asks for a behaviour demonstrated in operation/);
    expect(gate([{ text: 'Verify production serves the release.', evidence: records }]).refusals.join(' ')).toMatch(/R1: asks for a production\/live outcome/);
    expect(gate([{ text: 'Demonstrate the actual intended engineering outcome.', evidence: [] }]).refusals).toContain('the assignment asks for a production outcome and no requirement carries production evidence');
  });
});

describe('the live contract drift (production, starter goal contract v3, 2026-12-01)', () => {
  it('refuses a $1 stand-in target and $2,000 / $300 limits carried over from another goal, even when a goal title repeats them', async () => {
    const { contractTermViolations } = await import('../server/domain/instructionFidelity.ts');
    const terms = { targetCents: 100, totalSpendCapCents: 200_000, preProofSpendCapCents: 30_000, windowDays: null };
    const explanations = {
      targetCents: "The owner set no revenue target. Brain's planner needs a positive amount to plan against",
      totalSpendCapCents: "The owner's established limit: $2,000 total spending, including fees",
      preProofSpendCapCents: "The owner's established limit: $300 before proof.",
    };
    const words = 'Starter operating plan: select a strong, actionable offer we can begin pursuing now and collect the first customer payment, at least $1 of profit. $2,000 total, $300 before proof.';
    const v = contractTermViolations(terms, words, explanations);
    expect(v.map((x) => x.code).sort()).toEqual(['HISTORICAL_AS_CURRENT', 'HISTORICAL_AS_CURRENT', 'PLACEHOLDER_AS_REQUIREMENT']);
    // The owner stating the figures for this goal, with no stand-in explanation, is accepted.
    expect(contractTermViolations({ targetCents: 300_000, totalSpendCapCents: 50_000, preProofSpendCapCents: 20_000, windowDays: 30 }, 'Collect $3,000 in customer payments within 30 days, $500 total, $200 before paid proof.', {})).toEqual([]);
  });
  it('a bound the owner states ("no more than $300") is the owner\'s limit, never a figure ruled out (production 2026-12-02)', async () => {
    // The starter goal stored a $300 pre-proof cap from these words; the contract gate demanded it and the fidelity
    // check refused it as "not stated", so no contract could be stated at all. Permanent regression case.
    const { contractTermViolations, negatesNumber } = await import('../server/domain/instructionFidelity.ts');
    const words = 'Produce a starter plan to get a first paying client for remote grant-writing support for small nonprofits, using no more than $300 before the first client pays and no physical work by the owner.';
    expect(contractTermViolations({ targetCents: null, totalSpendCapCents: null, preProofSpendCapCents: 30_000, windowDays: null }, words)).toEqual([]);
    for (const s of ['Spend not more than $300.', 'Do not exceed $300 before proof.', 'Never spend more than $300.', 'Costs not to exceed $300.']) expect(negatesNumber(s, 300)).toBe(false);
    // A real negation still rules the figure out.
    expect(negatesNumber('Do not use the $300 limit from the other goal.', 300)).toBe(true);
    expect(negatesNumber('This supersedes any record claiming accuracy ≥ 0.90.', 0.9)).toBe(true);
  });
  it('Brain corrects a drifted contract on the goal\'s continuation, before the work resumes', () => {
    const src = fs.readFileSync('server/services/planning/sessionPlanning.ts', 'utf8');
    expect(src).toContain('await correctContractDrift(goalId)');
    expect(src).toMatch(/condens\|summar/);
  });
});

describe('G. structural readiness has no numerical planner threshold', () => {
  it('neither the suite, nor the readiness criteria, nor the completion spec\'s authority carry "accuracy ≥ 0.90" as readiness', async () => {
    const { EVOLUTION_SUITES } = await import('../server/domain/evolutionSuites.ts');
    expect(EVOLUTION_SUITES.find((s) => s.name === 'planningReliability')!.target).toBeNull();
    expect(fs.readFileSync('server/domain/planningCycle.ts', 'utf8')).not.toMatch(/accuracy >= 0\.9|PLANNER_RELIABILITY/);
    expect(fs.readFileSync('docs/COMPLETION-SPEC.md', 'utf8').slice(0, 1500)).toMatch(/SUPERSEDED as the definition of planner readiness/);
  });
});
