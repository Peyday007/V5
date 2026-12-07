/**
 * Broad, inexpensive opportunity discovery for a goal (§124).
 *
 * An extension of the commercial knowledge owner (§122), not a second
 * planner: it reads the published figures the knowledge pass already holds
 * (Census SUSB, CBP and Nonemployer Statistics, bulk-read once), fetches the
 * BLS QCEW slice of a branch only when it screens that branch, and combines
 * the buyer populations it finds with the offers the project already holds
 * evidence about. What it promotes enters the goal through the route
 * proposer's own door (`fileDirection`: a goal-linked SCOUT opening whose
 * first research question is its decisive unknown), so the deep dive, the
 * research needs, the quant inference, the revision forecast and PLAN_REVIEW
 * reach it exactly as they reach any route; what it rejects is recorded with
 * the rule and the rows behind it, and the next pass — and the next route
 * ask — reads it.
 *
 * Bounded and cheap: a pass screens at most `maxBranches` branches, makes at
 * most `maxReads` dataset reads, files at most `promising` openings, spends
 * nothing and contacts nobody. Every pass is one `GOAL_DISCOVERY_PASS` event
 * on the goal's own record, and the research record is read from those
 * events and the rows they name (`discoveryRecord`).
 */
import { createHash } from 'node:crypto';
import { getDb } from '../../db/database.ts';
import { sectorOf, chooseIndustries, marketCodeIn, NAICS_SECTORS, type NaicsTitle } from '../../domain/commercialKnowledge.ts';
import { NAICS_BRANCHES, branchOf, naicsBranches, qcewAnnualYear, qcewIndustryCode } from '../../domain/naicsIndex.ts';
import {
  candidateSignature,
  channelClassOf,
  choosePromising,
  compatibility,
  distinctCandidates,
  offerFamily,
  offerKey,
  sameFamily,
  paymentOf,
  screenCombinations,
  type Alternative,
  type BuyerPopulation,
  type ChannelClass,
  type Component,
  type ComponentSource,
  type ComponentTier,
  type DeliveryClass,
  type DiscoveryCandidate,
  type DiscoveryConstraints,
  type HeldOffer,
  type Novelty,
  type PaymentClass,
} from '../../domain/opportunityDiscovery.ts';
import { currentFactsFor, getSource, industryTitles, registerSource } from '../../repos/commercialKnowledge.ts';
import { qcewSourceFor } from './acquire.ts';
import { readSource, type KnowledgeDeps } from './pipeline.ts';
import { getWorkstream, recordWorkstreamEvent, workstreamEventsOfKind } from '../../repos/register.ts';
import { listOpportunities, opportunitiesWithRecordPrefix } from '../../repos/cashPortfolio.ts';
import { cardFactsForProject, recordRecommendationFact } from '../../repos/cashCardFacts.ts';
import { readTarget } from '../goals/target.ts';
import { EXCLUSION_KEYS, excludedBy, goalExclusions } from '../cash/exclusions.ts';
import { goalRoutePrefix, routeRecordId, SUPERSEDED_PREFIX } from '../../domain/routeOrigin.ts';
import { breaksOperatingModel, operatingFit } from '../../domain/operatingModel.ts';
import type { CashCardFact, CashMechanism, CashOpportunity, KnowledgeFactRow, KnowledgeSourceRow } from '../../domain/types.ts';
import type { Workstream } from '../../domain/register.ts';

export const DISCOVERY_EVENT = 'GOAL_DISCOVERY_PASS';
/** A goal is screened again by the knowledge pass's own clock at most this often. */
export const DISCOVERY_EVERY_MS = 6 * 3_600_000;
export const DEFAULT_MAX_BRANCHES = 24;
export const DEFAULT_MAX_READS = 6;
export const DEFAULT_PROMISING = 3;
/** Buyer populations one branch contributes: its most specific industries with published counts. */
export const BUYERS_PER_BRANCH = 6;
/** Bounds on what one pass's event keeps, so the record stays a record. */
const KEEP = { candidates: 800, facts: 1500, questions: 80, rejections: 40 } as const;
/** The record key a discovery-filed opening carries under its goal. */
export const DISCOVERY_ROUTE_KEY = 'disc-';

export interface DiscoveryDeps extends KnowledgeDeps {
  /** Brain's proved deliverables (people's labels); read from the execution frame when absent. */
  delivers?: string[];
  /** One goal's pass, as `discoverForLiveGoals` runs it; `runGoalDiscovery` when absent. */
  discoverGoal?: (goalId: string, options: DiscoveryOptions, deps: DiscoveryDeps) => Promise<DiscoveryPassReport>;
}

export interface DiscoveryOptions {
  maxBranches?: number;
  maxReads?: number;
  promising?: number;
  /** False screens and records without filing any opening. */
  file?: boolean;
  now?: Date;
}

export interface DiscoveryPassReport {
  goalId: string;
  /** FAILED: the pass threw; `reason` is the error class and message, the stack is on the goal's `GOAL_DISCOVERY_FAILED` event. */
  outcome: 'SCREENED' | 'SKIPPED' | 'FAILED';
  reason?: string;
  branches: string[];
  buyersScreened: number;
  offersHeld: number;
  combinationsEvaluated: number;
  candidates: number;
  sourcedCandidates: number;
  rejected: number;
  promising: { signature: string; openingId: string | null; title: string; family?: string }[];
  /**
   * True when every candidate the screen left fileable carries an offer family
   * the goal already weighed, excluded, refuted or filed: new offers — not more
   * pairings of familiar ones — are what the goal needs, and the route ask's
   * unexplored populations are the path that supplies them.
   */
  noveltyExhausted: boolean;
  /** The offer families this pass declined to file again, and why. */
  noveltySkipped: { family: string; offer: string; why: string; candidates: number }[];
  reads: { source: string; outcome: string; facts: number; error?: string }[];
  unresolved: string[];
}

/* -------------------------------------------------------------- the goal */

async function constraintsFor(goal: Workstream, now: Date): Promise<{ constraints: DiscoveryConstraints; projectId: string; currency: string } | null> {
  const target = await readTarget(goal, now);
  if (!target || target.achieved || target.daysLeft === null || target.daysLeft <= 0 || target.remainingCents <= 0) return null;
  const { currentContract } = await import('../planning/sessionPlanning.ts');
  const contract = await currentContract(goal.id).catch(() => null);
  const terms = contract?.terms ?? null;
  const own = await goalExclusions(goal).catch(() => []);
  const words = [goal.title, goal.intent, ...(terms?.exclusions ?? [])].join(' ');
  const classes = [...new Set([...own, ...(terms?.exclusions ?? []).filter((one) => (EXCLUSION_KEYS as readonly string[]).includes(one))])];
  return {
    projectId: target.projectId,
    currency: target.currency,
    constraints: {
      remainingCents: target.remainingCents,
      daysLeft: target.daysLeft,
      preProofSpendCapCents: terms?.preProofSpendCapCents ?? target.capitalBeforeProofCents,
      totalSpendCapCents: terms?.totalSpendCapCents ?? target.capitalCeilingCents,
      ownerPhysicalWork: terms?.ownerPhysicalWork ?? (/\bno physical work\b/i.test(words) ? 'FORBIDDEN' : 'UNSTATED'),
      ownerRoutineWorkForbidden: /\bno routine (?:selling|fulfil|fulfill)/i.test(words),
      exclusions: classes,
    },
  };
}

/* ------------------------------------------------------------- the offers */

