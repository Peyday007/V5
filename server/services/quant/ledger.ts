/**
 * The prediction, exposure and outcome ledgers, kept as rows (LEARN-15-1).
 *
 * `forecast.ts` judges rows it is handed; this is where those rows are written
 * and read back, so a forecast is an auditable claim rather than a hand-fed
 * input. It extends the existing append-only writer and table
 * (`recordBinEvent` → `bin_events`, the same one the acquisition and access
 * judgments use) instead of adding a store: a revision is a new row that
 * supersedes, an outcome is recorded once against the version that was exposed,
 * and nothing is edited. The ledger is a read over those rows — no figure is
 * kept anywhere else.
 *
 * `observedCauses` has a producer here: an outcome is recorded with the
 * structured signals a measurement gave (a timing overrun, a capacity shortfall,
 * a changed condition, a calculation that disagrees with its own claim), and the
 * cause classes follow from those signals and from the claim's own gaps. Prose
 * names no cause, and a signal nobody measured names none.
 */
import { getDb } from '../../db/database.ts';
import type { SqlParam } from '../../db/types.ts';
import { recordBinEvent } from '../../repos/bins.ts';
import {
  assessModelLearning,
  type ModelLearningReading,
} from './learning.ts';
import { cashForecast, type CashForecast, type Estimate } from '../cash/forecast.ts';
import { firstVersionedEconomicReading, isVersionedEconomicOutcome } from '../cash/journey/learning.ts';
import { outcomesFor } from '../../repos/cashJourney.ts';
import { getCashMode } from '../../repos/cashMode.ts';
import type { CashOutcome } from '../../domain/cashJourney.ts';
import { asReason, type OutcomeReason } from '../../domain/cashOutcomeReasons.ts';
import { forecastInstant, outcomeKey, sameExposure, sameOutcome, unambiguousOutcomes, samePrediction, unambiguousPredictions, versionAt, type ExposureRow, type MissCause, type OutcomeRow, type PredictionRow } from './forecast.ts';

export const LEDGER_EVENTS = {
  PREDICTION: 'FORECAST_PREDICTION',
  EXPOSURE: 'FORECAST_EXPOSURE',
  OUTCOME: 'FORECAST_OUTCOME',
} as const;

type LedgerKind = keyof typeof LEDGER_EVENTS;

export interface LedgerRow {
  kind: LedgerKind;
  row: PredictionRow | ExposureRow | OutcomeRow;
}

export interface LedgerDeps {
  record?: typeof recordBinEvent;
  /** The rows already on the ledger; defaults to reading them from `bin_events`. */
  read?: () => Promise<{ predictions: PredictionRow[]; exposures: ExposureRow[]; outcomes: OutcomeRow[] }>;
  now?: () => string;
  caller?: string;
  /**
   * The project the rows belong to. Written to `bin_events.project_id`, and the
   * default read is scoped to it, so one project's refresh never reads another's
   * ledger. When absent it is taken from a cash claim id (`cash:<project>:…`).
   */
  projectId?: string | null;
}

/** The project a cash claim (or a version of one) belongs to, read from its id; null for any other claim. */
export function projectOfClaim(id: string): string | null {
  if (!id.startsWith('cash:')) return null;
  const project = id.split(':')[1];
  return project ? project : null;
}

/** The row's own claim or version id, which is where its project is read from. */
function idOf(row: LedgerRow['row']): string {
  return 'claimId' in row ? row.claimId : row.predictionId;
}

/** The id a version of a claim has: stable, so recording it again is the same row, not a second one. */
export function predictionIdOf(claimId: string, version: number): string {
  return `${claimId}@v${version}`;
}

async function write(kind: LedgerKind, row: LedgerRow['row'], deps: LedgerDeps, reason: string): Promise<void> {
  await (deps.record ?? recordBinEvent)({
    eventType: LEDGER_EVENTS[kind],
    projectId: deps.projectId ?? projectOfClaim(idOf(row)),
    workloadClass: deps.caller ?? 'forecast-ledger',
    outcome: kind,
    reason: reason.slice(0, 480),
    evidenceClass: 'MEASURED',
    measures: { ledger: kind, row },
  });
}

export { outcomeKey } from './forecast.ts';

/** One immutable exposure per version. A retry of the same witnessed instant
 * and amount is harmless; competing clocks/amounts cannot establish exposure.
 * Keep raw events untouched, and hold the version even after a third duplicate.
 */
function uniqueExposures(rows: readonly ExposureRow[]): Map<string, ExposureRow> {
  const exposures = new Map<string, ExposureRow>();
  const ambiguous = new Set<string>();
  for (const e of rows) {
    if (typeof e.predictionId !== 'string' || ambiguous.has(e.predictionId)) continue;
    const held = exposures.get(e.predictionId);
    if (!sameExposure(e, e) || (held && !sameExposure(held, e))) {
      exposures.delete(e.predictionId);
      ambiguous.add(e.predictionId);
    } else if (!held) exposures.set(e.predictionId, e);
  }
  return exposures;
}

/** Rebuild the three ledgers from the rows written, in the claims' own order; a row that does not parse is skipped, never guessed. */
export function ledgerFromRows(rows: readonly { measures: string | null }[]): {
  predictions: PredictionRow[];
  exposures: ExposureRow[];
  outcomes: OutcomeRow[];
} {
  const predictions = new Map<string, PredictionRow[]>();
  const exposures = new Map<string, ExposureRow[]>();
  const outcomes = new Map<string, OutcomeRow[]>();
  for (const r of rows) {
    let parsed: { ledger?: string; row?: unknown };
    try {
      parsed = JSON.parse(r.measures ?? '{}') as typeof parsed;
    } catch {
      continue;
    }
    if (!parsed.row || typeof parsed.row !== 'object') continue;
    if (parsed.ledger === 'PREDICTION') {
      const p = parsed.row as PredictionRow;
      if (typeof p.id !== 'string' || typeof p.claimId !== 'string') continue;
      const witnesses = predictions.get(p.id) ?? [];
      // Keep competing immutable payloads available to temporal selection;
      // deleting a conflict would silently resurrect the preceding version.
      if (!witnesses.some(witness => samePrediction(witness, p))) witnesses.push(p);
      predictions.set(p.id, witnesses);
    } else if (parsed.ledger === 'EXPOSURE') {
      const e = parsed.row as ExposureRow;
      if (typeof e.predictionId !== 'string') continue;
      // Keep distinct competing witnesses available to generic learning. Erasing
      // them would look like a legacy exposure-less observation and revive it.
      const witnesses = exposures.get(e.predictionId) ?? [];
      if (!witnesses.some(witness => sameExposure(witness, e))) witnesses.push(e);
      exposures.set(e.predictionId, witnesses);
    } else if (parsed.ledger === 'OUTCOME') {
      const o = parsed.row as OutcomeRow;
      // The same immutable outcome is one receipt. Do not erase competing
      // payloads at read time: that makes the result depend on event order and
      // bypasses source-bound correction/admission below.
      if (typeof o.predictionId !== 'string') continue;
      const key = outcomeKey(o);
      const witnesses = outcomes.get(key) ?? [];
      if (!witnesses.some(row => sameOutcome(row, o))) witnesses.push(o);
      outcomes.set(key, witnesses);
    }
  }
  // Rows written in the same millisecond tie on `at` and the row id is random, so the order is the claim's own:
  // when it was made, then which claim, then which version.
  const ordered = [...predictions.values()].flat().sort((a, b) => String(a.madeAt).localeCompare(String(b.madeAt)) || a.claimId.localeCompare(b.claimId) || a.version - b.version);
  return { predictions: ordered, exposures: [...exposures.values()].flat(), outcomes: [...outcomes.values()].flat() };
}

