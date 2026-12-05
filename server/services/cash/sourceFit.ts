/**
 * Whether the evidence on an opening's card says its own source does not fit the
 * opening, and whether a named fulfiller is somebody who does the work or only a
 * tool somebody would use. Pure; no imports.
 *
 * Glass balls N1 (independent evaluation, 2026-12-05 17:00Z, 3 of 3 cash goals):
 * a gated claim reaches a card field as its own sentence (`writeEvidenceAnswer`),
 * and the field was then read as PROVEN because a claim stood behind it — whatever
 * the sentence said. So a card whose evidence read "the source is a $2,500/month
 * part-time job post, not the proposed one-time fixed-price pack; … roles are
 * already filled" still showed buyer, price and cash PROVEN, a payer that "is not a
 * system serving under 10,000 people, so the population does not match" still had
 * its price counted, and "the proposal's fulfilment mode does not match this work"
 * still left the opening counted as supported. The judgement was recorded and
 * never read back. `sourceContradiction` reads it: a sentence that says its source
 * contradicts the opening is a contest, never proof.
 *
 * M5 (same evaluation): "Klaviyo publishes a free plan …" on the fulfiller field
 * named a software product the merchant already holds as who delivers the work.
 * `namesOnlyATool` reads that: a tool is not a fulfiller, and an opening whose only
 * named "fulfiller" is a tool has nobody named to do the work.
 */

/** How far a contradiction reaches: the whole opening, or the one field whose fact states it. */
export type ContradictionScope = 'OPENING' | 'FIELD';

export interface SourceContradiction {
  scope: ContradictionScope;
  /** The words that state it, as written (at most 160 characters). */
  quote: string;
  /**
   * The field it reaches when that is not the field whose fact states it: a buyer's evidence that "does not state what
   * Eyebobs paid" contests the price, not the buyer (glass balls N1, wst_2e93). Absent: the fact's own field.
   */
  field?: string;
}

/*
 * The source describes something other than this opening: another offer shape, another population, another mode of
 * fulfilment, demand that is gone. Each reaches the whole opening, because every fact read off that source describes the
 * thing the source is about, not the offer the card proposes.
 */
