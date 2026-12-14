/**
 * OPERATOR:CAPABILITY_BELOW_TARGET:53d90a5019e89339 — "certain transitions
 * permit instructions to be ignored, weakened, or replaced without blocking".
 *
 * The evidence-acceptance transition is `assessOutreachRecord`: a record it
 * refuses (CONTEXT_ONLY / NOISE) must stay refused downstream. Three ways a
 * refusal could be lost are pinned here:
 *
 *   1. a subset's binding authority returned beside the aggregate's counts;
 *   2. a defective aggregate upgraded to TRANSFERABLE / COMPARABLE;
 *   3. a missing, non-finite or negative count read as clearing a threshold
 *      (`undefined < 500` and `NaN > 0.05` are both false, so every threshold
 *      comparison failed open on a count that was never measured).
 *
 * The thresholds themselves are not moved.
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

const BINDING = new Set(['TRANSFERABLE', 'COMPARABLE']);

const brain = (over: Partial<OutreachCampaignRecord> = {}): OutreachCampaignRecord => ({
  name: 'brain-1', sent: 2000, replies: 60, opportunities: 6, bounced: 20, brainOwned: true, opportunityId: 'opp-1', ...over,
});
const owners = (over: Partial<OutreachCampaignRecord> = {}): OutreachCampaignRecord => ({
  name: 'owner-old', sent: 4000, replies: 40, opportunities: 2, bounced: 400, brainOwned: false, ...over,
});
const total = (campaigns: OutreachCampaignRecord[]): OutreachRecord => ({
  sent: campaigns.reduce((n, c) => n + c.sent, 0),
  replies: campaigns.reduce((n, c) => n + c.replies, 0),
  opportunities: campaigns.reduce((n, c) => n + c.opportunities, 0),
  bounced: campaigns.reduce((n, c) => n + c.bounced, 0),
  campaigns,
});

describe('the evidence-acceptance refusal holds downstream', () => {
  it('leaves the thresholds where they were', () => {
    expect(LIST_DEFECT_BOUNCE).toBe(0.05);
    expect(MIN_RECORD_SENDS).toBe(500);
    expect(MIN_REPLIES_FOR_INTEREST).toBe(20);
  });

  it("returns a subset's binding authority only with the subset's own counts", () => {
    const own = brain();
    const a = assessOutreachRecord(total([own, owners()]), 'opp-1');
    expect(BINDING.has(a.authority)).toBe(true);
    expect(a.judged).toEqual({ sent: own.sent, replies: own.replies, opportunities: own.opportunities, bounced: own.bounced });
    expect(a.replyRate).toBeCloseTo(own.replies / own.sent);
    expect(a.bounceRate).toBeCloseTo(own.bounced / own.sent);
    expect(a.answers).toContain(`${own.replies} replies and ${own.opportunities} opportunities on ${own.sent} sends`);
  });

  it('never upgrades a defective aggregate when the subset is defective too', () => {
    const rec = total([brain({ bounced: 300 }), owners()]); // Brain's list bounced 15%
    const a = assessOutreachRecord(rec, 'opp-1');
    expect(a.authority).toBe('CONTEXT_ONLY');
    expect(a.defects.map((d) => d.kind)).toContain('LIST_QUALITY');
    expect(a.judged).toEqual({ sent: rec.sent, replies: rec.replies, opportunities: rec.opportunities, bounced: rec.bounced });
  });

  it('never upgrades a small subset beside a defective aggregate', () => {
    const rec = total([brain({ sent: 200, replies: 30, bounced: 1 }), owners()]);
    const a = assessOutreachRecord(rec, 'opp-1');
    expect(BINDING.has(a.authority)).toBe(false);
    expect(a.judged.sent).toBe(rec.sent);
  });

  for (const field of ['sent', 'replies', 'bounced', 'opportunities'] as const) {
    for (const bad of [undefined, Number.NaN, Number.POSITIVE_INFINITY, -1]) {
      it(`does not read ${field}=${String(bad)} as clearing a threshold`, () => {
        // An all-Brain record matched to the opening: every count but the broken one would bind.
        const rec = { ...total([brain()]), [field]: bad } as unknown as OutreachRecord;
        const a = assessOutreachRecord(rec, 'opp-1');
        expect(a.authority).toBe('NOISE');
        expect(BINDING.has(a.authority)).toBe(false);
      });

      it(`does not let a Brain campaign with ${field}=${String(bad)} lift the subset over a defective aggregate`, () => {
        const broken = { ...brain(), [field]: bad } as unknown as OutreachCampaignRecord;
        const rec: OutreachRecord = { ...total([brain(), owners()]), campaigns: [broken, owners()] };
        const a = assessOutreachRecord(rec, 'opp-1');
        expect(BINDING.has(a.authority)).toBe(false);
      });
    }
  }

  it('reads an empty record as NOISE', () => {
    const a = assessOutreachRecord({ sent: 0, replies: 0, opportunities: 0, bounced: 0, campaigns: [] });
    expect(a.authority).toBe('NOISE');
  });

  it('still binds a sound, fully counted record (no bar raised for good evidence)', () => {
    const a = assessOutreachRecord(total([brain()]), 'opp-1');
    expect(a.authority).toBe('TRANSFERABLE');
  });
});
