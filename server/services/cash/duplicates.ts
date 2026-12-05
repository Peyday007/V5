/**
 * One opening, one piece of work.
 *
 * Discovery asks broad questions, and several rounds read the same published
 * request: production held three openings for one St. Louis RFP, each harvested
 * from its own claim, each owed its own deep dive. The unique index on
 * `(project, source_claim_id)` stops one claim becoming two openings and cannot
 * see two claims about one opening.
 *
 * The identity is read from rows rather than from prose: the claim's own
 * canonical source URL, reduced to what addresses the document, together with
 * the claim's own declared `opportunity_signal`. Two claims citing the same
 * document as the same kind of opening are one opening. Titles are never
 * compared — a similarity threshold nobody can audit would weld two different
 * openings together, and an invented match is worse than a second row a person
 * can see (§37).
 *
 * The cost is stated rather than hidden: one listing page that publishes
 * several distinct requests reads as one opening here. The second row is kept,
 * linked and visible, never deleted, and clearing `duplicate_of_id` undoes it.
 */

import {
  listNeeds,
  listOpportunities,
  markOpportunityDuplicate,
  markOpportunitySameOffering,
  openingsWithSourceUrl,
  releaseDuplicatesOfArchived,
  setOpportunityExpiryIfUnset,
} from '../../repos/cashPortfolio.ts';
import { recordCashEvent } from '../../repos/cashMode.ts';
import { closeNeed } from './needs.ts';
import type { CashOpportunity, OpportunitySignal } from '../../domain/types.ts';
import { OPENING_FAMILY } from '../../domain/opportunitySignals.ts';
import { canonical } from '../goals/planSet.ts';

const BRAIN = 'BRAIN';


/**
 * Query parameters that name a visitor rather than a document. Deliberately
 * not `ref` or `source`: on procurement sites those are the document id.
 */
const TRACKING = /^(utm_[a-z]+|gclid|fbclid|mc_cid|mc_eid)$/i;

/**
 * What addresses the document: scheme-less, host lower-cased without `www.`,
 * no fragment, no tracking parameters, no trailing slash. Null for anything
 * that is not an http(s) URL, which then matches nothing.
 */
