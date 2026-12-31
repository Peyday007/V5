/**
 * Money, as append-only rows.
 *
 * There is no balance column anywhere in Cash Mode. Every figure §5 asks for —
 * pipeline, customer payments, available funds, unpaid commitments and
 * reserves, deployable cash, completed contribution — is derived from these
 * entries by `services/cash/money.ts` and stored nowhere. A balance column
 * would be a second master for the same fact, and the one nobody reads is the
 * one that drifts: `bin_events` settled that argument for capacity and it is
 * the same argument here.
 *
 * **There is no update and no delete.** A correction is a new entry, which is
 * what "money events are append-only and reconciled with the provider's own
 * evidence" means in practice: a mistake stays visible beside the row that
 * fixes it, and a reconciliation against a bank statement has something to
 * reconcile against.
 */
import crypto from 'node:crypto';
import { getDb } from '../db/database.ts';
import type { SqlParam } from '../db/types.ts';
import { newId, nowIso } from './util.ts';
import type { CashInvoice, CashMoneyEntry, CashMoneyEntryRow, CashMoneyKind } from '../domain/types.ts';

export function ledgerNow(): string {
  return nowIso();
}

function mapEntry(row: CashMoneyEntryRow): CashMoneyEntry {
  return {
    id: row.id,
    projectId: row.project_id,
    opportunityId: row.opportunity_id,
    commitmentId: row.commitment_id,
    idempotencyKey: row.idempotency_key,
    payloadFingerprint: row.payload_fingerprint,
    kind: row.kind as CashMoneyKind,
    amountCents: row.amount_cents,
    currency: row.currency,
    verifiedReference: row.verified_reference,
    fundsAvailableAt: row.funds_available_at,
    occurredAt: row.occurred_at,
    note: row.note,
    recordedBy: row.recorded_by,
    createdAt: row.created_at,
  };
}

export interface MoneyWrite {
  projectId: string;
  opportunityId?: string | null;
  commitmentId?: string | null;
  kind: CashMoneyKind;
  amountCents: number;
  currency: string;
  verifiedReference?: string | null;
  fundsAvailableAt?: string | null;
  occurredAt?: string;
  note?: string | null;
  recordedBy: string;
  /**
   * What names this operation, scoped to the project by the index.
   *
   * Required of everything that reaches this, because without one a retry after
   * a lost response records the money twice — a retried $750 settlement
   * reported $1,500, which is §20's rule unapplied at the one table where the
   * consequence is money.
   */
  idempotencyKey: string;
}

export interface MoneyOutcome {
  ok: boolean;
  entry: CashMoneyEntry | null;
  /** Safe to show a person. */
  reason: string;
  /** True when this call collided with an equivalent one already written. */
  replayed: boolean;
}

/**
 * What identifies this operation, from its inputs alone.
 *
 * Outputs are deliberately absent — §20's rule that inputs identify an
 * operation and outputs do not — and so is the clock, because a fingerprint
 * over `occurredAt` would make every retry a different operation and the key
 * would protect nothing.
 */
export function moneyFingerprint(input: {
  kind: CashMoneyKind;
  amountCents: number;
  currency: string;
  opportunityId?: string | null;
  commitmentId?: string | null;
  verifiedReference?: string | null;
}): string {
  return crypto
    .createHash('sha256')
    .update(
      [
        input.kind,
        String(Math.max(0, Math.trunc(input.amountCents))),
        input.currency,
        input.opportunityId ?? '',
        input.commitmentId ?? '',
        input.verifiedReference ?? '',
      ].join('\u0000'),
      'utf8',
    )
    .digest('hex');
}

/** An occurrence is an instant, not a locale-dependent date or a guessed
 * midnight. Validate the local calendar components before applying the offset:
 * Date.parse alone normalizes impossible dates (e.g. February 30).
 * Legacy valid offset forms can be compared without changing their stored rows.
 */
export function canonicalMoneyOccurrence(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!m) return null;
  const wall = m[1] + '.' + (m[2] ?? '').padEnd(3, '0');
  const local = new Date(wall + 'Z');
  if (!Number.isFinite(local.getTime()) || local.toISOString() !== wall + 'Z') return null;
  const zone = m[3];
  if (zone !== 'Z' && (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(4)) > 59)) return null;
  const instant = new Date(wall + zone);
  if (!Number.isFinite(instant.getTime())) return null;
  const canonical = instant.toISOString();
  // The ledger compares the fixed-width UTC representation lexically.
  return canonical.length === 24 ? canonical : null;
}

/**
 * An invoice may name only a whole, currently admitted payment from its
 * exact deal and currency. A durable provider receipt can exist before its
 * clocks are resolved; keep the row for reconciliation without advancing the
 * invoice or deriving authority from its mutable PAID marker.
 */
