/**
 * Broad opportunity discovery (§124): NAICS coverage, sourced components,
 * no invented compatibility, structural dedupe, screening against the goal's
 * contract, the hand-off into the goal's openings, rejections feeding the
 * next search, and a record that counts only sourced work. No network: the
 * BLS slice is served by an injected transport.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { createRun } from '../server/repos/runs.ts';
import { createFragments, createOrchestration, currentFragments, decideClaim, insertClaims, updateFragment } from '../server/repos/research.ts';
import { createGoal } from '../server/services/goals/decide.ts';
import { createOpportunity, getOpportunity, transitionOpportunity, updateOpportunity } from '../server/repos/cashPortfolio.ts';
import { cardFactsFor, recordEvidenceFact, recordRecommendationFact } from '../server/repos/cashCardFacts.ts';
import { getCashMode } from '../server/repos/cashMode.ts';
import { registerSource, writeFacts, listSources, type NewFact } from '../server/repos/commercialKnowledge.ts';
import { recordIndustryTitles } from '../server/services/knowledge/comprehend.ts';
import { parseQcew, type BytesTransport } from '../server/services/knowledge/acquire.ts';
import { branchOrder, buyersOf, discoveryRecord, runGoalDiscovery, discoveryRouteKey, discoverForLiveGoals, DISCOVERY_FAILED_EVENT, type DiscoveryDeps } from '../server/services/knowledge/discovery.ts';
import { contentWords } from '../server/domain/commercialKnowledge.ts';
import { createProject } from '../server/repos/projects.ts';
import { workstreamEventsOfKind } from '../server/repos/register.ts';
import { discoveryAskedDetail, routeContext, routePrompt, ROUTE_EVENT } from '../server/services/goals/routeProposal.ts';
import { recordWorkstreamEvent } from '../server/repos/register.ts';
import { readTarget } from '../server/services/goals/target.ts';
import { getWorkstream, listLinks } from '../server/repos/register.ts';
import { routeRecordId } from '../server/domain/routeOrigin.ts';
import { naicsBranches, qcewAnnualYear } from '../server/domain/naicsIndex.ts';
import { PLANNING_EVENTS } from '../server/services/planning/sessionPlanning.ts';
import { listOpportunities } from '../server/repos/cashPortfolio.ts';
import {
  channelClassOf,
  choosePromising,
  compatibility,
  distinctCandidates,
  offerFamily,
  offerKey,
  payerUnnamed,
  paymentOf,
  sameFamily,
  screenCombinations,
  type BuyerPopulation,
  type DiscoveryConstraints,
  type HeldOffer,
} from '../server/domain/opportunityDiscovery.ts';
import type { KnowledgeFactRow, Layer } from '../server/domain/types.ts';

/* ------------------------------------------------------------ pure rules */

const constraints: DiscoveryConstraints = {
  remainingCents: 1_000_000,
  daysLeft: 30,
  preProofSpendCapCents: 30_000,
  totalSpendCapCents: 100_000,
  ownerPhysicalWork: 'FORBIDDEN',
  ownerRoutineWorkForbidden: true,
  exclusions: ['FREELANCE_BIDDING'],
};
const excluded = (text: string) => (/\b(upwork|fiverr)\b/i.test(text) ? 'FREELANCE_BIDDING' : null);

function buyer(naics: string, establishments: number | null): BuyerPopulation {
  return {
    naics,
    label: `industry ${naics}`,
    branch: naics.slice(0, 3),
    sector: naics.slice(0, 2),
    establishments,
    components: [{ kind: 'BUYER', key: `ESTABLISHMENTS:${naics}`, label: 'count', value: establishments, tier: establishments === null ? 'UNKNOWN' : 'DIRECT', uncertainty: '', sources: [{ kind: 'KNOWLEDGE_FACT', ref: `kfa_${naics}` }] }],
  };
}

function offer(over: Partial<HeldOffer> = {}): HeldOffer {
  return {
    openingId: 'cop_a',
    title: 'AI chat assistant for HVAC contractors',
    payer: 'HVAC contractors',
    naics: ['238220'],
    mechanism: 'CAPABILITY_ARBITRAGE',
    offer: { kind: 'OFFER', key: 'assistant-chat', label: 'AI chat assistant', value: 50_000, tier: 'DIRECT', uncertainty: '', sources: [{ kind: 'CLAIM', ref: 'clm_price' }] },
    priceCents: 50_000,
    problem: null,
    trigger: null,
    cost: null,
    outlayCents: 0,
    deliveries: [{ class: 'BRAIN', component: { kind: 'DELIVERY', key: 'BRAIN', label: 'Brain produces it', tier: 'ASSUMED', uncertainty: 'proposal', sources: [] } }],
    channels: [{ class: 'EMAIL', component: { kind: 'CHANNEL', key: 'EMAIL', label: 'cold email', tier: 'ASSUMED', uncertainty: 'proposal', sources: [] } }],
    payments: [{ class: 'ON_DELIVERY', component: { kind: 'PAYMENT_TERMS', key: 'ON_DELIVERY', label: 'on delivery, 7 days', value: 7, tier: 'ASSUMED', uncertainty: 'proposal', sources: [] } }],
    paymentDays: { ON_DELIVERY: 7 },
    physical: false,
    refuted: null,
    evidenced: true,
    ...over,
  };
}

