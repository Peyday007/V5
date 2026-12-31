import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import {
  admissibleCashLedger,
  claimedRange,
  ledgerFromRows,
  readLedger,
  realizedDealsFrom,
  recordCashOutcomes,
  recordOutcome,
} from '../server/services/quant/ledger.ts';
import type { CashOutcome } from '../server/domain/cashJourney.ts';
import { MIN_CALIBRATION_SAMPLE, buildLedger, calibrate, compareAfterCorrection, samePrediction, sameOutcome, versionAt, type ExposureRow, type OutcomeRow, type PredictionRow } from '../server/services/quant/forecast.ts';
import { assessModelLearning } from '../server/services/quant/learning.ts';
import { correctionRounds } from '../server/services/quant/knowledge.ts';

/*
 * F-NO-OUTCOME-PRODUCER: the outcome ledger has a production producer. A deal
 * that ends writes its realized figures to `cash_outcomes` (journey tick →
 * recordOutcomes); the next knowledge refresh (`loadCashKnowledge` →
 * `keepCashLedger`) records them against the cash-forecast version that was
 * exposed when the deal ended, so a contradicted forecast is diagnosed from
 * production rows rather than from outcomes a test wrote by hand.
 */

const outcome = (over: Partial<CashOutcome> & Pick<CashOutcome, 'id' | 'kind' | 'opportunityId' | 'createdAt' | 'requestKey'>): CashOutcome => ({
  projectId: 'p',
  mechanism: null,
  channel: null,
  valueCents: null,
  valueMs: null,
  valueText: null,
  currency: 'USD',
  basis: 'b',
  ...over,
});

// Exact controlled receipt history from G3-03ae, not a commercial market case.
const revisedTerminalRows = (): CashOutcome[] => {
  const receipt = JSON.parse(readFileSync(new URL('../docs/goal3/g3-03ae-learning-correction-expanded.green.json', import.meta.url), 'utf8'));
  return receipt.timeline.at(-1).history.flatMap((h: { basis: string; request_key: string }, i: number) => {
    const snapshot = JSON.parse(h.basis).snapshot;
    return (['ACTUAL_COST', 'REFUNDED', 'REALIZED_CONTRIBUTION'] as const).map(kind => outcome({
      id: `revision-${i+1}-${kind}`, kind, projectId: snapshot.projectId, opportunityId: snapshot.opportunityId,
      currency: snapshot.currency, mechanism: snapshot.mechanism, channel: snapshot.channel,
      createdAt: receipt.timeline[i].now, basis: h.basis, requestKey: h.request_key.replace('REALIZED_CONTRIBUTION',kind),
      valueCents: kind === 'ACTUAL_COST' ? snapshot.costCents : kind === 'REFUNDED' ? snapshot.refundsCents : snapshot.contributionCents,
    }));
  });
};

const prediction = (id: string, claimId: string, madeAt: string, outcomeText: string): PredictionRow => ({
  id,
  claimId,
  version: Number(id.split('@v')[1]),
  outcome: outcomeText,
  horizonDays: 10,
  population: 'pop',
  data: ['prices'],
  assumptions: ['derived from 4 opportunity row(s)'],
  probability: null,
  comparableKey: 'cash:USD:contribution',
  madeAt,
});

describe('realized deals are read from cash_outcomes rows', () => {
  it('takes the first end per deal, and revenue only when the cost at that end is on record', () => {
    const rows = [
      outcome({ id: 'r1', kind: 'REALIZED_CONTRIBUTION', opportunityId: 'o1', valueCents: 700, createdAt: '2026-01-02T00:00:00Z', requestKey: 'outcome:o1:REALIZED_CONTRIBUTION:COLLECTED' }),
      outcome({ id: 'c1', kind: 'ACTUAL_COST', opportunityId: 'o1', valueCents: 200, createdAt: '2026-01-02T00:00:00Z', requestKey: 'outcome:o1:ACTUAL_COST:COLLECTED' }),
      // A refund landing later is history, not a second end.
      outcome({ id: 'r1b', kind: 'REALIZED_CONTRIBUTION', opportunityId: 'o1', valueCents: 100, createdAt: '2026-01-05T00:00:00Z', requestKey: 'outcome:o1:REALIZED_CONTRIBUTION:after-x' }),
      outcome({ id: 'r2', kind: 'REALIZED_CONTRIBUTION', opportunityId: 'o2', valueCents: -50, createdAt: '2026-01-03T00:00:00Z', requestKey: 'outcome:o2:REALIZED_CONTRIBUTION:DECLINED' }),
      outcome({ id: 'x', kind: 'ACCEPTED_PRICE', opportunityId: 'o3', valueCents: 999, createdAt: '2026-01-01T00:00:00Z', requestKey: 'outcome:o3:ACCEPTED_PRICE:a' }),
    ];
    const deals = realizedDealsFrom(rows);
    expect(deals.map((d) => [d.opportunityId, d.contributionCents, d.revenueCents])).toEqual([
      ['o1', 700, 900],
      ['o2', -50, null],
    ]);
    expect(deals[0]!.evidence.contribution).toBe('cash_outcomes:r1');
  });

  it('uses the first sealed revision, holds incomplete chains and ignores random row ordering', () => {
    const rows = revisedTerminalRows();
    const sameClock = rows.map(row => ({ ...row, createdAt: rows[0]!.createdAt,
      id: row.id.replace(/revision-(\d)/, (_, n) => `revision-${4-Number(n)}`) }));
    expect(realizedDealsFrom(rows).map(d => [d.contributionCents,d.revenueCents])).toEqual([[100,100]]);
    expect(realizedDealsFrom(sameClock).map(d => [d.contributionCents,d.revenueCents])).toEqual([[100,100]]);
    expect(realizedDealsFrom([rows[2]!])).toEqual([]);
    expect(realizedDealsFrom(rows.filter(row => row.id !== 'revision-3-ACTUAL_COST'))).toEqual([]);
    expect(realizedDealsFrom([...rows, { ...rows[2]!, id:'foreign-currency',currency:'EUR' }])).toEqual([]);
  });

  it('reads the range a cash claim states, and nothing from a claim that states none', () => {
    expect(claimedRange({ outcome: 'revenue of 900 USD cents (range 100..800)' })).toEqual({ low: 100, high: 800 });
    expect(claimedRange({ outcome: 'sale closes' })).toBeNull();
  });
});

