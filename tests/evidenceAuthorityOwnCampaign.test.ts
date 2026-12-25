/**
 * OPERATOR:CAPABILITY_BELOW_TARGET:c8d28bf24aa7992c — goals "repeatedly
 * rejected with NEEDS_EVIDENCE despite multiple readings; same evidence types
 * missing each time".
 *
 * Both production callers (goals/portfolio.ts, planning/revisionModel.ts) hand
 * `assessOutreachRecord` the whole Instantly workspace. Once Brain runs its own
 * campaign on a sound list, that campaign sits beside the owner's older ones
 * for other offers, and the record was judged only as the aggregate: the
 * owner's campaigns made it DIFFERENT_OFFER and their bounces made it
 * LIST_QUALITY, so Brain's own measurement was CONTEXT_ONLY on every reading
 * and the measured reply rate it gathered could never inform a plan. A defect
 * is named, not averaged in — and here the defect lives in other campaigns.
 */
import { describe, expect, it } from 'vitest';
import {
  assessOutreachRecord,
  reportedSendRatioScenario,
  LIST_DEFECT_BOUNCE,
  MIN_RECORD_SENDS,
  MIN_REPLIES_FOR_INTEREST,
  type OutreachCampaignRecord,
  type OutreachRecord,
} from '../server/services/goals/evidenceAuthority.ts';
import { GOAL_10K_RECORD } from './fixtures/goal10k.ts';
import { evaluateGoalPortfolio } from '../server/services/goals/portfolio.ts';
import type { ModelInput, ModelledOpportunity } from '../server/services/cash/goalScenario.ts';

const withCampaign = (c: OutreachCampaignRecord): OutreachRecord => ({
  sent: GOAL_10K_RECORD.sent + c.sent,
  replies: GOAL_10K_RECORD.replies + c.replies,
  opportunities: GOAL_10K_RECORD.opportunities + c.opportunities,
  bounced: GOAL_10K_RECORD.bounced + c.bounced,
  campaigns: [...GOAL_10K_RECORD.campaigns, c],
});

const sound: OutreachCampaignRecord = { name: 'Brain: opening A', sent: 800, replies: 24, opportunities: 3, bounced: 8, brainOwned: true, opportunityId: 'opp_a' };

describe('Brain-owned campaigns do not establish a buyer cohort from send events', () => {
  it('thresholds are unchanged', () => {
    expect(LIST_DEFECT_BOUNCE).toBe(0.05);
    expect(MIN_RECORD_SENDS).toBe(500);
    expect(MIN_REPLIES_FOR_INTEREST).toBe(20);
  });

  it('workspace-wide evidence cannot bind without a deduplicated cohort and exact offer', () => {
    const all = withCampaign(sound);
    const a = assessOutreachRecord(all);
    expect(a.authority).toBe('CONTEXT_ONLY');
    expect(a.defects.map((d) => d.kind)).toContain('UNSCOPED_SEND_EVENTS');
    expect(a.replyRate).toBeCloseTo(all.replies / all.sent);
  });

  it('even an opening ID does not establish the exact eligible buyer cohort', () => {
    expect(assessOutreachRecord(withCampaign(sound), 'opp_a').authority).toBe('CONTEXT_ONLY');
  });

  it('the owner\'s defective campaigns alone stay CONTEXT_ONLY', () => {
    expect(assessOutreachRecord(GOAL_10K_RECORD).authority).toBe('CONTEXT_ONLY');
  });

  it('no bar is lowered: a Brain campaign over 5% bounce, or under 500 sends, never informs the estimate', () => {
    const bouncy = { ...sound, bounced: 60 };
    expect(assessOutreachRecord(withCampaign(bouncy)).authority).toBe('CONTEXT_ONLY');
    expect(assessOutreachRecord(withCampaign(bouncy), 'opp_a').authority).toBe('CONTEXT_ONLY');
    const small = { ...sound, sent: 300, bounced: 3 };
    expect(assessOutreachRecord(withCampaign(small)).authority).toBe('CONTEXT_ONLY');
    expect(assessOutreachRecord(withCampaign(small), 'opp_a').authority).toBe('CONTEXT_ONLY');
  });
});