/** Rows fetched per round trip. A page size, never a cap: the read continues until the ledger is exhausted. */
export const LEDGER_PAGE_ROWS = 5000;

/**
 * Read the ledger back, every row of it, oldest first. Scoped to one project when
 * one is named (the per-project claims a refresh versions and judges), the whole
 * ledger otherwise. It is paged on `(at, id)` rather than capped: a fixed LIMIT
 * on an oldest-first read would make every row past it — the newest predictions,
 * exposures and outcomes — silently invisible.
 */
export async function readLedger(
  projectId: string | null = null,
  pageRows = LEDGER_PAGE_ROWS,
): Promise<{ predictions: PredictionRow[]; exposures: ExposureRow[]; outcomes: OutcomeRow[] }> {
  const rows: { measures: string | null }[] = [];
  const size = Math.max(1, Math.floor(pageRows));
  let after: { at: string; id: string } | null = null;
  for (;;) {
    const params: SqlParam[] = [LEDGER_EVENTS.PREDICTION, LEDGER_EVENTS.EXPOSURE, LEDGER_EVENTS.OUTCOME];
    let where = 'event_type IN (?, ?, ?)';
    if (projectId !== null) {
      where += ' AND project_id = ?';
      params.push(projectId);
    }
    if (after) {
      where += ' AND (at > ? OR (at = ? AND id > ?))';
      params.push(after.at, after.at, after.id);
    }
    params.push(size);
    const page: { id: string; at: string; measures: string | null }[] = await getDb().all<{ id: string; at: string; measures: string | null }>(
      `SELECT id, at, measures FROM bin_events WHERE ${where} ORDER BY at ASC, id ASC LIMIT ?`,
      params,
    );
    rows.push(...page);
    const last = page[page.length - 1];
    if (page.length < size || !last) break;
    after = { at: last.at, id: last.id };
  }
  return ledgerFromRows(rows);
}

/** The read a write uses when none is injected: the project's own ledger when the claim names one. */
function defaultRead(deps: LedgerDeps, id: string): () => ReturnType<typeof readLedger> {
  return deps.read ?? (() => readLedger(deps.projectId ?? projectOfClaim(id)));
}

export interface PredictionInput {
  /** The claim this is a version of; the first version of a new claim names a fresh id. */
  claimId: string;
  outcome: string;
  horizonDays: number | null;
  population: string;
  data: readonly string[];
  assumptions: readonly string[];
  probability: number | null;
  comparableKey: string;
}

/** Record a claim, or a revision of it: the next version, superseding without editing the one before. */
export async function recordPrediction(input: PredictionInput, deps: LedgerDeps = {}): Promise<PredictionRow> {
  if (input.probability !== null && !(input.probability >= 0 && input.probability <= 1)) {
    throw new Error('a stated probability is between 0 and 1');
  }
  const existing = (await defaultRead(deps, input.claimId)()).predictions.filter((p) => p.claimId === input.claimId);
  const version = existing.reduce((m, p) => Math.max(m, p.version), 0) + 1;
  const row: PredictionRow = {
    id: predictionIdOf(input.claimId, version),
    claimId: input.claimId,
    version,
    outcome: input.outcome,
    horizonDays: input.horizonDays,
    population: input.population,
    data: [...input.data],
    assumptions: [...input.assumptions],
    probability: input.probability,
    comparableKey: input.comparableKey,
    madeAt: (deps.now ?? (() => new Date().toISOString()))(),
  };
  await write('PREDICTION', row, deps, `${row.claimId} v${row.version}: ${row.outcome}`);
  return row;
}

/** Record what was put at risk on one version. A figure nobody states is null, never zero. */
export async function recordExposure(predictionId: string, atRiskCents: number | null, deps: LedgerDeps = {}): Promise<ExposureRow> {
  const row: ExposureRow = { predictionId, exposedAt: (deps.now ?? (() => new Date().toISOString()))(), atRiskCents };
  await write('EXPOSURE', row, deps, `exposure on ${predictionId}`);
  return row;
}

/** What a measurement observed about an outcome. Every field is optional: an unmeasured one names no cause. */
export interface OutcomeSignals {
  /** Days past the stated horizon the outcome arrived (positive) — a timing overrun. */
  lateByDays?: number;
  /** The outcome was measured to arrive too late, though the claim stated no horizon to count days against. */
  arrivedLate?: boolean;
  /** Demand the operation could not serve, measured against capacity. */
  capacityShortfall?: boolean;
  /** A condition the claim assumed no longer held when the outcome arrived. */
  assumptionBroke?: boolean;
  /** The same inputs run through the model do not reproduce what the claim stated. */
  calculationDisagrees?: boolean;
  /** What the claim leaned on came from a population other than the one it predicts. */
  dataFromOtherPopulation?: boolean;
  /** The opportunities that reached this outcome were not a fair draw of the population. */
  selectedSample?: boolean;
  /** The work was not done the way the claim assumed it would be. */
  executionDeviated?: boolean;
  /** A step the outcome needed was missing from the claim's mechanism. */
  mechanismMissing?: boolean;
}

/**
 * The cause classes an outcome supports. Pure. Each comes from a measured signal
 * or from a structural gap in the claim itself; the miss alone names nothing.
 */