const factText = (facts: readonly CashCardFact[], field: string): CashCardFact | undefined =>
  facts.find((f) => f.field === field && f.kind === 'EVIDENCE') ?? facts.find((f) => f.field === field && f.kind === 'PERSON') ?? facts.find((f) => f.field === field);

const tierOfFact = (f: CashCardFact | undefined): ComponentTier => (!f ? 'UNKNOWN' : f.kind === 'EVIDENCE' ? 'DIRECT' : f.kind === 'PERSON' ? 'DIRECT' : 'ASSUMED');
const sourceOfFact = (f: CashCardFact | undefined, openingId: string): ComponentSource[] =>
  !f ? [{ kind: 'OPENING', ref: openingId }] : f.claimId ? [{ kind: 'CLAIM', ref: f.claimId }, { kind: 'CARD_FACT', ref: f.id }] : [{ kind: 'CARD_FACT', ref: f.id }];
const uncertaintyOf = (f: CashCardFact | undefined, what: string): string =>
  !f ? `${what} is not stated` : f.kind === 'RECOMMENDATION' ? (f.uncertainty?.trim() || `${what} is Brain's proposal, not established`) : f.kind === 'EVIDENCE' ? '' : 'a person stated it';

function money(text: string | null | undefined): number | null {
  const m = /\$\s?(\d[\d,]*(?:\.\d+)?)/.exec(text ?? '') ?? /\b(\d[\d,]*(?:\.\d+)?)\s*(?:usd|dollars)\b/i.exec(text ?? '');
  if (!m) return null;
  const n = Number(m[1]!.replace(/,/g, ''));
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}

/** Whether an opening is refuted, and why: declined, or archived for a reason other than being superseded. */
export function refutedReason(o: Pick<CashOpportunity, 'state' | 'declinedReason' | 'archivedReason' | 'exhaustedReason'>): string | null {
  if (o.state === 'DECLINED') return o.declinedReason?.trim() || 'declined';
  if (o.state === 'ARCHIVED') {
    const why = o.archivedReason?.trim() ?? '';
    if (why.startsWith(SUPERSEDED_PREFIX)) return null;
    return why || o.exhaustedReason?.trim() || 'archived';
  }
  return null;
}

/** The offers a project holds, read as separate components, each classified into the industries its payer is. */
export function heldOffers(opportunities: readonly CashOpportunity[], facts: readonly CashCardFact[], titles: readonly NaicsTitle[], delivers: readonly string[]): HeldOffer[] {
  const byOpening = new Map<string, CashCardFact[]>();
  for (const f of facts) byOpening.set(f.opportunityId, [...(byOpening.get(f.opportunityId) ?? []), f]);
  const out: HeldOffer[] = [];
  for (const o of opportunities) {
    if (o.duplicateOfId) continue;
    const own = byOpening.get(o.id) ?? [];
    const payerFact = factText(own, 'payer');
    const payer = (o.payer?.trim() || payerFact?.value?.trim() || '').slice(0, 200);
    const offerFact = factText(own, 'offer');
    const offerText = (o.offerScope?.trim() || offerFact?.value?.trim() || o.title).slice(0, 200);
    if (!payer) continue;
    const classified = chooseIndustries(payer, titles) ?? (o.industry ? chooseIndustries(`${payer} ${o.industry}`, titles) : null);
    if (!classified) continue;
    const priceFact = factText(own, 'price') ?? factText(own, 'revenueRange');
    const priceCents = o.priceCents ?? money(priceFact?.value);
    const accessFact = factText(own, 'access');
    const channelText = o.reachableChannel?.trim() || accessFact?.value || '';
    const channels: Alternative<ChannelClass>[] = [];
    const cls = channelClassOf(channelText);
    if (cls) channels.push({ class: cls, component: { kind: 'CHANNEL', key: cls, label: channelText.slice(0, 200), tier: tierOfFact(accessFact), uncertainty: uncertaintyOf(accessFact, 'the channel'), sources: sourceOfFact(accessFact, o.id) } });
    const fulfilFact = factText(own, 'fulfillment') ?? factText(own, 'delivery');
    const fulfiller = o.fulfillmentOwner?.trim() || '';
    const deliveries: Alternative<DeliveryClass>[] = [];
    const ownerDoes = /\bowner\b/i.test(fulfiller) || /\bthe owner\b/i.test(fulfilFact?.value ?? '');
    const brainDoes = /\bbrain produces\b/i.test(fulfilFact?.value ?? '') || o.requiredCapabilities.length > 0;
    const supplierNamed = (!!fulfiller && !ownerDoes) || /\b(subcontract|contractor|supplier|agency|freelancer|consultant|vendor|partner)s?\b/i.test(fulfilFact?.value ?? '');
    const deliveryComponent = (key: DeliveryClass, label: string): Component => ({ kind: 'DELIVERY', key, label: label.slice(0, 200), tier: tierOfFact(fulfilFact), uncertainty: uncertaintyOf(fulfilFact, 'who delivers'), sources: sourceOfFact(fulfilFact, o.id) });
    if (ownerDoes) deliveries.push({ class: 'OWNER', component: deliveryComponent('OWNER', fulfiller || 'the owner') });
    if (brainDoes && delivers.length > 0) deliveries.push({ class: 'BRAIN', component: { ...deliveryComponent('BRAIN', fulfilFact?.value ?? `Brain produces it (${delivers.join(', ')})`), sources: [...sourceOfFact(fulfilFact, o.id), { kind: 'CAPABILITY', ref: delivers.join(', ') }] } });
    if (supplierNamed) deliveries.push({ class: 'SUPPLIER', component: deliveryComponent('SUPPLIER', fulfiller || fulfilFact?.value || 'a supplier') });
    const timeFact = factText(own, 'timeToFirstCash');
    const terms = [o.paymentTerms, timeFact?.value].filter(Boolean).join(' ');
    const pay = paymentOf(terms);
    const payments: Alternative<PaymentClass>[] = pay.class === 'UNSTATED'
      ? []
      : [{ class: pay.class, component: { kind: 'PAYMENT_TERMS', key: pay.class, label: terms.slice(0, 200), value: pay.days, unit: 'days', tier: tierOfFact(timeFact), uncertainty: uncertaintyOf(timeFact, 'payment timing'), sources: sourceOfFact(timeFact, o.id) } }];
    const costFact = factText(own, 'directCosts');
    const exposureFact = factText(own, 'exposure') ?? factText(own, 'requiredCapital');
    const outlayCents = o.peakFundingCents ?? money(exposureFact?.value);
    const problemFact = factText(own, 'buyerProblem') ?? factText(own, 'bottleneck');
    const triggerFact = own.find((f) => f.field === 'buyingEvidence' && f.kind === 'EVIDENCE') ?? own.find((f) => f.field === 'comparableDemand' && f.kind === 'EVIDENCE');
    out.push({
      openingId: o.id,
      title: o.title,
      payer,
      naics: classified.codes,
      mechanism: o.mechanism,
      offer: { kind: 'OFFER', key: offerKey(offerText, payer), label: offerText, value: priceCents, unit: priceCents !== null ? 'cents' : null, tier: priceCents !== null ? tierOfFact(priceFact) : 'UNKNOWN', uncertainty: priceCents !== null ? uncertaintyOf(priceFact, 'the price') : 'no price is stated', sources: sourceOfFact(priceFact, o.id) },
      priceCents,
      problem: problemFact ? { kind: 'PAID_PROBLEM', key: offerKey(problemFact.value, payer), label: problemFact.value.slice(0, 200), tier: tierOfFact(problemFact), uncertainty: uncertaintyOf(problemFact, 'the problem'), sources: sourceOfFact(problemFact, o.id) } : null,
      trigger: triggerFact ? { kind: 'TRIGGER', key: 'DATED_DEMAND', label: triggerFact.value.slice(0, 200), tier: 'DIRECT', uncertainty: '', sources: sourceOfFact(triggerFact, o.id) } : null,
      cost: costFact ? { kind: 'COST', key: 'DIRECT_COST', label: costFact.value.slice(0, 200), value: money(costFact.value), unit: 'cents', tier: tierOfFact(costFact), uncertainty: uncertaintyOf(costFact, 'the cost'), sources: sourceOfFact(costFact, o.id) } : null,
      outlayCents,
      deliveries,
      channels,
      payments,
      paymentDays: pay.days !== null && pay.class !== 'UNSTATED' ? { [pay.class]: pay.days } : {},
      physical: breaksOperatingModel(operatingFit({ title: o.title, offerScope: o.offerScope, delivery: o.deliveryMethod, fulfillmentOwner: o.fulfillmentOwner, mechanism: o.mechanism })),
      refuted: refutedReason(o),
      evidenced: own.some((f) => f.kind === 'EVIDENCE') || !!o.sourceClaimId,
    });
  }
  return out;
}

