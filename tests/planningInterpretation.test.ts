/**
 * Requirement interpretation and grounded blockers (owner's brief, 2026-11-29): Brain invented prerequisites, read
 * different wording as a different requirement, and turned missing evidence or its own software limits into claims
 * that a business cannot work. These are behavioural controls on the existing planner and checker — the real word
 * reader, the real quant engine and the real exact-execution forecast — never on instructions.
 *
 * A passing control here proves the software decides as specified on controlled fixtures. It is not evidence that any
 * business will sell, and no probability below is a commercial probability of a real plan.
 */
import { describe, expect, it } from 'vitest';
import {
  BLOCKER_BASES,
  CHECK_BASIS,
  MISSING_EVIDENCE_NOTE,
  SOFTWARE_LIMIT_NOTE,
  blockerOutcome,
  checkRevision,
  claimsCommercialFailure,
  contractChanges,
  contractDigest,
  contractMismatches,
  financialQualification,
  funnelStageOfClaim,
  grounded,
  requiredProbabilityOf,
  revisionDigest,
  sameTerms,
  wordMismatches,
  type BrainFacts,
  type ContractTerms,
  type PlanRevisionInput,
} from '../server/domain/sessionPlanning.ts';
import { evaluateRevision, type RevisionEvaluation } from '../server/services/planning/revisionForecast.ts';
import { readContractTerms } from '../server/services/planning/sessionPlanning.ts';
import { readObjective } from '../server/services/industry/construction/intent.ts';
import { readRate } from '../server/services/quant/knowledge.ts';
import { reconstruct } from '../server/services/quant/reconstruct.ts';
import { estimateInput } from '../server/services/cash/goalScenario.ts';
import { exclusionsIn } from '../server/services/cash/exclusions.ts';
import type { Observation, QuantityNode } from '../server/domain/quant.ts';
import { fixture, fixed } from './fixtures/revisionForecast.ts';

const NOW = new Date('2026-11-29T00:00:00Z');
type Fixture = ReturnType<typeof fixture>;

/** Re-bind the fixture's revision to its (possibly edited) contract, as the service does on every submission. */
function rebind(f: Fixture): Fixture {
  f.contract.digest = contractDigest(f.contract);
  f.r.contractDigest = f.contract.digest;
  return f;
}
const evaluate = (f: Fixture, worlds = 500): RevisionEvaluation => evaluateRevision({ revision: f.r, digest: revisionDigest(f.r), contract: f.contract, model: f.model, required: 0.9, worlds });
function qualify(f: Fixture, e: RevisionEvaluation = evaluate(f)) {
  const digest = revisionDigest(f.r);
  return financialQualification({ revision: { ...f.r, digest }, check: { digest, problems: [], trace: { collectedInWindowCents: f.contract.terms.targetCents ?? 0 }, brain: { completed: true, error: null, financial: { ...e.financial, gaps: e.gaps, grounds: e.grounds }, revisionEvaluation: e } }, targetCents: f.contract.terms.targetCents, required: 0.9 });
}
const basesOf = (e: RevisionEvaluation) => (e.grounds ?? []).map((g) => g.basis);

/** Sized comparable observations of a rate, measured in four other populations than the plan's buyer (no own sales). */
function comparableRate(key: 'respond' | 'close', successes: number, trials: number, material: string[] = ['service']) {
  const context = { service: 'bookkeeping-cleanup', segment: 'dental', region: 'us' };
  const obs = (id: string, segment: string): Observation => ({ id, value: { kind: 'COUNT', successes, trials }, context: { ...context, segment }, lineage: [id], source: { kind: 'URL', ref: `https://comparable.example/${id}` }, measures: key === 'respond' ? 'prospects contacted who replied with interest' : 'interested buyers who bought' });
  const node: QuantityNode = { key, label: key, unit: 'share', kind: 'RATE', min: 0, max: 1, context, material, observations: ['veterinary', 'optometry', 'physiotherapy', 'chiropractic'].map((segment) => obs(`${key}-${segment}`, segment)) };
  return reconstruct({ nodes: [node] }, key, NOW).estimates[key]!;
}

