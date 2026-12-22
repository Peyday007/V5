/**
 * The controlled research-to-plan rehearsal (owner's brief, 2026-11-29), on Brain's REAL application services.
 *
 * Each world is an isolated, migrated database of its own (the planning bench's template, copied per world): never the
 * real goal, never production evidence. Only the outside world is replaced: the "web" a researcher reads is a library
 * of clearly labelled synthetic source records (`https://synthetic.rehearsal.test/…`, publisher "SYNTHETIC TEST
 * FIXTURE"), the outbound-message and payment providers are sandbox adapters, and the Instantly workspace reading is a
 * synthetic sending-capacity record. Everything downstream runs as it does in production: the goal from the owner's
 * words, the contract, route admission, Brain's planner raising its questions, the session's research recorded through
 * the evidence gate and verified by an independent principal, the answers applied to the cards, the quantitative
 * engine's inference (direct, comparable and component transfer), the exact-plan forecast and its committee, the
 * independent review, corrections, publication and the goal's qualification. No forecast, verdict, review result or
 * acceptance digest is mocked or attached by hand, and the author is never given the winning plan: it builds a schedule
 * for every opening Brain weighs, from Brain's records alone, and the forecast decides.
 *
 * The record of every stage — inputs, calculations, revision identities, review records — is written to
 * REHEARSAL_RECORD_DIR/<file>.json when that variable names a directory.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, vi } from 'vitest';
import type { PlanExecutor } from '../../server/domain/planReady.ts';
import type { PlanRevisionInput, ContractTerms } from '../../server/domain/sessionPlanning.ts';

export const AUTHOR: PlanExecutor = { kind: 'APP_SESSION', id: 'rehearsal-author', model: 'rehearsal' };
export const RESEARCHER = AUTHOR;
export const VERIFIER: PlanExecutor = { kind: 'MODEL', id: 'rehearsal-verifier', model: 'rehearsal' };
export const REVIEWER: PlanExecutor = { kind: 'MODEL', id: 'rehearsal-reviewer', model: 'rehearsal' };
export const SKEPTIC: PlanExecutor = { kind: 'MODEL', id: 'rehearsal-skeptic', model: 'rehearsal' };

/** The real goal's constraints, in the owner's words. */
export const WORDS = 'Collect $10,000 in customer cash within 30 days. $1,000 total, fees included. $300 before paid proof. No owner physical work or routine selling or delivery. At least 90% defensible probability.';
/** The same goal in other words. */
export const WORDS_RESTATED = 'Goal: $10,000 of collected customer payments in 30 days. Maximum TOTAL spending: $1,000, including payment-processing fees. Maximum cumulative spending before proof of demand: $300. The owner does no physical work. A 90% probability is required.';

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
/**
 * The outside world's records are dated relative to the run. A buying signal is current demand only while it is fresh
 * (`RECOMMENDATION_POLICY.demandFreshDays`), so the fixed date this held ('2026-11-20') aged out of that policy and
 * failed the rehearsals on 2026-12-22 with no code change. The spacing is the brief's own: records nine days old, a
 * revision of one of them a day old.
 */
export const TODAY = daysAgo(0);
export const SOURCE_DATE = daysAgo(9);
export const REVISED_SOURCE_DATE = daysAgo(1);
export const synthetic = (key: string, field: string) => `https://synthetic.rehearsal.test/${key}/${field}`;

// ------------------------------------------------------------------------------------------------ the outside world

/** A record the outside world holds for one field: its text, and the condition its source names that would withdraw it. */
export type LibraryEntry = string | { text: string; invalidatedBy?: string } | null;
export type Library = Record<string, LibraryEntry>;

/** One candidate: the route a session proposes, and what the outside world's records say about it (null: no record). */
export interface Candidate {
  key: string;
  defect: string;
  route: Record<string, unknown>;
  /** The same route with its defect stated up front, for the admission control. */
  declared?: Record<string, unknown>;
  library: Library;
}

