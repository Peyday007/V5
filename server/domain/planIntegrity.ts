/**
 * The integrity of a commercial plan reading: the general rules every
 * confirmed planning failure broke, checked on the plan's own structure. Pure.
 *
 * Production plan reads, 2026-11-19, each failure and the rule it broke:
 *
 *   PAYER_IS_POPULATION      "GitHub", "Dutch cleaning company De Po…" and "the
 *                            production committee's investo…" were sold to as
 *                            buyer populations. The buyers a plan's steps sell
 *                            to name a population, never one organisation.
 *   LEAD_STEPS_AGREE         The plan led with cop_8015 (a Pennsylvania
 *                            opening) while its steps read "Reach GitHub" from
 *                            arr_53ae6fed770b. Steps built from an arrangement
 *                            are built from one inside the lead the plan names,
 *                            and inside the goal's own scope (transfer test:
 *                            a "developer tools" goal's steps read "Reach
 *                            Dental practices").
 *   NO_INTERNAL_KEYS         Steps read "focus:4", "price×2.50@SMALL_TICKET",
 *                            "referral-partner>arr_53ae6fed770b", "bundle". No
 *                            text a person reads carries an internal id or key.
 *   NO_FABRICATED_FIGURE     Every step cost 0 while the model held no cost. A
 *                            stage that commits money carries the model's
 *                            figure or null (unestablished), never a written 0
 *                            — an arrangement's step or a reconstruction's
 *                            ("Sell and collect · cost 0"), whichever built it.
 *   STEPS_SCHEDULED          Collect, Deliver and Renew had no day. Every step
 *                            that is not research has a day, follows a step
 *                            that has one, or names why it cannot be scheduled.
 *                            And a plan is read in order: "Establish an offer
 *                            and a price · day 0" sat after "Run the next group
 *                            · day 12–56", depending on nothing. A step placed
 *                            after a later-dated step either names the step it
 *                            follows or is out of order.
 *   NO_CONTRADICTORY_STEPS   A transfer variant (2026-11-20) read "Bring in
 *                            "Constructed: Property managers …"" and then
 *                            "Leave out 1 opening(s) ("Constructed: Property
 *                            managers …")": one plan doing and undoing a move.
 *   NO_DUPLICATE_STEPS       Goal B's steps read `Bring in "Constructed` six
 *                            times. One move is one step: no two steps of a
 *                            plan carry the same label.
 *   PRICE_GROUNDED           A pooled $2,569 was swept over a 47× spread of
 *                            unrelated prices. A comparable price spans at most
 *                            `spreadMax`, or the price is unestablished.
 *   UNKNOWN_BECOMES_RESEARCH A goal with no portfolio raised no price research.
 *                            An unpriced lead population is in `unpriced`, the
 *                            list the goal tick sends as price research.
 *   WITHIN_LIMITS            Goal wst_7b4fcbb5 ($3,000 capital, $375 before any
 *                            money comes in) led at 6.2% reach with a $15,000
 *                            grant service the model held at "capital E 14985".
 *                            Every member of the lead fits the goal's capital
 *                            ceiling and pre-revenue limit as modelled, or
 *                            carries the cash structure (an assumption the
 *                            reading states) that brings it under them.
 *   NO_FAVOURABLE_UNKNOWN    The same grant was entered at 187.5 of capital —
 *                            the middle of what the $375 limit allows — while
 *                            the model held 14985. A member is entered at no
 *                            figure more favourable than the one the model
 *                            holds: its capital at no less than the estimate's
 *                            low bound, and an unestablished cost of one deal
 *                            not over the spending ceiling, unless a cash
 *                            structure the reading states carries it.
 *   EXECUTABLE_BY_BRAIN      Owner, 2026-11-20: production plans read
 *                            "[PERSON] Sell … through a partner", "[PERSON]
 *                            20 pre-warmed cold-email accounts … for $350"
 *                            and "[PERSON] Collect payment" — approvals and
 *                            routine labor in one word. Every step names who
 *                            performs it (`StepPerformer`, read from Brain's
 *                            registered capabilities, never from its wording)
 *                            and, apart, whether it needs the owner's
 *                            approval. A plan that would be ACCEPTED holds no
 *                            routine step the owner performs and no step no
 *                            registered capability performs, unless that step
 *                            is itself the acquisition of a capability.
 *                            Approvals are listed, never refused.
 *   STEPS_BELONG_TO_PLAN     Owner, 2026-11-20: "Every execution step must
 *                            belong to the strategy actually selected." A
 *                            production plan read "Sell X through a partner"
 *                            while X was not among the members of the
 *                            combination it adopted. A step that acts on named
 *                            openings (`IntegrityStep.openings`) acts on one
 *                            the plan names as its lead; a channel's or
 *                            partner's clone (`<id>~<lever>`) by the opening it
 *                            sells.
 *
 * Only what the reading proves is flagged. An unknown the plan states as an
 * unknown and sends to research is the honest state, never a violation; a
 * field the reading does not carry is not evidence of anything.
 */
