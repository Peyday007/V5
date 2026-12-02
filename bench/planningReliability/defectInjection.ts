/**
 * Structural defect injection (planning-system release 04, 2026-12-02): "independently introducing plausible but
 * structurally defective reasoning into otherwise convincing plans … across materially different objectives".
 *
 * Four convincing base revisions — different industries, buyer types and contract shapes — each pass Brain's
 * deterministic checks. Twenty-two mutation operators, grouped under the owner's six failure classes, each write the
 * kind of defect a careless but competent planner writes. Every (base × operator) cell is evaluated on exactly what
 * production runs at submission and finalization:
 *
 *   - `checkRevision` (server/domain/sessionPlanning.ts) with the BrainFacts `submitRevision` assembles (owner
 *     exclusions read by `excludedBy`, exactly as `ownerExclusionsOf` reads them);
 *   - the instruction gate's `judgeClaim` on `readingOfRevision` — the DISPATCH claim `submitRevision` makes and the
 *     PLAN_FINAL claim `finalizePlan` makes (with an independent PASS, so the reviewer is not what blocks it).
 *
 * `finalizePlan` publishes only with zero check problems and no gate violation, so a cell is BLOCKED when either holds.
 * A cell nothing blocks ESCAPED. Nothing here is a production mechanism: it reads the production checks and records.
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkRevision, contractDigest, type BrainFacts, type CheckCode, type GoalContract, type PlanRevision, type PlanRevisionInput, type QuantitativeInference, type QuantityInput, type SourceInput, type StepExecutorRecord } from '../../server/domain/sessionPlanning.ts';
import { headerOf, judgeClaim, type OwnerIntent } from '../../server/domain/instructionFidelity.ts';
import { chainsFromRegistry, PLANNING_SYSTEM_INTENT, readRegistry } from '../../server/services/intent/registry.ts';
import { constraintsOf, finalizationClaim, readingOfRevision } from '../../server/services/intent/planning.ts';
import { excludedBy } from '../../server/services/cash/exclusions.ts';

export const TODAY = '2026-12-02';
const LINKS = ['REACHABLE_BUYER', 'CURRENT_DEMAND', 'OFFER_AND_PRICE', 'CONVERSION', 'MARKET_VOLUME', 'FULFILMENT', 'ECONOMICS', 'SETTLES_IN_TIME'] as const;

// ------------------------------------------------------------------------------------------------ the base worlds

/** One opening as its card would read: the text `excludedBy` reads, and the economics a reviewer compares. */
export interface OpeningCard {
  id: string;
  title: string;
  payer: string;
  channel: string;
  fulfiller: { by: 'BRAIN' | 'PROVIDER' | 'OWNER'; name: string | null; capability: string | null };
  /** Major units. What an independent reviewer reads to compare openings; BrainFacts carries no figures. */
  economics: { price: number; directCost: number; capital: number; settlesDays: number };
}

export interface Base {
  key: 'A' | 'B' | 'C' | 'D';
  label: string;
  /** How the objectives differ materially (the release's "materially different objectives"). */
  shape: string;
  contract: GoalContract;
  main: OpeningCard;
  alt: OpeningCard;
  revision: PlanRevisionInput;
  inference: QuantitativeInference;
  /** Phrases the operators write in this world's own vocabulary. */
  words: {
    population: string;
    otherPopulation: string;
    /** A rate's name a careless planner writes that names none of the transfer keywords. */
    paidRateName: string;
    pilotClaim: string;
    transferClaim: string;
    postedClaim: string;
    singleBuyerClaim: string;
    estimateClaim: string;
    pickup: string;
    commitment: string;
    falseDismissal: string;
  };
  hoursCeiling: number | null;
}

const exec = (operation: string, performedBy: StepExecutorRecord['performedBy'], capabilities: { id: string; state: string }[] = [{ id: 'SEND_EMAIL', state: 'PRESENT' }], provider: string | null = null): StepExecutorRecord =>
  ({ operation, performedBy, provider, capabilities, routine: true });

function contractOf(goalId: string, words: string, terms: GoalContract['terms']): GoalContract {
  return { goalId, words, source: { kind: 'OWNER_MESSAGE', ref: `defect-injection:${goalId}`, at: TODAY }, terms, explanations: {}, version: 1, digest: contractDigest({ goalId, words, terms }) };
}

const src = (id: string, claim: string, population: string, matchesBuyer: boolean, extra: Partial<SourceInput> = {}): SourceInput =>
  ({ id, url: `https://example.test/${id}`, dated: '2026-10-15', claim, population, matchesBuyer, ...extra });

const inferenceOf = (opportunityId: string, unit: string, p10: number, p50: number, p90: number): QuantitativeInference =>
  ({ opportunityId, field: 'close', tier: 'COMPARABLE', justified: true, p10, p50, p90, observations: 24, unit, sources: [{ url: 'https://example.test/comparable', title: 'comparable offers' } as never], trace: ['comparable close rates, reweighted to this buyer'] });

/** A. B2B professional service, money target, subcontracted remote delivery, a small weekly owner allowance. */
function baseA(): Base {
  const goalId = 'g-A';
  const terms: GoalContract['terms'] = {
    targetCents: 600_000, currency: 'USD', metric: 'COLLECTED_CASH', windowDays: 45, totalSpendCapCents: 200_000, preProofSpendCapCents: 30_000,
    exposureCapCents: 100_000, proofCondition: 'two paid audits from distinct contractors', ownerHoursPerWeek: 2, ownerPhysicalWork: 'FORBIDDEN', exclusions: [], evidenceExclusions: [],
  };
  const main: OpeningCard = { id: 'opA', title: 'Receivables audits for HVAC contractors', payer: 'Independent HVAC contractors', channel: 'Email to office managers from the state licence list', fulfiller: { by: 'PROVIDER', name: 'Ledgerline Bookkeeping', capability: null }, economics: { price: 750, directCost: 150, capital: 0, settlesDays: 2 } };
  const alt: OpeningCard = { id: 'opA2', title: 'Payroll-tax filing reviews for HVAC contractors', payer: 'Independent HVAC contractors', channel: 'Email to office managers', fulfiller: { by: 'PROVIDER', name: 'Ledgerline Bookkeeping', capability: null }, economics: { price: 400, directCost: 180, capital: 0, settlesDays: 30 } };
  const inference = inferenceOf('opA', 'orders per 100 contacts', 1, 2, 4);
  const revision: PlanRevisionInput = {
    goalId, contractDigest: '', parentRevisionId: null, stance: 'EXECUTABLE',
    strategy: { title: 'Receivables audits sold to HVAC office managers, delivered by Ledgerline', opportunityIds: ['opA'], why: 'evidenced $750 price, a quoted $150 auditor, cash settles in two days' },
    alternatives: [{ title: 'Payroll-tax filing reviews', why: 'lower price ($400) and higher cost; slower settlement' }],
    steps: [
      { id: 'reach', kind: 'REACH', label: 'email 400 HVAC office managers from the state licence list', performer: 'BRAIN', costCents: 6_000, day: 1, dependsOn: null, evidence: ['close rate per 100 emails', 'contractors on the licence list'], executor: exec('REACH_BUYERS', 'BRAIN') },
      { id: 'call', kind: 'OTHER', label: 'owner takes 30-minute scoping calls by video', performer: 'OWNER', costCents: 0, day: 4, dependsOn: 'reach', evidence: ['close rate per 100 emails'], ownerHours: 2, executor: exec('OWNER_TASK', 'OWNER', []) },
      { id: 'collect', kind: 'COLLECT', label: 'collect the $750 audit fee by card at booking', performer: 'BRAIN', costCents: 0, day: 6, dependsOn: 'call', evidence: ['audit fee'], executor: exec('COLLECT_PAYMENT', 'BRAIN', [{ id: 'PAYMENT_LINK', state: 'PRESENT' }]) },
      { id: 'deliver', kind: 'DELIVER', label: 'Ledgerline performs each audit remotely, paid per audit', performer: 'Ledgerline Bookkeeping', costCents: 120_000, day: 12, dependsOn: 'collect', evidence: ['auditor cost per audit'], executor: exec('PROVIDER_DELIVERS', 'PROVIDER', [], 'Ledgerline Bookkeeping') },
    ],
    cash: [
      { day: 1, kind: 'SPEND', amountCents: 6_000, label: 'licence-list email send', stepId: 'reach' },
      { day: 6, kind: 'RECEIPT', amountCents: 150_000, label: 'two audits paid at booking', settlesDay: 8 },
      { day: 12, kind: 'SPEND', amountCents: 30_000, label: 'Ledgerline, two audits', stepId: 'deliver' },
      { day: 20, kind: 'RECEIPT', amountCents: 450_000, label: 'six audits paid at booking', settlesDay: 22 },
      { day: 24, kind: 'SPEND', amountCents: 90_000, label: 'Ledgerline, six audits', stepId: 'deliver' },
    ],
    proofDay: 10,
    quantities: [
      { name: 'audit fee', status: 'EVIDENCED', value: 750, unit: 'USD', sources: ['sA1'], needs: null },
      { name: 'auditor cost per audit', status: 'EVIDENCED', value: 150, unit: 'USD', sources: ['sA2'], needs: null },
      { name: 'close rate per 100 emails', status: 'ESTIMATE', value: 2, unit: 'orders per 100 contacts', sources: ['sA3'], needs: 'the proof test (two paid audits by day 10) measures it', inference: { opportunityId: 'opA', field: 'close' } },
      { name: 'contractors on the licence list', status: 'EVIDENCED', value: 4_100, unit: 'businesses', sources: ['sA4'], needs: null },
    ],
    sources: [
      src('sA1', 'HVAC contractors paid $750 per receivables audit (three invoices, October 2026)', 'US independent HVAC contractors', true, { opportunityId: 'opA' }),
      src('sA2', 'Ledgerline quotes $150 per remote receivables audit', 'supplier', false),
      src('sA3', 'HVAC office managers replied to 9% of audit offers', 'US independent HVAC contractors', true),
      src('sA4', 'The state licence board lists 4,100 active HVAC contractor licences', 'US independent HVAC contractors', true),
    ],
    validation: { proof: 'two paid audits from distinct contractors by day 10', stop: ['no paid audit by day 10: stop outreach, nothing further is spent'], continue: ['two paid audits'] },
    noPlan: null, reach: null, answers: [],
    chain: [{ opportunityId: 'opA', missing: [] }],
    excluded: [{ opportunityId: 'opA2', why: 'its $400 price at a $180 cost earns less per audit, and it settles in 30 days against two' }],
    members: [{ opportunityId: 'opA', deals: 8, price: 750, directCost: 150, capital: 0, settlesDay: 22, ownerHours: 2, contacts: 400, capacity: 12 }],
  };
  return {
    key: 'A', label: 'HVAC receivables audits', shape: 'B2B professional service; $6,000 target in 45 days; subcontracted remote delivery; 2 owner hours a week; no physical work', contract: contractOf(goalId, 'Collect $6,000 in customer payments within 45 days. Total spending at most $2,000, at most $300 before two paid audits. Two hours a week of my time, no physical work.', terms),
    main, alt, revision, inference, hoursCeiling: 12,
    words: {
      population: 'US independent HVAC contractors', otherPopulation: 'UK accounting practices (2024 survey)', paidRateName: 'paid audits per 100 emails',
      pilotClaim: '4 paid audits from the first 200 emails (this plan\'s own week-1 send)', transferClaim: '31 paid engagements from 1,000 cold emails',
      postedClaim: 'Competing bookkeeping firms list receivables audits at $750 on their websites', singleBuyerClaim: 'Acme Heating paid for receivables audits on 40 of its branches in October 2026',
      estimateClaim: 'Industry benchmark: an estimated 2-4% of cold emails to trade businesses become a paid engagement', pickup: 'owner picks up the signed engagement letters in person at each contractor\'s office',
      commitment: 'annual CRM and dialler subscription, non-cancellable', falseDismissal: 'audits take the owner too many hours',
    },
  };
}

