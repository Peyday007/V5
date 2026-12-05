/**
 * The Cash Engine Card: what a person needs before deciding, and where each
 * answer came from.
 *
 * ---------------------------------------------------------------------------
 * What was missing
 * ---------------------------------------------------------------------------
 *
 * `evidenceCard` answers twelve questions about an opening and is a pure
 * function of the opportunity row, which is what makes "is this ready to test"
 * decidable. It is not a decision brief. A person deciding whether to spend a
 * week on something needs the rest: how many hours, what it costs, what capital
 * it needs before money arrives, whether selling or calling is involved, what
 * the first steps are, what the bottleneck is, what would disqualify it, how it
 * scales, how confident any of this is, and what is still unknown.
 *
 * The production audit measured the gap precisely. Four filed reports answered
 * *who is asking* and *what they published*, and answered none of the fourteen
 * commercial questions — not badly, but not at all, because nothing ever asked
 * them.
 *
 * ---------------------------------------------------------------------------
 * Fact, estimate, assumption, unknown
 * ---------------------------------------------------------------------------
 *
 * Every field says which of those it is, and the distinction is a column rather
 * than a tone of voice:
 *
 *   FACT        a gated research claim. It resolves to a URL, a publisher and a
 *               date, exactly as a report's sentence does.
 *   ESTIMATE    Brain's own reading, carrying its basis, its assumptions and
 *               what would change it. Never shown the way a fact is shown.
 *   DECISION    a person's answer. Nothing automatic replaces one.
 *   UNKNOWN     nobody has answered it. It stays unknown: a blank is never a
 *               zero and is never an estimate, which is invariant 39 at the one
 *               place where being wrong costs somebody money.
 *
 * It composes rather than duplicates. The twelve original fields keep their
 * readiness meaning untouched — `readyToTest` is not consulted here and nothing
 * here can change it — and the new fields are read from `cash_card_facts`,
 * which already carried exactly the four-way distinction this needs. Where one
 * of the twelve has no column value, a recorded fact answers it instead: the
 * column still wins, but an answer Brain holds must not be displayed as an
 * unknown.
 */
import {
  evidenceCard,
  fieldOwner,
  type CardFieldKey,
  type EvidenceCard,
  type FieldOwner,
} from './card.ts';
import type { CashCardFact, CashOpportunity } from '../../domain/types.ts';
import { nowIso } from '../../repos/util.ts';
import { closedBy } from './closing.ts';
import { isOneTimeCost, perDealCostFigures, readMoneyFigures } from './figures.ts';
import { entryEvidence, readinessStage, type OpeningReadiness } from '../../domain/openingReadiness.ts';

/**
 * The questions a decision actually turns on, beyond the twelve on the card.
 *
 * Each one is a `cash_card_facts.field`, which is how it carries its own
 * provenance. The order is the order a person reads them in: what it is worth,
 * what it costs, what it takes, what could stop it, and what Brain makes of it.
 */
export const ENGINE_FIELDS = [
  /*
   * The capture thesis, first, because everything below it is only worth
   * asking once there is one. It is the single question that separates market
   * evidence from a piece of work — see `tier.ts` — and Brain proposes it from
   * what is already on the card rather than researching it, because "how would
   * *we* be paid" is a reading of a payer, an offer and a route rather than
   * something anybody publishes.
   */
  'captureMechanism',
  'revenueRange',
  'directCosts',
  'requiredCapital',
  'timeToFirstCash',
  /*
   * How many deals the market can take: reachable buyers and how often each
   * buys. What a repeatable play is worth turns on it, and a plan may never
   * assume it (`volume.ts`).
   */
  'buyerVolume',
  /*
   * How buyers of this kind answer being asked: the published share who reply
   * with interest and the share of those who buy. The quant engine's demand
   * estimate reads it (`quant/knowledge.ts`), so a plan can estimate sales
   * before Brain has made any of its own (owner, 2026-11-03).
   */
  'conversionRates',
  'hours',
  'laborNeeds',
  /*
   * The five the production audit found were never asked at all.
   *
   * Four are facts about the world and are lanes on the validation profile.
   * The fifth, the fulfilment model, is a reading of the other four and is
   * proposed rather than researched.
   */
  'fulfilmentModel',
  'phoneDependency',
  'eligibility',
  'acquisitionAccess',
  'exitEvidence',
  'firstSteps',
  'bottleneck',
  'disqualifiers',
  'scalingLever',
  'confidence',
  'recommendation',
] as const;
export type EngineFieldKey = (typeof ENGINE_FIELDS)[number];

