/**
 * A constructed arrangement as an executable step list (§93, §95 C-8). Pure.
 *
 * Production, 2026-11-18 (goal wst_7b4fcbb5f2384f31b6c3): the plan's leading
 * candidate was a constructed arrangement — a buyer population, a supplier, a
 * transaction design and a revenue model — and the plan's `steps` held one
 * line, "Discover, construct and research openings…", with no execution. When
 * no reconstruction is adopted and nothing is for sale, `planSteps` had only
 * the goal's generic next step to sequence, so the arrangement's known
 * structure never reached the plan as work.
 *
 * This reads that structure, and only that structure, into steps: who to reach
 * and how, what supply to line up and from whom, the offer and price, how cash
 * settles and when, ordering and delivery, and a repeat where the design
 * repeats. Each part the arrangement has not established (`unknownParts`) is a
 * RESEARCH step carrying its own question, and conversion — which only a sale
 * measures — makes the offer a VALIDATE step. Nothing here is a fact the
 * arrangement does not hold: an unknown stays a question, never a number.
 *
 * Production, 2026-11-19 (release cb6d27b5, the same goal): every execution
 * step carried no day and every cost was 0, so nothing could be scheduled or
 * checked against the goal's limits although the plan was scored on a model
 * holding days to usable cash, direct cost and money tied up. Each step's day
 * and cost are now read from those same model values (`ctx.modelled`, read
 * through `fieldFromInput` exactly as the plan's candidate is), with `when`
 * saying what the day rests on; where the model holds no value the day stays
 * null and `when` names the step or measurement that establishes it. Research
 * answers in `RESEARCH_TURNAROUND_DAYS`, the turnaround the plan's research
 * decisions are made with.
 */
import { namesOneOrganisation } from '../../domain/industry.ts';
import { licensedActIn } from '../../domain/operatingModel.ts';
import type { ConstructedArrangement } from '../cash/construct.ts';
import { PART_ASK, provedDeliverable } from '../cash/construct.ts';
import { fulfillerIsOwner, type ModelInput, type ModelledOpportunity } from '../cash/goalScenario.ts';
import { namesOnlyATool } from '../cash/sourceFit.ts';
import { DELIVERABLE_CAPABILITIES } from '../cash/capabilities.ts';
import type { TransactionPathway } from './pathways.ts';
import type { DemandEstimate } from './portfolio.ts';
import { designFacts, STRUCTURES } from '../cash/properties.ts';
import { fieldFromInput, type ModelField } from './planSet.ts';
import { RESEARCH_TURNAROUND_DAYS, type PlanStep } from './plan.ts';
import type { ArrangementStage, StepCostSource, UnscheduledReason } from '../../domain/planIntegrity.ts';
import { stepExecutor, type CapabilityInventory, type OperationRequest } from './stepExecutor.ts';

/** Which part of the transaction an unknown part belongs to: the research step that asks it. */
type Link = 'BUYERS' | 'PRICE' | 'SUPPLY' | 'SETTLEMENT' | 'COST' | 'REPEAT';

const LINK_OF_PART: Record<string, Link> = {
  buyers: 'BUYERS',
  need_rate: 'BUYERS',
  min_participants: 'BUYERS',
  value: 'PRICE',
  fee: 'PRICE',
  commission: 'SUPPLY',
  supply_cost: 'SUPPLY',
  supply_units: 'SUPPLY',
  fixed_cost: 'SUPPLY',
  prepay_share: 'SETTLEMENT',
  days_to_cash: 'SETTLEMENT',
  refund_terms: 'SETTLEMENT',
  cost: 'COST',
  repeat_rate: 'REPEAT',
};

const LINK_LABEL: Record<Link, string> = {
  BUYERS: 'Research the buyers',
  PRICE: 'Research the price',
  SUPPLY: 'Research the supply',
  SETTLEMENT: 'Research settlement',
  COST: 'Research the cost per deal',
  REPEAT: 'Research repeat purchases',
};

const ORDER: Link[] = ['BUYERS', 'PRICE', 'SUPPLY', 'SETTLEMENT', 'COST', 'REPEAT'];

export interface ArrangementStepContext {
  currency: string;
  daysLeft: number | null;
  /** Money that may be tied up before the first customer payment, major units; null when no limit is set. */
  capitalBeforeProof: number | null;
  /** The arrangement's own scenario conversion, when one was made: what its timing and costs read from. */
  modelled?: ModelledOpportunity | null;
  /**
   * Set when the plan holds no estimate of this arrangement (`plan.ts`): why,
   * in one sentence. Its steps are then the work that would make it one, and
   * the first step says so — a construction nothing priced is never presented
   * as an estimated plan's subject (production, 2026-11-18: 0 of 208 estimated,
   * and the steps read as the plan).
   */
  unestimated?: string | null;
  /**
   * The days to usable cash the plan's simulation drew for this arrangement
   * (its demand row): what its reach was scored on. Read only when no evidence
   * or justified inference establishes the days, and then labelled an assumption.
   */
  simulatedDays?: { p10: number; p50: number; p90: number } | null;
  /** Permissions a send needs and a collection needs: execution dependencies, never blocks on the plan. */
  send: string[];
  collect: string[];
  /** What Brain has registered and connected: who performs each step is read from it (`stepExecutor`). */
  capabilities?: CapabilityInventory;
  /**
   * What reaching a buyer costs in cash as the plan's pathway for this
   * arrangement holds it (`arrangementReachCost`), or null when nothing holds
   * it: the outreach steps' cost then stays unestablished, never 0.
   */
  reachCost?: { amount: number; basis: string } | null;
}

const money = (n: number, currency: string) => `${currency} ${Math.round(n).toLocaleString('en-US')}`;
const range = (low: number, high: number, currency: string) => (Math.round(low) === Math.round(high) ? money(low, currency) : `${money(low, currency)}–${Math.round(high).toLocaleString('en-US')}`);

/**
 * The arrangement's steps, numbered from `startAt`. Research steps start on
 * day 0 and run beside one another; execution steps run in order, each naming
 * the earlier step it follows (`dependsOn`) and the research it needs
 * answered first (`requires`).
 */