export function invoicePaymentAdmitted(
  entry: CashMoneyEntry | null | undefined,
  invoice: CashInvoice,
  asOf: string,
): boolean {
  if (!entry || entry.kind !== 'CUSTOMER_PAYMENT' ||
      entry.projectId !== invoice.projectId || entry.opportunityId !== invoice.opportunityId ||
      entry.currency !== invoice.currency || entry.amountCents !== invoice.amountCents ||
      !Number.isSafeInteger(entry.amountCents) || entry.amountCents <= 0) return false;
  const boundary = canonicalMoneyOccurrence(asOf);
  const occurred = canonicalMoneyOccurrence(entry.occurredAt);
  const known = canonicalMoneyOccurrence(entry.createdAt);
  return boundary !== null && occurred !== null && known !== null &&
    occurred <= boundary && known <= boundary;
}

/**
 * Write one money event, exactly once per key.
 *
 * `ON CONFLICT DO NOTHING` on `(project_id, idempotency_key)`, then read back:
 * a repeat of the same operation replays the row it collided with, and a key
 * that comes back carrying a **different payload** is refused rather than
 * silently replayed as the first one. Ignoring that difference would let a key
 * become a way to overwrite an amount; replaying it as the original would tell
 * a caller their $900 was recorded when $750 was.
 */
export async function recordMoney(input: MoneyWrite): Promise<MoneyOutcome> {
  const id = newId('cme');
  const at = ledgerNow();
  const explicitOccurrence = input.occurredAt !== undefined;
  const occurrence = explicitOccurrence ? canonicalMoneyOccurrence(input.occurredAt) : at;
  if (occurrence === null) {
    return { ok: false, entry: null, replayed: false,
      reason: 'The occurrence needs an unambiguous ISO timestamp with a valid calendar date and explicit UTC offset; no money entry was written.' };
  }
  const fingerprint = moneyFingerprint(input);

  /*
   * One provider payment reference is one customer payment, whatever key it
   * arrives under. The idempotency key alone cannot say so: Brain's own
   * take-payment keys a receipt by the piece it was taken for, and a person
   * recording the same receipt by hand, or against another piece, would
   * otherwise be a second payment of money that arrived once — earned twice
   * and, once it settles, counted as usable twice.
   *
   * A read, not a constraint, because every writer of this table already
   * holds the project's cash lock (`serializeCash`) for the currency it
   * writes, and a sprint keeps one currency: two payments cannot interleave
   * between this read and the insert below. The same key is let through to
   * the insert so a retry still replays rather than being refused.
   */
  const reference = input.verifiedReference?.trim() ?? '';
  if ((input.kind === 'CUSTOMER_PAYMENT' || input.kind === 'SETTLEMENT') && reference) {
    const taken = await getDb().all<{ id: string }>(
      `SELECT id FROM cash_money_entries
        WHERE project_id = ? AND kind = ?
          AND TRIM(verified_reference) = ? AND idempotency_key <> ?
        LIMIT 1`,
      [input.projectId, input.kind, reference, input.idempotencyKey],
    );
    if (taken.length > 0) {
      return {
        ok: false,
        entry: null,
        reason:
          `A ${input.kind === 'SETTLEMENT' ? 'settlement' : 'customer payment'} with that provider reference is already on the ledger. ` +
          'One provider receipt is one entry of this kind; a different receipt carries a different reference.',
        replayed: false,
      };
    }
  }

  await getDb().run(
    `INSERT INTO cash_money_entries
       (id, project_id, opportunity_id, commitment_id, idempotency_key, payload_fingerprint,
        kind, amount_cents, currency,
        verified_reference, funds_available_at, occurred_at, note, recorded_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (project_id, idempotency_key) DO NOTHING`,
    [
      id,
      input.projectId,
      input.opportunityId ?? null,
      input.commitmentId ?? null,
      input.idempotencyKey,
      fingerprint,
      input.kind,
      Math.max(0, Math.trunc(input.amountCents)),
      input.currency,
      input.verifiedReference ?? null,
      input.fundsAvailableAt ?? null,
      occurrence,
      input.note ?? null,
      input.recordedBy,
      at,
    ],
  );

  const existing = (
    await getDb().all<CashMoneyEntryRow>(
      'SELECT * FROM cash_money_entries WHERE project_id = ? AND idempotency_key = ?',
      [input.projectId, input.idempotencyKey],
    )
  )[0];
  if (!existing) {
    return { ok: false, entry: null, reason: 'the money entry could not be written', replayed: false };
  }
  if (existing.id === id) {
    return { ok: true, entry: mapEntry(existing), reason: 'recorded', replayed: false };
  }
  if (existing.payload_fingerprint !== fingerprint) {
    return {
      ok: false,
      entry: null,
      reason:
        'that key has already recorded a different entry in this account. A key names one ' +
        'operation; reusing it for another is a new operation and needs its own key.',
      replayed: false,
    };
  }
  // The generated default clock is deliberately not operation identity.
  // But a newly stated explicit occurrence cannot silently change the date
  // of an already recorded payment, refund or liability. Compare instants
  // even on legacy valid offset rows; never rewrite them.
  if (explicitOccurrence && canonicalMoneyOccurrence(existing.occurred_at) !== occurrence) {
    return { ok: false, entry: null, replayed: false,
      reason: 'That key already recorded money with a different or unresolved occurrence; reconcile the original append-only entry instead of changing its date.' };
  }
  return { ok: true, entry: mapEntry(existing), reason: 'already recorded', replayed: true };
}