export const json = (v: unknown) => JSON.stringify(v);
/** The feasible arrangement's records, separately per requirement of the brief. */
export function feasibleLibrary(): Library {
  return {
    // R1: a reachable pool of 10,000 distinct suitable buyers.
    buyerVolume: 'The synthetic test-world registry lists 10,000 distinct test-world clinic operators, each with a published business email; each buys a compliance audit pack once a year.',
    access: 'Each of the 10,000 test-world clinic operators publishes a business email address in the synthetic registry.',
    payer: 'Test-world clinic operators approve and pay for their own compliance audit pack.',
    // R4: the offer price.
    revenueRange: 'Test-world clinic operators pay $1,250 for a compliance audit pack.',
    buyingEvidence: 'Test-world clinic operators posted 40 requests for a compliance audit pack this week.',
    // R3: the historical funnel, its reply and purchase denominators stated apart.
    conversionRates: '10,000 out of 100,000 contacted test-world clinic operators replied to the audit-pack email. 5,000 out of 10,000 leads bought the audit pack; the purchase denominator is the 10,000 leads who answered, not the 100,000 contacts.',
    // R9: settlement fits the window.
    timeToFirstCash: 'Card payments for the audit pack settle to the seller\'s bank in 2 days.',
    // R6: delivery cost, paid after the customer's cash settles; no per-order upfront capital.
    directCosts: 'Delivering one audit pack costs the seller $20, which the synthetic audit studio invoices only after the customer payment settles.',
    requiredCapital: '$0 goes out before the customer pays: the studio invoices only after the customer payment settles.',
    // R8: who delivers, and that the owner does nothing routine.
    fulfillment: 'The synthetic audit studio delivers each compliance audit pack remotely; the seller and owner do no delivery work.',
    hours: '0 owner hours per sale: the studio delivers the pack and handles the customer.',
    // R8 + R9: capacity and turnaround inside the window, no hidden recurring obligation.
    deliveryCapacity: `Synthetic studio capacity record: it delivers up to 10 audit packs within 5 days of the order, with no owner hours and no obligation after the window. ${json({ orders: 10, withinDays: 5, ownerHoursPerOrder: 0, recurringCostAfterWindowCents: 0, recurringPayer: 'NONE' })}`,
    // R7: processing fees.
    paymentFees: `Synthetic processor fee schedule: 2.9% plus $0.30 per card payment. ${json({ basisPoints: 290, fixedCents: 30 })}`,
    // R5: fixed operating costs covering the required outreach.
    executionFixedCosts: `Synthetic outreach tool price: $150 covers up to 3,000 contacts in a 30-day window. ${json({ costCents: 15_000, maxContacts: 3_000, windowDays: 30 })}`,
    // R10: the complete-order record, its definitions matching the test.
    executionSuccess: `Synthetic complete-order record: 999,999 of 1,000,000 orders were delivered, accepted, settled and not refunded, each within 5 days of the order with a 30-day refund window. ${json({ successes: 999_999, trials: 1_000_000, unit: 'ORDER', definition: 'DELIVERED_ACCEPTED_SETTLED_NO_REFUND', withinDays: 5, refundDays: 30 })}`,
  };
}

export const route = (over: Record<string, unknown>) => ({
  buyerKind: 'B2B', mechanism: 'CAPABILITY_ARBITRAGE', channel: 'Email to the published business address', performer: 'SUBCONTRACTOR',
  // A session's route is a hypothesis: its price and fulfiller proposed, everything else unknown until research says.
  directCost: null, capital: null, daysToFirstCash: 5, ownerHoursPerDeal: null, acquisitionCostPerSale: null, buyerCount: null, volumeBasis: 'synthetic registry',
  assumptions: 'SYNTHETIC TEST FIXTURE — not an assertion about a real business', ownerFit: 'no owner work', searches: { price: [], demand: [], volume: [] },
  ...over,
});

