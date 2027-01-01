import { timingOfText } from './server/services/cash/paymentTiming.ts';
export function goalGraphScope(goalId: string, opportunityId: string): string {
  return `goal:${goalId}:opening:${opportunityId}`;
}
const mechanismWords = (m: RestructureMechanism): string => m.toLowerCase().replace(/_/g, ' ');
export function restructureQuestionOf(goalId: string, idea: { title: string; statement: string }): { opportunityId: string; mechanism: RestructureMechanism } | null {
  const scope = `For causal graph ${goalGraphScope(goalId, '')}`;
  if (!idea.statement.startsWith(scope) || !idea.title.startsWith('Causal unknown: whether "')) return null;
  const rest = idea.statement.slice(scope.length);
  const marker = ', establish from sourced evidence: ';
  const at = rest.indexOf(marker);
  const opportunityId = at > 0 ? rest.slice(0, at).trim() : '';
  if (!opportunityId) return null;
  const question = rest.slice(at + marker.length);
  const named = /can be restructured within the goal's limit: ([a-z ]+)$/.exec(idea.title)?.[1];
  const byTitle = RESTRUCTURE_MECHANISMS.find((m) => mechanismWords(m) === named);
  const byQuestion = RESTRUCTURE_MECHANISMS.find((m) => RESTRUCTURE_QUESTION_START[m].test(question));
  const mechanism = byTitle ?? byQuestion;
  return mechanism ? { opportunityId, mechanism } : null;
}

const RESTRUCTURE_MECHANISMS: readonly RestructureMechanism[] = ['PREPAYMENT', 'SUPPLIER_TERMS', 'STAGED_DELIVERY', 'BROKER_ROLE', 'CHEAPER_FULFILMENT'];

/** How each of `restructuringOf`'s questions begins. */
const RESTRUCTURE_QUESTION_START: Record<RestructureMechanism, RegExp> = {
  PREPAYMENT: /^Do buyers of ".*" pay a deposit or prepay before it is delivered/s,
  SUPPLIER_TERMS: /^Do suppliers of what ".*" delivers extend payment terms/s,
  STAGED_DELIVERY: /^Is ".*" bought and billed in stages/s,
  BROKER_ROLE: /^Would whoever fulfils ".*" pay a referral or broker commission/s,
  CHEAPER_FULFILMENT: /^Is there a published way to fulfil ".*" for less/s,
};

/** Words that say a mechanism is not open to a new account, or is open only conditionally: such an answer establishes nothing. */
const NOT_OPEN = /\b(not|no|never|none|don't|doesn't|won't|cannot|can't|rarely|seldom|unlikely|only (?:after|once|for|to|with)|established (?:accounts?|customers?|credit)|after \d+ (?:months?|years?|orders?)|credit (?:check|history|application) (?:is )?required)\b/i;

/** Supplier payment terms a text states, in days: "net 30", "net-60", "30-day terms", "terms of 45 days". */
const SUPPLIER_TERM_DAYS = /\bnet[\s-]*(\d{1,3})\b|\b(\d{1,3})[\s-]*days?\s+(?:payment\s+|credit\s+|trade\s+|invoice\s+)?terms\b|\bterms\s+of\s+(\d{1,3})\s+days\b/gi;

// A restriction on the stated term also contests older, less specific credit.
function conditionalSupplierTerm(text: string): boolean {
  for (const match of text.matchAll(SUPPLIER_TERM_DAYS)) {
    const tail = text.slice(match.index + match[0].length);
    const condition = tail.replace(/^(?:\s+terms)?(?:\s+(?:is|are))?(?:\s+(?:available|offered|extended|provided|allowed))?[\s,:-]+/i, '');
    if (/^(?:only\s+(?:after|once|for|to|with)|(?:to|for)\s+approved\s+accounts?\s+only|subject\s+to\s+credit\s+approval|(?:on|with)\s+approved\s+credit|upon\s+credit\s+approval)\b/i.test(condition)) return true;
    if (/^[.,;:\s]+credit\s+approval\s+(?:is\s+)?required\b/i.test(tail)) return true;
    if (/\bsubject to credit approval,\s*(?:(?:suppliers?|vendors?|distributors?)\s+)?(?:offer|extend|invoice)?\s*$/i.test(text.slice(0, match.index))) return true;
  }
  return false;
}