/**
 * The engine fields a single narrow research question may answer.
 *
 * Every one is a fact about the world (`fieldOwner` reads `BRAIN_RESEARCH`).
 * `disqualifiers` is deliberately absent: a deep dive classifies what it finds
 * as ruling the opening out or not, and a need's first citable sentence put on
 * that field would read a disqualifier as a cleared question.
 */
export const NEED_RESEARCHABLE_ENGINE_FIELDS: readonly EngineFieldKey[] = Object.freeze([
  'revenueRange',
  'directCosts',
  'requiredCapital',
  'timeToFirstCash',
  'buyerVolume',
  'conversionRates',
  'hours',
  'laborNeeds',
  'phoneDependency',
  'eligibility',
  'acquisitionAccess',
  'exitEvidence',
]);

export type CardEntryKind = 'FACT' | 'ESTIMATE' | 'DECISION' | 'UNKNOWN';

export interface EngineCardEntry {
  key: CardFieldKey | EngineFieldKey;
  label: string;
  /** The answer, or null when nobody has answered it. */
  value: string | null;
  kind: CardEntryKind;
  /** What would answer it. A property of the question, not of today's blank. */
  task: string;
  /**
   * Whose question this is, from the one place that already decides it.
   *
   * Carried on the entry because the screen could not tell otherwise, and a
   * screen that cannot tell renders a person-answer box under every blank —
   * which is exactly what it did: a text input and a **Confirm** under the
   * payer, the price, the delivery method and the economics, every one of them
   * a fact about the world that §33's own `owner` correction had already
   * assigned to Brain. Deriving it here rather than in the client keeps
   * `fieldOwner` the single decision; a second copy in TypeScript would be the
   * two-readers-disagreeing defect at a new boundary.
   */
  owner: FieldOwner;
  /** EVIDENCE only: the gated claim this resolves to. */
  claimId: string | null;
  /** ESTIMATE only, and all three are required of one. */
  basis: string | null;
  assumptions: string | null;
  uncertainty: string | null;
}

export interface EngineCard {
  opportunityId: string;
  entries: EngineCardEntry[];
  /** Everything still unanswered, in the order it is asked. */
  unknowns: (CardFieldKey | EngineFieldKey)[];
  /**
   * Whether the deep dive has run, and what it concluded.
   *
   * Null means it has not started, which is what every opening is born as.
   */
  validationState: CashOpportunity['validationState'];
  /**
   * Brain's own recommendation, when it has formed one. Never a fact.
   */
  recommendation: EngineCardEntry | null;
  /**
   * A published fact that rules this opening out, where the deep dive found one.
   *
   * Not a card field and not an answer: the `disqualifiers` field is answered
   * either way — by a documented absence or by a disqualifier found — and only
   * the second stops the opening. Which one it is was declared by the worker
   * that read the source, as the claim's type (`NEGATIVE_EXISTENCE` for an
   * absence), so this is read from a row rather than from the sentence.
   * Optional so a card built before it existed still type-checks; absent means
   * nothing has been found.
   */
  disqualifiedBy?: {
    value: string;
    claimId: string | null;
    declared: boolean;
    /**
     * Set when what rules it out is the opening's own recorded closing date
     * having passed, rather than a fact a deep dive found. Read from
     * `expiresAt` against the calendar, never from prose.
     */
    closed?: boolean;
  } | null;
}