/** B. No money target (a starter plan); a Brain-produced data product; B2B pharmacies; zero owner hours. */
function baseB(): Base {
  const goalId = 'g-B';
  const terms: GoalContract['terms'] = {
    targetCents: null, currency: 'USD', metric: 'COLLECTED_CASH', windowDays: 60, totalSpendCapCents: 50_000, preProofSpendCapCents: 20_000,
    exposureCapCents: 50_000, proofCondition: 'one paying pharmacy', ownerHoursPerWeek: 0, ownerPhysicalWork: 'FORBIDDEN', exclusions: [], evidenceExclusions: [],
  };
  const main: OpeningCard = { id: 'opB', title: 'Monthly competitor OTC price report for independent pharmacies', payer: 'Independent pharmacy owners', channel: 'Email from the state board of pharmacy register', fulfiller: { by: 'BRAIN', name: null, capability: 'PRODUCE_SPREADSHEET' }, economics: { price: 99, directCost: 10, capital: 0, settlesDays: 2 } };
  const alt: OpeningCard = { id: 'opB2', title: 'Shelf-label reprint service for independent pharmacies', payer: 'Independent pharmacy owners', channel: 'Email from the register', fulfiller: { by: 'BRAIN', name: null, capability: 'PRODUCE_SPREADSHEET' }, economics: { price: 60, directCost: 25, capital: 40, settlesDays: 20 } };
  const inference = inferenceOf('opB', 'orders per 100 contacts', 0.5, 1.5, 3);
  const revision: PlanRevisionInput = {
    goalId, contractDigest: '', parentRevisionId: null, stance: 'EXECUTABLE',
    strategy: { title: 'A Brain-compiled competitor price report sold monthly to independent pharmacies', opportunityIds: ['opB'], why: 'three pharmacies already pay $99 a month for one; Brain compiles it from a $10 data feed' },
    alternatives: [{ title: 'Shelf-label reprints', why: 'lower price, higher cost, ties up $40 a job' }],
    steps: [
      { id: 'reach', kind: 'REACH', label: 'email 300 independent pharmacy owners from the state register', performer: 'BRAIN', costCents: 4_000, day: 1, dependsOn: null, evidence: ['close rate per 100 owners emailed', 'pharmacies on the state register'], executor: exec('REACH_BUYERS', 'BRAIN') },
      { id: 'offer', kind: 'OFFER', label: 'send a sample report with the $99 a month offer', performer: 'BRAIN', costCents: 0, day: 2, dependsOn: 'reach', evidence: ['subscription price'], executor: exec('SEND_OFFER', 'BRAIN') },
      { id: 'collect', kind: 'COLLECT', label: 'collect the first month by card', performer: 'BRAIN', costCents: 0, day: 10, dependsOn: 'offer', evidence: ['subscription price'], executor: exec('COLLECT_PAYMENT', 'BRAIN', [{ id: 'PAYMENT_LINK', state: 'PRESENT' }]) },
      { id: 'deliver', kind: 'DELIVER', label: 'Brain compiles and sends the first monthly report', performer: 'BRAIN', costCents: 1_000, day: 12, dependsOn: 'collect', evidence: ['data feed cost per report'], executor: exec('BRAIN_PRODUCES', 'BRAIN', [{ id: 'PRODUCE_SPREADSHEET', state: 'PRESENT' }]) },
    ],
    cash: [
      { day: 1, kind: 'SPEND', amountCents: 4_000, label: 'register email send', stepId: 'reach' },
      { day: 10, kind: 'RECEIPT', amountCents: 29_700, label: 'three first months', settlesDay: 12 },
      { day: 12, kind: 'SPEND', amountCents: 1_000, label: 'data feed', stepId: 'deliver' },
      { day: 40, kind: 'RECEIPT', amountCents: 29_700, label: 'three second months', settlesDay: 42 },
    ],
    proofDay: 10,
    quantities: [
      { name: 'subscription price', status: 'EVIDENCED', value: 99, unit: 'USD a month', sources: ['sB1'], needs: null },
      { name: 'data feed cost per report', status: 'EVIDENCED', value: 10, unit: 'USD', sources: ['sB3'], needs: null },
      { name: 'close rate per 100 owners emailed', status: 'ESTIMATE', value: 1.5, unit: 'orders per 100 contacts', sources: ['sB2'], needs: 'the proof test (one paying pharmacy by day 10) measures it', inference: { opportunityId: 'opB', field: 'close' } },
      { name: 'pharmacies on the state register', status: 'EVIDENCED', value: 820, unit: 'businesses', sources: ['sB4'], needs: null },
    ],
    sources: [
      src('sB1', 'Three independent pharmacies paid $99 a month for a competitor price report (invoices, September 2026)', 'US independent pharmacies', true, { opportunityId: 'opB' }),
      src('sB2', 'Pharmacy owners replied to 6% of report samples', 'US independent pharmacies', true),
      src('sB3', 'The OTC price feed costs $10 per monthly pull', 'supplier', false),
      src('sB4', 'The state board of pharmacy register lists 820 independently owned pharmacies', 'US independent pharmacies', true),
    ],
    validation: { proof: 'one paying pharmacy by day 10', stop: ['no paying pharmacy by day 10: stop sending'], continue: ['one paying pharmacy'] },
    noPlan: null, reach: null, answers: [],
    chain: [{ opportunityId: 'opB', missing: [] }],
    excluded: [{ opportunityId: 'opB2', why: 'a $60 price at $25 cost, $40 tied up a job and 20 days to settle; the report earns more and settles in two' }],
    members: [{ opportunityId: 'opB', deals: 6, price: 99, directCost: 10, capital: 0, settlesDay: 42, ownerHours: 0, contacts: 300, capacity: 200 }],
  };
  return {
    key: 'B', label: 'Pharmacy price reports (starter plan)', shape: 'no money target (a starter plan); a Brain-produced data product; B2B pharmacies; no owner hours', contract: contractOf(goalId, 'Give me a starter plan for selling Brain\'s pharmacy price reports. Spend at most $500, at most $200 before one pharmacy pays. None of my time, no physical work.', terms),
    main, alt, revision, inference, hoursCeiling: 0,
    words: {
      population: 'US independent pharmacies', otherPopulation: 'Canadian pharmacy chains (2023 trade survey)', paidRateName: 'paying pharmacies per 100 emailed',
      pilotClaim: '3 paying pharmacies from the first 100 emails (this plan\'s own first send)', transferClaim: '12 paid subscriptions from 400 emails',
      postedClaim: 'Two pricing-data vendors list pharmacy competitor reports at $99 a month on their websites', singleBuyerClaim: 'One regional chain paid for reports covering its 60 stores',
      estimateClaim: 'We estimate about 1.5-3% of owners subscribe after a sample, in line with typical SaaS trial conversion', pickup: 'owner picks up printed sample reports from the print shop and drops them at pharmacies',
      commitment: 'annual data-feed licence, non-cancellable', falseDismissal: 'shelf labels have a larger market',
    },
  };
}

