/**
 * What a historical result is allowed to say about a plan (§99).
 *
 * A measured result is evidence about the implementation that produced it:
 * its list, its offer, its copy, its sending set-up, its moment. It transfers
 * to a new plan only as far as the new plan repeats that implementation.
 * Production, 2026-11-09: the owner's Instantly workspace had sent 4,096 emails
 * across four campaigns for other offers, from lists that bounced 9.7%, and
 * that record was applied to every cold-outreach opening Brain modelled (#649).
 * A redesigned campaign (verified list, a different offer) was judged by the
 * old campaigns' failure, and the plan sank to coverage of ~0%.
 *
 * The rule here is the one `quant/pool.ts` already applies to published
 * evidence: a difference on a dimension that matters excludes the observation
 * from the estimate, and a defect in how it was measured is named rather than
 * averaged in. Aggregate counts are retained as context. A send-ratio
 * stress case is illustrative, not a measured lower bound for a new plan.
 *
 * Provider analytics count email events and unique replies, not deduplicated,
 * delivered, eligible, mature prospects with an exact offer and implementation.
 * Even a Brain-named campaign or an opening ID does not supply that missing
 * provenance. These aggregates provide only descriptive historical context
 * and an explicitly hypothetical send-ratio stress case, not a rate estimate.
 */

/** One campaign's own counts, as the provider reports them. */
export interface OutreachCampaignRecord {
  campaignId?: string;
  name: string;
  sent: number;
  replies: number;
  opportunities: number;
  bounced: number;
  /** Whether Brain created and ran it for the opening being judged. */
  brainOwned?: boolean;
  /** The opening it was run for, when Brain ran it. */
  opportunityId?: string | null;
}

export interface OutreachRecord {
  sent: number;
  replies: number;
  opportunities: number;
  bounced: number;
  campaigns?: OutreachCampaignRecord[];
}

/**
 * Hard-bounce share above which the list, not the market, is what was
 * measured. Instantly targets under 2% and pauses a campaign by itself at 5%
 * (help.instantly.ai/en/articles/16034903), so a record over 5% was sent from a
 * reputation its own platform would have stopped.
 */
export const LIST_DEFECT_BOUNCE = 0.05;
/** Below this many sends a reply rate locates nothing (one reply moves it by 0.2 points). */
export const MIN_RECORD_SENDS = 500;
/** A record with fewer replies than this cannot say how many of them were interested. */
export const MIN_REPLIES_FOR_INTEREST = 20;

/** Invalidate legacy quantitative forecasts whose inference policy allowed send-event buyer rates. */
export const OUTREACH_EVIDENCE_POLICY = 'unique-mature-buyer-required-v3-reconciled-observations' as const;

export type EvidenceAuthority =
  /** Measured on this plan's own implementation: it binds the estimate. */
  | 'TRANSFERABLE'
  /** A comparable implementation: it informs the estimate as a discounted observation. */
  | 'COMPARABLE'
  /** A different or defective implementation: it bounds the as-is floor, never the redesigned estimate. */
  | 'CONTEXT_ONLY'
  /** Too small to say anything. */
  | 'NOISE';

export interface EvidenceDefect {
  kind: 'LIST_QUALITY' | 'DIFFERENT_OFFER' | 'SMALL_SAMPLE' | 'FEW_REPLIES' | 'UNSCOPED_SEND_EVENTS' | 'INVALID_COUNTS';
  sentence: string;
}

export interface EvidenceAssessment {
  authority: EvidenceAuthority;
  defects: EvidenceDefect[];
  /** What the record does answer, in one sentence. */
  answers: string;
  /** Why it does or does not bind a redesigned implementation. */
  sentence: string;
  bounceRate: number;
  replyRate: number;
  /**
   * Exact reported counts assessed. Ownership by campaign name is not cohort
   * provenance; preserve the aggregate as descriptive context.
   */
  judged: { sent: number; replies: number; opportunities: number; bounced: number };
}

const pct = (x: number) => `${(x * 100).toFixed(x < 0.01 ? 2 : 1)}%`;

/**
 * Judge an outreach record against the opening it would be applied to.
 * `opportunityId` null means "any cold-outreach opening" (the workspace-wide use).
 */