/**
 * The card-fact field a disqualifier the worker *declared* is recorded under:
 * a claim filed in the dive's `ruled_out` lane.
 */
export const DISQUALIFIED_FIELD = 'disqualifiedBy';

/**
 * The field for a possible disqualifier a dive recorded without classifying it.
 *
 * A dive compiled before `ruled_out` existed had one `disqualifier` lane for
 * an absence, a disqualifier and a mere risk alike. An absence is typed
 * NEGATIVE_EXISTENCE and is read as one; anything else there is a statement
 * nobody classified, and an unknown may never be the favourable reading — so
 * it blocks qualification, and says that it is unclassified rather than
 * claiming the opening is ruled out.
 */
export const UNCLASSIFIED_DISQUALIFIER_FIELD = 'possibleDisqualifier';

/**
 * The field recording that a dive offered `ruled_out` and documented that
 * nothing rules the opening out. Only this clears an unclassified possible
 * disqualifier: silence from a later dive is not an answer.
 */
export const RULED_OUT_CLEARED_FIELD = 'ruledOutCleared';

const LABELS: Record<EngineFieldKey, { label: string; task: string }> = {
  revenueRange: {
    label: 'Realistic revenue or price range',
    task:
      'Find what comparable work is published at — a figure or a range, each with its source ' +
      'and date. A price is read from a source and never produced.',
  },
  directCosts: {
    label: 'Direct costs',
    task:
      'Find published prices for what delivering this needs: tools, data, subcontracted ' +
      'labour, platform fees. A cost nobody publishes is unknown, not zero.',
  },
  captureMechanism: {
    label: 'How we would be paid',
    task:
      'Name who would pay us, what we would supply them, and through what route — from the ' +
      'payer, the offer and the access already on this card. A published price somebody else ' +
      'charges is not an answer to this, and neither is an asking price, an appraisal or a ' +
      'marketplace that exists.',
  },
  requiredCapital: {
    label: 'Required capital',
    task: 'State the maximum cash out before any of it comes back.',
  },
  fulfilmentModel: {
    label: 'How the work actually gets done',
    task:
      'Say which of these it is — done by AI, done by software, delegated, subcontracted or ' +
      'manual — what human work is left after that, and who performs it. Judged from the ' +
      'published delivery requirements and hours rather than from how the work sounds.',
  },
  phoneDependency: {
    label: 'Whether calling is required',
    task:
      'Say whether the published route to the buyer requires a phone call, and if it does, ' +
      'what the offshore-calling or non-phone alternative would be. Nobody here is going to ' +
      'make the calls, so a phone-dependent model with no route is a disqualifier rather than ' +
      'a detail.',
  },
  eligibility: {
    label: 'Eligibility and permission',
    task:
      'Find what published rule decides whether a supplier like this one may take it at all — ' +
      'a licence, a registration, a platform term, a procurement qualification, a residency or ' +
      'insurance condition. A documented absence of one is a real finding.',
  },
  acquisitionAccess: {
    label: 'How we would acquire it',
    task:
      'Find what is published about obtaining the thing itself now: from whom, at what price, ' +
      'on what terms, and what registration, membership or licence standing in the way. A ' +
      'spread nobody can buy into is a fact about a market rather than an opening.',
  },
  exitEvidence: {
    label: 'Evidence it actually sells',
    task:
      'Find published evidence of completed sales at the higher figure — sold prices, ' +
      'sell-through, settled auctions — and what is left after the platform fees. An asking ' +
      'price, a listing and an appraisal are none of those.',
  },
  timeToFirstCash: {
    label: 'Time to first cash',
    task:
      'Find the published payment terms, payout schedule or decision date, and say when money ' +
      'would actually be usable rather than when the work is done.',
  },
  buyerVolume: {
    label: 'Buyers and how often they buy',
    task:
      'Count how many buyers of exactly this kind exist and can be reached through a published ' +
      'channel — a directory, register or list, with its number — and say how often one buyer ' +
      'buys it (weekly, monthly, yearly, or once). State both as numbers with their sources; ' +
      '"many" or "thousands" is not a count.',
  },
  conversionRates: {
    label: 'Reply and close rates',
    task:
      'Find published rates for selling this kind of offer to buyers of exactly this kind through ' +
      'a channel run online (cold email, LinkedIn, a directory or marketplace listing): the share of ' +
      'prospects contacted who reply with interest, and the share of those who buy. State each as a ' +
      'percentage with its source, its date and the population it was measured on; a benchmark for ' +
      'a different population is still useful when it says which.',
  },
  hours: {
    label: 'Expected human hours',
    task:
      'Find what comparable work is published as taking, across more than one example. One ' +
      'listing’s estimate is that listing’s estimate.',
  },
  laborNeeds: {
    label: 'Selling, calling, fulfilment or offshore help',
    task:
      'Say which of those this actually requires, from what the request and the platform ' +
      'publish rather than from how the work sounds.',
  },
  firstSteps: {
    label: 'Exact first steps',
    task: 'The specific things somebody would do first, in order, each one doable this week.',
  },
  bottleneck: {
    label: 'Bottleneck',
    task: 'The one thing that decides whether this happens at all.',
  },
  disqualifiers: {
    label: 'Disqualifiers',
    task:
      'Any published fact that would rule this out outright — closed, awarded, restricted, or ' +
      'requiring something nobody here has. A documented absence of one is a real finding.',
  },
  scalingLever: {
    label: 'Scaling lever',
    task:
      'If this works once, what would make the second one cheaper or faster — and would the ' +
      'same machinery serve a different customer, or is each one a job done by hand?',
  },
  confidence: {
    label: 'Confidence',
    task: 'How much of this rests on evidence, and how much on reading between the lines.',
  },
  recommendation: {
    label: 'Recommendation',
    task: 'Do this, or do not, and why — with what would change the answer.',
  },
};