describe('recordCashOutcomes judges each deal against the version exposed when it ended', () => {
  const claimId = 'cash:p:USD:contribution';
  const ledger = () => {
    const predictions = [
      prediction(`${claimId}@v1`, claimId, '2026-01-01T00:00:00Z', 'contribution of 2000 USD cents (range 100..800)'),
      prediction(`${claimId}@v2`, claimId, '2026-01-10T00:00:00Z', 'contribution of 4000 USD cents (range 500..1500)'),
    ];
    const exposures: ExposureRow[] = predictions.map((p) => ({ predictionId: p.id, exposedAt: p.madeAt, atRiskCents: null }));
    const outcomes: OutcomeRow[] = [];
    const written: { measures: Record<string, unknown> }[] = [];
    return {
      predictions,
      exposures,
      outcomes,
      written,
      deps: {
        projectId: 'p',
        read: async () => ({ predictions, exposures, outcomes }),
        record: async (event: { measures?: Record<string, unknown> | null }) => {
          written.push({ measures: event.measures ?? {} });
        },
      },
    };
  };
  const ended = (id: string, opp: string, cents: number, at: string) =>
    outcome({ id, kind: 'REALIZED_CONTRIBUTION', opportunityId: opp, valueCents: cents, createdAt: at, requestKey: `outcome:${opp}:REALIZED_CONTRIBUTION:COLLECTED` });

  it('records whether the realized figure landed in that version’s range, for every deal that ended under it, with the timing it measured', async () => {
    const l = ledger();
    const rows = [
      ended('a', 'o1', 900, '2026-01-20T00:00:00Z'), // v1 is current? no: v2 was made 01-10, so v2 judges it — inside 500..1500
      ended('b', 'o2', 50, '2026-01-05T00:00:00Z'), // v1 current; outside 100..800
      ended('c', 'o3', 600, '2026-01-25T00:00:00Z'), // v2 still current: a further observation of v2 — inside 500..1500
      ended('z', 'o0', 600, '2025-12-01T00:00:00Z'), // before any version was exposed
    ];
    const out = await recordCashOutcomes('p', rows, l.deps as never);
    expect(out.map((o) => [o.predictionId, o.occurred, o.realized, o.evidence])).toEqual([
      [`${claimId}@v1`, false, 50, 'cash_outcomes:b#contribution'],
      [`${claimId}@v2`, true, 900, 'cash_outcomes:a#contribution'],
      [`${claimId}@v2`, true, 600, 'cash_outcomes:c#contribution'],
    ]);
    // v2 was made 01-10 with a 10-day horizon; deal a ended 01-20: on time. v1's ended inside its horizon too.
    expect(out.slice(0, 2).every((o) => !o.observedCauses?.includes('TIMING'))).toBe(true);
    // Deal c ended 01-25, past v2's horizon (01-20): a measured overrun on that observation alone.
    expect(out[2]!.observedCauses).toContain('TIMING');
    expect(out[0]!.observedAt).toBe('2026-01-05T00:00:00Z');
    expect(l.written.map((w) => w.measures.ledger)).toEqual(['OUTCOME', 'OUTCOME', 'OUTCOME']);
  });

  it('a stable forecast over many deals is judged on each deal, so calibration counts opportunities, not versions', async () => {
    const l = ledger();
    l.predictions.splice(1, 1); // only v1, never revised
    const rows = Array.from({ length: MIN_CALIBRATION_SAMPLE + 5 }, (_, i) =>
      ended(`d${i}`, `od${i}`, i % 2 === 0 ? 400 : 5_000, `2026-01-0${1 + (i % 9)}T${String(i % 24).padStart(2, '0')}:00:00Z`),
    );
    const out = await recordCashOutcomes('p', rows, l.deps as never);
    expect(out).toHaveLength(rows.length);
    expect(new Set(out.map((o) => o.predictionId))).toEqual(new Set([`${claimId}@v1`]));
    expect(new Set(out.map((o) => o.evidence)).size).toBe(rows.length);

    // Every observation reaches the ledger the reading is judged on, and the bucket reaches the sample bar.
    const reading = assessModelLearning({ predictions: l.predictions, exposures: l.exposures, outcomes: out });
    expect(reading.ledger.filter((e) => e.outcome)).toHaveLength(rows.length);
    const bucket = reading.calibration.find((b) => b.comparableKey === 'cash:USD:contribution')!;
    expect(bucket.n).toBe(rows.length);
    expect(bucket.verdict).not.toBe('INSUFFICIENT');
    expect(reading.diagnoses).toHaveLength(rows.length);

    // Source receipts remain immutable; identical retries collapse, while a
    // competing receipt payload survives native readback for source reconciliation.
    const persisted = ledgerFromRows([
      ...out.map((row) => ({ measures: JSON.stringify({ ledger: 'OUTCOME', row }) })),
      { measures: JSON.stringify({ ledger: 'OUTCOME', row: out[0]! }) },
      { measures: JSON.stringify({ ledger: 'OUTCOME', row: { ...out[0]!, occurred: !out[0]!.occurred } }) },
    ]);
    expect(persisted.outcomes).toHaveLength(rows.length + 1);
    expect(buildLedger(l.predictions, l.exposures, persisted.outcomes).filter(e => e.outcome)).toHaveLength(rows.length - 1);
    const sourceReconciled = admissibleCashLedger({ ...l, outcomes: persisted.outcomes }, rows, ['p']);
    expect(sourceReconciled.outcomes).toEqual(out);

    // A further pass over the same rows records nothing twice.
    const again = ledger();
    again.predictions.splice(1, 1);
    again.outcomes.push(...out);
    expect(await recordCashOutcomes('p', rows, again.deps as never)).toEqual([]);
  });

  it('a deal that ended past the version’s horizon is a measured timing overrun', async () => {
    const l = ledger();
    const out = await recordCashOutcomes('p', [ended('late', 'o9', 50, '2026-01-09T12:00:00Z')], l.deps as never);
    // v1: made 01-01, horizon 10 days → 01-11; ended 01-09: not late.
    expect(out[0]!.observedCauses ?? []).not.toContain('TIMING');
    const l2 = ledger();
    l2.predictions.splice(1, 1);
    const late = await recordCashOutcomes('p', [ended('late2', 'o9', 50, '2026-01-20T00:00:00Z')], l2.deps as never);
    expect(late[0]!.observedCauses).toContain('TIMING');
  });

  it('judges the first sealed reading only against a forecast exposed before the read/append gap', async () => {
    const appended = '2026-12-29T10:00:02.000Z';
    const between = '2026-12-29T10:00:01.000Z';
    const rows = revisedTerminalRows().slice(0, 3).map(row => ({ ...row, createdAt: appended }));
    const l = ledger();
    l.predictions[1] = { ...l.predictions[1]!, madeAt: between };
    l.exposures[1] = { ...l.exposures[1]!, exposedAt: between };
    const result = await recordCashOutcomes('p', rows, l.deps as never);
    expect(result.map(row => [row.predictionId, row.realized, row.observedAt])).toEqual([[l.predictions[0]!.id, 100, appended]]);
    const prior = { ...result[0]!, predictionId: l.predictions[1]!.id };
    expect(admissibleCashLedger({ ...l, outcomes: [prior] }, rows, ['p']).outcomes).toEqual([]);
    l.outcomes.push(prior);
    const corrected = await recordCashOutcomes('p', rows, l.deps as never);
    expect(corrected).toHaveLength(1);
    expect(corrected[0]).toMatchObject({ predictionId: l.predictions[0]!.id, evidence: result[0]!.evidence + '#corrected' });
    l.outcomes.push(...corrected);
    expect(admissibleCashLedger(l, rows, ['p']).outcomes).toEqual(corrected);
    expect(await recordCashOutcomes('p', rows, l.deps as never)).toEqual([]);
    const onlyLate = { ...l, predictions: [l.predictions[1]!], exposures: [l.exposures[1]!], outcomes: [] };
    expect(await recordCashOutcomes('p', rows, { ...l.deps, read: async () => onlyLate } as never)).toEqual([]);
    expect(realizedDealsFrom(rows.map(row => ({ ...row, createdAt: '2026-12-29T09:59:59.999Z' })))).toEqual([]);
  });

  it('binds the first terminal read to the correct version across equivalent ISO calendar clocks', async () => {
    // Exact retained controlled 03ae receipt; only representation/delay of the clock varies.
    const cutoff = '2026-12-29T10:00:00.000Z';
    const appended = '2026-12-29T10:00:02.000Z';
    const rows = revisedTerminalRows().slice(0, 3).map(row => ({ ...row, createdAt: appended }));
    const held = ledger();
    held.predictions[0]!.madeAt = held.exposures[0]!.exposedAt = '2026-12-29T09:00:00.000Z';
    held.predictions[1]!.madeAt = '2026-12-29T05:00:01.000-05:00';
    held.exposures[1]!.exposedAt = '2026-12-29T10:00:01.000Z';
    const offsetCutoff = rows.map(row => ({ ...row, basis: JSON.stringify({ ...JSON.parse(row.basis), asOf: '2026-12-29T05:00:00.000-05:00' }) }));
    const [first] = await recordCashOutcomes('p', offsetCutoff, held.deps as never);
    expect(first).toMatchObject({ predictionId: held.predictions[0]!.id, realized: 100, observedAt: appended });
    expect((await recordCashOutcomes('p', rows, held.deps as never)).map(o => o.predictionId)).toEqual([held.predictions[0]!.id]);

    // The same instant encoded in a different offset or precision is not another forecast.
    held.predictions[1]!.madeAt = '2026-12-29T11:30:00.000+02:00';
    held.exposures[1]!.exposedAt = '2026-12-29T09:31:00.000Z';
    held.outcomes.push(first!);
    expect(admissibleCashLedger(held, rows, ['p']).outcomes).toEqual([]);
    const correction = await recordCashOutcomes('p', rows, held.deps as never);
    expect(correction).toHaveLength(1);
    expect(correction[0]).toMatchObject({ predictionId: held.predictions[1]!.id, evidence: first!.evidence + '#corrected', realized: 100 });
    held.outcomes.push(...correction);
    expect(admissibleCashLedger(held, rows, ['p']).outcomes).toEqual(correction);
    expect(held.outcomes).toHaveLength(2);
    expect(await recordCashOutcomes('p', rows, held.deps as never)).toEqual([]);

    const exact = { ...held.predictions[1]!, madeAt: '2026-12-29T10:00:00Z' };
    const invalid = { ...exact, madeAt: 'not-a-clock' };
    expect(versionAt([held.predictions[0]!, exact], claimId, cutoff)).toEqual(exact);
    expect(versionAt([held.predictions[0]!, invalid], claimId, cutoff)).toBeNull();
    expect(versionAt([held.predictions[0]!, exact], claimId, 'not-a-clock')).toBeNull();
    expect(versionAt([held.predictions[0]!, { ...invalid, claimId: 'foreign' }], claimId, cutoff)).toEqual(held.predictions[0]);
  });

  it('rejects exposure before its forecast was made at both write and learning-read boundaries', async () => {
    const rows = revisedTerminalRows().slice(0, 3).map(row => ({ ...row, createdAt: '2026-12-29T10:00:02.000Z' }));
    const l = ledger();
    l.predictions.splice(1);
    l.exposures.splice(1);
    l.predictions[0]!.madeAt = '2026-12-29T09:00:00.000Z';
    l.exposures[0]!.exposedAt = '2026-12-29T04:00:00.000-05:00';
    const good = await recordCashOutcomes('p', rows, l.deps as never);
    expect(good).toHaveLength(1);
    expect(good[0]).toMatchObject({ predictionId: l.predictions[0]!.id, realized: 100 });
    l.outcomes.push(...good);

    // This offset spells a time later than madeAt, but is actually 1 ms before it.
    l.exposures[0]!.exposedAt = '2026-12-29T10:59:59.999+02:00';
    expect(admissibleCashLedger(l, rows, ['p']).outcomes).toEqual([]);
    expect(assessModelLearning(admissibleCashLedger(l, rows, ['p'])).ledger.every(e => e.outcome === null)).toBe(true);
    expect(l.outcomes).toEqual(good);
    expect(await recordCashOutcomes('p', rows, { ...l.deps, read: async () => ({ ...l, outcomes: [] }) } as never)).toEqual([]);
    expect(await recordCashOutcomes('p', rows, { ...l.deps, read: async () => ({ ...l, outcomes: [{ ...good[0]!, occurred: !good[0]!.occurred }] }) } as never)).toEqual([]);

    l.exposures[0]!.exposedAt = '2026-12-29T09:59:59.999Z';
    expect(admissibleCashLedger(l, rows, ['p']).outcomes).toEqual(good);
    expect(await recordCashOutcomes('p', rows, l.deps as never)).toEqual([]);
  });

  it('holds competing immutable exposure witnesses before writing or admitting a terminal draw', async () => {
    const rows = revisedTerminalRows().slice(0, 3).map(row => ({ ...row, createdAt: '2026-12-29T10:00:02.000Z' }));
    const held = ledger();
    held.predictions.splice(1);
    held.exposures.splice(1);
    held.predictions[0]!.madeAt = '2026-12-29T09:00:00.000Z';
    const exposure = { ...held.exposures[0]!, exposedAt: held.predictions[0]!.madeAt, atRiskCents: 50 };
    const later = { ...exposure, exposedAt: '2026-12-29T09:30:00.000Z' };
    const otherRisk = { ...exposure, atRiskCents: 100 };
    const offset = { ...exposure, exposedAt: '2026-12-29T04:00:00-05:00' };
    const wrap = (kind: string, row: object) => ({ measures: JSON.stringify({ ledger: kind, row }) });
    const project = (exposures: ExposureRow[], outcomes: OutcomeRow[] = []) => ledgerFromRows([
      wrap('PREDICTION', held.predictions[0]!),
      ...exposures.map(e => wrap('EXPOSURE', e)),
      ...outcomes.map(o => wrap('OUTCOME', o)),
    ]);
    const write = (l: ReturnType<typeof ledgerFromRows>) =>
      recordCashOutcomes('p', rows, { ...held.deps, read: async () => l } as never);
    const valid = project([exposure, offset, exposure]);
    expect(valid.exposures).toHaveLength(1);
    const good = await write(valid);
    expect(good).toHaveLength(1);
    for (const witnesses of [[exposure, later], [later, exposure], [exposure, otherRisk], [exposure, later, exposure], [exposure, { ...exposure, exposedAt: 'unknown' }]]) {
      const raw = project(witnesses, good);
      expect(raw.exposures).toHaveLength(2);
      expect(raw.outcomes).toEqual(good);
      expect(buildLedger(raw.predictions, raw.exposures, raw.outcomes).filter(e => e.outcome)).toEqual([]);
      expect(admissibleCashLedger(raw, rows, ['p']).outcomes).toEqual([]);
      expect(await write(project(witnesses))).toEqual([]);
      expect(await write(project(witnesses, [{ ...good[0]!, occurred: !good[0]!.occurred }]))).toEqual([]);
      // A direct/preloaded ledger must not bypass the raw event projection.
      expect(await write({ ...valid, exposures: witnesses })).toEqual([]);
      expect(admissibleCashLedger({ ...valid, exposures: witnesses, outcomes: good }, rows, ['p']).outcomes).toEqual([]);
    }
    expect(admissibleCashLedger({ ...valid, outcomes: good }, rows, ['p']).outcomes).toEqual(good);
    expect(await write({ ...valid, outcomes: good })).toEqual([]);
  });

  it('does not judge generic outcomes or a correction from disputed exposure witnesses, including after reading raw events', () => {
    const held = ledger();
    const prior = { ...held.predictions[0]!, comparableKey: 'generic', probability: .8, madeAt: '2026-12-29T09:00:00Z' };
    const next = { ...prior, id: prior.claimId + '@v2', version: 2, madeAt: '2026-12-29T10:00:00Z' };
    const exposure = { predictionId: prior.id, exposedAt: prior.madeAt, atRiskCents: 50 };
    const newExposure = { ...exposure, predictionId: next.id, exposedAt: next.madeAt };
    const before = Array.from({ length: MIN_CALIBRATION_SAMPLE }, (_, i): OutcomeRow => ({
      predictionId: prior.id, observedAt: '2026-12-29T09:30:00Z', occurred: false, evidence: 'controlled-before-' + i,
    }));
    const after = Array.from({ length: MIN_CALIBRATION_SAMPLE }, (_, i): OutcomeRow => ({
      predictionId: next.id, observedAt: '2026-12-29T10:30:00Z', occurred: i < 16, evidence: 'controlled-after-' + i,
    }));
    const wrap = (kind: string, row: object) => ({ measures: JSON.stringify({ ledger: kind, row }) });
    const build = (predictions: PredictionRow[], exposures: ExposureRow[], outcomes: OutcomeRow[], raw: boolean) => {
      if (!raw) return buildLedger(predictions, exposures, outcomes);
      const parsed = ledgerFromRows([
        ...predictions.map(p => wrap('PREDICTION', p)),
        ...exposures.map(e => wrap('EXPOSURE', e)),
        ...outcomes.map(o => wrap('OUTCOME', o)),
      ]);
      return buildLedger(parsed.predictions, parsed.exposures, parsed.outcomes);
    };
    for (const raw of [false, true]) {
      for (const bad of [[exposure, { ...exposure, atRiskCents: 100 }, exposure],
        [{ ...exposure, exposedAt: 'unknown' }],
        [{ ...exposure, exposedAt: '2026-12-29T08:59:59.999999Z' }],
        [{ ...exposure, exposedAt: '2026-12-29T09:30:00.000001Z' }],
        [{ ...exposure, atRiskCents: -1 }]]) {
        expect(calibrate(build([prior], bad, before, raw))).toEqual([]);
      }
      expect(calibrate(build([prior], [], before, raw))[0]?.n).toBe(MIN_CALIBRATION_SAMPLE); // legacy absent, not disputed
      expect(calibrate(build([prior], [exposure, { ...exposure, exposedAt: '2026-12-29T04:00:00-05:00' }], before, raw))[0]?.n).toBe(MIN_CALIBRATION_SAMPLE);
      expect(calibrate(build([prior], [], before.map(o => ({ ...o, observedAt: '2026-12-29T08:59:59Z' })), raw))).toEqual([]);
      expect(compareAfterCorrection(build([prior, next], [exposure, newExposure, { ...newExposure, atRiskCents: 100 }],
        [...before, ...after], raw), prior.comparableKey, next.madeAt).verdict).toBe('NO_NEW_OBSERVATIONS');
      expect(compareAfterCorrection(build([prior, next], [exposure, newExposure], [...before, ...after], raw),
        prior.comparableKey, next.madeAt).verdict).toBe('IMPROVED');
    }
  });

  it('holds conflicting immutable prediction versions without falling back or losing history', async () => {
    const rows = revisedTerminalRows().slice(0, 3).map(row => ({ ...row, createdAt: '2026-12-29T10:00:02.000Z' }));
    const l = ledger();
    const v1 = { ...l.predictions[0]!, madeAt: '2026-12-29T09:00:00.000Z' };
    const v2 = { ...v1, id: claimId + '@v2', version: 2, madeAt: '2026-12-29T09:30:00.000Z' };
    const exposures = [v1, v2].map(p => ({ predictionId: p.id, exposedAt: p.madeAt, atRiskCents: 50 }));
    const cutoff = '2026-12-29T10:00:00.000Z';
    const wrap = (kind: string, row: object) => ({ measures: JSON.stringify({ ledger: kind, row }) });
    const project = (predictions: PredictionRow[], outcomes: OutcomeRow[] = []) => ledgerFromRows([
      ...predictions.map(p => wrap('PREDICTION', p)),
      ...exposures.map(e => wrap('EXPOSURE', e)),
      ...outcomes.map(o => wrap('OUTCOME', o)),
    ]);
    const write = (raw: ReturnType<typeof ledgerFromRows>) =>
      recordCashOutcomes('p', rows, { ...l.deps, read: async () => raw } as never);
    const good = await write(project([v1, v2, { ...v2, madeAt: '2026-12-29T04:30:00-05:00' }]));
    expect(good).toHaveLength(1);
    expect(good[0]!.predictionId).toBe(v2.id);
    const conflicting = [
      { ...v2, outcome: 'contribution (range 200..250)' },
      { ...v2, assumptions: ['changed economics'] },
      { ...v2, madeAt: '2026-12-29T09:31:00Z' },
      { ...v2, id: v2.id + '-alias' },
      { ...v2, claimId: 'foreign' },
    ];
    for (const other of conflicting) {
      for (const pair of [[v2, other], [other, v2], [v2, other, v2]]) {
        const raw = project([v1, ...pair], good);
        expect(raw.predictions).toHaveLength(3);
        expect(raw.outcomes).toEqual(good);
        expect(versionAt(raw.predictions, claimId, cutoff)).toBeNull();
        expect(admissibleCashLedger(raw, rows, ['p']).outcomes).toEqual([]);
        expect(await write(project([v1, ...pair]))).toEqual([]);
        expect(await write(project([v1, ...pair], [{ ...good[0]!, occurred: !good[0]!.occurred }]))).toEqual([]);
        expect(await write({ predictions: [v1, ...pair], exposures, outcomes: [] })).toEqual([]);
        expect(buildLedger(pair, exposures, good)).toEqual([]);
        await expect(recordOutcome(v2.id, true, {}, { ...l.deps, read: async () => raw } as never)).rejects.toThrow();
      }
    }
    expect(buildLedger([v2, { ...v2 }], exposures, good)).toHaveLength(1);
    const future = { ...v2, madeAt: '2026-12-29T10:00:03Z' };
    expect(versionAt([v1, future, { ...future, outcome: 'future contradiction' }], claimId, cutoff)).toEqual(v1);
    const later = { ...v2, id: claimId + '@v3', version: 3, madeAt: '2026-12-29T09:59:59Z' };
    expect(versionAt([v1, v2, conflicting[0]!, later], claimId, cutoff)).toEqual(later);
  });

  it('never attributes a later or foreign refund to the first end, or records a corrected prior draw twice', async () => {
    const rows = revisedTerminalRows();
    const l = ledger();
    const foreign = { ...rows[4]!, id: 'foreign-refund', projectId:'other', currency:'EUR', createdAt:rows[0]!.createdAt };
    const out = await recordCashOutcomes('p', [...rows, foreign], l.deps as never);
    expect(out.map(o => o.realized)).toEqual([100]);
    expect(out[0]!.observedCauses ?? []).not.toContain('EXECUTION_BEHAVIOR');
    const l2 = ledger();
    l2.outcomes.push({ predictionId:'other@v1', observedAt:'t',occurred:false,evidence:'cash_outcomes:revision-3-REALIZED_CONTRIBUTION#contribution' });
    expect(await recordCashOutcomes('p',rows,l2.deps as never)).toEqual([]);
  });

  it('holds stale immutable tagged draws from calibration while retaining raw dedup and valid first-end evidence', async () => {
    const rows = revisedTerminalRows();
    const l = ledger();
    const [root] = await recordCashOutcomes('p', rows, l.deps as never);
    expect(root!.realized).toBe(100);
    const stale = { ...root!, evidence: 'cash_outcomes:revision-3-REALIZED_CONTRIBUTION#contribution', realized: 50, observedCauses: ['EXECUTION_BEHAVIOR'] as const };
    const falseCause = { ...root!, observedCauses: ['EXECUTION_BEHAVIOR'] as const };
    const raw = { predictions: l.predictions, exposures: l.exposures, outcomes: [stale, falseCause] };
    const held = admissibleCashLedger(raw, rows, ['p']);
    expect(held.outcomes).toEqual([]);
    expect(assessModelLearning(held).ledger.every(e => e.outcome === null)).toBe(true);
    expect(raw.outcomes).toHaveLength(2);
    expect(admissibleCashLedger({ ...raw, outcomes: [stale, root!, root!] }, rows, ['p']).outcomes).toEqual([root]);
    expect(admissibleCashLedger({ ...raw, outcomes: [root!] }, rows.slice(0, -1), ['p']).outcomes).toEqual([]);
    expect(admissibleCashLedger({ ...raw, outcomes: [root!] }, rows, ['another-project']).outcomes).toEqual([]);
    const prior = ledger();
    prior.outcomes.push(stale);
    const correction = await recordCashOutcomes('p', rows, prior.deps as never);
    expect(correction).toHaveLength(1);
    expect(correction[0]).toMatchObject({ evidence: root!.evidence + '#corrected', realized: 100 });
    // The raw prior survives, but exactly one canonical calibration sample is admitted.
    expect(prior.outcomes).toEqual([stale]);
    prior.outcomes.push(...correction);
    expect(admissibleCashLedger(prior, rows, ['p']).outcomes).toEqual(correction);
    expect(await recordCashOutcomes('p', rows, prior.deps as never)).toEqual([]);
    const sameTag = ledger();
    sameTag.outcomes.push(falseCause);
    const fixed = await recordCashOutcomes('p', rows, sameTag.deps as never);
    expect(fixed).toEqual(correction);
    const persisted = ledgerFromRows([falseCause, ...fixed, ...fixed].map(row => ({ measures: JSON.stringify({ ledger: 'OUTCOME', row }) })));
    expect(persisted.outcomes).toEqual([falseCause, ...fixed]);
    expect(admissibleCashLedger({ ...sameTag, outcomes: persisted.outcomes }, rows, ['p']).outcomes).toEqual(fixed);
    expect(admissibleCashLedger({ ...sameTag, outcomes: [...fixed, falseCause, root!] }, rows, ['p']).outcomes).toEqual([root!]);
    expect(admissibleCashLedger({ ...sameTag, outcomes: fixed }, rows, ['p']).outcomes).toEqual([]);
    // A competing historical correction cannot be replaced by a second corrected variant.
    const wrongCorrection = { ...fixed[0]!, evidence: stale.evidence + '#corrected', realized: 50 };
    expect(admissibleCashLedger({ ...sameTag, outcomes: [stale, wrongCorrection, ...fixed] }, rows, ['p']).outcomes).toEqual([]);
    expect(admissibleCashLedger({ ...sameTag, outcomes: [stale, wrongCorrection, ...fixed, root!] }, rows, ['p']).outcomes).toEqual([root!]);
    expect(admissibleCashLedger({ ...sameTag, outcomes: [falseCause, ...fixed] }, rows.slice(0,-1), ['p']).outcomes).toEqual([]);
    sameTag.outcomes.push(...fixed);
    expect(await recordCashOutcomes('p', rows, sameTag.deps as never)).toEqual([]);
  });

  it('retains competing corrected outcomes through native raw event read before admitting calibration', async () => {
    const rows = revisedTerminalRows();
    const held = ledger();
    const [root] = await recordCashOutcomes('p', rows, held.deps as never);
    expect(root!.realized).toBe(100);
    const stale = { ...root!, evidence: 'cash_outcomes:revision-3-REALIZED_CONTRIBUTION#contribution', realized: 50 };
    held.outcomes.push(stale);
    const fixed = await recordCashOutcomes('p', rows, held.deps as never);
    expect(fixed).toHaveLength(1);
    const correct = fixed[0]!;
    const conflicting = [
      { ...correct, realized: 50, occurred: !correct.occurred },
      { ...correct, observedCauses: ['EXECUTION_BEHAVIOR'] as const },
      { ...correct, observedAt: new Date(Date.parse(correct.observedAt) + 1).toISOString() },
    ];
    const project = (outcomes: OutcomeRow[]) => ledgerFromRows([
      ...held.predictions.map(row => ({ measures: JSON.stringify({ ledger: 'PREDICTION', row }) })),
      ...held.exposures.map(row => ({ measures: JSON.stringify({ ledger: 'EXPOSURE', row }) })),
      ...outcomes.map(row => ({ measures: JSON.stringify({ ledger: 'OUTCOME', row }) })),
    ]);
    for (const other of conflicting) {
      for (const pair of [[correct, other], [other, correct], [correct, other, correct]]) {
        const raw = project([stale, ...pair]);
        expect(raw.outcomes).toHaveLength(3);
        expect(admissibleCashLedger(raw, rows, ['p']).outcomes).toEqual([]);
        expect(assessModelLearning(admissibleCashLedger(raw, rows, ['p'])).ledger.every(e => !e.outcome)).toBe(true);
        expect(await recordCashOutcomes('p', rows, { ...held.deps, read: async () => raw } as never)).toEqual([]);
        expect(admissibleCashLedger(project([stale, ...pair, root!]), rows, ['p']).outcomes).toEqual([root!]);
      }
    }
    expect(admissibleCashLedger(project([stale, correct, correct]), rows, ['p']).outcomes).toEqual([correct]);
    const generic = { ...root!, evidence: 'other:source-a' };
    const other = { ...generic, evidence: 'other:source-b' };
    const pair = [generic, { ...generic, occurred: !generic.occurred }, other];
    const raw = project(pair);
    expect(raw.outcomes).toHaveLength(3);
    expect(buildLedger(raw.predictions, raw.exposures, raw.outcomes).flatMap(e => e.outcome ? [e.outcome] : [])).toEqual([other]);
    expect(admissibleCashLedger(raw, rows, ['p']).outcomes).toEqual([other]);
  });

  it('does not record an unexposed version or recover an unidentified prior claimant', async () => {
    const l = ledger();
    l.exposures.length = 0;
    expect(await recordCashOutcomes('p', [ended('a', 'o1', 900, '2026-01-20T00:00:00Z')], l.deps as never)).toEqual([]);
    const l2 = ledger();
    l2.outcomes.push({ predictionId: 'other@v1', observedAt: 't', occurred: true, evidence: 'cash_outcomes:a#contribution' });
    expect(await recordCashOutcomes('p', [ended('a', 'o1', 900, '2026-01-20T00:00:00Z')], l2.deps as never)).toEqual([]);
  });
  it('does not mistake a late receipt under the previous forecast for a result of the correction', async () => {
    // Existing controlled 03ae terminal receipt: known through 10:00:00Z,
    // appended after the next forecast was issued. This is not a market case.
    const l = ledger();
    const cut = '2026-12-29T10:00:01Z';
    const delayed = '2026-12-29T10:00:02Z';
    const before = '2026-12-29T10:00:00Z';
    const after = '2026-12-29T10:00:03Z';
    const [old, revised] = l.predictions;
    old!.madeAt = l.exposures[0]!.exposedAt = '2026-12-29T09:00:00Z';
    revised!.madeAt = l.exposures[1]!.exposedAt = cut;
    const rows = revisedTerminalRows().slice(0,3).map(row => ({ ...row, createdAt: delayed }));
    const [receipt] = await recordCashOutcomes('p', rows, l.deps as never);
    expect(receipt).toMatchObject({ predictionId: old!.id, observedAt: delayed, realized: 100 });
    const admitted = admissibleCashLedger({ ...l, outcomes: [receipt!] }, rows, ['p']);
    expect(admitted.outcomes).toEqual([receipt]);
    const key = old!.comparableKey;
    // Synthetic independent ids/outcomes test the statistical denominator only.
    const sample = (p: PredictionRow, at: string, occurred: boolean, prefix: string, n = 20): OutcomeRow[] =>
      Array.from({length:n}, (_,i) => ({predictionId:p.id, observedAt:at, occurred, evidence: 'controlled:' + prefix + i}));
    const baseline = sample(old!, before, false, 'baseline');
    const legacy = sample(old!, delayed, true, 'delayed', 16).concat(sample(old!, delayed, false, 'delayed-loss', 4));
    const corrected = sample(revised!, after, true, 'new', 16).concat(sample(revised!, after, false, 'new-loss', 4));
    const reading = (outcomes: OutcomeRow[], predictions = l.predictions, exposures = l.exposures) =>
      assessModelLearning({ predictions, exposures, outcomes });
    const actual = (outcomes: OutcomeRow[], at = cut) => compareAfterCorrection(reading(outcomes).ledger, key, at);
    expect(actual([...baseline, ...legacy, ...admitted.outcomes])).toMatchObject({nBefore:20,nAfter:0,verdict:'NO_NEW_OBSERVATIONS'});
    expect(actual([...baseline, ...legacy, ...corrected], '2026-12-29T05:00:01-05:00')).toMatchObject({nBefore:20,nAfter:20,verdict:'IMPROVED'});
    expect(actual([...baseline, ...legacy, ...sample(revised!, after, false, 'failed')])).toMatchObject({nBefore:20,nAfter:20,verdict:'NOT_IMPROVED'});
    expect(actual([...baseline, ...sample(revised!, before, true, 'impossible')])).toMatchObject({nBefore:20,nAfter:0,verdict:'NO_NEW_OBSERVATIONS'});
    const futureExposure = [{...l.exposures[0]!},{...l.exposures[1]!,exposedAt:'2026-12-29T10:00:05Z'}];
    expect(compareAfterCorrection(reading([...baseline,...corrected],l.predictions,futureExposure).ledger,key,cut)).toMatchObject({nAfter:0,verdict:'NO_NEW_OBSERVATIONS'});
    const later = {...revised!,id:old!.claimId+'@v3',version:3,madeAt:after};
    const ambiguous = [old!,revised!,{...revised!,outcome:'conflicting immutable revision'},later];
    const base = reading(baseline,ambiguous);
    expect(correctionRounds(base,ambiguous).get(key)?.correctedAt).toBe(after);
  });

  it('preserves exact forecast, exposure, terminal and correction clock order below a millisecond', async () => {
    const l = ledger();
    const [old, revised] = l.predictions;
    const cutoff = '2026-12-29T10:00:00Z';
    const afterCutoff = '2026-12-29T10:00:00.000001Z';
    const appended = '2026-12-29T10:00:02Z';
    old!.madeAt = l.exposures[0]!.exposedAt = '2026-12-29T09:00:00Z';
    revised!.madeAt = l.exposures[1]!.exposedAt = afterCutoff;
    const rows = revisedTerminalRows().slice(0,3).map(row => ({ ...row, createdAt: appended }));
    // Controlled 03ae sealed first receipt is known through cutoff, not the
    // sub-ms later forecast; it must still resolve under the earlier version.
    const [receipt] = await recordCashOutcomes('p', rows, l.deps as never);
    expect(receipt).toMatchObject({ predictionId: old!.id, observedAt: appended, realized: 100 });
    expect(versionAt(l.predictions, old!.claimId, cutoff)?.id).toBe(old!.id);
    expect(admissibleCashLedger({...l, outcomes:[{ ...receipt!, observedAt:'2026-12-29T10:00:02.000001Z' }]},rows,['p']).outcomes).toEqual([]);
    expect(admissibleCashLedger({...l, exposures:[{...l.exposures[0]!,exposedAt:afterCutoff},l.exposures[1]!], outcomes:[receipt!]},rows,['p']).outcomes).toEqual([]);
    expect(admissibleCashLedger({...l, exposures:[...l.exposures,{...l.exposures[0]!,exposedAt:'2026-12-29T09:00:00.000001Z'}],outcomes:[receipt!]},rows,['p']).outcomes).toEqual([]);
    const naive = rows.map(row => ({...row,basis:JSON.stringify({...JSON.parse(row.basis),asOf:'2026-12-29T10:00:00'})}));
    expect(realizedDealsFrom(naive)).toEqual([]);

    const cut = '2026-12-29T10:00:01.0000002Z';
    const prior = '2026-12-29T10:00:01.0000001Z';
    const later = '2026-12-29T10:00:01.0000003Z';
    revised!.madeAt = l.exposures[1]!.exposedAt = prior;
    const sample = (p: PredictionRow, observedAt: string, occurred: boolean, prefix: string, n=20): OutcomeRow[] =>
      Array.from({length:n}, (_,i)=>({predictionId:p.id,observedAt,occurred,evidence:'controlled:'+prefix+i}));
    const baseline=sample(old!,prior,false,'old');
    const previous=sample(revised!,later,true,'late');
    const read = (outcomes: OutcomeRow[], predictions=l.predictions, exposures=l.exposures) =>
      compareAfterCorrection(buildLedger(predictions,exposures,outcomes),old!.comparableKey,cut);
    expect(read([...baseline,...previous])).toMatchObject({nBefore:20,nAfter:0,verdict:'NO_NEW_OBSERVATIONS'});
    revised!.madeAt = l.exposures[1]!.exposedAt = cut;
    const trueNew=sample(revised!,later,true,'new',12).concat(sample(revised!,later,false,'new-miss',8));
    expect(read([...baseline,...trueNew])).toMatchObject({nBefore:20,nAfter:20,verdict:'IMPROVED'});
    expect(read([...baseline,...trueNew],l.predictions,[l.exposures[0]!,{...l.exposures[1]!,exposedAt:'2026-12-29T10:00:01.0000004Z'}])).toMatchObject({nAfter:0});
    expect(samePrediction(revised!,{...revised!,madeAt:'2026-12-29T05:00:01.000000200-05:00'})).toBe(true);
    expect(samePrediction(revised!,{...revised!,madeAt:later})).toBe(false);
    expect(sameOutcome(trueNew[0]!,{...trueNew[0]!,observedAt:cut})).toBe(false);
    for (const clock of ['2026-02-30T10:00:01Z','2026-12-29T10:00:01','2026-12-29T24:00:00Z']) {
      expect(compareAfterCorrection(buildLedger(l.predictions,l.exposures,[...baseline,...trueNew]),old!.comparableKey,clock)).toMatchObject({nBefore:0,nAfter:0,verdict:'NO_NEW_OBSERVATIONS'});
      expect(samePrediction({...revised!,madeAt:clock},{...revised!,madeAt:clock})).toBe(false);
    }
  });


});

