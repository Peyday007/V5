import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  GB2_BUDGET_USD,
  GB2_MAX_USD_PER_HOUR,
  GB2_PREFIX,
  GB2_SPENT_ELSEWHERE_USD,
  refusal,
  spentCeilingUsd,
  type RunRecord,
} from '../scripts/gb2-pod.ts';
import { BENCH_PREFIX, POD_NAME, RECIPES } from '../server/services/cheap/runpodRestore.ts';

const run = (id: number, from: string, to: string, status = 'completed'): RunRecord => ({
  id,
  created_at: from,
  updated_at: to,
  status,
});
const now = Date.parse('2026-12-24T12:00:00Z');

describe("GB2's GPU money", () => {
  it('counts every earlier run at the rate ceiling for its whole life, and an open one up to now', () => {
    const runs = [
      run(1, '2026-12-24T01:00:00Z', '2026-12-24T03:00:00Z'),
      run(2, '2026-12-24T11:00:00Z', '2026-12-24T11:00:05Z', 'in_progress'),
      run(3, '2026-12-24T11:59:00Z', '2026-12-24T11:59:00Z', 'in_progress'),
    ];
    expect(spentCeilingUsd(runs, 3, now)).toBeCloseTo(GB2_SPENT_ELSEWHERE_USD + 3 * GB2_MAX_USD_PER_HOUR);
  });
  it('refuses to guess the cost of a run whose times cannot be read', () => {
    expect(() => spentCeilingUsd([run(1, 'x', 'y')], 9, now)).toThrow(/unknown/);
  });
  it("starts a run only when its longest life fits the owner's total", () => {
    expect(refusal({ spentUsd: 0, plannedMinutes: 145, balanceUsd: 130 })).toBeNull();
    expect(refusal({ spentUsd: GB2_BUDGET_USD - 1, plannedMinutes: 60, balanceUsd: 130 })).toMatch(/past the owner/);
  });
  it('refuses a re-run, whose first attempt would go uncounted', () => {
    expect(refusal({ spentUsd: 0, plannedMinutes: 60, balanceUsd: 130, runAttempt: 2 })).toMatch(/re-run/);
  });
  it("keeps Brain's share of the balance, and refuses an unread one", () => {
    expect(refusal({ spentUsd: 0, plannedMinutes: 60, balanceUsd: 41 })).toMatch(/Brain's own pod/);
    expect(refusal({ spentUsd: 0, plannedMinutes: 60, balanceUsd: null })).toMatch(/could not be read/);
    expect(refusal({ spentUsd: 0, plannedMinutes: Number.NaN, balanceUsd: 130 })).toMatch(/no planned length/);
  });
});

describe("GB2's pod and Brain's pods are never confused", () => {
  it('is named so that neither side can select the other', () => {
    expect(POD_NAME.startsWith(GB2_PREFIX)).toBe(false);
    expect(BENCH_PREFIX.startsWith(GB2_PREFIX)).toBe(false);
    expect(GB2_PREFIX.startsWith(BENCH_PREFIX)).toBe(false);
  });
  it('defaults to a recipe that exists', () => {
    expect(Object.keys(RECIPES)).toContain('gpt-oss-120b-a100');
  });
});

describe('the workflow', () => {
  const text = readFileSync('.github/workflows/gb2-research.yml', 'utf8');
  const steps = text.split(/\n {6}- /);
  const step = (name: string) => steps.find((s) => s.startsWith(`name: ${name}`)) ?? '';
  it("gives V4's code the pod's address and key, never the account key or a repository token", () => {
    const session = step('GB2 uses it');
    expect(session).toContain('gpu_session.py');
    expect(session).not.toMatch(/secrets\.|github\.token/);
    expect(step('V4 passes its own tests before anything is rented')).toContain('--network none');
  });
  it('always deletes the pod on every rental-capable mode, again from a second runner, without credentials in prepare', () => {
    const cleanupGuard = "if: ${{ always() && (github.event_name == 'push' || inputs.mode != 'prepare') }}";
    const primary = step('Give the card back');
    expect(primary).toContain(cleanupGuard);
    expect(primary).toContain('gb2-pod.ts down');
    const backup = text.slice(text.indexOf('\n  handback:'));
    expect(backup).toContain('needs: session');
    expect(backup).toContain(cleanupGuard);
    expect(backup).toContain('gb2-pod.ts down');
  });
  it('runs one at a time and asks for no write permission', () => {
    expect(text).toMatch(/group: gb2-research\n {2}cancel-in-progress: false/);
    expect(text).not.toMatch(/:\s*write/);
  });
});
