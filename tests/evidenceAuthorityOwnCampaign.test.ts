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
  LIST_DEFECT_BOUNCE,
  MIN_RECORD_SENDS,
  MIN_REPLIES_FOR_INTEREST,
  type OutreachCampaignRecord,
  type OutreachRecord,
} from '../server/services/goals/evidenceAuthority.ts';
import { evaluateGoalPortfolio, measuredReplyInterval, withMeasuredReply } from '../server/services/goals/portfolio.ts';
import { GOAL_10K_LIMITS, GOAL_10K_OPENINGS, GOAL_10K_RECORD } from './fixtures/goal10k.ts';

const withCampaign = (c: OutreachCampaignRecord): OutreachRecord => ({
  sent: GOAL_10K_RECORD.sent + c.sent,
  replies: GOAL_10K_RECORD.replies + c.replies,
  opportunities: GOAL_10K_RECORD.opportunities + c.opportunities,
  bounced: GOAL_10K_RECORD.bounced + c.bounced,
  campaigns: [...GOAL_10K_RECORD.campaigns, c],
});

const sound: OutreachCampaignRecord = { name: 'Brain: opening A', sent: 800, replies: 24, opportunities: 3, bounced: 8, brainOwned: true, opportunityId: 'opp_a' };

describe('a Brain-owned campaign on a sound list is judged on its own counts', () => {
  it('thresholds are unchanged', () => {
    expect(LIST_DEFECT_BOUNCE).toBe(0.05);
    expect(MIN_RECORD_SENDS).toBe(500);
    expect(MIN_REPLIES_FOR_INTEREST).toBe(20);
  });

  it('workspace-wide (as both production callers ask) it informs the estimate instead of being folded into the owner\'s campaigns', () => {
    const a = assessOutreachRecord(withCampaign(sound));
    expect(a.authority).toBe('COMPARABLE');
    expect(a.defects.map((d) => d.kind)).not.toContain('LIST_QUALITY');
    expect(a.defects.map((d) => d.kind)).not.toContain('DIFFERENT_OFFER');
    expect(a.replyRate).toBeCloseTo(24 / 800);
  });

  it('for the opening it was run for, it binds', () => {
    expect(assessOutreachRecord(withCampaign(sound), 'opp_a').authority).toBe('TRANSFERABLE');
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

/*
 * Review finding repair-F1: the assessment judged Brain's subset, but both
 * callers built the reply interval from the whole workspace (4,896 sends at an
 * 8.25% bounce rate) and labelled it "measured on a sound list for a comparable
 * offer". The interval a plan receives must come from the counts that were judged.
 */
describe('the interval a plan receives comes from the record the assessment judged', () => {
  const subsetCounts = { sent: sound.sent, replies: sound.replies, opportunities: sound.opportunities, bounced: sound.bounced };

  it('the assessment names the counts it judged', () => {
    expect(assessOutreachRecord(withCampaign(sound)).judged).toEqual(subsetCounts);
    const aggregate = assessOutreachRecord(GOAL_10K_RECORD);
    expect(aggregate.judged).toEqual({ sent: GOAL_10K_RECORD.sent, replies: GOAL_10K_RECORD.replies, opportunities: GOAL_10K_RECORD.opportunities, bounced: GOAL_10K_RECORD.bounced });
  });

  it('the portfolio applies the Brain subset\'s interval as the respond floor, and its reading is one consistent record', () => {
    const portfolio = evaluateGoalPortfolio({ ...GOAL_10K_LIMITS, openings: GOAL_10K_OPENINGS, measuredRates: withCampaign(sound), worlds: 50, seed: 3, causal: false });
    const reading = portfolio.measuredRates!;
    const expected = measuredReplyInterval(subsetCounts)!;
    expect(reading.applied).toBe('FLOOR_OF_RANGE');
    expect(reading.assessment.authority).toBe('COMPARABLE');
    expect({ sent: reading.sent, replies: reading.replies, opportunities: reading.opportunities, bounced: reading.bounced }).toEqual(subsetCounts);
    expect(reading.low).toBeCloseTo(expected.low, 12);
    expect(reading.high).toBeCloseTo(expected.high, 12);
    expect(reading.bounced / reading.sent).toBeCloseTo(reading.assessment.bounceRate, 12);
    expect(reading.replies / reading.sent).toBeCloseTo(reading.assessment.replyRate, 12);
    // What a card with an unknown reply rate receives is the subset's floor, not the workspace's.
    const unknown = GOAL_10K_OPENINGS.find((o) => o.repeatable && o.agreedValue <= 0 && !o.channel && o.respond.value === null && o.respond.provenance !== 'EVIDENCE' && o.respond.provenance !== 'HISTORICAL');
    if (unknown) {
      const applied = withMeasuredReply(unknown, reading, reading.applied as 'FLOOR_OF_RANGE');
      if (applied !== unknown) expect(applied.respond.low).toBeCloseTo(Math.min(expected.low, applied.respond.high!), 12);
    }
  });

  it('the owner\'s defective workspace alone still reaches a plan only as the as-is floor', () => {
    const portfolio = evaluateGoalPortfolio({ ...GOAL_10K_LIMITS, openings: GOAL_10K_OPENINGS, measuredRates: GOAL_10K_RECORD, worlds: 50, seed: 3, causal: false });
    expect(portfolio.measuredRates!.applied).toBe('AS_IS_FLOOR_ONLY');
    expect(portfolio.measuredRates!.sent).toBe(GOAL_10K_RECORD.sent);
  });
});