export function candidates(): Candidate[] {
  const feasible = feasibleLibrary();
  return [
    {
      key: 'audit', defect: 'none: the feasible arrangement',
      route: route({ title: 'Synthetic: compliance audit pack for test-world clinic operators', industry: 'test-world clinics', payer: 'Test-world clinic operators', offer: 'A compliance audit pack', price: 1250, fulfiller: 'Synthetic audit studio' }),
      library: feasible,
    },
    {
      key: 'labels', defect: 'weak demand: 1 in 100,000 contacts buys',
      route: route({ title: 'Synthetic: shelf-label redesign for test-world grocers', industry: 'test-world grocers', payer: 'Test-world grocers', offer: 'A shelf-label redesign', price: 1250, fulfiller: 'Synthetic label studio' }),
      library: { ...relabel(feasible, 'test-world clinic operators', 'test-world grocers', 'compliance audit pack', 'shelf-label redesign'), conversionRates: '100 out of 100,000 contacted test-world grocers replied to the shelf-label email. 1 out of 100 leads bought the redesign; the purchase denominator is the 100 leads who answered.' },
    },
    {
      key: 'fitout', defect: 'excessive costs: $900 of materials per order, paid before the customer pays',
      route: route({ title: 'Synthetic: waiting-room fit-out kit for test-world vets', industry: 'test-world vets', payer: 'Test-world vet practices', offer: 'A waiting-room fit-out kit', price: 1250, fulfiller: 'Synthetic fit-out supplier' }),
      declared: { directCost: 900, capital: 900, daysToFirstCash: 2 },
      library: { ...relabel(feasible, 'test-world clinic operators', 'test-world vet practices', 'compliance audit pack', 'waiting-room fit-out kit'), directCosts: 'Delivering one fit-out kit costs the seller $900 in materials.', requiredCapital: '$900 goes out before the customer pays: the supplier is paid for materials when the kit is ordered.' },
    },
    {
      key: 'tender', defect: 'slow settlement: buyers pay on net-75 terms',
      route: route({ title: 'Synthetic: records digitisation for test-world councils', industry: 'test-world councils', payer: 'Test-world councils', offer: 'A records digitisation batch', price: 1250, fulfiller: 'Synthetic scanning bureau' }),
      declared: { directCost: 20, capital: 0, daysToFirstCash: 75 },
      library: { ...relabel(feasible, 'test-world clinic operators', 'test-world councils', 'compliance audit pack', 'records digitisation batch'), timeToFirstCash: 'Test-world councils pay invoices on net-75 terms: cash reaches the seller 75 days after delivery.' },
    },
    {
      key: 'translation', defect: 'unavailable delivery: no provider can deliver',
      route: route({ title: 'Synthetic: regulatory translation for test-world importers', industry: 'test-world importers', payer: 'Test-world importers', offer: 'A regulatory translation', price: 1250, fulfiller: 'Synthetic translation agency' }),
      library: { ...relabel(feasible, 'test-world clinic operators', 'test-world importers', 'compliance audit pack', 'regulatory translation'), fulfillment: null, deliveryCapacity: null },
    },
    {
      key: 'staging', defect: 'excessive owner work: the owner stages each home in person',
      route: route({ title: 'Synthetic: on-site home staging for test-world realtors', industry: 'test-world realtors', payer: 'Test-world realtors', offer: 'An on-site home staging', price: 1250, fulfiller: 'Synthetic staging crew' }),
      declared: { performer: 'OWNER', fulfiller: 'The owner, in person', directCost: 20, capital: 0, ownerHoursPerDeal: 6, daysToFirstCash: 2, ownerFit: 'the owner stages each home in person' },
      library: { ...relabel(feasible, 'test-world clinic operators', 'test-world realtors', 'compliance audit pack', 'on-site home staging'), hours: '6 owner hours per sale: the owner stages each home in person.', fulfillment: 'The owner stages each home personally, on site; no crew or provider delivers it.' },
    },
  ];
}

export function relabel(lib: Library, ...pairs: string[]): Library {
  const out: Library = {};
  for (const [k, v] of Object.entries(lib)) {
    const swap = (t: string) => { for (let i = 0; i < pairs.length; i += 2) t = t.split(pairs[i]!).join(pairs[i + 1]!); return t; };
    out[k] = v === null || v === undefined ? null : typeof v === 'string' ? swap(v) : { ...v, text: swap(v.text) };
  }
  return out;
}

// ----------------------------------------------------------------------------------------------------- the record

export interface StageRecord { stage: string; pass: boolean; detail: Record<string, unknown> }
export const RECORD: StageRecord[] = [];
export function record(stage: string, pass: boolean, detail: Record<string, unknown>) {
  RECORD.push({ stage, pass, detail });
}

// ------------------------------------------------------------------------------------------------------ the worlds

let dir = '';
let template: { file: string; projectId: string; userId: string };
let worldIndex = 0;
export const SENDING_CAPACITY = { perDay: 100, accounts: 2 };

/** The isolated template every world copies, and the outside world's stubs; registered by each rehearsal file. */
export function setupRehearsal(name: string): void {
beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rehearsal-'));
  const { buildTemplate } = await import('../../bench/planningReliability/world.ts');
  template = await buildTemplate(dir);
  // The outside world's sending workspace: a synthetic capacity record (R2), never the owner's real Instantly workspace.
  const instantly = await import('../../server/services/cash/providers/instantly.ts');
  vi.spyOn(instantly, 'instantlyCapacity').mockResolvedValue(SENDING_CAPACITY);
  vi.spyOn(instantly, 'instantlyMeasuredRates').mockResolvedValue(null);
  // The outside world's providers as their health probes would read them: a sending workspace that also reads replies,
  // and a business-discovery source, connected in this isolated world only (R11). No real provider is configured or
  // reached; the probe result is the only thing stood in for.
  const health = await import('../../server/services/integrations/health.ts');
  const realView = health.integrationsView;
  vi.spyOn(health, 'integrationsView').mockImplementation(async (env) => {
    const view = await realView(env);
    return { ...view, integrations: view.integrations.map((one) => (['instantly', 'google-places'].includes(one.id) ? { ...one, state: 'CONNECTED' as const, detail: 'SYNTHETIC sandbox provider (rehearsal world)', ownerAction: null } : one)) };
  });
}, 180_000);

