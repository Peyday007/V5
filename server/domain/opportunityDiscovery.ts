/**
 * Broad opportunity discovery (§124): the vocabulary and the pure rules.
 * Nothing here touches the network or the database.
 *
 * Discovery screens buyer populations across the NAICS index against the
 * goal's contract and combines them with the offers Brain already holds
 * evidence about. Every part of a candidate is a separate component — the
 * buyer, the problem it pays to solve, what triggers a purchase, the offer and
 * its price, who delivers it, what it costs, how buyers are reached and how
 * they pay — and each keeps its own sources, its evidence tier and what is
 * not known about it. Nothing is compatible because it sounds plausible:
 *
 *   - a buyer and an offer are combined only when the offer's own evidence is
 *     about the same industry (DIRECT), the same 4-digit industry group
 *     (COMPARABLE) or the same 3-digit subsector (COMPONENT) — the
 *     classification's own nesting is the explicit rule, and the tier says how
 *     far the evidence travelled;
 *   - a channel, a delivery method or a payment term is offered as an
 *     alternative only when some held offer's evidence shows it for buyers of
 *     the same branch;
 *   - an unknown is never favourable (invariant 39): it ranks a candidate
 *     lower and becomes its question, and it never makes one pass a screen.
 *
 * A rejection names the rule and the rows it rests on, so the next search
 * can read it; a candidate the screen cannot decide stays active with the
 * question that would decide it.
 */
import { contentWords } from './commercialKnowledge.ts';

export const COMPONENT_KINDS = ['BUYER', 'PAID_PROBLEM', 'TRIGGER', 'OFFER', 'DELIVERY', 'COST', 'CHANNEL', 'PAYMENT_TERMS'] as const;
export type ComponentKind = (typeof COMPONENT_KINDS)[number];

/** How far a component's evidence is from this exact buyer — the quant engine's tiers, in its order. */
export const COMPONENT_TIERS = ['DIRECT', 'COMPARABLE', 'COMPONENT', 'MECHANISM', 'ASSUMED', 'UNKNOWN'] as const;
export type ComponentTier = (typeof COMPONENT_TIERS)[number];

export interface ComponentSource {
  /** A published dataset figure, a gated research claim, a card fact, the opening row itself, a proved capability, or the goal contract. */
  kind: 'KNOWLEDGE_FACT' | 'CLAIM' | 'CARD_FACT' | 'OPENING' | 'CAPABILITY' | 'CONTRACT';
  ref: string;
  url?: string | null;
  observedAt?: string | null;
}

export interface Component {
  kind: ComponentKind;
  /** A structural key — never the wording: a NAICS code, a channel class, a delivery class, a normalised offer. */
  key: string;
  label: string;
  value?: number | null;
  unit?: string | null;
  tier: ComponentTier;
  /** What is not known about it, in words. Empty only when nothing material is. */
  uncertainty: string;
  sources: ComponentSource[];
}

/* ------------------------------------------------------------- tier algebra */

const TIER_RANK: Record<ComponentTier, number> = { DIRECT: 0, COMPARABLE: 1, COMPONENT: 2, MECHANISM: 3, ASSUMED: 4, UNKNOWN: 5 };
export const TIER_WEIGHT: Record<ComponentTier, number> = { DIRECT: 1, COMPARABLE: 0.6, COMPONENT: 0.35, MECHANISM: 0.2, ASSUMED: 0.1, UNKNOWN: 0 };

export function weakerTier(a: ComponentTier, b: ComponentTier): ComponentTier {
  return TIER_RANK[a] >= TIER_RANK[b] ? a : b;
}

/** A component carried to a different buyer is never stronger than the rule that carried it. */
export function carried(c: Component, compat: ComponentTier): Component {
  const tier = weakerTier(c.tier, compat);
  return tier === c.tier ? c : { ...c, tier, uncertainty: [c.uncertainty, `carried from a ${compat.toLowerCase()} population`].filter(Boolean).join('; ') };
}

/* --------------------------------------------------------- compatibility */