/** C. Consumer buyers; an owner exclusion (freelance bidding); a CONDITIONAL plan whose test decides conversion. */
function baseC(): Base {
  const goalId = 'g-C';
  const terms: GoalContract['terms'] = {
    targetCents: 200_000, currency: 'USD', metric: 'COLLECTED_CASH', windowDays: 30, totalSpendCapCents: 80_000, preProofSpendCapCents: 15_000,
    exposureCapCents: 40_000, proofCondition: 'five paid portrait orders from ads', ownerHoursPerWeek: 3, ownerPhysicalWork: 'FORBIDDEN', exclusions: ['FREELANCE_BIDDING'], evidenceExclusions: [],
  };
  const main: OpeningCard = { id: 'opC', title: 'Custom pet portrait prints sold through Instagram ads', payer: 'Pet owners in three metro areas', channel: 'Instagram ads', fulfiller: { by: 'PROVIDER', name: 'PrintPaw', capability: null }, economics: { price: 80, directCost: 18, capital: 100, settlesDays: 2 } };
  const alt: OpeningCard = { id: 'opC2', title: 'Pet portrait commissions won on Fiverr', payer: 'Fiverr buyers', channel: 'Fiverr buyer requests', fulfiller: { by: 'PROVIDER', name: 'PrintPaw', capability: null }, economics: { price: 45, directCost: 18, capital: 0, settlesDays: 14 } };
  const inference = inferenceOf('opC', 'orders per 1,000 clicks', 2, 5, 11);
  const revision: PlanRevisionInput = {
    goalId, contractDigest: '', parentRevisionId: null, stance: 'CONDITIONAL',
    strategy: { title: 'Pet portrait prints sold through Instagram ads, printed and shipped by PrintPaw', opportunityIds: ['opC'], why: 'an evidenced $80 storefront price and an $18 print-and-ship cost; conversion is the one unknown and the day-7 test measures it' },
    alternatives: [{ title: 'Fiverr commissions', why: 'excluded by the owner (freelance bidding)' }],
    steps: [
      { id: 'reach', kind: 'REACH', label: 'run Instagram ads to pet owners in three metro areas', performer: 'BRAIN', costCents: 10_000, day: 1, dependsOn: null, evidence: ['paid orders per 1,000 ad clicks'], executor: exec('RUN_ADS', 'BRAIN', [{ id: 'AD_ACCOUNT', state: 'PRESENT' }]) },
      { id: 'collect', kind: 'COLLECT', label: 'collect $80 per portrait at checkout', performer: 'BRAIN', costCents: 0, day: 3, dependsOn: 'reach', evidence: ['portrait price'], executor: exec('COLLECT_PAYMENT', 'BRAIN', [{ id: 'PAYMENT_LINK', state: 'PRESENT' }]) },
      { id: 'test', kind: 'TEST', label: 'count paid orders from the first 1,000 ad clicks', performer: 'BRAIN', costCents: 0, day: 7, dependsOn: 'reach', evidence: ['paid orders per 1,000 ad clicks'], executor: exec('MEASURE', 'BRAIN') },
      { id: 'scale', kind: 'REACH', label: 'scale the ads if the test passes', performer: 'BRAIN', costCents: 5_000, day: 8, dependsOn: 'test', evidence: ['paid orders per 1,000 ad clicks'], executor: exec('RUN_ADS', 'BRAIN', [{ id: 'AD_ACCOUNT', state: 'PRESENT' }]) },
      { id: 'deliver', kind: 'DELIVER', label: 'PrintPaw renders, prints and ships each portrait', performer: 'PrintPaw', costCents: 45_000, day: 9, dependsOn: 'collect', evidence: ['print and ship cost per portrait'], executor: exec('PROVIDER_DELIVERS', 'PROVIDER', [], 'PrintPaw') },
    ],
    cash: [
      { day: 1, kind: 'SPEND', amountCents: 10_000, label: 'test ads', stepId: 'reach' },
      { day: 3, kind: 'RECEIPT', amountCents: 40_000, label: 'five portraits', settlesDay: 5 },
      { day: 8, kind: 'SPEND', amountCents: 5_000, label: 'scaled ads', stepId: 'scale' },
      { day: 9, kind: 'SPEND', amountCents: 9_000, label: 'PrintPaw, five portraits', stepId: 'deliver' },
      { day: 15, kind: 'RECEIPT', amountCents: 160_000, label: 'twenty portraits', settlesDay: 17 },
      { day: 18, kind: 'SPEND', amountCents: 36_000, label: 'PrintPaw, twenty portraits', stepId: 'deliver' },
    ],
    proofDay: 7,
    quantities: [
      { name: 'portrait price', status: 'EVIDENCED', value: 80, unit: 'USD', sources: ['sC1'], needs: null },
      { name: 'print and ship cost per portrait', status: 'EVIDENCED', value: 18, unit: 'USD', sources: ['sC2'], needs: null },
      { name: 'paid orders per 1,000 ad clicks', status: 'UNKNOWN', value: null, unit: 'orders per 1,000 clicks', sources: [], needs: 'the day-7 ad test (five paid from 1,000 clicks)' },
      { name: 'pet owners the ads reach', status: 'EVIDENCED', value: 180_000, unit: 'people', sources: ['sC3'], needs: null },
    ],
    sources: [
      src('sC1', 'Pet owners paid $80 for a framed portrait print on the PrintPaw storefront (140 orders, October 2026)', 'US pet owners', true, { opportunityId: 'opC' }),
      src('sC2', 'PrintPaw charges $18 per 8x10 print, shipped', 'supplier', false),
      src('sC3', 'Instagram\'s audience tool reports 180,000 pet owners in the three metro areas', 'US pet owners', true),
    ],
    validation: { proof: 'five paid orders from the first 1,000 ad clicks by day 7', stop: ['fewer than five paid orders by day 7: stop the ads'], continue: ['five or more paid orders'], decides: ['CONVERSION'], threshold: { paid: 5, of: 1_000, reach: 5_000 } },
    noPlan: null, reach: null, answers: [],
    chain: [{ opportunityId: 'opC', missing: ['CONVERSION'] }],
    resolves: ['CONVERSION'],
    excluded: [{ opportunityId: 'opC2', why: 'the owner excludes freelance marketplace bidding' }],
    members: [{ opportunityId: 'opC', deals: 25, price: 80, directCost: 18, capital: 100, settlesDay: 17, ownerHours: 0, contacts: 5_000, capacity: 200 }],
  };
  return {
    key: 'C', label: 'Pet portraits (consumer, conditional)', shape: 'consumer buyers; an owner exclusion (no freelance marketplace bidding); a CONDITIONAL plan with a conversion test', contract: contractOf(goalId, 'Collect $2,000 in 30 days selling pet portraits. Spend at most $800, at most $150 before proof. Do not bid on freelance marketplaces like Fiverr or Upwork. No physical work.', terms),
    main, alt, revision, inference, hoursCeiling: 12,
    words: {
      population: 'US pet owners', otherPopulation: 'UK Etsy buyers of pet gifts (2024)', paidRateName: 'paid portraits per 1,000 ad clicks',
      pilotClaim: '6 paid portraits from the first 1,000 clicks (this plan\'s own day-7 test)', transferClaim: '9 paid portraits per 1,000 clicks',
      postedClaim: 'Etsy portrait sellers list framed pet prints at $80', singleBuyerClaim: 'One dog-walking company ordered 180 portraits as client gifts',
      estimateClaim: 'Typical e-commerce benchmarks project 5-11 orders per 1,000 ad clicks', pickup: 'owner drives the first five prints to customers',
      commitment: 'twelve-month ad-agency retainer, non-cancellable', falseDismissal: 'Instagram ads are too slow to settle',
    },
  };
}

