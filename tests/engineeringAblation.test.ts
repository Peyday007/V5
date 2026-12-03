/**
 * Safeguard ablation (release 03 §6) judges the tests; this proves the judge.
 *
 *  - the registry describes the code: every safeguard's guard text occurs exactly once in its file, so moving a
 *    guard without updating its entry fails here, on the developer's gate, rather than silently in a later run;
 *  - the verdict is decided from exit statuses: tests that fail with the guard off KILL it, tests that still pass
 *    let it SURVIVE, no covering test is UNCOVERED, a red baseline means nothing and is said so;
 *  - the file is restored after every ablation, whatever the runner did;
 *  - a gap becomes an assignment the dispatch gate admits.
 */
import { describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SAFEGUARDS } from '../bench/engineering/safeguards.ts';
import { ablate, assignmentForGap, coveringTests, occurrences, type TestRunner } from '../bench/engineering/ablation.ts';
import { admit } from '../bench/engineering/assignment.ts';
import { SYSTEMS } from '../bench/engineering/systems.ts';

describe('safeguard registry', () => {
  it('every guard text occurs exactly once in its file, and its replacement differs', () => {
    for (const s of SAFEGUARDS) {
      const text = readFileSync(s.file, 'utf8');
      expect(occurrences(text, s.find), `${s.id}: ${s.file}`).toBe(1);
      expect(s.replace).not.toBe(s.find);
    }
  });
  it('ids are unique and every safeguard belongs to a surveyed system', () => {
    expect(new Set(SAFEGUARDS.map((s) => s.id)).size).toBe(SAFEGUARDS.length);
    const systems = new Set(SYSTEMS.map((s) => s.id));
    for (const s of SAFEGUARDS) expect(systems.has(s.system), `${s.id} → ${s.system}`).toBe(true);
  });
});

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'ablation-fixture-'));
  mkdirSync(join(root, 'src'));
  mkdirSync(join(root, 'tests'));
  writeFileSync(join(root, 'src/rule.ts'), "export function ok(x: number) {\n  if (x < 0) return false;\n  return true;\n}\n");
  writeFileSync(join(root, 'tests/rule.test.ts'), "import { ok } from '../src/rule.ts';\n");
  writeFileSync(join(root, 'tests/other.test.ts'), "import type { X } from '../src/rule.ts';\n");
  return root;
}
const guard = { id: 'T', system: 'engineering', responsibility: 'negatives refused', file: 'src/rule.ts', find: 'if (x < 0) return false;', replace: '/* off */' };
/** A runner that "fails" exactly when the guard is absent from the file, as a real covering test would. */
const sensitive = (root: string): TestRunner => () => ({ status: readFileSync(join(root, 'src/rule.ts'), 'utf8').includes(guard.find) ? 0 : 1, out: '', timedOut: false });

describe('ablation verdicts', () => {
  it('lanes run side by side: two slow ablations take about one runner time, not two', async () => {
    const roots = [fixture(), fixture()];
    const slow: TestRunner = (cwd) => new Promise((res) => setTimeout(() => res({ status: readFileSync(join(cwd, 'src/rule.ts'), 'utf8').includes(guard.find) ? 0 : 1, out: '', timedOut: false }), 150));
    const t0 = Date.now();
    const rs = await Promise.all(roots.map((r) => ablate(guard, r, slow)));
    expect(rs.map((r) => r.verdict)).toEqual(['KILLED', 'KILLED']);
    expect(Date.now() - t0).toBeLessThan(550);
    for (const r of roots) rmSync(r, { recursive: true, force: true });
  });
  it('selects the tests that import the file, not a type-only import', () => {
    const root = fixture();
    expect(coveringTests('src/rule.ts', root)).toEqual(['tests/rule.test.ts']);
    rmSync(root, { recursive: true, force: true });
  });
  it('KILLED when the covering tests fail with the guard off; the file is restored', async () => {
    const root = fixture();
    const r = await ablate(guard, root, sensitive(root));
    expect(r.verdict).toBe('KILLED');
    expect(readFileSync(join(root, 'src/rule.ts'), 'utf8')).toContain(guard.find);
    rmSync(root, { recursive: true, force: true });
  });
  it('SURVIVED when they still pass, UNCOVERED with no test, STALE when the text moved, BASELINE_RED on red intact code', async () => {
    const root = fixture();
    expect((await ablate(guard, root, () => ({ status: 0, out: '', timedOut: false }))).verdict).toBe('SURVIVED');
    expect((await ablate(guard, root, () => ({ status: 1, out: 'FAIL  tests/rule.test.ts > red', timedOut: false }))).detail).toMatch(/twice: tests\/rule\.test\.ts > red/);
    expect((await ablate({ ...guard, find: 'if (x > 0)' }, root, sensitive(root))).verdict).toBe('STALE');
    rmSync(join(root, 'tests/rule.test.ts'));
    expect((await ablate(guard, root, sensitive(root))).verdict).toBe('UNCOVERED');
    expect(readFileSync(join(root, 'src/rule.ts'), 'utf8')).toContain(guard.find);
    rmSync(root, { recursive: true, force: true });
  });
  it('a baseline that fails once and then passes is judged, with the flaky test named', async () => {
    const root = fixture();
    let calls = 0;
    const r = await ablate(guard, root, () => {
      calls += 1;
      if (calls === 1) return { status: 1, out: '\u001b[31m FAIL \u001b[39m tests/rule.test.ts > timing > under load', timedOut: false };
      return { status: readFileSync(join(root, 'src/rule.ts'), 'utf8').includes(guard.find) ? 0 : 1, out: '', timedOut: false };
    });
    expect(r.verdict).toBe('KILLED');
    expect(r.flaky).toEqual(['tests/rule.test.ts > timing > under load']);
    rmSync(root, { recursive: true, force: true });
  });
  it('a runner that throws still leaves the file restored', async () => {
    const root = fixture();
    let calls = 0;
    await expect(ablate(guard, root, () => { calls += 1; if (calls === 2) throw new Error('boom'); return { status: 0, out: '', timedOut: false }; })).rejects.toThrow('boom');
    expect(readFileSync(join(root, 'src/rule.ts'), 'utf8')).toContain(guard.find);
    rmSync(root, { recursive: true, force: true });
  });
  it('a gap becomes an assignment the dispatch gate admits, with a mechanical acceptance', () => {
    const a = assignmentForGap(guard, { id: 'T', system: 'engineering', verdict: 'SURVIVED', tests: ['tests/rule.test.ts'], detail: 'still passes', seconds: 1 });
    expect(admit(a, 'DISPATCH')).toEqual({ ok: true });
    expect(a.acceptance).toMatch(/ablation\.ts --only T.*KILLED/);
    expect(admit(a, 'COMPLETE').ok).toBe(false);
  });
});