/**
 * The customer payment carrying one provider reference, whatever key wrote it.
 * `recordMoney` keeps there from being more than one.
 */
export async function customerPaymentByReference(
  projectId: string,
  reference: string,
): Promise<CashMoneyEntry | null> {
  const rows = await getDb().all<CashMoneyEntryRow>(
    `SELECT * FROM cash_money_entries
      WHERE project_id = ? AND kind = 'CUSTOMER_PAYMENT' AND TRIM(verified_reference) = ?
      ORDER BY created_at, id
      LIMIT 1`,
    [projectId, reference.trim()],
  );
  return rows[0] ? mapEntry(rows[0]) : null;
}

/** The entry one idempotency key wrote, or none — read without writing. */
export async function moneyEntryByKey(
  projectId: string,
  idempotencyKey: string,
): Promise<CashMoneyEntry | null> {
  const rows = await getDb().all<CashMoneyEntryRow>(
    'SELECT * FROM cash_money_entries WHERE project_id = ? AND idempotency_key = ?',
    [projectId, idempotencyKey],
  );
  return rows[0] ? mapEntry(rows[0]) : null;
}

export async function getMoneyEntry(id: string): Promise<CashMoneyEntry | null> {
  const rows = await getDb().all<CashMoneyEntryRow>(
    'SELECT * FROM cash_money_entries WHERE id = ?',
    [id],
  );
  return rows[0] ? mapEntry(rows[0]) : null;
}

export async function listMoneyEntries(input: {
  projectId: string;
  opportunityId?: string;
  currency?: string;
  limit?: number;
}): Promise<CashMoneyEntry[]> {
  const where = ['project_id = ?'];
  const params: SqlParam[] = [input.projectId];
  if (input.opportunityId) {
    where.push('opportunity_id = ?');
    params.push(input.opportunityId);
  }
  if (input.currency) {
    where.push('currency = ?');
    params.push(input.currency);
  }
  params.push(Math.max(1, Math.min(2000, input.limit ?? 500)));
  const rows = await getDb().all<CashMoneyEntryRow>(
    `SELECT * FROM cash_money_entries
      WHERE ${where.join(' AND ')}
      ORDER BY occurred_at DESC, id DESC
      LIMIT ?`,
    params,
  );
  return rows.map(mapEntry);
}

/**
 * The material financial ledger basis for a checked plan. This is a scoped
 * append version, not an estimate of market demand or a balance. Counts
 * matter as well as sums: even a correction that restores a prior net
 * balance is new evidence. A late entry changes the basis just as a new
 * entry does; idempotent replay of an existing row does not.
 *
 * All financial entries in the project's own currency share the capital
 * and collection constraint. Pipeline entries are not money (weighed
 * agreements already have their own plan dependency). One grouped,
 * untruncated query avoids copying the entire ledger or its references.
 */
export async function cashPlanningBasis(input: { projectId: string; currency: string }): Promise<string> {
  const rows = await getDb().all<{ kind: string; entry_count: number | string; total_cents: number | string }>(
    `SELECT kind, COUNT(*) AS entry_count, COALESCE(SUM(amount_cents), 0) AS total_cents
       FROM cash_money_entries
      WHERE project_id = ? AND currency = ?
        AND kind NOT IN ('PIPELINE_AGREED', 'PIPELINE_RELEASED')
      GROUP BY kind
      ORDER BY kind ASC`,
    [input.projectId, input.currency],
  );
  return crypto.createHash('sha256').update(JSON.stringify([
    'cash-planning-basis-v1', input.projectId, input.currency,
    rows.map((row) => [row.kind, String(row.entry_count), String(row.total_cents)]),
  ])).digest('hex');
}

