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
import { GOAL_10K_RECORD } from './fixtures/goal10k.ts';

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

describe('the reading names whose campaigns it measured', () => {
  it('judged on Brain\'s own subset, it quotes Brain\'s campaigns as Brain\'s, never as the owner\'s earlier ones', () => {
    const a = assessOutreachRecord(withCampaign(sound));
    expect(a.authority).toBe('COMPARABLE');
    // The counts quoted are the subset's: they must be attributed to Brain's campaign.
    expect(a.answers).toContain('24 replies and 3 opportunities on 800 sends');
    expect(a.answers).not.toMatch(/how the owner's earlier campaigns performed/);
    expect(a.answers).toMatch(/Brain's own campaigns? \(Brain: opening A\)/);
    // And it says the owner's other campaigns in the workspace were judged apart, not silently dropped.
    const all = withCampaign(sound);
    expect(a.answers).toContain(`${all.sent} sends in all`);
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
