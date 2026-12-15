/**
 * One offering, read from the card's own columns: who pays, for what, from whom,
 * at what price. Pure — no database, no model — so the discovery tick
 * (`duplicates.ts`), the goal compose (`composeGoalModel`), the quant engine
 * (`evaluateGoalPortfolio`, which runs on worker threads), the pathway portfolio
 * (`combine`) and the plan's combination gate (`combinationAdmission`) all read
 * the same identity and cannot disagree about which records are one buyer group.
 *
 * Every rule here is a listed table or a containment a person can check from
 * the two rows; nothing is a similarity score over titles (§37). Where an
 * overlap is accepted (`vouched`), it is only beside a second, independent
 * identity: the same named supplier or the same price.
 *
 * Glass balls M2 (2026-12-05 evaluation, production revision 5cbd678): the
 * identity #1654 shipped compared the whole payer and the whole deliverable by
 * containment, so a buyer named with its need ("Amazon third-party sellers with
 * no A+ content") never contained "Amazon Sellers" (a capitalised run read as
 * one token, "amazonsellers"), and a deliverable carrying any detail of its own
 * on both sides ("A+ content design (one design) for Amazon product listings",
 * "One-time A+ content design (5–7 modules)") never contained the other. Not one
 * record was folded on production: four A+ records with one fulfiller and one
 * $1,200 price, eight GBP records, five lead-safe records, two SBIR records of
 * one request and four HVAC chatbot records were each planned, combined and
 * counted as separate buyers.
 */

import type { CashOpportunity } from '../../domain/types.ts';
import { canonical } from '../goals/planSet.ts';

/** What identity reads of a card. Title, fulfiller and price are optional: a caller that has none reads containment only. */
export interface OfferingCard {
  payer: string | null;
  offerScope: string | null;
  currency: string;
  title?: string | null;
  /** Who does the work, as the card names them (`fulfillmentOwner`). */
  fulfillmentOwner?: string | null;
  priceCents?: number | null;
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
  // One deliverable, five wordings on production (2026-12-05, wst_2e93): a website chat assistant is a chatbot.
  [/\bchat[\s\-\u2010-\u2015]?bots?(?:\s+(?:assistant|agent)s?)?\b/gi, 'chatbot'],
  [/\bchat(?:\s*\/\s*faq)?\s+(?:assistant|agent)s?\b/gi, 'chatbot'],
  // The Philadelphia lead certificate is issued on a lead dust-wipe test: "lead-dust-wipe", "lead-safe dust-wipe" and "lead-safe" name one certificate.
  [/\blead[\s\-\u2010-\u2015]+(?:safe[\s\-\u2010-\u2015]+)?dust[\s\-\u2010-\u2015]+wipe\b/gi, 'lead safe'],
  [/\bcert\b\.?/gi, 'certification'],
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
const OFFER_QUANTITY: ReadonlyArray<RegExp> = [/\bone[\s\-\u2010-\u2015]+time\b/gi, /^\s*(?:one|a\s+single|single|each)\b/i, /\b(?:monthly|weekly|daily|annual|yearly|quarterly)\b/gi];

/**
 * How an offer is packaged and priced, never what is delivered (glass balls M2): "Done-for-you", "fixed-price",
 * "standard", "package" and a price written into the offer ("for $297/month", "$379 upfront") wrap one deliverable.
 * A parenthesis and a spaced dash introduce its detail ("A+ content design (5–7 modules)", "lead-safe certification
 * booking - I handle the entire filing"); the deliverable is what comes before them.
 */
const OFFER_PACKAGING: ReadonlyArray<RegExp> = [
  /\([^)]*\)?/g,
  /\s[-–—]\s.*$/,
  /(?:\bfor\s+)?(?:US)?\$\s?[\d,.]+\s*(?:k\b|m\b)?(?:\s*(?:\/|per\s+)\s*[a-z]+)?/gi,
  /\bdone[\s\-\u2010-\u2015]+for[\s\-\u2010-\u2015]+you\b/gi,
  /\bfixed[\s\-\u2010-\u2015]+(?:price|fee)\b/gi,
  /\bflat[\s\-\u2010-\u2015]+(?:fee|rate)\b/gi,
  /\b(?:standard|basic|package|turnkey)\b/gi,
];

