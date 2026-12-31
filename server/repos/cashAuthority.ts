/**
 * The commercial grant, and the ceiling it bounds.
 *
 * This is the module that decides whether Brain may commit somebody's money,
 * so every design choice in it is defensive — and two of them are deliberately
 * *different* from the research authority beside it.
 *
 * **The ceilings here are real.** §24 removed `russell_goals`' lifetime quotas
 * because nothing they rationed was scarce: the subscription behind a research
 * mission is already paid for, so a count of missions measured a starting point
 * and then became a permanent wall. Cash is the opposite fact. A dollar
 * committed to one opportunity cannot fund another, so `max_committed_cents`
 * stops things, and stopping is what it is for.
 *
 * **A commitment is never released by time.** There is no TTL on a hold and no
 * sweeper that frees one. §20's rule is that a timeout is not evidence, and it
 * is at its sharpest here: a hold that lapsed on a clock would hand back
 * spending room for money that may already have left the account. A commitment
 * is settled when the spend happened, or released by a person who knows it did
 * not. Both are recorded.
 *
 * **Nothing here creates a grant on Brain's behalf.** `createAuthority` takes
 * the person who authorized it and stores them, and no code path lets Brain, a
 * worker or a migration mint or widen one.
 */
import { getDb } from '../db/database.ts';
import { newId, nowIso, parseJson, toJson } from './util.ts';
import { serializeCash } from './cashLock.ts';
import { createHash } from 'node:crypto';
import type {
  CashAuthority,
  CashAuthorityRow,
  CashAuthorityState,
  CashCommitment,
  CashCommitmentRow,
  CashCommitmentState,
} from '../domain/types.ts';

export function cashAuthorityNow(): string {
  return nowIso();
}

/** Explicit instants or legacy ISO calendar dates (UTC midnight). */
function authorityInstant(value: string): string | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value)) return null;
  const day = Date.parse(value.slice(0, 10));
  const time = Date.parse(value);
  if (!Number.isFinite(day) || !Number.isFinite(time) || new Date(day).toISOString().slice(0, 10) !== value.slice(0, 10)) return null;
  // UTC whole seconds sort first. Shift the four-digit year range above
  // zero and retain all supplied decimal places, removing padding only.
  const seconds = Math.floor(time / 1000) + 100_000_000_000;
  const fraction = (value.match(/\.(\d+)/)?.[1] ?? '').replace(/0+$/, '');
  return String(seconds).padStart(12, '0') + '.' + fraction;
}

export function cashAuthorityTimeState(authority: Pick<CashAuthority, 'startsAt' | 'expiresAt'>, at: string): 'LIVE' | 'NOT_STARTED' | 'EXPIRED' | 'UNREADABLE' {
  const now = authorityInstant(at);
  const start = authorityInstant(authority.startsAt);
  const end = authority.expiresAt === null ? null : authorityInstant(authority.expiresAt);
  if (now === null || start === null || (authority.expiresAt !== null && end === null) || (end !== null && end <= start)) return 'UNREADABLE';
  if (start > now) return 'NOT_STARTED';
  if (end !== null && end <= now) return 'EXPIRED';
  return 'LIVE';
}