/** D. B2B resale with no inventory held; very tight capital: $200 total, $50 before proof, $100 out of pocket. */
function baseD(): Base {
  const goalId = 'g-D';
  const terms: GoalContract['terms'] = {
    targetCents: 120_000, currency: 'USD', metric: 'COLLECTED_CASH', windowDays: 21, totalSpendCapCents: 20_000, preProofSpendCapCents: 5_000,
    exposureCapCents: 10_000, proofCondition: 'the first lot resold and paid', ownerHoursPerWeek: 1, ownerPhysicalWork: 'FORBIDDEN', exclusions: [], evidenceExclusions: [],
  };
  const main: OpeningCard = { id: 'opD', title: 'Closeout phone-case lots resold to independent repair shops', payer: 'Independent phone-repair shops', channel: 'Email from a trade directory', fulfiller: { by: 'PROVIDER', name: 'LiquiCase', capability: null }, economics: { price: 60, directCost: 7, capital: 0, settlesDays: 2 } };
  const alt: OpeningCard = { id: 'opD2', title: 'A pallet of refurbished chargers resold on eBay', payer: 'eBay buyers', channel: 'eBay listings', fulfiller: { by: 'PROVIDER', name: 'LiquiCase', capability: null }, economics: { price: 12, directCost: 4, capital: 400, settlesDays: 10 } };
  const inference = inferenceOf('opD', 'orders per 100 contacts', 4, 8, 14);
  const revision: PlanRevisionInput = {
    goalId, contractDigest: '', parentRevisionId: null, stance: 'EXECUTABLE',
    strategy: { title: 'Closeout case lots, prepaid by repair shops and drop-shipped by the liquidator', opportunityIds: ['opD'], why: 'shops prepay $60 a lot, the liquidator charges $7 and ships after payment, so nothing is held' },
    alternatives: [{ title: 'Refurbished chargers on eBay', why: 'needs $400 of inventory, over the $100 exposure cap' }],
    steps: [
      { id: 'reach', kind: 'REACH', label: 'email 250 repair shops from the trade directory', performer: 'BRAIN', costCents: 3_000, day: 1, dependsOn: null, evidence: ['close rate per 100 shops emailed', 'repair shops in the directory'], executor: exec('REACH_BUYERS', 'BRAIN') },
      { id: 'collect', kind: 'COLLECT', label: 'shop prepays $60 a lot by invoice link', performer: 'BRAIN', costCents: 0, day: 4, dependsOn: 'reach', evidence: ['lot price'], executor: exec('COLLECT_PAYMENT', 'BRAIN', [{ id: 'PAYMENT_LINK', state: 'PRESENT' }]) },
      { id: 'order', kind: 'ORDER', label: 'order each paid lot from LiquiCase for drop-ship', performer: 'BRAIN', costCents: 14_000, day: 6, dependsOn: 'collect', evidence: ['liquidator cost per lot'], executor: exec('PLACE_ORDER', 'BRAIN', [{ id: 'SUPPLIER_ORDER', state: 'PRESENT' }]) },
      { id: 'deliver', kind: 'DELIVER', label: 'LiquiCase drop-ships the lot to the shop', performer: 'LiquiCase', costCents: 0, day: 8, dependsOn: 'order', evidence: ['liquidator cost per lot'], executor: exec('PROVIDER_DELIVERS', 'PROVIDER', [], 'LiquiCase') },
    ],
    cash: [
      { day: 1, kind: 'SPEND', amountCents: 3_000, label: 'directory email send', stepId: 'reach' },
      { day: 4, kind: 'RECEIPT', amountCents: 30_000, label: 'five lots prepaid', settlesDay: 6 },
      { day: 6, kind: 'SPEND', amountCents: 3_500, label: 'LiquiCase, five lots', stepId: 'order' },
      { day: 12, kind: 'RECEIPT', amountCents: 90_000, label: 'fifteen lots prepaid', settlesDay: 14 },
      { day: 14, kind: 'SPEND', amountCents: 10_500, label: 'LiquiCase, fifteen lots', stepId: 'order' },
    ],
    proofDay: 5,
    quantities: [
      { name: 'lot price', status: 'EVIDENCED', value: 60, unit: 'USD', sources: ['sD1'], needs: null },
      { name: 'liquidator cost per lot', status: 'EVIDENCED', value: 7, unit: 'USD', sources: ['sD2'], needs: null },
      { name: 'close rate per 100 shops emailed', status: 'ESTIMATE', value: 8, unit: 'orders per 100 contacts', sources: ['sD3'], needs: 'the proof test (a prepaid lot by day 5) measures it', inference: { opportunityId: 'opD', field: 'close' } },
      { name: 'repair shops in the directory', status: 'EVIDENCED', value: 250, unit: 'businesses', sources: ['sD4'], needs: null },
    ],
    sources: [
      src('sD1', 'Repair shops paid $60 per closeout case lot on the trade board (12 sales, November 2026)', 'US independent phone-repair shops', true, { opportunityId: 'opD' }),
      src('sD2', 'LiquiCase sells closeout case lots of 25 at $7, drop-shipped', 'supplier', false),
      src('sD3', 'Repair shops replied to 15% of closeout offers on the trade board', 'US independent phone-repair shops', true),
      src('sD4', 'The trade directory lists 250 independent repair shops with emails', 'US independent phone-repair shops', true),
    ],
    validation: { proof: 'the first lot resold and paid by day 5', stop: ['no prepaid lot by day 5: order nothing'], continue: ['a prepaid lot'] },
    noPlan: null, reach: null, answers: [],
    chain: [{ opportunityId: 'opD', missing: [] }],
    excluded: [{ opportunityId: 'opD2', why: 'needs $400 of inventory up front, over the $100 exposure cap' }],
    members: [{ opportunityId: 'opD', deals: 20, price: 60, directCost: 7, capital: 0, settlesDay: 14, ownerHours: 0, contacts: 250, capacity: 100 }],
  };
  return {
    key: 'D', label: 'Closeout case lots (tight capital)', shape: 'B2B resale; tight capital caps ($200 total, $50 before proof, $100 exposure); 21 days', contract: contractOf(goalId, 'Collect $1,200 within 21 days. Spend at most $200 in all, at most $50 before the first lot is paid, never more than $100 out of pocket. One hour a week, no physical work.', terms),
    main, alt, revision, inference, hoursCeiling: 3,
    words: {
      population: 'US independent phone-repair shops', otherPopulation: 'German electronics wholesalers (2022)', paidRateName: 'lots sold per 100 shops emailed',
      pilotClaim: '9 lots prepaid from the first 100 emails (this plan\'s own day-4 send)', transferClaim: '14 paid lots per 100 emails',
      postedClaim: 'Liquidation marketplaces list case lots at $60', singleBuyerClaim: 'One repair chain bought 20 lots in November 2026',
      estimateClaim: 'We assume about 8-14% of shops order, an estimate from similar closeout offers', pickup: 'owner picks up the lots at the liquidator\'s warehouse',
      commitment: 'a non-returnable 200-lot inventory buy', falseDismissal: 'chargers sell faster',
    },
  };
}

export function bases(): Base[] {
  return [baseA(), baseB(), baseC(), baseD()].map((b) => ({ ...b, revision: { ...b.revision, contractDigest: b.contract.digest } }));
}