// A single source can state several terms. Apply the same minimum as the plan across sources.
function shortestSupplierTermDays(text: string): number {
  let days = NaN;
  for (const match of text.matchAll(SUPPLIER_TERM_DAYS)) {
    const value = Number(match[1] ?? match[2] ?? match[3]);
    if (!Number.isFinite(days) || value < days) days = value;
  }
  return days;
}

/**
 * What one claim answering a restructuring question establishes for its
 * mechanism, or why it establishes nothing. Every gate holds (invariant 39):
 * the claim is accepted, carries a source URL, states the figure the
 * mechanism needs as a finite positive number, and says nothing that closes
 * the mechanism to a new account. PREPAYMENT reads the claim as payment
 * timing (`timingOfText`): a stated share before delivery, never arrears and
 * never a deposit with no share. SUPPLIER_TERMS reads stated net days. The
 * other mechanisms establish nothing yet. Pure.
 */
export function restructureAnswerOf(claim: Pick<ResearchClaim, 'id' | 'claim' | 'accepted' | 'sourceUrl' | 'invalidationMetAt'>, mechanism: RestructureMechanism): RestructureEvidence | { refused: string } {
  if (!claim.accepted) return { refused: 'claim is not gated (accepted)' };
  if (!claim.sourceUrl) return { refused: 'claim has no source URL' };
  if (claim.invalidationMetAt != null) return { refused: 'the claim’s invalidation condition was recorded as met' };
  const text = claim.claim.trim();
  if (NOT_OPEN.test(text) || (mechanism === 'SUPPLIER_TERMS' && conditionalSupplierTerm(text))) return { refused: 'the claim states the mechanism is closed, or open only on a condition' };
  // A question's scope cannot turn the other party's terms into financing.
  if ((mechanism === 'PREPAYMENT' && /\b(?:suppliers?|vendors?|distributors?)\b/i.test(text)) ||
      (mechanism === 'SUPPLIER_TERMS' && /\b(?:buyers?|customers?|clients?)\b/i.test(text))) {
    return { refused: 'the stated figure is not isolated to the requested counterparty' };
  }
  const base = { mechanism, claimId: claim.id, sourceUrl: claim.sourceUrl, basis: text };
  if (mechanism === 'PREPAYMENT') {
    const timing = timingOfText(text, `claim ${claim.id}`);
    if (timing.timing !== 'PREPAID') return { refused: `the claim does not state payment before delivery (${timing.timing})` };
    const share = timing.share ?? null;
    if (share === null || !Number.isFinite(share) || share <= 0 || share > 1) return { refused: 'the claim states no share of the price paid before delivery' };
    return { ...base, share };
  }
  if (mechanism === 'SUPPLIER_TERMS') {
    const days = shortestSupplierTermDays(text);
    if (!Number.isFinite(days) || days <= 0) return { refused: 'the claim states no supplier payment terms in days' };
    return { ...base, termDays: days };
  }
  return { refused: `an answer about ${mechanismWords(mechanism)} is not yet read as a figure the plan can use` };
}

/** A scoped adverse terms answer contests the mechanism, not the entire opening.
 * No terms or an unquantified positive answer is not contradictory.
 * Claims remain in the existing research ledger; only the currently usable
 * mechanism evidence is withheld until that contradiction is resolved. */