describe('the reading names whose campaigns it measured', () => {
  it('makes the scope of a mixed workspace explicit without treating a Brain-named subset as a buyer cohort', () => {
    const all = withCampaign(sound);
    const a = assessOutreachRecord(all);
    expect(a.authority).toBe('CONTEXT_ONLY');
    expect(a.answers).toContain(`${all.replies} replies and ${all.opportunities} opportunities on ${all.sent} sends`);
    expect(a.answers).toMatch(/Brain's own and the owner's earlier ones/);
  });

  it('the owner\'s campaigns alone are still read as the owner\'s earlier campaigns', () => {
    const a = assessOutreachRecord(GOAL_10K_RECORD);
    expect(a.answers).toMatch(/^how the owner's earlier campaigns performed as they were run: /);
  });

  it('a mixed record that stays aggregate says it is mixed', () => {
    const bouncy = { ...sound, bounced: 60 };
    const a = assessOutreachRecord(withCampaign(bouncy));
    expect(a.authority).toBe('CONTEXT_ONLY');
    expect(a.answers).not.toMatch(/how the owner's earlier campaigns performed/);
    expect(a.answers).toMatch(/Brain's own and the owner's earlier ones/);
  });
});

/*
 * Review finding F1 on 9a742fb: the assessment judged Brain's subset COMPARABLE, but both callers built the reply
 * interval — and the floor applied as FLOOR_OF_RANGE — from the whole workspace (4896 sent, 404 bounced: 8.25%,
 * over LIST_DEFECT_BOUNCE), labelled "measured on a sound list for a comparable offer". What a plan receives must be
 * the record the authority was judged on.
 */
describe('what a plan receives is the record the authority was judged on', () => {
  const fixed = (value: number): ModelInput => ({ value, low: value, high: value, provenance: 'EVIDENCE', source: null, note: '' });
  const swept = (low: number, high: number): ModelInput => ({ value: null, low, high, provenance: 'UNKNOWN', source: null, note: '' });
  const opening = (id: string, respond: ModelInput, index: number): ModelledOpportunity => ({
    opportunity: { id, title: `Opening ${id}` } as ModelledOpportunity['opportunity'],
    index, tier: 'QUALIFIED', repeatable: true, price: fixed(1500), capital: fixed(60), hours: fixed(2), daysToCash: fixed(3), close: fixed(0.2),
    respond, directCost: fixed(100), volume: fixed(500), agreed: false, agreedValue: 0, agreedDeals: 0, fulfilledBy: null, competitiveAward: false,
  });
  const limits = { remaining: 10_000, daysLeft: 24, capitalCeiling: 3000, beforeProof: 375, perWeek: 750, resources: '40 emails a day', worlds: 1500, seed: 7 };

  it('the assessment carries the reported aggregate; names and IDs are not cohort proof', () => {
    const all = withCampaign(sound);
    expect(assessOutreachRecord(all).judged).toEqual({ sent: all.sent, replies: all.replies, opportunities: all.opportunities, bounced: all.bounced });
    expect(assessOutreachRecord(GOAL_10K_RECORD).judged.sent).toBe(GOAL_10K_RECORD.sent);
  });

  it('the portfolio preserves the base plan and keeps send ratios only as a hypothetical stress scenario', () => {
    const all = withCampaign(sound);
    const counts = reportedSendRatioScenario(all)!;
    const openings = [opening('swept', swept(0.00001, 0.00002), 1), opening('card', fixed(0.03), 2)];
    const result = evaluateGoalPortfolio({ ...limits, openings, measuredRates: all });
    const plain = evaluateGoalPortfolio({ ...limits, openings });
    const m = result.measuredRates!;
    expect(m.assessment.authority).toBe('CONTEXT_ONLY');
    expect(m.applied).toBe('AS_IS_FLOOR_ONLY');
    expect({ sent: m.sent, replies: m.replies, opportunities: m.opportunities, bounced: m.bounced }).toEqual(assessOutreachRecord(all).judged);
    expect(m.low).toBeCloseTo(counts.low, 12);
    expect(m.high).toBeCloseTo(counts.high, 12);
    expect(result.demand.find((d) => d.opportunityId === 'swept')!.respond).toEqual(plain.demand.find((d) => d.opportunityId === 'swept')!.respond);
    expect(result.demand.find((d) => d.opportunityId === 'card')!.respond.p50).toBeCloseTo(0.03, 9);
  });

  it('a record that stays aggregate is still the as-is floor only, on its own aggregate counts', () => {
    const bouncy = withCampaign({ ...sound, bounced: 60 });
    const openings = [opening('swept', swept(0.00001, 0.00002), 1), opening('card', fixed(0.03), 2)];
    const m = evaluateGoalPortfolio({ ...limits, openings, measuredRates: bouncy, worlds: 300 }).measuredRates!;
    expect(m.applied).toBe('AS_IS_FLOOR_ONLY');
    expect(m.sent).toBe(bouncy.sent);
    expect(m.low).toBeCloseTo(reportedSendRatioScenario(bouncy)!.low, 12);
  });
});