describe('the rules discovery screens by', () => {
  it('an index across every NAICS sector: one pass of 24 branches reaches all 20 sectors, and the next starts where it stopped', () => {
    const sectors = new Set(naicsBranches().map((b) => b.sector));
    expect(sectors.size).toBe(20);
    const first = branchOrder(['238220'], new Set(), 24);
    expect(first[0]).toBe('2382');
    expect(new Set(first.map((code) => naicsBranches().find((b) => b.code === code)!.sector)).size).toBe(20);
    const second = branchOrder([], new Set(first), 24);
    expect(second.filter((code) => first.includes(code))).toEqual([]);
  });

  it('combines a buyer and an offer only by the classification’s nesting, and says how far the evidence travelled', () => {
    expect(compatibility('238220', ['238220'])!.tier).toBe('DIRECT');
    expect(compatibility('238210', ['238220'])!.tier).toBe('COMPARABLE');
    expect(compatibility('238160', ['238220'])!.tier).toBe('COMPONENT');
    // Contractors and accountants share no branch: nothing connects them, so nothing is combined.
    expect(compatibility('541211', ['238220'])).toBeNull();
    expect(compatibility('722511', ['238220', '5412'])).toBeNull();
  });

  it('reads wording variants as one offer, one channel and one payment term', () => {
    expect(offerKey('AI chat assistants for HVAC contractors', 'HVAC contractors')).toBe(offerKey('AI Chat Assistant for HVAC contractor', 'HVAC contractors'));
    expect(channelClassOf('Cold email outreach via Instantly')).toBe('EMAIL');
    expect(channelClassOf('cold e-mail to owners')).toBe('EMAIL');
    expect(channelClassOf('Bidding on Upwork jobs')).toBe('FREELANCE_MARKETPLACE');
    expect(paymentOf('50% deposit upfront').class).toBe('PREPAID');
    expect(paymentOf('Marketplace payouts: funds held 14 days').days).toBe(14);
    const a = screenCombinations(buyer('238220', 90_000), offer(), compatibility('238220', ['238220'])!, constraints, excluded, [], []).candidates;
    const b = screenCombinations(buyer('238220', 90_000), offer({ openingId: 'cop_b', title: 'AI chat assistants for HVAC contractors (copy)', offer: { ...offer().offer, label: 'AI Chat Assistants' } }), compatibility('238220', ['238220'])!, constraints, excluded, [], []).candidates;
    expect(distinctCandidates([...a, ...b])).toHaveLength(1);
  });

  it('screens against the contract with the rule and rows behind each rejection, and tries the alternatives first', () => {
    const compat = compatibility('238220', ['238220'])!;
    // An excluded channel fails; the email alternative a branch offer shows passes.
    const upwork = offer({ channels: [{ class: 'FREELANCE_MARKETPLACE', component: { kind: 'CHANNEL', key: 'FREELANCE_MARKETPLACE', label: 'Upwork bidding', tier: 'DIRECT', uncertainty: '', sources: [{ kind: 'CLAIM', ref: 'clm_up' }] } }] });
    const screened = screenCombinations(buyer('238220', 90_000), upwork, compat, constraints, excluded, offer().channels, []).candidates;
    const byChannel = new Map(screened.map((c) => [c.channel, c]));
    expect(byChannel.get('FREELANCE_MARKETPLACE')!.verdict).toBe('REJECTED');
    expect(byChannel.get('FREELANCE_MARKETPLACE')!.rejections[0]!.reason).toBe('NO_ALLOWED_CHANNEL');
    expect(byChannel.get('FREELANCE_MARKETPLACE')!.rejections[0]!.refs.map((r) => r.kind)).toEqual(['CONTRACT', 'CLAIM']);
    expect(byChannel.get('EMAIL')!.verdict).toBe('ACTIVE');

    const owner = screenCombinations(buyer('238220', 90_000), offer({ deliveries: [{ class: 'OWNER', component: { kind: 'DELIVERY', key: 'OWNER', label: 'the owner', tier: 'DIRECT', uncertainty: '', sources: [] } }] }), compat, constraints, excluded, [], []).candidates;
    expect(owner.every((c) => c.rejections.some((r) => r.reason === 'OWNER_ROUTINE_WORK'))).toBe(true);
    const physical = screenCombinations(buyer('238220', 90_000), offer({ physical: true }), compat, constraints, excluded, [], [{ class: 'SUPPLIER', component: { kind: 'DELIVERY', key: 'SUPPLIER', label: 'a licensed installer', tier: 'COMPARABLE', uncertainty: '', sources: [] } }]).candidates;
    expect(physical.find((c) => c.delivery === 'BRAIN')!.rejections.map((r) => r.reason)).toContain('OWNER_PHYSICAL_WORK');
    expect(physical.find((c) => c.delivery === 'SUPPLIER')!.verdict).toBe('ACTIVE');
    const costly = screenCombinations(buyer('238220', 90_000), offer({ outlayCents: 50_000 }), compat, constraints, excluded, [], []).candidates[0]!;
    expect(costly.rejections.map((r) => r.reason)).toContain('SPEND_OVER_CAP');
    const slow = screenCombinations(buyer('238220', 90_000), offer({ paymentDays: { ON_DELIVERY: 45 } }), compat, constraints, excluded, [], []).candidates[0]!;
    expect(slow.rejections.map((r) => r.reason)).toContain('SETTLES_AFTER_WINDOW');
    const tiny = screenCombinations(buyer('238220', 5), offer(), compat, constraints, excluded, [], []).candidates[0]!;
    expect(tiny.rejections[0]).toMatchObject({ reason: 'POPULATION_TOO_SMALL' });
    expect(tiny.rejections[0]!.refs.some((r) => r.kind === 'KNOWLEDGE_FACT')).toBe(true);
  });

  it('an unknown never helps: an unpriced offer and an uncounted buyer rank lower, and a transfer is weaker than its source', () => {
    const compat = compatibility('238220', ['238220'])!;
    const priced = screenCombinations(buyer('238220', 90_000), offer(), compat, constraints, excluded, [], []).candidates[0]!;
    const unpriced = screenCombinations(buyer('238220', 90_000), offer({ priceCents: null, offer: { ...offer().offer, tier: 'UNKNOWN', value: null } }), compat, constraints, excluded, [], []).candidates[0]!;
    const uncounted = screenCombinations(buyer('238220', null), offer(), compat, constraints, excluded, [], []).candidates[0]!;
    expect(unpriced.valueOfInformation).toBeLessThan(priced.valueOfInformation);
    expect(uncounted.valueOfInformation).toBeLessThan(priced.valueOfInformation);
    expect(uncounted.sourced).toBe(false);
    const carriedOne = screenCombinations(buyer('238210', 90_000), offer(), compatibility('238210', ['238220'])!, constraints, excluded, [], []).candidates[0]!;
    expect(carriedOne.components.find((c) => c.kind === 'OFFER')!.tier).toBe('COMPARABLE');
    // The demand link is the transfer's own tier; the decisive question is whichever link is weakest.
    expect(carriedOne.unknowns).toContain('demand (comparable)');
    expect(carriedOne.decisiveQuestion).toMatch(/reached through email/);
  });
});