const OPENING_CONTRADICTIONS: readonly RegExp[] = [
  /\b(?:does|do|did)\s*(?:not|n['’]t)\s+(?:match|fit|correspond\s+to|apply\s+to|describe)\b/i,
  /\bnot\s+(?:a\s+)?match\b/i,
  /\bmismatch(?:es|ed)?\b/i,
  /\b(?:contradicts?|contradicted|contradicting)\b/i,
  /\binconsistent\s+with\b/i,
  /\bnot\s+the\s+(?:proposed|offered|planned|same|card['’]s)\b/i,
  /\bis\s+not\s+(?:this|the\s+same)\s+(?:offer|work|buyer|service|deliverable|product|population|market)\b/i,
  /\b(?:roles?|positions?|jobs?|vacanc(?:y|ies)|seats?|slots?)\b[^.;]{0,40}?\b(?:are|is|were|was|have\s+been|has\s+been)\s+(?:already\s+|now\s+)?filled\b/i,
  // This opening's own request is closed — "its RFP closed 2025-12-17" — never a past comparable ("bids closed at $12,000").
  /\b(?:its|the|this)\s+(?:rfp|rfq|rfi|itq|solicitation|tender|posting|job\s+post|listing|application\s+window|submission\s+window)\b[^.;]{0,40}?\b(?:closed|expired|has\s+passed|ended|was\s+cancell?ed)\b/i,
  /\bno\s+longer\s+(?:accepting|accepts|open|available|hiring|active|offered|buys?|buying)\b/i,
];

/*
 * The fact names no answer to its own question: a channel that "names no email address", a delivery "unknown". It
 * contests that field only; the rest of the card stands on its own facts.
 */
const FIELD_CONTRADICTIONS: readonly RegExp[] = [
  // The thing the field names is not there: "the proposed 'Upwork community forums' channel appears to not exist" (wst_2e93).
  /\b(?:does|do|did)\s*(?:not|n['’]t)\s+(?:appear\s+to\s+|seem\s+to\s+)?exist\b/i,
  /\b(?:appears?|seems?)\s+(?:to\s+)?(?:not|no\s+longer)\s+(?:to\s+)?exist\b/i,
  /\bno\s+longer\s+exists?\b/i,
  /\b(?:could|can)\s*(?:not|n['’]t)\s+(?:be\s+)?(?:find|found|locate|located)\b/i,
  /\bno\s+(?:such|active|public|official)\s+(?:forum|channel|group|community|directory|list|listing|board|page|marketplace|program(?:me)?)\b/i,
  /\bnames\s+no\s+(?:e-?mail|contact|address|phone|channel|buyer|person|price|fulfil+er|supplier|provider|payer)\b/i,
  /\b(?:delivery|fulfil+ment|fulfil+er|price|pricing|payer|buyer|channel|contact|payment\s+terms|volume)\s+(?:is\s+|remains\s+|are\s+|was\s+)?(?:unknown|unstated|not\s+stated|not\s+established|unverified|not\s+verified)\b/i,
];

/*
 * The fact says the amount paid is not on record: "the source does not state what Eyebobs paid any consultant"
 * (wst_2e93). Whichever field states it, it reaches the price: a price graded PROVEN beside it is proven by nothing.
 */
const PRICE_UNSTATED: readonly RegExp[] = [
  /\b(?:does|do|did)\s*(?:not|n['’]t)\s+(?:state|say|disclose|publish|show|give|list|reveal|report|name)\s+(?:what\b[^.;]{0,60}?\b(?:paid|pays|pay|spent|charged)\b|how\s+much\b|(?:the|a|an|any)\s+(?:amount|price|fee|cost|sum|figure|contract\s+value)\b)/i,
  /\b(?:amount|price|fee|sum|figure|contract\s+value)\s+(?:paid\s+|charged\s+)?(?:is|was|were|are|remains?)\s+(?:not\s+(?:stated|disclosed|published|given|shown|reported|public|known)|undisclosed|unstated)\b/i,
  /\bno\s+(?:price|amount|fee|figure)\s+(?:is|was)\s+(?:stated|disclosed|published|given|shown)\b/i,
];

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH = String.raw`(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?`;
const DATE = String.raw`(\d{4}-\d{2}-\d{2}|${MONTH}\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4}|\d{1,2}(?:st|nd|rd|th)?\s+${MONTH},?\s+\d{4})`;
/*
 * This opening's own request names the date it had to be answered by: "Proposals were due December 17, 2025" (wst_a532),
 * "the deadline was 2025-11-30". Read only against a clock, and only once the whole day has passed.
 */
const DEADLINES: readonly RegExp[] = [
  new RegExp(String.raw`\b(?:proposals?|bids?|responses?|applications?|submissions?|quotes?|quotations?|offers?|entries|tenders?)\s+(?:were|was|are|is|must\s+be|had\s+to\s+be)\s+(?:due|submitted|received|accepted)\s+(?:on\s+|by\s+|before\s+|until\s+)?${DATE}`, 'i'),
  new RegExp(String.raw`\b(?:deadline|closing\s+date|due\s+date|response\s+date|closes|closed|closing)\b[^.;]{0,30}?${DATE}`, 'i'),
];

function readDate(text: string): number | null {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (iso) return Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
  const words = text.toLowerCase().replace(/[.,]/g, ' ').replace(/(\d)(?:st|nd|rd|th)\b/g, '$1').split(/\s+/).filter(Boolean);
  const name = words.find((w) => /^[a-z]/.test(w));
  const m = name ? MONTHS.indexOf(name.slice(0, 3)) : -1;
  const numbers = words.filter((w) => /^\d+$/.test(w)).map(Number);
  const year = numbers.find((n) => n > 31);
  const day = numbers.find((n) => n >= 1 && n <= 31);
  return m < 0 || year === undefined || day === undefined ? null : Date.UTC(year, m, day);
}

/** The date this opening's own request had to be answered by, when that date has passed by `now`. Pure. */
export function deadlinePassed(text: string | null | undefined, now: Date): SourceContradiction | null {
  if (!text) return null;
  for (const re of DEADLINES) {
    const m = re.exec(text);
    if (!m) continue;
    const at = readDate(m[1]!);
    if (at !== null && at + 86_400_000 <= now.getTime()) return { scope: 'OPENING', quote: quoteAround(text, m) };
  }
  return null;
}

/** Words that say a purchase is paid once, and words that say it recurs. */
const ONE_TIME_SHAPE = /\b(?:one[- ]time|one[- ]off|fixed[- ](?:price|fee)|single|set[- ]?up|install(?:ed|ation)?|project)\b/i;
const RECURRING_SHAPE = /\b(?:subscriptions?|monthly|per\s+month|a\s+month|retainers?|recurring|ongoing|weekly|annual(?:ly)?|per\s+year)\b/i;

function shapeOf(text: string): 'ONE_TIME' | 'RECURRING' | null {
  const once = ONE_TIME_SHAPE.test(text);
  const recurs = RECURRING_SHAPE.test(text);
  return once && !recurs ? 'ONE_TIME' : recurs && !once ? 'RECURRING' : null;
}

/**
 * The source says the purchase it shows is not the shape of this offer: "a named US HVAC business paying a vendor for
 * website chat … on a subscription, not a one-time setup" against an offer of an installed, one-time chat assistant
 * (wst_a532, cop_b91a). The negated shape is read against the offer's own, so "a one-time setup, not a subscription"
 * contradicts a subscription offer and supports a one-time one; an offer of no clear shape is contradicted by neither.
 * Pure.
 */
export function offerShapeContradiction(text: string | null | undefined, offer: string | null | undefined): SourceContradiction | null {
  if (!text || !offer) return null;
  const offered = shapeOf(offer);
  if (!offered) return null;
  const negation = /\b(?:not|never|rather\s+than|instead\s+of)\s+(?:an?\s+|the\s+)?(?:proposed\s+|card['’]s\s+)?((?:[\w-]+\s+){0,2}[\w-]+)/gi;
  for (const m of text.matchAll(negation)) {
    if (shapeOf(m[1]!) === offered) return { scope: 'OPENING', quote: quoteAround(text, m as RegExpExecArray) };
  }
  return null;
}

/** Words that name no particular population: places, sizes, and the generic nouns for an organisation or its people. */
const GENERIC_POPULATION = new Set(
  (
    'usa united states state national nationwide local regional small smaller medium mid sized large larger independent individual ' +
    'business company firm owner operator provider organization organisation smb sme buyer customer client market sector industry ' +
    'the and for with based that who which their licensed registered active new all any other people professional service owned ' +
    'america american canada canadian british england australia australian europe european ' +
    'alabama alaska arizona arkansa california colorado connecticut delaware florida georgia hawaii idaho illinoi indiana iowa kansa kentucky ' +
    'louisiana maine maryland massachusett michigan minnesota mississippi missouri montana nebraska nevada hampshire jersey mexico york carolina ' +
    'dakota ohio oklahoma oregon pennsylvania rhode tennessee texa utah vermont virginia washington west wisconsin wyoming north south'
  ).split(' '),
);

function stem(word: string): string {
  const w = word.replace(/['’]s?$/, '');
  if (/(?:ss|x|ch|sh)es$/.test(w)) return w.slice(0, -2);
  return w.endsWith('ies') && w.length > 4 ? `${w.slice(0, -3)}y` : w.endsWith('s') && !w.endsWith('ss') && w.length > 3 ? w.slice(0, -1) : w;
}

function populationWords(text: string): string[] {
  return (text.toLowerCase().match(/[a-z][a-z'’]+/g) ?? []).map(stem).filter((w) => w.length >= 3 && !GENERIC_POPULATION.has(w));
}

/**
 * A fact that names the market it is about ("Market: US interstate motor carriers. The FMCSA Company Census …") when no
 * word of that market names the opening's buyers: a channel for Texas HVAC contractors drawn from motor-carrier data
 * (wst_2e93, cop_0271). Places, sizes and the generic nouns for an organisation decide nothing, and a market whose words
 * are all generic says nothing against anyone. Pure.
 */
export function marketMismatch(text: string | null | undefined, buyers: string | null | undefined): SourceContradiction | null {
  if (!text || !buyers || !buyers.trim()) return null;
  const lead = /^\s*Market:\s*([^.]{2,160}?)\.(?:\s|$)/i.exec(text);
  if (!lead) return null;
  const market = populationWords(lead[1]!);
  if (market.length === 0) return null;
  const theirs = populationWords(buyers);
  const shared = market.some((m) => theirs.some((b) => b === m || (Math.min(b.length, m.length) >= 5 && (b.startsWith(m) || m.startsWith(b)))));
  return shared ? null : { scope: 'FIELD', quote: `the source's market ("${lead[1]!.trim()}") is not these buyers`.slice(0, 160) };
}

function quoteAround(text: string, match: RegExpExecArray): string {
  // The clause the match sits in: from the last sentence or clause break before it to the next one after it.
  const start = Math.max(text.lastIndexOf(';', match.index), text.lastIndexOf('. ', match.index), -1) + 1;
  const tail = text.slice(match.index + match[0].length);
  const stop = tail.search(/[;]|\.\s/);
  const end = stop < 0 ? text.length : match.index + match[0].length + stop;
  return text.slice(start, end).replace(/\s+/g, ' ').trim().slice(0, 160);
}

/**
 * What a card fact's own text says against the opening, or null when it says nothing against it. A whole-opening
 * contradiction outranks a field one. Pure.
 */
export function sourceContradiction(text: string | null | undefined): SourceContradiction | null {
  return sourceContradictions(text)[0] ?? null;
}

/**
 * Everything a card fact's own text says against the opening, at most one of each kind: the whole opening (another
 * offer shape, population or mode, a closed request, and with `now` a deadline that has passed), the field it sits on
 * (a channel that does not exist, a delivery unknown), and the price when it says the amount paid is not stated. Pure.
 */
export function sourceContradictions(text: string | null | undefined, now: Date | null = null): SourceContradiction[] {
  if (!text || !text.trim()) return [];
  const first = (res: readonly RegExp[]): RegExpExecArray | null => {
    for (const re of res) {
      const m = re.exec(text);
      if (m) return m;
    }
    return null;
  };
  const out: SourceContradiction[] = [];
  const opening = first(OPENING_CONTRADICTIONS);
  const late = !opening && now ? deadlinePassed(text, now) : null;
  if (opening) out.push({ scope: 'OPENING', quote: quoteAround(text, opening) });
  else if (late) out.push(late);
  const field = first(FIELD_CONTRADICTIONS);
  if (field) out.push({ scope: 'FIELD', quote: quoteAround(text, field) });
  const unpriced = first(PRICE_UNSTATED);
  if (unpriced) out.push({ scope: 'FIELD', quote: quoteAround(text, unpriced), field: 'price' });
  return out;
}

/** Words that name a person or a firm who does work for a buyer: a fulfiller, whatever tool they use. */
const PERFORMER = /\b(?:freelanc\w*|contractors?|subcontract\w*|agenc(?:y|ies)|consultants?|copywriters?|writers?|designers?|developers?|editors?|translators?|bookkeepers?|accountants?|cpas?|specialists?|experts?|technicians?|installers?|studios?|firms?|vendors?\s+who|partners?|staff|team|employees?|people|person|virtual\s+assistants?|operators?\s+who)\b/i;

/** Words that say the named thing is software or a self-serve product somebody operates, not somebody who works. */
const TOOL = /\b(?:self[- ]serve|self[- ]service|off[- ]the[- ]shelf|free\s+(?:plan|tier|trial)|(?:pricing|subscription|paid|starter|pro|email|basic|premium)\s+plans?|publishes\s+(?:a|an|its)\s+(?:free\s+|paid\s+)?(?:plan|tier|pricing)|software|saas|app|apps|plugin|plug-in|no[- ]code|template\s+library|active\s+profiles|per\s+(?:seat|user)|chatbot\s+builder|website\s+builder|ai\s+agents?|widgets?)\b/i;

/** The text says outright that what it names is a tool: "Cost input / fulfiller tool: Merchynt's Paige software …" (wst_5e3a). */
const DECLARED_TOOL = /\b(?:fulfil+(?:er|ment)\s+tool|tool\s*:|(?:is|as)\s+(?:a|an)\s+(?:software|saas|tool|app|platform)\b)/i;

/*
 * Words naming people that are not the doer: the tool's customers ("listed at $X/month for agencies") and a person the
 * text says is absent ("configure an agent without a person on the vendor side", wst_a532 Chatbase). Removed before
 * PERFORMER is read, so a tool's sales copy does not make it somebody who works.
 */
const NOT_THE_DOER = /\b(?:(?:without|no|not\s+needing|needs\s+no)\s+(?:a\s+|any\s+)?(?:human|person|people|staff|team|employees?)|(?:for|serving|helps?|lets?|used\s+by|built\s+for|aimed\s+at|designed\s+for)\s+(?:\w+\s+){0,2}(?:agenc(?:y|ies)|freelanc\w*|consultants?|contractors?|partners?|firms?|teams?|staff|specialists?|experts?|people|developers?|designers?))\b/gi;

function performerNamed(text: string): boolean {
  return PERFORMER.test(text.replace(NOT_THE_DOER, ' '));
}

/**
 * Whether a fulfiller field names only a tool: a software product or self-serve service somebody would operate, with no
 * person or firm named who does the work (M5, production wst_5e3a: "Klaviyo publishes a free plan …" — the merchant
 * already holds Klaviyo; nobody named writes the campaigns). A tool's customers ("for agencies") and a person it says is
 * absent ("without a person") name nobody who works. Pure.
 */
export function namesOnlyATool(text: string | null | undefined): boolean {
  if (!text || !text.trim()) return false;
  if (DECLARED_TOOL.test(text)) return true;
  return TOOL.test(text) && !performerNamed(text);
}

/**
 * Whether a named fulfiller is a tool, read on everything the card says about it: its name, the fulfilment fact that
 * describes it, and the offer — an offer "using Merchynt's Paige" makes "Merchynt Paige (F59)" the instrument somebody
 * operates, not who does the work (glass balls M5, wst_5e3a / wst_a532). A name that itself names a person or firm who
 * works is never a tool. Pure.
 */
export function fulfillerIsATool(name: string | null | undefined, context: { description?: string | null; offer?: string | null } = {}): boolean {
  if (!name || !name.trim()) return false;
  if (namesOnlyATool(name)) return true;
  if (performerNamed(name)) return false;
  if (context.description && context.description !== name && namesOnlyATool(context.description)) return true;
  const party = /^(?:the\s+|an?\s+)?([A-Z][\w.&-]{2,})/.exec(name.trim().replace(/^(?:cost\s+input\s*\/\s*)?fulfil+er(?:\s+tool)?\s*:\s*/i, ''));
  if (!party || !context.offer) return false;
  const word = party[1]!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(String.raw`\b(?:using|via|through|powered\s+by|built\s+(?:on|with)|on)\s+(?:the\s+)?${word}\b`, 'i').test(context.offer);
}