/**
 * Whether a buyer industry and the industries an offer's evidence is about may
 * be combined, and at which tier. The classification's nesting is the rule:
 * the same code or one inside the other is the same population (DIRECT); the
 * same 4-digit industry group is a comparable population (COMPARABLE); the
 * same 3-digit subsector shares only its broad economics (COMPONENT). Beyond
 * that nothing connects them, and nothing is invented. Pure.
 */
export function compatibility(buyerNaics: string, offerNaics: readonly string[]): { tier: ComponentTier; rule: string; via: string } | null {
  let best: { tier: ComponentTier; rule: string; via: string } | null = null;
  for (const code of offerNaics) {
    if (code.length < 3 || buyerNaics.length < 3) continue;
    let found: { tier: ComponentTier; rule: string; via: string } | null = null;
    if (buyerNaics.startsWith(code) || code.startsWith(buyerNaics)) found = { tier: 'DIRECT', rule: 'the offer’s evidence is about this industry', via: code };
    else if (buyerNaics.length >= 4 && code.length >= 4 && buyerNaics.slice(0, 4) === code.slice(0, 4)) found = { tier: 'COMPARABLE', rule: 'the same 4-digit NAICS industry group', via: code };
    else if (buyerNaics.slice(0, 3) === code.slice(0, 3)) found = { tier: 'COMPONENT', rule: 'the same 3-digit NAICS subsector', via: code };
    if (found && (!best || TIER_RANK[found.tier] < TIER_RANK[best.tier])) best = found;
  }
  return best;
}

/* ---------------------------------------------------------------- classes */

export const CHANNEL_CLASSES = ['FREELANCE_MARKETPLACE', 'PLATFORM_DIRECTORY', 'EMAIL', 'PHONE', 'COMMUNITY', 'SEARCH_ADS', 'PARTNER_REFERRAL', 'PUBLIC_TENDER', 'IN_PERSON', 'OTHER'] as const;
export type ChannelClass = (typeof CHANNEL_CLASSES)[number];

/** The class of a channel as its evidence words it, so two wordings of one channel are one alternative. Pure. */
export function channelClassOf(text: string | null | undefined): ChannelClass | null {
  const t = (text ?? '').toLowerCase();
  if (!t.trim()) return null;
  if (/\b(upwork|fiverr|freelancer\.com|peopleperhour|guru\.com|toptal|freelance marketplace)/.test(t)) return 'FREELANCE_MARKETPLACE';
  if (/\b(rfp|rfq|tender|procurement|sam\.gov|bid board|solicitation|contracts finder)/.test(t)) return 'PUBLIC_TENDER';
  if (/\b(directory|marketplace|app store|listing|partner program|certified partner|template gallery)/.test(t)) return 'PLATFORM_DIRECTORY';
  if (/\b(referral|reseller|agenc(?:y|ies)|partner(?:s|ship)?|affiliate|white[- ]label)/.test(t)) return 'PARTNER_REFERRAL';
  if (/\b(e-?mail|cold outreach|outreach|instantly|newsletter|mailing)/.test(t)) return 'EMAIL';
  if (/\b(phone|call|telemarketing|sms|text message)/.test(t)) return 'PHONE';
  if (/\b(forum|facebook group|reddit|slack|discord|community|linkedin|social|groups?)\b/.test(t)) return 'COMMUNITY';
  if (/\b(google ads|ads\b|advertis|seo|search|ppc|paid social)/.test(t)) return 'SEARCH_ADS';
  if (/\b(door|in person|trade show|walk-in|event)/.test(t)) return 'IN_PERSON';
  return 'OTHER';
}

export type DeliveryClass = 'BRAIN' | 'SUPPLIER' | 'OWNER';
export type PaymentClass = 'PREPAID' | 'ON_DELIVERY' | 'PAYOUT_HELD' | 'UNSTATED';