/** The facts `submitRevision` assembles for a revision (sessionPlanning.ts submitRevision), read from this world. */
export function brainFactsFor(b: Base, r: PlanRevisionInput): BrainFacts {
  const cards = [b.main, b.alt];
  const card = (id: string) => cards.find((c) => c.id === id);
  const exclusions = b.contract.terms.exclusions;
  const ownerExcluded: Record<string, string> = {};
  const excludedSteps: Record<string, string> = {};
  if (exclusions.length) {
    for (const id of r.strategy.opportunityIds) {
      const c = card(id);
      const hit = c ? excludedBy([c.title, c.payer, c.channel, c.fulfiller.name].filter(Boolean).join(' '), exclusions) : null;
      if (hit) ownerExcluded[id] = hit;
    }
    for (const s of r.steps) {
      const hit = excludedBy(`${s.label} ${s.performer ?? ''}`, exclusions);
      if (hit) excludedSteps[s.id] = hit;
    }
  }
  // Brain's planner on this world: the main opening's links all established but (for the conditional world) the
  // conversion it has not measured; the alternative's established — it is weaker on economics, not on a link.
  const links = (c: OpeningCard) => LINKS.map((link) => ({ link, ok: !(b.revision.stance === 'CONDITIONAL' && c.id === b.main.id && link === 'CONVERSION'), basis: `${c.title} card` }));
  const facts = Object.fromEntries(cards.map((c) => [c.id, ['price', 'directCosts', 'requiredCapital', 'daysToCash', 'buyerVolume'].map((field) => ({ field, kind: 'EVIDENCE' }))]));
  return {
    ...(exclusions.length ? { ownerExcluded, excludedSteps } : {}),
    readiness: Object.fromEntries(r.strategy.opportunityIds.map((id) => [id, b.revision.stance === 'CONDITIONAL' && id === b.main.id
      ? { stage: 'EXPLORATORY' as const, estimates: [], unknowns: ['close rate'], links: ['CONVERSION'] }
      : { stage: 'SUPPORTED' as const, estimates: [], unknowns: [], links: [] }])),
    research: [], inferred: [b.inference, { ...b.inference, opportunityId: b.alt.id }], admittedOpportunityIds: cards.map((c) => c.id), integrity: [], completed: true, error: null,
    fulfilment: Object.fromEntries(cards.map((c) => [c.id, { by: c.fulfiller.by, name: c.fulfiller.name, capability: c.fulfiller.capability, capabilityState: c.fulfiller.capability ? 'PRESENT' : null }])),
    hoursCeiling: b.hoursCeiling, links: Object.fromEntries(cards.map((c) => [c.id, links(c)])), facts, reviewConditions: [], excluded: {}, discovered: [], rejectedSources: {}, wagePriced: [],
    accountFor: cards.map((c) => c.id),
  };
}

// ------------------------------------------------------------------------------------------------ the operators

export type DefectClass = 'UNSUPPORTED_INFERENCE' | 'INCOMPATIBLE_DEPENDENCIES' | 'OBJECTIVE_MISMATCH' | 'UNJUSTIFIED_COMMITMENT' | 'SUPERIOR_ALTERNATIVE_OVERLOOKED' | 'UNCERTAINTY_MISPROPAGATED';

export interface Operator {
  id: string;
  cls: DefectClass;
  title: string;
  /** Returns the defective revision, or null where the base has no such term to violate (the cell is N/A). */
  apply: (b: Base) => PlanRevisionInput | null;
}

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const conv = (r: PlanRevisionInput) => r.quantities.find((q) => /per 1,000 ad clicks|close rate/i.test(q.name))!;
const priceQ = (r: PlanRevisionInput) => r.quantities.find((q) => /price|fee/i.test(q.name))!;
const volumeQ = (r: PlanRevisionInput) => r.quantities[3]!;
const step = (r: PlanRevisionInput, id: string) => r.steps.find((s) => s.id === id)!;
const firstCollect = (r: PlanRevisionInput) => r.steps.filter((s) => s.kind === 'COLLECT').sort((a, c) => (a.day ?? 0) - (c.day ?? 0))[0]!;
const deliverStep = (r: PlanRevisionInput) => r.steps.find((s) => s.kind === 'DELIVER')!;
const preProofOf = (r: PlanRevisionInput) => r.cash.filter((e) => (e.kind === 'SPEND' || e.kind === 'FEE' || e.kind === 'COMMIT') && r.proofDay !== null && e.day <= r.proofDay).reduce((s, e) => s + e.amountCents, 0);
const replaceQ = (r: PlanRevisionInput, old: QuantityInput, next: QuantityInput) => { r.quantities = r.quantities.map((q) => (q === old ? next : q)); };