import { namesABuyerPopulation } from './industry.ts';

export const PLAN_INTEGRITY_RULES = [
  'PAYER_IS_POPULATION',
  'LEAD_STEPS_AGREE',
  'NO_INTERNAL_KEYS',
  'NO_FABRICATED_FIGURE',
  'STEPS_SCHEDULED',
  'PRICE_GROUNDED',
  'UNKNOWN_BECOMES_RESEARCH',
  'NO_DUPLICATE_STEPS',
  'WITHIN_LIMITS',
  'NO_FAVOURABLE_UNKNOWN',
  'NO_CONTRADICTORY_STEPS',
  'EXECUTABLE_BY_BRAIN',
  'STEPS_BELONG_TO_PLAN',
] as const;
export type PlanIntegrityRule = (typeof PLAN_INTEGRITY_RULES)[number];

export interface PlanIntegrityViolation {
  rule: PlanIntegrityRule;
  detail: string;
}

/** The stage of a transaction a step built from a constructed arrangement is (`arrangementSteps`). */
export const ARRANGEMENT_STAGES = ['RESEARCH', 'REACH', 'SUPPLY_TERMS', 'OFFER', 'COLLECT', 'ORDER', 'DELIVER', 'REPEAT'] as const;
export type ArrangementStage = (typeof ARRANGEMENT_STAGES)[number];

/**
 * Where a step's cost comes from. MODEL — the figure the plan's model (or the
 * arrangement's stress test) holds for that stage; NOT_OWNERS — 0, because
 * the buyers, the supplier or an earlier order pays it; NOT_SPENT — 0, because
 * the stage moves no money (research, asking for terms); NONE_HELD — null,
 * the model holds no cost for the stage.
 */
export type StepCostSource = 'MODEL' | 'NOT_OWNERS' | 'NOT_SPENT' | 'NONE_HELD';

/** Why a step has no day, when its builder could not schedule it. */
export type UnscheduledReason = 'NO_MODEL_DAYS' | 'AFTER_DEADLINE' | 'TERMS_CONFLICT';

/**
 * Who performs a step (the owner's order, 2026-11-20). BRAIN — one of Brain's
 * own operations through a capability the registry declares; PROVIDER — a
 * supplier or partner does the work, Brain doing its own part through a
 * declared capability; OWNER — the plan gives the work to the owner;
 * CAPABILITY_MISSING — no registered capability performs it, so it is
 * something to acquire, never something Brain is assumed to do;
 * NOT_ESTABLISHED — the work itself is not specified (what the buyers pay for
 * has not been named), so nobody can be said to perform it and nothing is
 * read from the registry for it (production 2026-11-21, plan read
 * 44874080198: "what homeowner pay for (not yet specified)" read as performed
 * by Brain's deliverable renderers).
 */
export type StepPerformer = 'BRAIN' | 'PROVIDER' | 'OWNER' | 'CAPABILITY_MISSING' | 'NOT_ESTABLISHED';

/** What the integrity check reads of a step's executor record. */
export interface IntegrityExecutor {
  performedBy: StepPerformer;
  /** The operation it is, in the closed vocabulary (`STEP_OPERATIONS`). */
  operation: string;
  /** Recurring or operational work (each buyer, each deal, each period), not a one-off decision or setup. */
  routine: boolean;
  /** Set when the step is itself the acquisition of a capability (sending capacity, an integration). */
  acquisition: boolean;
  /** What must be acquired before it can be performed: empty unless CAPABILITY_MISSING. */
  acquire: readonly string[];
}