export function openingSourceKey(url: string | null | undefined): string | null {
  if (!url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const kept = [...parsed.searchParams.entries()]
    .filter(([name]) => !TRACKING.test(name))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const query = kept.length
    ? `?${kept.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')}`
    : '';
  const path = parsed.pathname.replace(/\/+$/, '') || '/';
  return `${host}${path}${query}`;
}

/** The claim's own words, which may establish which document it is about. */
export interface OpeningEvidence {
  claim?: string | null;
  title?: string | null;
  excerpt?: string | null;
  locator?: string | null;
}

/**
 * A procurement reference: the kind of solicitation, then its number.
 *
 * The number must carry a digit, and either an explicit marker (`No.`, `#`,
 * `Number`) or a shape a year cannot have — letters with digits, or a hyphen —
 * so "Bid 2026" is not read as a reference. Matched case-sensitively on the
 * kind's capitals, because "bid" and "rfp" in a sentence are ordinary words.
 */
const REFERENCE =
  /\b(?:RFQ|RFP|RFI|RFB|IFB|ITB|Bid|Solicitation|Tender|Contract)\s*(No\.?|Number|#)?\s*[:#]?\s*([A-Z0-9][A-Z0-9-]{2,}[A-Z0-9])\b/g;

function references(text: string): string[] {
  const out: string[] = [];
  for (const match of text.matchAll(REFERENCE)) {
    const marker = match[1];
    const token = match[2]!;
    if (!/\d/.test(token)) continue;
    const shaped = /[A-Z]/i.test(token) && /\d/.test(token);
    if (!marker && !shaped && !token.includes('-')) continue;
    out.push(token.toUpperCase().replace(/-+/g, '-'));
  }
  return out;
}

function hostOf(key: string): string {
  return key.split(/[/?]/, 1)[0]!;
}

/**
 * Which document an opening is about, where the claim's own evidence says so
 * (RES-5).
 *
 * An index page and the document it links to were two keys, so the same RFQ
 * found through each became two openings and both were dived. Two kinds of
 * evidence identify the document, and both must be on the source's own host:
 *
 * 1. exactly one procurement reference (`RFQ #09-11-26-39DPA`) in the claim,
 *    its source title or its excerpt — the reference is the document's
 *    identity whichever page it was read on;
 * 2. otherwise, exactly one other URL on the same host in the excerpt or the
 *    locator — the index claim naming the document it describes.
 *
 * Anything else — no reference, two references, links to two documents, a
 * link to another host — is no evidence, and the source key stands. Titles are
 * never compared and a shared publisher, index page or buyer joins nothing:
 * two different requests on one listing page now read as two openings when
 * each claim names its own reference, which is the opposite of a merge.
 */
export function canonicalDocumentKey(
  url: string | null | undefined,
  evidence: OpeningEvidence = {},
): string | null {
  const source = openingSourceKey(url);
  if (!source) return null;
  const host = hostOf(source);

  const words = [evidence.claim, evidence.title, evidence.excerpt]
    .filter((one): one is string => typeof one === 'string')
    .join(' \n ');
  const refs = [...new Set(references(words))];
  if (refs.length === 1) return `${host}#ref:${refs[0]}`;
  if (refs.length > 1) return source;

  const linked = new Set<string>();
  for (const text of [evidence.excerpt, evidence.locator]) {
    for (const match of (text ?? '').matchAll(/https?:\/\/[^\s"'<>)\]]+/g)) {
      const key = openingSourceKey(match[0].replace(/[.,;:]+$/, ''));
      if (key && key !== source && hostOf(key) === host) linked.add(key);
    }
  }
  if (linked.size === 1) return [...linked][0]!;
  return source;
}

function identity(
  url: string | null,
  signal: OpportunitySignal | null,
  evidence: OpeningEvidence = {},
): string | null {
  const key = canonicalDocumentKey(url, evidence);
  return key && signal ? `${OPENING_FAMILY[signal]}|${key}` : null;
}

interface Opening {
  opportunity: CashOpportunity;
  hasWork: boolean;
}

/**
 * The order a survivor is chosen in: dived further first, then one somebody
 * has already answered or asked something on (the guarded write would refuse
 * to mark it anyway), then oldest, then id.
 */
function survivorFirst(a: Opening, b: Opening): number {
  const x = a.opportunity;
  const y = b.opportunity;
  if (x.validationRounds !== y.validationRounds) return y.validationRounds - x.validationRounds;
  if (a.hasWork !== b.hasWork) return a.hasWork ? -1 : 1;
  if (x.createdAt !== y.createdAt) return x.createdAt < y.createdAt ? -1 : 1;
  return x.id < y.id ? -1 : 1;
}

async function identities(projectId: string): Promise<Map<string, Opening[]>> {
  const groups = new Map<string, Opening[]>();
  for (const { opportunity, sourceUrl, hasWork, evidence } of await openingsWithSourceUrl(
    projectId,
  )) {
    const key = identity(sourceUrl, opportunity.opportunitySignal, evidence);
    if (!key) continue;
    const group = groups.get(key) ?? [];
    group.push({ opportunity, hasWork });
    groups.set(key, group);
  }
  return groups;
}

/**
 * The live opening an about-to-be-harvested claim would duplicate, if any.
 * Asked before the row is written so a new duplicate is never dived at all.
 */
export async function existingOpeningFor(input: {
  projectId: string;
  sourceUrl: string | null;
  signal: OpportunitySignal | null;
  evidence?: OpeningEvidence;
}): Promise<CashOpportunity | null> {
  const key = identity(input.sourceUrl, input.signal, input.evidence);
  if (!key) return null;
  const groups = await identities(input.projectId);
  const group = (groups.get(key) ?? []).filter((one) => !one.opportunity.duplicateOfId);
  return group.sort(survivorFirst)[0]?.opportunity ?? null;
}

/**
 * Link every later record of an opening to its survivor.
 *
 * Derived on the tick rather than hooked to the harvest, so it reaches the
 * openings already written. Idempotent: the guarded write marks a row once and
 * never marks one whose dive has started.
 */
export async function markDuplicateOpenings(projectId: string): Promise<string[]> {
  await releaseDuplicatesOfArchived(projectId);
  const marked = await markSameDocument(projectId);
  marked.push(...(await markSameOffering(projectId)));
  return marked;
}

async function markSameDocument(projectId: string): Promise<string[]> {
  const groups = await identities(projectId);
  const marked: string[] = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const ordered = [...group].sort(survivorFirst).map((one) => one.opportunity);
    const survivor = ordered.find((one) => !one.duplicateOfId) ?? ordered[0]!;
    /*
     * The opening's closing date, wherever one of its records carries it. The
     * earliest, because reading a later one would keep a closed opening
     * looking open; and only into an empty column, so a person's value stands.
     * The cost is stated: where one listing page carried two genuinely
     * different requests and they were joined, the earlier request's date
     * reaches the survivor. Undone by setting the survivor's date by hand.
     */
    const dated = ordered
      .map((one) => one.expiresAt)
      .filter((at): at is string => typeof at === 'string' && /^\d{4}-\d{2}-\d{2}/.test(at))
      .sort();
    if (dated[0] && !survivor.expiresAt) await setOpportunityExpiryIfUnset(survivor.id, dated[0]);
    for (const other of ordered) {
      if (other.id === survivor.id || other.duplicateOfId) continue;
      if (!(await markOpportunityDuplicate(other.id, survivor.id))) continue;
      marked.push(other.id);
      await withdrawOpenNeeds(projectId, other.id, survivor.id);
      await recordCashEvent({
        projectId,
        opportunityId: other.id,
        kind: 'CASH_OPPORTUNITY_DUPLICATE',
        actorRef: 'BRAIN',
        summary: `A second record of "${survivor.title.slice(0, 80)}": same source, same kind of opening.`,
        detail: { duplicateOf: survivor.id, claimId: other.sourceClaimId },
      });
    }
  }
  return marked;
}

/* ------------------------------------------------------------------ */
/* One offering                                                        */
/* ------------------------------------------------------------------ */

/**
 * The words of who pays and of what they pay for, as the planner already
 * compares them (`canonical`, planSet.ts: case, punctuation, word order,
 * filler and plural endings removed). Null where the card does not state both,
 * or states either in fewer than two words — "landlords" or "bookkeeping"
 * alone names a market, not an offering.
 */
export function offeringTokens(card: { payer: string | null; offerScope: string | null }): { payer: string[]; offer: string[] } | null {
  const payer = cardWords(card.payer, false);
  const offer = cardWords(card.offerScope === null ? null : withoutRoute(card.offerScope), true);
  return payer.length >= 2 && offer.length >= 2 ? { payer, offer } : null;
}

/**
 * One name for one thing (glass ball M2, 2026-12-05). Route proposals are worded by a model, so one offering arrived
 * as "GBP optimization", "Google Business Profile optimization" and "Google My Business optimisation", and one buyer
 * population as "Philly landlords" and "Philadelphia landlords": containment cannot see an abbreviation. This is a
 * fixed, listed table — each entry a spelling of one name, never a judgment that two different things are alike —
 * so a person can check a join from the two rows and this list.
 */
const SPELLINGS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bgoogle my business\b/gi, 'google business profile'],
  [/\b(?:gbp|gmb)\b/gi, 'google business profile'],
  [/\bphilly\b/gi, 'Philadelphia'],
  [/\bnyc\b/gi, 'New York City'],
  [/\bccrs?\b/gi, 'consumer confidence report'],
  [/\bseo\b/gi, 'search engine optimization'],
  [/\bhoa\b/gi, 'homeowners association'],
  [/\boptimisation\b/gi, 'optimization'],
];

/**
 * How many or how often, never what: read on the OFFER only. "One report", "one-time GBP optimization" and "monthly
 * report" name the same deliverable as "report" and "GBP optimization", so a count or a cadence neither makes two
 * offerings different nor, alone beside one word, makes a card name an offering ("one report" is a market of reports,
 * like "bookkeeping"). Stripped as phrases where they are a count or a cadence, never as bare words: "one-time"
 * anywhere, a leading "one", "a single" or "each", and a cadence adjective. The payer is never stripped: it carries
 * places and names ("New York", "New Jersey", "One Medical", "Time Warner", "Monthly Review"), and "new", "per" or
 * "time" alone is never read as a count (merge judge on #1654: "New York landlords" must not join "York landlords").
 */
const OFFER_QUANTITY: ReadonlyArray<RegExp> = [/\bone[\s-]+time\b/gi, /^\s*(?:one|a\s+single|single|each)\b/i, /\b(?:monthly|weekly|daily|annual|yearly|quarterly)\b/gi];

/**
 * A place or a name is one word to identity (merge judge on #1654). Containment reads a narrower wording as the same
 * buyers ("Philadelphia landlords" within "Philadelphia rental landlords"), so a name split into words would let a
 * part of it stand for the whole: "York landlords" inside "New York landlords", "Jersey" inside "New Jersey",
 * "Medical clinics" inside "One Medical clinics". In a payer, a run of two or more capitalised words ("New York",
 * "Time Warner", "One Medical", "Per Scholas") and a place prefix with the word after it, in any case ("new york",
 * "san diego", "st louis"), are joined into one token, so neither half matches anything but the whole.
 */
const PLACE_PREFIX = /\b(new|north|south|east|west|san|santa|los|las|st|saint|fort|port|el|la|le|des|baton|grand|palm|salt|sioux|cedar|rhode)\s+([a-z][a-z'-]*)/gi;
const CAPITALISED_RUN = /\b[A-Z][\w'&.-]*(?:\s+[A-Z][\w'&.-]*)+/g;

function namesJoined(text: string): string {
  return text.replace(CAPITALISED_RUN, (run) => run.replace(/[^A-Za-z0-9]+/g, '').toLowerCase()).replace(PLACE_PREFIX, (_, a: string, b: string) => `${a}${b}`.toLowerCase());
}

/**
 * A card column's words as identity reads them: spelled out and canonical. An offer is also read without its count
 * and cadence (`OFFER_QUANTITY`); a payer never is, and its places and names are single tokens (`namesJoined`).
 */
function cardWords(text: string | null, offer: boolean): string[] {
  if (!text || !text.trim()) return [];
  const spelled = spelledOut(text);
  const read = offer ? OFFER_QUANTITY.reduce((out, pattern) => out.replace(pattern, ' '), spelled) : namesJoined(spelled);
  return canonical(read).split(' ').filter((w) => w.length > 0);
}

function spelledOut(text: string): string {
  return SPELLINGS.reduce((out, [pattern, name]) => out.replace(pattern, name), text);
}

/**
 * The deliverable without the route it is sold or fulfilled through: "GBP optimization via Paige" and "GBP
 * optimization via Upwork" are one offering reached two ways — the channel is a link of the plan, not what the buyer
 * pays for. Only an explicit "via" or "through" ends the deliverable; anything else is read as written.
 */
function withoutRoute(offer: string): string {
  return offer.replace(/\s+(?:via|through)\s.*$/i, '');
}

function within(a: readonly string[], b: ReadonlySet<string>): boolean {
  return a.every((w) => b.has(w));
}

/**
 * Whether two cards state one offering: the same buyers paying for the same
 * thing, read from the card's own `payer` and `offer_scope` columns — never
 * its title — where one card's words for each are all among the other's
 * ("Philadelphia landlords" within "Philadelphia rental landlords"; "lead-safe
 * certification" within "lead-safe certification booking"). Containment
 * rather than a similarity score: a rule a person can check from the two rows,
 * which a narrower card always passes and a different buyer or deliverable
 * never does. Pure.
 */
export function sameOffering(
  a: { payer: string | null; offerScope: string | null; currency: string },
  b: { payer: string | null; offerScope: string | null; currency: string },
): boolean {
  if (a.currency !== b.currency) return false;
  const x = offeringTokens(a);
  const y = offeringTokens(b);
  if (!x || !y) return false;
  return contained(x.payer, y.payer) && contained(x.offer, y.offer);
}

function contained(p: readonly string[], q: readonly string[]): boolean {
  const [small, large] = p.length <= q.length ? [p, q] : [q, p];
  return within(small, new Set(large));
}

/**
 * Whether two cards sell to one buyer population, whatever each sells it (`sameOffering`'s buyer half): two legs that
 * do are not independent — one refusal, one saturated inbox, one market that does not buy takes both — so a
 * combination that keeps both states it (glass ball M3). Pure.
 */
export function sameBuyers(a: { payer: string | null; offerScope: string | null; currency: string }, b: { payer: string | null; offerScope: string | null; currency: string }): boolean {
  if (a.currency !== b.currency) return false;
  const x = cardWords(a.payer, false);
  const y = cardWords(b.payer, false);
  return x.length >= 2 && y.length >= 2 && contained(x, y);
}

/** The groups of live, unlinked openings that state one offering (`sameOffering`, closed transitively). Pure. */
export function offeringGroups<T extends { id: string; payer: string | null; offerScope: string | null; currency: string }>(openings: readonly T[]): T[][] {
  const read = openings.map((one) => ({ one, tokens: offeringTokens(one) })).filter((r) => r.tokens !== null);
  // Only openings that share a card's rarest offer word can contain it or be contained by it.
  const frequency = new Map<string, number>();
  for (const r of read) for (const w of new Set(r.tokens!.offer)) frequency.set(w, (frequency.get(w) ?? 0) + 1);
  const holding = new Map<string, number[]>();
  read.forEach((r, i) => {
    for (const w of new Set(r.tokens!.offer)) holding.set(w, [...(holding.get(w) ?? []), i]);
  });
  const parent = read.map((_, i) => i);
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i]!)));
  read.forEach((r, i) => {
    const rarest = [...r.tokens!.offer].sort((p, q) => (frequency.get(p)! - frequency.get(q)!) || (p < q ? -1 : 1))[0]!;
    for (const j of holding.get(rarest) ?? []) {
      if (j === i || root(i) === root(j)) continue;
      if (sameOffering(r.one, read[j]!.one)) parent[root(j)] = root(i);
    }
  });
  const groups = new Map<number, T[]>();
  read.forEach((r, i) => groups.set(root(i), [...(groups.get(root(i)) ?? []), r.one]));
  return [...groups.values()].filter((g) => g.length > 1);
}