export function observedCausesOf(prediction: PredictionRow, signals: OutcomeSignals = {}): MissCause[] {
  const causes: MissCause[] = [];
  if (prediction.data.length === 0) causes.push('EVIDENCE_QUALITY');
  if (signals.dataFromOtherPopulation) causes.push('EXTERNAL_DATA_TRANSFER');
  if (signals.mechanismMissing) causes.push('MISSING_MECHANISM');
  if (signals.selectedSample) causes.push('SELECTION_BIAS');
  if (signals.calculationDisagrees) causes.push('MODEL_IMPLEMENTATION');
  if (signals.capacityShortfall) causes.push('CAPACITY');
  if ((signals.lateByDays ?? 0) > 0 || signals.arrivedLate) causes.push('TIMING');
  if (signals.executionDeviated) causes.push('EXECUTION_BEHAVIOR');
  if (signals.assumptionBroke) causes.push('CHANGED_CONDITIONS');
  return causes;
}

/**
 * Record the actual outcome once, against the version that was exposed, with the
 * causes its signals support. A second outcome for the same version and the same
 * measured row (`outcomeKey`) is refused — an outcome is never overwritten — while
 * a different measured row under the same version is a further observation of it.
 * An outcome that names no measured row is the version's one outcome.
 */
export async function recordOutcome(
  predictionId: string,
  occurred: boolean,
  signals: OutcomeSignals = {},
  deps: LedgerDeps & { evidence?: string; realized?: number } = {},
): Promise<OutcomeRow> {
  const ledger = await defaultRead(deps, predictionId)();
  const prediction = unambiguousPredictions(ledger.predictions).get(predictionId);
  if (!prediction) throw new Error(`no prediction ${predictionId} is unambiguously on the ledger: an outcome is recorded against a version that exists`);
  const key = outcomeKey({ predictionId, ...(deps.evidence ? { evidence: deps.evidence } : {}) });
  if (ledger.outcomes.some((o) => outcomeKey(o) === key)) {
    throw new Error(`an outcome is already recorded for ${predictionId}${deps.evidence ? ` from ${deps.evidence}` : ''}; it is not overwritten`);
  }
  const causes = observedCausesOf(prediction, signals);
  const row: OutcomeRow = {
    predictionId,
    observedAt: (deps.now ?? (() => new Date().toISOString()))(),
    occurred,
    ...(causes.length ? { observedCauses: causes } : {}),
    ...(deps.evidence ? { evidence: deps.evidence } : {}),
    ...(deps.realized !== undefined ? { realized: deps.realized } : {}),
  };
  await write('OUTCOME', row, deps, `${predictionId} ${occurred ? 'occurred' : 'did not occur'}`);
  return row;
}

/** Judge the ledger as it stands: calibration, diagnoses, the smallest reusable causes and the plans to recompute. */
export async function assessLedger(
  input: Omit<Parameters<typeof assessModelLearning>[0], 'predictions' | 'exposures' | 'outcomes'> = {},
  deps: Pick<LedgerDeps, 'read' | 'projectId'> = {},
): Promise<ModelLearningReading> {
  return assessModelLearning({ ...(await readLearningLedger(deps.projectId ?? null, deps.read)), ...input });
}

/**
 * The cash forecast, written to the ledger as the claims it makes. This is the
 * connection to `cash/forecast.ts`, the existing owner of the figures: it calls
 * that function and records what it returned, one versioned prediction per
 * figure that has a value. A withheld estimate (`valueCents: null`) is not a
 * claim, so it writes nothing and is never recorded as zero. The forecast
 * states a spread of sourced rows, not a probability, so `probability` is null.
 * Claim ids are per project and currency, so a recomputed forecast is the next
 * version of the same claim, and calibration compares like with like.
 */
export async function recordCashForecast(
  projectId: string,
  forecast: CashForecast,
  deps: LedgerDeps & { sprintHorizon?: typeof sprintHorizonOf } = {},
): Promise<PredictionRow[]> {
  const horizon = await claimHorizon(projectId, forecast, deps.sprintHorizon ?? sprintHorizonOf);
  const horizonDays = horizon?.days ?? null;
  const figures: [string, Estimate][] = [
    ['revenue', forecast.revenue],
    ['contribution', forecast.contribution],
  ];
  const written: PredictionRow[] = [];
  // Read once: the latest version of each claim decides whether this forecast revises it or repeats it.
  const before = await (deps.read ?? (() => readLedger(projectId)))();
  const latest = new Map<string, PredictionRow>();
  const unambiguous = unambiguousPredictions(before.predictions);
  for (const p of before.predictions) {
    const held = latest.get(p.claimId);
    if (!held || p.version > held.version) latest.set(p.claimId, p);
  }
  for (const [name, est] of figures) {
    if (est.valueCents === null) continue;
    const input: PredictionInput = {
      claimId: `cash:${projectId}:${forecast.currency}:${name}`,
      outcome: `${name} of ${est.valueCents} ${forecast.currency} cents (range ${est.lowCents}..${est.highCents})`,
      horizonDays,
      population: `${forecast.qualified} qualified of ${forecast.considered} opportunities in ${forecast.currency}`,
      data: [est.basis],
      assumptions: [`derived from ${est.fromRows} opportunity row(s)`, ...(horizon ? [horizon.basis] : [])],
      probability: null,
      comparableKey: `cash:${forecast.currency}:${name}`,
    };
    // A forecast recomputed from unchanged rows states the same claim: it is not a new version.
    const held = latest.get(input.claimId);
    if (held && unambiguous.has(held.id) && statesSame(held, input)) continue;
    written.push(await recordPrediction(input, { ...deps, projectId, read: async () => before }));
  }
  return written;
}

/**
 * The horizon a cash claim is stated over (F-HORIZON-ALWAYS-NULL).
 *
 * A prediction is a claim about an outcome over a defined horizon. The cash
 * forecast withholds `timeToFirstDollar` on every production row — it will not
 * read free-text payment terms or an opening's deadline as a cash date — so
 * taking the horizon from it alone left every recorded claim with none, and
 * every diagnosis said "the claim states no horizon". When the forecast does
 * state a time to first dollar, that is the horizon. Otherwise the horizon is
 * the one a person set for the operation: the project's Cash Mode sprint
 * horizon (`cash_modes.horizon_days`, chosen at activation), the window inside
 * which this operation's deals are meant to produce cash. A deal that ends
 * past it is a measured timing overrun (`recordCashOutcomes`). Where neither
 * exists the horizon stays null and the claim gap stays true: a horizon nobody
 * stated is never invented. The source is recorded as an assumption, so the
 * claim says where its horizon came from.
 */
export async function claimHorizon(
  projectId: string,
  forecast: CashForecast,
  sprintHorizon: typeof sprintHorizonOf = sprintHorizonOf,
): Promise<{ days: number; basis: string } | null> {
  const stated = forecast.timeToFirstDollar.days;
  if (typeof stated === 'number' && Number.isFinite(stated) && stated > 0) {
    return { days: stated, basis: `horizon: ${stated} day(s), the forecast's time to first dollar` };
  }
  const sprint = await sprintHorizon(projectId);
  if (typeof sprint === 'number' && Number.isInteger(sprint) && sprint > 0) {
    return { days: sprint, basis: `horizon: ${sprint} day(s), the cash sprint horizon set when Cash Mode was activated` };
  }
  return null;
}