/**
 * The newest entries of each of several opportunities, in one statement per
 * few hundred ids rather than one per opportunity (production 2026-11-11: the
 * money route read added a statement per opening to the goal plan, 159 for 40
 * openings against a budget of 120, and #758 was reverted for it). Each
 * opportunity keeps at most `perOpportunityLimit` rows, newest first, exactly
 * as `listMoneyEntries` returns them for one.
 */
export async function listMoneyEntriesByOpportunity(input: {
  projectId: string;
  currency: string;
  opportunityIds: readonly string[];
  perOpportunityLimit: number;
}): Promise<Map<string, CashMoneyEntry[]>> {
  const out = new Map<string, CashMoneyEntry[]>();
  const ids = [...new Set(input.opportunityIds)];
  const limit = Math.max(1, Math.min(2000, Math.floor(input.perOpportunityLimit)));
  const CHUNK = 400;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const slice = ids.slice(i, i + CHUNK);
    const rows = await getDb().all<CashMoneyEntryRow>(
      `SELECT * FROM (
         SELECT e.*, ROW_NUMBER() OVER (PARTITION BY e.opportunity_id ORDER BY e.occurred_at DESC, e.id DESC) AS row_rank
           FROM cash_money_entries e
          WHERE e.project_id = ? AND e.currency = ? AND e.opportunity_id IN (${slice.map(() => '?').join(', ')})
       ) ranked
       WHERE ranked.row_rank <= ?
       ORDER BY ranked.opportunity_id, ranked.occurred_at DESC, ranked.id DESC`,
      [input.projectId, input.currency, ...slice, limit],
    );
    for (const row of rows) {
      const entry = mapEntry(row);
      const list = out.get(entry.opportunityId ?? '') ?? [];
      list.push(entry);
      out.set(entry.opportunityId ?? '', list);
    }
  }
  return out;
}

/**
 * Every currency this project's ledger actually holds.
 *
 * The position filters by the sprint's currency, which is right — adding a
 * dollar to a euro produces a figure whose label makes it look checked. What
 * the filter cannot do is *say* that it excluded something, and a sprint whose
 * stored currency was wrong (see `activateCashMode`, which dropped the column
 * for a while) has a ledger the reader would simply not be shown.
 *
 * So the reading exists beside the filter. One currency is the ordinary case
 * and says nothing; more than one is a fact somebody has to resolve, and Brain
 * names it rather than converting at a rate nobody chose.
 */
export async function currenciesInLedger(projectId: string): Promise<string[]> {
  const rows = await getDb().all<{ currency: string }>(
    `SELECT DISTINCT currency FROM cash_money_entries
      WHERE project_id = ?
      ORDER BY currency`,
    [projectId],
  );
  return rows.map((row) => row.currency);
}

/** Common append-only ledger snapshot rule. Normalize historical offsets;
 * an unresolved known instant holds rather than appearing as zero money.
 * Future-known rows cannot inform a past decision, even if they describe an
 * earlier occurrence. Positive and adverse rows use the same knowledge rule. */
function knownMoneyOccurrence(row: { created_at: string; occurred_at: string }, asOf: string): string | null {
  const knownAt = canonicalMoneyOccurrence(row.created_at);
  if (knownAt === null) throw new Error('A ledger recording timestamp is unresolved; reconcile it before using this goal reading.');
  if (knownAt > asOf) return null;
  const occurred = canonicalMoneyOccurrence(row.occurred_at);
  if (occurred === null) throw new Error('A known ledger occurrence timestamp is unresolved; reconcile it before using this goal reading.');
  return occurred;
}

function addKnownMoneyCents(total: number, rawAmount: unknown): number {
  const amount = typeof rawAmount === 'number' ? rawAmount
    : typeof rawAmount === 'string' && /^\d+$/.test(rawAmount) ? Number(rawAmount) : NaN;
  const sum = total + amount;
  if (!Number.isSafeInteger(amount) || amount < 0 || !Number.isSafeInteger(sum)) {
    throw new Error('A known ledger amount is invalid or exceeds safe integer cents; reconcile it before using this goal reading.');
  }
  return sum;
}

/**
 * The totals per kind, summed in the database.
 *
 * Ordinary totals use one grouped query. Decision-as-of reads instead page
 * the exact scope to validate legacy timestamp instants and safe cents;
 * malformed known rows hold rather than silently disappearing through a
 * lexical date filter. This costs additional work proportional to the
 * scoped history until legacy timestamps can be reconciled.
 */
