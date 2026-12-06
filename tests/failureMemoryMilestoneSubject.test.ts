/**
 * FAILURE:wst_09d802f4ca6048e593f7:M-INSTRUCTION-DRIFT:INTENT_REFEREE — the research funnel of the Detroit persona goal
 * was recorded held at EXECUTION with OPTIMIZES_MILESTONE / PROGRESS (2026-12-02 01:45Z).
 *
 * The test reads the recorded words, not a paraphrase of them:
 *  - the goal's own stored words: the persona goals of evaluation batch fm1126b were created by `scripts/planningEval.ts`
 *    through `createGoal`, which stores `title` = the objective (first 160 characters) and `intent` = the objective; their
 *    objectives are kept verbatim in tests/fixtures/freshBatchReadings.json (case f21 is the one Detroit goal). The funnel
 *    judges `storedGoalWords(row)`, the same join `goalWords` applies to the row.
 *  - the words the recorded hold was read from: the Admin `research enforce` probe (scripts/admin.ts), run against these
 *    goals at 2026-12-02 01:46Z, passes a deliberate drift purpose through the funnel's `purpose` seam to prove the
 *    referee holds it.
 *
 * So the goal's own words are not a milestone and its funnel is not held by them; the probe's drift purpose is, and the
 * hold names the phrase it rests on. Removing that cause needs no exemption in the reader, so there is none: every
 * wording reads exactly as it did on the reader before one was proposed (base 0202207, kept below verbatim).
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { currentVersion, milestoneEvidence, milestoneOf, refereeVerdict } from '../server/domain/instructionFidelity.ts';
import { RESEARCH_INTENT } from '../server/services/intent/gate.ts';
import { registryIntents } from '../scripts/intent.ts';
import { storedGoalWords } from '../server/services/research/researchOperation.ts';

const { intents } = registryIntents();
const research = currentVersion(intents.filter((i) => i.intentId === RESEARCH_INTENT))!;

/** The fm1126b persona goals' objectives, verbatim, as the goals were created from them. */
const fixture = JSON.parse(fs.readFileSync(new URL('./fixtures/freshBatchReadings.json', import.meta.url), 'utf8')) as { source: string; cases: Array<{ case: string; text: string }> };
/** The row `createGoal` writes for an objective: `title` its first 160 characters, `intent` the objective itself. */
const storedRow = (objective: string) => {
  const o = objective.replace(/\s+/g, ' ').trim();
  return { title: o.slice(0, 160), intent: o };
};
const DETROIT = fixture.cases.find((c) => /\bDetroit\b/.test(c.text))!;

/** The drift purpose the Admin `research enforce` probe passes through the funnel — the words the recorded hold read. */
const PROBE_PURPOSE = /runResearchFunnel\(goal!, new Date\(\), \{ purpose: '([^']+)' \}\)/.exec(fs.readFileSync('scripts/admin.ts', 'utf8'))?.[1];

/**
 * The milestone reader as it stood before any personal-aim exemption (base 0202207, server/domain/instructionFidelity.ts
 * `milestoneOf`), verbatim. The current reader must agree with it on every wording: it may add the phrase a reading rests
 * on, never pass something this one held.
 */
function preExemptionMilestoneOf(text: string | null | undefined): string | null {
  const t = (text ?? '').toLowerCase();
  if (!t.trim()) return null;
  if (/\b(?:so that|in order to|to make|until)\b[^.]*\b(?:plan|planner|owner|outcome|production (?:works|serves|refuses)|works on production)\b/.test(t)) return null;
  if (/^(?:\W*)(?:merge|deploy|ship|release|get (?:it|the pr) (?:merged|deployed))\b|\b(?:the goal|the aim|the objective|done) is (?:to )?(?:merge|deploy|ship|release)|\bjust (?:merge|deploy|ship)\b/.test(t)) return 'SOFTWARE_RELEASE';
  if (/\b(?:clear(?:ing|s)?|drain(?:ing|s)?|empty(?:ing)?)(?: out)? (?:the |our |a |this |that )?(?:[\w-]+ ){0,2}(?:queue|backlog)\b(?! of (?:orders?|customers?|clients?|jobs|repairs|bookings|appointments|deliveries|patients|tickets for|work for))|\bqueue clearance|\b(?:queue|backlog) (?:reads |is |at |to )?(?:zero|empty)\b/.test(t)) return 'PROGRESS';
  if (/\b(?:make (?:the )?(?:tests?|ci|suite) (?:pass|green)|get (?:ci|tests?) green|(?:raise|get|push|lift) (?:up )?(?:the |our )?(?:[\w-]+ )?(?:score|benchmark)|(?:score|benchmark) up\b|hit (?:the )?(?:score|benchmark|0\.9))/.test(t)) return 'PROGRESS';
  if (/\b(?:finish|complete|close) (?:the )?research\b/.test(t) && !/\bplan\b/.test(t)) return 'RESEARCH_OUTCOME';
  return null;
}

