import type { ModelledOpportunity } from '../cash/goalScenario.ts';
import { offeringSurvivorFirst, offeringTwins } from '../cash/offeringIdentity.ts';

/**
 * What a leg needs before any combination may count it (glass balls M3, 2026-12-05): a way to reach its buyer, a
 * price, somebody named to do the work (or a Brain capability), a source that fits the offer, and a margin — each
 * deal paying more than it costs. The 21:30 evaluation of production 5cbd678 found the pathways' leading combination,
 * the quant engine's demand set and "best", and the held plan admitting legs with no channel (cop_95f4, cop_6814), no
 * price (cop_1fb4), a source its own evidence says does not fit (cop_4648), a direct cost above its price (cop_6f9d:
 * 200 against 149), or none of the three (cop_bd15): #1654's gate judged only the plan's held combination, after
 * every one of those had been built from all the openings. This is the one rule every combination reads: the pathway
 * portfolio (`combine`), the quant engine (`evaluateGoalPortfolio`, which refuses a leg it does not admit from every
 * combination and strategy), and the plan's fallbacks (`judgeAcceptance`).
 */
export const ADMISSION_LINKS = ['CHANNEL', 'PRICE', 'FULFILLER', 'SOURCE_FIT', 'MARGIN'] as const;
export type AdmissionLink = (typeof ADMISSION_LINKS)[number];
export const ADMISSION_LABEL: Record<AdmissionLink, string> = {
  CHANNEL: 'no way to reach the buyer',
  PRICE: 'no price',
  FULFILLER: 'nobody named to fulfil it',
  SOURCE_FIT: 'its own evidence says the source does not fit this offer',
  MARGIN: 'each deal costs at least what it pays',
};

export interface LegAdmission {
  admitted: boolean;
  /** The links it lacks, in `ADMISSION_LINKS` order; empty when admitted. */
  lacks: AdmissionLink[];
}

/**
 * What a leg lacks as it is held now: its admission — read by the goal compose (`composeGoalModel`) with Brain's
 * capabilities, and every opening a goal's plan, its strategies and its reconstruction evaluate passes through it —
 * less a link a reconstructed strategy supplied: a channel of its own (`channel`: paid inbound, a partner) or a
 * re-costed fulfilment route (`fulfilment`). An opening that never passed through the compose (a unit fixture)
 * carries no admission and lacks nothing here: without Brain's capabilities nobody can say a leg Brain delivers has
 * no fulfiller. Pure.
 */
export function admissionLacks(one: ModelledOpportunity & { channel?: unknown; fulfilment?: unknown }): AdmissionLink[] {
  if (!one.admission) return [];
  return one.admission.lacks.filter((link) => !(link === 'CHANNEL' && one.channel) && !(link === 'FULFILLER' && one.fulfilment));
}

/** The sentence a leg refused for its links reads. */
/** How every admission refusal begins, so a reader of the engine's demand rows can tell it from the engine's own refusals. */
export const ADMISSION_REFUSAL = 'not admitted to any combination: ';

export function admissionSentence(lacks: readonly AdmissionLink[]): string {
  return `${ADMISSION_REFUSAL}${lacks.map((l) => ADMISSION_LABEL[l]).join('; ')}`;
}

/**
 * The openings a plan's combinations count once (glass balls M2): records of one offering (`offeringTwins`,
 * `sameOffering`) the goal compose could not fold — a record somebody took past its card, a person's word, a dive
 * running — each mapped to the record that carries the offering. The best-evidenced carries it: an admitted leg
 * first, then the most links established on evidence, then the record the discovery tick would keep. A deliberate
 * clone of a market (a strategy's second channel, `marketKey`) and a record with money agreed are never twins. The
 * quant engine and the pathway portfolio both read this, over the same openings. Pure.
 */
export function buyerGroupTwins(openings: readonly (ModelledOpportunity & { marketKey?: string })[]): Map<string, string> {
  const evidenced = (one: ModelledOpportunity) =>
    [one.price, one.directCost, one.volume, one.close, one.respond, one.daysToCash].filter((m) => m.provenance === 'EVIDENCE' || m.provenance === 'HISTORICAL').length +
    Object.values(one.columns ?? {}).filter((p) => p === 'EVIDENCE' || p === 'HISTORICAL').length;
  const lacking = new Map(openings.map((one) => [one.opportunity.id, admissionLacks(one).length]));
  return offeringTwins(
    openings,
    (one) => (one.estimated ? null : one.opportunity),
    (a, b) => Number(lacking.get(a.opportunity.id)! > 0) - Number(lacking.get(b.opportunity.id)! > 0) || evidenced(b) - evidenced(a) || offeringSurvivorFirst(a.opportunity, b.opportunity),
    (one) => !!one.marketKey || one.agreedDeals > 0,
  );
}