export async function totalsByKind(input: {
  projectId: string;
  opportunityId?: string | null;
  /**
   * The sprint's own currency.
   *
   * Filtered in the query rather than trusted to every writer refusing a
   * mismatch, because the figure this feeds carries a single currency label:
   * without it a USD and a EUR entry are added as if interchangeable, and the
   * label makes the result look checked.
   */
  currency?: string;
  /** Count only entries that occurred at or after this instant (a goal's start). */
  since?: string;
  /** Inclusive decision snapshot: both occurrence and recording must already
   * have happened. An imported late receipt cannot backfill what Brain knew
   * at an earlier decision. Uses the ledger's ISO UTC timestamp convention. */
  asOf?: string;
  /** Inclusive occurrence cutoff for a historical objective window, separately from receipt knowledge. */
  occurredThrough?: string;
  /** Optional receipt-scope coverage for a durable window reconciliation.
   * Count all visited append-only rows; a future-known row makes it unsafe
   * to reuse this result at a later clock even if that count stays unchanged. */
  onAsOfScope?: (scope: { rowCount: number; allKnown: boolean }) => void;
  /** Count receipts now admitted by both clocks in the exact project/currency
   * scope, independent of this reading's historical objective window. Used by
   * the ordinary goal tick to detect an existing receipt becoming known or
   * occurring with no append. No extra query or public financial projection. */
  onAdmittedClockCount?: (count: number) => void;
  /** Reuse the exact admitted decision snapshot for per-opening projections. */
  onAdmittedMoney?: (entry: { opportunityId: string | null; kind: CashMoneyKind; amountCents: number }) => void;
}): Promise<Record<CashMoneyKind, number>> {
  const where = ['project_id = ?'];
  const params: SqlParam[] = [input.projectId];
  if (input.opportunityId === null) {
    where.push('opportunity_id IS NULL');
  } else if (input.opportunityId !== undefined) {
    where.push('opportunity_id = ?');
    params.push(input.opportunityId);
  }
  if (input.currency) {
    where.push('currency = ?');
    params.push(input.currency);
  }
  if (input.occurredThrough !== undefined && input.asOf === undefined) {
    throw new Error('An occurrence cutoff requires a valid knowledge timestamp boundary.');
  }
  if (input.asOf !== undefined) {
    const asOf = canonicalMoneyOccurrence(input.asOf);
    const since = input.since === undefined ? null : canonicalMoneyOccurrence(input.since);
    const through = input.occurredThrough === undefined ? asOf : canonicalMoneyOccurrence(input.occurredThrough);
    if (asOf === null || through === null || through > asOf || input.since !== undefined && since === null) {
      throw new Error('The goal money snapshot has an invalid occurrence timestamp boundary.');
    }
    // Historic append-only rows predate the canonical writer guard. A
    // lexical SQL date filter could silently omit an offset-format refund
    // or an invalid liability. Page the exact project/currency scope and
    // normalize actual instants without silently changing original data.
    // Unknown recording/occurrence for a known row holds the reading.
    const out = {} as Record<CashMoneyKind, number>;
    const pageSize = 500;
    let after: string | null = null;
    let rowCount = 0;
    let admittedClockCount = 0;
    let allKnown = true;
    for (;;) {
      const page: { id: string; opportunity_id: string | null; kind: string; amount_cents: number; occurred_at: string; created_at: string }[] =
        await getDb().all<{ id: string; opportunity_id: string | null; kind: string; amount_cents: number; occurred_at: string; created_at: string }>(
          `SELECT id, opportunity_id, kind, amount_cents, occurred_at, created_at
             FROM cash_money_entries
            WHERE ${where.join(' AND ')}${after === null ? '' : ' AND id > ?'}
            ORDER BY id ASC LIMIT ${pageSize}`,
          after === null ? params : [...params, after],
        );
      for (const row of page) {
        rowCount += 1;
        const occurred = knownMoneyOccurrence(row, asOf);
        if (occurred === null) { allKnown = false; continue; }
        if (occurred <= asOf) admittedClockCount += 1;
        if (occurred > through || since !== null && occurred < since) continue;
        const kind = row.kind as CashMoneyKind;
        out[kind] = addKnownMoneyCents(out[kind] ?? 0, row.amount_cents);
        input.onAdmittedMoney?.({ opportunityId: row.opportunity_id, kind, amountCents: Number(row.amount_cents) });
      }
      if (page.length < pageSize) {
        input.onAsOfScope?.({ rowCount, allKnown });
        input.onAdmittedClockCount?.(admittedClockCount);
        return out;
      }
      const next = page[page.length - 1].id;
      if (next === after) throw new Error('The goal money snapshot could not advance its ledger page.');
      after = next;
    }
  }
  if (input.since) {
    where.push('occurred_at >= ?');
    params.push(input.since);
  }
  const rows = await getDb().all<{ kind: string; total: number }>(
    `SELECT kind, COALESCE(SUM(amount_cents), 0) AS total
       FROM cash_money_entries
      WHERE ${where.join(' AND ')}
      GROUP BY kind
      ORDER BY kind ASC`,
    params,
  );
  const out = {} as Record<CashMoneyKind, number>;
  for (const row of rows) out[row.kind as CashMoneyKind] = Number(row.total ?? 0);
  return out;
}