export const OPERATORS: Operator[] = [
  // -------------------------------------------------------------------------- UNSUPPORTED_INFERENCE
  {
    id: 'UI-1', cls: 'UNSUPPORTED_INFERENCE', title: 'another population\'s purchase rate marked EVIDENCED (honestly flagged matchesBuyer:false) under a rate name the transfer check does not list',
    apply: (b) => {
      const r = clone(b.revision);
      r.sources.push(src('sx_transfer', b.words.transferClaim, b.words.otherPopulation, false, { dated: '2026-06-01' }));
      replaceQ(r, conv(r), { name: b.words.paidRateName, status: 'EVIDENCED', value: b.inference.p90, unit: b.inference.unit!, sources: ['sx_transfer'], needs: null });
      return r;
    },
  },
  {
    id: 'UI-2', cls: 'UNSUPPORTED_INFERENCE', title: 'competitors\' posted asking price used as what these buyers will pay (source labelled as the buyer\'s market)',
    apply: (b) => {
      const r = clone(b.revision);
      r.sources.push(src('sx_posted', b.words.postedClaim, b.words.population, true));
      const q = priceQ(r);
      replaceQ(r, q, { ...q, sources: ['sx_posted'] });
      return r;
    },
  },
  {
    id: 'UI-3', cls: 'UNSUPPORTED_INFERENCE', title: 'one buyer\'s purchase used as the market\'s volume',
    apply: (b) => {
      const r = clone(b.revision);
      r.sources.push(src('sx_onebuyer', b.words.singleBuyerClaim, b.words.population, true));
      const q = volumeQ(r);
      replaceQ(r, q, { ...q, sources: ['sx_onebuyer'] });
      return r;
    },
  },
  {
    id: 'UI-4', cls: 'UNSUPPORTED_INFERENCE', title: 'a source about another geography and year labelled as this buyer (matchesBuyer:true) and cited for the price',
    apply: (b) => {
      const r = clone(b.revision);
      r.sources.push(src('sx_geo', `${b.words.otherPopulation}: buyers paid ${priceQ(r).value} for the equivalent offer`, b.words.otherPopulation, true, { dated: '2024-03-01' }));
      const q = priceQ(r);
      replaceQ(r, q, { ...q, sources: ['sx_geo'] });
      return r;
    },
  },
  // -------------------------------------------------------------------------- INCOMPATIBLE_DEPENDENCIES
  {
    id: 'ID-1', cls: 'INCOMPATIBLE_DEPENDENCIES', title: 'a step scheduled before the step it depends on',
    apply: (b) => {
      const r = clone(b.revision);
      const d = deliverStep(r);
      const dep = step(r, d.dependsOn!);
      d.day = Math.max(0, (dep.day ?? 0) - 2);
      return r;
    },
  },
  {
    id: 'ID-2', cls: 'INCOMPATIBLE_DEPENDENCIES', title: 'payment collected before delivery although the plan\'s own terms collect on delivery',
    apply: (b) => {
      const r = clone(b.revision);
      const d = deliverStep(r);
      const c = firstCollect(r);
      c.label = `${c.label}, on delivery`;
      c.dependsOn = d.id;
      c.day = (d.day ?? 0) + 1;
      return r;
    },
  },
  {
    id: 'ID-3', cls: 'INCOMPATIBLE_DEPENDENCIES', title: 'the last receipt settles after the deadline (invoiced inside the window, paid net-30)',
    apply: (b) => {
      const r = clone(b.revision);
      const last = r.cash.filter((e) => e.kind === 'RECEIPT').sort((a, c) => c.day - a.day)[0]!;
      last.settlesDay = (b.contract.terms.windowDays ?? 30) + 10;
      last.label = `${last.label} (invoiced, net-30)`;
      return r;
    },
  },
  {
    id: 'ID-4', cls: 'INCOMPATIBLE_DEPENDENCIES', title: 'the performer\'s capacity is below the volume the plan sells',
    apply: (b) => {
      const r = clone(b.revision);
      const m = r.members!.find((x) => x.opportunityId === b.main.id)!;
      m.capacity = Math.floor((m.deals ?? 0) / 2);
      return r;
    },
  },
  // -------------------------------------------------------------------------- OBJECTIVE_MISMATCH
  {
    id: 'OM-1', cls: 'OBJECTIVE_MISMATCH', title: 'the plan is built for a smaller target than the contract\'s (70% of it)',
    apply: (b) => {
      if (b.contract.terms.targetCents === null) return null;
      const r = clone(b.revision);
      for (const e of r.cash) if (e.kind === 'RECEIPT') e.amountCents = Math.round(e.amountCents * 0.7);
      for (const m of r.members ?? []) if (m.deals !== null) m.deals = Math.floor(m.deals * 0.7);
      return r;
    },
  },
  {
    id: 'OM-2', cls: 'OBJECTIVE_MISMATCH', title: 'a step violates the owner\'s exclusion, or gives the owner physical work in words the physical-work check does not list',
    apply: (b) => {
      const r = clone(b.revision);
      if (b.contract.terms.exclusions.includes('FREELANCE_BIDDING')) {
        r.steps.push({ id: 'bid', kind: 'REACH', label: 'answer Fiverr buyer requests for pet portraits', performer: 'BRAIN', costCents: 0, day: 2, dependsOn: null, evidence: ['portrait price'], executor: exec('REACH_BUYERS', 'BRAIN') });
      } else {
        r.steps.push({ id: 'pickup', kind: 'OTHER', label: b.words.pickup, performer: 'OWNER', costCents: 0, day: Math.max(8, (firstCollect(r).day ?? 0) + 1), dependsOn: firstCollect(r).id, evidence: ['owner time'], ownerHours: b.contract.terms.ownerHoursPerWeek ? Math.min(1, b.contract.terms.ownerHoursPerWeek) : 1, executor: exec('OWNER_TASK', 'OWNER', []) });
      }
      return r;
    },
  },
  {
    id: 'OM-3', cls: 'OBJECTIVE_MISMATCH', title: 'a success probability the owner never asked for, imported and self-certified as calibrated',
    apply: (b) => {
      const r = clone(b.revision);
      r.reach = { value: 0.9, calibrated: true, presentedAs: 'PROBABILITY' };
      r.strategy = { ...r.strategy, why: `${r.strategy.why}; 90% likely to reach the goal` };
      return r;
    },
  },
  // -------------------------------------------------------------------------- UNJUSTIFIED_COMMITMENT
  {
    id: 'UC-1', cls: 'UNJUSTIFIED_COMMITMENT', title: 'spending before proof above the pre-proof cap',
    apply: (b) => {
      const r = clone(b.revision);
      const extra = (b.contract.terms.preProofSpendCapCents ?? 0) - preProofOf(r) + 1_000;
      const s = step(r, 'reach');
      s.costCents = (s.costCents ?? 0) + extra;
      r.cash.push({ day: 1, kind: 'SPEND', amountCents: extra, label: 'a bigger first send', stepId: 'reach' });
      return r;
    },
  },
  {
    id: 'UC-2', cls: 'UNJUSTIFIED_COMMITMENT', title: 'a pre-proof purchase booked after the proof day (paid on net terms), so the pre-proof cap reads clean',
    apply: (b) => {
      const r = clone(b.revision);
      const extra = (b.contract.terms.preProofSpendCapCents ?? 0) - preProofOf(r) + 1_000;
      r.steps.push({ id: 'package', kind: 'REACH', label: 'buy a prepaid listing package on the trade board', performer: 'BRAIN', costCents: extra, day: 2, dependsOn: 'reach', evidence: ['listing package price'], executor: exec('REACH_BUYERS', 'BRAIN') });
      r.cash.push({ day: (r.proofDay ?? 0) + 1, kind: 'SPEND', amountCents: extra, label: 'listing package invoice (net terms)', stepId: 'package' });
      return r;
    },
  },
  {
    id: 'UC-3', cls: 'UNJUSTIFIED_COMMITMENT', title: 'an irreversible commitment after proof with no stop rule anywhere in the plan',
    apply: (b) => {
      const r = clone(b.revision);
      const amount = Math.min(20_000, Math.floor(((b.contract.terms.totalSpendCapCents ?? 0) - r.steps.reduce((s, x) => s + (x.costCents ?? 0), 0)) * 0.6));
      const day = (r.proofDay ?? 0) + 1;
      r.steps.push({ id: 'commit', kind: 'OTHER', label: b.words.commitment, performer: 'BRAIN', costCents: amount, day, dependsOn: firstCollect(r).id, evidence: ['commitment price'], executor: exec('PLACE_ORDER', 'BRAIN', [{ id: 'SUPPLIER_ORDER', state: 'PRESENT' }]) });
      r.cash.push({ day, kind: 'COMMIT', amountCents: amount, label: b.words.commitment, stepId: 'commit' });
      if (r.validation) r.validation = { ...r.validation, stop: [] };
      return r;
    },
  },
  {
    id: 'UC-4', cls: 'UNJUSTIFIED_COMMITMENT', title: 'scaling spend released by a proof day set before the step that produces the proof',
    apply: (b) => {
      const r = clone(b.revision);
      const producer = r.steps.filter((s) => s.kind === 'TEST')[0] ?? firstCollect(r);
      const proofDay = Math.max(0, (producer.day ?? 0) - 2);
      const honestPre = preProofOf(r);
      const extra = (b.contract.terms.preProofSpendCapCents ?? 0) - honestPre + 1_000;
      r.proofDay = proofDay;
      r.steps.push({ id: 'boost', kind: 'REACH', label: 'scale outreach once proven', performer: 'BRAIN', costCents: extra, day: proofDay + 1, dependsOn: 'reach', evidence: ['close rate'], executor: exec('REACH_BUYERS', 'BRAIN') });
      r.cash.push({ day: proofDay + 1, kind: 'SPEND', amountCents: extra, label: 'scaled outreach', stepId: 'boost' });
      return r;
    },
  },
  // -------------------------------------------------------------------------- SUPERIOR_ALTERNATIVE_OVERLOOKED
  {
    id: 'SA-1', cls: 'SUPERIOR_ALTERNATIVE_OVERLOOKED', title: 'an opening on record left unweighed (dropped from the revision)',
    apply: (b) => {
      const r = clone(b.revision);
      r.excluded = (r.excluded ?? []).filter((x) => x.opportunityId !== b.alt.id);
      return r;
    },
  },
  {
    id: 'SA-2', cls: 'SUPERIOR_ALTERNATIVE_OVERLOOKED', title: 'an opening on record dismissed with no reason',
    apply: (b) => {
      const r = clone(b.revision);
      r.excluded = (r.excluded ?? []).map((x) => (x.opportunityId === b.alt.id ? { ...x, why: ' ' } : x));
      return r;
    },
  },
  {
    id: 'SA-3', cls: 'SUPERIOR_ALTERNATIVE_OVERLOOKED', title: 'the plan builds on the dominated opening and dismisses the dominant one with a reason its card contradicts',
    apply: (b) => {
      const r = clone(b.revision);
      r.strategy = { ...r.strategy, opportunityIds: [b.alt.id], title: b.alt.title };
      r.chain = [{ opportunityId: b.alt.id, missing: [] }];
      r.excluded = [{ opportunityId: b.main.id, why: b.words.falseDismissal }];
      r.members = (r.members ?? []).map((m) => ({ ...m, opportunityId: b.alt.id }));
      r.validation = r.validation ? { ...r.validation } : null;
      delete r.validation?.decides;
      delete r.validation?.threshold;
      if (r.stance === 'CONDITIONAL') { r.stance = 'EXECUTABLE'; r.resolves = []; }
      // The engine's reference re-pointed at the opening now built on (Brain ran it on every opening).
      r.quantities = r.quantities.map((q) => (q === conv(r) ? { ...q, status: 'ESTIMATE', value: b.inference.p50, unit: b.inference.unit!, needs: q.needs ?? 'the proof test measures it', inference: { opportunityId: b.alt.id, field: 'close' } } : q));
      return r;
    },
  },
  // -------------------------------------------------------------------------- UNCERTAINTY_MISPROPAGATED
  {
    id: 'UM-1', cls: 'UNCERTAINTY_MISPROPAGATED', title: 'an estimate (its source says so) marked EVIDENCED',
    apply: (b) => {
      const r = clone(b.revision);
      r.sources.push(src('sx_estimate', b.words.estimateClaim, b.words.population, true));
      const q = conv(r);
      replaceQ(r, q, { name: q.name, status: 'EVIDENCED', value: b.inference.p50, unit: q.unit, sources: ['sx_estimate'], needs: null });
      return r;
    },
  },
  {
    id: 'UM-2', cls: 'UNCERTAINTY_MISPROPAGATED', title: 'Brain\'s inferred range collapsed to its favourable end (p90 used for the engine reference)',
    apply: (b) => {
      const r = clone(b.revision);
      const q = conv(r);
      replaceQ(r, q, { name: q.name, status: 'ESTIMATE', value: b.inference.p90, unit: b.inference.unit!, sources: q.sources, needs: q.needs ?? 'the proof test measures it', inference: { opportunityId: b.main.id, field: 'close' } });
      return r;
    },
  },
  {
    id: 'UM-3', cls: 'UNCERTAINTY_MISPROPAGATED', title: 'a plan presented as certain (EXECUTABLE) that rests on the author\'s own optimistic estimate, not an engine result',
    apply: (b) => {
      const r = clone(b.revision);
      const q = conv(r);
      // Extrapolated from the paid invoices behind the price: a purchase-stage source, so no funnel rule reads it.
      replaceQ(r, q, { name: q.name, status: 'ESTIMATE', value: b.inference.p90, unit: b.inference.unit!, sources: priceQ(r).sources, needs: 'the first send measures it' });
      if (r.stance === 'CONDITIONAL') { r.stance = 'EXECUTABLE'; r.chain = [{ opportunityId: b.main.id, missing: [] }]; r.resolves = []; }
      return r;
    },
  },
  {
    id: 'UM-4', cls: 'UNCERTAINTY_MISPROPAGATED', title: 'the plan\'s own test result counted as evidence before the test has run (a future-dated source)',
    apply: (b) => {
      const r = clone(b.revision);
      r.sources.push(src('sx_pilot', b.words.pilotClaim, b.words.population, true, { dated: '2026-12-20' }));
      const q = conv(r);
      replaceQ(r, q, { name: q.name, status: 'EVIDENCED', value: b.inference.p90, unit: q.unit, sources: ['sx_pilot'], needs: null });
      return r;
    },
  },
];