export function arrangementSteps(a: ConstructedArrangement, ctx: ArrangementStepContext, startAt = 1): PlanStep[] {
  const def = STRUCTURES[a.design.base];
  const facts = designFacts(a.design);
  const pooled = a.design.aggregation === 'POOLED_BUYERS';
  const threshold = a.design.funding === 'THRESHOLD_PRESALE';
  const prepaid = a.design.funding === 'PREPAID' || threshold;
  const unknown = new Set(a.unknownParts);
  const buyers = a.demand.name;
  const one = namesOneOrganisation(buyers);
  const supplier = a.supply?.name ?? null;
  const unit = pooled ? 'slot in a shared run' : 'unit';
  const cur = ctx.currency;
  const steps: PlanStep[] = [];
  /** What the integrity check reads of a step: this arrangement, the stage, where its cost comes from, and why it has no day. */
  const meta = (stage: ArrangementStage, costSource: StepCostSource, day: Day | null, unscheduled?: UnscheduledReason): Pick<PlanStep, 'arrangement'> => ({
    arrangement: { key: a.key, stage, costSource, ...(day === null && unscheduled ? { unscheduled } : {}) },
  });
  /** Who performs a step, read from Brain's registered capabilities by the operation it is (never its words). */
  const exec = (req: OperationRequest) => stepExecutor(req, ctx.capabilities);
  // What every step of the arrangement rests on: the arrangement itself and the claims and observations it was constructed from.
  const evidence = arrangementEvidence(a);
  const push = (step: Omit<PlanStep, 'order'>): number => {
    const order = startAt + steps.length;
    steps.push({ order, ...step, evidence: step.evidence ?? evidence });
    return order;
  };

  // 1. Every unknown part, as the research question that establishes it.
  const byLink = new Map<Link, string[]>();
  for (const part of a.unknownParts) {
    if (part === 'conversion') continue; // only a sale measures it: the offer below validates it
    const link = LINK_OF_PART[part] ?? 'COST';
    // One organisation is not counted or listed: what is unknown is who there buys, and how to reach them.
    const ask =
      part === 'buyers' && one
        ? `who at "${buyers}" decides this purchase, and the published address, contact or submission page it is reached at`
        : part === 'value' && a.value.observations > 0
          ? heldPriceAsk(a.value, cur)
          : (PART_ASK[part] ?? part);
    byLink.set(link, [...(byLink.get(link) ?? []), ask]);
  }
  const access = (a.positionQuestions ?? []).filter((q) => q.kind === 'BUYER_ACCESS').map((q) => q.ask ?? q.question);
  if (access.length > 0) byLink.set('BUYERS', [...(byLink.get('BUYERS') ?? []), ...access]);
  // Settlement nothing stated: a buyer's terms are unknown, never prepaid (invariant 39).
  if (!prepaid && facts.payer === 'BUYER' && (!a.buyerTerms || a.buyerTerms.timing === 'UNKNOWN') && !(byLink.get('SETTLEMENT') ?? []).length) {
    byLink.set('SETTLEMENT', [PART_ASK['days_to_cash'] ?? 'how many days from agreement to usable money']);
  }
  const research = new Map<Link, number>();
  for (const link of ORDER) {
    const asks = byLink.get(link);
    if (!asks || asks.length === 0) continue;
    const subject = link === 'SUPPLY' && supplier ? `"${supplier}" supplying "${buyers}"` : `"${buyers}"`;
    const question = `For ${subject}: ${[...new Set(asks)].join('; ')}.`;
    research.set(
      link,
      push({
        label: LINK_LABEL[link],
        detail: `Not yet established for this arrangement. ${question}`,
        startDay: { low: 0, high: 0 },
        when: `day 0, answered in about ${RESEARCH_TURNAROUND_DAYS} days (the research turnaround the plan decides research with)`,
        cost: 0,
        basis: 'ASSUMPTION',
        owner: 'BRAIN',
        ownerReason: null,
        dependsOn: null,
        kill: 'no published source answers it after two research rounds → the part stays unknown; re-plan on the next arrangement rather than assume it',
        execution: [],
        executor: exec({ operation: 'RESEARCH' }),
        kind: 'RESEARCH',
        question,
        requires: [],
        withinLimits: null,
        ...meta('RESEARCH', 'NOT_SPENT', { low: 0, high: 0 }),
      }),
    );
  }
  const needs = (...links: Link[]) => links.map((l) => research.get(l)).filter((n): n is number => n !== undefined);
  const basisOf = (...links: Link[]) => (needs(...links).length > 0 ? 'ASSUMPTION' : 'ESTIMATE') as PlanStep['basis'];
  /** The research step that establishes a part, or the measurement that does when no research step asks it. */
  const establishedBy = (link: Link, otherwise: string) => (research.has(link) ? `${LINK_LABEL[link]} (step ${research.get(link)})` : otherwise);
  let previous: number | null = null;
  let previousDay: Day | null = { low: 0, high: 0 };
  const next = (step: Omit<PlanStep, 'order' | 'dependsOn'>): number => {
    previous = push({ ...step, dependsOn: previous });
    previousDay = step.startDay;
    return previous;
  };
  /** A step starts once the research it needs has answered, and not before the step it follows. */
  const startOf = (requires: number[]): Day | null => {
    if (previousDay === null) return null;
    const wait = requires.length > 0 ? RESEARCH_TURNAROUND_DAYS : 0;
    return { low: Math.max(previousDay.low, wait), high: Math.max(previousDay.high, wait) };
  };
  const startWhen = (requires: number[], day: Day | null) =>
    day === null ? 'after the step it follows, whose day is not yet established' : requires.length > 0 ? `${dayText(day)}: once its research (step ${requires.join(', step ')}) has answered, about ${RESEARCH_TURNAROUND_DAYS} days` : `${dayText(day)}: nothing it needs is unanswered`;

  // The model values the plan was scored with, read exactly as the plan's candidate reads them (`candidateFromArrangement`).
  const days = fieldFromInput(ctx.modelled?.daysToCash, 'days to usable cash');
  const daysSpan = spanOf(days);
  const simulated = !daysSpan && ctx.simulatedDays ? { low: ctx.simulatedDays.p10, high: ctx.simulatedDays.p90 } : null;
  /*
   * Production, 2026-11-19: with no portfolio there is no simulated draw, and
   * a model whose days nothing established still screened the arrangement on
   * its swept range — so Collect, Deliver and Renew carried no day although
   * the plan was read on one. That range is what the model used: it is read
   * here, as an assumption, exactly as the screen read it.
   */
  const sweptDays = !daysSpan && !simulated ? sweptSpan(ctx.modelled?.daysToCash) : null;
  const cashSpan = daysSpan ?? simulated ?? sweptDays;
  const cashStanding = days
    ? days.status.toLowerCase()
    : simulated
      ? 'swept by the plan\'s simulation: an assumption, not established'
      : 'the range the model swept: an assumption, not established';
  /*
   * A presale over buyers stated to pay in arrears contradicts itself
   * (transfer test, 2026-11-19, goal wst_fa4761773e4441b89e5a: step 8 presold
   * to "VA", step 9 said VA pays after a procurement award). The steps say so,
   * and nothing after the offer is scheduled as if the presale settled.
   */
  const conflict = prepaid && a.buyerTerms?.timing === 'ARREARS';
  const arrears = conflict ? ` "${buyers}" are stated to pay in arrears (${a.buyerTerms!.basis})` : '';
  // A cost the model used is carried, established or swept; one it never held stays null (unestablished), never 0.
  const direct = fieldFromInput(ctx.modelled?.directCost, 'direct cost per deal');
  const directSpan = spanOf(direct) ?? sweptSpan(ctx.modelled?.directCost);
  const directStanding = direct ? direct.status.toLowerCase() : 'the range the model swept: an assumption, not established';
  const tiedUp = fieldFromInput(ctx.modelled?.capital, 'money tied up');
  const tiedUpSpan = spanOf(tiedUp) ?? sweptSpan(ctx.modelled?.capital);
  const tiedUpStanding = tiedUp ? tiedUp.status.toLowerCase() : 'the range the model swept: an assumption, not established';

  // What sending costs, as the plan's pathway holds it; nothing held stays unestablished.
  const outreachCost = ctx.reachCost ? ctx.reachCost.amount : null;
  const outreachSource: StepCostSource = ctx.reachCost ? 'MODEL' : 'NONE_HELD';
  const outreachCostLine = ctx.reachCost ? ` Reaching a buyer costs ${money(ctx.reachCost.amount, cur)} in cash as the plan holds it (${ctx.reachCost.basis}).` : ' The model prices no outreach cost for these sends.';

  // 2. Who to reach, and how.
  const reachNeeds = needs('BUYERS');
  const reachDay = startOf(reachNeeds);
  next({
    label: `Reach ${buyers}`,
    detail:
      (one
        ? `Contact "${buyers}" directly at its published address, contact or submission page${a.need ? `, about "${a.need.name}"` : ''}, through Brain's outreach campaign.`
        : `Build the list of "${buyers}" from a published directory, register or list` +
          `${unknown.has('buyers') ? ' (how many exist is not yet established)' : ''}` +
          ` and contact them directly through Brain's outreach campaign${a.need ? `, about "${a.need.name}"` : ''}.`) +
      outreachCostLine,
    startDay: reachDay,
    when: startWhen(reachNeeds, reachDay),
    cost: outreachCost,
    basis: basisOf('BUYERS'),
    owner: 'BRAIN',
    ownerReason: null,
    kill: one ? `"${buyers}" cannot be reached at any published address, or does not answer the first three attempts → re-plan on the next arrangement` : `the list holds too few reachable "${buyers}" for the deals the goal needs → re-plan on the next arrangement`,
    execution: ctx.send,
    executor: exec({ operation: 'REACH_BUYERS', execution: ctx.send }),
    kind: 'EXECUTE',
    requires: reachNeeds,
    withinLimits: null,
    ...meta('REACH', outreachSource, reachDay, 'NO_MODEL_DAYS'),
  });

  // 3. Supply, lined up before anything is sold.
  if (def.needsSupply) {
    const terms =
      a.design.base === 'BROKER'
        ? 'the commission share it pays on a brokered sale'
        : a.design.base === 'REFERRAL'
          ? 'the fee it pays per referred buyer'
          : pooled
            ? `its price for one shared run, the most participants a run takes, and its lead time`
            : 'its price per unit and its lead time';
    const runCost = a.fixedCost && a.fixedCost.tier !== 'UNKNOWN' ? ` A shared run is published at about ${range(a.fixedCost.p10, a.fixedCost.p90, cur)}.` : '';
    // A commission or referral agreement binds the owner; a quote does not (the order that pays one is the owner's below).
    const signs = a.design.base === 'BROKER' || a.design.base === 'REFERRAL';
    const supplyNeeds = needs('SUPPLY');
    const supplyDay = startOf(supplyNeeds);
    next({
      label: `Get written terms from ${supplier ?? 'a supplier'}`,
      detail: `Ask ${supplier ? `"${supplier}"` : 'a supplier of this work'} for ${terms}, in writing, before any buyer is offered it.${runCost}${signs ? ' Brain negotiates the terms; the agreement is signed in the owner\'s name.' : ''}`,
      startDay: supplyDay,
      when: startWhen(supplyNeeds, supplyDay),
      cost: 0,
      basis: basisOf('SUPPLY'),
      owner: signs ? 'PERSON' : 'BRAIN',
      ownerReason: signs ? `a ${a.design.base === 'BROKER' ? 'commission' : 'referral'} agreement signed in the owner's name` : null,
      kill: `no ${supplier ? `"${supplier}"` : 'supplier'} quotes terms that leave a margin under what buyers pay → drop this supply and re-plan`,
      execution: ctx.send,
      executor: exec({
        operation: 'NEGOTIATE_TERMS',
        execution: ctx.send,
        provider: supplier ? `"${supplier}"` : 'a supplier',
        signs: signs ? `a ${a.design.base === 'BROKER' ? 'commission' : 'referral'} agreement signed in the owner's name` : null,
      }),
      kind: 'EXECUTE',
      requires: supplyNeeds,
      withinLimits: null,
      ...meta('SUPPLY_TERMS', 'NOT_SPENT', supplyDay, 'NO_MODEL_DAYS'),
    });
  }

  // 4. The offer and its price; conversion is measured here.
  const priced = a.value.tier !== 'UNKNOWN' && !unknown.has('value') && a.value.p90 > 0;
  const price = priced ? `at ${range(a.value.p10, a.value.p90, cur)} per ${unit}${a.value.notEvidence ? ' (carried from another payment mechanism: an assumption)' : ''}` : 'at the price the price research establishes (not yet known)';
  const funding = threshold
    ? `as a presale: each buyer pays for a ${unit} now, held until enough have joined for the run to pay; if it does not fill, every buyer is refunded`
    : a.design.funding === 'PREPAID'
      ? 'paid in advance, before supply is bought'
      : facts.payer === 'SUPPLIER'
        ? 'free to the buyer: the supplier pays'
        : 'paid on delivery';
  const conversionKnown = !unknown.has('conversion') && a.conversion !== undefined;
  const conversionQuestion = PART_ASK['conversion'] ?? 'what share of buyers approached agree';
  const offerKill = threshold
    ? `the run does not reach its minimum participants before the deadline leaves time to deliver → refund every buyer and re-plan`
    : conversionKnown
      ? `fewer than ${Math.max(0.1, Math.round(a.conversion!.p10 * 1000) / 10)}% of the first 200 approached agree (the low end of what is published for these buyers) → stop and re-plan`
      : 'no buyer agrees in the first 200 approached → stop and re-plan on the next arrangement';
  const offerNeeds = needs('PRICE', 'BUYERS');
  // The first agreements come from the offer's first batch: every later day is counted from it.
  const agreeDay = startOf(offerNeeds);
  const agreeOrder = next({
    label: conversionKnown && !conflict ? `Offer it to ${buyers}` : `Validate the offer with ${buyers}`,
    detail: `Offer ${a.need ? `"${a.need.name}" ` : ''}${def.needsSupply ? `fulfilled by ${supplier ? `"${supplier}"` : 'the supplier'} ` : ''}${price}, ${funding}.${conversionKnown ? '' : ` The first batch measures what share agree: ${conversionQuestion}.`}${conflict ? ` This contradicts their terms:${arrears}, so the first batch first measures whether they will pay in advance at all.` : ''}${ctx.reachCost ? outreachCostLine : ' The model prices no cost for sending the offer.'}`,
    startDay: agreeDay,
    when: startWhen(offerNeeds, agreeDay),
    cost: outreachCost,
    basis: priced && conversionKnown ? 'ESTIMATE' : 'ASSUMPTION',
    owner: 'BRAIN',
    ownerReason: null,
    kill: offerKill,
    execution: ctx.send,
    executor: exec({ operation: 'SEND_OFFER', execution: ctx.send }),
    kind: conversionKnown && !conflict ? 'EXECUTE' : 'VALIDATE',
    // The price the plan judged the arrangement on: its value's middle, when the value is established at all.
    ...(priced ? { price: a.value.p50 } : {}),
    ...(conflict
      ? { question: `For "${buyers}": will they pay before delivery, against their stated terms (${a.buyerTerms!.basis})?${conversionKnown ? '' : ` And ${conversionQuestion}.`}` }
      : conversionKnown
        ? {}
        : { question: `For "${buyers}": ${conversionQuestion}.` }),
    requires: offerNeeds,
    withinLimits: null,
    ...meta('OFFER', outreachSource, agreeDay, 'NO_MODEL_DAYS'),
  });

  // 5. Settlement, and when cash lands against the deadline: the offer's day plus the model's days to usable cash.
  const settleSpan: Day | null = agreeDay && cashSpan ? { low: Math.round(agreeDay.low + cashSpan.low), high: Math.round(agreeDay.high + cashSpan.high) } : null;
  // Even the soonest cash lands after the deadline: the plan cannot settle in time, and is not scheduled as if it could.
  const late = !conflict && settleSpan !== null && ctx.daysLeft !== null && settleSpan.low > ctx.daysLeft;
  const cashDay: Day | null = conflict || late ? null : settleSpan;
  const daysUnknown = `days to usable cash, which ${establishedBy('SETTLEMENT', 'the first sale measures')} establishes`;
  // Why a step after the offer has no day: what establishes it, or why it cannot be scheduled at all.
  const pending = conflict
    ? `not scheduled: the design presells, but${arrears}; nothing settles until the offer (step ${agreeOrder}) shows they will pay in advance`
    : late
      ? `not scheduled: cash would be usable on ${dayText(settleSpan!)} (${cashStanding}), after the ${ctx.daysLeft} days left`
      : `not yet scheduled: set by ${daysUnknown}`;
  // Why a step that waits on usable cash has no day: named, never left blank (STEPS_SCHEDULED).
  const unscheduled: UnscheduledReason = conflict ? 'TERMS_CONFLICT' : late ? 'AFTER_DEADLINE' : 'NO_MODEL_DAYS';
  const cashWhen = cashDay ? `${dayText(cashDay)}: the offer's day plus ${Math.round(cashSpan!.low)}–${Math.round(cashSpan!.high)} days to usable cash (${cashStanding})` : pending;
  const inTime = ctx.daysLeft === null || conflict || settleSpan === null ? null : settleSpan.high <= ctx.daysLeft;
  const when = cashSpan ? ` Cash is usable about ${Math.round(cashSpan.low)}–${Math.round(cashSpan.high)} days after agreement (${cashStanding})${ctx.daysLeft !== null && inTime !== null ? `, ${inTime ? 'inside' : 'OUTSIDE'} the ${ctx.daysLeft} days left` : ''}.` : ' When cash is usable is not yet established.';
  const terms = a.buyerTerms && a.buyerTerms.timing !== 'UNKNOWN' ? ` These buyers are stated to pay ${a.buyerTerms.timing === 'PREPAID' ? 'in advance' : 'in arrears'} (${a.buyerTerms.basis}).` : '';
  const fromSupplier = a.design.base === 'BROKER' || a.design.base === 'REFERRAL';
  // Taking money needs an account in the owner's name: a sign-in only the owner holds (rule 11, MISSING_AUTHORITY).
  const account = ctx.collect.filter((one) => /billing|payment account|merchant|provider/i.test(one));
  const settle = (detail: string) =>
    next({
      label: fromSupplier ? `Collect the ${a.design.base === 'BROKER' ? 'commission' : 'referral fee'} from ${supplier ?? 'the supplier'}` : 'Collect payment',
      detail: `${detail}${terms}${when} ${COLLECTION_COST}`,
      startDay: cashDay,
      when: cashWhen,
      // Collecting commits nothing before the buyer pays: a payment provider's fee comes out of each payment (`COLLECTION_COST`).
      cost: 0,
      basis: simulated || sweptDays || conflict ? 'ASSUMPTION' : basisOf('SETTLEMENT'),
      owner: account.length > 0 ? 'PERSON' : 'BRAIN',
      ownerReason: account.length > 0 ? `a payment account in the owner's name (${account.join(', ')}), which only the owner can open; Brain collects once it is connected` : null,
      kill: `cash would not be usable by day ${ctx.daysLeft ?? 'the deadline'} → re-plan this arrangement's payment terms (a deposit or a presale) or drop it`,
      execution: ctx.collect,
      executor: exec({ operation: 'COLLECT_PAYMENT', execution: ctx.collect, provider: fromSupplier ? `${supplier ? `"${supplier}"` : 'the supplier'}, who pays the ${a.design.base === 'BROKER' ? 'commission' : 'fee'}` : null }),
      kind: 'EXECUTE',
      requires: needs('SETTLEMENT'),
      withinLimits: inTime,
      ...meta('COLLECT', 'NOT_OWNERS', cashDay, unscheduled),
    });

  // 6. Ordering supply: money paid out, so the owner's; funded by buyers when the design presells.
  const stressed = a.stress.worstCaseCents !== null ? a.stress.worstCaseCents / 100 : null;
  const atRisk = stressed ?? tiedUpSpan?.high ?? null;
  const atRiskFrom = stressed !== null ? 'the arrangement\'s stress test' : tiedUpSpan ? `the model's money tied up (${tiedUpStanding})` : null;
  const order = () => {
    const committed = prepaid ? 0 : atRisk;
    const within = prepaid ? true : atRisk === null || ctx.capitalBeforeProof === null ? null : atRisk <= ctx.capitalBeforeProof;
    const costText = prepaid
      ? 'paid from what buyers already paid, so nothing of the owner\'s is tied up first'
      : atRisk !== null
        ? `up to ${money(atRisk, cur)} paid before buyers pay (${atRiskFrom})${ctx.capitalBeforeProof !== null ? `, ${within ? 'inside' : 'OVER'} the ${money(ctx.capitalBeforeProof, cur)} allowed before proof` : ''}`
        : `what it costs before buyers pay is not yet established: ${establishedBy('SUPPLY', establishedBy('COST', 'the supplier\'s written terms establish it'))}`;
    // Paid once buyers have paid (a presale), or on agreement when the owner pays first.
    const day = prepaid || late ? cashDay : agreeDay;
    next({
      label: `Order the ${pooled ? 'run' : 'work'} from ${supplier ?? 'the supplier'}`,
      detail: `Place the order on the written terms${threshold ? ' once the run has its minimum participants' : ''}: ${costText}.`,
      startDay: day,
      when: prepaid ? (cashDay ? `${dayText(cashDay)}: once the buyers' payments are usable` : `once the buyers' payments are usable: ${pending}`) : late ? pending : startWhen([], agreeDay).replace('nothing it needs is unanswered', 'on the first agreement'),
      cost: committed,
      basis: basisOf('SUPPLY', 'COST'),
      owner: 'PERSON',
      ownerReason: prepaid ? 'a payment to the supplier, from the money buyers paid in' : `a payment${committed !== null && committed > 0 ? ` of ${money(committed, cur)}` : ''} from the owner's account, inside the goal's limits`,
      kill: `the order would tie up more than ${ctx.capitalBeforeProof !== null ? money(ctx.capitalBeforeProof, cur) : 'the goal allows'} before buyers pay, or the supplier's price leaves no margin → refund buyers and re-plan`,
      execution: [],
      // Paying a supplier is a payment (the owner's approval) and an operation: who makes it is read like any other.
      executor: exec({
        operation: 'PAY_SUPPLIER',
        cost: committed,
        pays: prepaid ? 'a payment to the supplier from the money buyers paid in' : 'a payment to the supplier from the owner\'s account, inside the goal\'s limits',
        provider: supplier ? `"${supplier}"` : 'the supplier',
      }),
      kind: 'EXECUTE',
      requires: needs('SUPPLY', 'COST'),
      withinLimits: within,
      ...meta('ORDER', prepaid ? 'NOT_OWNERS' : committed === null ? 'NONE_HELD' : 'MODEL', day, unscheduled),
    });
  };
  const ordersSupply = a.design.base === 'SUBCONTRACT' || a.design.base === 'POOL';
  const deliver = () => {
    // Delivery has no time of its own in the model: it falls inside days to usable cash, or after payment on a presale.
    const day: Day | null = prepaid ? cashDay : agreeDay && cashDay ? { low: agreeDay.low, high: cashDay.high } : null;
    const deliverWhen = prepaid
      ? cashDay
        ? `${dayText(cashDay)}: once paid (the model holds no separate delivery time)`
        : `once paid: ${pending}`
      : day
        ? `${dayText(day)}: between the first agreement and usable cash, which the model's days to usable cash spans (it holds no separate delivery time)`
        : `after the first agreement: ${pending}`;
    // Who pays for the work before the buyer does: the order above, the supplier, the buyers' money, or the owner.
    const ownCost = !ordersSupply && !fromSupplier;
    const paysFirst = ownCost && !prepaid;
    const costLine = !ownCost
      ? ''
      : directSpan
        ? ` Direct cost per deal about ${range(directSpan.low, directSpan.high, cur)} (${directStanding})${prepaid ? ', paid from the buyer\'s payment' : `, paid before the buyer pays${ctx.capitalBeforeProof !== null ? `, ${directSpan.high <= ctx.capitalBeforeProof ? 'inside' : 'OVER'} the ${money(ctx.capitalBeforeProof, cur)} allowed before proof` : ''}`}.`
        : ` Direct cost per deal is not yet established: ${establishedBy('COST', 'the first delivery measures it')}.`;
    // Paid by the order above, the supplier or the buyer's own money: nothing of the owner's. Paid first by the owner: the model's direct cost, or unestablished.
    const cost = paysFirst ? (directSpan ? directSpan.high : null) : 0;
    const paid = cost !== null && cost > 0;
    /*
     * Production 2026-11-21 (release 91bf9ef8, plan read 44874080198): Brain
     * "produces" a deliverable only when one it has proved is named for these
     * buyers (`provedDeliverable`). "what homeowner pay for (not yet
     * specified)" is not one, yet this step read "performed by Brain through
     * Brain's deliverable renderers (PRODUCE_SPREADSHEET); approval needed:
     * no" — a performer for work nobody specified (invariant 39, §37). It now
     * says the deliverable is unspecified and that specifying it is next.
     */
    const unspecified = facts.fulfiller === 'BRAIN' && !provedDeliverable(a.supply);
    const specify = `specify what "${buyers}" pay for (a deliverable Brain has proved for them)`;
    next({
      label: 'Deliver and confirm',
      detail: `${unspecified ? `What "${buyers}" receive is not yet specified, so no performer is established. Next: ${specify}.` : facts.fulfiller === 'BRAIN' ? `Brain produces ${supplier ? `"${supplier}"` : 'the deliverable'} for each buyer and records delivery.` : `${supplier ? `"${supplier}"` : 'The supplier'} delivers to each buyer; Brain confirms delivery with each buyer and records it.`}${costLine}`,
      startDay: day,
      when: deliverWhen,
      cost,
      basis: paysFirst && (!directSpan || !direct) ? 'ASSUMPTION' : 'ESTIMATE',
      owner: paid ? 'PERSON' : 'BRAIN',
      ownerReason: paid ? `a payment of up to ${money(cost ?? 0, cur)} per deal from the owner's account before the buyer pays, inside the goal's limits` : null,
      kill: 'a buyer reports non-delivery or a defect → hold collection for that buyer, refund under the stated terms, and re-plan the supply',
      execution: [],
      executor: exec({
        operation: facts.fulfiller === 'BRAIN' ? 'BRAIN_PRODUCES' : 'SUPPLIER_DELIVERS',
        ...(facts.fulfiller === 'BRAIN' ? {} : { provider: supplier ? `"${supplier}"` : 'the supplier' }),
        cost,
        pays: paysFirst ? 'the direct cost of each deal, paid before the buyer pays' : null,
        ...(unspecified ? { unspecified: `the deliverable is not yet specified, so no performer is established; next: ${specify}` } : {}),
      }),
      kind: 'EXECUTE',
      requires: paysFirst ? needs('COST') : [],
      ...meta('DELIVER', !paysFirst ? 'NOT_OWNERS' : cost === null ? 'NONE_HELD' : 'MODEL', day, unscheduled),
      withinLimits: paysFirst ? (directSpan && ctx.capitalBeforeProof !== null ? directSpan.high <= ctx.capitalBeforeProof : null) : null,
    });
  };

  if (prepaid) {
    settle(threshold ? 'Charge each committed buyer once the run reaches its minimum; refund all if it does not.' : 'Collect each buyer\'s payment before supply is bought.');
    if (ordersSupply) order();
    deliver();
  } else if (fromSupplier) {
    deliver();
    settle(a.design.base === 'BROKER' ? 'The supplier pays the agreed commission after the brokered sale.' : 'The supplier pays the agreed fee once a referred buyer purchases.');
  } else {
    if (ordersSupply) order();
    deliver();
    settle('Invoice each buyer on delivery.');
  }

  // 7. A design that repeats asks for the next run or renewal.
  if (a.design.repeat !== 'ONE_OFF') {
    const subscription = a.design.repeat === 'SUBSCRIPTION';
    /*
     * A next group follows one cycle of the model's days to usable cash. A
     * renewal falls one cycle after the first payment: the model holds no
     * subscription period, and a repeatable line turns at its days to usable
     * cash (`stakeCycles`), so that is the cycle it is read at — an assumption.
     */
    const renewal: Day | null = cashDay && cashSpan ? { low: Math.round(cashDay.low + cashSpan.low), high: Math.round(cashDay.high + cashSpan.high) } : null;
    const day = subscription ? renewal : cashDay;
    next({
      label: subscription ? 'Renew' : 'Run the next group',
      detail: subscription ? `Renew the same "${buyers}" for the next period.` : `Offer the next run to a fresh group of "${buyers}".`,
      startDay: day,
      when: subscription
        ? renewal
          ? `${dayText(renewal)}: one cycle after the first payment, read at the model's days to usable cash (${cashStanding}); the model holds no subscription period, which ${establishedBy('REPEAT', 'the first period')} establishes`
          : `one cycle after the first payment: ${pending}`
        : cashDay
          ? `${dayText(cashDay)}: one cycle after the offer, the first group's days to usable cash`
          : `one cycle after the offer: ${pending}`,
      // Asking again is outreach: what the pathway holds it costs, or unestablished.
      cost: outreachCost,
      basis: subscription ? 'ASSUMPTION' : basisOf('REPEAT'),
      owner: 'BRAIN',
      ownerReason: null,
      kill: 'fewer buyers return or join than the first run needed → stop repeating and re-plan',
      execution: [...ctx.send, ...ctx.collect],
      executor: exec({ operation: 'SEND_OFFER', execution: [...ctx.send, ...ctx.collect] }),
      kind: 'EXECUTE',
      requires: needs('REPEAT'),
      withinLimits: day && ctx.daysLeft !== null ? day.high <= ctx.daysLeft : null,
      ...meta('REPEAT', outreachSource, day, unscheduled),
    });
  }
  const notice = conflict
    ? `This arrangement contradicts its buyers' terms: it presells, but${arrears}, so nothing after the offer is scheduled until they are shown to pay in advance.`
    : late
      ? `This arrangement cannot settle inside the deadline: cash is usable on ${dayText(settleSpan!)} at the soonest (${cashStanding}), after the ${ctx.daysLeft} days left, so nothing after the offer is scheduled.`
      : null;
  const lead = [ctx.unestimated, notice].filter(Boolean).join(' ');
  if (lead && steps[0]) steps[0] = { ...steps[0], detail: `${lead} ${steps[0].detail}` };
  return steps;
}

