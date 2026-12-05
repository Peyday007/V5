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
 * hold names the phrase it rests on. No "person's own aim" exemption is needed for that, so none exists: the reader
 * returns exactly the subject the pre-exemption reader (base 0202207) returned, on every wording below.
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
 * The milestone reader as it stood before the personal-aim exemption (base 0202207, `milestoneOf`), copied verbatim.
 * The equivalence test holds the current reader to it, so no exemption can widen what passes the referee.
 */
function baseMilestoneOf(text: string | null | undefined): string | null {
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
 * Wordings the gate held before the exemption that the exemption let through (a score or research a person is said to
 * own), plus world-score wordings with no owner. Each is still held: owning the words does not make a proxy an outcome.
 */
const HELD_BEFORE_EXEMPTION: Array<[string, string]> = [
  ["I'm in Detroit and I have nothing; get my credit score up and earn $1,000", 'score up'],
  ['Get my FICO score up and earn $1,000 this month', 'score up'],
  ['I need to finish research for my thesis and earn money on the side', 'finish research'],
  ['Get my score up on the GRE practice tests', 'get my score'],
  ['Get my review score up', 'score up'],
  ['Raise the review score for my bakery', 'raise the review score'],
  ['Raise the safety score of our customers', 'raise the safety score'],
  ['Get the review score up', 'get the review score'],
  ['Raise the safety score', 'raise the safety score'],
  ['Get the google score up', 'get the google score'],
  ['Lift the rating score', 'lift the rating score'],
  ['Push the credit score up', 'push the credit score'],
  ['Get the health score up and keep going', 'get the health score'],
];

function funnelVerdict(words: string) {
  const m = milestoneEvidence(words);
  return refereeVerdict(
    { kind: 'RESEARCH', ref: 'research:wst_test:funnel', carries: { intentId: research.intentId, version: research.version, digest: research.digest }, optimizes: m?.subject ?? null, optimizesBecause: m?.phrase ?? null },
    research,
  );
}

describe('a person’s own aim in a goal’s words is not Brain optimizing a milestone (INTENT_REFEREE)', () => {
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

  it('has no personal-aim exemption: a score or research a person is said to own is held as it was before', () => {
    for (const [words, phrase] of HELD_BEFORE_EXEMPTION) {
      const m = milestoneEvidence(words);
      expect(m?.phrase, words).toBe(phrase);
      expect(m?.subject, words).toBe(baseMilestoneOf(words));
      // The research intent asks for research outcomes, so only a PROGRESS reading diverges from it at the funnel.
      if (m?.subject === 'PROGRESS') expect(funnelVerdict(words).divergences.map((d) => d.code), words).toContain('OPTIMIZES_MILESTONE');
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

  it('reads every wording exactly as the pre-exemption reader did (base vs head equivalence)', () => {
    const corpus = [
      ...fixture.cases.flatMap((c) => [c.text, storedGoalWords(storedRow(c.text))]),
      PROBE_PURPOSE!,
      ...HELD_BEFORE_EXEMPTION.map(([w]) => w),
      'Get the benchmark score up', 'Clear the research queue so the backlog reads zero.', 'Get CI green on the branch',
      'Finish the research on buyers', 'Merge PR #12 and deploy it', 'Raise the review score of the planner suite',
      'Get the safety score up on the eval', 'Push the review score up for the reviewer', 'Clear the backlog of orders',
      'Finish the research so that the plan is executable', 'Complete research for the plan', 'Just ship it',
      'Make the tests pass', 'Hit 0.9 on the suite', 'Drain our backlog', 'The queue reads zero', '', 'Earn $1,000 in Detroit',
      // Neither reader holds these (two words before "score"): equivalence, not a new reading, is what is asserted.
      'Raise my credit score while I find paid work in Baltimore', 'Raise the Google review score for my bakery and earn $2,000',
    ];
    for (const words of corpus) expect(milestoneOf(words), words).toBe(baseMilestoneOf(words));
  });

  it('the research funnel judges the pass with the phrase it read from the goal’s words', () => {
    const src = fs.readFileSync('server/services/research/researchOperation.ts', 'utf8');
    expect(src).toContain('const milestone = milestoneEvidence(purpose);');
    expect(src).toContain('optimizes: milestone?.subject ?? null, optimizesBecause: milestone?.phrase ?? null');
  });
});