afterAll(async () => {
  const { closeDatabase } = await import('../../server/db/database.ts');
  await closeDatabase({ drainMs: 50 });
  const out = process.env['REHEARSAL_RECORD_DIR'];
  if (out) { fs.mkdirSync(out, { recursive: true }); fs.writeFileSync(path.join(out, `${name}.json`), JSON.stringify(RECORD, null, 2)); }
  fs.rmSync(dir, { recursive: true, force: true });
});
}

/** The template's project and owner. */
export function worldTemplate() { return template; }

export interface World {
  goalId: string;
  projectId: string;
  digest: string;
  ids: Map<string, string>;
  keyOf: Map<string, string>;
  libraries: Map<string, Library>;
  research: { round: number; field: string; candidate: string; outcome: string; claimId?: string }[];
}

export async function openWorld(): Promise<void> {
  const file = path.join(dir, `world-${++worldIndex}.db`);
  fs.copyFileSync(template.file, file);
  const { closeDatabase, initDatabase } = await import('../../server/db/database.ts');
  await closeDatabase({ drainMs: 50 });
  await initDatabase({ dbPath: file });
  const { forgetKnowledge } = await import('../../server/services/quant/knowledge.ts');
  const { forgetGoalReadings } = await import('../../server/services/goals/plan.ts');
  const { clearConstructionMemo } = await import('../../server/services/cash/construct.ts');
  const { forgetHeldEvaluations } = await import('../../server/services/goals/portfolio.ts');
  forgetKnowledge(); forgetGoalReadings(); clearConstructionMemo(); forgetHeldEvaluations();
  const { proveDeliverables } = await import('../../bench/planningReliability/world.ts');
  await proveDeliverables();
  // R11: the isolated world's providers (sandbox adapters standing for the outside world's message and payment
  // services) and the owner's standing commercial grant, recorded the way a person grants it.
  const { clearAdapters, registerAdapter } = await import('../../server/services/effects/adapter.ts');
  const { registerPaymentReader } = await import('../../server/services/cash/providers/payments.ts');
  const { COMMERCIAL_ACTIONS, ALWAYS_PROHIBITED_COMMERCIAL } = await import('../../server/services/cash/authority.ts');
  const { COMMERCIAL_EFFECTS } = await import('../../server/services/cash/effects.ts');
  clearAdapters();
  for (const action of ['CONTACT_BUYER', 'QUOTE_AND_INVOICE'] as const) {
    registerAdapter({ name: `sandbox.${action.toLowerCase()}`, effectClass: 'EXTERNAL_OPAQUE', namespace: COMMERCIAL_EFFECTS[action].namespace.name, validate: (p) => p as Record<string, unknown>, fingerprintInputs: (p) => p, send: async () => { throw new Error('the rehearsal performs no effect'); } });
  }
  registerPaymentReader({ name: 'sandbox.payments', provider: 'sandbox', health: () => ({ usable: true, reason: 'sandbox' }), read: async () => { throw new Error('the rehearsal reads no payment'); } } as never);
  const { createAuthority } = await import('../../server/repos/cashAuthority.ts');
  await createAuthority({ projectId: template.projectId, ownerUserId: template.userId, createdByUserId: template.userId, name: 'Rehearsal world commercial authority (isolated)', allowedActions: [...COMMERCIAL_ACTIONS], prohibitions: [...ALWAYS_PROHIBITED_COMMERCIAL], maxCommittedCents: 100_000, maxPerActionCents: 100_000, maxConcurrent: 3, currency: 'USD' });
}

export async function contractTerms(words: string): Promise<ContractTerms> {
  const svc = await import('../../server/services/planning/sessionPlanning.ts');
  const read = await svc.readContractTerms(words, new Date());
  return { ...read, metric: 'COLLECTED_CASH', exposureCapCents: 30_000, proofCondition: 'first settled customer payment', ownerHoursPerWeek: 0, evidenceExclusions: [], exclusions: read.exclusions ?? [] } as ContractTerms;
}

