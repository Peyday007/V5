import { contractDigest, type GoalContract, type PlanRevisionInput } from '../../server/domain/sessionPlanning.ts';
import type { RevisionModel } from '../../server/services/planning/revisionForecast.ts';
import { measuredRateInput } from '../../server/services/goals/portfolio.ts';
import { reconstruct } from '../../server/services/quant/reconstruct.ts';
import type { ModelInput, ModelledOpportunity } from '../../server/services/cash/goalScenario.ts';

export const fixed = (value: number): ModelInput => ({ value, low: value, high: value, provenance: 'EVIDENCE', source: { kind: 'URL', ref: 'https://fixture.example/quote' }, note: 'controlled source: dental practices purchase bookkeeping cleanup' });
export function fixture() {
  const r: PlanRevisionInput = {
    goalId: 'g', contractDigest: '', parentRevisionId: null, stance: 'EXECUTABLE', strategy: { title: 'fixed service', opportunityIds: ['o'], why: 'supported fixture' }, alternatives: [],
    steps: [
      { id: 'reach', kind: 'REACH', label: 'contact', performer: 'BRAIN', day: 1, costCents: 10_000, dependsOn: null, evidence: [] },
      { id: 'collect', kind: 'COLLECT', label: 'collect', performer: 'BRAIN', day: 10, costCents: 30_000, dependsOn: 'reach', evidence: [] },
      { id: 'deliver', kind: 'DELIVER', label: 'deliver', performer: 'PROVIDER', day: 20, costCents: 20_000, dependsOn: 'collect', evidence: [] },
    ],
    cash: [
      { day: 1, kind: 'SPEND', amountCents: 10_000, label: 'contact setup', stepId: 'reach' },
      { day: 10, kind: 'RECEIPT', amountCents: 1_000_000, settlesDay: 15, label: 'ten orders', stepId: 'collect' },
      { day: 15, kind: 'FEE', amountCents: 30_000, label: 'fees', stepId: 'collect' },
      { day: 20, kind: 'SPEND', amountCents: 20_000, label: 'delivery', stepId: 'deliver' },
    ],
    proofDay: 15, quantities: [], sources: [], validation: null, noPlan: null, reach: null, answers: [], chain: [{ opportunityId: 'o', missing: [] }],
    execution: { legs: [{ opportunityId: 'o', stepIds: ['reach', 'collect', 'deliver'], startDay: 1, lastContactDay: 10, contactsPerDay: 200, maxOrders: 10, priceCents: 100_000, targetCents: 1_000_000, deliveryDay: 20, settlesDay: 15 }] },
  };
  const contract: GoalContract = { goalId: 'g', words: 'fixture goal', source: { kind: 'GOAL_RECORD', ref: 'g', at: '2026-11-29' }, terms: { targetCents: 1_000_000, currency: 'USD', metric: 'COLLECTED_CASH', windowDays: 30, totalSpendCapCents: 100_000, preProofSpendCapCents: 50_000, exposureCapCents: 100_000, proofCondition: 'first collected payment', ownerHoursPerWeek: 0, ownerPhysicalWork: 'FORBIDDEN', exclusions: [], evidenceExclusions: [] }, explanations: {}, version: 1, digest: '' };
  contract.digest = contractDigest(contract); r.contractDigest = contract.digest;
  const operational = reconstruct({ nodes: [{ key: 'op', label: 'completed orders', unit: 'share', kind: 'RATE', min: 0, max: 1, context: { opportunity: 'o' }, material: [], observations: [{ id: 'record', context: { opportunity: 'o' }, lineage: ['complete-order-record'], source: { kind: 'URL', ref: 'https://fixture.example/orders' }, value: { kind: 'COUNT', successes: 999_999, trials: 1_000_000 } }] }] }, 'op').estimates['op']!;
  const one = { opportunity: { id: 'o', title: 'Bookkeeping cleanup for dental practices', payer: 'Independent dental practices', reachableChannel: 'email to practice managers', offerScope: 'Year-end bookkeeping cleanup', fulfillmentOwner: 'A quoted bookkeeping contractor', requiredCapabilities: [], buyingSignal: 'practice managers buy bookkeeping cleanup', signalObservedAt: '2026-11-20', paymentTerms: 'prepaid', deliveryMethod: 'remote software delivery' }, index: 1, tier: 'QUALIFIED', agreed: false, agreedDeals: 0, competitiveAward: false, repeatable: true, columns: { payer: 'EVIDENCE', reachableChannel: 'EVIDENCE', offerScope: 'EVIDENCE', fulfillmentOwner: 'EVIDENCE', buyingSignal: 'EVIDENCE' }, fulfilledBy: { value: 'A quoted bookkeeping contractor', provenance: 'EVIDENCE', source: { kind: 'URL', ref: 'https://fixture.example/quote' } }, price: fixed(1000), capital: fixed(0), hours: fixed(0), daysToCash: fixed(2), directCost: fixed(20), volume: fixed(10_000), prospects: 10_000, respond: measuredRateInput({ trials: 100_000, low: 10_000, high: 10_000 }), close: measuredRateInput({ trials: 100_000, low: 50_000, high: 50_000 }), agreedValue: 0 } as unknown as ModelledOpportunity;
  const model: RevisionModel = { contactsPerDay: 200, gaps: [], permissionsMissing: [], identity: 'fixture-evidence', legs: [{ model: one, capacity: { orders: 10, withinDays: 5, ownerHoursPerOrder: 0, recurringCostAfterWindowCents: 0, recurringPayer: 'NONE' }, fees: { basisPoints: 290, fixedCents: 30 }, fixedCosts: { costCents: 10_000, maxContacts: 2000, windowDays: 30 }, executionSuccess: operational, sources: ['source-fixture'] }] };
  return { r, contract, model };
}