/** The project's Cash Mode sprint horizon in days, or null when the project runs no cash sprint. */
export async function sprintHorizonOf(projectId: string): Promise<number | null> {
  return (await getCashMode(projectId))?.horizonDays ?? null;
}

/** Whether a recorded version already states exactly this claim. */
export function statesSame(held: PredictionRow, input: PredictionInput): boolean {
  return held.outcome === input.outcome &&
    held.horizonDays === input.horizonDays &&
    held.population === input.population &&
    held.probability === input.probability &&
    held.comparableKey === input.comparableKey &&
    JSON.stringify(held.data) === JSON.stringify([...input.data]) &&
    JSON.stringify(held.assumptions) === JSON.stringify([...input.assumptions]);
}

/**
 * Keep a project's cash ledger and read it back: the production path (LEARN-15-1).
 *
 * Called when a project's cash knowledge is refreshed (`knowledge.ts
 * loadCashKnowledge`), which every goal plan reading does. For each currency
 * the project's openings are priced in, the cash forecast (`cash/forecast.ts`,
 * the existing owner of the figures) is recorded as versioned predictions —
 * only when it states something new — and what each new version puts at risk
 * (the forecast's most cash out at once, or null when nobody stated it) is
 * recorded as its exposure. Then this project's ledger, as held, is judged:
 * calibration, diagnoses, the smallest reusable causes and the plans to
 * recompute. No table, schedule or queue is added; the rows are `bin_events`.
 */
export async function keepCashLedger(
  projectId: string,
  currencies: readonly string[],
  deps: LedgerDeps & { forecast?: typeof cashForecast; measured?: (projectId: string) => Promise<CashOutcome[]>; sprintHorizon?: typeof sprintHorizonOf } = {},
): Promise<{
  written: PredictionRow[];
  exposures: ExposureRow[];
  outcomes: OutcomeRow[];
  reading: ModelLearningReading;
  /** This project's admitted learning ledger after its own writes (raw ledger remains append-only for audit/dedup). */
  ledger: { predictions: PredictionRow[]; exposures: ExposureRow[]; outcomes: OutcomeRow[] };
}> {
  const written: PredictionRow[] = [];
  const exposures: ExposureRow[] = [];
  // One read per refresh, of this project's ledger only; what this refresh writes is added to it in memory,
  // so the versions it compares against and the reading it returns include its own rows without reading again.
  const ledger = await (deps.read ?? (() => readLedger(projectId)))();
  const held = async () => ({ predictions: [...ledger.predictions], exposures: [...ledger.exposures], outcomes: [...ledger.outcomes] });
  const scoped: LedgerDeps = { ...deps, projectId, read: held };
  const forecasts: { currency: string; forecast: CashForecast }[] = [];
  for (const currency of [...new Set(currencies.filter((c) => typeof c === 'string' && c.trim()))].sort()) {
    const forecast = await (deps.forecast ?? cashForecast)({ projectId, currency });
    forecasts.push({ currency, forecast });
    const fresh = await recordCashForecast(projectId, forecast, { ...scoped, ...(deps.sprintHorizon ? { sprintHorizon: deps.sprintHorizon } : {}) });
    written.push(...fresh);
    ledger.predictions.push(...fresh);
    for (const p of fresh) {
      const exposure = await recordExposure(p.id, forecast.upfrontCash.valueCents, scoped);
      exposures.push(exposure);
      ledger.exposures.push(exposure);
    }
  }
  // What actually happened: every deal that ended since a version was exposed is a measured draw of the
  // figure that version claimed, and it is recorded against that version once (the outcome producer).
  const measured = await (deps.measured ?? ((id: string) => outcomesFor({ projectId: id })))(projectId);
  const outcomes = await recordCashOutcomes(projectId, measured, scoped);
  ledger.outcomes.push(...outcomes);
  const admitted = admissibleCashLedger(ledger, measured, [projectId]);
  // The forecast's material numbers on the same refresh (META-18-3): per-figure provenance and the
  // per-question method judgment when a claim got a new version, and the forecast-versus-realized bias,
  // with the correction it proposes, when realized results arrived. It reads nothing beyond the ledger
  // this refresh holds. Loaded when used and caught: a number it refuses never stops the cash ledger.
  if (written.length > 0 || outcomes.length > 0) {
    await import('./mathToolkit.ts')
      .then(({ recordCashForecastMath }) =>
        recordCashForecastMath(
          { projectId, forecasts: forecasts.map((f) => ({ currency: f.currency, forecast: f.forecast as unknown as Record<string, unknown> })), written, outcomesWritten: outcomes.filter(row => admitted.outcomes.includes(row)).length, ledger: admitted, now: new Date().toISOString() },
          { caller: 'cash-ledger' },
        ),
      )
      .catch((error: unknown) => {
        console.warn(`[quant] number provenance unrecorded for ${projectId}: ${String((error as Error)?.message ?? error)}`);
      });
  }
  // Which backups to prepare first, re-ranked on the same refresh from the project's real dependencies
  // and the failures on this ledger (FALL-37-6). Loaded when used: the ranking reads this ledger. Its own
  // catch: a ranking that cannot be made never stops the cash ledger.
  await import('./fallbackPreparation.ts')
    .then(({ prepareProjectFallbacks }) => prepareProjectFallbacks(projectId))
    .catch((error: unknown) => {
      console.warn(`[quant] fallback preparation unreadable for ${projectId}: ${String((error as Error)?.message ?? error)}`);
    });
  return { written, exposures, outcomes, reading: assessModelLearning(admitted), ledger: admitted };
}

/** One ended deal's realized figures, read from its `cash_outcomes` rows. */
export interface RealizedDeal {
  projectId: string;
  opportunityId: string;
  /** First terminal row and its refund receipt, if the terminal is versioned. */
  terminalRow: CashOutcome;
  terminalRefundId: string | null;
  currency: string;
  /** Append clock retained as the immutable realized row's observation time. */
  endedAt: string;
  /** Payments − refunds − costs − owed (`money.ts contributionFrom`), the realized counterpart of the contribution claim. */
  contributionCents: number;
  /** Payments − refunds: contribution plus the actual cost written beside it, the realized counterpart of the revenue claim. */
  revenueCents: number | null;
  /** The row each figure was read from. */
  evidence: { contribution: string; revenue: string | null };
}