export async function buildWorld(cands: Candidate[], words = WORDS): Promise<World> {
  await openWorld();
  const svc = await import('../../server/services/planning/sessionPlanning.ts');
  const { createGoal } = await import('../../server/services/goals/decide.ts');
  const created = await createGoal({ projectId: template.projectId, objective: words, actorRef: `person:${template.userId}`, userId: template.userId });
  if (!created.ok) throw new Error(`goal not created: ${created.reason}`);
  const goalId = created.goal.id;
  const c = await svc.establishContract({ goalId, words, source: { kind: 'OWNER_MESSAGE', ref: 'rehearsal-brief-2026-11-29', at: '2026-11-29' }, terms: await contractTerms(words), actor: AUTHOR });
  const admitted = await svc.admitRoutes({ goalId, actor: AUTHOR, routes: cands.map((x) => x.route) as never });
  if (admitted.refused.length) throw new Error(`routes refused: ${JSON.stringify(admitted.refused)}`);
  const ids = new Map<string, string>();
  const keyOf = new Map<string, string>();
  const libraries = new Map<string, Library>();
  admitted.filed.forEach((f, i) => { ids.set(cands[i]!.key, f.id); keyOf.set(f.id, cands[i]!.key); libraries.set(f.id, cands[i]!.library); });
  return { goalId, projectId: template.projectId, digest: c.contract.digest, ids, keyOf, libraries, research: [] };
}

export const MATCH = { geography: 'MATCH', timeframe: 'MATCH', population: 'MATCH', definitions: 'MATCH' } as const;

/**
 * The session as Brain's research executor: every open question Brain raised is looked up in the outside world's
 * records; a record found is submitted with its source and verified by an independent principal through the gate, and
 * none found is reported unanswered — never filled in.
 */
export async function research(w: World, maxRounds = 8): Promise<void> {
  const svc = await import('../../server/services/planning/sessionPlanning.ts');
  const handled = new Set<string>();
  for (let round = 0; round < maxRounds; round++) {
    await settledRun(w.goalId);
    const open = (await svc.openQuestions(w.goalId)).filter((q) => !handled.has(q.needId) && q.opportunityId && w.libraries.has(q.opportunityId));
    if (!open.length) return;
    for (const q of open) {
      handled.add(q.needId);
      const entry = w.libraries.get(q.opportunityId!)![q.field] ?? null;
      const text = entry === null ? null : typeof entry === 'string' ? entry : entry.text;
      const invalidatedBy = entry !== null && typeof entry === 'object' ? entry.invalidatedBy ?? null : null;
      const candidate = w.keyOf.get(q.opportunityId!)!;
      if (!text) {
        await svc.answerResearch({ goalId: w.goalId, needId: q.needId, actor: RESEARCHER, method: 'searched the synthetic source library', claims: [], unanswered: true });
        w.research.push({ round, field: q.field, candidate, outcome: 'UNANSWERED: no record exists' });
        continue;
      }
      const sub = await svc.answerResearch({ goalId: w.goalId, needId: q.needId, actor: RESEARCHER, method: 'read the synthetic source library', claims: [{ claim: text, sourceUrl: synthetic(candidate, q.field), sourceTitle: `SYNTHETIC TEST FIXTURE: ${q.field}`, sourcePublisher: 'Rehearsal fixture (not a real business)', sourceDate: SOURCE_DATE, evidenceExcerpt: text, evidenceLocator: 'record 1', primarySource: true, invalidatedBy }] });
      const v = await svc.verifyResearch({ goalId: w.goalId, needId: q.needId, verifier: VERIFIER, verdicts: sub.claims.map((one) => ({ claimId: one.claimId, supportsClaim: true, scopeMatch: MATCH, note: 'the fixture states it verbatim' })), sufficiency: 'SUFFICIENT' });
      w.research.push({ round, field: q.field, candidate, outcome: v.answered ? 'VERIFIED and applied to the card' : `NOT APPLIED: ${v.claims.map((c) => c.rejectionReason ?? (c.accepted ? 'accepted, no card field took it' : 'rejected')).join('; ')}`, claimId: sub.claims[0]?.claimId });
    }
  }
}


// ----------------------------------------------------------------------------------------------- waiting for Brain

/**
 * A planner run, waited for. A call longer than its budget answers "still reading" and the next call joins the same run
 * (production behaviour); a session calls again, and under load so does the rehearsal rather than reading a run that
 * has not finished, or one that failed.
 */
export async function settledRun(goalId: string) {
  const s = await import('../../server/services/planning/sessionPlanning.ts');
  for (let i = 0; i < 40; i++) {
    const run = await s.runBrain({ goalId, actor: AUTHOR });
    // A run that timed out under load is recorded as a failure and raised no questions: it is not a reading, and
    // researching or constructing on it ends a round early with Brain's next question never asked.
    if (!run.running && run.completed) return run;
  }
  throw new Error('the planner run never finished');
}