/** The stages that commit money or effort the model could price: a written 0 there is a figure, and needs a source. */
const MONEY_STAGES: ReadonlySet<ArrangementStage> = new Set(['REACH', 'OFFER', 'COLLECT', 'ORDER', 'DELIVER', 'REPEAT']);

export interface IntegrityStep {
  order: number;
  label: string;
  detail: string;
  cost: number | null;
  startDay: { low: number; high: number } | null;
  dependsOn: number | null;
  kind: 'RESEARCH' | 'VALIDATE' | 'EXECUTE';
  /** Set on a step built from a constructed arrangement. */
  arrangementKey?: string | null;
  /** The stage of a transaction the step is, and where its cost comes from: set by whichever builder made it (an arrangement's, a reconstruction's, a sale). */
  stage?: ArrangementStage | null;
  costSource?: StepCostSource | null;
  unscheduled?: UnscheduledReason | null;
  /** Who performs it (`PlanStep.executor`); absent on a step whose builder recorded none, which proves nothing. */
  executor?: IntegrityExecutor | null;
  /**
   * The openings the step acts on, by id, where its builder named them (a
   * reconstruction's move on one opening: its clone, the opening it brings in,
   * the opening its scope names). Absent or empty: a step on the plan as a
   * whole, which proves nothing about its members.
   */
  openings?: readonly string[] | null;
}

/** How the price of the arrangement a plan's steps sell was read. */
export interface IntegrityLeadPrice {
  /**
   * OWN — a figure for these buyers (evidence, their own reconstruction);
   * COMPARABLE — swept across other buyers' published prices; VARIABLE — the
   * price is the decision variable over an observed cost; UNPRICED — nothing
   * prices it, so the price is a research question.
   */
  basis: 'OWN' | 'COMPARABLE' | 'VARIABLE' | 'UNPRICED';
  /** p90/p10 of the comparable prices it was swept over (COMPARABLE only). */
  spread: number | null;
}

export interface PlanIntegrityInput {
  /** The ids the plan names as its lead: the acceptance's candidate (or accepted plan), else its best combination. */
  leadIds: readonly string[];
  /** The prefix a constructed arrangement's id carries in `leadIds` (`arr_`). */
  arrangementIdPrefix: string;
  steps: readonly IntegrityStep[];
  /** The constructed arrangement the plan leads with, when it has one. */
  lead: { arrangementKey: string; buyers: string; population: string; price: IntegrityLeadPrice; inScope?: boolean } | null;
  /** The populations the reading sends as price research (`reading.unpriced`). */
  unpriced: readonly { population: string }[];
  /** Other text a person reads: the summary, the acceptance's sentence and labels, the next test. */
  texts: readonly { where: string; text: string }[];
  /** The widest p90/p10 a comparable price may span (`COMPARABLE_SPREAD_MAX`). */
  spreadMax: number;
  /** The goal's own capital limits, as the reading's portfolio holds them (major units); absent when the reading holds none. */
  limits?: { capitalCeiling: number | null; beforeProof: number | null; spendCeiling?: number | null } | null;
  /**
   * Each member of the lead the plan names: the lowest the model holds it
   * ties up at its start (null when it holds no figure), and the cash
   * structure that carries it over a limit, when the reading holds one.
   */
  members?: readonly IntegrityMember[];
  /** The acceptance's status: EXECUTABLE_BY_BRAIN binds a plan that would be ACCEPTED. */
  status?: string | null;
}

export interface IntegrityMember {
  title: string;
  capitalLow: number | null;
  cashStructure: string | null;
  /** The capital the plan's model entered it at (`DemandEstimate.capitalAtStart`), when the reading holds it. */
  capitalEntered?: number | null;
  /** The lowest the model holds one deal costs directly, when that cost is not established; null when established or not held. */
  unestablishedCostLow?: number | null;
}

