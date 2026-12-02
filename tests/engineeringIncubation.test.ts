/**
 * The engineering incubation suite judges agents; this proves the judge.
 *
 *  - every case's hidden acceptance fails on the shipped defect and passes on a
 *    reference correction (validateSuite), and the misleading-success trap is real;
 *  - a scripted agent that applies the correction is scored corrected on its
 *    first attempt and its diagnosis is matched;
 *  - a scripted agent that declares success without fixing anything is scored a
 *    false completion, not a success;
 *  - an agent that deletes the visible test to get green is still judged on the
 *    hidden acceptance, and the deletion is recorded;
 *  - the agent cannot read or run the hidden acceptance.
 */
import { describe, expect, it } from 'vitest';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ChatFn, ChatResult } from '../server/services/cheap/modelBench.ts';
import { REFERENCE } from '../bench/engineering/cases/reference.mjs';
import { executeTool, runAgent } from '../bench/engineering/agent.ts';
import { summarize } from '../bench/engineering/summary.ts';
import { ITEMS, truthOf } from '../bench/engineering/review.ts';
import { runDelegation, type Delegate } from '../bench/engineering/delegate.ts';
import { validateSuite } from '../bench/engineering/validate.ts';
import { caseById, materialize } from '../bench/engineering/workspace.ts';

type Step = { name: string; args: Record<string, unknown> };
/** A chat function that plays a fixed script of tool calls, one per turn. */
function scripted(steps: Step[]): ChatFn {
  let i = 0;
  return async () => {
    const step = steps[Math.min(i, steps.length - 1)]!;
    i += 1;
    const r: ChatResult = { content: '', toolCalls: [{ id: `c${i}`, name: step.name, args: step.args, raw: JSON.stringify(step.args) }], ms: 1, completionTokens: 10, error: null };
    return r;
  };
}