/* ------------------------------------------------------------- the buyers */

const familyOf = (f: KnowledgeFactRow) => f.subject_key.split('|')[0] ?? '';
const FAMILY_PREFERENCE = ['CBP', 'QCEW', 'SUSB', 'CBP_CENSUS_YEAR', 'SUSB_RECEIPTS'];

function factComponent(kind: Component['kind'], f: KnowledgeFactRow, tier: ComponentTier, label: string): Component {
  return {
    kind,
    key: `${f.metric}:${f.naics}`,
    label,
    value: f.epistemic === 'UNKNOWN' ? null : Number(f.value),
    unit: f.unit,
    tier: f.epistemic === 'UNKNOWN' ? 'UNKNOWN' : tier,
    uncertainty: f.epistemic === 'UNKNOWN' ? `${f.source_title} withheld this figure` : f.epistemic === 'ESTIMATE' ? `arithmetic over published figures: ${f.basis}` : `as published for ${f.period}; national, all establishments`,
    sources: [{ kind: 'KNOWLEDGE_FACT', ref: f.id, url: f.source_url, observedAt: f.observed_at }],
  };
}

/** A branch's buyer populations: its most specific industries with a published establishment count, each with its figures as components. Pure over the facts. */
export function buyersOf(branch: string, titles: ReadonlyMap<string, string>, facts: readonly KnowledgeFactRow[], geo = 'US'): BuyerPopulation[] {
  /*
   * The goal's own market (GB2 finding 5): its figures where Brain holds them;
   * a US state with none falls back to the national figure it is part of; a
   * market with no published figure holds no buyers here — never another
   * country's count.
   */
  const held = facts.some((f) => f.geo_code === geo && f.naics.startsWith(branch));
  const read = held ? geo : geo.startsWith('US-') ? 'US' : geo;
  const byCode = new Map<string, KnowledgeFactRow[]>();
  for (const f of facts) if (f.geo_code === read && f.naics.startsWith(branch)) byCode.set(f.naics, [...(byCode.get(f.naics) ?? []), f]);
  const pick = (rows: readonly KnowledgeFactRow[], metric: string, size = 'ALL'): KnowledgeFactRow | undefined =>
    rows
      .filter((f) => f.metric === metric && f.size_class === size)
      .sort((a, b) => FAMILY_PREFERENCE.indexOf(familyOf(a)) - FAMILY_PREFERENCE.indexOf(familyOf(b)) || (a.period < b.period ? 1 : -1))[0];
  const counted = [...byCode.entries()]
    .map(([code, rows]) => ({ code, rows, est: pick(rows, 'ESTABLISHMENTS') }))
    .filter((one) => one.est)
    .sort((a, b) => b.code.length - a.code.length || Number(b.est!.value) - Number(a.est!.value) || a.code.localeCompare(b.code));
  const chosen: typeof counted = [];
  for (const one of counted) {
    if (chosen.length >= BUYERS_PER_BRANCH) break;
    // A code whose narrower industry is already chosen is that population again, counted once.
    if (chosen.some((c) => c.code.startsWith(one.code) || one.code.startsWith(c.code))) continue;
    chosen.push(one);
  }
  if (chosen.length === 0) {
    const label = titles.get(branch) ?? NAICS_BRANCHES[branch] ?? branch;
    return [{ naics: branch, label, branch, sector: sectorOf(branch), establishments: null, components: [{ kind: 'BUYER', key: `ESTABLISHMENTS:${branch}`, label: `${label}: no published count held`, tier: 'UNKNOWN', uncertainty: 'no dataset Brain holds counts this population yet', sources: [] }] }];
  }
  return chosen.map(({ code, rows, est }) => {
    const label = titles.get(code) ?? est!.industry_label ?? NAICS_BRANCHES[code] ?? code;
    const components: Component[] = [factComponent('BUYER', est!, 'DIRECT', `${label}: employer establishments (${familyOf(est!)} ${est!.period})`)];
    const small = pick(rows, 'SMALL_ESTABLISHMENTS');
    if (small) components.push(factComponent('BUYER', small, 'DIRECT', `${label}: establishments under 20 employees`));
    const non = pick(rows, 'NONEMPLOYER_ESTABLISHMENTS');
    if (non) components.push(factComponent('BUYER', non, 'DIRECT', `${label}: businesses with no employees`));
    const receipts = pick(rows, 'SMALL_FIRM_RECEIPTS_PER_FIRM', 'SMALL') ?? pick(rows, 'RECEIPTS_PER_FIRM');
    if (receipts) components.push(factComponent('BUYER', receipts, 'COMPONENT', `${label}: annual receipts per firm (what one buyer takes in)`));
    // A figure published only for the whole branch (QCEW reads branches) describes these buyers at one remove: COMPONENT, and labelled so.
    const parent = code === branch ? [] : (byCode.get(branch) ?? []);
    const growth = pick(rows, 'ESTABLISHMENT_GROWTH') ?? pick(parent, 'ESTABLISHMENT_GROWTH');
    if (growth) components.push(factComponent('TRIGGER', growth, 'COMPONENT', `${growth.naics === code ? label : `the ${titles.get(branch) ?? branch} branch`}: change in establishments, year over year (new businesses buy setup work)`));
    const wage = pick(rows, 'AVERAGE_ANNUAL_WAGE') ?? pick(parent, 'AVERAGE_ANNUAL_WAGE');
    if (wage) components.push(factComponent('COST', wage, 'COMPONENT', `${wage.naics === code ? label : `the ${titles.get(branch) ?? branch} branch`}: average annual pay (what doing the work in-house costs a buyer)`));
    return { naics: code, label, branch, sector: sectorOf(code), establishments: est!.epistemic === 'UNKNOWN' ? null : Number(est!.value), components };
  });
}

/* ------------------------------------------------------------ branch order */

/**
 * Which branches a pass screens: those an offer Brain holds is about (only
 * there can a buyer combine with held evidence), then every branch this
 * goal's discovery never screened, dealt across sectors so a pass reaches the
 * whole economy rather than one corner of it, then the rest. Pure.
 */