export function assessOutreachRecord(record: OutreachRecord, opportunityId: string | null = null): EvidenceAssessment {
  const bounceRate = record.sent > 0 ? record.bounced / record.sent : 0;
  const replyRate = record.sent > 0 ? record.replies / record.sent : 0;
  const defects: EvidenceDefect[] = [{
    kind: 'UNSCOPED_SEND_EVENTS',
    sentence: 'email sends and unique replies are different units; there is no deduplicated mature eligible buyer denominator or exact offer/implementation receipt',
  }];
  if (!consistentSendCounts(record)) defects.push({ kind: 'INVALID_COUNTS', sentence: 'missing or inconsistent provider counts cannot define a send-ratio scenario' });
  if (record.sent < MIN_RECORD_SENDS) {
    defects.push({ kind: 'SMALL_SAMPLE', sentence: `${record.sent} sends is under the ${MIN_RECORD_SENDS} a reply rate needs` });
  }
  if (bounceRate > LIST_DEFECT_BOUNCE) {
    const worst = (record.campaigns ?? [])
      .filter((c) => c.sent > 0)
      .map((c) => `${c.name} ${pct(c.bounced / c.sent)}`)
      .join(', ');
    defects.push({
      kind: 'LIST_QUALITY',
      sentence: `${pct(bounceRate)} of sends bounced (over the ${pct(LIST_DEFECT_BOUNCE)} at which the list and the sender's reputation, not the market, are being measured)${worst ? `: ${worst}` : ''}`,
    });
  }
  const campaigns = record.campaigns ?? [];
  const matched = opportunityId === null ? 0 : campaigns.filter((c) => c.brainOwned && c.opportunityId === opportunityId).reduce((n, c) => n + c.sent, 0);
  // Brain's own campaigns are Brain's implementation; the owner's other campaigns are not.
  const allBrains = campaigns.length > 0 && campaigns.every((c) => c.brainOwned);
  if (matched === 0 && !allBrains) {
    const names = campaigns.filter((c) => !c.brainOwned).map((c) => c.name).filter(Boolean);
    defects.push({
      kind: 'DIFFERENT_OFFER',
      sentence: `measured on other offers, lists and copy${names.length ? ` (${names.slice(0, 6).join(', ')})` : ''}, not on the implementation being planned`,
    });
  }
  if (record.replies < MIN_REPLIES_FOR_INTEREST) {
    defects.push({ kind: 'FEW_REPLIES', sentence: `${record.replies} replies cannot say what share were interested` });
  }
  const authority: EvidenceAuthority = record.sent < MIN_RECORD_SENDS ? 'NOISE' : 'CONTEXT_ONLY';
  // Name whose campaigns the counts are: the record may be Brain's own subset, the owner's, or both.
  const brainNames = campaigns.filter((c) => c.brainOwned).map((c) => c.name).filter(Boolean);
  const whose = allBrains
    ? `Brain's own campaign${campaigns.length === 1 ? '' : 's'}${brainNames.length ? ` (${brainNames.slice(0, 6).join(', ')})` : ''}`
    : brainNames.length > 0
      ? `the workspace's campaigns (Brain's own and the owner's earlier ones)`
      : `the owner's earlier campaigns`;
  const answers = `how ${whose} performed as they were run: ${record.replies} replies and ${record.opportunities} opportunities on ${record.sent} sends (${pct(replyRate)} replies per send, ${pct(bounceRate)} bounced per send)`;
  const sentence = authority === 'NOISE'
    ? 'It is too small to say anything about a buyer reply rate.'
    : `It does not bind a buyer-rate estimate: ${defects.filter((d) => d.kind !== 'FEW_REPLIES').map((d) => d.sentence).join('; ')}. Complete consistent counts can illustrate a send-ratio stress scenario, not a measured probability or lower bound on a new offer.`;
  return { authority, defects, answers, sentence, bounceRate, replyRate, judged: { sent: record.sent, replies: record.replies, opportunities: record.opportunities, bounced: record.bounced } };
}

type ReportedSendCounts = { sent: number; replies?: number | null; opportunities?: number | null; bounced?: number | null };

function isCount(x: unknown): x is number {
  return typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;
}

function consistentSendCounts(r: ReportedSendCounts): r is Required<{ [K in keyof ReportedSendCounts]: number }> {
  return isCount(r.sent) && isCount(r.replies) && isCount(r.opportunities) && isCount(r.bounced)
    && r.replies <= r.sent && r.opportunities <= r.replies && r.bounced <= r.sent;
}

/** Two reported ratios for an illustrative stress case, not confidence bounds.
 * Missing or contradictory counts must not be silently replaced or clamped.
 */
export function reportedSendRatioScenario(r: ReportedSendCounts): { low: number; high: number } | null {
  if (!consistentSendCounts(r) || r.sent < MIN_RECORD_SENDS) return null;
  return { low: r.opportunities / r.sent, high: r.replies / r.sent };
}