/**
 * A place or a name is one word to identity (merge judge on #1654). Containment reads a narrower wording as the same
 * buyers ("Philadelphia landlords" within "Philadelphia rental landlords"), so a name split into words would let a
 * part of it stand for the whole: "York landlords" inside "New York landlords", "Jersey" inside "New Jersey",
 * "Medical clinics" inside "One Medical clinics". In a payer, a run of two or more capitalised words ("New York",
 * "Time Warner", "One Medical", "Per Scholas") and a place prefix with the word after it, in any case ("new york",
 * "san diego", "st louis"), are joined into one token, so neither half matches anything but the whole. A run that is
 * the whole buyer phrase ends in the buyer itself ("Amazon Sellers"): that last word is the buyer, not part of a name.
 */
const PLACE_PREFIX = /\b(new|north|south|east|west|san|santa|los|las|st|saint|fort|port|el|la|le|des|baton|grand|palm|salt|sioux|cedar|rhode)\s+([a-z][a-z'-]*)/gi;
const CAPITALISED_RUN = /\b[A-Z][\w'&.-]*(?:\s+[A-Z][\w'&.-]*)+/g;

function namesJoined(text: string): string {
  const trimmed = text.trim();
  return trimmed
    .replace(CAPITALISED_RUN, (run, at: number) => {
      const whole = at === 0 && run.length === trimmed.length;
      const words = run.split(/\s+/);
      // A run of acronyms ("US HVAC", "AI SEO") is trade and scope words, each its own token, never one name.
      if (words.every((w) => /^[A-Z0-9&./'-]+$/.test(w))) return run;
      const name = (whole ? words.slice(0, -1) : words).join('').replace(/[^A-Za-z0-9]+/g, '').toLowerCase();
      return whole ? `${name} ${words[words.length - 1]!}` : name;
    })
    .replace(PLACE_PREFIX, (_, a: string, b: string) => `${a}${b}`.toLowerCase());
}

/**
 * The words of a buyer population that say how big or what kind, never who (glass balls M2): "local", "small",
 * "independent", "US", "named". "Local businesses in Philadelphia" and "small local businesses" are the same buyers
 * where a second identity vouches for it; "Maine" and "Vermont" are never dropped, so two places stay two populations.
 */
const POPULATION_DESCRIPTORS = new Set(['local', 'small', 'smaller', 'independent', 'named', 'us', 'usa', 'american', 'existing', 'various', 'typical', 'other']);

/**
 * The buyer population a payer names, without the need it is described by (glass balls M2). A card names its payer
 * with what they need ("Amazon third-party sellers with no A+ content", "Local businesses needing GBP optimization",
 * "Philadelphia landlords renewing rental licenses"): the clause is the offer restated, not another population. Read
 * from the payer: a leading "Market:" label dropped, "<a named business> is a <kind>" read as the kind, parentheses
 * dropped, then cut at the first clause word or separator. A place ("in Philadelphia") is kept.
 */
const NEED_CLAUSE = /\s+(?:with|without|needing|need|who|that|whose|which|renewing|seeking|looking|wanting|using|requiring|facing|buying|paying|posting|must|of|for)\b.*$/i;

function populationWords(payer: string | null): string[] {
  if (!payer || !payer.trim()) return [];
  let text = spelledOut(payer).replace(/^\s*[^:]{0,48}:\s+/, '');
  const kind = text.match(/\b(?:is|are)\s+(?:an?|the)\s+(.+)$/i) ?? text.match(/,\s+an?\s+(.+)$/i);
  if (kind) text = kind[1]!;
  text = text.replace(/\([^)]*\)?/g, ' ').split(/[.;,·|]|\s[-–—]\s/)[0]!.replace(NEED_CLAUSE, '').replace(/^\s*(?:a|an|the)\s+/i, '');
  return canonical(namesJoined(text)).split(' ').filter((w) => w.length > 0 && !POPULATION_DESCRIPTORS.has(w));
}

/**
 * The words of who pays and of what they pay for, as the planner already
 * compares them (`canonical`, planSet.ts: case, punctuation, word order,
 * filler and plural endings removed). Null where the card does not state both,
 * or states either in fewer than two words — "landlords" or "bookkeeping"
 * alone names a market, not an offering.
 */
export function offeringTokens(card: { payer: string | null; offerScope: string | null }): { payer: string[]; offer: string[] } | null {
  const payer = cardWords(card.payer, false);
  const offer = deliverableWords(card.offerScope);
  return payer.length >= 2 && offer.length >= 2 ? { payer, offer } : null;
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

/** The deliverable: the offer spelled out, without its route, count, cadence, packaging, price and detail. */
function deliverableWords(offer: string | null): string[] {
  if (!offer || !offer.trim()) return [];
  const bare = OFFER_PACKAGING.reduce((out, pattern) => out.replace(pattern, ' '), withoutRoute(spelledOut(offer)));
  return cardWords(bare, true);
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

function contained(p: readonly string[], q: readonly string[]): boolean {
  const [small, large] = p.length <= q.length ? [p, q] : [q, p];
  return within(small, new Set(large));
}

/** At least two deliverable words shared, and at least half of the shorter deliverable. Read only beside a vouching identity. */
function overlapping(p: readonly string[], q: readonly string[]): boolean {
  const large = new Set(p.length <= q.length ? q : p);
  const small = p.length <= q.length ? p : q;
  const shared = small.filter((w) => large.has(w)).length;
  return shared >= 2 && shared * 2 >= small.length;
}

/** The named supplier a fulfiller column carries: each run of two or more capitalised words ("Diya Malik", "Lead Safe Resources"). */
function supplierNames(fulfiller: string | null | undefined): Set<string> {
  const out = new Set<string>();
  for (const run of (fulfiller ?? '').match(CAPITALISED_RUN) ?? []) {
    const name = run.replace(/[^A-Za-z0-9]+/g, '').toLowerCase();
    if (name.length >= 6) out.add(name);
  }
  return out;
}

/**
 * A second identity beside the words (glass balls M2): the same named supplier does the work, or the card states the
 * same price. Either says the two records describe one deal; neither alone joins anything.
 */
function vouched(a: OfferingCard, b: OfferingCard): boolean {
  if (a.priceCents != null && b.priceCents != null && a.priceCents > 0 && a.priceCents === b.priceCents) return true;
  const x = supplierNames(a.fulfillmentOwner);
  if (x.size === 0) return false;
  for (const name of supplierNames(b.fulfillmentOwner)) if (x.has(name)) return true;
  return false;
}

/**
 * Whether two cards name one buyer population: one population's words all among the other's. A population read as a
 * single word ("landlords", "businesses") names a market, so it joins only where a second identity vouches for it.
 */
function samePopulation(a: OfferingCard, b: OfferingCard, vouch: boolean): boolean {
  const x = populationWords(a.payer);
  const y = populationWords(b.payer);
  if (x.length === 0 || y.length === 0 || !contained(x, y)) return false;
  return Math.min(x.length, y.length) >= 2 || vouch;
}

/** A title read for identity: spelled out, without its route, canonical. Null under three words. */
function titleKey(title: string | null | undefined): string | null {
  if (!title || !title.trim()) return null;
  const key = canonical(withoutRoute(spelledOut(title)));
  return key.split(' ').length >= 3 ? key : null;
}

/**
 * Whether two cards state one offering: the same buyers paying for the same thing, read from the card's own
 * columns. The buyers: one card's population is within the other's (`samePopulation`). The thing: one card's
 * deliverable is within the other's (`deliverableWords`: route, count, cadence, packaging, price and detail
 * removed) — or, where the same named supplier or the same price vouches for it, the two deliverables share at least
 * two words and half of the shorter one — or the two records carry one title (the same harvested request, read twice:
 * production's SBIR twins cop_93e3 / cop_7b16). Containment rather than a similarity score: a rule a person can check
 * from the two rows, which a narrower card always passes and a different buyer or deliverable never does. Pure.
 */
export function sameOffering(a: OfferingCard, b: OfferingCard): boolean {
  if (a.currency !== b.currency) return false;
  if (cardWords(a.payer, false).length < 2 || cardWords(b.payer, false).length < 2) return false;
  const vouch = vouched(a, b);
  if (!samePopulation(a, b, vouch)) return false;
  const x = deliverableWords(a.offerScope);
  const y = deliverableWords(b.offerScope);
  if (x.length >= 2 && y.length >= 2 && (contained(x, y) || (vouch && overlapping(x, y)))) return true;
  const ta = titleKey(a.title);
  return ta !== null && ta === titleKey(b.title);
}

/**
 * Whether two cards sell to one buyer population, whatever each sells it (`sameOffering`'s buyer half): two legs that
 * do are not independent — one refusal, one saturated inbox, one market that does not buy takes both — so a
 * combination that keeps both states it (glass ball M3). Pure.
 */
export function sameBuyers(a: OfferingCard, b: OfferingCard): boolean {
  if (a.currency !== b.currency) return false;
  if (cardWords(a.payer, false).length < 2 || cardWords(b.payer, false).length < 2) return false;
  return samePopulation(a, b, false);
}

/** The groups of live, unlinked openings that state one offering (`sameOffering`, closed transitively). Pure. */
export function offeringGroups<T extends { id: string } & OfferingCard>(openings: readonly T[]): T[][] {
  const read = openings.map((one) => ({ one, words: deliverableWords(one.offerScope), title: titleKey(one.title) })).filter((r) => cardWords(r.one.payer, false).length >= 2 && (r.words.length >= 2 || r.title !== null));
  // Only openings that share a deliverable word or a title can be one offering.
  const holding = new Map<string, number[]>();
  read.forEach((r, i) => {
    for (const key of [...new Set(r.words), ...(r.title ? [`title:${r.title}`] : [])]) holding.set(key, [...(holding.get(key) ?? []), i]);
  });
  const parent = read.map((_, i) => i);
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i]!)));
  read.forEach((r, i) => {
    const near = new Set<number>();
    for (const key of [...new Set(r.words), ...(r.title ? [`title:${r.title}`] : [])]) for (const j of holding.get(key) ?? []) if (j > i) near.add(j);
    for (const j of near) {
      if (root(i) === root(j)) continue;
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
export function foldSameOffering<T extends { id: string } & OfferingCard>(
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

/**
 * The records of one offering a plan's combinations count once (glass balls M2/M3): every group of `offeringGroups`
 * keeps its first opening in `order` (the caller's best-evidenced first) and maps each other one to it. Openings
 * `exempt` returns true for (a deliberate clone of a market, money already agreed) are never twins. Pure.
 */
export function offeringTwins<T>(
  openings: readonly T[],
  cardOf: (one: T) => ({ id: string } & OfferingCard) | null,
  order: (a: T, b: T) => number,
  exempt: (one: T) => boolean = () => false,
): Map<string, string> {
  const rows = openings.filter((one) => !exempt(one)).map((one) => ({ one, card: cardOf(one) })).filter((r): r is { one: T; card: { id: string } & OfferingCard } => r.card !== null);
  const byId = new Map(rows.map((r) => [r.card.id, r.one]));
  const twins = new Map<string, string>();
  for (const group of offeringGroups(rows.map((r) => r.card))) {
    const [survivor, ...rest] = [...group].sort((a, b) => order(byId.get(a.id)!, byId.get(b.id)!));
    for (const one of rest) twins.set(one.id, survivor!.id);
  }
  return twins;
}

/** A record somebody has taken past its evidence card carries the offering whatever else was researched. */
const TAKEN = new Set(['READY', 'EXECUTING', 'DELIVERING', 'COLLECTED']);

/**
 * Which record of one offering carries it: one somebody took past its card first, then the most researched, then a
 * priced one, then the oldest, then id. The tick's link and the plan's read choose the same survivor.
 */
export function offeringSurvivorFirst(a: CashOpportunity, b: CashOpportunity): number {
  return Number(TAKEN.has(b.state)) - Number(TAKEN.has(a.state)) || survivorFirst({ opportunity: a, hasWork: a.priceCents !== null }, { opportunity: b, hasWork: b.priceCents !== null });
}

/** A record and whether somebody has already answered or asked something on it (`duplicates.ts`'s document identity). */
export interface SurvivorCandidate {
  opportunity: CashOpportunity;
  hasWork: boolean;
}

/**
 * The order a survivor is chosen in: dived further first, then one somebody
 * has already answered or asked something on (the guarded write would refuse
 * to mark it anyway), then oldest, then id. One order for the document
 * identity (`duplicates.ts`) and the offering identity above.
 */
export function survivorFirst(a: SurvivorCandidate, b: SurvivorCandidate): number {
  const x = a.opportunity;
  const y = b.opportunity;
  if (x.validationRounds !== y.validationRounds) return y.validationRounds - x.validationRounds;
  if (a.hasWork !== b.hasWork) return a.hasWork ? -1 : 1;
  if (x.createdAt !== y.createdAt) return x.createdAt < y.createdAt ? -1 : 1;
  return x.id < y.id ? -1 : 1;
}

/** A record the tick's guarded write (`markOpportunitySameOffering`) could link, read from the row alone. */
export function offeringRecordFoldable(one: Pick<CashOpportunity, 'state' | 'validationState' | 'duplicateOfId'>): boolean {
  return !one.duplicateOfId && (one.state === 'DISCOVERED' || one.state === 'EVIDENCE_CARD') && one.validationState !== 'RUNNING' && one.validationState !== 'NEEDS_PERSON';
}