function mapAuthority(row: CashAuthorityRow): CashAuthority {
  return {
    id: row.id,
    projectId: row.project_id,
    ownerUserId: row.owner_user_id,
    name: row.name,
    policyVersion: row.policy_version,
    allowedActions: parseJson<string[]>(row.allowed_actions, []),
    prohibitions: parseJson<string[]>(row.prohibitions, []),
    maxCommittedCents: row.max_committed_cents,
    maxPerActionCents: row.max_per_action_cents,
    maxConcurrent: row.max_concurrent,
    currency: row.currency,
    startsAt: row.starts_at,
    expiresAt: row.expires_at,
    state: row.state as CashAuthorityState,
    revokedAt: row.revoked_at,
    revokedByUserId: row.revoked_by_user_id,
    revokedReason: row.revoked_reason,
    createdByUserId: row.created_by_user_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapCommitment(row: CashCommitmentRow): CashCommitment {
  return {
    id: row.id,
    authorityId: row.authority_id,
    projectId: row.project_id,
    opportunityId: row.opportunity_id,
    amountCents: row.amount_cents,
    currency: row.currency,
    purpose: row.purpose,
    expectedResult: row.expected_result,
    stopCondition: row.stop_condition,
    idempotencyKey: row.idempotency_key,
    state: row.state as CashCommitmentState,
    spentCents: row.spent_cents,
    settledAt: row.settled_at,
    releasedAt: row.released_at,
    releaseReason: row.release_reason,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function createAuthority(input: {
  projectId: string;
  ownerUserId: string;
  createdByUserId: string;
  name: string;
  allowedActions: string[];
  prohibitions: string[];
  maxCommittedCents: number;
  maxPerActionCents: number;
  maxConcurrent: number;
  currency: string;
  startsAt?: string;
  expiresAt?: string | null;
}): Promise<CashAuthority> {
  const id = newId('cau');
  const at = cashAuthorityNow();
  await getDb().run(
    `INSERT INTO cash_authorities
       (id, project_id, owner_user_id, name, policy_version, allowed_actions, prohibitions,
        max_committed_cents, max_per_action_cents, max_concurrent, currency,
        starts_at, expires_at, state, revoked_at, revoked_by_user_id, revoked_reason,
        created_by_user_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', NULL, NULL, NULL, ?, ?, ?)`,
    [
      id,
      input.projectId,
      input.ownerUserId,
      input.name,
      toJson(input.allowedActions),
      toJson(input.prohibitions),
      Math.max(0, Math.trunc(input.maxCommittedCents)),
      Math.max(0, Math.trunc(input.maxPerActionCents)),
      Math.max(0, Math.trunc(input.maxConcurrent)),
      input.currency,
      input.startsAt ?? at,
      input.expiresAt ?? null,
      input.createdByUserId,
      at,
      at,
    ],
  );
  const created = await getAuthority(id);
  if (!created) throw new Error('The commercial authority disappeared immediately after being written.');
  return created;
}

export async function getAuthority(id: string): Promise<CashAuthority | null> {
  const rows = await getDb().all<CashAuthorityRow>('SELECT * FROM cash_authorities WHERE id = ?', [
    id,
  ]);
  return rows[0] ? mapAuthority(rows[0]) : null;
}

export async function listAuthorities(projectId: string): Promise<CashAuthority[]> {
  const rows = await getDb().all<CashAuthorityRow>(
    'SELECT * FROM cash_authorities WHERE project_id = ? ORDER BY created_at DESC, id DESC',
    [projectId],
  );
  return rows.map(mapAuthority);
}

/**
 * The one grant in force, or nothing.
 *
 * A live grant is never silently replaced and two would make "the limits you
 * set" ambiguous, so `grantAuthority` refuses while one stands. This reader
 * still takes the newest of anything that qualifies rather than asserting
 * there is only one — a reader that threw on a shape the writer forbids is a
 * reader that turns a data problem into an outage.
 */
export async function liveAuthority(
  projectId: string,
  at?: string,
): Promise<CashAuthority | null> {
  const now = at ?? cashAuthorityNow();
  const rows = await getDb().all<CashAuthorityRow>(
    `SELECT * FROM cash_authorities
      WHERE project_id = ? AND state = 'ACTIVE'
      ORDER BY created_at DESC, id DESC`,
    [projectId],
  );
  let newest: CashAuthority | null = null;
  let newestClock = '';
  for (const row of rows) {
    const authority = mapAuthority(row);
    const timeState = cashAuthorityTimeState(authority, now);
    // An unreadable active grant could be the actual latest live grant.
    if (timeState === 'UNREADABLE') return null;
    if (timeState !== 'LIVE') continue;
    const created = authorityInstant(authority.createdAt);
    if (created === null) return null;
    if (created > newestClock || (created === newestClock && newest && authority.id > newest.id)) {
      newest = authority;
      newestClock = created;
    }
  }
  return newest;
}

export async function revokeAuthority(input: {
  authorityId: string;
  actorUserId: string;
  reason: string;
}): Promise<boolean> {
  const at = cashAuthorityNow();
  const result = await getDb().run(
    `UPDATE cash_authorities
        SET state = 'REVOKED', revoked_at = ?, revoked_by_user_id = ?, revoked_reason = ?,
            updated_at = ?
      WHERE id = ? AND state = 'ACTIVE'`,
    [at, input.actorUserId, input.reason, at, input.authorityId],
  );
  return result.changes === 1;
}

export interface CommitOutcome {
  ok: boolean;
  commitment: CashCommitment | null;
  /** Safe to show a person. Names the rule, never a credential. */
  reason: string;
  /** True when this call collided with an equivalent one that already held it. */
  replayed: boolean;
  refusedBy?: 'PER_ACTION' | 'IN_TOTAL' | 'OVER_CAPITAL' | 'GOAL_LIMIT' | 'PLAN_HOLD' | 'AUTHORITY_CHANGED';
}

/**
 * A refusal raised from inside the transaction, so the provisional row rolls
 * back with it.
 *
 * It is thrown rather than returned because the row has already been inserted
 * by the time the ceilings can be checked against it, and the only way to make
 * that row never have existed — to any other reader, on either backend — is to
 * abandon the transaction that created it.
 */
class CommitRefused extends Error {
  constructor(
    readonly refusalReason: string,
    readonly refusedBy: NonNullable<CommitOutcome['refusedBy']>,
  ) {
    super(refusalReason);
    this.name = 'CommitRefused';
  }
}

/**
 * What this key was a key *for*.
 *
 * The immutable request, and nothing else. The same shape and the same reason
 * as `moneyFingerprint`: the clock, the actor and the authority's own state are
 * absent, because a retry carries a new clock and a key whose fingerprint
 * changed between attempts would refuse every legitimate retry — which is the
 * failure mode that teaches people to stop using keys.
 *
 * `expectedResult` and `stopCondition` are in it because they are what the
 * commitment is *judged* against later. Two requests naming the same money for
 * the same purpose against different stop conditions are two decisions.
 */
export function commitmentFingerprint(input: {
  amountCents: number;
  currency: string;
  opportunityId?: string | null;
  purpose: string;
  expectedResult: string;
  stopCondition: string;
}): string {
  return createHash('sha256')
    .update(
      [
        String(Math.max(0, Math.trunc(input.amountCents))),
        input.currency,
        input.opportunityId ?? '',
        input.purpose,
        input.expectedResult,
        input.stopCondition,
      ].join('\u0000'),
      'utf8',
    )
    .digest('hex');
}

/**
 * Hold part of the ceiling, atomically, and never provisionally.
 *
 * The original was insert-then-rank-then-release and had two defects a review
 * reproduced, both recorded here rather than quietly fixed.
 *
 * **A provisional row was visible.** It was inserted `HELD`, the ceilings were
 * checked afterwards, and a concurrent retry that read it back in between was
 * told "an equivalent commitment already exists" — about money that was
 * released microseconds later. The caller was told yes about a refusal.
 *
 * **The rank was scoped to one grant.** Withdrawing a grant with $400
 * outstanding and making a replacement with the same $500 ceiling permitted
 * another $400: $800 held against a limit of $500, with every row correct on
 * its own. A hold outlives the grant that authorized it, so the thing a ceiling
 * must be compared against is **what this project is holding**, not what this
 * grant issued.
 *
 * So the whole of it runs in one transaction; if a plan admission check
 * is needed, inspect an existing key and check new admission before the insert:
 *
 *   1. insert on `(project_id, idempotency_key)`, ignoring a conflict;
 *   2. read back; if this call did not insert it, replay a **finished** row —
 *      finished because no other transaction can see an unfinished one;
 *   3. sum every `HELD` commitment **in this project** through this row's own
 *      rank, and check the per-action ceiling, the committed ceiling and the
 *      cash actually available;
 *   4. on any refusal, throw — which rolls the row away entirely.
 *
 * The rank is what makes the race deterministic: two callers get two ranks, so
 * their running sums differ and exactly one is over. The transaction is what
 * makes the intermediate state private. It can under-commit and cannot
 * over-commit, and a refusal leaves nothing behind for a later retry to
 * misread.
 */
export async function commit(input: {
  authorityId: string;
  projectId: string;
  opportunityId?: string | null;
  amountCents: number;
  currency: string;
  purpose: string;
  expectedResult: string;
  stopCondition: string;
  idempotencyKey: string;
  createdBy: string;
  /**
   * What may be committed before this one, in cents.
   *
   * Supplied by the caller because it is derived from the money ledger, which
   * this module does not read — and re-derived *inside* the transaction by the
   * caller's own hook when one is given, so the figure the check uses is the
   * figure that is true at the moment of the insert.
   */
  deployableAfter?: () => Promise<number>;
  /** Reject new discretionary money under a stale plan before it changes
   * the plan's own financial basis. Equivalent/invalid replay keys do not
   * consult this current-plan gate. Runs under the same cash lock. */
  goalAdmissionBefore?: () => Promise<string | null>;
  /** Additional goal-specific refusal, evaluated after new insert with the
   * same lock and rollback semantics, never on an equivalent replay. */
  goalLimitAfter?: () => Promise<string | null>;
  /** Final read-only authority check for a new provisional commitment.
   * Runs after the budget/evidence reads and grant fence; replay never reaches it. */
  authorityAdmissionAfter?: (provisionalCommitmentId: string) => Promise<string | null>;
  /** Persist the existing new-admission journal event inside the hold's transaction.
   * A lost event write rolls the hold back; equivalent copies never invoke it. */
  recordAdmissionBefore?: () => Promise<void>;
  at?: string;
}): Promise<CommitOutcome> {
  const authority = await getAuthority(input.authorityId);
  if (!authority) {
    return { ok: false, commitment: null, reason: 'no such commercial authority', replayed: false };
  }
  if (authority.projectId !== input.projectId) {
    // Not a mismatch to explain: a grant addressed from another project is a
    // grant this caller does not have, and the refusal says nothing about it.
    return { ok: false, commitment: null, reason: 'no such commercial authority', replayed: false };
  }
  if (authority.state !== 'ACTIVE') {
    return {
      ok: false,
      commitment: null,
      reason: `the commercial authority is ${authority.state.toLowerCase()}`,
      replayed: false,
    };
  }

  const now = input.at ?? cashAuthorityNow();
  const timeState = cashAuthorityTimeState(authority, now);
  if (timeState !== 'LIVE') {
    const reason = timeState === 'NOT_STARTED' ? 'the commercial authority has not started' :
      timeState === 'EXPIRED' ? 'the commercial authority has expired' : 'the commercial authority clock is unreadable';
    return { ok: false, commitment: null, reason, replayed: false };
  }
  if (authority.currency !== input.currency) {
    return {
      ok: false,
      commitment: null,
      reason:
        `the commercial authority is denominated in ${authority.currency} and this commitment ` +
        `is in ${input.currency}. Converting one into the other is a rate somebody has to ` +
        'choose, and Brain does not choose it.',
      replayed: false,
    };
  }

  const amount = Math.max(0, Math.trunc(input.amountCents));
  const id = newId('ccm');
  const fingerprint = commitmentFingerprint({ ...input, amountCents: amount });

  try {
    /*
     * Serialized, not merely transactional.
     *
     * The arithmetic below sums the holds ranked ahead of this one. Under
     * Postgres READ COMMITTED a concurrent transaction's hold is invisible, so
     * two commitments can each sum only their own and both clear one ceiling.
     * `serializeCash` takes a row lock on this project's cash before anything
     * is read, so the second caller does its sum after the first is visible.
     */
    return await serializeCash(input.projectId, input.currency, async (): Promise<CommitOutcome> => {
      // Check an existing key under the cash lock first: a historical receipt
      // is not a second commitment. The insert's conflict path still protects
      // against another currency's concurrent use of the project-wide key.
      const replayBefore = input.goalAdmissionBefore ? (
        await getDb().all<CashCommitmentRow>(
          'SELECT * FROM cash_commitments WHERE project_id = ? AND idempotency_key = ?',
          [input.projectId, input.idempotencyKey],
        )
      )[0] : undefined;
      if (!replayBefore && input.goalAdmissionBefore) {
        const refusal = await input.goalAdmissionBefore();
        if (refusal !== null) throw new CommitRefused(refusal, 'PLAN_HOLD');
      }
      if (!replayBefore) await getDb().run(
        `INSERT INTO cash_commitments
           (id, authority_id, project_id, opportunity_id, amount_cents, currency,
            purpose, expected_result, stop_condition, idempotency_key, payload_fingerprint,
            state, spent_cents,
            settled_at, released_at, release_reason, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'HELD', NULL, NULL, NULL, NULL, ?, ?, ?)
         ON CONFLICT (project_id, idempotency_key) DO NOTHING`,
        [
          id,
          input.authorityId,
          input.projectId,
          input.opportunityId ?? null,
          amount,
          input.currency,
          input.purpose,
          input.expectedResult,
          input.stopCondition,
          input.idempotencyKey,
          fingerprint,
          input.createdBy,
          now,
          now,
        ],
      );

      const existing = replayBefore ?? (
        await getDb().all<CashCommitmentRow>(
          'SELECT * FROM cash_commitments WHERE project_id = ? AND idempotency_key = ?',
          [input.projectId, input.idempotencyKey],
        )
      )[0];
      if (!existing) {
        return { ok: false, commitment: null, reason: 'the commitment could not be taken', replayed: false };
      }
      if (existing.id !== id) {
        /*
         * The same key, and not the same request.
         *
         * `(project_id, idempotency_key)` makes one logical commitment one row,
         * and until now a colliding caller was told an equivalent commitment
         * existed without anything having checked that it was equivalent — so
         * reusing a key with a different amount, opportunity or purpose was
         * answered with the *first* commitment and a success. That is the one
         * shape a caller cannot detect, because it is indistinguishable from
         * their own retry.
         *
         * `cash_money_entries` already refuses this, and the two contracts must
         * not differ: somebody who learns that a reused key is refused for
         * money and honoured for commitments has learned something false about
         * both. A row written before this column existed has no fingerprint and
         * is not second-guessed — an absent reading is not a mismatch.
         */
        if (existing.payload_fingerprint !== null && existing.payload_fingerprint !== fingerprint) {
          return {
            ok: false,
            commitment: null,
            reason:
              'that idempotency key already names a different commitment. A key identifies one ' +
              'decision, so reusing it for another is refused rather than answered with the ' +
              'first — use a key of its own.',
            replayed: false,
          };
        }
        /*
         * Somebody equivalent got there first, and that is success for an
         * idempotent caller: the money was committed once and this is the same
         * attempt reaching the same row. The row is finished rather than
         * provisional, because a refusal never commits one.
         *
         * A `RELEASED` row is *not* revived, and that is the deliberate
         * difference from a research reservation. A released research hold is a
         * stand-down on a slot that frees up later; a released commitment is a
         * person saying this money is not being spent, and reviving it on the
         * next retry would re-commit funds somebody had deliberately freed —
         * with the retry looking exactly like the original.
         */
        return {
          ok: existing.state === 'HELD' || existing.state === 'SETTLED',
          commitment: mapCommitment(existing),
          reason:
            existing.state === 'RELEASED'
              ? 'an equivalent commitment was released; committing again is a new decision'
              : 'an equivalent commitment already exists',
          replayed: true,
        };
      }

      if (amount > authority.maxPerActionCents) {
        throw new CommitRefused(
          `the commercial authority allows at most ${authority.maxPerActionCents} cents in one commitment`,
          'PER_ACTION',
        );
      }

      const held = await heldThroughMine(input.projectId, id, input.currency);
      if (held > authority.maxCommittedCents) {
        throw new CommitRefused(
          `the commercial authority allows ${authority.maxCommittedCents} cents committed at once, ` +
            `and this would make ${held}`,
          'IN_TOTAL',
        );
      }

      /*
       * And the money itself.
       *
       * The gate used to ask whether deployable cash was *already* negative,
       * which fires one commitment after the one that did the damage: an
       * account with $100 could commit $400 under a $1,000 grant and be told
       * about it next time. The hook is evaluated here, inside the transaction
       * and after the insert, so what it reports already counts this
       * commitment — a negative answer is precisely "this does not fit".
       */
      if (input.deployableAfter) {
        const deployable = await input.deployableAfter();
        if (deployable < 0) {
          throw new CommitRefused(
            `this would leave ${deployable} cents deployable. A commitment has to fit the money ` +
              'that is actually there, not only avoid a balance that is already negative.',
            'OVER_CAPITAL',
          );
        }
      }

      if (input.goalLimitAfter) {
        const refusal = await input.goalLimitAfter();
        if (refusal !== null) throw new CommitRefused(refusal, 'GOAL_LIMIT');
      }

      const mine = (
        await getDb().all<CashCommitmentRow>('SELECT * FROM cash_commitments WHERE id = ?', [id])
      )[0];

      // The cash lock serializes money, not revokeAuthority's separate row
      // update. A grant may have expired or been withdrawn while this new
      // commitment waited for the lock or the budget/evidence reads above.
      // Lock and compare the original live grant at the end of this same
      // transaction (no grant fields change). PostgreSQL holds this row lock
      // until commit, so revocation either wins and rolls this hold back, or
      // follows the admitted commitment. Existing equivalent replay returned
      // earlier and does not acquire this new-admission lock.
      const admittedAt = input.at ?? cashAuthorityNow();
      if (cashAuthorityTimeState(authority, admittedAt) !== 'LIVE') {
        throw new CommitRefused('The original commercial grant expired or has an unreadable clock.', 'AUTHORITY_CHANGED');
      }
      const grantFence = await getDb().run(
        `UPDATE cash_authorities SET policy_version = policy_version
          WHERE id = ? AND project_id = ? AND currency = ? AND policy_version = ?
            AND state = 'ACTIVE' AND starts_at = ? AND expires_at IS NOT DISTINCT FROM ?
            AND max_per_action_cents = ? AND max_committed_cents = ?`,
        [
          input.authorityId, input.projectId, input.currency, authority.policyVersion,
          authority.startsAt, authority.expiresAt, authority.maxPerActionCents, authority.maxCommittedCents,
        ],
      );
      if (grantFence.changes !== 1) {
        throw new CommitRefused(
          'The original commercial grant changed, expired or was withdrawn before the new commitment was admitted.',
          'AUTHORITY_CHANGED',
        );
      }
      // The receipt and the hold are one decision. Write the provisional
      // event first, so the final authority read remains the last gate; a late
      // refusal rolls both back, rather than leaving a durable false receipt.
      if (input.recordAdmissionBefore) await input.recordAdmissionBefore();
      if (input.authorityAdmissionAfter) {
        const refusal = await input.authorityAdmissionAfter(id);
        if (refusal !== null) throw new CommitRefused(refusal, 'AUTHORITY_CHANGED');
      }
      // The row lock or journal write can wait beyond the actual expiry.
      if (cashAuthorityTimeState(authority, input.at ?? cashAuthorityNow()) !== 'LIVE') {
        throw new CommitRefused('The original commercial grant expired before the commitment was admitted.', 'AUTHORITY_CHANGED');
      }
      return {
        ok: true,
        commitment: mine ? mapCommitment(mine) : null,
        reason: 'committed',
        replayed: false,
      };
    });
  } catch (error) {
    if (error instanceof CommitRefused) {
      return {
        ok: false,
        commitment: null,
        reason: error.refusalReason,
        replayed: false,
        refusedBy: error.refusedBy,
      };
    }
    throw error;
  }
}

/**
 * Everything this **project** holds up to and including one row's own rank.
 *
 * By project rather than by grant, because a hold outlives the grant that
 * authorized it: withdrawing a grant with money outstanding and making a
 * replacement must not hand the replacement a fresh empty ceiling.
 *
 * `rowid` is rewritten to `seq` by `dialect.ts`, and `cash_commitments` carries
 * `seq BIGSERIAL` on Postgres for exactly this — a rank that exists in one
 * dialect only is the defect this repository has now written down four times.
 */
async function heldThroughMine(projectId: string, mineId: string, currency: string): Promise<number> {
  const rows = await getDb().all<{ total: number }>(
    `SELECT COALESCE(SUM(CASE WHEN state = 'HELD' THEN amount_cents ELSE 0 END), 0) AS total
       FROM cash_commitments
      WHERE project_id = ?
        AND currency = ?
        AND rowid <= (SELECT rowid FROM cash_commitments WHERE id = ?)`,
    [projectId, currency, mineId],
  );
  return Number(rows[0]?.total ?? 0);
}

export async function getCommitmentByKey(key: string): Promise<CashCommitment | null> {
  const rows = await getDb().all<CashCommitmentRow>(
    'SELECT * FROM cash_commitments WHERE idempotency_key = ?',
    [key],
  );
  return rows[0] ? mapCommitment(rows[0]) : null;
}

export async function getCommitment(id: string): Promise<CashCommitment | null> {
  const rows = await getDb().all<CashCommitmentRow>('SELECT * FROM cash_commitments WHERE id = ?', [
    id,
  ]);
  return rows[0] ? mapCommitment(rows[0]) : null;
}

export async function listCommitments(projectId: string): Promise<CashCommitment[]> {
  const rows = await getDb().all<CashCommitmentRow>(
    'SELECT * FROM cash_commitments WHERE project_id = ? ORDER BY created_at DESC, id DESC',
    [projectId],
  );
  return rows.map(mapCommitment);
}

/**
 * How much one grant issued and still holds.
 *
 * Reported rather than enforced: the ceiling is compared against what the
 * **project** holds, because a hold outlives the grant that authorized it.
 */
export async function heldCents(authorityId: string): Promise<number> {
  const rows = await getDb().all<{ total: number }>(
    `SELECT COALESCE(SUM(amount_cents), 0) AS total
       FROM cash_commitments WHERE authority_id = ? AND state = 'HELD'`,
    [authorityId],
  );
  return Number(rows[0]?.total ?? 0);
}

/**
 * How much a project currently holds, across every grant it has ever had.
 *
 * With a currency, only holds in that currency: an amount in one currency is not
 * a claim on money in another, and no rate is chosen here to make it one.
 */
export async function heldCentsForProject(projectId: string, currency?: string, excludedProvisionalCommitmentId?: string): Promise<number> {
  const rows = await getDb().all<{ total: number }>(
    `SELECT COALESCE(SUM(amount_cents), 0) AS total
       FROM cash_commitments WHERE project_id = ? AND state = 'HELD'${currency ? ' AND currency = ?' : ''}${excludedProvisionalCommitmentId ? ' AND id <> ?' : ''}`,
    [projectId, ...(currency ? [currency] : []), ...(excludedProvisionalCommitmentId ? [excludedProvisionalCommitmentId] : [])],
  );
  return Number(rows[0]?.total ?? 0);
}

/** The distinct currencies in which this project holds commitments right now. */
export async function heldCurrenciesForProject(projectId: string): Promise<string[]> {
  const rows = await getDb().all<{ currency: string }>(
    `SELECT DISTINCT currency FROM cash_commitments
      WHERE project_id = ? AND state = 'HELD' ORDER BY currency`,
    [projectId],
  );
  return rows.map((row) => row.currency);
}

/**
 * The spend happened. The hold becomes history and the ceiling is free again.
 *
 * Guarded on `HELD`: settling a released commitment would account for money
 * twice, and settling a settled one is a retry that must change nothing.
 */
/**
 * The spend happened. The hold becomes history, and what it cost is recorded.
 *
 * Guarded on `HELD`, so settling a released commitment cannot account for money
 * twice and settling a settled one is a retry that changes nothing. `spentCents`
 * is what actually left; the remainder simply stops being held, which is what
 * makes a partial spend expressible without a second row.
 *
 * Writing the matching cost is the **caller's** job and is not optional: this
 * function moving a row out of `HELD` without one is the defect that made
 * deployable cash rise when money was spent. `services/cash/opportunities.ts`
 * does both in one transaction, and nothing else calls this.
 */
export async function settleCommitment(
  commitmentId: string,
  spentCents: number,
): Promise<boolean> {
  const at = cashAuthorityNow();
  const result = await getDb().run(
    `UPDATE cash_commitments
        SET state = 'SETTLED', spent_cents = ?, settled_at = ?, updated_at = ?
      WHERE id = ? AND state = 'HELD'`,
    [Math.max(0, Math.trunc(spentCents)), at, at, commitmentId],
  );
  return result.changes === 1;
}

export async function releaseCommitment(input: {
  commitmentId: string;
  reason: string;
}): Promise<boolean> {
  const at = cashAuthorityNow();
  const result = await getDb().run(
    `UPDATE cash_commitments
        SET state = 'RELEASED', released_at = ?, release_reason = ?, updated_at = ?
      WHERE id = ? AND state = 'HELD'`,
    [at, input.reason, at, input.commitmentId],
  );
  return result.changes === 1;
}
