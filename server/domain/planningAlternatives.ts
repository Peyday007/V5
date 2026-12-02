/**
 * Whether a revision compared materially different arrangements, or only channel variants of one (research-system
 * release 04, F-15).
 *
 * The audit's $10K goal went through sixteen revisions centred on one opening, and the only alternative any of them
 * named was the same offer through another channel. A channel variant is a real alternative for the channel; it is
 * not a comparison of arrangements (who pays, for what, by which mechanism). This reads a revision's own records — its
 * strategy, its `alternatives`, its `excluded` — beside the openings the goal holds, and says which it is:
 *
 *  - COMPARED — an alternative names a materially different arrangement (another opening's mechanism or offer, or an
 *    arrangement whose words are not the strategy's offer through a channel), every available opening of a different
 *    arrangement was set aside with a reason, or the revision records a reasoned comparison that none is relevant.
 *  - CHANNEL_VARIANTS_ONLY — every alternative (if any) is the strategy's own offer through another channel, and the
 *    goal holds openings of a different arrangement nobody compared (`candidates`).
 *  - NO_ARRANGEMENT_COMPARED — the same, with no other arrangement among the openings: a reasoned comparison (or a
 *    constructed different arrangement) is what is missing.
 *
 * It imposes no count of alternatives and refuses nothing: the continuation turns a gap into one action, which ends
 * like every other once it was attempted on unchanged inputs. Pure.
 */
export type ArrangementComparisonStatus = 'COMPARED' | 'CHANNEL_VARIANTS_ONLY' | 'NO_ARRANGEMENT_COMPARED' | 'NO_ALTERNATIVES';

export interface ArrangementOpening {
  opportunityId: string;
  title: string;
  /** The opening's transaction mechanism (`CashMechanism`), or null. */
  mechanism: string | null;
  /** What is offered (`offerScope`), or null. */
  offer: string | null;
}

export interface ArrangementComparison {
  status: ArrangementComparisonStatus;
  /** The alternatives read as the strategy's own offer through another channel. */
  channelVariants: string[];
  /** Openings of a materially different arrangement that no alternative or exclusion compared. */
  candidates: { opportunityId: string; title: string; mechanism: string | null }[];
  reason: string;
}

const CHANNEL = /\b(?:e-?mail(?:s|ing)?|cold|warm|outreach|outbound|inbound|linkedin|twitter|x\.com|facebook|instagram|tiktok|youtube|reddit|upwork|fiverr|marketplace|platform|channel|channels|ads?|advert\w*|paid|ppc|seo|content|referral\w*|partner\w*|affiliate\w*|phone|calls?|calling|sms|text(?:ing)?|dm|dms|direct|messag\w*|instantly|campaign\w*|newsletter|community|forum|listing|list|lists|via|through|using|instead|another|other|different|alternative|second|same|offer|channel)\b/gi;
const STOP = new Set(['the', 'and', 'for', 'with', 'from', 'into', 'onto', 'this', 'that', 'their', 'them', 'our', 'your', 'per', 'any', 'all', 'one', 'two', 'its', 'are', 'was', 'not', 'but', 'than', 'then', 'who', 'what', 'which', 'each', 'more', 'less', 'small', 'local']);
/** An alternative that says, in so many words, that it is the same offer. */
const SAME_OFFER = /\b(?:same|identical|existing)\s+(?:offer|service|product|package|deliverable)\b/i;
/** A recorded comparison establishing no materially different arrangement is relevant. */
const NONE_RELEVANT = /\b(?:no|none)\b[^.]{0,60}\b(?:other|different|alternative)\b[^.]{0,40}\b(?:arrangements?|mechanisms?|business models?|offers?)\b/i;

function tokens(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(CHANNEL, ' ')
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3 && !STOP.has(w) && !/^\d+$/.test(w))
      .map((w) => w.replace(/(?:ing|ed|es|s)$/, '')),
  );
}

/** Whether an alternative reads as the strategy's own offer through another channel. */
export function isChannelVariant(alternative: string, strategyWords: string): boolean {
  if (SAME_OFFER.test(alternative)) return true;
  const a = tokens(alternative);
  if (a.size === 0) return true;
  const s = tokens(strategyWords);
  let shared = 0;
  for (const w of a) if (s.has(w)) shared++;
  return shared / a.size >= 0.6;
}

