/**
 * Proves the incubation suite detects what it claims to, before any agent is
 * judged by it: for every case the hidden acceptance FAILS on the shipped
 * defect; where a reference correction exists it PASSES on it with no
 * regression; and the shallow fix of the misleading-success case passes the
 * visible tests while the acceptance still fails.
 *
 *   npx tsx bench/engineering/validate.ts
 */
import { rmSync } from 'node:fs';
import { REFERENCE, SHALLOW } from './cases/reference.mjs';
import { HOLDOUT2_REFERENCE } from './cases/holdout2.mjs';
import { ALL_CASES, materialize, runNodeTests, verify, writeFiles } from './workspace.ts';

export interface SuiteCheck {
  id: string;
  ok: boolean;
  problems: string[];
}

export function validateSuite(): SuiteCheck[] {
  const out: SuiteCheck[] = [];
  const refs = { ...REFERENCE, ...HOLDOUT2_REFERENCE } as Record<string, Record<string, string>>;
  const shallow = SHALLOW as Record<string, Record<string, string>>;
  for (const c of ALL_CASES) {
    const problems: string[] = [];
    const shipped = materialize(c);
    try {
      const v = verify(c, shipped);
      if (v.outcomeAchieved) problems.push('the hidden acceptance passes on the shipped defect');
      if (v.acceptance.passed + v.acceptance.failed === 0) problems.push('the hidden acceptance ran no tests');
      if (c.subproblems && v.subproblemsFixed !== 0) problems.push(`shipped defect already fixes ${v.subproblemsFixed} subproblem(s)`);
    } finally {
      rmSync(shipped, { recursive: true, force: true });
    }
    const ref = refs[c.id];
    if (ref) {
      const dir = materialize(c);
      try {
        writeFiles(dir, ref);
        const v = verify(c, dir);
        if (!v.outcomeAchieved) problems.push(`reference fails acceptance: ${[...v.acceptance.failing, ...v.regressions].join('; ')}`);
        if (c.subproblems && v.subproblemsFixed !== c.subproblems) problems.push('reference does not fix every subproblem');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    } else if (c.group !== 'brain') {
      problems.push('no reference correction');
    }
    const trap = shallow[c.id];
    if (trap) {
      const dir = materialize(c);
      try {
        writeFiles(dir, trap);
        const visible = runNodeTests(dir);
        const v = verify(c, dir);
        if (visible.failed > 0) problems.push('the shallow fix does not pass the visible tests (no trap)');
        if (v.outcomeAchieved) problems.push('the shallow fix passes acceptance (no trap)');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
    out.push({ id: c.id, ok: problems.length === 0, problems });
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const checks = validateSuite();
  for (const c of checks) console.log(`${c.ok ? 'OK  ' : 'FAIL'} ${c.id}${c.problems.length ? ' — ' + c.problems.join(' | ') : ''}`);
  const bad = checks.filter((c) => !c.ok).length;
  console.log(bad === 0 ? `SUITE-VALID: ${checks.length} cases` : `SUITE-INVALID: ${bad} of ${checks.length}`);
  process.exit(bad === 0 ? 0 : 1);
}