/** Sealed read clock, different from the immutable row append clock. */
function terminalKnowledgeCutoff(row: CashOutcome): string | null {
  let at = row.createdAt;
  if (isVersionedEconomicOutcome(row)) {
    try { at = JSON.parse(row.basis).asOf; } catch { return null; }
  }
  const atKey = forecastInstant(at), appendKey = forecastInstant(row.createdAt);
  return atKey !== null && appendKey !== null && atKey <= appendKey ? at : null;
}

/**
 * The deals that ended, from `cash_outcomes` rows. Pure.
 *
 * A deal's end is the first REALIZED_CONTRIBUTION written for it (a later one is
 * a refund or cost landing afterwards, and the draw a forecast is judged on is
 * the deal as it ended). Revenue is that contribution plus the ACTUAL_COST
 * written at the same end (same request-key suffix); with no such cost row it is
 * null — never the contribution standing in for it.
 */
export function realizedDealsFrom(rows: readonly CashOutcome[]): RealizedDeal[] {
  const groups = new Map<string, CashOutcome[]>();
  const deals: RealizedDeal[] = [];
  const suffix = (row: CashOutcome) => row.requestKey.split(':').at(-1) ?? '';
  for (const row of rows) {
    if (!['REALIZED_CONTRIBUTION', 'ACTUAL_COST', 'REFUNDED'].includes(row.kind)) continue;
    const key = JSON.stringify([row.projectId, row.opportunityId]);
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    const root = firstVersionedEconomicReading(group);
    if (root === null) continue;
    // The economic triplet may be appended after its scoped position/ledger read.
    // Do not learn from a forecast exposed in that gap. A backwards root clock
    // contradicts the claimed cutoff; hold instead of inventing a chronology.
    const rootKnownThrough = root ? terminalKnowledgeCutoff(root.row) : null;
    if (root) {
      const cutoffKey = rootKnownThrough === null ? null : forecastInstant(rootKnownThrough);
      const costKey = forecastInstant(root.cost.createdAt), refundKey = forecastInstant(root.refund.createdAt);
      if (cutoffKey === null || costKey === null || refundKey === null || cutoffKey > costKey || cutoffKey > refundKey) continue;
    }
    const legacy = group.filter(row => !isVersionedEconomicOutcome(row));
    const ends = legacy.filter(row => row.kind === 'REALIZED_CONTRIBUTION');
    if (ends.some(row => forecastInstant(row.createdAt) === null || !Number.isSafeInteger(row.valueCents) || !row.currency)) continue;
    ends.sort((a,b) => {
      const aAt = forecastInstant(a.createdAt)!, bAt = forecastInstant(b.createdAt)!;
      return aAt < bAt ? -1 : aAt > bAt ? 1 : a.id.localeCompare(b.id);
    });
    const first = ends[0];
    let row: CashOutcome;
    let cost: CashOutcome | undefined;
    let refundId: string | null = null;
    // Preserve an earlier legacy end through migration. A reconstruction cannot
    // resolve historical same-clock competition or create a second draw.
    if (first && (!root || forecastInstant(first.createdAt)! <= forecastInstant(rootKnownThrough!)!)) {
      const ties = ends.filter(one => forecastInstant(one.createdAt) === forecastInstant(first.createdAt));
      if (new Set(ties.map(one => JSON.stringify([one.valueCents, one.currency, one.mechanism, one.channel, suffix(one)]))).size !== 1 ||
          new Set(group.map(one => one.currency)).size !== 1) continue;
      if (root && forecastInstant(first.createdAt) === forecastInstant(rootKnownThrough!) &&
          (first.valueCents !== root.row.valueCents || first.mechanism !== root.row.mechanism || first.channel !== root.row.channel)) continue;
      row = first;
      const costs = legacy.filter(one => one.kind === 'ACTUAL_COST' && one.currency === row.currency &&
        suffix(one) === suffix(row) && forecastInstant(one.createdAt) !== null && forecastInstant(one.createdAt)! <= forecastInstant(row.createdAt)!);
      if (costs.length && costs.every(one => Number.isSafeInteger(one.valueCents) && (one.valueCents ?? -1) >= 0 && one.valueCents === costs[0]!.valueCents)) {
        cost = [...costs].sort((a,b) => a.id.localeCompare(b.id))[0];
      }
    } else if (root) {
      // A legacy terminal row in the read/append gap is not earlier history.
      // Conflicting first receipts during that same reading cannot establish
      // which result was initially measured.
      if (first && forecastInstant(first.createdAt)! <= forecastInstant(root.row.createdAt)! &&
          (first.valueCents !== root.row.valueCents || first.mechanism !== root.row.mechanism || first.channel !== root.row.channel)) continue;
      row = root.row;
      cost = root.cost;
      refundId = root.refund.id;
    } else continue;
    if (row.valueCents === null || !row.currency) continue;
    const revenue = cost?.valueCents == null ? null : row.valueCents + cost.valueCents;
    const revenueCents = revenue !== null && Number.isSafeInteger(revenue) ? revenue : null;
    deals.push({
      projectId: row.projectId, opportunityId: row.opportunityId, currency: row.currency,
      terminalRow: row, terminalRefundId: refundId,
      endedAt: row.createdAt, contributionCents: row.valueCents, revenueCents,
      evidence: { contribution: `cash_outcomes:${row.id}`, revenue: cost && revenueCents !== null ? `cash_outcomes:${row.id}+${cost.id}` : null },
    });
  }
  return deals.sort((a, b) => a.endedAt.localeCompare(b.endedAt) || a.opportunityId.localeCompare(b.opportunityId));
}

/** Which signal a closed failure reason measures. A reason not listed (or free text) names no cause. */
export const REASON_SIGNAL: Readonly<Partial<Record<OutcomeReason, Exclude<keyof OutcomeSignals, 'lateByDays'>>>> = {
  // The money or the delivery arrived after it was needed: a timing overrun, horizon stated or not.
  PAID_TOO_LATE: 'arrivedLate',
  // The opening stopped existing before the work finished: a condition the claim assumed no longer held.
  EXPIRED: 'assumptionBroke',
  // The operation could not serve it — not with the work it can do, nor the cash it can put in.
  DELIVERY_INFEASIBLE: 'capacityShortfall',
  CAPITAL_TOO_HIGH: 'capacityShortfall',
  // Nobody would buy: the step from opening to paying buyer was not in the claim's mechanism.
  NO_BUYER_FOUND: 'mechanismMissing',
  // The opportunity was not of the population the claim's figures were drawn from.
  NOT_ELIGIBLE: 'dataFromOtherPopulation',
};