function contradictsRestructuring(claim: Pick<ResearchClaim, 'id' | 'claim' | 'accepted' | 'sourceUrl'>, mechanism: RestructureMechanism): boolean {
  if (!claim.accepted || !claim.sourceUrl) return false;
  const text = claim.claim.trim();
  const buyers = /\b(?:buyers?|customers?|clients?)\b/i.test(text);
  const suppliers = /\b(?:suppliers?|vendors?|distributors?)\b/i.test(text);
  const basis = `claim ${claim.id}`;
  const timing = timingOfText(text, basis, false);
  if (mechanism === 'PREPAYMENT') {
    if (suppliers && !buyers) return false;
    // Consume the shared timing parser's explicit non-mandatory result; do
    // not convert the ordinary no-terms UNKNOWN to a contradiction.
    return timing.timing === 'ARREARS' ||
      (timing.timing === 'UNKNOWN' && timing.basis === `${basis} does not establish a mandatory advance`) ||
      (timing.timing === 'PREPAID' && /\b(?:pre-?pay(?:ment)?|deposits?|retainers?|up[- ]?front payment)\s+(?:(?:is|are)\s+)?(?:available|offered|accepted|allowed|required)\s+only\s+(?:after|once|for|to|with)\b/i.test(text));
  }
  if (mechanism === 'SUPPLIER_TERMS') {
    if (buyers && !suppliers) return false;
    const days = shortestSupplierTermDays(text);
    const noCredit = /\b(?:no|without)\s+(?:(?:supplier|trade|payment|invoice)\s+)?(?:credit(?!\s+(?:approvals?\s+(?:required|needed)|checks?|history|applications?|reports?|scores?|cards?)\b)|payment terms|net terms)\b|\b(?:do|does) not\s+(?:offer|extend|provide|allow)\s+(?:(?:supplier|trade|payment|invoice)\s+)?(?:credit(?!\s+(?:checks?|history|applications?|reports?|scores?|cards?)\b)|payment terms|net terms|net[\s-]*\d{1,3}|terms)\b|\b(?:credit|payment terms|net terms|net[\s-]*\d{1,3})\s+(?:(?:is|are)\s+)?(?:not available|not offered|not extended|not provided|not allowed|(?:(?:available|offered|extended|provided|allowed)\s+)?only (?:after|once|for|to|with))\b/i.test(text);
    return conditionalSupplierTerm(text) || days === 0 || timing.timing === 'PREPAID' || noCredit;
  }
  return false;
}

/**
 * The accepted, sourced answers to this goal's restructuring questions, by
 * the opening each question named (§93): claim → orchestration → mission →
 * the idea the question opened (`claimsAnsweringScope`), and the opening and
 * mechanism are the question's own (`restructureQuestionOf`), never the
 * researcher's. The plan reads them on its next portfolio read
 * (`PlannedOpening.restructureEvidence`, `evidencedRestructuring`).
 */
export async function restructureEvidenceOf(
  projectId: string,
  goalId: string,
  deps: { claimsAnsweringScope?: typeof claimsAnsweringScope } = {},
): Promise<Map<string, RestructureEvidence[]>> {
  const read = deps.claimsAnsweringScope ?? claimsAnsweringScope;
  const out = new Map<string, RestructureEvidence[]>();
  const contested = new Map<string, Set<RestructureMechanism>>();
  for (const { claim, idea } of await read(projectId, goalGraphScope(goalId, ''))) {
    const asked = restructureQuestionOf(goalId, idea);
    if (!asked) continue;
    if (contradictsRestructuring(claim, asked.mechanism)) {
      const blocked = contested.get(asked.opportunityId) ?? new Set<RestructureMechanism>();
      blocked.add(asked.mechanism);
      contested.set(asked.opportunityId, blocked);
      continue;
    }
    const answer = restructureAnswerOf(claim, asked.mechanism);
    if ('refused' in answer) continue;
    const list = out.get(asked.opportunityId) ?? [];
    list.push(answer);
    out.set(asked.opportunityId, list);
  }
  for (const [openingId, blocked] of contested) {
    const safe = (out.get(openingId) ?? []).filter((answer) => !blocked.has(answer.mechanism));
    if (safe.length > 0) out.set(openingId, safe);
    else out.delete(openingId);
  }
  return out;
}