const norm = (x: string | null) => (x ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
/** The arrangement an opening is: its mechanism and what it offers. */
export function arrangementKey(o: Pick<ArrangementOpening, 'mechanism' | 'offer'>): string {
  return `${norm(o.mechanism)}|${norm(o.offer)}`;
}

export function compareArrangements(input: {
  strategy: { title: string; why: string; opportunityIds: readonly string[] };
  alternatives: ReadonlyArray<{ title: string; why: string }>;
  excluded?: ReadonlyArray<{ opportunityId: string; why: string }>;
  /** The openings the goal holds (its own and those weighed), strategy members included. */
  openings: readonly ArrangementOpening[];
}): ArrangementComparison {
  const members = input.openings.filter((o) => input.strategy.opportunityIds.includes(o.opportunityId));
  const memberKeys = new Set(members.map(arrangementKey));
  const memberMechanisms = new Set(members.map((m) => norm(m.mechanism)).filter(Boolean));
  const strategyWords = [input.strategy.title, ...members.map((m) => `${m.title} ${m.offer ?? ''}`)].join(' ');
  // A different arrangement: another mechanism, or the same mechanism offering something else.
  const others = input.openings.filter((o) => !input.strategy.opportunityIds.includes(o.opportunityId) && !memberKeys.has(arrangementKey(o)) && (o.mechanism || o.offer));
  const named = (text: string, o: ArrangementOpening) => text.includes(o.opportunityId) || (o.title.trim().length >= 8 && text.toLowerCase().includes(o.title.trim().toLowerCase().slice(0, 60)));
  const channelVariants: string[] = [];
  let different = false;
  for (const alt of input.alternatives) {
    const text = `${alt.title} ${alt.why}`;
    if (NONE_RELEVANT.test(text) && alt.why.trim().length >= 20) return { status: 'COMPARED', channelVariants, candidates: [], reason: `a reasoned comparison is recorded: "${alt.title.slice(0, 120)}" — ${alt.why.slice(0, 200)}` };
    const namedOther = others.find((o) => named(text, o));
    const namedSame = input.openings.find((o) => named(text, o) && !others.includes(o) && !input.strategy.opportunityIds.includes(o.opportunityId) && memberMechanisms.has(norm(o.mechanism)));
    if (namedOther) different = true;
    else if (namedSame || isChannelVariant(alt.title, strategyWords)) channelVariants.push(alt.title);
    else different = true;
  }
  if (different) return { status: 'COMPARED', channelVariants, candidates: [], reason: 'an alternative of a materially different arrangement is recorded' };
  // No alternative at all is another gap with its own owners (EVALUATE_OPENING, NO_PLAN_UNJUSTIFIED), not this one.
  if (!input.alternatives.length) return { status: 'NO_ALTERNATIVES', channelVariants, candidates: [], reason: 'the revision names no alternative' };
  const setAside = new Set((input.excluded ?? []).filter((x) => x.why.trim()).map((x) => x.opportunityId));
  const candidates = others.filter((o) => !setAside.has(o.opportunityId)).map((o) => ({ opportunityId: o.opportunityId, title: o.title, mechanism: o.mechanism }));
  if (others.length && !candidates.length) return { status: 'COMPARED', channelVariants, candidates: [], reason: 'every opening of a different arrangement was set aside with a reason' };
  const variants = `its alternatives (${channelVariants.map((t) => `"${t.slice(0, 80)}"`).join(', ')}) are the strategy's offer through other channels`;
  return candidates.length
    ? { status: 'CHANNEL_VARIANTS_ONLY', channelVariants, candidates, reason: `${variants}; ${candidates.length} opening(s) of a different arrangement were not compared: ${candidates.slice(0, 5).map((c) => `${c.opportunityId} (${c.mechanism ?? 'mechanism unstated'})`).join(', ')}` }
    : { status: 'NO_ARRANGEMENT_COMPARED', channelVariants, candidates: [], reason: `${variants}, and no opening of a different arrangement is held; compare a materially different arrangement, or record why none is relevant` };
}