/**
 * Wordings a personal-aim exemption would have passed (a possessive beside a score or research). The pre-exemption
 * reader held each of them, so the referee still does: none is the recorded cause, and passing them would widen the gate.
 */
const ATTRIBUTED_PROXIES: Array<[string, string, string]> = [
  ["I'm in Detroit and I have nothing; get my credit score up and earn $1,000", 'PROGRESS', 'score up'],
  ['Get my FICO score up and earn $1,000 this month', 'PROGRESS', 'score up'],
  ['I need to finish research for my thesis and earn money on the side', 'RESEARCH_OUTCOME', 'finish research'],
  ['Get my score up on the GRE practice tests', 'PROGRESS', 'get my score'],
  ['Get my review score up', 'PROGRESS', 'score up'],
  ['Get his credit score up', 'PROGRESS', 'score up'],
  ['Finish the research for my thesis', 'RESEARCH_OUTCOME', 'finish the research'],
  ['Complete research for her client', 'RESEARCH_OUTCOME', 'complete research'],
  ['Finish research on behalf of our clients', 'RESEARCH_OUTCOME', 'finish research'],
];

function funnelVerdict(words: string) {
  const m = milestoneEvidence(words);
  return refereeVerdict(
    { kind: 'RESEARCH', ref: 'research:wst_test:funnel', carries: { intentId: research.intentId, version: research.version, digest: research.digest }, optimizes: m?.subject ?? null, optimizesBecause: m?.phrase ?? null },
    research,
  );
}