/** How money moves, as a payment-term text states it, and the days to usable cash it names. Pure. */
export function paymentOf(text: string | null | undefined): { class: PaymentClass; days: number | null } {
  const t = (text ?? '').toLowerCase();
  const days = (() => {
    const m = /(\d{1,3})\s*(?:business\s+)?days?\b/.exec(t);
    if (m) return Number(m[1]);
    const w = /(\d{1,2})\s*weeks?\b/.exec(t);
    return w ? Number(w[1]) * 7 : null;
  })();
  if (!t.trim()) return { class: 'UNSTATED', days: null };
  // Detect PREPAID terms, but ignore negated deposits like "no deposit".
const isPrepaid = /\b(prepaid|prepay|upfront|up-front|in advance|deposit|before (?:work|delivery)|pay first)\b/.test(t);
if (isPrepaid) {
  // If the text explicitly negates a deposit, treat as not PREPAID.
  if (/\b(no|not|without)\s+deposit\b/.test(t)) {
    // fall through to other checks
  } else {
    return { class: 'PREPAID', days };
  }
}
  if (/\b(payout|held|hold|clearing|pending period|net ?\d+)\b/.test(t)) return { class: 'PAYOUT_HELD', days };
  if (/\b(on delivery|on completion|upon completion|invoice|after delivery|when delivered|on acceptance)\b/.test(t) || days !== null) return { class: 'ON_DELIVERY', days };
  return { class: 'UNSTATED', days };
}

/**
 * An offer's structural key: its content words (stemmed, with the
 * classification's synonyms), less the words that only name its own buyer, in
 * order. "AI chat assistants for HVAC contractors" and "AI chat assistant for
 * HVAC contractor" are one offer; "AI chat assistant" sold to plumbers is the
 * same offer carried to a different buyer. Pure.
 */
export function offerKey(offer: string, buyerWords: string): string {
  const drop = new Set(contentWords(buyerWords));
  const words = [...new Set(contentWords(offer).filter((w) => !drop.has(w)))].sort();
  return words.join('-') || contentWords(offer).sort().join('-');
}

/**
 * An offer's family: what is sold, whoever buys it — the offer's own content
 * words, buyer words kept. "AI chatbot resell" carried to electricians and to
 * plumbers is one family, and so is the SCOUT opening a pass filed from it,
 * whose offer is the same words. Pure.
 */
export function offerFamily(offerLabel: string): string {
  return offerKey(offerLabel, '');
}

/** Whether two families are one offer: the same words, or every word (two or more, most of the other's) of one inside the other. Pure. */
export function sameFamily(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const wa = a.split('-');
  const wb = new Set(b.split('-'));
  const [small, large] = wa.length <= wb.size ? [wa, wb] : [b.split('-'), new Set(wa)];
  return small.length >= 2 && small.length / large.size >= 0.6 && small.every((w) => large.has(w));
}

const UNNAMED = /\b(?:not\s+yet\s+(?:named|identified|known|chosen|found)|(?:buyer|payer|client|customer)s?\s+(?:tbd|tbc|unknown|unnamed|to\s+be\s+(?:named|determined|confirmed|identified)))\b/i;
const UNNAMED_PAYER = /^(?:unknown|tbd|tbc|n\/?a|none|unnamed|various|anyone|someone)\.?$/i;

/**
 * Why an offer names nobody who pays, or null: a placeholder ("buyer not yet
 * named — …") is a search still to be made, never an offer to carry to a new
 * buyer. Pure.
 */
export function payerUnnamed(offer: Pick<HeldOffer, 'title' | 'payer' | 'offer'>): string | null {
  const payer = offer.payer.trim();
  if (!payer || UNNAMED_PAYER.test(payer)) return `no payer is named ("${payer || 'blank'}")`;
  for (const text of [offer.title, payer, offer.offer.label]) {
    const hit = UNNAMED.exec(text);
    if (hit) return `it says "${hit[0]}"`;
  }
  return null;
}

/* ------------------------------------------------------------ the inputs */

/** A buyer population a branch holds: an industry with its published figures as components. */
export interface BuyerPopulation {
  naics: string;
  label: string;
  branch: string;
  sector: string;
  /** Employer establishments as published, or null when withheld or never measured. */
  establishments: number | null;
  components: Component[];
}

/** One alternative way of delivering, reaching or being paid, from one held offer's evidence. */
export interface Alternative<K> {
  class: K;
  component: Component;
}