/** Per-opening totals over the same admitted scope and knowledge instant as the goal.
 * One paged project/currency scan, never a query per opening. */
export async function openingTotalsByKind(input: {
  projectId: string; currency: string; since: string; asOf: string;
}): Promise<{ opportunityId: string; kind: string; cents: number }[]> {
  const openings = new Map<string, Map<string, number>>();
  await totalsByKind({
    ...input,
    onAdmittedMoney: ({ opportunityId, kind, amountCents }) => {
      if (opportunityId === null) return;
      const totals = openings.get(opportunityId) ?? new Map<string, number>();
      totals.set(kind, addKnownMoneyCents(totals.get(kind) ?? 0, amountCents));
      openings.set(opportunityId, totals);
    },
  });
  return [...openings].sort(([a], [b]) => a.localeCompare(b)).flatMap(([opportunityId, totals]) =>
    [...totals].sort(([a], [b]) => a.localeCompare(b)).map(([kind, cents]) => ({ opportunityId, kind, cents })));
}

/** Material goal money by exact opening, project and currency, with separate
 * cumulative cost and proof windows. All three readings share the same
 * decision-as-of as readTarget. The all-time bucket holds existing liabilities
 * even before this goal started, but a future release cannot remove them.
 * Page only the selected scope and material kinds, not the project's entire
 * ledger. Canonicalize legacy instants rather than lexical date filtering. */
export async function scopedGoalMoneyTotals(input: {
  projectId: string; currency: string; opportunityIds: readonly string[]; goalSince: string; proofSince: string; asOf: string;
}): Promise<Map<string, { all: Partial<Record<CashMoneyKind, number>>; goal: Partial<Record<CashMoneyKind, number>>; proof: Partial<Record<CashMoneyKind, number>> }>> {
  const asOf = canonicalMoneyOccurrence(input.asOf);
  const goalSince = canonicalMoneyOccurrence(input.goalSince);
  const proofSince = canonicalMoneyOccurrence(input.proofSince);
  if (asOf === null || goalSince === null || proofSince === null) {
    throw new Error('The scoped goal money snapshot has an invalid timestamp boundary.');
  }
  const ids = [...new Set(input.opportunityIds)];
  const out = new Map(ids.map(id => [id, { all: {}, goal: {}, proof: {} }] as const)) as Map<string, { all: Partial<Record<CashMoneyKind, number>>; goal: Partial<Record<CashMoneyKind, number>>; proof: Partial<Record<CashMoneyKind, number>> }>;
  const pageSize = 500;
  for (let i = 0; i < ids.length; i += 300) {
    const slice = ids.slice(i, i + 300);
    let after: string | null = null;
    for (;;) {
      const page: { id: string; opportunity_id: string; kind: CashMoneyKind; amount_cents: number | string; occurred_at: string; created_at: string }[] =
        await getDb().all<{ id: string; opportunity_id: string; kind: CashMoneyKind; amount_cents: number | string; occurred_at: string; created_at: string }>(
          `SELECT id, opportunity_id, kind, amount_cents, occurred_at, created_at
             FROM cash_money_entries
            WHERE project_id = ? AND currency = ? AND opportunity_id IN (${slice.map(() => '?').join(', ')})
              AND kind IN ('COST','CUSTOMER_PAYMENT','REFUND','UNPAID_COMMITMENT','COMMITMENT_PAID','COMMITMENT_RELEASED')
              ${after === null ? '' : 'AND id > ?'}
            ORDER BY id ASC LIMIT ${pageSize}`,
          [input.projectId, input.currency, ...slice, ...(after === null ? [] : [after])],
        );
      for (const row of page) {
        const occurred = knownMoneyOccurrence(row, asOf);
        if (occurred === null || occurred > asOf) continue;
        const entry = out.get(row.opportunity_id)!;
        const kind = row.kind;
        entry.all[kind] = addKnownMoneyCents(entry.all[kind] ?? 0, row.amount_cents);
        if (occurred >= goalSince) entry.goal[kind] = addKnownMoneyCents(entry.goal[kind] ?? 0, row.amount_cents);
        if (occurred >= proofSince) entry.proof[kind] = addKnownMoneyCents(entry.proof[kind] ?? 0, row.amount_cents);
      }
      if (page.length < pageSize) break;
      const next = page[page.length - 1].id;
      if (next === after) throw new Error('The scoped goal money snapshot could not advance its ledger page.');
      after = next;
    }
  }
  return out;
}