/**
 * One offering, one opening, in the plan's own read (glass ball M2, 2026-12-05). `markSameOffering` links records on
 * the discovery tick, and its guarded write refuses some (a dive running, a person's word, a record already past its
 * card), so the 12:10 evaluation still found one offering planned as several openings in all three cash goals — each
 * counted, ranked and combined as if it were a different buyer. The plan therefore reads each group of live, unlinked
 * records of one offering (`offeringGroups`) as one: the first record in `order` carries it, and every other record
 * the caller allows to fold (`foldable`) is returned with the record it folds into. Nothing is deleted or written: a
 * folded record keeps its row and its evidence, the caller lists it with its survivor, and its price contests the
 * survivor's (invariant 17). A record that may not fold is kept as its own opening. Pure.
 */
export function foldSameOffering<T extends { id: string; payer: string | null; offerScope: string | null; currency: string }>(
  openings: readonly T[],
  order: (a: T, b: T) => number,
  foldable: (one: T) => boolean,
): { kept: T[]; folded: { one: T; into: T }[] } {
  const folded: { one: T; into: T }[] = [];
  const out = new Set<string>();
  for (const group of offeringGroups(openings)) {
    const [survivor, ...rest] = [...group].sort(order);
    for (const one of rest) {
      if (!foldable(one)) continue;
      folded.push({ one, into: survivor! });
      out.add(one.id);
    }
  }
  return { kept: openings.filter((one) => !out.has(one.id)), folded };
}