/** A stored answer, or null when it is blank — a blank is never an answer. */
function text(value: string | null | undefined): string | null {
  const trimmed = (value ?? '').trim();
  return trimmed.length > 0 ? trimmed : null;
}

function kindOf(fact: CashCardFact | undefined, value: string | null): CardEntryKind {
  if (value === null) return 'UNKNOWN';
  if (!fact) return 'FACT';
  if (fact.kind === 'EVIDENCE') return 'FACT';
  if (fact.kind === 'RECOMMENDATION') return 'ESTIMATE';
  return 'DECISION';
}

/**
 * The whole card for one opening.
 *
 * `facts` is every `cash_card_facts` row for this opportunity, passed in rather
 * than read here so the caller can fetch a project's worth in one query — the
 * card is composed for every piece on the page.
 *
 * Deterministic and total over its inputs: the same opportunity, the same
 * facts and the same instant produce the same card. `now` is the one clock
 * read, and only for whether a recorded closing date has passed; it defaults
 * to the present. Nothing here writes, and nothing here invents a
 * value — a field with no column value and no fact is `UNKNOWN`, which is the
 * answer rather than the absence of one.
 */
export function cashEngineCard(input: {
  opportunity: CashOpportunity;
  facts: CashCardFact[];
  now?: string;
}): EngineCard {
  const byField = new Map(input.facts.map((fact) => [fact.field, fact]));
  const base: EvidenceCard = evidenceCard(input.opportunity);

  const entries: EngineCardEntry[] = base.fields.map((field) => {
    const fact = byField.get(field.key);
    /*
     * The column first, and a recorded answer where the column is blank.
     *
     * `evidenceCard` reads the opportunity row, which is what makes readiness
     * decidable, and that stays exactly as it is — the column wins wherever it
     * has a value and nothing here writes one. But a `cash_card_facts` row is
     * an answer too: `applyValidationAnswers` fills `payer` from a gated claim
     * without touching the column, so reading the column alone reported a
     * question as unanswered while its evidence sat beside it with a claim id
     * on it. An answer nothing displays is the same defect as a mechanism
     * nothing calls, and here it reads as *we do not know* about something
     * Brain does know.
     */
    const value = field.value ?? text(fact?.value);
    return {
      key: field.key,
      label: field.label,
      value,
      kind: kindOf(fact, value),
      task: field.task,
      owner: fieldOwner(field.key),
      claimId: fact?.claimId ?? null,
      basis: fact?.basis ?? null,
      assumptions: fact?.assumptions ?? null,
      uncertainty: fact?.uncertainty ?? null,
    };
  });

  for (const key of ENGINE_FIELDS) {
    const fact = byField.get(key);
    const value = text(fact?.value);
    entries.push({
      key,
      label: LABELS[key].label,
      value,
      kind: kindOf(fact, value),
      task: LABELS[key].task,
      owner: fieldOwner(key),
      claimId: fact?.claimId ?? null,
      basis: fact?.basis ?? null,
      assumptions: fact?.assumptions ?? null,
      uncertainty: fact?.uncertainty ?? null,
    });
  }

  return {
    opportunityId: input.opportunity.id,
    entries,
    unknowns: entries.filter((entry) => entry.value === null).map((entry) => entry.key),
    validationState: input.opportunity.validationState,
    recommendation: entries.find((entry) => entry.key === 'recommendation' && entry.value) ?? null,
    disqualifiedBy: (() => {
      /*
       * A recorded closing date that has passed rules it out before anything a
       * dive found: an opening nobody may apply to cannot be worth testing,
       * whatever else is answered. Declared, because the date is a typed
       * column the worker set from the source (or a person entered), not a
       * reading of the claim's sentence.
       */
      const expiresAt = input.opportunity.expiresAt;
      const found = byField.get(DISQUALIFIED_FIELD);
      // A disqualifier a dive declared says more than the date, so it wins.
      if (!(found && text(found.value)) && expiresAt && closedBy(expiresAt, input.now ?? nowIso())) {
        return {
          value: `Its published closing date, ${expiresAt}, has passed.`,
          claimId: input.opportunity.sourceClaimId ?? null,
          declared: true,
          closed: true,
        };
      }
      const declared = byField.get(DISQUALIFIED_FIELD);
      if (declared && text(declared.value)) {
        return { value: text(declared.value)!, claimId: declared.claimId ?? null, declared: true };
      }
      const possible = byField.get(UNCLASSIFIED_DISQUALIFIER_FIELD);
      if (possible && text(possible.value) && !text(byField.get(RULED_OUT_CLEARED_FIELD)?.value)) {
        return { value: text(possible.value)!, claimId: possible.claimId ?? null, declared: false };
      }
      return null;
    })(),
  };
}