describe('novelty: familiar offers are not filed again', () => {
  const compat = compatibility('238210', ['238220'])!;
  const email = offer().channels;
  const phone = [{ class: 'PHONE' as const, component: { kind: 'CHANNEL' as const, key: 'PHONE', label: 'phone calls', tier: 'ASSUMED' as const, uncertainty: 'proposal', sources: [] } }];

  it('an offer family is what is sold, whoever buys it: the SCOUT opening filed from an offer is that offer', () => {
    const source = offer({ offer: { ...offer().offer, label: 'HVAC AI chatbot resell' } });
    const [c] = screenCombinations(buyer('238210', 80_000), source, compat, constraints, excluded, [], []).candidates;
    expect(c!.offerFamily).toBe(offerFamily('HVAC AI chatbot resell'));
    // Discovery files `offer.offer.label` as the new opening's offer scope: the same family for any buyer.
    expect(sameFamily(offerFamily('HVAC AI chatbot resell'), c!.offerFamily)).toBe(true);
    expect(sameFamily(offerFamily('AI chat assistant'), offerFamily('AI chat assistant setup'))).toBe(true);
    expect(sameFamily(offerFamily('10-photo virtual staging'), offerFamily('HVAC AI chatbot resell'))).toBe(false);
  });

  it('a variant of a filed pairing holds its place: no second filing for the same buyer and offer on another channel', () => {
    const filedOne = screenCombinations(buyer('238210', 80_000), offer({ channels: [...email, ...phone] }), compat, constraints, excluded, [], []).candidates;
    expect(new Set(filedOne.map((c) => c.channel))).toEqual(new Set(['EMAIL', 'PHONE']));
    const viaEmail = filedOne.find((c) => c.channel === 'EMAIL')!;
    const chosen = choosePromising(filedOne, 3, new Set([viaEmail.signature]));
    expect(chosen).toEqual([]);
    expect(viaEmail.verdict).toBe('PROMISING');
  });

  it('a blocked family is never filed, and a novel family outranks one reopened by a changed record', () => {
    const familiar = screenCombinations(buyer('238210', 80_000), offer(), compat, constraints, excluded, [], []).candidates;
    const fresh = screenCombinations(buyer('238290', 80_000), offer({ openingId: 'cop_n', title: 'Permit filing packets', offer: { ...offer().offer, key: 'filing-packet-permit', label: 'permit filing packets', value: 10_000 }, priceCents: 10_000 }), compatibility('238290', ['238220'])!, constraints, excluded, [], []).candidates;
    const blocked = new Map([[familiar[0]!.offerFamily, 'the plan weighed it in revision rev_x']]);
    expect(choosePromising([...familiar, ...fresh], 3, new Set(), { blocked }).map((c) => c.offerOpeningId)).toEqual(['cop_n']);
    // Reopened (new evidence since it was weighed): fileable, but only after the family never weighed.
    const all = [...screenCombinations(buyer('238210', 80_000), offer(), compat, constraints, excluded, [], []).candidates, ...screenCombinations(buyer('238290', 80_000), offer({ openingId: 'cop_n', title: 'Permit filing packets', offer: { ...offer().offer, label: 'permit filing packets', value: 10_000 }, priceCents: 10_000 }), compatibility('238290', ['238220'])!, constraints, excluded, [], []).candidates];
    expect(all.find((c) => c.offerOpeningId === 'cop_a')!.valueOfInformation).toBeGreaterThan(all.find((c) => c.offerOpeningId === 'cop_n')!.valueOfInformation);
    expect(choosePromising(all, 1, new Set(), { blocked: new Map(), reopened: new Set([all[0]!.offerFamily]) }).map((c) => c.offerOpeningId)).toEqual(['cop_n']);
  });

  it('a placeholder that names no payer is rejected, never carried to a new buyer', () => {
    const placeholder = offer({ title: 'UK MTD tax updates (buyer not yet named — Wikipedia/DashClicks)', payer: 'Sole traders (buyer not yet named)' });
    expect(payerUnnamed(placeholder)).toMatch(/not yet named/);
    expect(payerUnnamed(offer({ payer: 'TBD' }))).toMatch(/no payer is named/);
    expect(payerUnnamed(offer())).toBeNull();
    const screened = screenCombinations(buyer('238210', 80_000), placeholder, compat, constraints, excluded, [], []).candidates;
    expect(screened.every((c) => c.verdict === 'REJECTED' && c.rejections.some((r) => r.reason === 'PAYER_NOT_NAMED'))).toBe(true);
    expect(choosePromising(screened, 3, new Set())).toEqual([]);
  });
});