export function branchOrder(offerNaics: readonly string[], explored: ReadonlySet<string>, limit: number): string[] {
  const all = naicsBranches();
  const out: string[] = [];
  const push = (code: string) => {
    if (out.length < limit && !out.includes(code)) out.push(code);
  };
  for (const code of offerNaics) {
    const b = branchOf(code);
    if (b) push(b);
  }
  const unexplored = all.filter((b) => !explored.has(b.code));
  const bySector = new Map<string, string[]>();
  for (const b of unexplored) bySector.set(b.sector, [...(bySector.get(b.sector) ?? []), b.code]);
  for (let round = 0; out.length < limit && [...bySector.values()].some((l) => l.length > round); round++) {
    for (const codes of bySector.values()) if (codes[round]) push(codes[round]!);
  }
  for (const b of all) push(b.code);
  return out;
}

/* ---------------------------------------------------------------- the pass */

const hash12 = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 12);
export const discoveryRouteKey = (signature: string) => `${DISCOVERY_ROUTE_KEY}${hash12(signature)}`;

async function exploredBranches(goalId: string): Promise<Set<string>> {
  const out = new Set<string>();
  for (const e of await workstreamEventsOfKind(goalId, DISCOVERY_EVENT, '1970-01-01T00:00:00.000Z', 200)) {
    for (const b of (e.detail['branches'] as { code: string }[] | undefined) ?? []) out.add(b.code);
  }
  return out;
}

/** Read a branch's QCEW slice when Brain holds none for the newest year; a failure is the source's row, never a figure. */
async function ensureBranchData(branch: string, now: Date, deps: DiscoveryDeps): Promise<{ source: string; outcome: string; facts: number; error?: string } | null> {
  const year = qcewAnnualYear(now);
  const def = qcewSourceFor(branch, year, qcewIndustryCode(branch));
  await registerSource(def, now.toISOString());
  const row = await getDb().get<KnowledgeSourceRow>('SELECT * FROM knowledge_sources WHERE source_key = ?', [def.sourceKey]);
  if (!row) return null;
  // Read once; a later read is the knowledge pass's ordinary weekly conditional re-check.
  if (row.last_success_at || row.next_due_at > now.toISOString()) return null;
  const read = await readSource((await getSource(row.id)) ?? row, deps);
  return { source: def.sourceKey, outcome: read.outcome, facts: read.facts, ...(read.error ? { error: read.error } : {}) };
}

