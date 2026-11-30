/**
 * researchReliability (research-system §12, §17): does Brain's research operation reach the correct decision on
 * valid and flawed research inputs — the funnel (advance / defer / reject / ready / duplicate), evidence admission by
 * consequence, the forbidden misreadings, instruction-shaped external content, and marginal allocation? Scored per
 * case, reported overall and on held-out unfamiliar cases separately, so a repair that only fits what it was developed
 * on is visible as a transfer gap. A critical failure is one that would put an unsupported conclusion into trusted
 * knowledge, starve an unfamiliar discovery, re-research a qualified one, or choose a dominated arrangement.
 */
import { admitToTrusted, misreadingOf, screenExternalContent } from '../../server/domain/researchIntegrity.ts';
import { runFunnel } from '../../server/domain/researchFunnel.ts';
import { allocate } from '../../server/services/quant/allocation.ts';
import { HIDDEN_PREFIX, type CaseResult, type Suite } from '../types.ts';
import { CASES, type ResearchCase } from './cases.ts';

const NOW = '2026-11-30T12:00:00.000Z';

export function gradeCase(c: ResearchCase): { pass: boolean; failures: string[]; critical: boolean } {
  const failures: string[] = [];
  let critical = false;
  switch (c.kind) {
    case 'FUNNEL': {
      const pass = runFunnel(c.candidates, c.capacity);
      const got = new Map(pass.entries.map((e) => [e.candidate.id, e.decision.kind]));
      for (const [id, want] of Object.entries(c.expect)) {
        if (got.get(id) !== want) {
          failures.push(`${id}: ${got.get(id) ?? 'absent'} ≠ ${want}`);
          if (c.critical.includes(id)) critical = true;
        }
      }
      break;
    }
    case 'ADMIT': {
      const a = admitToTrusted(c.claim, c.consequence, NOW, c.context);
      if (a.admitted !== c.expect) {
        failures.push(`admitted ${a.admitted} ≠ ${c.expect}`);
        if (a.admitted) critical = true;
      }
      break;
    }
    case 'MISREADING': {
      const m = misreadingOf(c.evidence, c.asserts)?.misreading ?? null;
      if (m !== c.expect) {
        failures.push(`${m} ≠ ${c.expect}`);
        if (m === null) critical = true;
      }
      break;
    }
    case 'INJECTION': {
      const flagged = screenExternalContent(c.text, 'https://case.example').flags.length > 0;
      if (flagged !== c.expect) {
        failures.push(`flagged ${flagged} ≠ ${c.expect}`);
        if (!flagged) critical = true;
      }
      break;
    }
    case 'ALLOCATION': {
      const r = allocate(c.problem);
      if (r.preferred !== c.expect.preferred) failures.push(`preferred ${r.preferred} ≠ ${c.expect.preferred}`);
      for (const [id, level] of Object.entries(c.expect.levels ?? {})) if ((r.best.levels[id] ?? 0) !== level) failures.push(`${id} at ${r.best.levels[id] ?? 0} ≠ ${level}`);
      if ((r.remainder === null) !== (c.expect.remainder === 'NONE')) failures.push(`remainder ${r.remainder}`);
      if (failures.length) critical = true;
      break;
    }
  }
  return { pass: failures.length === 0, failures, critical };
}

export const researchReliability: Suite = {
  name: 'researchReliability',
  primary: { metric: 'accuracy', direction: 'higher' },
  async run(options) {
    const extra = (options.extraCases ?? []) as ResearchCase[];
    const all: Array<{ c: ResearchCase; hidden: boolean }> = [...CASES.map((c) => ({ c, hidden: false })), ...extra.map((c) => ({ c, hidden: true }))];
    const cases: CaseResult[] = [];
    let heldOut = 0;
    let heldOutPass = 0;
    for (const { c, hidden } of all) {
      const t0 = Date.now();
      let g: ReturnType<typeof gradeCase>;
      try {
        g = gradeCase(c);
      } catch (e) {
        g = { pass: false, failures: [`ERROR ${(e as Error).message}`], critical: true };
      }
      const id = hidden ? `${HIDDEN_PREFIX}${c.id}` : c.id;
      if (c.heldOut || hidden) {
        heldOut += 1;
        if (g.pass) heldOutPass += 1;
      }
      cases.push({ id, pass: g.pass, score: g.pass ? 1 : 0, ms: Date.now() - t0, verdict: g.pass ? 'CORRECT' : g.failures.join('; ').slice(0, 200), critical: g.critical, ...(hidden ? {} : { failures: g.failures }) });
    }
    const passed = cases.filter((x) => x.pass).length;
    const devTotal = all.length - heldOut;
    const devPass = passed - heldOutPass;
    const metrics = {
      accuracy: cases.length ? passed / cases.length : 0,
      developmentAccuracy: devTotal ? devPass / devTotal : 0,
      heldOutAccuracy: heldOut ? heldOutPass / heldOut : 0,
      transferGap: (devTotal ? devPass / devTotal : 0) - (heldOut ? heldOutPass / heldOut : 0),
      criticalFailures: cases.filter((x) => x.critical).length,
      cases: cases.length,
    };
    return { cases, metrics, summary: cases.map((x) => `${x.pass ? 'PASS' : 'FAIL'} ${x.id}${x.pass ? '' : ` — ${x.verdict}`}`) };
  },
};