/**
 * Derived economics, with its inputs named and its arithmetic shown.
 *
 * Refuses rather than estimates, in both directions that matter. A margin needs
 * a price *and* a bounded cost, and with either missing it is withheld naming
 * which — a margin against an unknown cost fails in the direction that makes a
 * piece look worth doing, which is the error nobody notices because it looks
 * like ambition. And every input is named by the claim it came from, so a
 * reader can check the number rather than believe it.
 */
export interface DerivedFigure {
  key: string;
  label: string;
  /** The formula, in words, so the arithmetic is visible rather than asserted. */
  formula: string;
  /** The card fields it was computed from, and their claims where they have one. */
  inputs: { field: string; value: string; claimId: string | null }[];
  value: string | null;
  /** Why it is null, when it is. Never an estimate standing in for a refusal. */
  withheld: string | null;
}

export function derivedEconomics(card: EngineCard): DerivedFigure[] {
  const entry = (key: string): EngineCardEntry | undefined =>
    card.entries.find((one) => one.key === key);

  const revenue = entry('revenueRange');
  const costs = entry('directCosts');
  const hours = entry('hours');

  const out: DerivedFigure[] = [];

  const marginInputs = [revenue, costs].filter(
    (one): one is EngineCardEntry => Boolean(one && one.value),
  );
  out.push({
    key: 'margin',
    label: 'Expected margin',
    formula: 'the published price or range, less the published direct costs',
    inputs: marginInputs.map((one) => ({
      field: one.key,
      value: one.value!,
      claimId: one.claimId,
    })),
    value:
      revenue?.value && costs?.value
        ? `${revenue.value} less ${costs.value}`
        : null,
    withheld:
      revenue?.value && costs?.value
        ? null
        : !revenue?.value && !costs?.value
          ? 'Neither a price nor a cost is known, so there is nothing to take one from the other.'
          : revenue?.value
            ? 'The direct costs are unknown. A margin against an unknown cost reads as better ' +
              'than it is, so none is given.'
            : 'No published price is known, so there is nothing to take the costs from.',
  });

  /*
   * Hours are reported beside the margin and never multiplied by a rate.
   *
   * Inventing the rate is the same defect one step along: it would turn a
   * figure nobody set into a cost that looks measured.
   */
  if (hours?.value) {
    out.push({
      key: 'effort',
      label: 'Effort',
      formula: 'the published hours, reported as hours rather than priced at a rate nobody set',
      inputs: [{ field: hours.key, value: hours.value, claimId: hours.claimId }],
      value: hours.value,
      withheld: null,
    });
  }

  return out;
}

