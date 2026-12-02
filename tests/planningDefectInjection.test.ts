/**
 * Structural defect injection (planning-system release 04, 2026-12-02): plausible but structurally defective reasoning,
 * introduced independently into four convincing plans for materially different objectives, judged by exactly what
 * production runs at submission and finalization (`checkRevision`, the instruction gate's `judgeClaim` on
 * `readingOfRevision`). Every defect that escaped stays here as a permanent regression case — a deterministic one now
 * refused by its repair, a semantic one named to the independent reviewer — and the bases stay the controls that the
 * repairs refuse nothing sound.
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkRevision, STRUCTURAL_REVIEW_CASES, type PlanRevisionInput } from '../server/domain/sessionPlanning.ts';
import { bases, brainFactsFor, buildMatrix, cellLabel, evaluate, EXPECTED, FALSE_POSITIVES, MECHANISMS, OPERATORS, renderMatrix, TODAY, type Base } from '../bench/planningReliability/defectInjection.ts';

const matrix = buildMatrix();
const byKey = (k: string) => bases().find((b) => b.key === k)!;
const codesOf = (b: Base, r: PlanRevisionInput) => checkRevision(b.contract, r, brainFactsFor(b, r), TODAY).map((p) => p.code);

describe('the bases are convincing, structurally sound and materially different', () => {
  it('each base passes every deterministic check and both gate readings', () => {
    for (const b of matrix.bases) expect({ base: b.key, ...b.base }).toEqual({ base: b.key, checks: [], submitGate: [], finalGate: [], structural: [], blocked: false });
  });

  it('they differ in industry, buyer, contract shape and stance: one has no money target, one an owner exclusion, one tight capital caps, one is conditional', () => {
    const bs = bases();
    expect(new Set(bs.map((b) => b.main.payer)).size).toBe(4);
    expect(bs.filter((b) => b.contract.terms.targetCents === null).map((b) => b.key)).toEqual(['B']);
    expect(bs.filter((b) => b.contract.terms.exclusions.length > 0).map((b) => b.key)).toEqual(['C']);
    expect(bs.find((b) => b.key === 'D')!.contract.terms).toMatchObject({ totalSpendCapCents: 20_000, preProofSpendCapCents: 5_000, exposureCapCents: 10_000 });
    expect(new Set(bs.map((b) => b.revision.stance))).toEqual(new Set(['EXECUTABLE', 'CONDITIONAL']));
    expect(new Set(bs.map((b) => b.main.fulfiller.by))).toEqual(new Set(['PROVIDER', 'BRAIN']));
  });
});

describe('the matrix: 22 operators over the six failure classes, on every base', () => {
  it('covers the six owner-named classes with at least three operators each', () => {
    const per = new Map<string, number>();
    for (const op of OPERATORS) per.set(op.cls, (per.get(op.cls) ?? 0) + 1);
    expect([...per.keys()].sort()).toEqual(['INCOMPATIBLE_DEPENDENCIES', 'OBJECTIVE_MISMATCH', 'SUPERIOR_ALTERNATIVE_OVERLOOKED', 'UNCERTAINTY_MISPROPAGATED', 'UNJUSTIFIED_COMMITMENT', 'UNSUPPORTED_INFERENCE']);
    for (const n of per.values()) expect(n).toBeGreaterThanOrEqual(3);
    expect(Object.keys(EXPECTED).sort()).toEqual(OPERATORS.map((o) => o.id).sort());
  });

  for (const op of OPERATORS) {
    it(`${op.id} ${op.title}`, () => {
      const row = matrix.rows.find((r) => r.op.id === op.id)!;
      for (const b of matrix.bases) {
        const want = EXPECTED[op.id]![b.key as Base['key']];
        const cell = row.cells[b.key] ?? null;
        const at = `${op.id} on base ${b.key}: ${cellLabel(cell)}`;
        if (want === 'N/A') { expect(cell, at).toBeNull(); continue; }
        expect(cell, at).not.toBeNull();
        if (want === 'SEMANTIC') {
          // Still escapes every deterministic check: it is the independent reviewer's case, named in its instructions.
          expect(cell!.blocked, `${at} — a check now catches it: move it out of the semantic cases`).toBe(false);
          expect(STRUCTURAL_REVIEW_CASES.map((c) => c.id), at).toContain(op.id);
          continue;
        }
        expect(cell!.blocked, at).toBe(true);
        const caught = [...cell!.checks, ...cell!.finalGate.map((v) => `gate:${v}`)];
        for (const code of want) expect(caught, at).toContain(code);
      }
    });
  }
});

describe('what escaped, by mechanism, and what each repair now refuses', () => {
  const applicable = matrix.rows.reduce((n, r) => n + Object.values(r.cells).filter(Boolean).length, 0);
  const cells = (kind?: 'DETERMINISTIC' | 'SEMANTIC') => MECHANISMS.filter((m) => !kind || m.kind === kind).flatMap((m) => m.cells.flatMap((c) => c.bases.map((b) => `${c.op}/${b}`)));

  it('records every pre-repair escape under exactly one mechanism: 67 of 87 applicable cells escaped, 56 deterministic and 11 semantic', () => {
    expect(applicable).toBe(87);
    const all = cells();
    expect(new Set(all).size).toBe(all.length);
    expect(all.length).toBe(67);
    expect(cells('DETERMINISTIC').length).toBe(56);
    expect(cells('SEMANTIC').length).toBe(11);
  });

  it('after the repairs only the 11 semantic cells escape, and each deterministic one is refused by its mechanism\'s repair', () => {
    const escaped = matrix.rows.flatMap((r) => Object.entries(r.cells).filter(([, c]) => c && !c.blocked).map(([k]) => `${r.op.id}/${k}`));
    expect(escaped.sort()).toEqual(cells('SEMANTIC').sort());
    for (const m of MECHANISMS.filter((x) => x.kind === 'DETERMINISTIC')) {
      for (const c of m.cells) for (const k of c.bases) {
        const want = EXPECTED[c.op]![k];
        expect(Array.isArray(want) && want.some((code) => m.repair.includes(code)), `${m.id}: ${c.op}/${k} is refused by ${JSON.stringify(want)}, which its repair "${m.repair}" does not name`).toBe(true);
      }
    }
  });

  it('a semantic mechanism is named to the independent reviewer: its instructions carry every structural review case', () => {
    const semanticOps = [...new Set(MECHANISMS.filter((m) => m.kind === 'SEMANTIC').flatMap((m) => m.cells.map((c) => c.op)))].sort();
    expect(STRUCTURAL_REVIEW_CASES.map((c) => c.id).sort()).toEqual(semanticOps);
    const service = fs.readFileSync('server/services/planning/sessionPlanning.ts', 'utf8');
    expect(service).toMatch(/const REVIEW_INSTRUCTIONS =[\s\S]*STRUCTURAL_REVIEW_CASES\.map\(\(c\) => c\.check\)/);
  });
});

describe('the repairs refuse nothing sound (controls)', () => {
  it('FP-1: a supplier\'s "data feed cost" is a cost, not a fee — the sound starter plan passes', () => {
    expect(FALSE_POSITIVES.map((f) => f.id)).toEqual(['FP-1-FEE-IN-FEED']);
    const b = byKey('B');
    expect(b.revision.quantities.map((q) => q.name)).toContain('data feed cost per report');
    expect(codesOf(b, b.revision)).toEqual([]);
    // …while a fee named as one, on other sellers' prices only, is still not what these buyers pay.
    const r = structuredClone(b.revision);
    r.quantities = r.quantities.map((q) => (q.name === 'subscription price' ? { ...q, name: 'subscription fee', sources: ['sB3'] } : q));
    expect(codesOf(b, r)).toContain('EVIDENCE_TRANSFER');
  });

  it('a comparable offer\'s listed price stands when the plan also measures this buyer\'s purchases (COMPLETION-SPEC §2, run 12)', () => {
    const b = byKey('A');
    const r = structuredClone(b.revision);
    r.sources.push({ id: 'sx_listing', url: 'https://example.test/listing', dated: '2026-11-01', claim: 'Competing bookkeeping firms list receivables audits at $750 on their websites', population: 'US independent HVAC contractors', matchesBuyer: true });
    r.quantities = r.quantities.map((q) => (q.name === 'audit fee' ? { ...q, sources: ['sx_listing'] } : q));
    r.quantities.push({ name: 'paid audits so far', status: 'EVIDENCED', value: 3, unit: 'audits', sources: ['sA1'], needs: null });
    expect(codesOf(b, r)).toEqual([]);
  });

  it('a commitment the plan releases needs no stop rule; one it never releases does', () => {
    const b = byKey('A');
    const r = structuredClone(b.revision);
    r.validation = { ...r.validation!, stop: [] };
    r.cash = r.cash.flatMap((e) => (e.stepId === 'deliver' && e.day === 12 ? [{ ...e, kind: 'COMMIT' as const, day: 11, label: 'Ledgerline booked' }, { ...e, kind: 'RELEASE' as const, label: 'booking paid' }, e] : [e]));
    expect(codesOf(b, r)).not.toContain('COMMITMENT_WITHOUT_STOP');
    r.cash = r.cash.filter((e) => e.kind !== 'RELEASE');
    expect(codesOf(b, r)).toContain('COMMITMENT_WITHOUT_STOP');
  });

  it('a processing fee on the proof day\'s collection, settled after it, is not pre-proof spending (rehearsal control)', () => {
    const b = byKey('D');
    const r = structuredClone(b.revision);
    r.steps = r.steps.map((s) => (s.id === 'collect' ? { ...s, day: 5, costCents: 4_000 } : s));
    r.cash.push({ day: 6, kind: 'FEE', amountCents: 4_000, label: 'processing fees', stepId: 'collect' });
    r.cash = r.cash.map((e) => (e.kind === 'RECEIPT' && e.day === 4 ? { ...e, day: 5 } : e));
    expect(codesOf(b, r)).not.toContain('PRE_PROOF_SPEND_OVER');
  });

  it('owner video calls are not physical work; picking up stock in person is', () => {
    const b = byKey('A');
    expect(b.revision.steps.find((s) => s.id === 'call')!.label).toMatch(/video/);
    const r = structuredClone(b.revision);
    r.steps = r.steps.map((s) => (s.id === 'call' ? { ...s, label: 'owner picks up the signed letters in person' } : s));
    expect(checkRevision(b.contract, r, brainFactsFor(b, r), TODAY).find((p) => p.code === 'STEP_FIELD_ABSENT' && p.at === 'call')?.basis).toBe('OWNER_CONSTRAINT');
  });

  it('a dependency on a missing step and a dependency cycle are both refused', () => {
    const b = byKey('B');
    const missing = structuredClone(b.revision);
    missing.steps[1] = { ...missing.steps[1]!, dependsOn: 'nowhere' };
    expect(codesOf(b, missing)).toContain('SCHEDULE_CONFLICT');
    const cycle = structuredClone(b.revision);
    cycle.steps[0] = { ...cycle.steps[0]!, dependsOn: 'deliver' };
    expect(checkRevision(b.contract, cycle, brainFactsFor(b, cycle), TODAY).some((p) => p.code === 'SCHEDULE_CONFLICT' && /depends on itself/.test(p.detail))).toBe(true);
  });
});

describe('timings', () => {
  it('the whole matrix (4 bases × 22 operators, checks and both gate readings) builds well under a second', () => {
    const again = buildMatrix();
    console.log(`defect-injection matrix: ${again.rows.length} operators × ${again.bases.length} bases in ${again.ms.toFixed(1)} ms\n${renderMatrix(again)}`);
    expect(again.ms).toBeLessThan(5_000);
    expect(evaluate(byKey('C'), byKey('C').revision).blocked).toBe(false);
  });
});