export async function runGoalDiscovery(goalId: string, options: DiscoveryOptions = {}, deps: DiscoveryDeps = {}): Promise<DiscoveryPassReport> {
  const now = options.now ?? (deps.now ?? (() => new Date()))();
  const started = now.toISOString();
  const empty = (reason: string): DiscoveryPassReport => ({ goalId, outcome: 'SKIPPED', reason, branches: [], buyersScreened: 0, offersHeld: 0, combinationsEvaluated: 0, candidates: 0, sourcedCandidates: 0, rejected: 0, promising: [], noveltyExhausted: false, noveltySkipped: [], reads: [], unresolved: [] });
  const goal = await getWorkstream(goalId);
  if (!goal || goal.archivedAt || goal.cancelledAt) return empty('no live goal');
  if (goal.pausedAt) return empty('the goal is paused');
  const read = await constraintsFor(goal, now);
  if (!read) return empty('no target, time or money left to plan for');
  const { constraints, projectId, currency } = read;
  // The market the goal's own words name (GB2 finding 5); none stated reads the national figures, as before.
  const market = marketCodeIn([goal.title, goal.intent].filter(Boolean).join(' ')) ?? 'US';
  const exclusionTest = (text: string) => excludedBy(text, constraints.exclusions);

  const stored = await industryTitles();
  const titleMap = new Map<string, string>([...Object.entries(NAICS_BRANCHES), ...stored.map((t) => [t.naics, t.label] as [string, string])]);
  const titles: NaicsTitle[] = [...titleMap].map(([naics, label]) => ({ naics, label }));
  const delivers = deps.delivers ?? (await (async () => (await (await import('../cash/discovery.ts')).executionFrame(projectId, currency))?.delivers ?? [])().catch(() => [] as string[]));

  const opportunities = await listOpportunities({ projectId });
  const projectFacts = await cardFactsForProject(projectId);
  const offers = heldOffers(opportunities, projectFacts, titles, delivers);
  const filed = new Map((await opportunitiesWithRecordPrefix(projectId, goalRoutePrefix(goalId))).map((o) => [o.externalRecordId ?? '', o]));

  const branches = branchOrder(offers.filter((o) => !o.refuted).flatMap((o) => o.naics), await exploredBranches(goalId), Math.max(1, options.maxBranches ?? DEFAULT_MAX_BRANCHES));
  const reads: DiscoveryPassReport['reads'] = [];
  let readsLeft = Math.max(0, options.maxReads ?? DEFAULT_MAX_READS);
  const all: DiscoveryCandidate[] = [];
  const unresolved: string[] = [];
  const unexplored: UnexploredBuyer[] = [];
  const branchRows: { code: string; title: string; sector: string; buyers: number; candidates: number }[] = [];
  const cited = new Set<string>();
  let evaluated = 0;
  let buyersScreened = 0;
  for (const branch of branches) {
    if (readsLeft > 0) {
      const r = await ensureBranchData(branch, now, deps).catch((error: unknown) => ({ source: `qcew-${branch}`, outcome: 'FAILED', facts: 0, error: String((error as Error)?.message ?? error).slice(0, 200) }));
      if (r) {
        reads.push(r);
        readsLeft -= 1;
      }
    }
    const codes = [...titleMap.keys()].filter((c) => c.startsWith(branch));
    const buyers = buyersOf(branch, titleMap, await currentFactsFor(codes.length > 0 ? codes : [branch], market === 'US' ? ['US'] : [market, 'US']), market);
    buyersScreened += buyers.length;
    // Alternatives some held offer's evidence shows for buyers of this branch: never imported from another branch.
    const local = offers.filter((o) => !o.refuted && o.naics.some((c) => c.startsWith(branch) || branch.startsWith(c.slice(0, branch.length))));
    const branchChannels = local.flatMap((o) => o.channels);
    const branchDeliveries = local.flatMap((o) => o.deliveries);
    let inBranch = 0;
    for (const buyer of buyers) {
      for (const c of buyer.components) for (const s of c.sources) if (s.kind === 'KNOWLEDGE_FACT') cited.add(s.ref);
      if (buyer.establishments === null) unresolved.push(`how many ${buyer.label} exist (NAICS ${buyer.naics}): no published count is held`);
      let combined = 0;
      for (const offer of offers) {
        const compat = compatibility(buyer.naics, offer.naics);
        if (!compat) continue;
        const screened = screenCombinations(buyer, offer, compat, constraints, exclusionTest, branchChannels, branchDeliveries);
        evaluated += screened.evaluated;
        combined += screened.candidates.length;
        all.push(...screened.candidates);
      }
      inBranch += combined;
      if (combined === 0) {
        unresolved.push(`what ${buyer.label} (NAICS ${buyer.naics}) pay for: no offer Brain holds evidence about is in this industry group`);
        const count = buyer.components.find((one) => one.kind === 'BUYER' && one.key.startsWith('ESTABLISHMENTS:'));
        const src = count?.sources.find((one) => one.kind === 'KNOWLEDGE_FACT');
        if (buyer.establishments !== null && src && !exclusionTest(buyer.label)) {
          unexplored.push({ naics: buyer.naics, label: buyer.label, establishments: buyer.establishments, factId: src.ref, url: src.url ?? null, digest: `${src.ref}:${buyer.establishments}` });
        }
      }
    }
    branchRows.push({ code: branch, title: titleMap.get(branch) ?? branch, sector: NAICS_SECTORS[sectorOf(branch)]?.name ?? sectorOf(branch), buyers: buyers.length, candidates: inBranch });
  }

  const candidates = distinctCandidates(all);
  // A direction this search filed and research then refuted is a rejection the next search reads.
  for (const c of candidates) {
    const opening = filed.get(routeRecordId(goalId, discoveryRouteKey(c.signature)));
    const why = opening ? refutedReason(opening) : null;
    if (opening && why) {
      c.verdict = 'REJECTED';
      c.rejections.push({ reason: 'OFFER_REFUTED', why: `research refuted the direction filed for it: ${why}`.slice(0, 300), refs: [{ kind: 'OPENING', ref: opening.id }] });
      c.valueOfInformation = 0;
    }
  }
  // A filed opening is reused by its signature, and by its buyer and offer family: a channel or payment variant of a filing is that filing.
  const reuse = new Map<string, string>();
  for (const c of candidates) {
    const o = filed.get(routeRecordId(goalId, discoveryRouteKey(c.signature)));
    if (o && !refutedReason(o)) reuse.set(c.signature, o.id);
  }
  const pairs = await filedPairs(goalId, filed);
  for (const c of candidates) {
    if (reuse.has(c.signature) || c.verdict === 'REJECTED') continue;
    const hit = pairs.find((p) => p.naics === c.buyer.naics && sameFamily(p.family, c.offerFamily) && !refutedReason(p.opening));
    if (hit) reuse.set(c.signature, hit.opening.id);
  }
  const offerById = new Map(offers.map((o) => [o.openingId, o]));
  const novelty = await noveltyFor(goalId, candidates, offerById, opportunities, filed, projectFacts);
  const chosen = choosePromising(candidates, Math.max(0, options.promising ?? DEFAULT_PROMISING), new Set(reuse.keys()), novelty);
  const promising: DiscoveryPassReport['promising'] = [];
  const reported = new Set<string>();
  for (const c of candidates) {
    const id = reuse.get(c.signature);
    if (!id || reported.has(id)) continue;
    reported.add(id);
    promising.push({ signature: c.signature, openingId: id, title: `${c.offerTitle} → ${c.buyer.label}`, family: c.offerFamily });
  }
  for (const c of chosen) {
    let openingId: string | null = null;
    if (options.file !== false) openingId = await fileDiscovered(goal, c, offerById.get(c.offerOpeningId)!, delivers, now).catch((error: unknown) => {
      unresolved.push(`filing ${c.offerTitle} for ${c.buyer.label} failed: ${String((error as Error)?.message ?? error).slice(0, 160)}`);
      return null;
    });
    promising.push({ signature: c.signature, openingId, title: `${c.offerTitle} → ${c.buyer.label}`, family: c.offerFamily });
  }
  // What novelty declined: fileable candidates (sourced, unrejected, an answer could change them) whose family the record already holds.
  const fileable = candidates.filter((c) => c.sourced && c.verdict !== 'REJECTED' && c.valueOfInformation > 0 && !reuse.has(c.signature));
  const skipped = new Map<string, { family: string; offer: string; why: string; candidates: number }>();
  for (const c of fileable) {
    const why = novelty.blocked.get(c.offerFamily);
    if (!why) continue;
    const held = skipped.get(c.offerFamily) ?? { family: c.offerFamily, offer: c.offerTitle, why, candidates: 0 };
    held.candidates += 1;
    skipped.set(c.offerFamily, held);
  }
  const noveltySkipped = [...skipped.values()].sort((a, b) => b.candidates - a.candidates || a.family.localeCompare(b.family));
  const noveltyExhausted = chosen.length === 0 && noveltySkipped.length > 0 && fileable.every((c) => novelty.blocked.has(c.offerFamily));
  if (noveltyExhausted) unresolved.push('which offers, new to this goal, its buyers pay for: every fileable candidate carries an offer family the goal already weighed, excluded or filed');
  for (const c of candidates.filter((one) => one.verdict === 'PROMISING' && one.decisiveQuestion)) unresolved.push(`${c.buyer.label} × ${c.offerTitle}: ${c.decisiveQuestion}`);

  const factIds = [...cited];
  // Retrieved: a figure this pass's own reads brought in. Reused: one already held (a Census bulk read, an earlier pass).
  const created = factIds.length ? await factsFromSources(factIds, reads.filter((r) => r.outcome === 'MODIFIED').map((r) => r.source)) : new Set<string>();
  const report: DiscoveryPassReport = {
    goalId,
    outcome: 'SCREENED',
    branches,
    buyersScreened,
    offersHeld: offers.length,
    combinationsEvaluated: evaluated,
    candidates: candidates.length,
    sourcedCandidates: candidates.filter((c) => c.sourced).length,
    rejected: candidates.filter((c) => c.verdict === 'REJECTED').length,
    promising,
    noveltyExhausted,
    noveltySkipped,
    reads,
    unresolved: [...new Set(unresolved)],
  };
  const rejectionCounts: Record<string, number> = {};
  for (const c of candidates) for (const r of c.rejections) rejectionCounts[r.reason] = (rejectionCounts[r.reason] ?? 0) + 1;
  await recordWorkstreamEvent({
    workstreamId: goalId,
    kind: DISCOVERY_EVENT,
    summary: `Discovery screened ${branches.length} branch(es), ${buyersScreened} buyer population(s) and ${evaluated} combination(s): ${report.sourcedCandidates} sourced candidate(s), ${report.rejected} rejected, ${chosen.length} new promising${noveltyExhausted ? `; novelty exhausted (${noveltySkipped.length} familiar offer famil${noveltySkipped.length === 1 ? 'y' : 'ies'} not filed again)` : ''}.`.slice(0, 400),
    actorRef: 'BRAIN',
    at: started,
    detail: {
      branches: branchRows,
      buyersScreened,
      offersHeld: offers.length,
      combinationsEvaluated: evaluated,
      candidates: candidates.slice(0, KEEP.candidates).map((c) => ({
        s: c.signature,
        b: c.buyer.naics,
        o: c.offerOpeningId,
        t: c.compatibility.tier,
        v: c.verdict,
        r: c.rejections.map((one) => one.reason),
        src: c.sourced,
      })),
      rejections: rejectionCounts,
      rejectionExamples: candidates
        .filter((c) => c.verdict === 'REJECTED')
        .slice(0, KEEP.rejections)
        .map((c) => ({ buyer: c.buyer.label, offer: c.offerTitle, reasons: c.rejections.map((r) => ({ reason: r.reason, why: r.why, refs: r.refs.map((one) => `${one.kind}:${one.ref}`) })) })),
      promising,
      noveltyExhausted,
      noveltySkipped: noveltySkipped.slice(0, KEEP.questions),
      unresolved: report.unresolved.slice(0, KEEP.questions),
      // Sourced populations no held offer reaches, largest first: what the next route ask is shown (`unexploredForRouteAsk`).
      unexplored: unexplored.sort((a, b) => b.establishments - a.establishments || a.naics.localeCompare(b.naics)).slice(0, KEEP.questions),
      facts: { retrieved: factIds.filter((id) => created.has(id)).slice(0, KEEP.facts), reused: factIds.filter((id) => !created.has(id)).slice(0, KEEP.facts) },
      reads,
    },
  });
  return report;
}