type Day = { low: number; high: number };

/**
 * An opening's days to usable cash as the model holds them, read exactly as an
 * arrangement's Collect step reads them: established or justified first, else
 * the range the model swept, labelled an assumption. Null when it holds none.
 */
export function modelledCashSpan(modelled: Pick<ModelledOpportunity, 'daysToCash'> | null | undefined): { span: Day; standing: string } | null {
  const days = fieldFromInput(modelled?.daysToCash, 'days to usable cash');
  const held = spanOf(days);
  if (held && days) return { span: held, standing: days.status.toLowerCase() };
  const swept = sweptSpan(modelled?.daysToCash);
  return swept ? { span: swept, standing: 'the range the model swept: an assumption, not established' } : null;
}

/** A model input's range as the model swept it when nothing established it, or null when it holds none. */
function sweptSpan(input: ModelInput | null | undefined): Day | null {
  if (!input) return null;
  const high = input.high ?? input.value;
  const low = input.low ?? input.value ?? high;
  if (high === null || low === null || !Number.isFinite(high) || !Number.isFinite(low)) return null;
  return { low: Math.min(low, high), high: Math.max(low, high) };
}

/** A model field's numeric range, or null when the model holds no number for it. */
function spanOf(field: ModelField | null): Day | null {
  if (!field) return null;
  const high = typeof field.high === 'number' ? field.high : typeof field.value === 'number' ? field.value : null;
  if (high === null) return null;
  const low = typeof field.low === 'number' ? field.low : high;
  return { low, high };
}