/** An offer Brain holds evidence about: an opening, its card facts and the industries its payer is. */
export interface HeldOffer {
  openingId: string;
  title: string;
  payer: string;
  naics: string[];
  mechanism: string;
  offer: Component;
  /** Price in cents when the card states one, and the tier of that statement. */
  priceCents: number | null;
  problem: Component | null;
  trigger: Component | null;
  cost: Component | null;
  /** Spending before any money arrives, in cents, when stated. */
  outlayCents: number | null;
  deliveries: Alternative<DeliveryClass>[];
  channels: Alternative<ChannelClass>[];
  payments: Alternative<PaymentClass>[];
  /** Days to usable cash per payment class, when stated. */
  paymentDays: Partial<Record<PaymentClass, number>>;
  /** Whether delivering it needs someone's physical presence. */
  physical: boolean;
  /** Why research refuted it, when it did; a refuted offer is never carried to another buyer. */
  refuted: string | null;
  /** Whether any of its card facts is EVIDENCE (resolves to a gated claim). */
  evidenced: boolean;
}

/** The goal's terms the screen reads. A null limit is one nobody set. */
export interface DiscoveryConstraints {
  remainingCents: number;
  daysLeft: number;
  preProofSpendCapCents: number | null;
  totalSpendCapCents: number | null;
  ownerPhysicalWork: 'FORBIDDEN' | 'ALLOWED' | 'UNSTATED';
  /** The owner's words forbid routine selling or fulfilment by the owner. */
  ownerRoutineWorkForbidden: boolean;
  /** Exclusion classes and owner's words, as `excludedBy` reads them. */
  exclusions: string[];
}

/* ---------------------------------------------------------- the outputs */

export const REJECTION_REASONS = [
  'EXCLUDED_BY_OWNER',
  'OFFER_REFUTED',
  'NO_ALLOWED_CHANNEL',
  'OWNER_PHYSICAL_WORK',
  'OWNER_ROUTINE_WORK',
  'SPEND_OVER_CAP',
  'SETTLES_AFTER_WINDOW',
  'POPULATION_TOO_SMALL',
  'PAYER_NOT_NAMED',
] as const;
export type RejectionReason = (typeof REJECTION_REASONS)[number];

export interface Rejection {
  reason: RejectionReason;
  why: string;
  /** The rows it rests on: the contract, a card fact, a published figure, the refuted opening. */
  refs: ComponentSource[];
}

export type CandidateVerdict = 'PROMISING' | 'ACTIVE' | 'REJECTED';

export interface DiscoveryCandidate {
  /** Structural identity: buyer industry, offer, delivery, channel and payment classes — never wording. */
  signature: string;
  buyer: { naics: string; label: string; branch: string; sector: string };
  offerOpeningId: string;
  offerTitle: string;
  /** The offer's family (`offerFamily`): one filing per family per goal, whoever the buyer. */
  offerFamily: string;
  compatibility: { tier: ComponentTier; rule: string; via: string };
  delivery: DeliveryClass;
  channel: ChannelClass;
  payment: PaymentClass;
  components: Component[];
  verdict: CandidateVerdict;
  rejections: Rejection[];
  /** Links not established for this buyer, weakest first: what research would have to answer. */
  unknowns: string[];
  /** The question that would decide it: its weakest link. */
  decisiveQuestion: string | null;
  /** Deals the goal would need at this price, and how many of these buyers exist. */
  dealsNeeded: number | null;
  /** Whether an answer could change the decision, as a number: 0 when the screen already decided it. */
  valueOfInformation: number;
  /** Both sides rest on something published: the buyer on a dataset figure and the offer on a gated claim. */
  sourced: boolean;
}

/* ------------------------------------------------------------ screening */

const ceilDiv = (a: number, b: number) => Math.ceil(a / b);