const OFFERING_STATES = new Set(['DISCOVERED', 'EVIDENCE_CARD', 'READY', 'EXECUTING', 'DELIVERING', 'COLLECTED']);
/** A record somebody has taken past its evidence card carries the offering whatever else was researched. */
const TAKEN = new Set(['READY', 'EXECUTING', 'DELIVERING', 'COLLECTED']);

/**
 * Which record of one offering carries it: one somebody took past its card first, then the most researched, then a
 * priced one, then the oldest (`survivorFirst`). The tick's link and the plan's read choose the same survivor.
 */
export function offeringSurvivorFirst(a: CashOpportunity, b: CashOpportunity): number {
  return Number(TAKEN.has(b.state)) - Number(TAKEN.has(a.state)) || survivorFirst({ opportunity: a, hasWork: a.priceCents !== null }, { opportunity: b, hasWork: b.priceCents !== null });
}

/** A record the tick's guarded write (`markOpportunitySameOffering`) could link, read from the row alone. */
export function offeringRecordFoldable(one: Pick<CashOpportunity, 'state' | 'validationState' | 'duplicateOfId'>): boolean {
  return !one.duplicateOfId && (one.state === 'DISCOVERED' || one.state === 'EVIDENCE_CARD') && one.validationState !== 'RUNNING' && one.validationState !== 'NEEDS_PERSON';
}