describe('reading the public figures', () => {
  it('QCEW: the national private row, withheld cells UNKNOWN, growth as a share', () => {
    const csv = [
      'area_fips,own_code,industry_code,agglvl_code,size_code,year,qtr,disclosure_code,annual_avg_estabs,annual_avg_emplvl,total_annual_wages,taxable_annual_wages,annual_contributions,annual_avg_wkly_wage,avg_annual_pay,oty_disclosure_code,oty_annual_avg_estabs_pct_chg',
      '"US000","5","238","15","0","2025","A","","500000","5000000","350000000000","0","0","1300","70000","","2.5"',
      '"US000","1","238","15","0","2025","A","","10","100","1000","0","0","1","1","",""',
      '"US000","5","2389","16","0","2025","A","N","0","0","0","0","0","0","0","N",""',
    ].join('\n');
    const parsed = parseQcew(csv, { sourceId: 'ksr_x', acquisitionId: null, sourceTitle: 'QCEW', sourceUrl: 'https://data.bls.gov/x.csv', family: 'QCEW', period: '2025', acquiredAt: '2026-11-29T00:00:00.000Z' });
    const est = parsed.facts.find((f) => f.metric === 'ESTABLISHMENTS' && f.naics === '238')!;
    expect(est).toMatchObject({ value: 500000, epistemic: 'FACT', source_url: 'https://data.bls.gov/x.csv' });
    expect(parsed.facts.find((f) => f.metric === 'ESTABLISHMENT_GROWTH' && f.naics === '238')!.value).toBeCloseTo(0.025);
    expect(parsed.facts.filter((f) => f.naics === '2389').every((f) => f.epistemic === 'UNKNOWN')).toBe(true);
    expect(parsed.facts.some((f) => f.value === 10)).toBe(false);
  });

  it('buyer populations keep each figure’s source, and a withheld count is unknown, never zero', () => {
    const row = (naics: string, metric: string, value: number, epistemic: KnowledgeFactRow['epistemic'] = 'FACT'): KnowledgeFactRow => ({
      id: `kfa_${naics}_${metric}`, subject_key: `CBP|${metric}|${naics}|US|ALL|2023`, metric, value, unit: 'establishments', metric_class: 'VOLUME', epistemic, naics, naics_level: naics.length,
      industry_label: null, geo_code: 'US', geo_label: 'United States', size_class: 'ALL', period: '2023', basis: 'EST', inputs: null, source_id: 'ksr_cbp', acquisition_id: null,
      source_title: 'CBP 2023', source_url: 'https://www2.census.gov/cbp23us.zip', quality: 'PRIMARY', observed_at: '2026-11-01T00:00:00.000Z', valid_until: '2027-11-01T00:00:00.000Z', supersedes_id: null, created_at: '2026-11-01T00:00:00.000Z',
    });
    const titles = new Map([['238220', 'Plumbing, Heating, and Air-Conditioning Contractors'], ['238210', 'Electrical Contractors']]);
    const buyers = buyersOf('238', titles, [row('238', 'ESTABLISHMENTS', 700000), row('238220', 'ESTABLISHMENTS', 100000), row('238210', 'ESTABLISHMENTS', 0, 'UNKNOWN')]);
    expect(buyers.map((b) => b.naics).sort()).toEqual(['238210', '238220']);
    const hvac = buyers.find((b) => b.naics === '238220')!;
    expect(hvac.components[0]).toMatchObject({ tier: 'DIRECT', value: 100000, sources: [{ kind: 'KNOWLEDGE_FACT', ref: 'kfa_238220_ESTABLISHMENTS', url: 'https://www2.census.gov/cbp23us.zip' }] });
    const elec = buyers.find((b) => b.naics === '238210')!;
    expect(elec.establishments).toBeNull();
    expect(elec.components[0]!.tier).toBe('UNKNOWN');
  });
});

/* ----------------------------------------------------- the goal end to end */

let projectId = '';
let layer: Layer;
let owner = '';

async function claims(texts: string[]): Promise<string[]> {
  const run = await createRun({ projectId, layerId: layer.id, runType: 'FOUNDATION', status: 'PLANNED', provider: 'WORKER', prompt: 'q' });
  const orchestration = await createOrchestration({ projectId, layerId: layer.id, runId: run.id, title: 'q', assignment: 'where to look', provider: 'WORKER', autoApprove: false });
  await createFragments([
    {
      orchestrationId: orchestration.id, projectId, layerId: layer.id, geography: 'any market',
      requiredEvidence: [{ id: 'price', description: 'a published price', necessity: 'REQUIRED' }],
      acceptableSourceTypes: ['a page'], excludedSourceTypes: ['a forecast'], completionCriteria: ['a dated source'],
      minIndependentSources: 1, maxRepairs: 2, fragmentIndex: 0, fragmentKey: 'q', question: 'q', dependsOn: [], attempt: 1,
    },
  ] as unknown as Parameters<typeof createFragments>[0]);
  const [fragment] = await currentFragments(orchestration.id);
  await updateFragment(fragment!.id, { status: 'ACCEPTED', completedAt: new Date().toISOString(), blockedReason: null });
  const inserted = await insertClaims(
    texts.map((claim) => ({
      orchestrationId: orchestration.id, fragmentId: fragment!.id, passId: null, passKey: 'BROAD_SCAN' as const,
      claim, sourceUrl: `https://example.test/${encodeURIComponent(claim)}`, sourceTitle: 'A page', sourcePublisher: 'A publisher', sourceDate: '2026-11-20',
      evidenceExcerpt: claim, evidenceLocator: 'the page', evidenceLane: 'price', opportunitySignal: null, closesOn: null,
      retrievedAt: '2026-11-21', confidence: 0.8, validationState: 'SOURCED' as const, validationDetail: null, sourced: true,
      claimType: 'SOURCED_FACT' as const, contentHash: claim,
    })),
  );
  for (const one of inserted) await decideClaim(one.id, { accepted: true });
  return inserted.map((one) => one.id);
}