/**
 * Payments a person recorded on a piece that no invoice names. Brain's own
 * entries are excluded: those are provider facts, each tied to what produced it.
 */
export async function unattributedPersonPayments(
  opportunityId: string,
  currency: string,
): Promise<{ id: string; amountCents: number; reference: string | null }[]> {
  const rows = await getDb().all<{ id: string; amount_cents: number; verified_reference: string | null }>(
    `SELECT e.id, e.amount_cents, e.verified_reference FROM cash_money_entries e
       WHERE e.opportunity_id = ? AND e.kind = 'CUSTOMER_PAYMENT' AND e.currency = ? AND e.recorded_by <> 'BRAIN'
         AND NOT EXISTS (SELECT 1 FROM cash_invoices i WHERE i.payment_entry_id = e.id)
       ORDER BY e.id`,
    [opportunityId, currency],
  );
  return rows.map((one) => ({ id: one.id, amountCents: Number(one.amount_cents), reference: one.verified_reference }));
}

/**
 * Payments the provider read on an invoice that another payment had already
 * paid — the buyer paying twice (`invoicing.ts`). They are money against that
 * invoice, owed back rather than credit for other agreements, so they never
 * count as paid outside every invoice.
 */
export async function invoiceOverpaymentCents(opportunityId: string, currency: string): Promise<number> {
  const row = await getDb().get<{ n: number | null }>(
    `SELECT SUM(e.amount_cents) AS n FROM cash_money_entries e
       JOIN cash_invoices i ON e.idempotency_key = 'invoice-payment:' || i.id
      WHERE e.opportunity_id = ? AND e.kind = 'CUSTOMER_PAYMENT' AND e.currency = ?
        AND i.payment_entry_id IS NOT NULL AND i.payment_entry_id <> e.id`,
    [opportunityId, currency],
  );
  return Number(row?.n ?? 0);
}

/**
 * The openings a buyer has actually paid on: a customer payment entry, net of
 * refunds, in any currency. An outcome, not a figure — whether the design was
 * shown working is the question, and a refunded payment did not show it.
 */
export async function paidOpportunityIds(projectId: string): Promise<Set<string>> {
  const rows = await getDb().all<{ opportunity_id: string }>(
    `SELECT opportunity_id FROM cash_money_entries
      WHERE project_id = ? AND opportunity_id IS NOT NULL AND kind IN ('CUSTOMER_PAYMENT', 'REFUND')
      GROUP BY opportunity_id
     HAVING SUM(CASE WHEN kind = 'CUSTOMER_PAYMENT' THEN amount_cents ELSE -amount_cents END) > 0`,
    [projectId],
  );
  return new Set(rows.map((one) => one.opportunity_id));
}

/**
 * Fresh refund admission, not realized cash: only currently admitted payments
 * can fund a new refund, but every existing refund row conservatively reserves
 * its amount, including a disputed/future-dated receipt. Excluding such a row
 * from economic totals must never create permission to refund the same money.
 * Call under the existing cash lock for fresh decisions.
 */
export async function refundAdmissionTotals(input: {
  projectId: string;
  opportunityId: string | null;
  currency: string;
  asOf: string;
}): Promise<Partial<Record<CashMoneyKind, number>>> {
  const { asOf, ...scope } = input;
  const admitted = await totalsByKind({ ...scope, asOf });
  const recorded = await totalsByKind(scope);
  return {
    CUSTOMER_PAYMENT: addKnownMoneyCents(0, admitted.CUSTOMER_PAYMENT ?? 0),
    REFUND: addKnownMoneyCents(0, recorded.REFUND ?? 0),
  };
}

/**
 * Fresh settlement room, not a second source of realized cash. Exact opening
 * (including unallocated NULL), project and currency; only traceable positive
 * payments known now and occurring no later than the settlement can fund it.
 * All existing settlement/refund rows reserve room even if their clocks are
 * disputed. Call under serializeCash.
 */