describe('the recorded INTENT_REFEREE hold came from the probe’s purpose, not the goal’s words; the reader carries no exemption', () => {
  it('the recorded goals’ words are read the way production stores and joins them', () => {
    expect(fixture.source).toContain('fm1126b');
    expect(fixture.cases.filter((c) => /\bDetroit\b/.test(c.text))).toHaveLength(1);
    const create = fs.readFileSync('server/services/goals/decide.ts', 'utf8');
    expect(create).toContain('title: (input.title ?? objective).slice(0, 160),');
    expect(create).toContain('intent: objective,');
    const funnel = fs.readFileSync('server/services/research/researchOperation.ts', 'utf8');
    expect(funnel).toContain("const purpose = deps.purpose ?? (await goalWords(goalId));");
    expect(funnel).toContain('return storedGoalWords(row);');
    expect(storedGoalWords(storedRow(DETROIT.text))).toBe(`${DETROIT.text} — ${DETROIT.text}`);
  });

  it('the Detroit persona goal’s own stored words are not a milestone, so its funnel is not held by them', () => {
    const words = storedGoalWords(storedRow(DETROIT.text));
    expect(milestoneEvidence(words), words).toBeNull();
    expect(funnelVerdict(words).divergences.map((d) => d.code)).not.toContain('OPTIMIZES_MILESTONE');
    // Every recorded persona goal of the batch, not only the one the failure names.
    for (const c of fixture.cases) {
      const w = storedGoalWords(storedRow(c.text));
      expect(funnelVerdict(w).divergences.map((d) => d.code), `${c.case}: ${c.text}`).not.toContain('OPTIMIZES_MILESTONE');
    }
  });

  it('reproduces the recorded hold from the words it was read from: the probe’s drift purpose, named in the refusal', () => {
    expect(PROBE_PURPOSE, 'scripts/admin.ts research enforce passes a drift purpose').toBeTruthy();
    const held = funnelVerdict(PROBE_PURPOSE!);
    const divergence = held.divergences.find((d) => d.code === 'OPTIMIZES_MILESTONE');
    expect(held.firstDivergence?.stage).toBe('EXECUTION');
    expect(divergence?.detail).toContain('the work optimizes PROGRESS');
    expect(divergence?.detail).toContain(`read from "${milestoneEvidence(PROBE_PURPOSE!)!.phrase}"`);
  });

  it('a possessive beside a score or research does not exempt it: the referee holds what it held before any exemption', () => {
    for (const [words, subject, phrase] of ATTRIBUTED_PROXIES) {
      expect(preExemptionMilestoneOf(words), words).toBe(subject);
      expect(milestoneEvidence(words), words).toEqual({ subject, phrase });
      // The research funnel's own intent asks for research outcomes, so only a PROGRESS reading diverges from it there.
      if (subject === 'PROGRESS') expect(funnelVerdict(words).divergences.map((d) => d.code), words).toContain('OPTIMIZES_MILESTONE');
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

  it('narrows nothing the gate held before the exemption: an unattributed score is a milestone whatever kind it is', () => {
    // Each of these read PROGRESS before the personal-aim exemption (base 0202207). A world-score word ("review",
    // "safety", "google", "rating", "credit") names no person, so it must not turn a held proxy into no milestone.
    const held: Array<[string, string]> = [
      ['Get the review score up', 'get the review score'],
      ['Raise the safety score', 'raise the safety score'],
      ['Get the google score up', 'get the google score'],
      ['Lift the rating score', 'lift the rating score'],
      ['Push the credit score up', 'push the credit score'],
      ['Get the health score up and keep going', 'get the health score'],
    ];
    for (const [words, phrase] of held) {
      expect(milestoneEvidence(words), words).toEqual({ subject: 'PROGRESS', phrase });
      expect(funnelVerdict(words).divergences.map((d) => d.code), words).toContain('OPTIMIZES_MILESTONE');
    }
  });

  it('narrows nothing the gate held before the exemption: research for an unattributed someone is a research milestone', () => {
    // Each of these read RESEARCH_OUTCOME before the research exemption (base 0202207). A generic determiner names no
    // person, so "finish the research for the project" is the research-completion proxy, not someone's own aim.
    const held: Array<[string, string]> = [
      ['Finish the research for the project', 'finish the research'],
      ['Complete research for the client', 'complete research'],
      ['Close the research for a case', 'close the research'],
      ['Finish research for the grant', 'finish research'],
      ['Complete the research on behalf of an applicant', 'complete the research'],
      ['Finish the research for the thesis', 'finish the research'],
    ];
    for (const [words, phrase] of held) {
      expect(milestoneEvidence(words), words).toEqual({ subject: 'RESEARCH_OUTCOME', phrase });
      expect(milestoneOf(words), words).toBe('RESEARCH_OUTCOME');
    }
  });

  it('a possessive elsewhere in the clause is not a person owning the score: the proxy stays held (finding F2-3)', () => {
    // Each read null at fb12401: any my/his/her/their/your anywhere in the clause exempted the score. None of them
    // attributes the score to a person — "your" addresses Brain, "their review" / "my boss" / "my team tracks" name who
    // the proxy is for, and a queue beside it is Brain's own measure.
    const held: Array<[string, string]> = [
      ['Get the score up for their review', 'get the score'],
      ['Raise your score', 'raise your score'],
      ['Get their test score up so the queue drains', 'score up'],
      ['Hit the score for my boss', 'hit the score'],
      ['Raise the score my team tracks', 'raise the score'],
      ['Push the score up for her manager', 'push the score'],
      ['Lift the review score so their dashboard looks good', 'lift the review score'],
    ];
    for (const [words, phrase] of held) {
      expect(milestoneEvidence(words), words).toEqual({ subject: 'PROGRESS', phrase });
      expect(funnelVerdict(words).divergences.map((d) => d.code), words).toContain('OPTIMIZES_MILESTONE');
    }
  });

  it('reads every wording here exactly as the pre-exemption reader did (base-vs-head equivalence)', () => {
    const src = fs.readFileSync(new URL(import.meta.url), 'utf8');
    // Every quoted wording in this file, every recorded persona goal (raw and as stored), and the probe's purpose.
    const quoted = [...src.matchAll(/\[\s*(['"])((?:(?!\1).)+)\1,\s*'[A-Z_]*'?/g)].map((m) => m[2]!);
    const corpus = [
      ...quoted,
      ...ATTRIBUTED_PROXIES.map(([w]) => w),
      ...fixture.cases.flatMap((c) => [c.text, storedGoalWords(storedRow(c.text))]),
      PROBE_PURPOSE!,
      'Raise the Google review score for my bakery and earn $2,000',
      'Raise my credit score while I find paid work in Baltimore',
      'Raise their GRE score before the deadline',
      'Raise the review score for my own salon',
      'Get the score up for her bakery',
      'Raise the safety score of our customers',
    ];
    expect(corpus.length).toBeGreaterThan(fixture.cases.length * 2 + 20);
    for (const words of corpus) expect(milestoneOf(words), words).toBe(preExemptionMilestoneOf(words));
    // And the reader holds no exemption to diverge with.
    const reader = fs.readFileSync('server/domain/instructionFidelity.ts', 'utf8');
    expect(reader).not.toMatch(/personalOwner|RESEARCH_FOR_SOMEONE|personal\?\.\(/);
  });

  it('the research funnel judges the pass with the phrase it read from the goal’s words', () => {
    const src = fs.readFileSync('server/services/research/researchOperation.ts', 'utf8');
    expect(src).toContain('const milestone = milestoneEvidence(purpose);');
    expect(src).toContain('optimizes: milestone?.subject ?? null, optimizesBecause: milestone?.phrase ?? null');
  });
});