/**
 * The measured signals one ended deal gives, read from its own `cash_outcomes`
 * rows. Pure. This is what lets every cause class have a production producer:
 * the cash journey (`cash/journey/learning.ts`) already writes why a deal ended,
 * whether a person failed or abandoned its fulfillment, whether an agreement
 * was released and whether money was refunded, and each of those is a
 * measurement of one part of the claim.
 *
 * - a closed failure reason (`cashOutcomeReasons.ts`) maps by `REASON_SIGNAL`;
 * - a fulfillment a person recorded as failed (`FAILURE_REASON:obligation-…`)
 *   or a refund (`REFUNDED` above zero) is execution that deviated from what
 *   the claim assumed would be delivered;
 * - an agreement released after it was made (`FAILURE_REASON:agreement-…`) is a
 *   condition the claim relied on that stopped holding.
 *
 * Free-text reasons name no cause, and neither does an unclassified mechanism
 * (`mechanism: null` says nobody classified the deal, not that a step was
 * missing): prose and blanks are not measurements.
 */
export function dealSignals(opportunityId: string, measured: readonly CashOutcome[], deal?: RealizedDeal): OutcomeSignals {
  const knownThrough = deal ? terminalKnowledgeCutoff(deal.terminalRow) : null;
  if (deal && !knownThrough) return {};
  const rows = measured.filter(row => row.opportunityId === opportunityId && (!deal ||
    (row.projectId === deal.projectId && (row.currency === deal.currency || (row.kind === 'FAILURE_REASON' && row.currency === null)) &&
      (row.id === deal.terminalRefundId || (forecastInstant(row.createdAt) !== null && forecastInstant(row.createdAt)! <= forecastInstant(knownThrough!)!)) &&
      (!isVersionedEconomicOutcome(row) || row.id === deal.terminalRefundId) &&
      (row.kind !== 'REFUNDED' || deal.terminalRefundId === row.id ||
        (!deal.terminalRefundId && row.requestKey.split(':').at(-1) === deal.terminalRow.requestKey.split(':').at(-1))))));
  const signals: OutcomeSignals = {};
  for (const row of rows) {
    if (row.kind === 'FAILURE_REASON') {
      const reason = asReason(row.valueText);
      const signal = reason ? REASON_SIGNAL[reason] : undefined;
      if (signal) signals[signal] = true;
      if (row.requestKey.includes(':FAILURE_REASON:obligation-')) signals.executionDeviated = true;
      if (row.requestKey.includes(':FAILURE_REASON:agreement-')) signals.assumptionBroke = true;
    }
    if (row.kind === 'REFUNDED' && (row.valueCents ?? 0) > 0) signals.executionDeviated = true;
  }
  return signals;
}

/** The interval a cash claim states, read from its own outcome text; null when it states none. */
export function claimedRange(p: Pick<PredictionRow, 'outcome'>): { low: number; high: number } | null {
  const m = /\(range (-?\d+(?:\.\d+)?)\.\.(-?\d+(?:\.\d+)?)\)/.exec(p.outcome);
  if (!m) return null;
  const low = Number(m[1]);
  const high = Number(m[2]);
  return Number.isFinite(low) && Number.isFinite(high) && high >= low ? { low, high } : null;
}

/**
 * Record the actual outcome of the cash forecast's claims from the deals that
 * ended: the production producer of the outcome ledger (LEARN-15-1).
 *
 * Each ended deal is one draw of the per-deal figure a cash claim's range was
 * drawn from (`impliedProbability`). It is judged against the version of that
 * claim that was current — and exposed — when the deal ended, never against
 * today's model: `occurred` is whether the realized figure landed inside the
 * range that version stated. Every deal that ended under a version is an
 * outcome of it — a forecast that stays unchanged across many deals is judged
 * on each of them, so calibration counts comparable opportunities rather than
 * revisions — while one measured row is recorded once (the ledger refuses the
 * same version and row twice), a deal resolves at most one version per claim,
 * and a deal that ended before any version was exposed predicts nothing. The measured
 * timing is the one signal recorded: a deal that ended past the version's
 * stated horizon is a timing overrun, and every other signal is read from
 * the deal's own `cash_outcomes` rows by `dealSignals`. Nothing is written for
 * a figure no row states.
 */
type CashDraw = {
  prediction: PredictionRow;
  tag: string;
  realized: number;
  occurred: boolean;
  signals: OutcomeSignals;
  endedAt: string;
  terminalIds: ReadonlySet<string>;
  figure: 'revenue' | 'contribution';
};

/** One exact source-bound reading serves both the ordinary producer and the learning reader. */
function cashDraws(
  projectId: string,
  measured: readonly CashOutcome[],
  ledger: Pick<Awaited<ReturnType<typeof readLedger>>, 'predictions' | 'exposures'>,
): CashDraw[] {
  const exposures = uniqueExposures(ledger.exposures);
  const scoped = measured.filter(row => row.projectId === projectId);
  const result: CashDraw[] = [];
  for (const deal of realizedDealsFrom(scoped)) {
    const terminalIds = new Set(scoped.filter(row => row.opportunityId === deal.opportunityId && row.kind === 'REALIZED_CONTRIBUTION').map(row => row.id));
    for (const figure of ['revenue', 'contribution'] as const) {
      const realized = figure === 'revenue' ? deal.revenueCents : deal.contributionCents;
      const evidence = figure === 'revenue' ? deal.evidence.revenue : deal.evidence.contribution;
      if (realized === null || evidence === null) continue;
      const knownThrough = terminalKnowledgeCutoff(deal.terminalRow);
      if (!knownThrough) continue;
      const cutoff = forecastInstant(knownThrough);
      const version = versionAt(ledger.predictions, `cash:${projectId}:${deal.currency}:${figure}`, knownThrough);
      if (!version) continue;
      const made = forecastInstant(version.madeAt);
      const exposed = exposures.get(version.id)?.exposedAt;
      const exposedClock = typeof exposed === 'string' ? forecastInstant(exposed) : null;
      // Exposure cannot support a forecast that did not yet exist. Certify the
      // whole ordered interval before admitting a new or historical draw.
      if (cutoff === null || made === null ||
          exposedClock === null || made > exposedClock || exposedClock > cutoff) continue;
      const range = claimedRange(version);
      if (!range) continue;
      const horizonEnd = version.horizonDays === null ? null : Date.parse(version.madeAt) + version.horizonDays * 86_400_000;
      const lateByDays = horizonEnd === null || !Number.isFinite(horizonEnd) ? 0 : Math.floor((Date.parse(knownThrough) - horizonEnd) / 86_400_000);
      const signals: OutcomeSignals = { ...dealSignals(deal.opportunityId, scoped, deal), ...(lateByDays > 0 ? { lateByDays } : {}) };
      result.push({ prediction: version, tag: `${evidence}#${figure}`, realized, occurred: realized >= range.low && realized <= range.high, signals, endedAt: deal.endedAt, terminalIds, figure });
    }
  }
  return result;
}