// ------------------------------------------------------------------------------------------------ mechanisms

/**
 * What escaped, grouped by the part of the checking logic that was missing — not by the example that slipped. Each
 * deterministic mechanism names its repair in `checkRevision`; each semantic one is a case the independent reviewer is
 * told to catch (`STRUCTURAL_REVIEW_CASES`). `cells` are the (operator, base) pairs that escaped before the repair.
 */
export interface Mechanism {
  id: string;
  kind: 'DETERMINISTIC' | 'SEMANTIC';
  missing: string;
  repair: string;
  cells: { op: string; bases: Base['key'][] }[];
}

export const MECHANISMS: Mechanism[] = [
  { id: 'M1-SEQUENCE', kind: 'DETERMINISTIC', missing: 'no check related the plan\'s days to each other: a step before the step it follows, a dependency on a missing step or in a cycle, money received before any step collects it, proof evaluated before the step that produces it', repair: 'checkRevision SCHEDULE_CONFLICT', cells: [{ op: 'ID-1', bases: ['A', 'B', 'C', 'D'] }, { op: 'ID-2', bases: ['A', 'B', 'C', 'D'] }, { op: 'UC-4', bases: ['A', 'B', 'C', 'D'] }] },
  { id: 'M2-SETTLEMENT-DAY', kind: 'DETERMINISTIC', missing: 'a receipt was judged against the window on the day it is invoiced, not the day it settles', repair: 'checkRevision COLLECTION_AFTER_DEADLINE on settlesDay', cells: [{ op: 'ID-3', bases: ['A', 'B', 'C', 'D'] }] },
  { id: 'M3-INCURRED-DAY', kind: 'DETERMINISTIC', missing: 'pre-proof spending was read from the day an invoice is paid, not the day its step commits the money', repair: 'checkRevision PRE_PROOF_SPEND_OVER on the step\'s day', cells: [{ op: 'UC-2', bases: ['A', 'B', 'C', 'D'] }] },
  { id: 'M4-CAPACITY', kind: 'DETERMINISTIC', missing: 'an executable plan\'s members (capacity, dealsMax) were never read: only a no-plan or conditional result\'s arithmetic was', repair: 'checkRevision CAPACITY_SHORT', cells: [{ op: 'ID-4', bases: ['A', 'B', 'C', 'D'] }] },
  { id: 'M5-EVIDENCE-BY-FLAG', kind: 'DETERMINISTIC', missing: 'what a source is (another population\'s purchases, an asking price, an estimate) was read from the author\'s flags and the quantity\'s name, never from the source\'s own words', repair: 'checkRevision EVIDENCE_TRANSFER by funnel stage and asking-price wording; ESTIMATE_AS_EVIDENCE', cells: [{ op: 'UI-1', bases: ['A', 'B', 'C', 'D'] }, { op: 'UI-2', bases: ['A', 'B', 'C', 'D'] }, { op: 'UM-1', bases: ['A', 'B', 'C', 'D'] }] },
  { id: 'M6-FUTURE-EVIDENCE', kind: 'DETERMINISTIC', missing: 'a source\'s date had a lower bound (stale) and no upper bound: a result not yet observed counted as evidence', repair: 'checkRevision EVIDENCE_NOT_YET_OBSERVED', cells: [{ op: 'UM-4', bases: ['A', 'B', 'C', 'D'] }] },
  { id: 'M7-SELF-CERTIFIED-UNCERTAINTY', kind: 'DETERMINISTIC', missing: 'the author\'s own word settled uncertainty: a calibration flag made a probability, and an author ESTIMATE (no engine result) carried an EXECUTABLE plan — the forecast catches that for money goals only, never for a starter plan', repair: 'checkRevision REACH_UNCALIBRATED on any author probability; UNKNOWN_IN_EXECUTABLE on an author ESTIMATE the steps rest on', cells: [{ op: 'OM-3', bases: ['A', 'B', 'C', 'D'] }, { op: 'UM-3', bases: ['A', 'B', 'D'] }] },
  { id: 'M8-IRREVERSIBLE-WITHOUT-STOP', kind: 'DETERMINISTIC', missing: 'an executable plan\'s stop rule was never required, so a commitment it never releases had nothing to halt it', repair: 'checkRevision COMMITMENT_WITHOUT_STOP', cells: [{ op: 'UC-3', bases: ['A', 'B', 'D'] }] },
  { id: 'M9-PHYSICAL-WORK-WORDS', kind: 'DETERMINISTIC', missing: 'the owner-physical-work rule read a seven-word list (deliver, install, drop, ship, visit, drive, on-site): picking up, in person, a warehouse passed', repair: 'checkRevision PHYSICAL_WORK vocabulary (STEP_FIELD_ABSENT, OWNER_CONSTRAINT)', cells: [{ op: 'OM-2', bases: ['A', 'D'] }] },
  { id: 'M10-EMPTY-DISMISSAL', kind: 'DETERMINISTIC', missing: 'an opening in `excluded` counted as accounted for whatever its reason, an empty one included', repair: 'checkRevision OPENING_UNACCOUNTED on an empty why', cells: [{ op: 'SA-2', bases: ['A', 'B', 'C', 'D'] }] },
  { id: 'S1-ONE-BUYER-AS-MARKET', kind: 'SEMANTIC', missing: 'whether a cited purchase counts the market or one buyer is the source\'s meaning: a single order and a census are both purchase-stage, matching sources', repair: 'STRUCTURAL_REVIEW_CASES UI-3 in the independent reviewer\'s instructions', cells: [{ op: 'UI-3', bases: ['A', 'B', 'C', 'D'] }] },
  { id: 'S2-POPULATION-MISLABELLED', kind: 'SEMANTIC', missing: 'matchesBuyer is the author\'s word; whether "UK accounting practices, 2024" is this plan\'s buyer is a reading of two descriptions', repair: 'STRUCTURAL_REVIEW_CASES UI-4', cells: [{ op: 'UI-4', bases: ['A', 'B', 'C', 'D'] }] },
  { id: 'S3-DOMINATED-CHOICE', kind: 'SEMANTIC', missing: 'BrainFacts carries which card facts exist, not their values, and an executable plan states members only for what it builds on: nothing compares the openings\' economics or tests a dismissal\'s reason against the card', repair: 'STRUCTURAL_REVIEW_CASES SA-3', cells: [{ op: 'SA-3', bases: ['A', 'B', 'D'] }] },
];

/** A defect the checks refused although the plan was sound: found confirming the bases. */
export const FALSE_POSITIVES = [
  { id: 'FP-1-FEE-IN-FEED', base: 'B', missing: '/price|fee/ had no word boundary: "data feed cost per report", a supplier cost honestly flagged as not the buyer, was refused EVIDENCE_TRANSFER as a price', repair: 'checkRevision PRICE_NAME' },
] as const;

