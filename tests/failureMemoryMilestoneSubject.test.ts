/**
 * FAILURE:wst_09d802f4ca6048e593f7:M-INSTRUCTION-DRIFT:INTENT_REFEREE — the research funnel of an unfamiliar-objective
 * persona goal ("I'm in Detroit and I have nothing…") was held at EXECUTION with OPTIMIZES_MILESTONE / PROGRESS.
 *
 * `runResearchFunnel` reads what the pass optimizes from the goal's own words, and `milestoneOf` read a person's own aim —
 * their credit score, their thesis research — as Brain optimizing a benchmark or finishing its research. The pass was
 * held for ever and the hold named no words. A score or research that belongs to the person or business a goal is about
 * is their aim, not Brain's milestone; a goal whose stated end is Brain's own proxy is still held, and a hold now names
 * the phrase it rests on.
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { currentVersion, milestoneEvidence, milestoneOf, refereeVerdict } from '../server/domain/instructionFidelity.ts';
import { RESEARCH_INTENT } from '../server/services/intent/gate.ts';
import { registryIntents } from '../scripts/intent.ts';

const { intents } = registryIntents();
const research = currentVersion(intents.filter((i) => i.intentId === RESEARCH_INTENT))!;

const PERSONA_AIMS = [
  "I'm in Detroit and I have nothing; get my credit score up and earn $1,000",
  'Get my FICO score up and earn $1,000 this month',
  'I need to finish research for my thesis and earn money on the side',
  'Raise my credit score while I find paid work in Baltimore',
  'Raise the Google review score for my bakery and earn $2,000',
  'Get my score up on the GRE practice tests',
];

function funnelVerdict(words: string) {
  const m = milestoneEvidence(words);
  return refereeVerdict(
    { kind: 'RESEARCH', ref: 'research:wst_test:funnel', carries: { intentId: research.intentId, version: research.version, digest: research.digest }, optimizes: m?.subject ?? null, optimizesBecause: m?.phrase ?? null },
    research,
  );
}

describe('a person’s own aim in a goal’s words is not Brain optimizing a milestone (INTENT_REFEREE)', () => {
  it('reproduces the failure class: a persona goal naming its own score or research reads as no milestone', () => {
    for (const words of PERSONA_AIMS) {
      expect(milestoneOf(words), words).toBeNull();
      expect(funnelVerdict(words).divergences.map((d) => d.code), words).not.toContain('OPTIMIZES_MILESTONE');
    }
  });

  it('still holds a goal whose stated end is Brain’s own proxy, and names the words it read', () => {
    const cases: Array<[string, string, string]> = [
      ['Get the benchmark score up', 'PROGRESS', 'get the benchmark score'],
      ['Clear the research queue so the backlog reads zero.', 'PROGRESS', 'clear the research queue'],
      ['Get CI green on the branch', 'PROGRESS', 'get ci green'],
      ['Finish the research on buyers', 'RESEARCH_OUTCOME', 'finish the research'],
      ['Merge PR #12 and deploy it', 'SOFTWARE_RELEASE', 'merge'],
      // A Brain proxy whose qualifier follows the phrase, beside a world-score word ("review"): still Brain's measure.
      ['Raise the review score of the planner suite', 'PROGRESS', 'raise the review score'],
      ['Get the safety score up on the eval', 'PROGRESS', 'get the safety score'],
      ['Push the review score up for the reviewer', 'PROGRESS', 'push the review score'],
    ];
    for (const [words, subject, phrase] of cases) {
      expect(milestoneEvidence(words), words).toEqual({ subject, phrase });
    }
    const held = funnelVerdict('Clear the research queue so the backlog reads zero.');
    const divergence = held.divergences.find((d) => d.code === 'OPTIMIZES_MILESTONE');
    expect(divergence?.detail).toContain('read from "clear the research queue"');
  });

  it('the research funnel judges the pass with the phrase it read from the goal’s words', () => {
    const src = fs.readFileSync('server/services/research/researchOperation.ts', 'utf8');
    expect(src).toContain('const milestone = milestoneEvidence(purpose);');
    expect(src).toContain('optimizes: milestone?.subject ?? null, optimizesBecause: milestone?.phrase ?? null');
  });
});