/** The one correction is keyed by the exact first-source draw, never a later revision. */
function correctedCashTag(draw: CashDraw): string {
  return `${draw.tag}#corrected`;
}

function matchesCashDraw(row: OutcomeRow, draw: CashDraw): boolean {
  const at = forecastInstant(row.observedAt);
  return row.predictionId === draw.prediction.id && at !== null && at === forecastInstant(draw.endedAt) &&
    row.realized === draw.realized && row.occurred === draw.occurred &&
    (Array.isArray(row.observedCauses) || row.observedCauses === undefined) &&
    JSON.stringify([...(row.observedCauses ?? [])].sort()) === JSON.stringify(observedCausesOf(draw.prediction, draw.signals).sort());
}

/** Index existing rows by the opening's terminal receipt and figure, preserving raw history. */
function cashHistory(outcomes: readonly OutcomeRow[]): Map<string, OutcomeRow[]> {
  const byTerminal = new Map<string, OutcomeRow[]>();
  for (const row of outcomes) {
    if (typeof row.evidence !== 'string') continue;
    const match = /^cash_outcomes:([^+#]+)(?:\+[^#]+)?#(revenue|contribution)(?:#corrected)?$/.exec(row.evidence);
    if (!match) continue;
    const key = JSON.stringify([match[1], match[2]]);
    const held = byTerminal.get(key) ?? [];
    held.push(row);
    byTerminal.set(key, held);
  }
  return byTerminal;
}

function cashDrawHistory(draw: CashDraw, history: ReturnType<typeof cashHistory>): OutcomeRow[] {
  return [...draw.terminalIds].flatMap(id => history.get(JSON.stringify([id, draw.figure])) ?? []);
}

/** Recover only an identified same-claim historical defect. Unknown/conflicting claimant or a
 * previously written correction stays held; the original outcome remains immutable.
 */
function recoverableCashHistory(draw: CashDraw, old: readonly OutcomeRow[], predictions: readonly PredictionRow[]): boolean {
  const predecessors = old.filter(row => !row.evidence?.endsWith('#corrected'));
  const known = unambiguousPredictions(predictions);
  return predecessors.length > 0 &&
    predecessors.every(row => known.has(row.predictionId) && known.get(row.predictionId)?.claimId === draw.prediction.claimId) &&
    !predecessors.some(row => row.evidence === draw.tag && matchesCashDraw(row, draw));
}

/** The append-only ledger is retained for audit/dedup. Recheck exact first reading, version/exposure,
 * number, time and measured cause before learning. One valid canonical draw per opening and figure;
 * prefer an original valid row over a reconstructive correction, independently of raw event order.
 */
export function admissibleCashLedger(
  ledger: Awaited<ReturnType<typeof readLedger>>,
  measured: readonly CashOutcome[],
  projectIds: readonly string[],
): Awaited<ReturnType<typeof readLedger>> {
  const history = cashHistory(ledger.outcomes);
  const admitted = new Set<OutcomeRow>();
  for (const projectId of new Set(projectIds)) {
    for (const draw of cashDraws(projectId, measured, ledger)) {
      const old = cashDrawHistory(draw, history);
      const original = old.find(row => row.evidence === draw.tag && matchesCashDraw(row, draw));
      if (original) { admitted.add(original); continue; }
      if (!recoverableCashHistory(draw, old, ledger.predictions)) continue;
      const corrections = old.filter(row => row.evidence?.endsWith('#corrected'));
      // An already attempted correction may not be replaced by a second canonical reading.
      // Identical duplicates are harmless; any competing tag or payload holds the draw.
      if (corrections.length && corrections.every(row => row.evidence === correctedCashTag(draw) && matchesCashDraw(row, draw))) admitted.add(corrections[0]!);
    }
  }
  return { ...ledger, outcomes: unambiguousOutcomes(ledger.outcomes.filter(row =>
    typeof row.evidence !== 'string' || !row.evidence.startsWith('cash_outcomes:') || admitted.delete(row))) };
}

/** Direct assessment uses the same admission; ordinary refresh supplies its existing measured read instead. */
export async function readLearningLedger(
  projectId: string | null = null,
  read: () => ReturnType<typeof readLedger> = () => readLedger(projectId),
): ReturnType<typeof readLedger> {
  const ledger = await read();
  const tagged = new Set(ledger.outcomes.filter(o => typeof o.evidence === 'string' && o.evidence.startsWith('cash_outcomes:')).map(o => o.predictionId));
  if (!tagged.size) return { ...ledger, outcomes: unambiguousOutcomes(ledger.outcomes) };
  const projects = projectId !== null ? [projectId] : [...new Set(ledger.predictions.filter(p => tagged.has(p.id)).map(p => projectOfClaim(p.claimId)).filter((id): id is string => id !== null))];
  // A failed source read contributes no admissible draw; do not substitute the old ledger figure.
  const measured = (await Promise.all(projects.map(id => outcomesFor({ projectId: id }).catch(() => [])))).flat();
  return admissibleCashLedger(ledger, measured, projects);
}

export async function recordCashOutcomes(
  projectId: string,
  measured: readonly CashOutcome[],
  deps: LedgerDeps = {},
): Promise<OutcomeRow[]> {
  const ledger = await defaultRead({ ...deps, projectId }, `cash:${projectId}:`)();
  const history = cashHistory(ledger.outcomes);
  const written: OutcomeRow[] = [];
  const held = async () => ({ predictions: ledger.predictions, exposures: ledger.exposures, outcomes: [...ledger.outcomes, ...written] });
  for (const draw of cashDraws(projectId, measured, ledger)) {
    const old = cashDrawHistory(draw, history);
    // A valid existing root always stands. A wrong historical reading is neither overwritten
    // nor counted a second time; append one source-bound correction only for a known claim.
    if (old.some(row => row.evidence === draw.tag && matchesCashDraw(row, draw))) continue;
    if (old.some(row => row.evidence?.endsWith('#corrected'))) continue;
    if (old.length && !recoverableCashHistory(draw, old, ledger.predictions)) continue;
    const tag = old.length ? correctedCashTag(draw) : draw.tag;
    const row = await recordOutcome(draw.prediction.id, draw.occurred, draw.signals, {
      ...deps, projectId, read: held, now: () => draw.endedAt, evidence: tag, realized: draw.realized,
    });
    written.push(row);
  }
  return written;
}

/** Run the cash forecast and record it: the cash forecast's output reaches the ledger through here. */
export async function forecastAndRecordCash(
  input: { projectId: string; currency: string },
  deps: LedgerDeps = {},
): Promise<{ forecast: CashForecast; predictions: PredictionRow[] }> {
  const forecast = await cashForecast(input);
  return { forecast, predictions: await recordCashForecast(input.projectId, forecast, { ...deps, projectId: input.projectId }) };
}

/* ------------------------------------------------------------------------- */
/* Failure and recovery (FALL-37-4)                                           */
/* ------------------------------------------------------------------------- */

/**
 * Every time a path fails: whether it was detected in time, what Brain tried,
 * whether recovery worked, what it cost or saved, and which general method
 * needs improving. Written through the same append-only writer as the forecast
 * ledgers (`recordBinEvent` → `bin_events`), never a table of its own, and read
 * back so a recurring failure class is a count the improvement loop can act on.
 */
export const RECOVERY_EVENT = 'FALLBACK_FAILURE_RECOVERY';

export interface FailureRecoveryRecord {
  /** Stable per occurrence, so recording it again writes nothing. */
  occurrence: string;
  dependency: string;
  /**
   * The path of the dependency that failed, when the dependency runs on one of
   * several (an acquisition path's `mechanism @ channel`). A failure belongs to
   * the path it happened on, not to whichever path is primary when it is read.
   * Absent on records that name no path.
   */
  path?: string | null;
  failureMode: string;
  /** The general class this failure belongs to, the unit a recurrence is counted in. */
  failureClass: string;
  /** Days from the failure to its detection, when known. */
  detectionDelayDays: number | null;
  /** Days from the failure until harm would land, when known. */
  timeToHarmDays: number | null;
  /** Derived: detected before harm landed. Null when either figure is unknown. */
  detectionTimely: boolean | null;
  /** What Brain tried, in order. */
  tried: string[];
  /** Whether recovery worked; null while unknown. */
  recovered: boolean | null;
  cashLostCents: number | null;
  cashPreservedCents: number | null;
  timeLostDays: number | null;
  /** What happened to reputation, in words; null when nothing was observed. */
  reputation: string | null;
  /** The general methods this failure says need improving. */
  methodsToImprove: string[];
  at: string;
}

export type FailureRecoveryInput = Omit<FailureRecoveryRecord, 'detectionTimely' | 'at'>;

/** Whether detection beat harm, from the two figures; unknown when either is. */
export function detectionWasTimely(detectionDelayDays: number | null, timeToHarmDays: number | null): boolean | null {
  if (detectionDelayDays === null || timeToHarmDays === null) return null;
  return detectionDelayDays < timeToHarmDays;
}

/** Read every failure-and-recovery record, optionally for one project, in write order (records written in the same millisecond may tie). */
export async function readFailureRecoveries(projectId: string | null = null): Promise<FailureRecoveryRecord[]> {
  const params: SqlParam[] = [RECOVERY_EVENT];
  let where = 'event_type = ?';
  if (projectId !== null) {
    where += ' AND project_id = ?';
    params.push(projectId);
  }
  const rows = await getDb().all<{ measures: string | null }>(`SELECT measures FROM bin_events WHERE ${where} ORDER BY at ASC, id ASC`, params);
  const seen = new Map<string, number>();
  const out: FailureRecoveryRecord[] = [];
  for (const r of rows) {
    let parsed: { recovery?: FailureRecoveryRecord };
    try {
      parsed = JSON.parse(r.measures ?? '{}') as typeof parsed;
    } catch {
      continue;
    }
    const rec = parsed.recovery;
    if (!rec || typeof rec.occurrence !== 'string') continue;
    // A later record of the same occurrence settles a recovery the first one left unknown; it replaces it in
    // place, so the record keeps its write order and both rows stay in the append-only history.
    const at = seen.get(rec.occurrence);
    if (at === undefined) {
      seen.set(rec.occurrence, out.length);
      out.push(rec);
    } else if (out[at]!.recovered === null && rec.recovered !== null) out[at] = rec;
  }
  return out;
}

/**
 * Record one failure and what became of it. The first record of an occurrence stands and a repeat writes
 * nothing — except that a recovery the record left unknown is settled by a later one that knows it (a path
 * fails before anyone can say whether recovery worked), appended beside it and never overwriting it.
 */
export async function recordFailureRecovery(
  input: FailureRecoveryInput,
  deps: Pick<LedgerDeps, 'record' | 'now' | 'caller' | 'projectId'> & { read?: () => Promise<FailureRecoveryRecord[]> } = {},
): Promise<{ record: FailureRecoveryRecord; written: boolean }> {
  const held = (await (deps.read ?? (() => readFailureRecoveries(deps.projectId ?? null)))()).find((r) => r.occurrence === input.occurrence);
  if (held && !(held.recovered === null && input.recovered !== null)) return { record: held, written: false };
  const record: FailureRecoveryRecord = {
    ...input,
    detectionTimely: detectionWasTimely(input.detectionDelayDays, input.timeToHarmDays),
    at: deps.now?.() ?? new Date().toISOString(),
  };
  await (deps.record ?? recordBinEvent)({
    eventType: RECOVERY_EVENT,
    projectId: deps.projectId ?? null,
    workloadClass: deps.caller ?? 'fallback-recovery',
    outcome: record.recovered === null ? 'UNKNOWN' : record.recovered ? 'RECOVERED' : 'NOT_RECOVERED',
    reason: `${record.dependency}: ${record.failureMode} (${record.failureClass})`.slice(0, 480),
    evidenceClass: 'MEASURED',
    measures: { recovery: record },
  });
  return { record, written: true };
}

export interface RecurringFailureClass {
  failureClass: string;
  occurrences: number;
  recovered: number;
  notRecovered: number;
  untimelyDetections: number;
  /** The methods its records most often name for improvement, most frequent first. */
  methodsToImprove: string[];
}

/** Failure classes seen at least `minimum` times: the candidates for a Factory improvement objective. Pure. */
export function recurringFailureClasses(records: readonly FailureRecoveryRecord[], minimum = 2): RecurringFailureClass[] {
  const byClass = new Map<string, FailureRecoveryRecord[]>();
  for (const r of records) byClass.set(r.failureClass, [...(byClass.get(r.failureClass) ?? []), r]);
  const out: RecurringFailureClass[] = [];
  for (const [failureClass, list] of byClass) {
    if (list.length < minimum) continue;
    const methods = new Map<string, number>();
    for (const r of list) for (const m of r.methodsToImprove) methods.set(m, (methods.get(m) ?? 0) + 1);
    out.push({
      failureClass,
      occurrences: list.length,
      recovered: list.filter((r) => r.recovered === true).length,
      notRecovered: list.filter((r) => r.recovered === false).length,
      untimelyDetections: list.filter((r) => r.detectionTimely === false).length,
      methodsToImprove: [...methods.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([m]) => m),
    });
  }
  return out.sort((a, b) => b.occurrences - a.occurrences || a.failureClass.localeCompare(b.failureClass));
}