/** Discovery-filed openings of this goal with the buyer each was filed for (read from the passes that filed them) and its offer family. */
async function filedPairs(goalId: string, filed: ReadonlyMap<string, CashOpportunity>): Promise<{ naics: string; family: string; opening: CashOpportunity }[]> {
  const byId = new Map([...filed.values()].map((o) => [o.id, o]));
  const out: { naics: string; family: string; opening: CashOpportunity }[] = [];
  const seen = new Set<string>();
  for (const e of await workstreamEventsOfKind(goalId, DISCOVERY_EVENT, '1970-01-01T00:00:00.000Z', 200)) {
    for (const p of (e.detail['promising'] as { signature: string; openingId: string | null }[] | undefined) ?? []) {
      const opening = p.openingId ? byId.get(p.openingId) : undefined;
      const naics = p.signature.split('|')[0] ?? '';
      if (!opening || !naics || seen.has(`${naics}|${opening.id}`)) continue;
      seen.add(`${naics}|${opening.id}`);
      out.push({ naics, family: offerFamily(opening.offerScope?.trim() || opening.title), opening });
    }
  }
  return out;
}

/**
 * The offer families this goal's record already holds, so a pass files new
 * offers rather than new pairings of familiar ones: a family weighed in any
 * revision (strategy, chain or excluded), refuted, or filed by an earlier pass
 * for any buyer is blocked. One that was weighed or filed — never refuted —
 * reopens when evidence about it arrives after that, and ranks after families
 * never weighed.
 */
async function noveltyFor(
  goalId: string,
  candidates: readonly DiscoveryCandidate[],
  offerById: ReadonlyMap<string, HeldOffer>,
  opportunities: readonly CashOpportunity[],
  filed: ReadonlyMap<string, CashOpportunity>,
  facts: readonly CashCardFact[],
): Promise<Novelty> {
  const byId = new Map(opportunities.map((o) => [o.id, o]));
  const familyOfOpening = (id: string): string | null => {
    const held = offerById.get(id);
    if (held) return offerFamily(held.offer.label);
    const o = byId.get(id);
    return o ? offerFamily(o.offerScope?.trim() || o.title) : null;
  };
  const touches: { family: string; why: string; at: string; final: boolean }[] = [];
  for (const o of filed.values()) {
    if (!o.externalRecordId?.startsWith(routeRecordId(goalId, DISCOVERY_ROUTE_KEY))) continue;
    const refuted = refutedReason(o);
    touches.push({ family: offerFamily(o.offerScope?.trim() || o.title), why: refuted ? `discovery filed it for this goal (${o.id}) and research refuted it: ${refuted}` : `discovery already filed it for this goal (${o.id}: ${o.title})`, at: o.createdAt, final: !!refuted });
  }
  for (const o of offerById.values()) if (o.refuted) touches.push({ family: offerFamily(o.offer.label), why: `research refuted it (${o.openingId}): ${o.refuted}`, at: '', final: true });
  const { revisions } = await import('../planning/sessionPlanning.ts');
  for (const r of await revisions(goalId).catch(() => [])) {
    const weighed: [string, string][] = [
      ...(r.strategy?.opportunityIds ?? []).map((id): [string, string] => [id, `the plan weighed it in revision ${r.revisionId}`]),
      ...(r.chain ?? []).map((c): [string, string] => [c.opportunityId, `the plan weighed it in revision ${r.revisionId}`]),
      ...(r.excluded ?? []).map((x): [string, string] => [x.opportunityId, `the plan set it aside in revision ${r.revisionId}: ${x.why}`]),
    ];
    for (const [id, why] of weighed) {
      const family = familyOfOpening(id);
      if (family) touches.push({ family, why: `${why} (${id})`.slice(0, 300), at: r.createdAt, final: false });
    }
  }
  // Evidence that arrived about a family, newest first: a family's record changed when it is newer than every touch.
  const evidenceAt = new Map<string, string>();
  for (const f of facts) {
    if (f.kind !== 'EVIDENCE') continue;
    const family = familyOfOpening(f.opportunityId);
    if (family && (evidenceAt.get(family) ?? '') < f.createdAt) evidenceAt.set(family, f.createdAt);
  }
  const blocked = new Map<string, string>();
  const reopened = new Set<string>();
  for (const family of new Set(candidates.map((c) => c.offerFamily))) {
    const hits = touches.filter((t) => sameFamily(t.family, family));
    if (hits.length === 0) continue;
    const latest = hits.reduce((a, b) => (b.at > a ? b.at : a), '');
    const changed = [...evidenceAt].some(([f, at]) => sameFamily(f, family) && at > latest);
    if (!hits.some((t) => t.final) && changed) reopened.add(family);
    else blocked.set(family, (hits.find((t) => t.final) ?? hits[hits.length - 1]!).why);
  }
  return { blocked, reopened };
}

async function factsFromSources(ids: readonly string[], sourceKeys: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>();
  if (sourceKeys.length === 0) return out;
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    for (const row of await getDb().all<{ id: string }>(
      `SELECT f.id FROM knowledge_facts f JOIN knowledge_sources s ON s.id = f.source_id
        WHERE f.id IN (${chunk.map(() => '?').join(',')}) AND s.source_key IN (${sourceKeys.map(() => '?').join(',')})`,
      [...chunk, ...sourceKeys],
    )) out.add(row.id);
  }
  return out;
}

/**
 * File a promising candidate through the route proposer's door: one
 * goal-linked SCOUT opening, idempotent by its structural signature, whose
 * first research question is the candidate's decisive unknown. Its published
 * buyer count and its components are RECOMMENDATION facts naming their
 * sources — never EVIDENCE, which only a gated claim can be.
 */