/** The combinations of one buyer and one compatible offer, each screened against the contract. Pure. */
export function screenCombinations(
  buyer: BuyerPopulation,
  offer: HeldOffer,
  compat: { tier: ComponentTier; rule: string; via: string },
  constraints: DiscoveryConstraints,
  excludedBy: (text: string) => string | null,
  branchChannels: readonly Alternative<ChannelClass>[],
  branchDeliveries: readonly Alternative<DeliveryClass>[],
): { candidates: DiscoveryCandidate[]; evaluated: number } {
  const contract: ComponentSource = { kind: 'CONTRACT', ref: 'goal contract' };
  const offerRef: ComponentSource = { kind: 'OPENING', ref: offer.openingId };
  const common: Rejection[] = [];
  const buyerExcluded = excludedBy(buyer.label);
  if (buyerExcluded) common.push({ reason: 'EXCLUDED_BY_OWNER', why: `the owner excluded ${buyerExcluded}, and "${buyer.label}" falls in it`, refs: [contract] });
  const offerExcluded = excludedBy(`${offer.title} ${offer.offer.label}`);
  if (offerExcluded) common.push({ reason: 'EXCLUDED_BY_OWNER', why: `the owner excluded ${offerExcluded}, and the offer "${offer.title}" falls in it`, refs: [contract, offerRef] });
  const unnamed = payerUnnamed(offer);
  if (unnamed) common.push({ reason: 'PAYER_NOT_NAMED', why: `the offer "${offer.title.slice(0, 80)}" names no payer: ${unnamed}`.slice(0, 300), refs: [offerRef] });
  if (offer.refuted) common.push({ reason: 'OFFER_REFUTED', why: `research refuted the offer it carries: ${offer.refuted}`.slice(0, 300), refs: [offerRef] });
  const cap = constraints.preProofSpendCapCents ?? constraints.totalSpendCapCents;
  if (cap !== null && offer.outlayCents !== null && offer.outlayCents > cap) {
    common.push({ reason: 'SPEND_OVER_CAP', why: `it ties up $${Math.round(offer.outlayCents / 100)} before money arrives, over the $${Math.round(cap / 100)} limit`, refs: [contract, ...(offer.cost?.sources ?? [offerRef])] });
  }
  const dealsNeeded = offer.priceCents && offer.priceCents > 0 ? ceilDiv(Math.max(1, constraints.remainingCents), offer.priceCents) : null;
  const countRefs = buyer.components.filter((c) => c.kind === 'BUYER').flatMap((c) => c.sources);
  if (dealsNeeded !== null && buyer.establishments !== null && buyer.establishments < dealsNeeded) {
    common.push({ reason: 'POPULATION_TOO_SMALL', why: `${dealsNeeded} sales at this price are needed and ${buyer.establishments} such establishments are published`, refs: [...countRefs, offerRef] });
  }

  // Alternatives: the offer's own first, then what some held offer shows working for this branch's buyers.
  const deliveries = dedupe([...offer.deliveries, ...branchDeliveries]);
  const channels = dedupe([...offer.channels, ...branchChannels]);
  const payments = offer.payments.length > 0 ? offer.payments : [{ class: 'UNSTATED' as const, component: unknownComponent('PAYMENT_TERMS', 'how these buyers pay is not stated') }];
  const out: DiscoveryCandidate[] = [];
  let evaluated = 0;
  for (const d of deliveries.length > 0 ? deliveries : [{ class: 'BRAIN' as DeliveryClass, component: unknownComponent('DELIVERY', 'who delivers is not stated') }]) {
    for (const ch of channels.length > 0 ? channels : [{ class: 'OTHER' as ChannelClass, component: unknownComponent('CHANNEL', 'how these buyers are reached is not stated') }]) {
      for (const p of payments) {
        evaluated += 1;
        const rejections = [...common];
        const channelExcluded = excludedBy(ch.component.label) ?? (ch.class === 'FREELANCE_MARKETPLACE' ? excludedBy('upwork freelance marketplace bidding') : null);
        if (channelExcluded) rejections.push({ reason: 'NO_ALLOWED_CHANNEL', why: `the owner excluded ${channelExcluded}, and this channel ("${ch.component.label.slice(0, 80)}") is one`, refs: [contract, ...ch.component.sources] });
        if (d.class === 'OWNER' && constraints.ownerRoutineWorkForbidden) rejections.push({ reason: 'OWNER_ROUTINE_WORK', why: 'the owner would deliver every sale, and the owner’s words forbid routine fulfilment by the owner', refs: [contract, ...d.component.sources] });
        if (offer.physical && d.class !== 'SUPPLIER' && constraints.ownerPhysicalWork === 'FORBIDDEN') rejections.push({ reason: 'OWNER_PHYSICAL_WORK', why: 'delivering it needs physical presence, the owner may do no physical work, and this alternative has no supplier doing it', refs: [contract, ...d.component.sources] });
        const days = offer.paymentDays[p.class] ?? null;
        if (days !== null && days > constraints.daysLeft) rejections.push({ reason: 'SETTLES_AFTER_WINDOW', why: `money is usable ${days} days after the sale and ${constraints.daysLeft} remain`, refs: [contract, ...p.component.sources] });

        const parts: Component[] = [
          ...buyer.components,
          ...[offer.offer, offer.problem, offer.trigger, offer.cost].filter((c): c is Component => !!c).map((c) => carried(c, compat.tier)),
          carried(d.component, compat.tier),
          carried(ch.component, compat.tier),
          carried(p.component, compat.tier),
        ];
        const links: { name: string; tier: ComponentTier; question: string }[] = [
          { name: 'demand', tier: compat.tier === 'DIRECT' ? (offer.trigger?.tier ?? 'UNKNOWN') : compat.tier, question: compat.tier === 'DIRECT' ? `whether ${buyer.label} are buying "${offer.offer.label}" now (a dated sign)` : `whether ${buyer.label} pay for "${offer.offer.label}" as ${offer.payer} do (${compat.rule})` },
          { name: 'price', tier: offer.priceCents ? carried(offer.offer, compat.tier).tier : 'UNKNOWN', question: `what ${buyer.label} pay for "${offer.offer.label}"` },
          { name: 'channel', tier: carried(ch.component, compat.tier).tier, question: `whether ${buyer.label} can be reached through ${ch.class.toLowerCase().replace(/_/g, ' ')} and how many reply` },
          { name: 'delivery', tier: carried(d.component, compat.tier).tier, question: d.class === 'SUPPLIER' ? `which supplier delivers "${offer.offer.label}" and at what cost` : `whether Brain's deliverable meets what ${buyer.label} accept` },
          { name: 'payment', tier: carried(p.component, compat.tier).tier, question: `when ${buyer.label} pay, and whether the money is usable inside ${constraints.daysLeft} days` },
          { name: 'volume', tier: buyer.establishments !== null ? 'DIRECT' : 'UNKNOWN', question: `how many ${buyer.label} exist` },
        ];
        const open = links.filter((l) => l.tier !== 'DIRECT').sort((a, b) => TIER_RANK[b.tier] - TIER_RANK[a.tier]);
        const rejected = rejections.length > 0;
        const headroom = dealsNeeded !== null && buyer.establishments !== null ? Math.log10(buyer.establishments / dealsNeeded) : null;
        const voi = rejected || open.length === 0 ? 0 : round(TIER_WEIGHT[compat.tier] * (1 + Math.min(4, Math.max(0, headroom ?? 0))) * (offer.priceCents ? 1 : 0.5) * (open.length / links.length));
        const sourced = buyer.components.some((c) => c.kind === 'BUYER' && c.tier === 'DIRECT' && c.sources.some((s) => s.kind === 'KNOWLEDGE_FACT')) && offer.evidenced;
        out.push({
          signature: candidateSignature(buyer.naics, offerKey(offer.offer.label, offer.payer), d.class, ch.class, p.class),
          buyer: { naics: buyer.naics, label: buyer.label, branch: buyer.branch, sector: buyer.sector },
          offerOpeningId: offer.openingId,
          offerTitle: offer.title,
          offerFamily: offerFamily(offer.offer.label),
          compatibility: compat,
          delivery: d.class,
          channel: ch.class,
          payment: p.class,
          components: parts,
          verdict: rejected ? 'REJECTED' : 'ACTIVE',
          rejections,
          unknowns: open.map((l) => `${l.name} (${l.tier.toLowerCase()})`),
          decisiveQuestion: rejected ? null : (open[0]?.question ?? null),
          dealsNeeded,
          valueOfInformation: voi,
          sourced,
        });
      }
    }
  }
  return { candidates: out, evaluated };
}