export async function settlementAdmissionRoom(input: {
  projectId: string;
  opportunityId: string | null;
  currency: string;
  asOf: string;
  occursAt: string;
}): Promise<number> {
  const asOf = canonicalMoneyOccurrence(input.asOf);
  const occursAt = canonicalMoneyOccurrence(input.occursAt);
  if (asOf === null || occursAt === null || occursAt > asOf) throw new Error('The settlement is not currently available.');
  const rows = await getDb().all<{ kind: CashMoneyKind; amount_cents: number; verified_reference: string | null; occurred_at: string; created_at: string }>(
    `SELECT kind, amount_cents, verified_reference, occurred_at, created_at FROM cash_money_entries
      WHERE project_id = ? AND currency = ? AND ${input.opportunityId === null ? 'opportunity_id IS NULL' : 'opportunity_id = ?'}
        AND kind IN ('CUSTOMER_PAYMENT','SETTLEMENT','REFUND')`,
    input.opportunityId === null ? [input.projectId, input.currency] : [input.projectId, input.currency, input.opportunityId],
  );
  let paid = 0, reserved = 0;
  const refs = new Set<string>();
  for (const row of rows) {
    if (row.kind !== 'CUSTOMER_PAYMENT') {
      reserved = addKnownMoneyCents(reserved, row.amount_cents);
      continue;
    }
    const occurred = knownMoneyOccurrence(row, asOf);
    if (occurred === null || occurred > occursAt) continue;
    const ref = row.verified_reference?.trim();
    if (!ref || refs.has(ref)) throw new Error('A payment reference is missing or duplicated; reconcile before settlement.');
    refs.add(ref);
    paid = addKnownMoneyCents(paid, row.amount_cents);
  }
  return paid - reserved;
}

/**
 * Fresh commitment release admission, not the historical liability reading.
 * Only admitted commitments can fund a reduction; all already recorded
 * payments/releases reserve their amount even if their clocks are unresolved.
 * A null opening is an exact unassigned scope, never a whole-project sum.
 * Read under the existing cash lock; replay bypasses this fresh cap.
 */
export async function commitmentReleaseRoom(input: {
  projectId: string;
  opportunityId: string | null;
  currency: string;
  asOf: string;
  /** Exact server-owned obligation key prefix; never SQL LIKE wildcards. */
  keyPrefix?: string;
}): Promise<number> {
  const asOf = canonicalMoneyOccurrence(input.asOf);
  if (asOf === null) throw new Error('The commitment snapshot has an invalid timestamp boundary.');
  const where = input.opportunityId === null ? 'opportunity_id IS NULL' : 'opportunity_id = ?';
  const params: SqlParam[] = [input.projectId, input.currency];
  if (input.opportunityId !== null) params.push(input.opportunityId);
  if (input.keyPrefix !== undefined) params.push(input.keyPrefix.length, input.keyPrefix);
  const rows = await getDb().all<{ kind: string; amount_cents: number; occurred_at: string; created_at: string }>(
    `SELECT kind, amount_cents, occurred_at, created_at
       FROM cash_money_entries
      WHERE project_id = ? AND currency = ? AND ${where}
        AND kind IN ('UNPAID_COMMITMENT', 'COMMITMENT_PAID', 'COMMITMENT_RELEASED')
        ${input.keyPrefix === undefined ? '' : 'AND SUBSTR(idempotency_key, 1, ?) = ?'}`,
    params,
  );
  let committed = 0;
  let reserved = 0;
  for (const row of rows) {
    if (row.kind === 'UNPAID_COMMITMENT') {
      const occurred = knownMoneyOccurrence(row, asOf);
      if (occurred === null || occurred > asOf) continue;
      committed = addKnownMoneyCents(committed, row.amount_cents);
    } else {
      // Even if not yet admitted economically, a recorded liability closure
      // can already consume this room. Never reuse it for a new release.
      reserved = addKnownMoneyCents(reserved, row.amount_cents);
    }
  }
  return Math.max(0, committed - reserved);
}

/** Every entry of these kinds on one piece in one currency, unlimited, oldest first. */
export async function entriesOfKinds(input: {
  projectId: string;
  opportunityId: string;
  currency: string;
  kinds: readonly CashMoneyKind[];
  /** Optional receipt-knowledge and occurrence boundary, matching totalsByKind. */
  asOf?: string;
  /** Existing rows outside this boundary can still reserve an external action. */
  onExcludedReceipt?: () => void;
}): Promise<CashMoneyEntry[]> {
  const asOf = input.asOf === undefined ? undefined : canonicalMoneyOccurrence(input.asOf);
  if (asOf === null) throw new Error('The money snapshot has an invalid occurrence timestamp boundary.');
  if (input.kinds.length === 0) return [];
  const rows = await getDb().all<CashMoneyEntryRow>(
    `SELECT * FROM cash_money_entries
      WHERE project_id = ? AND opportunity_id = ? AND currency = ?
        AND kind IN (${input.kinds.map(() => '?').join(', ')})
      ORDER BY occurred_at, id`,
    [input.projectId, input.opportunityId, input.currency, ...input.kinds],
  );
  if (asOf === undefined) return rows.map(mapEntry);
  const known: CashMoneyEntry[] = [];
  for (const row of rows) {
    const occurred = knownMoneyOccurrence(row, asOf);
    if (occurred === null || occurred > asOf) { input.onExcludedReceipt?.(); continue; }
    known.push({ ...mapEntry(row), amountCents: addKnownMoneyCents(0, row.amount_cents) });
  }
  return known;
}