/** The patch's positive control with its demand rates replaced by justified COMPARABLE engine estimates. */
function comparableFixture(over: { respond?: [number, number]; close?: [number, number]; material?: string[] } = {}): Fixture {
  const f = fixture();
  const one = f.model.legs[0]!.model;
  const [rs, rt] = over.respond ?? [2_000, 20_000];
  const [cs, ct] = over.close ?? [1_000, 2_000];
  one.respond = estimateInput(comparableRate('respond', rs, rt, over.material));
  one.close = estimateInput(comparableRate('close', cs, ct, over.material));
  return f;
}

// ---------------------------------------------------------------------------------------------------------- (a)

describe('(a) equivalent wording is one requirement', () => {
  const WORDS_A = 'Collect $10,000 in customer cash within 30 days. $1,000 total, fees included. $300 before paid proof. No owner physical work. No Upwork or public freelance bidding.';
  const WORDS_B = 'Goal: $10,000 of collected customer payments in 30 days. Maximum TOTAL spending: $1,000, including payment-processing fees. Maximum cumulative spending before proof of demand: $300. The owner does no physical work. No Upwork or public freelance bidding.';

  it('two wordings of the owner\'s goal read as equal terms: total cap, pre-proof cap, window, owner work and the exclusion', async () => {
    const a = await readContractTerms(WORDS_A, NOW);
    const b = await readContractTerms(WORDS_B, NOW);
    expect(a).toEqual(b);
    expect(a).toMatchObject({ targetCents: 1_000_000, currency: 'USD', windowDays: 30, totalSpendCapCents: 100_000, preProofSpendCapCents: 30_000, ownerPhysicalWork: 'FORBIDDEN', exclusions: ['FREELANCE_BIDDING'] });
    // The reader under it: "$1,000 total, fees included" and "$300 before paid proof" were unplaced figures before.
    expect(readObjective(WORDS_A, NOW)).toMatchObject({ capitalCeiling: 1000, beforeProof: 300, unread: [] });
    // A target written with "total" is still the target, not a spending limit.
    expect(readObjective('Collect $10,000 in total within 30 days.', NOW)).toMatchObject({ amount: 10000, capitalCeiling: null });
  });

  it('equal terms give the same check and the same qualification decision, whichever words they came from', async () => {
    const decide = async (words: string) => {
      const read = await readContractTerms(words, NOW);
      const f = fixture();
      f.contract.words = words;
      f.contract.terms = { ...f.contract.terms, ...read, metric: 'COLLECTED_CASH', exposureCapCents: 100_000, exclusions: read.exclusions ?? [] } as ContractTerms;
      // The owner's $10,000 / $1,000 / $300 figures. The plan proves demand on day 14 (first payment day 10), so only
      // its $100 contacting cost is spent before proof, inside the $300; the collection fee falls after it.
      f.r.proofDay = 14;
      rebind(f);
      const problems = checkRevision(f.contract, f.r, null, '2026-11-29').map((p) => p.code).sort();
      const q = qualify(f);
      return { terms: f.contract.terms, digest: f.contract.digest, problems, qualifies: q.qualifies, reasons: q.reasons };
    };
    const a = await decide(WORDS_A);
    const b = await decide(WORDS_B);
    expect(sameTerms(a.terms, b.terms)).toBe(true);
    expect(a.digest).not.toBe(b.digest); // the words themselves are kept, verbatim
    expect(a.problems).toEqual(b.problems);
    expect(a.qualifies).toBe(b.qualifies);
    expect(a.reasons).toEqual(b.reasons);
    expect(a.reasons).toEqual([]);
    expect(a.qualifies).toBe(true);
  }, 30_000);

  it('a contract that contradicts the owner\'s words, or drops a stored exclusion, is refused unless explained', async () => {
    const read = await readContractTerms(WORDS_A, NOW);
    const f = fixture();
    const terms: ContractTerms = { ...f.contract.terms, preProofSpendCapCents: 30_000, totalSpendCapCents: 200_000, exclusions: [] };
    expect(wordMismatches(terms, read, {}).join(' ')).toMatch(/totalSpendCapCents: the owner's words state 100000/);
    expect(wordMismatches(terms, read, {}).join(' ')).toMatch(/exclude FREELANCE_BIDDING/);
    expect(wordMismatches(terms, read, { totalSpendCapCents: 'owner raised it in a later message', exclusions: 'owner lifted it' })).toEqual([]);
    const stored = { targetCents: 1_000_000, currency: 'USD', windowDays: 30, capitalCeilingCents: 100_000, capitalBeforeProofCents: 30_000, hoursCeiling: null, exclusions: ['FREELANCE_BIDDING'], ownerPhysicalWork: 'FORBIDDEN' as const, requiredProbability: 0.9 };
    const mine = { ...f.contract.terms, preProofSpendCapCents: 30_000, exclusions: [] };
    expect(contractMismatches(mine, stored, {}).join(' ')).toMatch(/stored goal excludes FREELANCE_BIDDING/);
    expect(contractMismatches({ ...mine, exclusions: ['FREELANCE_BIDDING'], ownerPhysicalWork: 'UNSTATED' }, stored, {}).join(' ')).toMatch(/forbids owner physical work/);
    expect(contractMismatches({ ...mine, exclusions: ['FREELANCE_BIDDING'] }, stored, {})).toEqual([]);
  });

  it('a later change is recorded explicitly, and the required probability is never lowered', () => {
    const f = fixture();
    const next = { ...f.contract.terms, totalSpendCapCents: 80_000 };
    expect(contractChanges(f.contract.terms, next, {})).toEqual([{ term: 'totalSpendCapCents', from: 100_000, to: 80_000, why: null }]);
    expect(contractChanges(f.contract.terms, next, { totalSpendCapCents: 'owner cut the budget' })[0]!.why).toBe('owner cut the budget');
    expect(contractChanges(f.contract.terms, { ...f.contract.terms, exclusions: [] }, {})).toEqual([]);
    // max(RECOMMENDATION_POLICY.requiredProbability, any higher configured requirement) — and the qualification reads it.
    expect(requiredProbabilityOf(0.9, 0.95, null)).toBe(0.95);
    expect(requiredProbabilityOf(0.9, 0.5, undefined)).toBe(0.9);
    const stored = { targetCents: null, currency: null, windowDays: null, capitalCeilingCents: null, capitalBeforeProofCents: null, hoursCeiling: null, requiredProbability: 0.95 };
    expect(contractMismatches({ ...f.contract.terms, requiredProbability: 0.9 }, stored, {}).join(' ')).toMatch(/never lowered/);
    const e = evaluate(f);
    expect(e.financial.probability!.lowerBound).toBeLessThan(0.999_999);
    const digest = revisionDigest(f.r);
    const strict = financialQualification({ revision: { ...f.r, digest }, check: { digest, problems: [], trace: { collectedInWindowCents: 1_000_000 }, brain: { completed: true, error: null, financial: e.financial } }, targetCents: 1_000_000, required: requiredProbabilityOf(0.9, 0.999_999) });
    expect(strict.required).toBe(0.999_999);
    expect(strict.qualifies).toBe(false);
    expect(strict.blockers.find((b) => /lower bound/.test(b.detail))?.basis).toBe('ADVERSE_EVIDENCE');
  });

  it('the owner\'s exclusion is structured and enforced by the checker, never left as prose', () => {
    expect(exclusionsIn('no Upwork/public freelance bidding')).toEqual(['FREELANCE_BIDDING']);
    const f = rebind(fixture());
    f.contract.terms.exclusions = ['FREELANCE_BIDDING'];
    rebind(f);
    const brain: BrainFacts = { admittedOpportunityIds: ['o'], integrity: [], completed: true, error: null, ownerExcluded: { o: 'FREELANCE_BIDDING' }, excludedSteps: { reach: 'FREELANCE_BIDDING' } };
    const problems = checkRevision(f.contract, f.r, brain, '2026-11-29').filter((p) => p.code === 'OWNER_EXCLUSION');
    expect(problems.map((p) => p.at).sort()).toEqual(['o', 'reach']);
    expect(problems.every((p) => p.basis === 'OWNER_CONSTRAINT')).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------- (b)

describe('(b) a meaningful change to budget, timing, owner work or evidence changes the decision', () => {
  it('the supported plan qualifies; each change refuses it on the right ground', () => {
    expect(qualify(fixture()).qualifies).toBe(true);
    const budget = rebind(fixture()); budget.contract.terms.totalSpendCapCents = 40_000; rebind(budget);
    expect(checkRevision(budget.contract, budget.r, null, '2026-11-29').find((p) => p.code === 'TOTAL_SPEND_OVER')?.basis).toBe('OWNER_CONSTRAINT');
    expect(basesOf(evaluate(budget))).toContain('OWNER_CONSTRAINT');
    expect(qualify(budget).qualifies).toBe(false);

    const timing = fixture(); timing.contract.terms.windowDays = 18; rebind(timing);
    const t = evaluate(timing);
    expect(t.financial.status).toBe('CANDIDATE_ONLY');
    expect(t.grounds!.find((g) => /invalid execution dates/.test(g.detail))?.basis).toBe('OWNER_CONSTRAINT');

    const owner = fixture(); owner.contract.terms.ownerHoursPerWeek = 0; rebind(owner);
    owner.r.steps.push({ id: 'call', kind: 'OTHER', label: 'owner calls each buyer', performer: 'OWNER', day: 2, costCents: 0, dependsOn: null, evidence: ['q'], ownerHours: 5 });
    expect(checkRevision(owner.contract, owner.r, null, '2026-11-29').find((p) => p.code === 'OWNER_HOURS_OVER')?.basis).toBe('OWNER_CONSTRAINT');

    const evidence = fixture(); evidence.model.legs[0]!.executionSuccess = null;
    const ev = evaluate(evidence);
    expect(ev.financial.status).toBe('CANDIDATE_ONLY');
    expect(ev.grounds!.find((g) => /executionSuccess/.test(g.detail))?.basis).toBe('MISSING_EVIDENCE');
  }, 30_000);
});

// ---------------------------------------------------------------------------------------------------------- (c)

describe('(c) justified comparable evidence qualifies without the owner\'s own sales', () => {
  it('COMPARABLE reply and close estimates from other sized populations carry the exact-execution forecast to acceptance', () => {
    const f = comparableFixture();
    const one = f.model.legs[0]!.model;
    expect(one.respond.inferred?.tier).toBe('COMPARABLE');
    expect(one.close.inferred?.tier).toBe('COMPARABLE');
    // Not this Brain's own record: the provenance is the engine's transferred evidence.
    expect(one.close.provenance).toBe('EVIDENCE');
    const e = evaluate(f, 800);
    expect(e.gaps).toEqual([]);
    expect(e.financial.status).toBe('ACCEPTED');
    expect(e.financial.probability!.lowerBound).toBeGreaterThanOrEqual(0.9);
    const q = qualify(f, e);
    expect(q).toMatchObject({ qualifies: true, outcome: 'QUALIFIES', commercialFailure: false, blockers: [] });
  }, 60_000);

  it('the final forecast keeps each input\'s tier, sources, material-difference trace and uncertainty', () => {
    const f = comparableFixture();
    const e = evaluate(f, 500);
    const close = e.legs[0]!.inputs!.find((x) => x.field === 'close')!;
    expect(close.tier).toBe('COMPARABLE');
    expect(close.sources).toEqual(expect.arrayContaining(['URL:https://comparable.example/close-veterinary', 'URL:https://comparable.example/close-optometry']));
    expect(close.trace.length).toBeGreaterThan(0);
    expect(close.p10!).toBeLessThan(close.p90!);
    expect(close.contested).toBeNull();
    // The comparable trace states the populations differ and how that was carried, not hidden.
    expect(close.trace.join(' ')).toMatch(/segment|comparable|differ/i);
  }, 30_000);

  it('no code path imposes an own-sales prerequisite: the transfer checker\'s refusal says so, and the volume basis offers comparables', async () => {
    const { checkRevision: check } = await import('../server/domain/sessionPlanning.ts');
    const f = rebind(fixture());
    f.r.quantities = [{ name: 'buyer conversion', status: 'ESTIMATE', value: 0.5, unit: 'share', sources: ['s'], needs: null }];
    f.r.sources = [{ id: 's', url: 'https://comparable.example/close-veterinary', dated: '2026-11-01', claim: '1,000 of 2,000 interested buyers bought', population: 'veterinary practices', matchesBuyer: false }];
    const transfer = check(f.contract, f.r, null, '2026-11-29').find((p) => p.code === 'EVIDENCE_TRANSFER')!;
    expect(transfer.detail).toMatch(/does not require our own sales/);
    expect(transfer.basis).toBe('MISSING_EVIDENCE');
  });
});

// ---------------------------------------------------------------------------------------------------------- (d)

describe('(d) unsupported estimates and misleading comparisons cannot qualify', () => {
  it('an unsized benchmark is not a distribution', () => {
    const f = fixture();
    f.model.legs[0]!.model.close = { ...fixed(0.5), note: 'industry benchmark: about half close' };
    const e = evaluate(f);
    expect(e.financial.status).toBe('CANDIDATE_ONLY');
    expect(e.grounds!.find((g) => /no stated sample/.test(g.detail))?.basis).toBe('MISSING_EVIDENCE');
  });

  it('a reply rate is never read or presented as a close rate, and an unanswered message is never a refusal', () => {
    // The quant reader: a reply sentence is not a close observation, and a no-reply count is neither rate.
    expect(readRate('Cold email to practice managers: 120 of 2,000 replied (6%).', 'close')).toBeNull();
    expect(readRate('300 of 400 emails got no reply.', 'respond')).toBeNull();
    expect(readRate('300 of 400 emails got no reply.', 'close')).toBeNull();
    expect(readRate('Cold email to practice managers: 120 of 2,000 replied (6%).', 'respond')).toEqual({ kind: 'COUNT', successes: 120, trials: 2_000 });
    expect(funnelStageOfClaim('120 of 2,000 replied')).toBe('REPLIED');
    expect(funnelStageOfClaim('300 of 400 emails got no reply')).toBe('NO_REPLY');
    // The checker: a purchase rate resting on reply counts, and refusals counted from silence, are refused.
    const f = rebind(fixture());
    f.r.quantities = [
      { name: 'close rate', status: 'EVIDENCED', value: 0.06, unit: 'share', sources: ['reply'], needs: null },
      { name: 'refusal rate', status: 'EVIDENCED', value: 0.75, unit: 'share', sources: ['silence'], needs: null },
      { name: 'reply rate', status: 'EVIDENCED', value: 0.06, unit: 'share', sources: ['reply'], needs: null },
    ];
    f.r.sources = [
      { id: 'reply', url: 'https://x.example/r', dated: '2026-11-01', claim: '120 of 2,000 replied', population: 'dental practices', matchesBuyer: true },
      { id: 'silence', url: 'https://x.example/s', dated: '2026-11-01', claim: '300 of 400 emails got no reply', population: 'dental practices', matchesBuyer: true },
    ];
    const funnel = checkRevision(f.contract, f.r, null, '2026-11-29').filter((p) => p.code === 'FUNNEL_STAGE_MISMATCH');
    expect(funnel.map((p) => p.at).sort()).toEqual(['close rate', 'refusal rate']);
    expect(funnel.find((p) => p.at === 'refusal rate')!.detail).toMatch(/no reply is not a refusal/);
    // A source that states it counts purchases supports a purchase rate.
    f.r.sources[0] = { ...f.r.sources[0]!, stage: 'ORDERED', claim: '60 of 1,000 interested buyers ordered' };
    expect(checkRevision(f.contract, f.r, null, '2026-11-29').filter((p) => p.code === 'FUNNEL_STAGE_MISMATCH').map((p) => p.at)).toEqual(['refusal rate']);
  });

  it('a material population mismatch the engine cannot transfer leaves the rate unestablished', () => {
    // Segment is declared material and every comparable was measured in another segment: refused, not discounted in.
    const f = comparableFixture({ material: ['service', 'segment'] });
    expect(f.model.legs[0]!.model.close.inferred?.justified ?? false).toBe(false);
    const e = evaluate(f);
    expect(e.financial.status).toBe('CANDIDATE_ONLY');
    expect(e.grounds!.some((g) => g.basis === 'MISSING_EVIDENCE' && /o: /.test(g.detail))).toBe(true);
  });

  it('an author\'s own estimate the steps rest on enters the calculation through Brain\'s inference or is named, never silently dropped', () => {
    const f = fixture();
    f.r.quantities = [{ name: 'q_close', status: 'ESTIMATE', value: 0.9, unit: 'share', sources: ['s'], needs: null }];
    f.r.steps[0]!.evidence = ['q_close'];
    const e = evaluate(f);
    expect(e.financial.status).toBe('CANDIDATE_ONLY');
    expect(e.grounds!.find((g) => /q_close is the author's own estimate/.test(g.detail))?.basis).toBe('MISSING_EVIDENCE');
  });
});

// ---------------------------------------------------------------------------------------------------------- (e)

describe('(e) every blocker carries its ground and the matching response', () => {
  it('every check code has a ground, and every raised problem carries one', () => {
    for (const basis of Object.values(CHECK_BASIS)) expect(BLOCKER_BASES).toContain(basis);
    const f = rebind(fixture());
    f.r.stance = 'NO_PLAN'; f.r.noPlan = null; f.r.truncated = true;
    for (const p of checkRevision(f.contract, f.r, { admittedOpportunityIds: [], integrity: [{ rule: 'X', detail: 'y' }], completed: false, error: 'boom' }, '2026-11-29')) expect(BLOCKER_BASES).toContain(p.basis);
    const failed = checkRevision(f.contract, f.r, { admittedOpportunityIds: [], integrity: [], completed: false, error: 'boom' }, '2026-11-29').find((p) => p.code === 'BRAIN_CHECK_FAILED')!;
    expect(failed.basis).toBe('SOFTWARE_LIMITATION');
  });

  it('missing data is MISSING_EVIDENCE answered by research, never a commercial failure', () => {
    const f = fixture(); f.model.legs[0]!.fees = null;
    const q = qualify(f);
    expect(q.blockers.find((b) => /paymentFees/.test(b.detail))?.basis).toBe('MISSING_EVIDENCE');
    expect(q.blockers.find((b) => /paymentFees/.test(b.detail))?.response).toBe('RESEARCH_OR_INFER');
    expect(q.outcome).toBe('RESEARCH_OR_INFER');
    expect(q.commercialFailure).toBe(false);
  });

  it('adverse evidence cites the record it rests on, and one citing nothing is only missing evidence', () => {
    const f = fixture(); f.model.legs[0]!.capacity!.orders = 1;
    const g = evaluate(f).grounds!.find((x) => /deliveryCapacity/.test(x.detail))!;
    expect(g).toMatchObject({ basis: 'ADVERSE_EVIDENCE', response: 'REVISE_OR_REBUT_EVIDENCE', evidence: ['o:deliveryCapacity'] });
    expect(qualify(f).commercialFailure).toBe(true);
    expect(grounded('ADVERSE_EVIDENCE', 'buyers will not pay', [])).toMatchObject({ basis: 'MISSING_EVIDENCE', response: 'RESEARCH_OR_INFER' });
  });

  it('a software limitation is worded as a model-support limit and is never reported as a commercial failure', () => {
    for (const mutate of [
      (f: Fixture) => { f.model.legs[0]!.model.capital = fixed(300); },
      (f: Fixture) => { f.r.cash.push({ day: 1, kind: 'COMMIT', label: 'deposit', amountCents: 1, stepId: 'reach' }); },
      (f: Fixture) => { (f.model.legs[0]!.model as { deposit?: unknown }).deposit = { share: 0.5 }; },
    ]) {
      const f = fixture(); mutate(f);
      const e = evaluate(f);
      const limit = e.grounds!.filter((g) => g.basis === 'SOFTWARE_LIMITATION');
      expect(limit.length).toBeGreaterThan(0);
      for (const g of limit) { expect(g.detail).toContain(SOFTWARE_LIMIT_NOTE); expect(g.response).toBe('EXTEND_MODEL'); }
      expect(claimsCommercialFailure(limit)).toBe(false);
      expect(e.financial.status).toBe('CANDIDATE_ONLY');
    }
    const nine = fixture(); nine.r.execution!.legs = Array.from({ length: 9 }, () => nine.r.execution!.legs[0]!);
    expect(evaluate(nine).grounds).toEqual([expect.objectContaining({ basis: 'SOFTWARE_LIMITATION' })]);
    expect(qualify(nine).outcome).toBe('RESEARCH_OR_INFER'); // the stance check's own unknown comes first; never the owner
    expect(blockerOutcome([grounded('SOFTWARE_LIMITATION', 'x')])).toBe('EXTEND_MODEL');
  });

  it('missing authority is the owner\'s to grant, and only when nothing Brain can do first remains', () => {
    const f = fixture();
    f.r.steps[0]!.executor = { operation: 'REACH_BUYERS', performedBy: 'BRAIN', provider: null, capabilities: [{ id: 'SEND_A_MESSAGE', state: 'NOT_CONNECTED' }], routine: true };
    const q = qualify(f);
    expect(q.qualifies).toBe(false);
    expect(q.blockers).toEqual([expect.objectContaining({ basis: 'MISSING_AUTHORITY', response: 'OWNER_AUTHORIZATION' })]);
    expect(q.outcome).toBe('OWNER_AUTHORIZATION');
    expect(q.commercialFailure).toBe(false);
    // With evidence still missing, research is Brain's next step, not an owner request.
    expect(blockerOutcome([grounded('MISSING_AUTHORITY', 'a'), grounded('MISSING_EVIDENCE', 'b')])).toBe('RESEARCH_OR_INFER');
  });

  it('a no-plan finding: missing evidence or a software limit is never "the business fails", one route is never the goal, adverse evidence cites its record', () => {
    const base = () => {
      const f = rebind(fixture());
      f.r.stance = 'NO_PLAN';
      f.r.alternatives = [{ title: 'other openings', why: 'not yet researched' }];
      f.r.chain = [{ opportunityId: 'o', missing: ['CONVERSION'] }];
      f.r.resolves = ['CONVERSION'];
      f.r.members = [{ opportunityId: 'o', deals: 10, price: 1000, directCost: 20, capital: 0, settlesDay: 15 }];
      f.r.noPlan = { decisiveGap: 'the close rate for dental practices is unmeasured', resolution: 'research comparable close rates', decisiveLinks: ['CONVERSION'] };
      return f;
    };
    const codes = (f: Fixture, brain: BrainFacts | null = null) => checkRevision(f.contract, f.r, brain, '2026-11-29').filter((p) => p.code === 'FAILURE_UNGROUNDED');
    expect(codes(base())).toEqual([]);
    const failing = base(); failing.r.noPlan!.decisiveGap = 'the close rate is unmeasured, so this business is not viable';
    expect(codes(failing)[0]!.detail).toContain(MISSING_EVIDENCE_NOTE);
    const software = base(); software.r.noPlan = { ...software.r.noPlan!, basis: 'SOFTWARE_LIMITATION', decisiveGap: 'deposits are not modelled, so the business cannot work' };
    expect(codes(software)[0]!.detail).toContain(SOFTWARE_LIMIT_NOTE);
    const goal = base(); goal.r.noPlan!.decisiveGap = 'this opening falls short, so the goal cannot be reached';
    expect(codes(goal)[0]!.detail).toMatch(/openings weighed, not the goal/);
    const adverse = base(); adverse.r.noPlan = { ...adverse.r.noPlan!, basis: 'ADVERSE_EVIDENCE', decisiveGap: 'buyers refused the offer at this price' };
    expect(codes(adverse)[0]!.detail).toMatch(/cites the records/);
    adverse.r.sources = [{ id: 'quote', url: 'https://x.example/declines', dated: '2026-11-20', claim: '18 of 20 practices declined at $1,000', population: 'dental practices', matchesBuyer: true }];
    adverse.r.noPlan!.evidence = ['quote'];
    expect(codes(adverse)).toEqual([]);
  });

  it('an owner action requires the research and inference already attempted, and is refused when Brain\'s engine already resolves it', () => {
    const f = rebind(fixture());
    const inferred = [{ opportunityId: 'o', field: 'close' as const, tier: 'COMPARABLE' as const, justified: false, p10: 0.1, p50: 0.2, p90: 0.3, observations: 1, unit: 'share', sources: [], trace: [] }];
    const brain: BrainFacts = { admittedOpportunityIds: ['o'], integrity: [], completed: true, error: null, research: ['need_close'], inferred };
    const owner = (r: PlanRevisionInput, b: BrainFacts = brain) => checkRevision(f.contract, r, b, '2026-11-29').filter((p) => p.code === 'OWNER_ACTION_UNGROUNDED');
    f.r.ownerAction = { kind: 'PAID_TEST', gap: 'the close rate', attempted: { research: [], inference: [] } };
    expect(owner(f.r).length).toBe(2);
    f.r.ownerAction.attempted = { research: ['need_close'], inference: ['o:close'] };
    expect(owner(f.r)).toEqual([]);
    expect(owner(f.r, { ...brain, inferred: [{ ...inferred[0]!, justified: true }] })[0]!.detail).toMatch(/already holds a justified estimate/);
    f.r.ownerAction.attempted.research = ['need_invented'];
    expect(owner(f.r).length).toBe(1);
    // An authority only the owner holds needs no research first.
    f.r.ownerAction = { kind: 'AUTHORIZE_CONTACT', gap: 'buyer contact is not authorized', attempted: { research: [], inference: [] } };
    expect(owner(f.r)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------- (f)

describe('(f) a valid supported plan passes; realistic adverse changes make it fail', () => {
  it('passes as supplied, then fails on lower outreach, a higher fee, slower settlement and a refund rate', () => {
    expect(evaluate(fixture()).financial.status).toBe('ACCEPTED');
    const outreach = fixture(); outreach.r.execution!.legs[0]!.contactsPerDay = 5;
    const o = evaluate(outreach);
    expect(o.financial.status).toBe('CANDIDATE_ONLY');
    expect(o.grounds!.some((g) => g.basis === 'ADVERSE_EVIDENCE' || g.basis === 'MISSING_EVIDENCE')).toBe(true);

    // 5% + 30c per order on a $1,000 order is $50.30, beyond the $30 a order the plan reserves for collection.
    const fee = fixture(); fee.model.legs[0]!.fees = { basisPoints: 500, fixedCents: 30 };
    expect(evaluate(fee).financial.status).toBe('CANDIDATE_ONLY');

    const slow = fixture(); slow.model.legs[0]!.model.daysToCash = fixed(12);
    expect(evaluate(slow).financial.status).toBe('CANDIDATE_ONLY');

    // A 5% refund rate on completed orders: ten orders carry a 50% union-bound operational failure.
    const refunds = fixture();
    refunds.model.legs[0]!.executionSuccess = reconstruct({ nodes: [{ key: 'op', label: 'completed orders', unit: 'share', kind: 'RATE', min: 0, max: 1, context: { opportunity: 'o' }, material: [], observations: [{ id: 'record', context: { opportunity: 'o' }, lineage: ['complete-order-record'], source: { kind: 'URL', ref: 'https://fixture.example/orders' }, value: { kind: 'COUNT', successes: 95_000, trials: 100_000 } }] }] }, 'op').estimates['op']!;
    const rf = evaluate(refunds);
    expect(rf.financial.status).toBe('CANDIDATE_ONLY');
    expect(rf.legs[0]!.operationalFailureBound).toBeGreaterThan(0.1);
    expect(rf.grounds!.find((g) => /lower bound/.test(g.detail))).toMatchObject({ basis: 'ADVERSE_EVIDENCE' });
  }, 60_000);

  it('a passing software control is never reported as a commercial probability of a real plan', () => {
    const q = qualify(fixture());
    expect(q.qualifies).toBe(true);
    // The basis says what the number is: a lower bound computed from the evidence supplied, bound to this revision.
    expect(q.probability!.basis).toBe('EVIDENCED_PORTFOLIO');
  });
});

// ---------------------------------------------------------------------------------------------------------- (g)

/*
 * (g) Reviewer objections and changed evidence cannot be bypassed. Covered on the real services in
 * tests/sessionPlanningPath.test.ts: "one reviewer cannot erase another reviewer's outstanding objection with a PASS",
 * "a child revision must answer both reviewers, rather than only the last reviewer's conditions", "a reviewer's
 * condition is refused without its record, and once recorded it is answered against the records", "control 7: a
 * changed supplier cost propagates into the economics and supersedes the published plan", and "forecasts,
 * independently reviews and publishes the actual revision; changed execution is really re-evaluated"; and in
 * tests/revisionModel.test.ts (withdrawn and expired sources). Here: the grounds a reviewer's condition carries.
 */
describe('(g) a reviewer condition keeps its own ground', () => {
  it('an evidenced condition is adverse evidence, a missing prerequisite is missing evidence', () => {
    const f = rebind(fixture());
    const brain = (basis: 'EVIDENCE' | 'MISSING_PREREQUISITE'): BrainFacts => ({ admittedOpportunityIds: ['o'], integrity: [], completed: true, error: null, reviewConditions: [{ opportunityId: 'o', link: 'CONVERSION', basis, field: 'conversionRates', why: 'the close rate is a reply rate' }] });
    const of = (b: BrainFacts) => checkRevision(f.contract, f.r, b, '2026-11-29').find((p) => p.code === 'REVIEW_CONDITION_UNANSWERED')!;
    expect(of(brain('EVIDENCE')).basis).toBe('ADVERSE_EVIDENCE');
    expect(of(brain('MISSING_PREREQUISITE')).basis).toBe('MISSING_EVIDENCE');
  });
});