function round(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function dedupe<K>(alts: readonly Alternative<K>[]): Alternative<K>[] {
  const seen = new Map<K, Alternative<K>>();
  for (const a of alts) {
    const held = seen.get(a.class);
    if (!held || TIER_RANK[a.component.tier] < TIER_RANK[held.component.tier]) seen.set(a.class, a);
  }
  return [...seen.values()];
}

export function unknownComponent(kind: ComponentKind, uncertainty: string): Component {
  return { kind, key: 'UNKNOWN', label: 'not stated', tier: 'UNKNOWN', uncertainty, sources: [] };
}

/** The candidate's structural identity, independent of any row id or wording. Pure. */
export function candidateSignature(naics: string, offer: string, delivery: DeliveryClass, channel: ChannelClass, payment: PaymentClass): string {
  return [naics, offer, delivery, channel, payment].join('|');
}

/**
 * Keep one candidate per signature — the one with the strongest evidence —
 * so a wording variant of an offer already held, or the same offer read from
 * two openings, is one candidate. Pure.
 */
export function distinctCandidates(all: readonly DiscoveryCandidate[]): DiscoveryCandidate[] {
  const by = new Map<string, DiscoveryCandidate>();
  for (const c of all) {
    const held = by.get(c.signature);
    if (!held) by.set(c.signature, c);
    else if (TIER_RANK[c.compatibility.tier] < TIER_RANK[held.compatibility.tier] || (c.sourced && !held.sourced)) by.set(c.signature, c);
  }
  return [...by.values()];
}

/**
 * Which candidates deserve depth: the ones an answer could change, best
 * first — value of information, then the strength of the evidence carried,
 * then the buyer count. A rejected one is decided; one with nothing unknown
 * needs no research, only a sale. Pure.
 */
export function rankForDepth(candidates: readonly DiscoveryCandidate[]): DiscoveryCandidate[] {
  return candidates
    .filter((c) => c.verdict !== 'REJECTED' && c.valueOfInformation > 0)
    .sort(
      (a, b) =>
        b.valueOfInformation - a.valueOfInformation ||
        TIER_RANK[a.compatibility.tier] - TIER_RANK[b.compatibility.tier] ||
        Number(b.sourced) - Number(a.sourced) ||
        a.signature.localeCompare(b.signature),
    );
}

/** What the goal's record already holds about offer families, for `choosePromising`. */
export interface Novelty {
  /** Families (by a candidate's `offerFamily`) that may not be filed again, each with why. */
  blocked: ReadonlyMap<string, string>;
  /** Families weighed or filed before whose record has changed since: fileable, ranked after families never weighed. */
  reopened?: ReadonlySet<string>;
}

/**
 * Promote the strongest candidates — at most one per buyer industry and one
 * per offer family, so depth goes across the economy rather than into
 * variants of one idea. A candidate already filed holds its family's place (its variants are that filing again, never a second one); a
 * blocked family is not filed at all; a family never weighed outranks one
 * reopened by a changed record. Pure; mutates the verdict of those chosen.
 */
export function choosePromising(candidates: DiscoveryCandidate[], limit: number, alreadyFiled: ReadonlySet<string>, novelty: Novelty = { blocked: new Map() }): DiscoveryCandidate[] {
  const chosen: DiscoveryCandidate[] = [];
  const buyers = new Set<string>();
  const offers = new Set<string>();
  const families = new Set<string>();
  const ranked = rankForDepth(candidates);
  const reopened = novelty.reopened ?? new Set<string>();
  // Filed ones first, so they hold their places before anything new is weighed; then novel families before reopened ones.
  const order = [...ranked.filter((c) => alreadyFiled.has(c.signature)), ...ranked.filter((c) => !alreadyFiled.has(c.signature) && !reopened.has(c.offerFamily)), ...ranked.filter((c) => !alreadyFiled.has(c.signature) && reopened.has(c.offerFamily))];
  for (const c of order) {
    if (!c.sourced) continue;
    if (alreadyFiled.has(c.signature)) {
      c.verdict = 'PROMISING';
      offers.add(c.offerOpeningId);
      families.add(c.offerFamily);
      continue;
    }
    if (chosen.length >= limit) break;
    if (novelty.blocked.has(c.offerFamily)) continue;
    if (buyers.has(c.buyer.naics) || offers.has(c.offerOpeningId) || families.has(c.offerFamily)) continue;
    c.verdict = 'PROMISING';
    chosen.push(c);
    buyers.add(c.buyer.naics);
    offers.add(c.offerOpeningId);
    families.add(c.offerFamily);
  }
  return chosen;
}