/**
 * Link every further record of one offering to the record that carries it.
 *
 * The document identity above cannot see this: a route Brain proposed for a
 * goal has no source document at all, and harvests of one offering from a
 * city dataset, a price page and a marketplace listing are three documents.
 * Production, 2026-12-05: ten records of lead-safe certification booking for
 * Philadelphia landlords, six of them route proposals for different goals,
 * each researched and planned on its own figures ($25–$199 against costs of
 * $79–$397). The survivor is the most researched; every other record keeps
 * its row and its evidence, and its price reaches the survivor's plan as a
 * contradiction (`modelOpportunity`'s twin prices), never silently replaced.
 *
 * The cost is stated: two genuinely different offers worded so that one's
 * buyer and deliverable are all inside the other's are joined; the link is
 * one column, recorded with both cards' words, and clearing it undoes it.
 */
export async function markSameOffering(projectId: string): Promise<string[]> {
  const all = await listOpportunities({ projectId });
  const live = all.filter((one) => OFFERING_STATES.has(one.state) && !one.duplicateOfId);
  const marked: string[] = [];
  for (const group of offeringGroups(live)) {
    const ordered = [...group].sort(offeringSurvivorFirst);
    const survivor = ordered[0]!;
    const figures = ordered.map((one) => ({ id: one.id, price: one.priceCents === null ? null : one.priceCents / 100, payer: one.payer, offer: one.offerScope }));
    const prices = [...new Set(figures.map((f) => f.price).filter((p): p is number => p !== null))].sort((a, b) => a - b);
    for (const other of ordered.slice(1)) {
      if (!(await markOpportunitySameOffering(other.id, survivor.id))) continue;
      marked.push(other.id);
      await withdrawOpenNeeds(projectId, other.id, survivor.id);
      await recordCashEvent({
        projectId,
        opportunityId: other.id,
        kind: 'CASH_OPPORTUNITY_DUPLICATE',
        actorRef: 'BRAIN',
        summary:
          `A further record of "${survivor.title.slice(0, 80)}": the same buyers paying for the same thing ` +
          `(${(other.payer ?? '').slice(0, 60)} · ${(other.offerScope ?? '').slice(0, 60)}).` +
          (prices.length > 1 ? ` Its records disagree on the price (${prices.join(', ')} ${survivor.currency}); the plan reads it as contested.` : ''),
        detail: { duplicateOf: survivor.id, basis: 'SAME_OFFERING', claimId: other.sourceClaimId, records: figures },
      });
    }
  }
  return marked;
}

/**
 * A duplicate's own research questions stop being worth asking: the survivor
 * asks them. Withdrawn rather than deleted, with the reason, and only those
 * still open — a settled need keeps its resolution. A need whose mission is
 * already running is withdrawn too; that mission finishes and its answer is
 * not applied to anything (answers reach only open needs), which is the cost
 * of stopping the duplicate asking — bounded, because marking happens once.
 */
async function withdrawOpenNeeds(projectId: string, opportunityId: string, survivorId: string) {
  const open = (await listNeeds({ projectId, states: ['OPEN'] })).filter(
    (need) => need.opportunityId === opportunityId,
  );
  for (const need of open) {
    await closeNeed({
      needId: need.id,
      to: 'WITHDRAWN',
      resolution: `A second record of opening ${survivorId}, which asks this itself.`,
      actorUserId: BRAIN,
    });
  }
}