async function fileDiscovered(goal: Workstream, c: DiscoveryCandidate, offer: HeldOffer, delivers: readonly string[], now: Date): Promise<string | null> {
  const { discoveryAllowed } = await import('../cash/lifecycle.ts');
  const target = await readTarget(goal, now);
  if (!target) return null;
  const gate = await discoveryAllowed(target.projectId);
  if (!gate.allowed || !gate.mode) return null;
  const { fileDirection } = await import('../goals/routeProposal.ts');
  const delivery = c.components.find((one) => one.kind === 'DELIVERY');
  const channel = c.components.find((one) => one.kind === 'CHANNEL');
  const count = c.components.find((one) => one.kind === 'BUYER' && one.key.startsWith('ESTABLISHMENTS:'));
  const price = offer.priceCents !== null ? `$${Math.round(offer.priceCents / 100).toLocaleString('en-US')}` : 'no stated price';
  const id = await fileDirection(goal, target, gate.mode.id, gate.mode.ownerUserId, {
    key: discoveryRouteKey(c.signature),
    title: `${offer.offer.label} for ${c.buyer.label}`.slice(0, 160),
    buyerKind: null,
    mechanism: offer.mechanism as CashMechanism,
    industry: c.buyer.label,
    payer: c.buyer.label,
    problem: offer.problem?.label ?? offer.offer.label,
    offer: offer.offer.label,
    comparableSpend: `${offer.payer} are shown paying ${price} for it (opening ${offer.openingId}); carried here by ${c.compatibility.rule} (${c.compatibility.tier})`,
    channel: channel?.label && channel.label !== 'not stated' ? channel.label : c.channel.toLowerCase().replace(/_/g, ' '),
    performer: c.delivery === 'BRAIN' ? 'BRAIN' : c.delivery === 'OWNER' ? 'OWNER' : 'SUBCONTRACTOR',
    fulfiller: delivery?.label ?? 'a supplier still to be found',
    brainDeliverable: c.delivery === 'BRAIN' ? (delivers[0] ?? null) : null,
    decisiveUnknown: c.decisiveQuestion ?? `whether ${c.buyer.label} buy this`,
    ownerFit: 'No physical or routine work by the owner: the screen refused every alternative that needs it.',
    assumptions: `Broad discovery (NAICS ${c.buyer.naics}): ${c.compatibility.rule}. Unknown: ${c.unknowns.join(', ') || 'nothing material'}.`,
    searches: {
      price: [`${c.buyer.label} ${offer.offer.label} price`],
      demand: [`${c.buyer.label} looking for ${offer.offer.label}`],
      volume: [`number of ${c.buyer.label} United States`],
    },
  }, 'brain-discovery');
  if (count?.value != null) {
    const src = count.sources[0];
    await recordRecommendationFact({
      projectId: target.projectId,
      opportunityId: id,
      field: 'buyerVolume',
      value: `${Math.round(count.value).toLocaleString('en-US')} ${c.buyer.label} (NAICS ${c.buyer.naics}, employer establishments as published)`,
      basis: `Published figure ${src?.ref ?? ''}${src?.url ? ` (${src.url})` : ''}, read by Brain's commercial knowledge pass.`,
      assumptions: 'Every establishment of the industry is counted; how many have the need is not known.',
      uncertainty: 'A population count, not a count of buyers who want this offer.',
    });
  }
  await recordRecommendationFact({
    projectId: target.projectId,
    opportunityId: id,
    field: 'discoveryComponents',
    value: c.components.map((one) => `${one.kind}:${one.tier}${one.value != null ? `=${Math.round(one.value)}` : ''}`).join('; ').slice(0, 600),
    basis: `Broad discovery candidate ${c.signature}; every component names its source rows (knowledge facts, card facts, claims).`,
    assumptions: c.compatibility.rule,
    uncertainty: c.unknowns.join(', ') || 'none recorded',
  });
  return id;
}

/* ------------------------------------------------------- the clock's turn */

/**
 * A goal's pass that threw, on the goal's own record. Kept apart from `DISCOVERY_EVENT` so the research record
 * (`discoveryRecord`, `unexploredForRouteAsk`, `discoveryRejections`) reads only passes that screened, while the
 * clock's rotation reads both: a goal that failed waits its turn like one that screened.
 */
export const DISCOVERY_FAILED_EVENT = 'GOAL_DISCOVERY_FAILED';

async function lastAttemptAt(goalId: string, since: string): Promise<number | null> {
  let last: number | null = null;
  for (const kind of [DISCOVERY_EVENT, DISCOVERY_FAILED_EVENT]) {
    const e = (await workstreamEventsOfKind(goalId, kind, since, 1))[0];
    if (e) last = Math.max(last ?? 0, Date.parse(e.createdAt));
  }
  return last;
}

/**
 * Live cash goals the knowledge pass screens, those never attempted or attempted longest ago first. Each goal is
 * its own unit: one that throws is recorded on its own record (error class and stack) and reported FAILED, and the
 * pass continues with the next; because the failure is an attempt, the next pass starts with the goals behind it
 * rather than the same failing goal (production, 2026-12-01 to 12-05: one goal's throw silenced every goal's pass).
 */
export async function discoverForLiveGoals(deps: DiscoveryDeps = {}, now = new Date(), maxGoals = 2): Promise<DiscoveryPassReport[]> {
  const goals = await getDb().all<{ id: string }>(
    `SELECT id FROM workstreams WHERE target_metric IS NOT NULL AND target_project_id IS NOT NULL AND archived_at IS NULL AND cancelled_at IS NULL AND paused_at IS NULL ORDER BY id`,
  );
  const due: { id: string; last: number }[] = [];
  for (const g of goals) {
    if ((await lastAttemptAt(g.id, new Date(now.getTime() - DISCOVERY_EVERY_MS).toISOString())) !== null) continue;
    due.push({ id: g.id, last: (await lastAttemptAt(g.id, '1970-01-01T00:00:00.000Z')) ?? 0 });
  }
  const run = deps.discoverGoal ?? runGoalDiscovery;
  const out: DiscoveryPassReport[] = [];
  for (const g of due.sort((a, b) => a.last - b.last || a.id.localeCompare(b.id)).slice(0, maxGoals)) {
    try {
      out.push(await run(g.id, { maxReads: 4, now }, deps));
    } catch (thrown: unknown) {
      const error = thrown instanceof Error ? thrown : new Error(String(thrown));
      const errorClass = error.name || error.constructor?.name || 'Error';
      const message = String(error.message).slice(0, 300);
      await recordWorkstreamEvent({
        workstreamId: g.id,
        kind: DISCOVERY_FAILED_EVENT,
        summary: `Discovery failed: ${errorClass}: ${message}`.slice(0, 400),
        actorRef: 'BRAIN',
        at: now.toISOString(),
        detail: { errorClass, message, stack: String(error.stack ?? '').slice(0, 4000) },
      }).catch(() => undefined);
      out.push({
        goalId: g.id, outcome: 'FAILED', reason: `${errorClass}: ${message}`.slice(0, 300), branches: [], buyersScreened: 0, offersHeld: 0, combinationsEvaluated: 0,
        candidates: 0, sourcedCandidates: 0, rejected: 0, promising: [], noveltyExhausted: false, noveltySkipped: [], reads: [], unresolved: [],
      });
    }
  }
  return out;
}

/* ---------------------------------------------------------- the record */

interface StoredCandidate { s: string; b: string; o: string; t: ComponentTier; v: DiscoveryCandidate['verdict']; r: string[]; src: boolean }

/**
 * The research record of a goal's discovery, read from its passes and the rows
 * they name: branches explored, distinct sourced candidates screened, sources
 * and findings retrieved or reused, combinations evaluated, supported
 * rejections, promising candidates with their openings' current state, and the
 * questions still open. Only sourced work is counted: a candidate whose buyer
 * no published figure counts or whose offer no gated claim supports is listed
 * apart, never in the screened count.
 */