async function censusFacts(): Promise<void> {
  await recordIndustryTitles([
    { naics: '2382', label: 'Building Equipment Contractors' },
    { naics: '238220', label: 'Plumbing, Heating, and Air-Conditioning Contractors' },
    { naics: '238210', label: 'Electrical Contractors and Other Wiring Installation Contractors' },
    { naics: '238290', label: 'Other Building Equipment Contractors' },
    { naics: '5412', label: 'Accounting, Tax Preparation, Bookkeeping, and Payroll Services' },
    { naics: '541211', label: 'Offices of Certified Public Accountants' },
    { naics: '722511', label: 'Full-Service Restaurants' },
  ]);
  await registerSource({ sourceKey: 'cbp-2023', family: 'CBP', title: 'County Business Patterns 2023', publisher: 'U.S. Census Bureau', url: 'https://www2.census.gov/programs-surveys/cbp/datasets/2023/cbp23us.zip', period: '2023', format: 'ZIP/CSV', origin: 'CATALOG', discoveredFrom: null, valueReason: 'counts' });
  const source = (await listSources()).find((s) => s.source_key === 'cbp-2023')!;
  const fact = (naics: string, value: number): NewFact => ({
    subject_key: `CBP|ESTABLISHMENTS|${naics}|US|ALL|2023`, metric: 'ESTABLISHMENTS', value, unit: 'establishments', metric_class: 'VOLUME', epistemic: 'FACT', naics, naics_level: naics.length,
    industry_label: null, geo_code: 'US', geo_label: 'United States', size_class: 'ALL', period: '2023', basis: 'EST, as published', inputs: null, source_id: source.id, acquisition_id: null,
    source_title: source.title, source_url: source.url, quality: 'PRIMARY', observed_at: '2026-11-01T00:00:00.000Z', valid_until: '2027-11-01T00:00:00.000Z',
  });
  await writeFacts([fact('238220', 100_000), fact('238210', 80_000), fact('238290', 5), fact('541211', 50_000), fact('722511', 200_000)]);
}

async function opening(input: { title: string; payer: string; offer: string; channel: string; priceClaim: string | null; price: string; time: string; capabilities?: string[] }): Promise<string> {
  const mode = (await getCashMode(projectId))!;
  const o = await createOpportunity({ projectId, cashModeId: mode.id, ownerUserId: owner, title: input.title, mechanism: 'CAPABILITY_ARBITRAGE', currency: 'USD', industry: null, source: 'test', requiredCapabilities: input.capabilities ?? ['cap_document'] });
  await updateOpportunity(o.id, { payer: input.payer, offer_scope: input.offer, reachable_channel: input.channel });
  const rec = (field: string, value: string) => recordRecommendationFact({ projectId, opportunityId: o.id, field, value, basis: 'test', assumptions: 'test', uncertainty: 'a proposal' });
  if (input.priceClaim) await recordEvidenceFact({ projectId, opportunityId: o.id, field: 'price', value: input.price, claimId: input.priceClaim });
  else await rec('price', input.price);
  await rec('timeToFirstCash', input.time);
  await rec('fulfillment', 'Brain produces it: document.');
  return o.id;
}

/** QCEW answers for the HVAC branch only; every other slice is a 404 the source row records. */
const transport: BytesTransport = async (url) => {
  if (url.endsWith('/industry/2382.csv')) {
    const body = ['area_fips,own_code,industry_code,disclosure_code,annual_avg_estabs,annual_avg_emplvl,total_annual_wages,avg_annual_pay,oty_annual_avg_estabs_pct_chg', '"US000","5","2382","","190000","2000000","140000000000","70000","1.8"'].join('\n');
    return { status: 200, headers: { etag: '"q"' }, body: new TextEncoder().encode(body) };
  }
  return { status: 404, headers: {}, body: new Uint8Array() };
};

