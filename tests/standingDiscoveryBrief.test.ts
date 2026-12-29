import { describe, it, expect } from 'vitest';
import { standingDiscoveryBrief, standingLaneInstruction } from '../server/services/freeLane/standingDiscoveryBrief.ts';

describe('standing discovery required-evidence priority', () => {
  // Labeled controlled fixture reflecting the observed lane split, not a new opportunity.
  const lanes = [
    { id: 'demand_signal', description: 'Specific open published request with a date and URL.', necessity: 'REQUIRED' },
    { id: 'economics', description: 'Published price or cost.', necessity: 'CONDITIONAL' },
    { id: 'demand_closed', description: 'A request that is no longer open.', necessity: 'CONDITIONAL' },
  ];
  it('retains necessity and targets only the declared required lanes first', () => {
    const brief = standingDiscoveryBrief('Find an opening.', 'Find an opening. Prior gap: no specific opening.', lanes);
    expect(brief.lanes).toEqual(lanes);
    expect(brief.packet).toBe('Prior gap: no specific opening.');
    expect(standingLaneInstruction(brief.lanes)).toContain('REQUIRED evidence lanes: demand_signal');
    expect(standingLaneInstruction(brief.lanes)).not.toContain('REQUIRED evidence lanes: demand_signal, economics');
    expect(standingLaneInstruction(brief.lanes)).toContain('Keep conditional findings separate');
  });
  it('retains differing material scope even when the question prefix repeats', () => {
    const q = 'Q'.repeat(401) + ' exact question end';
    const p = 'Q'.repeat(400) + ' altered context and specific prior gap';
    expect(standingDiscoveryBrief(q, p, lanes).packet).toBe(p);
    expect(standingDiscoveryBrief(q, q, lanes).packet).toBeNull();
    expect(standingDiscoveryBrief('Find a source.', ' Find   a source. ', lanes).packet).toBeNull();
    expect(standingDiscoveryBrief('', 'Scope only', lanes).packet).toBe('Scope only');
  });
  it('bounds long supplemental context without discarding its end or inventing absence', () => {
    const p = 'begin ' + 'a'.repeat(5000) + ' end: unresolved cost';
    const packet = standingDiscoveryBrief('question', p, lanes).packet!;
    expect(packet.length).toBeLessThanOrEqual(4000);
    expect(packet.startsWith('begin ')).toBe(true);
    expect(packet.endsWith('end: unresolved cost')).toBe(true);
    expect(packet).toContain('[additional context omitted due to limit]');
  });
  it('is opportunity agnostic and does not promote conditional or unknown lanes', () => {
    const input = [{ id: 'delivery', description: 'Capacity', necessity: 'REQUIRED' },
      { id: 'terms', description: 'Terms', necessity: 'REQUIRED' },
      { id: 'price', description: 'Price', necessity: 'CONDITIONAL' },
      { id: 'unknown', description: 'Unknown', necessity: 'OTHER' }];
    const brief = standingDiscoveryBrief('Question', '', input);
    expect(standingLaneInstruction(brief.lanes)).toContain('REQUIRED evidence lanes: delivery, terms');
    expect(brief.lanes[3]).toEqual({ id: 'unknown', description: 'Unknown' });
    expect(standingLaneInstruction(standingDiscoveryBrief('q', '', input.slice(2)).lanes)).toBe('');
  });
});