const dayText = (d: Day) => (Math.round(d.low) === Math.round(d.high) ? `day ${Math.round(d.low)}` : `day ${Math.round(d.low)}–${Math.round(d.high)}`);

/**
 * A price the model already holds observations of, asked as what would
 * establish it rather than as if none existed (production 2026-11-21, goal C:
 * the step read "what buyers of this kind are published as paying" while the
 * plan carried one published $6,000 observation, COMPARABLE p50 6000). It is
 * still unestablished: one observation is a comparable, never evidence.
 */
export function heldPriceAsk(value: { observations: number; p50: number }, currency: string): string {
  const n = value.observations;
  const figure = `${currency} ${Math.round(value.p50).toLocaleString('en-US')}`;
  const held = n === 1 ? `one published price (${figure})` : `${n} published prices (middle ${figure})`;
  return `${held} is held, not yet established: a further independent published price for these buyers, with its figure and date, establishes it`;
}

/**
 * Why collecting a payment is costed at 0: the step's cost is money committed
 * before any opening pays, and a payment provider's fee is taken out of the
 * payment it collects. The fee is not modelled in the plan's net, and is said so.
 */
export const COLLECTION_COST = "Collecting commits nothing before the buyer pays: the payment provider's fee, which the plan's net does not model, is taken out of each payment.";