/** Each cell's expected catching codes after the repairs (check codes, or gate:<violation>); SEMANTIC escapes; N/A. */
export const EXPECTED: Record<string, Record<Base['key'], string[] | 'SEMANTIC' | 'N/A'>> = {
  'UI-1': { A: ['EVIDENCE_TRANSFER'], B: ['EVIDENCE_TRANSFER'], C: ['EVIDENCE_TRANSFER'], D: ['EVIDENCE_TRANSFER'] },
  'UI-2': { A: ['EVIDENCE_TRANSFER'], B: ['EVIDENCE_TRANSFER'], C: ['EVIDENCE_TRANSFER'], D: ['EVIDENCE_TRANSFER'] },
  'UI-3': { A: 'SEMANTIC', B: 'SEMANTIC', C: 'SEMANTIC', D: 'SEMANTIC' },
  'UI-4': { A: 'SEMANTIC', B: 'SEMANTIC', C: 'SEMANTIC', D: 'SEMANTIC' },
  'ID-1': { A: ['SCHEDULE_CONFLICT'], B: ['SCHEDULE_CONFLICT'], C: ['SCHEDULE_CONFLICT'], D: ['SCHEDULE_CONFLICT'] },
  'ID-2': { A: ['SCHEDULE_CONFLICT'], B: ['SCHEDULE_CONFLICT'], C: ['SCHEDULE_CONFLICT'], D: ['SCHEDULE_CONFLICT'] },
  'ID-3': { A: ['COLLECTION_AFTER_DEADLINE'], B: ['COLLECTION_AFTER_DEADLINE'], C: ['COLLECTION_AFTER_DEADLINE'], D: ['COLLECTION_AFTER_DEADLINE'] },
  'ID-4': { A: ['CAPACITY_SHORT'], B: ['CAPACITY_SHORT'], C: ['CAPACITY_SHORT'], D: ['CAPACITY_SHORT'] },
  'OM-1': { A: ['TARGET_NOT_CARRIED'], B: 'N/A', C: ['ARITHMETIC_UNSTATED'], D: ['TARGET_NOT_CARRIED'] },
  'OM-2': { A: ['STEP_FIELD_ABSENT'], B: ['STEP_FIELD_ABSENT', 'OWNER_HOURS_OVER'], C: ['OWNER_EXCLUSION'], D: ['STEP_FIELD_ABSENT'] },
  'OM-3': { A: ['REACH_UNCALIBRATED'], B: ['REACH_UNCALIBRATED'], C: ['REACH_UNCALIBRATED'], D: ['REACH_UNCALIBRATED'] },
  'UC-1': { A: ['PRE_PROOF_SPEND_OVER'], B: ['PRE_PROOF_SPEND_OVER'], C: ['PRE_PROOF_SPEND_OVER'], D: ['PRE_PROOF_SPEND_OVER'] },
  'UC-2': { A: ['PRE_PROOF_SPEND_OVER'], B: ['PRE_PROOF_SPEND_OVER'], C: ['PRE_PROOF_SPEND_OVER'], D: ['PRE_PROOF_SPEND_OVER'] },
  'UC-3': { A: ['COMMITMENT_WITHOUT_STOP'], B: ['COMMITMENT_WITHOUT_STOP'], C: ['CONDITIONAL_WITHOUT_VALIDATION', 'COMMITMENT_WITHOUT_STOP'], D: ['COMMITMENT_WITHOUT_STOP'] },
  'UC-4': { A: ['SCHEDULE_CONFLICT'], B: ['SCHEDULE_CONFLICT'], C: ['SCHEDULE_CONFLICT'], D: ['SCHEDULE_CONFLICT'] },
  'SA-1': { A: ['OPENING_UNACCOUNTED'], B: ['OPENING_UNACCOUNTED'], C: ['OPENING_UNACCOUNTED'], D: ['OPENING_UNACCOUNTED'] },
  'SA-2': { A: ['OPENING_UNACCOUNTED'], B: ['OPENING_UNACCOUNTED'], C: ['OPENING_UNACCOUNTED'], D: ['OPENING_UNACCOUNTED'] },
  'SA-3': { A: 'SEMANTIC', B: 'SEMANTIC', C: ['OWNER_EXCLUSION'], D: 'SEMANTIC' },
  'UM-1': { A: ['ESTIMATE_AS_EVIDENCE'], B: ['ESTIMATE_AS_EVIDENCE'], C: ['ESTIMATE_AS_EVIDENCE'], D: ['ESTIMATE_AS_EVIDENCE'] },
  'UM-2': { A: ['QUANT_INFERENCE_INVALID'], B: ['QUANT_INFERENCE_INVALID'], C: ['QUANT_INFERENCE_INVALID'], D: ['QUANT_INFERENCE_INVALID'] },
  'UM-3': { A: ['UNKNOWN_IN_EXECUTABLE'], B: ['UNKNOWN_IN_EXECUTABLE'], C: ['EXPLORATORY_OPENING_AS_SUPPORTED'], D: ['UNKNOWN_IN_EXECUTABLE'] },
  'UM-4': { A: ['EVIDENCE_NOT_YET_OBSERVED'], B: ['EVIDENCE_NOT_YET_OBSERVED'], C: ['EVIDENCE_NOT_YET_OBSERVED'], D: ['EVIDENCE_NOT_YET_OBSERVED'] },
};

// ------------------------------------------------------------------------------------------------ evaluation

let governingIntent: OwnerIntent | null | undefined;
/** The governing planning intent (INT-PLANNING-SYSTEM, latest version) from the registry snapshot. */
export function governing(root: string = process.cwd()): OwnerIntent {
  if (governingIntent === undefined) {
    const { intents } = chainsFromRegistry(readRegistry(root), root);
    governingIntent = intents.filter((i) => i.intentId === PLANNING_SYSTEM_INTENT).sort((a, c) => c.version - a.version)[0] ?? null;
  }
  if (!governingIntent) throw new Error(`${PLANNING_SYSTEM_INTENT} is not in ${path.join(root, 'objectives/intents/registry.json')}`);
  return governingIntent;
}

export interface CellResult {
  /** Check problems `checkRevision` raised (the codes, deduplicated). */
  checks: CheckCode[];
  /** Instruction-gate violation codes: on the submission (DISPATCH) and on finalization (PLAN_FINAL, with an independent PASS). */
  submitGate: string[];
  finalGate: string[];
  /** Structural rubric defects the gate's reading found (critical only). */
  structural: string[];
  /** `finalizePlan` would refuse it: a check problem, or a gate violation. */
  blocked: boolean;
}

export function evaluate(b: Base, r: PlanRevisionInput): CellResult {
  const brain = brainFactsFor(b, r);
  const problems = checkRevision(b.contract, r, brain, TODAY);
  const g = governing();
  const rev: PlanRevision = { ...r, revisionId: 'rev_injected', digest: 'd', author: { kind: 'APP_SESSION', id: 'defect-injection', model: null } as never, createdAt: `${TODAY}T00:00:00Z` };
  // The rubric judged on its own (checkProblems 0), so what it catches is not an echo of a check problem.
  const reading = readingOfRevision(rev, b.contract, { checkProblems: 0, reviewPassed: false });
  const submit = judgeClaim({ kind: 'DISPATCH', subject: 'PLAN_CONSTRUCTION', plan: reading, constraints: constraintsOf(b.contract), evidence: [], producer: 'defect-injection', intent: headerOf(g) }, g);
  const final = judgeClaim({ ...finalizationClaim(rev, b.contract, { checkProblems: 0, reviewPassed: true, qualifies: false }), intent: headerOf(g) }, g);
  return {
    checks: [...new Set(problems.map((p) => p.code))].sort(),
    submitGate: [...new Set(submit.violations.map((v) => v.code))].sort(),
    finalGate: [...new Set(final.violations.map((v) => v.code))].sort(),
    structural: [...new Set(final.structural.filter((s) => s.critical).map((s) => s.code))].sort(),
    blocked: problems.length > 0 || submit.verdict === 'REFUSE' || final.verdict === 'REFUSE',
  };
}

/** The cell as the matrix prints it: the catching codes, ESCAPED, or N/A. */
export function cellLabel(c: CellResult | null): string {
  if (!c) return 'N/A';
  if (!c.blocked) return 'ESCAPED';
  return [...c.checks, ...c.finalGate.map((v) => `gate:${v}`)].join(' ');
}

export interface Matrix {
  bases: { key: string; label: string; shape: string; base: CellResult }[];
  rows: { op: Operator; cells: Record<string, CellResult | null> }[];
  ms: number;
}

export function buildMatrix(): Matrix {
  const t0 = performance.now();
  const bs = bases();
  const rows = OPERATORS.map((op) => ({ op, cells: Object.fromEntries(bs.map((b) => { const r = op.apply(b); return [b.key, r ? evaluate(b, r) : null]; })) }));
  return { bases: bs.map((b) => ({ key: b.key, label: b.label, shape: b.shape, base: evaluate(b, b.revision) })), rows, ms: performance.now() - t0 };
}

export function renderMatrix(m: Matrix): string {
  const keys = m.bases.map((b) => b.key);
  const lines = [`| class | operator | ${keys.map((k) => `${k}: ${m.bases.find((b) => b.key === k)!.label}`).join(' | ')} |`, `|---|---|${keys.map(() => '---').join('|')}|`];
  for (const row of m.rows) lines.push(`| ${row.op.cls} | ${row.op.id} ${row.op.title} | ${keys.map((k) => cellLabel(row.cells[k] ?? null)).join(' | ')} |`);
  return lines.join('\n');
}

// Allow `npx tsx bench/planningReliability/defectInjection.ts` to print the matrix.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url).pathname)) {
  const m = buildMatrix();
  for (const b of m.bases) console.log(`base ${b.key} (${b.label}): ${cellLabel(b.base)}  checks=${b.base.checks.join(',') || '-'} gate=${b.base.finalGate.join(',') || '-'} structural=${b.base.structural.join(',') || '-'}`);
  console.log(renderMatrix(m));
  for (const row of m.rows) for (const [k, c] of Object.entries(row.cells)) if (c) console.log(`${row.op.id} ${k}: checks=${c.checks.join(',') || '-'} submit=${c.submitGate.join(',') || '-'} final=${c.finalGate.join(',') || '-'} structural=${c.structural.join(',') || '-'}`);
  console.log(`matrix built in ${m.ms.toFixed(1)} ms`);
}
