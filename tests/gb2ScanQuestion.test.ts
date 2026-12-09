import { describe, expect, it } from 'vitest';
import { SEARCH_BUCKETS } from '../server/services/cash/discovery.ts';
import { scanQuestion } from '../server/services/industry/questions.ts';

describe('standing commercial scan questions', () => {
  const input = {
    bucket: SEARCH_BUCKETS[0]!,
    path: ['Commercial cleaning'],
    objective: null,
    round: 2,
    foundSoFar: 1,
  };

  it('allows earlier sources to answer a material gap from the prior round', () => {
    const gap = 'Which liability requirements do contracts impose on independent operators?';
    const question = scanQuestion({ ...input, gaps: [gap] });

    expect(question).toContain(gap);
    expect(question).toContain('Use relevant sources regardless of publication date');
    expect(question).not.toContain('what has been published since');
  });

  it('keeps the publication window for an ordinary repeat scan', () => {
    const question = scanQuestion(input);

    expect(question).toContain('what has been published since');
    expect(question).not.toContain('regardless of publication date');
  });
});