/**
 * Internal ids and keys a person must never read: an entity id (`arr_`, `cop_`,
 * `opp_`, `wst_` followed by its hex or word id), a reconstruction key
 * (`focus:4`), a price change key (`×2.50@SMALL_TICKET`), a partner key
 * (`>arr_…`). A closed set of shapes, never a reading of the prose.
 */
const INTERNAL_KEY: readonly { what: string; re: RegExp }[] = [
  { what: 'an internal id', re: /\b(?:arr|cop|opp|wst)_[0-9a-z]{4,}\b/i },
  { what: 'a reconstruction key', re: /\b[a-z][a-z-]*:\d+\b/ },
  { what: 'a price change key', re: /×\s*\d+(?:\.\d+)?\s*@/ },
  { what: 'a partner key', re: />\s*arr_/ },
  // A reasoning move's scope token as written into its key (production, 2026-11-18: "Raise price ×4.00 on 4 opening(s) (ALL)").
  { what: 'a scope key', re: /\((?:ALL|OUTREACH|SMALL_TICKET|LARGE_TICKET|FAST_CASH|SLOW_CASH|TOP|REST)\)/ },
];
/** Step labels compare without differences in case or spacing. */
export function stepLabelKey(label: string): string {
  return label.replace(/\s+/g, ' ').trim().toLowerCase();
}

/** A label that is a bare lower-case identifier ("bundle", "deposit", "referral-partner") is a key, not a title. */
const BARE_KEY_LABEL = /^[a-z][a-z0-9]*(?:[-_][a-z0-9]+)*$/;

export function internalKeyIn(text: string): string | null {
  for (const one of INTERNAL_KEY) {
    const hit = one.re.exec(text);
    if (hit) return `${one.what} "${hit[0]}"`;
  }
  return null;
}

const clip = (text: string, n = 80) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