describe('the production path: an ended deal reaches the outcome ledger through loadCashKnowledge', () => {
  it('records the outcome against the exposed version, and the knowledge reading judges it', async () => {
    const { createUser } = await import('../server/repos/identity.ts');
    const { activate } = await import('../server/services/cash/lifecycle.ts');
    const { createOpportunity, transitionOpportunity, updateOpportunity } = await import('../server/repos/cashPortfolio.ts');
    const { insertOutcome } = await import('../server/repos/cashJourney.ts');
    const { forgetKnowledge, loadCashKnowledge } = await import('../server/services/quant/knowledge.ts');
    const { getCashMode } = await import('../server/repos/cashMode.ts');
    const { project } = await freshProject();
    const user = await createUser({ email: `outcome-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' });
    expect((await activate({ projectId: project.id, ownerUserId: user.id, actorUserId: user.id, objective: 'Maximize additional usable cash.' })).ok).toBe(true);
    const cashModeId = (await getCashMode(project.id))!.id;
    const open = async (title: string, price: number, peak: number) => {
      const o = await createOpportunity({ projectId: project.id, cashModeId, ownerUserId: user.id, title, mechanism: 'EXPLICIT_PAID_REQUEST', currency: 'USD' });
      await transitionOpportunity({ id: o.id, from: ['DISCOVERED'], to: 'EVIDENCE_CARD' });
      await updateOpportunity(o.id, { price_cents: price, peak_funding_cents: peak });
      return o;
    };
    const a = await open('A priced opening', 90_000, 20_000);
    await open('Another priced opening', 50_000, 10_000);

    // The forecast is recorded and exposed: revenue range 50000..90000, contribution 40000..70000.
    forgetKnowledge();
    await loadCashKnowledge(project.id);
    let ledger = await readLedger(project.id);
    expect(ledger.outcomes).toHaveLength(0);

    // The deal ends: the journey writes its realized figures (payments − refunds − costs − owed, and the cost).
    await insertOutcome({ projectId: project.id, opportunityId: a.id, kind: 'ACTUAL_COST', valueCents: 5_000, currency: 'USD', basis: 'ledger', requestKey: `outcome:${a.id}:ACTUAL_COST:COLLECTED` });
    await insertOutcome({ projectId: project.id, opportunityId: a.id, kind: 'REALIZED_CONTRIBUTION', valueCents: 10_000, currency: 'USD', basis: 'money.ts', requestKey: `outcome:${a.id}:REALIZED_CONTRIBUTION:COLLECTED` });

    forgetKnowledge();
    const knowledge = await loadCashKnowledge(project.id);
    ledger = await readLedger(project.id);
    const byClaim = new Map(ledger.outcomes.map((o) => [o.predictionId.split('@')[0], o]));
    // Realized revenue 15000 and contribution 10000 both landed outside the ranges the forecast stated.
    expect(byClaim.get(`cash:${project.id}:USD:revenue`)).toMatchObject({ occurred: false, realized: 15_000 });
    expect(byClaim.get(`cash:${project.id}:USD:contribution`)).toMatchObject({ occurred: false, realized: 10_000 });
    const rows = await getDb().all<{ project_id: string }>(`SELECT project_id FROM bin_events WHERE event_type = 'FORECAST_OUTCOME'`);
    expect(rows.map((r) => r.project_id)).toEqual([project.id, project.id]);
    // The reading the knowledge carries is judged on that production outcome, not on a hand-written one.
    const judged = knowledge.learning!.ledger.filter((e) => e.outcome !== null);
    expect(judged.map((e) => e.prediction.claimId).sort()).toEqual([`cash:${project.id}:USD:contribution`, `cash:${project.id}:USD:revenue`]);

    // A further refresh records nothing twice.
    forgetKnowledge();
    await loadCashKnowledge(project.id);
    expect((await readLedger(project.id)).outcomes).toHaveLength(2);
  });
});