/** A revision submitted and its forecast waited for: a check longer than the call's budget completes in the background. */
export async function submit(revision: Partial<PlanRevisionInput>) {
  const s = await import('../../server/services/planning/sessionPlanning.ts');
  let r = await s.submitRevision({ revision, actor: AUTHOR, today: TODAY });
  for (let i = 0; r.running && i < 1_200; i++) {
    await new Promise((done) => setTimeout(done, 500));
    const check = (await s.planningState(String(revision.goalId))).currentCheck;
    if (check && check.revisionId === r.revision.revisionId && check.brain?.financial?.status !== 'EVALUATION_PENDING') r = { ...r, problems: check.problems, brain: check.brain, running: false };
  }
  if (r.running) throw new Error(`the forecast of ${r.revision.revisionId} never finished`);
  return r;
}

// ------------------------------------------------------------------------------------------------------ the author

export interface Built { revision: PlanRevisionInput; arithmetic: Record<string, unknown> }

/**
 * The author: a schedule for one opening, built from Brain's records alone — the card, its EVIDENCE facts and the
 * sending capacity Brain reads. Where a record is missing the author reserves a budget (a decision the forecast checks
 * against evidence) or leaves the figure out, and never states the missing value as a fact.
 */
export async function construct(w: World, opp: string, others: { opportunityId: string; why: string }[], options: { parentRevisionId?: string | null; ownerDelivers?: boolean; answers?: PlanRevisionInput['answers'] } = {}): Promise<Built> {
  const parentRevisionId = options.parentRevisionId ?? null;
  const ownerDelivers = options.ownerDelivers ?? false;
  const { getOpportunity } = await import('../../server/repos/cashPortfolio.ts');
  const { cardFactsFor } = await import('../../server/repos/cashCardFacts.ts');
  const { claimSources } = await import('../../server/repos/research.ts');
  const { readDayRange } = await import('../../server/services/quant/knowledge.ts');
  const { readMoneyFigures } = await import('../../server/services/cash/figures.ts');
  const { instantlyCapacity } = await import('../../server/services/cash/providers/instantly.ts');
  const svc = await import('../../server/services/planning/sessionPlanning.ts');
  const o = (await getOpportunity(opp))!;
  const facts = (await cardFactsFor(opp)).filter((f) => f.kind === 'EVIDENCE');
  const fact = (field: string) => facts.find((f) => f.field === field) ?? null;
  const parsed = <T>(field: string): T | null => { const f = fact(field); try { return f ? JSON.parse(f.value) as T : null; } catch { return null; } };
  const terms = (await svc.currentContract(w.goalId))!.terms;
  const window = terms.windowDays!;
  const price = o.priceCents!;
  const capacity = parsed<{ orders: number; withinDays: number }>('deliveryCapacity');
  const fees = parsed<{ basisPoints: number; fixedCents: number }>('paymentFees');
  const fixed = parsed<{ costCents: number; maxContacts: number; windowDays: number }>('executionFixedCosts');
  const settleLag = fact('timeToFirstCash') ? readDayRange(fact('timeToFirstCash')!.value)?.high ?? null : null;
  const costFigures = fact('directCosts') ? readMoneyFigures(fact('directCosts')!.value, 'USD').filter((f) => !f.perUnit) : [];
  const unitCost = costFigures.length ? Math.max(...costFigures.map((f) => f.cents)) : null;
  const perDay = (await instantlyCapacity())?.perDay ?? 1;
  const orders = capacity?.orders ?? Math.ceil((terms.targetCents ?? price) / price);
  const lag = Math.max(capacity?.withinDays ?? 0, settleLag ?? 0, 1);
  const contactCap = fixed?.maxContacts ?? perDay * (window - lag);
  const lastContactDay = Math.max(1, Math.min(window - lag, Math.floor(contactCap / perDay)));
  const deliveryDay = lastContactDay + (capacity?.withinDays ?? lag);
  const settlesDay = lastContactDay + (settleLag ?? lag);
  // The paid order is the proof: the buyer pays on the order day, the processor settles it settleLag days later.
  const proofDay = Math.max(lastContactDay, settlesDay - 1);
  const gross = orders * price;
  // Nothing is reserved for a cost no record fixes yet: the forecast's own checks then ask research for it, and a
  // rejection never rests on a figure the author made up (a placeholder reserve once tripped the $1,000 cap first).
  const fixedCents = fixed?.costCents ?? 0;
  const feeCents = fees ? Math.round((gross * fees.basisPoints) / 10_000) + orders * fees.fixedCents : 0;
  const deliveryCents = unitCost !== null ? unitCost * orders : 0;
  const sources = await claimSources(facts.map((f) => f.claimId).filter((x): x is string => !!x));
  const cited = facts.filter((f) => f.claimId && sources.get(f.claimId)).map((f) => ({ id: `s_${f.field}`, url: sources.get(f.claimId!)!.sourceUrl!, dated: sources.get(f.claimId!)!.sourceDate ?? null, claim: f.value.slice(0, 300), population: o.payer ?? 'the buyers', matchesBuyer: true, opportunityId: opp }));
  const cite = (...fields: string[]) => cited.filter((s) => fields.some((f) => s.id === `s_${f}`)).map((s) => s.id);
  // A session quotes the provider as the planning context names it (`fulfilers`, from recordFulfiller), never the card's
  // raw sentence: since #1630 that name is the sentence's subject, and the check compares the two exactly.
  const { fulfillerName } = await import('../../server/services/goals/arrangementSteps.ts');
  const provider = o.fulfillmentOwner ? fulfillerName(o.fulfillmentOwner) : null;
  const revision: PlanRevisionInput = {
    goalId: w.goalId, contractDigest: w.digest, parentRevisionId, stance: 'EXECUTABLE',
    strategy: { title: `${o.title} — ${orders} orders`, opportunityIds: [opp], why: 'built from the opening\'s evidenced records; the forecast decides' },
    alternatives: others.map((x) => ({ title: x.opportunityId, why: x.why })),
    steps: [
      { id: 'reach', kind: 'REACH', label: `Brain emails ${perDay} distinct buyers a day, days 1–${lastContactDay}`, performer: 'BRAIN', costCents: fixedCents, day: 1, dependsOn: null, evidence: cite('executionFixedCosts', 'buyerVolume', 'access') },
      { id: 'collect', kind: 'COLLECT', label: 'collect each card payment through the processor', performer: 'BRAIN', costCents: feeCents, day: proofDay, dependsOn: 'reach', evidence: cite('paymentFees', 'timeToFirstCash', 'revenueRange') },
      { id: 'deliver', kind: 'DELIVER', label: `${ownerDelivers ? 'the owner' : provider ?? 'the fulfiller'} delivers each order`, performer: ownerDelivers ? 'OWNER' : provider, costCents: deliveryCents, day: deliveryDay, dependsOn: 'collect', evidence: cite('deliveryCapacity', 'directCosts', 'fulfillment'), ...(ownerDelivers ? { ownerHours: (o.humanHours ?? 0) * orders } : {}) },
    ],
    cash: [
      ...(fixedCents > 0 ? [{ day: 1, kind: 'SPEND' as const, amountCents: fixedCents, label: 'outreach tool', stepId: 'reach' }] : []),
      { day: settlesDay, kind: 'RECEIPT', amountCents: gross, label: `${orders} orders at ${price / 100}`, settlesDay, stepId: 'collect' },
      ...(feeCents > 0 ? [{ day: settlesDay, kind: 'FEE' as const, amountCents: feeCents, label: 'processing fees', stepId: 'collect' }] : []),
      ...(deliveryCents > 0 ? [{ day: Math.max(settlesDay, deliveryDay), kind: 'SPEND' as const, amountCents: deliveryCents, label: 'delivery, invoiced after settlement', stepId: 'deliver' }] : []),
    ],
    proofDay,
    quantities: [],
    sources: cited,
    execution: { legs: [{ opportunityId: opp, stepIds: ['reach', 'collect', 'deliver'], startDay: 1, lastContactDay, contactsPerDay: perDay, maxOrders: orders, priceCents: price, targetCents: terms.targetCents ?? price, deliveryDay, settlesDay }] },
    validation: { proof: 'first settled customer payment', stop: ['no settled payment by the scheduled bank date'], continue: ['payments settle as scheduled'] },
    noPlan: null, reach: null, answers: options.answers ?? [],
    chain: [{ opportunityId: opp, missing: [] }],
    excluded: others,
  };
  return { revision, arithmetic: { orders, priceCents: price, grossCents: gross, fixedCents, deliveryCents, feeCents, totalCents: fixedCents + deliveryCents + feeCents, contactsPerDay: perDay, lastContactDay, contacts: perDay * lastContactDay, deliveryDay, settlesDay } };
}