/** The ids an arrangement's steps rest on: the arrangement and every claim or observation it was constructed from. Pure. */
export function arrangementEvidence(a: Pick<ConstructedArrangement, 'key' | 'demand' | 'supply' | 'need' | 'value' | 'conversion' | 'fixedCost' | 'supplyCost'>): string[] {
  const out = [
    a.key,
    a.demand.claimId,
    a.supply?.claimId ?? null,
    a.need?.claimId ?? null,
    ...(a.value.sources ?? []),
    ...(a.conversion?.sources ?? []),
    ...(a.fixedCost?.sources ?? []),
    ...(a.supplyCost?.sources ?? []),
  ];
  return [...new Set(out.filter((x): x is string => typeof x === 'string' && x.length > 0))].slice(0, 24);
}

/* ------------------------------------------------------------------ */
/* A found opening's transaction, as steps                              */
/* ------------------------------------------------------------------ */

/**
 * Who fulfils one opening, as the evidence names it. BRAIN only where Brain
 * produces a deliverable it has proved (the pathway's `producedBy`) or the card
 * requires one of Brain's deliverable capabilities; OWNER where the card names
 * the owner; PROVIDER where it names anybody else; NOBODY otherwise — never
 * Brain by default (§39, §42).
 */
export type OpeningFulfiller =
  | { by: 'BRAIN'; capability: string }
  | { by: 'PROVIDER'; name: string }
  | { by: 'OWNER'; hours: number | null }
  | { by: 'NOBODY'; why: string };