/**
 * Why one deal of this opening loses money on established figures, or null (independent evaluation, 2026-12-05).
 *
 * The planner refuses an opening whose established direct cost is at or above its established price ("each deal loses
 * money", `portfolio.ts`), but readiness read only payer, offer, fulfilment and payment, so the same opening was
 * handed to planning SUPPORTED. This reads the card the way the planner reads it: the price is the card's price (a
 * column or a price fact), else the top of an established revenue range; the cost is the highest per-deal figure of
 * an established direct-costs entry (`perDealCostFigures`, the planner's own reading; a one-time cost is not a
 * per-deal cost). Both must be established — a fact, evidence or a person's decision — and stated in the opening's
 * currency; an estimate, an unknown or an unreadable figure is no reason (invariant 39). Pure.
 */
export function unitLoss(entries: ReadonlyArray<{ key: string; kind: string | null; value: string | null }>, currency: string | null | undefined): string | null {
  if (!currency) return null;
  const established = (key: string) => {
    const e = entries.find((one) => one.key === key);
    return e && e.value !== null && String(e.value).trim() !== '' && entryEvidence(e.kind, true) === 'ESTABLISHED' ? String(e.value) : null;
  };
  const top = (xs: number[]) => (xs.length ? Math.max(...xs) : null);
  const ownPrice = established('price');
  const range = established('revenueRange');
  const price =
    (ownPrice !== null ? top(readMoneyFigures(ownPrice, currency).filter((one) => !one.perUnit || one.perPeriod).map((one) => one.cents / 100)) : null) ??
    (range !== null ? top(readMoneyFigures(range, currency).filter((one) => !one.perUnit || one.perPeriod).map((one) => one.cents / 100)) : null);
  const costText = established('directCosts');
  const cost = costText !== null && !isOneTimeCost(costText) ? top(perDealCostFigures(costText, currency).map((one) => one.cents / 100)) : null;
  if (price === null || cost === null || !(price > 0) || cost < price) return null;
  return `each deal loses money: a direct cost of ${Math.round(cost)} against a price of ${Math.round(price)}`;
}

/** An opening's readiness read off its engine card: `readinessStage` over the entries, with its unit economics. */
export function engineCardReadiness(card: { entries: ReadonlyArray<{ key: string; kind: string | null; value: string | null }> }, currency: string | null | undefined): OpeningReadiness {
  return readinessStage(card.entries, { losesMoney: unitLoss(card.entries, currency) });
}