export async function discoveryRecord(goalId: string): Promise<Record<string, unknown>> {
  const events = (await workstreamEventsOfKind(goalId, DISCOVERY_EVENT, '1970-01-01T00:00:00.000Z', 200)).reverse();
  const branches = new Map<string, { code: string; title: string; sector: string; buyers: number; candidates: number }>();
  const latest = new Map<string, StoredCandidate>();
  const retrieved = new Set<string>();
  const reused = new Set<string>();
  const reads: { source: string; outcome: string; facts: number; error?: string; at: string }[] = [];
  let screenings = 0;
  let buyers = 0;
  for (const e of events) {
    for (const b of (e.detail['branches'] as { code: string; title: string; sector: string; buyers: number; candidates: number }[] | undefined) ?? []) branches.set(b.code, b);
    for (const c of (e.detail['candidates'] as StoredCandidate[] | undefined) ?? []) latest.set(c.s, c);
    const facts = (e.detail['facts'] as { retrieved?: string[]; reused?: string[] } | undefined) ?? {};
    for (const id of facts.retrieved ?? []) retrieved.add(id);
    for (const id of facts.reused ?? []) if (!retrieved.has(id)) reused.add(id);
    for (const r of (e.detail['reads'] as { source: string; outcome: string; facts: number; error?: string }[] | undefined) ?? []) reads.push({ ...r, at: e.createdAt });
    screenings += Number(e.detail['combinationsEvaluated'] ?? 0);
    buyers = Math.max(buyers, Number(e.detail['buyersScreened'] ?? 0));
  }
  const last = events[events.length - 1] ?? null;
  const sourced = [...latest.values()].filter((c) => c.src);
  const rejected = sourced.filter((c) => c.v === 'REJECTED');
  const reasons: Record<string, number> = {};
  for (const c of rejected) for (const r of c.r) reasons[r] = (reasons[r] ?? 0) + 1;
  const promising = ((last?.detail['promising'] as { signature: string; openingId: string | null; title: string }[] | undefined) ?? []);
  const openingIds = promising.map((p) => p.openingId).filter((id): id is string => !!id);
  const states = new Map<string, { state: string; reason: string | null }>();
  if (openingIds.length) {
    for (const row of await getDb().all<{ id: string; state: string; archived_reason: string | null; declined_reason: string | null }>(
      `SELECT id, state, archived_reason, declined_reason FROM cash_opportunities WHERE id IN (${openingIds.map(() => '?').join(',')})`,
      openingIds,
    )) states.set(row.id, { state: row.state, reason: row.declined_reason ?? row.archived_reason });
  }
  const sectors = new Set([...branches.values()].map((b) => b.sector));
  return {
    goalId,
    passes: events.length,
    lastPassAt: last?.createdAt ?? null,
    branchesExplored: { count: branches.size, sectors: sectors.size, branches: [...branches.values()].sort((a, b) => a.code.localeCompare(b.code)) },
    buyerPopulationsScreened: buyers,
    candidatesScreened: { distinct: sourced.length, byTier: tally(sourced.map((c) => c.t)), unsourcedHeldApart: latest.size - sourced.length },
    combinationsEvaluated: { distinctSourced: sourced.length, screeningsRun: screenings },
    sources: {
      factsRetrieved: retrieved.size,
      factsReused: reused.size,
      reads: reads.slice(-40),
      readsByOutcome: tally(reads.map((r) => r.outcome)),
    },
    rejections: { count: rejected.length, byReason: reasons, examples: (last?.detail['rejectionExamples'] as unknown[] | undefined)?.slice(0, 15) ?? [] },
    promising: promising.map((p) => ({ ...p, opening: p.openingId ? (states.get(p.openingId) ?? null) : null })),
    active: sourced.filter((c) => c.v === 'ACTIVE' || c.v === 'PROMISING').length,
    // The last pass found only familiar offers fileable: new offers are what the goal needs, and the route ask's unexplored populations supply them.
    novelty: { exhausted: last?.detail['noveltyExhausted'] === true, skipped: ((last?.detail['noveltySkipped'] as unknown[] | undefined) ?? []).slice(0, 15) },
    unresolvedQuestions: ((last?.detail['unresolved'] as string[] | undefined) ?? []).slice(0, 40),
    note: 'Counts are rows: a candidate is counted only when its buyer rests on a published dataset figure and its offer on a gated claim. Reaching a count is not the financial goal; promising candidates enter the goal as SCOUT openings and are planned, researched and reviewed there.',
  };
}

function tally(values: readonly string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const v of values) out[v] = (out[v] ?? 0) + 1;
  return out;
}

/** A buyer population a published figure counts and no offer Brain holds evidence about reaches. */
export interface UnexploredBuyer {
  naics: string;
  label: string;
  establishments: number;
  factId: string;
  url: string | null;
  /** The inputs it was found under: a new vintage of the count is a new digest. */
  digest: string;
}

/** Populations shown to one route ask. */
export const UNEXPLORED_PER_ASK = 6;

/**
 * The open branch questions the next route ask is shown: the last pass's
 * unexplored populations, largest first, less any a route ask the models
 * answered was already shown under the same inputs (`discoveryAsked` on its
 * `GOAL_ROUTES_PROPOSED` event). A population an answer reached stops being
 * unexplored, because the next pass pairs it with the offer the answer filed;
 * one asked and answered empty is not asked again until its count changes.
 */
export async function unexploredForRouteAsk(goalId: string, limit = UNEXPLORED_PER_ASK): Promise<UnexploredBuyer[]> {
  // Every pass's populations, the latest reading of each; one a later pass paired with an offer is no longer unexplored.
  const byCode = new Map<string, UnexploredBuyer>();
  for (const e of (await workstreamEventsOfKind(goalId, DISCOVERY_EVENT, '1970-01-01T00:00:00.000Z', 200)).reverse()) {
    for (const c of (e.detail['candidates'] as { b: string }[] | undefined) ?? []) byCode.delete(c.b);
    for (const u of (e.detail['unexplored'] as UnexploredBuyer[] | undefined) ?? []) byCode.set(u.naics, u);
  }
  if (byCode.size === 0) return [];
  // The count as it stands now: a newer vintage of the same figure is a change of inputs, even before a pass re-screens the branch.
  const ids = [...byCode.values()].map((u) => u.factId);
  const current = new Map<string, { id: string; value: number }>();
  for (const row of await getDb().all<{ id: string; value: number; subject_key: string; old_id: string }>(
    `SELECT f.id, f.value, f.subject_key, o.id AS old_id FROM knowledge_facts o JOIN knowledge_facts f ON f.subject_key = o.subject_key
      WHERE o.id IN (${ids.map(() => '?').join(',')}) AND NOT EXISTS (SELECT 1 FROM knowledge_facts n WHERE n.supersedes_id = f.id)`,
    ids,
  )) current.set(row.old_id, { id: row.id, value: Number(row.value) });
  const listed = [...byCode.values()]
    .map((u) => {
      const now = current.get(u.factId);
      return now && now.id !== u.factId ? { ...u, factId: now.id, establishments: now.value, digest: `${now.id}:${now.value}` } : u;
    })
    .sort((a, b) => b.establishments - a.establishments || a.naics.localeCompare(b.naics));
  const asked = new Set<string>();
  for (const e of await workstreamEventsOfKind(goalId, 'GOAL_ROUTES_PROPOSED', '1970-01-01T00:00:00.000Z', 200)) {
    if (e.detail['outcome'] !== 'PROPOSED') continue;
    for (const one of (e.detail['discoveryAsked'] as { naics: string; digest: string }[] | undefined) ?? []) asked.add(`${one.naics}|${one.digest}`);
  }
  return listed.filter((one) => !asked.has(`${one.naics}|${one.digest}`)).slice(0, limit);
}

/** What the last discovery pass rejected, with why, for the next route ask to read. */
export async function discoveryRejections(goalId: string, limit = 6): Promise<{ title: string; why: string }[]> {
  const last = (await workstreamEventsOfKind(goalId, DISCOVERY_EVENT, '1970-01-01T00:00:00.000Z', 1))[0];
  const examples = (last?.detail['rejectionExamples'] as { buyer: string; offer: string; reasons: { why: string }[] }[] | undefined) ?? [];
  const seen = new Set<string>();
  const out: { title: string; why: string }[] = [];
  for (const one of examples) {
    const why = one.reasons.map((r) => r.why).join('; ');
    if (seen.has(why) || out.length >= limit) continue;
    seen.add(why);
    out.push({ title: `${one.offer} for ${one.buyer}`, why: `broad discovery rejected it: ${why}`.slice(0, 300) });
  }
  return out;
}

export { candidateSignature };