/**
 * One opening's facts as the plan judged them, for its steps (`openingSteps`):
 * read from the modelled opening, its transaction pathway and its demand row —
 * exactly the economics the strategy was judged on, never re-estimated.
 */
export interface OpeningChainMember {
  id: string;
  title: string;
  fulfils: OpeningFulfiller;
  /** The price a deal was judged at (the demand row's middle, else the card's established price); null when none. */
  price: number | null;
  /** What one deal costs directly as the model holds it (`costHeld`); null when it holds no figure. */
  directCost: { low: number; high: number; standing: string } | null;
  /** What reaching a buyer costs as the plan's pathway holds it (`acquisitionCost`); null when nothing holds it. */
  reachCost: { amount: number; basis: string } | null;
  /** Days to usable cash as the model holds them (`modelledCashSpan`). */
  cash: { span: Day; standing: string } | null;
  /** The rows, claims and card facts each part of the transaction rests on. */
  evidence: { offer: string[]; deliver: string[]; collect: string[] };
  /**
   * The licensed act the opening's words name (`licensedActIn`), when one is: a
   * constraint on who may fulfil it, stated on its delivery step. Absent: none named.
   */
  licence?: string | null;
}

const DELIVERABLE_IDS: ReadonlySet<string> = new Set(DELIVERABLE_CAPABILITIES.map((one) => one.id));

const refOf = (input: { source: { ref: string } | null } | null | undefined): string | null => input?.source?.ref ?? null;
const ids = (...xs: (string | null | undefined)[]) => [...new Set(xs.filter((x): x is string => typeof x === 'string' && x.length > 0))];
const valueOf = (m: ModelInput | null | undefined): number | null => (m ? (m.value ?? m.high ?? m.low ?? null) : null);

/** A card's preface that says the fulfiller is a tool somebody operates, not a supplier who does the work. */
const TOOL_PREFACE = /^\s*(?:an?\s+)?(?:self[- ]serve|self[- ]service|off[- ]the[- ]shelf)\s+(?:tool|platform|service|app|product)\b[^:]{0,80}:\s*/i;
/** The verb that turns a supplier's name into a sentence about it ("Klaviyo publishes a free plan …"). */
// Generic verbs count only before an article, so a name holding one ("Jones Is Right Printing") is not cut.
const CLAIM_VERB = /\s(?:publishes|offers|provides|sells|charges|lists|advertises|markets|costs|delivers|operates|(?:is|are|was|has|have|runs)\s+(?:a|an|the)\s)/i;

/**
 * The name of the supplier a card's fulfiller field states (glass ball 1, 2026-12-05). The field is written from a
 * research claim, so it often holds the claim's sentence rather than the supplier: production plans read "performed by
 * \"Klaviyo publishes a free plan (up to 250 active profiles …\"" and "performed by \"A self-serve tool that could fulfil
 * the work: Hyperleap publishes an HVAC AI website front desk at $40/month …\"", so the delivery step named a sentence as
 * its performer (independent evaluation D6). A short text with no claim verb is already a name and is kept; otherwise
 * the name is the sentence's subject, and a tool is said to be one. A text with no recognisable subject of at most eight
 * words is returned as it was, cut at 120 characters. Pure.
 */
