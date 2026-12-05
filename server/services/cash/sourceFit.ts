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
  /\bnames\s+no\s+(?:e-?mail|contact|address|phone|channel|buyer|person|price|fulfil+er|supplier|provider|payer)\b/i,
  /\b(?:delivery|fulfil+ment|fulfil+er|price|pricing|payer|buyer|channel|contact|payment\s+terms|volume)\s+(?:is\s+|remains\s+|are\s+|was\s+)?(?:unknown|unstated|not\s+stated|not\s+established|unverified|not\s+verified)\b/i,
];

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
  if (!text || !text.trim()) return null;
  for (const re of OPENING_CONTRADICTIONS) {
    const m = re.exec(text);
    if (m) return { scope: 'OPENING', quote: quoteAround(text, m) };
  }
  for (const re of FIELD_CONTRADICTIONS) {
    const m = re.exec(text);
    if (m) return { scope: 'FIELD', quote: quoteAround(text, m) };
  }
  return null;
}

/** Words that name a person or a firm who does work for a buyer: a fulfiller, whatever tool they use. */
const PERFORMER = /\b(?:freelanc\w*|contractors?|subcontract\w*|agenc(?:y|ies)|consultants?|copywriters?|writers?|designers?|developers?|editors?|translators?|bookkeepers?|accountants?|cpas?|specialists?|experts?|technicians?|installers?|studios?|firms?|vendors?\s+who|partners?|staff|team|employees?|people|person|virtual\s+assistants?|operators?\s+who)\b/i;

/** Words that say the named thing is software or a self-serve product somebody operates, not somebody who works. */
const TOOL = /\b(?:self[- ]serve|self[- ]service|off[- ]the[- ]shelf|free\s+(?:plan|tier|trial)|(?:pricing|subscription|paid|starter|pro|email|basic|premium)\s+plans?|publishes\s+(?:a|an|its)\s+(?:free\s+|paid\s+)?(?:plan|tier|pricing)|software|saas|app|apps|plugin|plug-in|no[- ]code|template\s+library|active\s+profiles|per\s+(?:seat|user)|chatbot\s+builder|website\s+builder)\b/i;

/**
 * Whether a fulfiller field names only a tool: a software product or self-serve service somebody would operate, with no
 * person or firm named who does the work (M5, production wst_5e3a: "Klaviyo publishes a free plan …" — the merchant
 * already holds Klaviyo; nobody named writes the campaigns). Pure.
 */
export function namesOnlyATool(text: string | null | undefined): boolean {
  if (!text || !text.trim()) return false;
  return TOOL.test(text) && !PERFORMER.test(text);
}
