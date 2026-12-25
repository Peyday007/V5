import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assessOutreachRecord, reportedSendRatioScenario } from '../server/services/goals/evidenceAuthority.ts';

describe('Goal 3: portfolio evidence from provider analytics', () => {
  it('never promotes an email-event ratio to a buyer conversion estimate based on the campaign name or opening ID', () => {
    const c = { name: 'Brain: opening A', sent: 800, replies: 24, opportunities: 3, bounced: 8, brainOwned: true, opportunityId: 'opp_a' };
    const record = { ...c, campaigns: [c] };
    for (const requested of [null, 'opp_a', 'other']) {
      const a = assessOutreachRecord(record, requested);
      expect(a.authority).toBe('CONTEXT_ONLY');
      expect(a.defects.map(d => d.kind)).toContain('UNSCOPED_SEND_EVENTS');
    }
  });
  it('actual repeated Neighbor Card receipts do not supply a missing count or unique mature prospect denominator', () => {
    const raw = JSON.parse(readFileSync(new URL('../docs/goal3/2026-12-24-observation-receipts.json', import.meta.url), 'utf8'));
    const counts = (line: string) => {
      const m = /delivery: (\d+) sent, (\d+) bounced, (\d+) replied, (\d+) leads in the campaign/.exec(line)!;
      return { sent: +m[1], bounced: +m[2], replies: +m[3], listedLeads: +m[4] };
    };
    const actual = counts(raw.latest.line);
    expect(actual).toEqual(counts(raw.prior.line));
    expect(actual).toEqual({ sent: 1294, bounced: 19, replies: 13, listedLeads: 448 });
    expect(reportedSendRatioScenario(actual)).toBeNull();
  });
  it('a complete aggregate supplies descriptive ratios only and contradictory or unknown counts give no scenario', () => {
    const counts = { sent: 800, replies: 24, opportunities: 3, bounced: 8 };
    expect(reportedSendRatioScenario(counts)).toEqual({ low: 3 / 800, high: 24 / 800 });
    for (const broken of [
      { ...counts, replies: 801 }, { ...counts, opportunities: 25 }, { ...counts, bounced: 801 },
      { ...counts, replies: -1 }, { ...counts, bounced: undefined }, { ...counts, sent: 0 },
    ]) expect(reportedSendRatioScenario(broken)).toBeNull();
  });
  it('unexposed records and fewer than the minimum sends remain noise, not evidence of failure', () => {
    expect(assessOutreachRecord({ sent: 0, replies: 0, opportunities: 0, bounced: 0 }).authority).toBe('NOISE');
  });
});