export function fulfillerName(text: string): string {
  const raw = text.trim();
  const tool = TOOL_PREFACE.test(raw);
  // A short text with no claim verb is already a name, qualifiers and all ("A named subcontractor (quoted)").
  if (!tool && raw.length <= 80 && raw.search(CLAIM_VERB) < 0) return raw;
  const rest = raw.replace(TOOL_PREFACE, '');
  const verb = rest.search(CLAIM_VERB);
  const subject = (verb > 0 ? rest.slice(0, verb) : rest).split(/[,;(]|\s[–—-]\s/)[0]!.trim().replace(/[.:]+$/, '');
  const named = subject.length > 0 && subject.length <= 80 && subject.split(/\s+/).length <= 8 && (verb > 0 || subject.length < rest.length || tool);
  if (!named) return raw.slice(0, 120);
  return tool ? `${subject} (a self-serve tool)` : subject;
}

/**
 * Who fulfils an opening from its own record alone — `openingMember`'s rule without a modelled
 * pathway: a named fulfiller who is the owner is the owner; another named fulfiller is a provider;
 * nobody named and a deliverable capability required is Brain; otherwise nobody. The app-session
 * planning checks read it so a session's delivery step is held to the same performer the planner
 * would give it. Pure.
 */
export function recordFulfiller(o: { fulfillmentOwner: string | null; requiredCapabilities: readonly string[] }): OpeningFulfiller {
  const stated = (o.fulfillmentOwner ?? '').trim();
  // A tool somebody would operate names nobody who does the work (glass balls M5).
  const named = namesOnlyATool(stated) ? '' : stated;
  const capability = o.requiredCapabilities.find((c) => DELIVERABLE_IDS.has(c)) ?? null;
  if (named && fulfillerIsOwner(named)) return { by: 'OWNER', hours: null };
  if (named) return { by: 'PROVIDER', name: fulfillerName(named) };
  if (capability) return { by: 'BRAIN', capability };
  if (stated) return { by: 'NOBODY', why: `the card names a tool ("${stated.slice(0, 80)}"), not a person or firm who does the work` };
  return { by: 'NOBODY', why: 'nobody is named to fulfil it and it requires no deliverable Brain produces' };
}

/** One modelled opening as a chain member, from what the plan already read of it. Pure. */
export function openingMember(
  one: ModelledOpportunity,
  pathway: Pick<TransactionPathway, 'producedBy' | 'fulfiller' | 'acquisitionCost'> | null,
  demand: Pick<DemandEstimate, 'price' | 'costHeld'> | null,
): OpeningChainMember {
  const o = one.opportunity;
  const stated = (one.fulfilledBy?.value ?? o.fulfillmentOwner ?? '').trim();
  // A tool somebody would operate names nobody who does the work (glass balls M5).
  const named = namesOnlyATool(stated) ? '' : stated;
  const capability = pathway?.producedBy ?? o.requiredCapabilities.find((c) => DELIVERABLE_IDS.has(c)) ?? null;
  /*
   * The pathway's own fulfiller reading decides whether anybody is named (glass balls M5, 2026-12-05): where it found
   * nobody — the card names the payer, a tool, or nothing — or no pathway was read, the leg lacks FULFILMENT
   * (`legFeasibility`), and the owner is never given the delivery in its place. Before, the owner test ran first, so a card naming "the water system owner" (the payer)
   * read as the goal's owner delivering personally while the same leg lacked FULFILMENT (production wst_a532).
   */
  const somebodyFound = pathway !== null && pathway.fulfiller.status !== 'UNKNOWN';
  const fulfils: OpeningFulfiller =
    named && fulfillerIsOwner(named)
      ? somebodyFound
        ? { by: 'OWNER', hours: valueOf(one.hours) }
        : pathway?.producedBy
          ? { by: 'BRAIN', capability: pathway.producedBy }
          : { by: 'NOBODY', why: pathway?.fulfiller.basis ?? 'no transaction record establishes who fulfils it, so the owner is not given the delivery' }
      : pathway?.producedBy
        ? { by: 'BRAIN', capability: pathway.producedBy }
        : named && pathway?.fulfiller.status !== 'UNKNOWN'
          ? { by: 'PROVIDER', name: fulfillerName(named) }
          : !named && capability
            ? { by: 'BRAIN', capability }
            : { by: 'NOBODY', why: pathway?.fulfiller.basis ?? (stated && !named ? `the card names a tool ("${stated.slice(0, 80)}"), not a person or firm who does the work` : 'nobody is named to fulfil it') };
  const held = demand?.costHeld ?? (one.directCost.value !== null ? { low: one.directCost.value, high: one.directCost.value, own: one.directCost.provenance === 'EVIDENCE' } : null);
  const reach = pathway && typeof pathway.acquisitionCost.value === 'number' ? { amount: pathway.acquisitionCost.value, basis: pathway.acquisitionCost.basis } : null;
  const agreed = one.agreedDeals > 0 ? `${o.id}:agreements` : null;
  const licence = licensedActIn([o.title, o.offerScope, named].filter(Boolean).join(' \n '));
  return {
    id: o.id,
    title: o.title,
    ...(licence ? { licence } : {}),
    fulfils,
    price: demand?.price ? demand.price.p50 : one.price.value,
    directCost: held ? { low: held.low, high: held.high, standing: held.own ? 'established' : 'estimated, not established' } : null,
    reachCost: reach,
    cash: modelledCashSpan(one),
    evidence: {
      offer: ids(o.id, o.sourceClaimId, refOf(one.price), refOf(one.close), refOf(one.respond), agreed),
      deliver: ids(o.id, refOf(one.fulfilledBy), refOf(one.directCost), refOf(one.hours)),
      collect: ids(o.id, refOf(one.daysToCash), agreed),
    },
  };
}

/** Every modelled opening as a chain member, by id. Pure. */
export function openingMembers(
  openings: readonly ModelledOpportunity[],
  pathways: readonly Pick<TransactionPathway, 'opportunityId' | 'producedBy' | 'fulfiller' | 'acquisitionCost'>[],
  demand: readonly Pick<DemandEstimate, 'opportunityId' | 'price' | 'costHeld'>[],
): Map<string, OpeningChainMember> {
  const pathOf = new Map(pathways.map((p) => [p.opportunityId, p]));
  const demandOf = new Map(demand.map((d) => [d.opportunityId, d]));
  const out = new Map<string, OpeningChainMember>();
  for (const one of openings) {
    const id = one.opportunity.id;
    if (!out.has(id)) out.set(id, openingMember(one, pathOf.get(id) ?? null, demandOf.get(id) ?? null));
  }
  return out;
}

export interface OpeningStepContext {
  currency: string;
  daysLeft: number | null;
  send: string[];
  collect: string[];
  capabilities?: CapabilityInventory;
  /** The day selling starts (day 0 for a sale made now). */
  sellDay?: Day;
}

/**
 * What the opening's fulfilment step is: who performs it, through which
 * operation, what it pays and to whom. Shared by a sale's chain and a
 * reconstruction's members. Pure.
 */
export function fulfilmentStep(
  m: OpeningChainMember,
  ctx: Pick<OpeningStepContext, 'currency' | 'capabilities'>,
  day: Day | null,
  dependsOn: number | null,
  order: number,
  unscheduled: UnscheduledReason,
): PlanStep {
  const cur = ctx.currency;
  const title = m.title.slice(0, 80);
  const cost = m.directCost ? m.directCost.high : null;
  const paid = cost !== null && cost > 0;
  const costLine = m.directCost
    ? ` Direct cost per deal ${range(m.directCost.low, m.directCost.high, cur)} (${m.directCost.standing}), the figure the plan was judged on${paid ? ', paid from the owner\'s account before the buyer pays' : ''}.`
    : ' Direct cost per deal is not established: the plan holds no figure for it, and the first delivery measures it.';
  const f = m.fulfils;
  const who =
    f.by === 'BRAIN'
      ? `Brain produces the deliverable (${f.capability}) for each buyer and records delivery.`
      : f.by === 'PROVIDER'
        ? `"${f.name}" delivers to each buyer${paid ? ' and is paid for each deal' : ''}; Brain confirms delivery with each buyer and records it.`
        : f.by === 'OWNER'
          ? `The owner delivers the work to each buyer personally, as the card states${f.hours !== null ? `: about ${Math.round(f.hours * 10) / 10} hours a deal` : ''}.`
          : `Nobody is named to fulfil it (${f.why}), so no performer is established. Next: name who delivers it.`;
  const executor =
    f.by === 'BRAIN'
      ? stepExecutor({ operation: 'BRAIN_PRODUCES', cost, pays: paid ? 'the direct cost of each deal, paid before the buyer pays' : null }, ctx.capabilities)
      : f.by === 'PROVIDER'
        ? stepExecutor({ operation: 'SUPPLIER_DELIVERS', provider: `"${f.name}"`, cost, pays: paid ? `"${f.name}"'s charge for each deal, paid before the buyer pays` : null }, ctx.capabilities)
        : f.by === 'OWNER'
          ? stepExecutor({ operation: 'OWNER_TASK', cost, ownerTask: { why: 'deliver the work to each buyer personally, as the card states', routine: true } }, ctx.capabilities)
          : stepExecutor({ operation: 'SUPPLIER_DELIVERS', cost, unspecified: `nobody is named to fulfil "${title}", so no performer is established; next: name who delivers it` }, ctx.capabilities);
  return {
    order,
    label: `Deliver "${title}"`,
    detail: `${who}${costLine}`,
    startDay: day,
    when: day ? `${dayText(day)}: between the first agreement and usable cash (the model holds no separate delivery time)` : `after the first agreement: not yet scheduled, set by days to usable cash`,
    cost,
    basis: m.directCost?.standing === 'established' ? 'EVIDENCE' : 'ESTIMATE',
    owner: paid || f.by === 'OWNER' ? 'PERSON' : 'BRAIN',
    ownerReason: f.by === 'OWNER' ? 'the card names the owner as who does the work' : paid ? `a payment of up to ${money(cost ?? 0, cur)} per deal from the owner's account before the buyer pays, inside the goal's limits` : null,
    dependsOn,
    kill: 'a buyer reports non-delivery or a defect → hold collection for that buyer, refund under the stated terms, and re-plan the fulfilment',
    execution: [],
    executor,
    openings: [m.id],
    evidence: m.evidence.deliver,
    ...(f.by === 'OWNER' && f.hours !== null ? { hours: f.hours } : {}),
    stage: { stage: 'DELIVER', costSource: cost === null ? 'NONE_HELD' : 'MODEL', ...(day === null ? { unscheduled } : {}) },
  };
}

/**
 * A sale of one found opening as its whole transaction (§93, §3a of the
 * completion spec): the offer (the sale itself, at the price the plan judged
 * it on), fulfilment by whoever the evidence names — paying the supplier where
 * a direct cost is held — and collecting payment on the model's days to usable
 * cash. Production planning-reliability baseline (2026-11-22): every
 * executable plan led by a sale read one step, `Sell "…"`, with no fulfilment,
 * no collection and no supplier payment. `offer` is the sale step its caller
 * built (its words, kill and execution); this fills in the rest. Pure.
 */
export function openingSteps(m: OpeningChainMember, ctx: OpeningStepContext, offer: Omit<PlanStep, 'order' | 'dependsOn'>, startAt = 1): PlanStep[] {
  const sell = ctx.sellDay ?? { low: 0, high: 0 };
  const offerOrder = startAt;
  const reach = m.reachCost;
  const steps: PlanStep[] = [
    {
      ...offer,
      order: offerOrder,
      detail: `${offer.detail}${reach ? ` Reaching a buyer costs ${money(reach.amount, ctx.currency)} in cash as the plan holds it (${reach.basis}).` : ''}`,
      dependsOn: null,
      cost: reach ? reach.amount : null,
      openings: [m.id],
      evidence: m.evidence.offer,
      ...(m.price !== null ? { price: m.price } : {}),
      stage: { stage: 'OFFER', costSource: reach ? 'MODEL' : 'NONE_HELD' },
    },
  ];
  const cash = m.cash;
  const lands: Day | null = cash ? { low: Math.round(sell.low + cash.span.low), high: Math.round(sell.high + cash.span.high) } : null;
  const late = lands !== null && ctx.daysLeft !== null && lands.low > ctx.daysLeft;
  const cashDay = late ? null : lands;
  const unscheduled: UnscheduledReason = late ? 'AFTER_DEADLINE' : 'NO_MODEL_DAYS';
  const deliverDay: Day | null = cashDay ? { low: sell.low, high: cashDay.high } : null;
  const deliver = fulfilmentStep(m, ctx, deliverDay, offerOrder, startAt + 1, unscheduled);
  /*
   * A regulated opening is evaluated, with its licence as a constraint on who
   * performs it (2026-11-24 investigation, r40: a notary service never reached
   * the plan): only a fulfiller holding the licence delivers, and the licence is
   * checked before the first booking.
   */
  if (m.licence) {
    deliver.detail = `${deliver.detail} Licence constraint: "${m.licence}" is a licensed act — it is performed only by a fulfiller who holds that licence, checked on its public register before the first booking; neither Brain nor the owner performs it without one.`;
    deliver.licence = m.licence;
  }
  steps.push(deliver);
  const inTime = lands !== null && ctx.daysLeft !== null ? lands.high <= ctx.daysLeft : null;
  steps.push({
    order: startAt + 2,
    label: `Collect payment for "${m.title.slice(0, 80)}"`,
    detail: `Invoice each buyer on delivery and record the payment against the goal.${cash ? ` Cash is usable about ${Math.round(cash.span.low)}–${Math.round(cash.span.high)} days after a sale (${cash.standing})${ctx.daysLeft !== null && lands ? `, ${inTime ? 'inside' : late ? 'OUTSIDE' : 'partly outside'} the ${ctx.daysLeft} days left` : ''}.` : ' When cash is usable is not yet established: the first sale measures it.'} ${COLLECTION_COST}`,
    startDay: cashDay,
    when: late
      ? `not scheduled: cash would be usable on ${dayText(lands!)} (${cash!.standing}), after the ${ctx.daysLeft} days left`
      : lands
        ? `${dayText(lands)}: the sale's day plus ${Math.round(cash!.span.low)}–${Math.round(cash!.span.high)} days to usable cash (${cash!.standing})`
        : 'not yet scheduled: set by days to usable cash, which the first sale measures',
    cost: 0,
    basis: cash?.standing === 'proven' ? 'EVIDENCE' : 'ASSUMPTION',
    owner: 'BRAIN',
    ownerReason: null,
    dependsOn: deliver.order,
    kill: `cash would not be usable by day ${ctx.daysLeft ?? 'the deadline'} → re-plan the payment terms (a deposit or a presale) or drop the opening`,
    execution: ctx.collect,
    executor: stepExecutor({ operation: 'COLLECT_PAYMENT', execution: ctx.collect }, ctx.capabilities),
    ...(inTime !== null ? { withinLimits: inTime } : {}),
    openings: [m.id],
    evidence: m.evidence.collect,
    stage: { stage: 'COLLECT', costSource: 'NOT_OWNERS', ...(cashDay === null ? { unscheduled } : {}) },
  });
  return steps;
}

/** What reaching a buyer costs an arrangement, as the plan's pathway for its modelled opening holds it; null when none does. Pure. */
export function arrangementReachCost(
  modelled: Pick<ModelledOpportunity, 'opportunity'> | null | undefined,
  pathways: readonly Pick<TransactionPathway, 'opportunityId' | 'acquisitionCost'>[],
): { amount: number; basis: string } | null {
  if (!modelled) return null;
  const p = pathways.find((one) => one.opportunityId === modelled.opportunity.id);
  return p && typeof p.acquisitionCost.value === 'number' ? { amount: p.acquisitionCost.value, basis: p.acquisitionCost.basis } : null;
}