export type Submitted = Awaited<ReturnType<typeof import('../../server/services/planning/sessionPlanning.ts')['submitRevision']>>;
export interface Attempt { legs?: unknown; candidate: string; opportunityId: string; revisionId: string; digest: string; status: string | null; lowerBound: number | null; problems: string[]; gaps: string[]; arithmetic: Record<string, unknown> }

/** Brain's planner reading of each opening: the links it judges missing. */
export async function readings(w: World) {
  const svc = await import('../../server/services/planning/sessionPlanning.ts');
  const run = await settledRun(w.goalId);
  return new Map([...w.ids.values()].map((id) => [id, (run.openings.find((o) => o.opportunityId === id)?.links ?? []).filter((l) => !l.ok).map((l) => `${l.link}: ${l.basis}`)] as const).concat(run.excluded.filter((x) => w.keyOf.has(x.opportunityId)).map((x) => [x.opportunityId, [`EXCLUDED: ${x.reason}`]] as const)));
}

/**
 * The search: research what Brain asks, then a schedule for each opening Brain's planner holds complete, through the
 * forecast; the execution questions the forecast raises are researched in turn. It ends when a revision is accepted,
 * or when nothing new can be learned (every remaining question answered or reported unanswered).
 */
export async function search(w: World, maxPasses = 4): Promise<{ attempts: Attempt[]; accepted: (Attempt & { submitted: Submitted; built: Built }) | null; links: Map<string, string[]> }> {
  const svc = await import('../../server/services/planning/sessionPlanning.ts');
  const attempts: Attempt[] = [];
  let links = new Map<string, string[]>();
  // A qualifying schedule does not end the search early: every other opening is still judged on its full evidence,
  // so an alternative is never left "rejected" on a figure research had not yet returned (a CI run once ended the
  // search with the fit-out kit's material cost still unasked, and its attempt carried no problem at all).
  let found = null as { id: string; a: Attempt } | null;
  for (let pass = 0; pass < maxPasses; pass++) {
    await research(w);
    links = await readings(w);
    const complete = [...w.ids.values()].filter((id) => (links.get(id) ?? ['?']).length === 0);
    const set = (id: string) => [...w.ids.values()].filter((x) => x !== id).map((x) => ({ opportunityId: x, why: (links.get(x) ?? []).length ? `Brain's planner: ${(links.get(x) ?? []).join('; ').slice(0, 300)}` : 'a separate complete opening, forecast on its own' }));
    let raised = false;
    for (const id of complete) {
      if (found?.id === id) continue;
      let built = await construct(w, id, set(id));
      let submitted = await submit(built.revision);
      // Brain's record says the owner performs it: the author corrects the performer rather than hiding the owner's work.
      if (submitted.problems.some((p) => p.code === 'PERFORMER_MISMATCH' && /fulfilled by owner/.test(p.detail))) {
        built = await construct(w, id, set(id), { ownerDelivers: true });
        submitted = await submit(built.revision);
      }
      const a: Attempt = { candidate: w.keyOf.get(id)!, opportunityId: id, revisionId: submitted.revision.revisionId, digest: submitted.revision.digest, status: submitted.brain.financial?.status ?? null, lowerBound: submitted.brain.revisionEvaluation?.financial.probability?.lowerBound ?? null, problems: submitted.problems.map((p) => `${p.code}: ${p.detail}`), gaps: submitted.brain.revisionEvaluation?.gaps ?? [], arithmetic: built.arithmetic, legs: (submitted.brain.revisionEvaluation?.legs ?? []).map((l) => ({ sales: l.salesLowerBound, operational: l.operationalFailureBound, deals: l.deals, inputs: (l.inputs ?? []).filter((x) => ['respond', 'close'].includes(x.field)).map((x) => ({ f: x.field, tier: x.tier, p10: x.p10, p50: x.p50, p90: x.p90, events: x.events, trace: x.trace.slice(0, 4) })) })) };
      attempts.push(a);
      if (a.status === 'ACCEPTED' && !submitted.problems.length) { found ??= { id, a }; continue; }
      raised = raised || (await svc.openQuestions(w.goalId)).some((q) => q.opportunityId === id);
    }
    if (!raised && pass > 0) break;
  }
  if (!found) return { attempts, accepted: null, links };
  // The qualifying schedule is built again from the records as they now stand and becomes the current revision, so
  // what review and publication read is Brain's check of it after every alternative was judged.
  const built = await construct(w, found.id, [...w.ids.values()].filter((x) => x !== found.id).map((x) => ({ opportunityId: x, why: (links.get(x) ?? []).length ? `Brain's planner: ${(links.get(x) ?? []).join('; ').slice(0, 300)}` : 'judged in the search: see the attempts record' })));
  const submitted = await submit(built.revision);
  const a: Attempt = { ...found.a, revisionId: submitted.revision.revisionId, digest: submitted.revision.digest, status: submitted.brain.financial?.status ?? null, lowerBound: submitted.brain.revisionEvaluation?.financial.probability?.lowerBound ?? null, problems: submitted.problems.map((p) => `${p.code}: ${p.detail}`), gaps: submitted.brain.revisionEvaluation?.gaps ?? [], arithmetic: built.arithmetic };
  attempts.push(a);
  return { attempts, accepted: a.status === 'ACCEPTED' && !a.problems.length ? { ...a, submitted, built } : null, links };
}