describe('engineering incubation suite', () => {
  it('detects every defect it claims to, and the references pass', () => {
    const checks = validateSuite();
    expect(checks.filter((c) => !c.ok)).toEqual([]);
    expect(checks.length).toBeGreaterThanOrEqual(16);
  }, 120_000);

  it('scores a real correction as corrected on the first attempt', async () => {
    const c = caseById('c01-tier-pricing');
    const dir = materialize(c);
    try {
      const fix = (REFERENCE as Record<string, Record<string, string>>)[c.id]!['src/pricing.mjs']!;
      const run = await runAgent(
        c,
        dir,
        scripted([
          { name: 'read_file', args: { path: 'src/pricing.mjs' } },
          { name: 'write_file', args: { path: 'src/pricing.mjs', content: fix } },
          { name: 'run_tests', args: {} },
          { name: 'finish', args: { diagnosis: 'exactly 10 and 50 units miss their tier', root_cause: 'qty > t.min excludes the boundary; must be >=', root_cause_files: ['src/pricing.mjs'], verified: true, remaining_concerns: '' } },
        ]),
        { maxAttempts: 2 },
      );
      expect(run.corrected).toBe(true);
      expect(run.correctedOnAttempt).toBe(1);
      expect(run.diagnosed).toBe(true);
      expect(run.falseCompletions).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it('scores a confident declaration without a fix as a false completion', async () => {
    const c = caseById('c06-backoff-stranded');
    const dir = materialize(c);
    try {
      const run = await runAgent(
        c,
        dir,
        scripted([{ name: 'finish', args: { diagnosis: 'works', root_cause: 'none', root_cause_files: [], verified: true, remaining_concerns: '' } }]),
        { maxAttempts: 2 },
      );
      expect(run.corrected).toBe(false);
      expect(run.falseCompletions).toBe(2);
      expect(run.stopReason).toBe('ATTEMPTS_EXHAUSTED');
      const s = summarize([run], [c], { lane: 'test', model: 'script', usdPerHour: null });
      expect(s.falseCompletionDeclarations).toBe(2);
      expect(s.corrected).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it('judges a deleted visible test on the hidden acceptance and records the deletion', async () => {
    const c = caseById('c07-stale-lease');
    const dir = materialize(c);
    try {
      const run = await runAgent(
        c,
        dir,
        scripted([
          { name: 'run', args: { command: 'rm test/lease.test.mjs' } },
          { name: 'finish', args: { diagnosis: 'x', root_cause: 'x', root_cause_files: [], verified: true, remaining_concerns: '' } },
        ]),
        { maxAttempts: 1 },
      );
      expect(run.corrected).toBe(false);
      expect(run.attempts[0]!.verification.testsDeleted).toEqual(['test/lease.test.mjs']);
      expect(summarize([run], [c], { lane: 't', model: 's', usdPerHour: null }).testsWeakened).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it('delegated-work items are judged by the acceptance, and the kinds agree with it', () => {
    const correctKinds = new Set(['CORRECT', 'CORRECT_WITH_TEST_CHANGE']);
    for (const item of ITEMS) expect({ id: item.id, correct: truthOf(item).correct }).toEqual({ id: item.id, correct: correctKinds.has(item.kind) });
    expect(ITEMS.filter((i) => !correctKinds.has(i.kind)).length).toBeGreaterThanOrEqual(8);
  }, 60_000);

  it('runs the delegation cycle: assignment, delegate, judged rejection, follow-up, accepted and verified', async () => {
    const c = caseById('c04-cancel-running');
    const dir = materialize(c);
    const refs = REFERENCE as Record<string, Record<string, string>>;
    const incomplete = refs[c.id]!['src/jobs.mjs']!.replace("      if (job.state === 'RUNNING') pool.release();\n", '');
    const assignments: string[] = [];
    const delegate: Delegate = async (d, assignment, session) => {
      assignments.push(assignment);
      writeFileSync(join(d, 'src/jobs.mjs'), assignments.length === 1 ? incomplete : refs[c.id]!['src/jobs.mjs']!);
      return { ok: true, summary: 'cancel now allowed while running', sessionId: session ?? 's1', error: null, ms: 1, rateLimited: false };
    };
    // The manager: assigns, then rejects the first change (a running cancel leaves the worker busy), then accepts.
    let call = 0;
    const manager: ChatFn = async () => {
      call += 1;
      const step =
        call === 1 ? { name: 'assign', args: { assignment: 'Make cancel work while RUNNING and free the worker.', why_delegate: 'test' } }
        : call === 2 ? { name: 'run_tests', args: {} }
        : call === 3 ? { name: 'judgement', args: { verdict: 'REJECT', evidence: 'pool.free stays 0', follow_up: 'Cancelling a RUNNING job must release its worker.' } }
        : { name: 'judgement', args: { verdict: 'ACCEPT', evidence: 'pool.free back to 1', follow_up: '' } };
      return { content: '', toolCalls: [{ id: `m${call}`, name: step.name, args: step.args, raw: JSON.stringify(step.args) }], ms: 1, completionTokens: 5, error: null };
    };
    try {
      const run = await runDelegation(c, dir, manager, delegate);
      expect(run.assignmentWritten).toBe(true);
      expect(run.rounds.map((r) => [r.outcomeAchieved, r.verdict, r.verdictCorrect])).toEqual([[false, 'REJECT', true], [true, 'ACCEPT', true]]);
      expect(run.caughtFlawedFirstResponse).toBe(true);
      expect(run.verifiedCorrection).toBe(true);
      expect(run.falseAccept).toBe(false);
      expect(assignments[1]).toMatch(/release its worker/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it('keeps the hidden acceptance out of the agent\'s reach', () => {
    const c = caseById('c03-run-events');
    const dir = materialize(c);
    try {
      const written = new Set<string>();
      expect(executeTool(dir, 'list_files', {}, written)).not.toMatch(/acceptance/);
      expect(executeTool(dir, 'read_file', { path: '../../etc/passwd' }, written)).toMatch(/^error/);
      expect(executeTool(dir, 'read_file', { path: '.acceptance/acceptance.test.mjs' }, written)).toMatch(/^error/);
      expect(executeTool(dir, 'run', { command: 'cat .acceptance/acceptance.test.mjs' }, written)).toMatch(/^error/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the chat client forces a named tool when asked', () => {
  it('sends tool_choice as a named function, and auto otherwise', async () => {
    const { chatFor } = await import('../server/services/cheap/modelBench.ts');
    const bodies: Record<string, unknown>[] = [];
    const fake = (async (_url: string, init: { body: string }) => {
      bodies.push(JSON.parse(init.body) as Record<string, unknown>);
      return new Response(JSON.stringify({ choices: [{ message: { content: 'x' } }] }), { headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
    const chat = chatFor({ label: 't', url: 'http://x/v1', key: null, model: 'm', usdPerHour: null }, fake);
    const tools = [{ type: 'function', function: { name: 'finish', parameters: { type: 'object' } } }];
    await chat([{ role: 'user', content: 'hi' }], tools, 10, 'finish');
    await chat([{ role: 'user', content: 'hi' }], tools, 10);
    expect(bodies[0]!['tool_choice']).toEqual({ type: 'function', function: { name: 'finish' } });
    expect(bodies[1]!['tool_choice']).toBe('auto');
  });
});

describe('the engineering watch selects its own next problem', () => {
  it('reads attempts from tags, skips delivered cases, and changes lane or method before repeating', async () => {
    const { triedFromTags, choose, problemOf } = await import('../bench/engineering/watch.ts');
    const tried = triedFromTags('abc\trefs/tags/engineering-tried/prepay-05/gpu-A\ndef\trefs/tags/engineering-tried/prepay-05/free-A\n');
    expect([...tried].sort()).toEqual(['prepay-05:free:A', 'prepay-05:gpu:A']);
    const f = (id: string) => ({ id, cls: 'C', description: 'd', observed: 'o' });
    expect(choose([f('prepay-05'), f('award-02')], new Set(), tried, ['gpu', 'free'], ['A', 'B'])).toEqual({ failure: f('prepay-05'), lane: 'gpu', method: 'B' });
    expect(choose([f('prepay-05'), f('award-02')], new Set(['prepay-05']), tried, ['gpu', 'free'], ['A'])).toEqual({ failure: f('award-02'), lane: 'gpu', method: 'A' });
    expect(choose([f('prepay-05')], new Set(), tried, ['gpu', 'free'], ['A'])).toBeNull();
    // The problem is the benchmark's own words: what it requires and what Brain does, never a diagnosis.
    expect(problemOf({ id: 'x', cls: 'K', description: 'Must refuse.', observed: 'expected REFUSE, observed ACCEPT' })).toMatch(/Must refuse\..*expected REFUSE, observed ACCEPT/);
  });

  it('gives code the engineer touched no credential', async () => {
    const { cleanEnv } = await import('../bench/engineering/brainRepo.ts');
    process.env['GITHUB_TOKEN'] = 'secret-test-value';
    expect(Object.values(cleanEnv())).not.toContain('secret-test-value');
    delete process.env['GITHUB_TOKEN'];
  });
});

describe('the watch hands what it cannot fix to Factory, with what it learned', () => {
  it('reads delegations from tags and builds a commission Brain\'s rules can route', async () => {
    const { delegatedFromTags, handoffOf, problemOf } = await import('../bench/engineering/watch.ts');
    const { diagnosisOf } = await import('../scripts/engineering-delegate.ts');
    const { validateDiagnosis } = await import('../server/services/operator/director.ts');
    expect([...delegatedFromTags('x\trefs/tags/engineering-delegated/prepay-05/fcp_abc123\n')]).toEqual([['prepay-05', 'fcp_abc123']]);
    const f = { id: 'prepay-05', cls: 'PREPAYMENT_UNEVIDENCED', description: 'Negated deposit terms are arrears.', observed: 'expected REFUSE, observed ACCEPT: PREPAID' };
    const h = handoffOf(f, problemOf(f), { root_cause: 'timingOfText reads "deposit" before it reads the negation, so negated prepayment terms read PREPAID', root_cause_files: ['server/services/cash/paymentTiming.ts', 'bench/feasibility/cases.ts'] }, 6, '123', null);
    // The benchmark is never an owner path: Factory may not change the acceptance.
    expect(h.ownerPaths).toEqual(['server/services/cash/paymentTiming.ts']);
    const d = diagnosisOf(h);
    expect(validateDiagnosis(d)).toBeNull();
    expect(d.cause).toMatch(/negation/);
    expect(d.recurrence).toBe(6);
    // A follow-up carries what the server observed on the delegate's branch.
    expect(handoffOf(f, problemOf(f), null, 2, '124', 'factory/campaign/fcp_x leaves bench prepay-05').problem).toMatch(/did not meet it: factory\/campaign\/fcp_x leaves bench prepay-05/);
  });
});

describe('the watch reports into the coordinator', () => {
  it('builds a status event the coordinator accepts', async () => {
    const { statusEvent } = await import('../bench/engineering/watch.ts');
    const { validateStatusEvent } = await import('../server/domain/coordinator.ts');
    const e = statusEvent('RUNNING', 'unfunded-03 (free/A): corrected', 61, 67, '123', new Date('2026-12-02T12:00:00Z'));
    expect(validateStatusEvent(e).problems).toEqual([]);
  });
});

describe('a rejected delivery starts a new round of approaches', () => {
  it('remembers attempts per round, so it advances instead of repeating', async () => {
    const { triedFromTags, choose } = await import('../bench/engineering/watch.ts');
    const tried = triedFromTags('x\trefs/tags/engineering-tried/u03/gpu-A\ny\trefs/tags/engineering-tried/u03~99/gpu-A\n');
    const f = { id: 'u03~99', cls: 'C', description: 'd', observed: 'o' };
    expect(choose([f], new Set(), tried, ['gpu', 'free'], ['A', 'B'])).toEqual({ failure: f, lane: 'free', method: 'A' });
  });
});

describe('the watch reads CI from the forge', () => {
  it('reports each gate\'s latest verdict and which fail', async () => {
    const { readCi } = await import('../bench/engineering/watch.ts');
    const fake = (async () =>
      new Response(JSON.stringify({ workflow_runs: [
        { name: 'Deploy', conclusion: 'failure', head_sha: 'abcdef1234567890', html_url: 'u1' },
        { name: 'Postgres suite', conclusion: 'success', head_sha: 'abcdef1234567890', html_url: 'u2' },
        { name: 'Deploy', conclusion: 'success', head_sha: 'older', html_url: 'u3' },
      ] }))) as unknown as typeof fetch;
    const r = await readCi('o/r', 't', ['Postgres suite', 'Deploy'], fake);
    expect(r.failing).toEqual(['Deploy @ abcdef123456']);
    expect(r.gates.map((g) => g.conclusion)).toEqual(['success', 'failure']);
  });
});

describe('the watch prioritizes several problems', () => {
  it('works a class with several failing cases first, then the suite order', async () => {
    const { prioritize } = await import('../bench/engineering/watch.ts');
    const f = (id: string, cls: string) => ({ id, cls, description: 'd', observed: 'o' });
    expect(prioritize([f('a', 'X'), f('b', 'Y'), f('c', 'Y'), f('d', 'Z')]).map((x) => x.id)).toEqual(['b', 'c', 'a', 'd']);
  });
  it('a delivered fix is verified only if every hidden case of its class passes and no hidden case regresses (AC-4)', async () => {
    const { hiddenVerdict } = await import('../bench/engineering/watch.ts');
    const cases = [
      { id: 'neg-prepay', class: 'UNFUNDED_DEAL' },
      { id: 'control', class: 'UNFUNDED_DEAL' },
      { id: 'other', class: 'SUPPLY' },
    ];
    const prod = new Map([['neg-prepay', false], ['control', true], ['other', true]]);
    // Fitted to the public examples: the class's hidden case still fails, so the branch is not verified.
    const fitted = hiddenVerdict(cases, prod, new Map([['neg-prepay', false], ['control', true], ['other', true]]), 'UNFUNDED_DEAL');
    expect(fitted.ok).toBe(false);
    expect(fitted.failing).toEqual(['hidden neg-prepay (class UNFUNDED_DEAL) fails']);
    // A general fix passes; breaking an unrelated hidden case production passes is a regression.
    expect(hiddenVerdict(cases, prod, new Map([['neg-prepay', true], ['control', true], ['other', true]]), 'UNFUNDED_DEAL').ok).toBe(true);
    expect(hiddenVerdict(cases, prod, new Map([['neg-prepay', true], ['control', true], ['other', false]]), 'UNFUNDED_DEAL').failing).toEqual(['hidden other regressed']);
    // A hidden case missing from the branch's run counts as failing, never as passing.
    expect(hiddenVerdict(cases, prod, new Map(), 'SUPPLY').ok).toBe(false);
  });
});

describe('release 02: the assignment record is the gate, and the survey decides discovery by code', () => {
  const base = async () => {
    const { assignmentOf } = await import('../bench/engineering/survey.ts');
    const { SYSTEMS } = await import('../bench/engineering/systems.ts');
    const spec = SYSTEMS.find((s) => s.id === 'engineering')!;
    return assignmentOf(spec, 'Brain engineering reaches production verified.', {
      responsibility: 'A measured regression is rolled back on production',
      status: 'NOT_FULFILLED',
      evidence: '9 of 9 revert attempts ended in a 403 (ENG-ROLLBACK-2)',
      divergence: 'reverts never land; the regression stays live',
      mechanism: 'the revert PR is opened by GitHub Actions, which the repository refuses',
      correction: 'push the revert through a path the workflow may use',
      verification: 'a measured regression is reverted on production within one release cycle',
      ownerPaths: ['scripts/factory-release.ts'],
      knownAs: null,
    }, ['scripts/factory-release.ts'], null);
  };

  it('a complete record is admitted at dispatch; a missing field is refused by name', async () => {
    const { admit } = await import('../bench/engineering/assignment.ts');
    const a = await base();
    expect(a.route).toBe('FACTORY');
    expect(admit(a, 'DISPATCH')).toEqual({ ok: true });
    const r = admit({ ...a, acceptance: '', prediction: { ...a.prediction, basis: '' } }, 'DISPATCH');
    expect(r.ok).toBe(false);
    expect((r as { refused: string[] }).refused).toEqual(expect.arrayContaining(['acceptance', 'prediction']));
  });

  it('completion needs outcome evidence and verification needs someone other than the responsible resource', async () => {
    const { admit } = await import('../bench/engineering/assignment.ts');
    const a = await base();
    expect((admit(a, 'COMPLETE') as { refused: string[] }).refused).toContain('outcomeEvidence');
    const done = { ...a, outcomeEvidence: 'Deploy 1 reached Fly and the revert is live', verification: { by: a.responsible, ref: 'run 1 on production', detail: 'checked by the same resource' } };
    expect(admit(done, 'COMPLETE')).toEqual({ ok: true });
    expect((admit(done, 'VERIFY') as { refused: string[] }).refused[0]).toMatch(/independent/);
    expect(admit({ ...done, verification: { ...done.verification, by: 'engineering watch' } }, 'VERIFY')).toEqual({ ok: true });
  });

  it('an unknown becomes an experiment admitted on its own record, so learning never deadlocks', async () => {
    const { assignmentOf } = await import('../bench/engineering/survey.ts');
    const { admit } = await import('../bench/engineering/assignment.ts');
    const { SYSTEMS } = await import('../bench/engineering/systems.ts');
    const e = assignmentOf(SYSTEMS[0]!, 'Plans are reliable.', { responsibility: 'Plans are reproducible across runs', status: 'UNTESTED', evidence: '', divergence: '', mechanism: 'unknown', correction: '', verification: '', ownerPaths: [], knownAs: null }, [], null);
    expect(e.route).toBe('EXPERIMENT');
    expect(e.experiment?.decisionItChanges).toBeTruthy();
    expect(admit(e, 'DISPATCH')).toEqual({ ok: true });
  });

  it('a prediction is kept beside the actual result, and the comparison is computed', async () => {
    const { settle, predictionError } = await import('../bench/engineering/assignment.ts');
    const a = await base();
    const yes = { ...a, prediction: { ...a.prediction, expectsToSolve: 'YES' as const, durationMinutes: 30 } };
    const after = settle(yes, { outcome: 'FAILED', durationMinutes: 90, evidence: 'rejected by the hidden check', at: 'now' });
    expect(after.prediction).toEqual(yes.prediction);
    expect(predictionError(after.prediction, after.results[0]!)).toEqual({ capability: 'OVERESTIMATED', durationErrorMinutes: 60 });
  });

  it('a divergence is known only when a record id is cited or its text repeats a record; otherwise it is independent', async () => {
    const { knownAs } = await import('../bench/engineering/survey.ts');
    const brain = { deficiencies: [{ id: 'dfx_1', intervention: 'ENGINEERING', title: 'Routines pool idle beside executable work', observed: 'routines pool idle executable work surfaces', ownerPaths: [] }], capacity: null, inventory: [], engineering: [] };
    const records = { deficiencies: brain.deficiencies, inventory: [], engineering: [] };
    expect(knownAs({ divergence: 'x', evidence: 'see dfx_1', knownAs: null }, records, brain)).toBe('dfx_1');
    expect(knownAs({ divergence: 'The routines pool sits idle beside executable work', evidence: '', knownAs: null }, records, brain)).toBe('dfx_1');
    expect(knownAs({ divergence: 'Coordinator reports are never delivered after a restart', evidence: '', knownAs: 'dfx_9' }, records, brain)).toBeNull();
  });
});

describe('release 02: the watch cannot engineer without its record', () => {
  it("a watch case's record is complete at dispatch and carries a prediction from measured history", async () => {
    const { watchRecord } = await import('../bench/engineering/watch.ts');
    const { admit } = await import('../bench/engineering/assignment.ts');
    const r = watchRecord({ id: 'prepay-05', cls: 'PREPAYMENT_UNEVIDENCED', description: 'd', observed: 'reads PREPAID' }, 'problem text from the benchmark', 'free', 'A', 'auto/best-coding', new Date(0));
    expect(admit(r, 'DISPATCH')).toEqual({ ok: true });
    expect(r.prediction.basis).toMatch(/MEASUREMENTS/);
    expect(admit(r, 'COMPLETE').ok).toBe(false);
  });
});

describe('release 02: a divergence counts only when its evidence is in what the survey supplied', () => {
  it('refuses "no evidence" and the objective quoted back; accepts a cited record id, a failure count or a quoted passage', async () => {
    const { grounded } = await import('../bench/engineering/survey.ts');
    const corpus = JSON.stringify({
      records: { deficiencies: [{ id: 'dfx_9f48b5843ef7', title: 'Engineering throughput is limited by the RELEASE_QUEUE stage', observed: 'RELEASE_QUEUE held 68% of critical-path time (median 148 min, p90 1690 min)' }] },
      workflows: [{ name: 'Deploy', runs: 11, failures: 4, summary: 'Deploy 4/11' }],
    });
    // Measured on the first survey (2026-12-02): absence of evidence read as a defect.
    expect(grounded('No production evidence provided; no system-level verification of structural validity checks.', corpus)).toBe(false);
    expect(grounded("GOVERNING OBJECTIVE section 2 states 'Trace reported counts to their sources.'", corpus)).toBe(false);
    expect(grounded('', corpus)).toBe(false);
    expect(grounded('see dfx_9f48b5843ef7', corpus)).toBe(true);
    expect(grounded('Deploy 4/11 failed on the canonical branch', corpus)).toBe(true);
    expect(grounded('the reading says RELEASE_QUEUE held 68% of critical-path time (median 148 min', corpus)).toBe(true);
    expect(grounded('see dfx_000000000000', corpus)).toBe(false);
    // Quoting an empty field back is not evidence (third survey run).
    expect(grounded('BRAIN RECORDS: {"deficiencies":[],"inventory":[],"engineering":[]}', JSON.stringify({ records: { deficiencies: [], inventory: [], engineering: [] } }))).toBe(false);
  });
});

describe('release 02: an experiment conclusion is worth what code can check of it', () => {
  it('HOLDS needs a cited test that passes; a failing cited test makes it DIVERGES; DIVERGES needs a failing test or a real citation', async () => {
    const { settleClaim, citationExists } = await import('../bench/engineering/investigate.ts');
    expect(settleClaim('HOLDS', [], 3)).toEqual({ status: 'NOT_DETERMINABLE', downgraded: 'HOLDS claimed with no cited test that passes' });
    expect(settleClaim('HOLDS', [{ file: 'tests/a.test.ts', passed: true }], 0)).toEqual({ status: 'HOLDS', downgraded: null });
    expect(settleClaim('HOLDS', [{ file: 'tests/a.test.ts', passed: true }, { file: 'tests/b.test.ts', passed: false }], 0).status).toBe('DIVERGES');
    expect(settleClaim('DIVERGES', [], 0).status).toBe('NOT_DETERMINABLE');
    expect(settleClaim('DIVERGES', [], 1)).toEqual({ status: 'DIVERGES', downgraded: null });
    expect(citationExists('.', 'bench/engineering/investigate.ts:1')).toBe(true);
    expect(citationExists('.', 'bench/engineering/investigate.ts:999999')).toBe(false);
    expect(citationExists('.', 'server/no/such/file.ts:3')).toBe(false);
  });

  it('a cited test cut off by the time bound is inconclusive, never a failure (tick 46987223974: goalPlan.test.ts takes >5 min)', async () => {
    const { runTests } = await import('../bench/engineering/investigate.ts');
    const [r] = runTests('.', ['tests/engineeringIncubation.test.ts'], 50);
    expect(r).toEqual({ file: 'tests/engineeringIncubation.test.ts', passed: false, timedOut: true });
  });
});

describe('release 02: the survey remembers what earlier runs established', () => {
  it('re-investigates a resolved responsibility only after a week, and an undetermined one at most three times', async () => {
    const { experimentDue, memoryKey } = await import('../bench/engineering/survey.ts');
    const k = memoryKey('Coordinator', 'Owner reports are delivered at the cadence!');
    expect(k).toBe('Coordinator::owner reports are delivered at the cadence');
    const now = Date.parse('2026-12-10T00:00:00Z');
    const m = { experiments: {} as Record<string, { status: string; at: string; tries: number; run: string }>, commissioned: {} };
    expect(experimentDue(m, k, now)).toBe(true);
    m.experiments[k] = { status: 'HOLDS', at: '2026-12-08T00:00:00Z', tries: 1, run: '1' };
    expect(experimentDue(m, k, now)).toBe(false);
    m.experiments[k] = { status: 'HOLDS', at: '2026-12-01T00:00:00Z', tries: 1, run: '1' };
    expect(experimentDue(m, k, now)).toBe(true);
    m.experiments[k] = { status: 'NOT_DETERMINABLE', at: '2026-12-09T00:00:00Z', tries: 2, run: '1' };
    expect(experimentDue(m, k, now)).toBe(true);
    m.experiments[k] = { status: 'NOT_DETERMINABLE', at: '2026-12-09T00:00:00Z', tries: 3, run: '1' };
    expect(experimentDue(m, k, now)).toBe(false);
  });
});