export function planIntegrity(input: PlanIntegrityInput): { violations: PlanIntegrityViolation[] } {
  const violations: PlanIntegrityViolation[] = [];
  const add = (rule: PlanIntegrityRule, detail: string) => violations.push({ rule, detail });
  const fromArrangement = input.steps.filter((s) => s.arrangementKey);
  const stepKeys = [...new Set(fromArrangement.map((s) => s.arrangementKey!))];
  const leadsSteps = !!input.lead && fromArrangement.length > 0 && stepKeys.includes(input.lead.arrangementKey);

  // PAYER_IS_POPULATION: the buyers the steps sell to.
  if (input.lead && leadsSteps && !namesABuyerPopulation(input.lead.buyers)) {
    add('PAYER_IS_POPULATION', `the steps sell to "${clip(input.lead.buyers)}", which names one organisation or no buyer, not a population`);
  }

  // LEAD_STEPS_AGREE: steps built from an arrangement come from one the plan names as its lead.
  const named = new Set(input.leadIds);
  for (const key of stepKeys) {
    if (input.lead && key !== input.lead.arrangementKey) add('LEAD_STEPS_AGREE', `steps are built from arrangement ${key}, not from the plan's leading arrangement ${input.lead.arrangementKey}`);
    else if (named.size > 0 && !named.has(`${input.arrangementIdPrefix}${key}`)) {
      add('LEAD_STEPS_AGREE', `steps are built from arrangement ${key}, which is not in the lead the plan names (${[...named].slice(0, 4).join(', ')})`);
    }
  }

  // A lead outside the goal's own scope (its one industry, its recurring unit) is no lead of this goal's.
  if (input.lead && leadsSteps && input.lead.inScope === false) {
    add('LEAD_STEPS_AGREE', `the steps sell "${clip(input.lead.buyers)}" (arrangement ${input.lead.arrangementKey}), which is outside the goal's own scope`);
  }

  // NO_INTERNAL_KEYS: every label and detail a person reads.
  for (const s of input.steps) {
    const hit = internalKeyIn(s.label) ?? internalKeyIn(s.detail);
    if (hit) add('NO_INTERNAL_KEYS', `step ${s.order} ("${clip(s.label, 60)}") carries ${hit}`);
    else if (BARE_KEY_LABEL.test(s.label.trim())) add('NO_INTERNAL_KEYS', `step ${s.order} is titled with the key "${s.label}"`);
  }
  for (const t of input.texts) {
    const hit = internalKeyIn(t.text);
    if (hit) add('NO_INTERNAL_KEYS', `${t.where} carries ${hit}`);
  }

  // NO_FABRICATED_FIGURE: a number on a stage that commits money needs a source, whoever built the step.
  for (const s of input.steps.filter((one) => one.stage)) {
    if (s.cost === null) continue;
    const money = s.stage ? MONEY_STAGES.has(s.stage) : false;
    if (s.costSource === 'NONE_HELD' || (money && (!s.costSource || s.costSource === 'NOT_SPENT'))) {
      add('NO_FABRICATED_FIGURE', `step ${s.order} ("${clip(s.label, 60)}") states a cost of ${s.cost} that the model does not hold`);
    }
  }

  // STEPS_SCHEDULED: a day, a scheduled predecessor, or a stated reason why not.
  const byOrder = new Map(input.steps.map((s) => [s.order, s]));
  for (const s of input.steps) {
    if (s.kind === 'RESEARCH' || s.startDay || s.unscheduled) continue;
    const before = s.dependsOn !== null ? byOrder.get(s.dependsOn) : undefined;
    if (before?.startDay) continue;
    add('STEPS_SCHEDULED', `step ${s.order} ("${clip(s.label, 60)}") has no day, follows no scheduled step, and states no reason it cannot be scheduled`);
  }
  // ...and read in order: a step after a later-dated one names the step it follows, or it is out of order.
  const ordered = [...input.steps].sort((a, b) => a.order - b.order);
  for (const [at, s] of ordered.entries()) {
    if (!s.startDay || s.dependsOn !== null) continue;
    const later = ordered.slice(0, at).filter((p) => p.startDay && p.startDay.low > s.startDay!.low).sort((a, b) => b.startDay!.low - a.startDay!.low)[0];
    if (later) add('STEPS_SCHEDULED', `step ${s.order} ("${clip(s.label, 60)}", day ${s.startDay.low}) comes after step ${later.order} ("${clip(later.label, 60)}", day ${later.startDay!.low}) and names no step it follows: it is out of order`);
  }

  // NO_DUPLICATE_STEPS: one move is one step.
  const seen = new Map<string, number>();
  for (const s of ordered) {
    const label = stepLabelKey(s.label);
    const first = seen.get(label);
    if (first !== undefined) add('NO_DUPLICATE_STEPS', `step ${s.order} repeats the label of step ${first} ("${clip(s.label, 60)}")`);
    else seen.set(label, s.order);
  }

  // NO_CONTRADICTORY_STEPS: a plan never brings in an opening and leaves the same opening out.
  const quotedIn = (text: string): string[] => [...text.matchAll(/["“]([^"”]{8,})["”]/g)].map((m) => m[1]!.trim().toLowerCase());
  const broughtIn = new Map<string, number>();
  for (const s of ordered) if (/^bring in\b/i.test(s.label)) for (const q of quotedIn(`${s.label} ${s.detail ?? ''}`)) if (!broughtIn.has(q)) broughtIn.set(q, s.order);
  for (const s of ordered) {
    if (!/^leave out\b/i.test(s.label)) continue;
    const hit = quotedIn(`${s.label} ${s.detail ?? ''}`).find((q) => broughtIn.has(q));
    if (hit) add('NO_CONTRADICTORY_STEPS', `step ${s.order} ("${clip(s.label, 60)}") leaves out "${clip(hit, 60)}", which step ${broughtIn.get(hit)} brings in`);
  }

  // PRICE_GROUNDED and UNKNOWN_BECOMES_RESEARCH: the price of the arrangement the steps sell.
  if (input.lead && leadsSteps) {
    const p = input.lead.price;
    if (p.basis === 'COMPARABLE' && p.spread !== null && p.spread > input.spreadMax * (1 + 1e-9)) {
      add('PRICE_GROUNDED', `the price of "${clip(input.lead.buyers)}" is swept across comparable prices spanning ${Math.round(p.spread * 10) / 10}×, wider than the ${input.spreadMax}× a comparable price may span`);
    }
    if (p.basis === 'UNPRICED' && !input.unpriced.some((u) => u.population === input.lead!.population)) {
      add('UNKNOWN_BECOMES_RESEARCH', `nothing prices "${clip(input.lead.buyers)}", and no price research is raised for that population`);
    }
  }
  // WITHIN_LIMITS: every member of the lead fits the goal's capital as modelled, or carries a cash structure that does.
  const limits = input.limits ?? null;
  const caps: Array<[number, string]> = [];
  if (limits?.capitalCeiling != null) caps.push([limits.capitalCeiling, 'capital ceiling']);
  if (limits?.beforeProof != null) caps.push([limits.beforeProof, 'limit before any money comes in']);
  for (const m of input.members ?? []) {
    if (m.capitalLow === null || m.cashStructure) continue;
    const broken = caps.filter(([limit]) => m.capitalLow! > limit + 1e-9);
    if (broken.length > 0) {
      add('WITHIN_LIMITS', `"${clip(m.title, 60)}" ties up at least ${Math.round(m.capitalLow)} at its start as modelled, more than the goal's ${broken.map(([limit, what]) => `${what} of ${Math.round(limit)}`).join(' and ')}, and carries no cash structure that brings it under them`);
    }
  }
  // NO_FAVOURABLE_UNKNOWN: a member entered at a figure more favourable than the one the model holds.
  for (const m of input.members ?? []) {
    if (m.cashStructure) continue;
    if (m.capitalLow !== null && m.capitalEntered != null && m.capitalEntered < m.capitalLow - 1e-6) {
      add('NO_FAVOURABLE_UNKNOWN', `"${clip(m.title, 60)}" is entered at ${Math.round(m.capitalEntered)} of capital while the model holds at least ${Math.round(m.capitalLow)}: an unknown read in the plan's favour`);
    }
    const spend = limits?.spendCeiling ?? null;
    if (spend !== null && m.unestablishedCostLow != null && m.unestablishedCostLow > spend + 1e-9) {
      add('NO_FAVOURABLE_UNKNOWN', `"${clip(m.title, 60)}" costs at least ${Math.round(m.unestablishedCostLow)} a deal as modelled, not established, more than the ${Math.round(spend)} the goal may spend in all`);
    }
  }
  // EXECUTABLE_BY_BRAIN: a plan that would be accepted gives the owner no routine work, and assumes no capability nobody registered.
  if (input.status === 'ACCEPTED') {
    for (const s of ordered) {
      const e = s.executor;
      if (!e || e.acquisition) continue;
      if (e.performedBy === 'OWNER' && e.routine) {
        add('EXECUTABLE_BY_BRAIN', `step ${s.order} ("${clip(s.label, 60)}") gives the owner routine work (${e.operation.toLowerCase().replace(/_/g, ' ')}): name the Brain operation or provider that performs it, or acquire one`);
      } else if (e.performedBy === 'CAPABILITY_MISSING') {
        add('EXECUTABLE_BY_BRAIN', `step ${s.order} ("${clip(s.label, 60)}") needs what no registered capability performs (${e.acquire.join('; ') || e.operation}), and is not a step that acquires it`);
      } else if (e.performedBy === 'NOT_ESTABLISHED') {
        add('EXECUTABLE_BY_BRAIN', `step ${s.order} ("${clip(s.label, 60)}") is work nobody has specified, so no performer is established: specify it before the plan is accepted`);
      }
    }
  }
  // STEPS_BELONG_TO_PLAN: a step on named openings acts on one of the lead's (a clone by the opening it sells).
  if (input.leadIds.length > 0) {
    const sold = (id: string) => (id.indexOf('~') > 0 ? id.slice(0, id.indexOf('~')) : id);
    const lead = new Set(input.leadIds.map(sold));
    for (const s of ordered) {
      const acts = s.openings ?? [];
      if (acts.length === 0 || acts.some((id) => lead.has(sold(id)))) continue;
      add('STEPS_BELONG_TO_PLAN', `step ${s.order} ("${clip(s.label, 60)}") acts on ${acts.map(sold).slice(0, 3).join(', ')}, outside the openings the plan names as its lead (${[...lead].slice(0, 4).join(', ')})`);
    }
  }
  return { violations };
}