beforeEach(async () => {
  const fixture = await freshProject();
  projectId = fixture.project.id;
  layer = await fixture.layerByName('Discovery Logic');
  owner = (await createUser({ email: `od-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
  expect((await activate({ projectId, ownerUserId: owner, actorUserId: owner, objective: 'Maximize usable cash.' })).ok).toBe(true);
});

describe('a discovery pass on a goal', () => {
  it('does not screen US buyer counts for a goal that names Kenya', async () => {
    await censusFacts();
    const now = new Date('2026-11-29T12:00:00.000Z');
    const created = await createGoal({ projectId, objective: 'Collect 10000 dollars in customer payments within 30 days. Serve customers in Kenya.', actorRef: 'test', userId: owner });
    if (!created.ok) throw new Error(created.reason);
    const kenya = await runGoalDiscovery(created.goal.id, { now, promising: 0 }, { delivers: ['document'], transport });
    expect(kenya.outcome).toBe('SCREENED');
    expect(await discoveryRecord(created.goal.id)).toMatchObject({ sources: { factsReused: 0 } });
    expect(kenya.unresolved.some((question) => /^how many .* exist/.test(question))).toBe(true);
  });

  it('screens the whole index, files the strongest sourced candidate as a goal opening, and records only sourced work', async () => {
    await censusFacts();
    const [hvacPrice, acctPrice] = await claims(['HVAC contractors pay $500 for an AI chat assistant setup.', 'Accounting firms pay $300 for profile work.']);
    const hvac = await opening({ title: 'AI chat assistant for HVAC contractors', payer: 'HVAC contractors', offer: 'AI chat assistant setup', channel: 'cold email outreach', priceClaim: hvacPrice!, price: '$500', time: '7 days after delivery' });
    await opening({ title: 'Upwork profile optimisation for accounting firms', payer: 'Accounting and bookkeeping firms', offer: 'profile optimisation', channel: 'Upwork bidding', priceClaim: acctPrice!, price: '$300', time: '5 days' });
    // A hypothesis nobody sourced: combined and listed, never counted.
    await opening({ title: 'Bookkeeping cleanup for accounting firms', payer: 'Accounting and bookkeeping firms', offer: 'bookkeeping cleanup', channel: 'cold email', priceClaim: null, price: '$400', time: '3 days' });
    const created = await createGoal({ projectId, objective: 'Collect 10000 dollars in customer payments within 30 days. No Upwork or public freelance bidding. No physical work by the owner.', actorRef: 'test', userId: owner });
    expect(created.ok).toBe(true);
    const goalId = (created as { goal: { id: string } }).goal.id;

    const now = new Date('2026-11-29T12:00:00.000Z');
    const pass = await runGoalDiscovery(goalId, { now, promising: 2 }, { delivers: ['document'], transport });
    expect(pass.outcome).toBe('SCREENED');
    expect(pass.branches).toHaveLength(24);
    expect(pass.branches.slice(0, 2).sort()).toEqual(['2382', '5412']);
    // Lazily: the branch's slice was read and stored; an unreachable slice is a failed read, never a figure.
    const year = qcewAnnualYear(now);
    expect(pass.reads.find((r) => r.source === `qcew-${year}-2382`)!.outcome).toBe('MODIFIED');
    expect(pass.reads.filter((r) => r.source !== `qcew-${year}-2382`).every((r) => r.outcome === 'FAILED' && r.facts === 0)).toBe(true);

    const record = await discoveryRecord(goalId) as Record<string, any>;
    expect(record.branchesExplored.count).toBe(24);
    expect(record.branchesExplored.sectors).toBe(20);
    // The HVAC offer reaches HVAC (direct), electricians and other equipment contractors (comparable; the last too few for the 20 sales needed).
    const tiers = record.candidatesScreened.byTier;
    expect(tiers.DIRECT).toBeGreaterThan(0);
    expect(tiers.COMPARABLE).toBeGreaterThan(0);
    expect(record.rejections.byReason.POPULATION_TOO_SMALL).toBeGreaterThan(0);
    expect(record.rejections.byReason.NO_ALLOWED_CHANNEL).toBeGreaterThan(0);
    // Unsourced combinations are held apart from the count.
    expect(record.candidatesScreened.unsourcedHeldApart).toBeGreaterThan(0);
    expect(record.sources.factsReused).toBeGreaterThan(0);
    expect(record.sources.factsRetrieved).toBeGreaterThan(0);
    // A branch with no compatible offer, or no published count, is a question — never a candidate.
    expect((record.unresolvedQuestions as string[]).some((q) => /pay for: no offer Brain holds evidence about/.test(q))).toBe(true);
    expect((record.unresolvedQuestions as string[]).some((q) => /^how many .* exist/.test(q))).toBe(true);

    // The hand-off: a goal-linked SCOUT opening, idempotent by signature, asking its decisive unknown first.
    expect(pass.promising.length).toBeGreaterThan(0);
    const filedId = pass.promising[0]!.openingId!;
    const filed = (await getOpportunity(filedId))!;
    expect(filed.externalRecordId!.startsWith(routeRecordId(goalId, 'disc-'))).toBe(true);
    const facts = await cardFactsFor(filedId);
    expect(facts.find((f) => f.field === 'routeStage')!.value).toBe('SCOUT');
    expect(facts.find((f) => f.field === 'decisiveUnknown')!.value.length).toBeGreaterThan(10);
    expect(facts.find((f) => f.field === 'buyerVolume')!.basis).toMatch(/census\.gov/);
    expect(facts.every((f) => f.kind === 'RECOMMENDATION')).toBe(true);
    const links = await listLinks(goalId);
    expect(links.some((l) => l.ref === filedId && l.relation === 'SOURCE')).toBe(true);
    expect(filed.payer).not.toMatch(/upwork/i);

    // A second pass does not file it again; an unfinished promising candidate stays active.
    const again = await runGoalDiscovery(goalId, { now: new Date('2026-11-29T13:00:00.000Z'), promising: 0 }, { delivers: ['document'], transport });
    expect(again.promising.some((p) => p.openingId === filedId)).toBe(true);
  });

  it('a refuted direction is a rejection the next pass and the next route ask read', async () => {
    await censusFacts();
    const [hvacPrice] = await claims(['HVAC contractors pay $500 for an AI chat assistant setup.']);
    await opening({ title: 'AI chat assistant for HVAC contractors', payer: 'HVAC contractors', offer: 'AI chat assistant setup', channel: 'cold email outreach', priceClaim: hvacPrice!, price: '$500', time: '7 days after delivery' });
    const created = await createGoal({ projectId, objective: 'Collect 10000 dollars in customer payments within 30 days.', actorRef: 'test', userId: owner });
    const goalId = (created as { goal: { id: string } }).goal.id;
    const first = await runGoalDiscovery(goalId, { now: new Date('2026-11-29T12:00:00.000Z'), promising: 1, maxBranches: 4 }, { delivers: ['document'], transport });
    const one = first.promising[0]!;
    expect(await transitionOpportunity({ id: one.openingId!, from: ['DISCOVERED', 'EVIDENCE_CARD'], to: 'DECLINED', declinedReason: 'these buyers already get it free from their software' })).toBe(true);

    const second = await runGoalDiscovery(goalId, { now: new Date('2026-11-29T13:00:00.000Z'), promising: 1, maxBranches: 4 }, { delivers: ['document'], transport });
    expect(second.promising.map((p) => p.signature)).not.toContain(one.signature);
    expect(discoveryRouteKey(one.signature)).toMatch(/^disc-[0-9a-f]{12}$/);
    const record = await discoveryRecord(goalId) as Record<string, any>;
    expect(record.rejections.byReason.OFFER_REFUTED).toBeGreaterThan(0);

    const goal = (await getWorkstream(goalId))!;
    const read = await routeContext(goal, (await readTarget(goal))!, [], { delivers: async () => ['document'], claims: async () => [] });
    expect(read!.ctx.refuted.some((r) => /broad discovery rejected it/.test(r.why) && /free from their software/.test(r.why))).toBe(true);
  });

  it('an open branch question reaches the route ask once, not again after an answer, and again when its count changes', async () => {
    await censusFacts();
    await recordIndustryTitles([{ naics: '111110', label: 'Soybean Farming' }]);
    const source = (await listSources()).find((one) => one.source_key === 'cbp-2023')!;
    const soy = (value: number): NewFact => ({
      subject_key: 'CBP|ESTABLISHMENTS|111110|US|ALL|2023', metric: 'ESTABLISHMENTS', value, unit: 'establishments', metric_class: 'VOLUME', epistemic: 'FACT', naics: '111110', naics_level: 6,
      industry_label: null, geo_code: 'US', geo_label: 'United States', size_class: 'ALL', period: '2023', basis: 'EST, as published', inputs: null, source_id: source.id, acquisition_id: null,
      source_title: source.title, source_url: source.url, quality: 'PRIMARY', observed_at: '2026-11-01T00:00:00.000Z', valid_until: '2027-11-01T00:00:00.000Z',
    });
    await writeFacts([soy(3000)]);
    const [hvacPrice] = await claims(['HVAC contractors pay $500 for an AI chat assistant setup.']);
    await opening({ title: 'AI chat assistant for HVAC contractors', payer: 'HVAC contractors', offer: 'AI chat assistant setup', channel: 'cold email outreach', priceClaim: hvacPrice!, price: '$500', time: '7 days after delivery' });
    const created = await createGoal({ projectId, objective: 'Collect 10000 dollars in customer payments within 30 days.', actorRef: 'test', userId: owner });
    const goalId = (created as { goal: { id: string } }).goal.id;
    const goal = (await getWorkstream(goalId))!;
    const ask = async () => (await routeContext(goal, (await readTarget(goal))!, [], { delivers: async () => ['document'], claims: async () => [] }))!.ctx;
    const pass = (at: string) => runGoalDiscovery(goalId, { now: new Date(at), promising: 0, maxBranches: 2 }, { delivers: ['document'], transport });

    // Soybean farms: counted, and no held offer reaches them — the ask is shown them, with the published count.
    await pass('2026-11-29T12:00:00.000Z');
    const first = await ask();
    expect(first.unexplored!.map((one) => one.naics)).toContain('111110');
    expect(routePrompt(first)).toMatch(/Soybean Farming \(NAICS 111110\): 3,000 employer establishments/);

    // An ask the models answered (with nothing for them) is recorded as having shown them; the next ask is not shown them again.
    await recordWorkstreamEvent({ workstreamId: goalId, kind: ROUTE_EVENT, summary: 'routes', detail: { outcome: 'PROPOSED', discoveryAsked: discoveryAskedDetail(first) }, actorRef: 'BRAIN' });
    await pass('2026-11-29T13:00:00.000Z');
    expect((await ask()).unexplored ?? []).toEqual([]);

    // A new vintage changes the population's count: its inputs changed, so it is asked again.
    await writeFacts([soy(3200)]);
    await pass('2026-11-29T14:00:00.000Z');
    expect((await ask()).unexplored!.find((one) => one.naics === '111110')!.establishments).toBe(3200);
  });
});

describe('novelty across discovery passes', () => {
  const discOpenings = async (goalId: string) => (await listOpportunities({ projectId })).filter((o) => o.externalRecordId?.startsWith(routeRecordId(goalId, 'disc-')));
  async function hvacGoal(): Promise<{ goalId: string; hvac: string }> {
    await censusFacts();
    const [hvacPrice] = await claims(['HVAC contractors pay $500 for an AI chat assistant setup.']);
    const hvac = await opening({ title: 'AI chat assistant for HVAC contractors', payer: 'HVAC contractors', offer: 'AI chat assistant setup', channel: 'cold email outreach', priceClaim: hvacPrice!, price: '$500', time: '7 days after delivery' });
    const created = await createGoal({ projectId, objective: 'Collect 10000 dollars in customer payments within 30 days.', actorRef: 'test', userId: owner });
    return { goalId: (created as { goal: { id: string } }).goal.id, hvac };
  }
  const pass = (goalId: string, at: string, promising = 3) => runGoalDiscovery(goalId, { now: new Date(at), promising, maxBranches: 4 }, { delivers: ['document'], transport });

  it('one filing per offer family per goal: a later pass reuses it, files no second opening, and records novelty exhausted', async () => {
    const { goalId } = await hvacGoal();
    const first = await pass(goalId, '2026-11-29T12:00:00.000Z');
    // HVAC and electricians are both fileable buyers; one offer family is filed once, not spread across them.
    expect(first.promising.filter((p) => p.openingId)).toHaveLength(1);
    expect(await discOpenings(goalId)).toHaveLength(1);
    const filedId = first.promising[0]!.openingId!;

    // The filed opening now feeds the branch alternatives (its supplier, its channel): variants of the same pairing appear, and reuse it.
    const second = await pass(goalId, '2026-11-29T13:00:00.000Z');
    expect(second.promising.map((p) => p.openingId)).toEqual([filedId]);
    expect(await discOpenings(goalId)).toHaveLength(1);
    expect(second.noveltyExhausted).toBe(true);
    expect(second.noveltySkipped[0]).toMatchObject({ why: expect.stringMatching(/already filed it for this goal/) });
    const record = await discoveryRecord(goalId) as Record<string, any>;
    expect(record.novelty.exhausted).toBe(true);
    expect((record.unresolvedQuestions as string[]).some((q) => /new to this goal/.test(q))).toBe(true);
  });

  it('an offer the plan already weighed or set aside is not filed as promising', async () => {
    const { goalId, hvac } = await hvacGoal();
    await recordWorkstreamEvent({
      workstreamId: goalId,
      kind: PLANNING_EVENTS.revision,
      summary: 'revision',
      actorRef: 'test',
      detail: { revision: { revisionId: 'rev_t', createdAt: new Date().toISOString(), strategy: { title: '', opportunityIds: [], why: '' }, chain: [], excluded: [{ opportunityId: hvac, why: 'the owner ruled chat assistants not qualifying' }] } },
    });
    const one = await pass(goalId, '2026-11-29T12:00:00.000Z');
    expect(one.promising).toEqual([]);
    expect(await discOpenings(goalId)).toHaveLength(0);
    expect(one.noveltyExhausted).toBe(true);
    expect(one.noveltySkipped.map((x) => x.why).join(' ')).toMatch(/set it aside in revision rev_t: the owner ruled chat assistants/);
  });
});

describe('the clock’s turn: every live goal, each on its own', () => {
  async function goal(objective: string, project = projectId): Promise<string> {
    const created = await createGoal({ projectId: project, objective, actorRef: 'test', userId: owner });
    return (created as { goal: { id: string } }).goal.id;
  }
  /** A second cash project: one money goal per ledger, so two live goals need two projects. */
  async function otherProject(): Promise<string> {
    const id = (await createProject({ name: 'Second ledger', slug: `od-two-${Math.random().toString(36).slice(2, 10)}` })).id;
    expect((await activate({ projectId: id, ownerUserId: owner, actorUserId: owner, objective: 'Maximize usable cash.' })).ok).toBe(true);
    return id;
  }

  it('a buyer description that says "constructor" is screened on the default path, not thrown out of the pass (production, 2026-12-05)', async () => {
    // "constructor" is a property of Object.prototype: the synonym table read the inherited function and iterated it.
    expect(contentWords('Residential constructor and remodeler firms')).toEqual(['residential', 'constructor', 'remodeler']);
    await censusFacts();
    const [price] = await claims(['HVAC contractors pay $500 for an AI chat assistant setup.']);
    await opening({ title: 'AI chat assistant for HVAC contractors', payer: 'HVAC contractors and residential constructor firms', offer: 'AI chat assistant setup', channel: 'cold email outreach', priceClaim: price!, price: '$500', time: '7 days after delivery' });
    const goalId = await goal('Collect 10000 dollars in customer payments within 30 days. No physical work by the owner.');
    // As the knowledge pass calls it: no injected deliverables, Brain's own execution frame.
    const [pass] = await discoverForLiveGoals({ transport }, new Date('2026-11-29T12:00:00.000Z'));
    expect(pass).toMatchObject({ goalId, outcome: 'SCREENED' });
    expect(pass!.offersHeld).toBe(1);
  });

  it('a goal that throws is recorded with its error class and stack, the next goal still runs, and the next pass starts behind it', async () => {
    await censusFacts();
    const ids = [await goal('Collect 10000 dollars in customer payments within 30 days.'), await goal('Collect 5000 dollars in customer payments within 30 days.', await otherProject())].sort();
    const [a, b] = [ids[0]!, ids[1]!];
    const ran: string[] = [];
    const discoverGoal: DiscoveryDeps['discoverGoal'] = async (goalId, options, deps) => {
      ran.push(goalId);
      if (goalId === a) throw new TypeError('function is not iterable');
      return runGoalDiscovery(goalId, { ...options, maxBranches: 2 }, deps);
    };
    const passAt = async (at: string, maxGoals = 2) => {
      ran.length = 0;
      return discoverForLiveGoals({ transport, discoverGoal }, new Date(at), maxGoals);
    };

    // One goal throwing loses nothing else: the next goal runs, and the throw is on the failing goal's record.
    const first = await passAt('2026-11-29T12:00:00.000Z');
    expect(ran).toEqual([a, b]);
    expect(first.map((p) => [p.goalId, p.outcome])).toEqual([[a, 'FAILED'], [b, 'SCREENED']]);
    expect(first[0]!.reason).toBe('TypeError: function is not iterable');
    const [failed] = await workstreamEventsOfKind(a, DISCOVERY_FAILED_EVENT, '1970-01-01T00:00:00.000Z', 5);
    expect(failed!.detail).toMatchObject({ errorClass: 'TypeError', message: 'function is not iterable', stack: expect.stringContaining('TypeError: function is not iterable') });
    // The research record counts passes that screened; a failure is not one.
    expect(((await discoveryRecord(a)) as Record<string, unknown>).passes).toBe(0);
    // Within the clock neither is due again: a failure is an attempt, not a retry every quarter hour.
    expect(await passAt('2026-11-29T13:00:00.000Z')).toEqual([]);

    // Fair rotation, one goal a pass: the failing goal is not picked first every time.
    await passAt('2026-11-29T19:00:00.000Z', 1);
    expect(ran).toEqual([a]);
    await passAt('2026-11-29T19:15:00.000Z', 1);
    expect(ran).toEqual([b]);
    await passAt('2026-11-30T01:10:00.000Z', 1);
    expect(ran).toEqual([a]);
    await passAt('2026-11-30T01:25:00.000Z', 1);
    expect(ran).toEqual([b]);
  });
});

