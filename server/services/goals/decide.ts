/**
 * The decisions a person makes about a goal, with one writer each.
 *
 * Pause, resume, cancel, reinstate, change the terms, change the objective.
 * The HTTP routes and the terminal both call these, because two writers of one
 * decision is how the guard on one of them goes missing (§46 records it at a
 * rename). Each records an append-only event carrying who decided and what it
 * replaced, and none of them touches a bin directly: what a decision *means*
 * for the work is the goal tick's, derived on its next pass, so a decision and
 * its effect can never disagree about which rule applied.
 *
 * What none of them does, deliberately:
 *
 *   * **Destroy work.** A cancelled goal's bins are held, not cancelled — every
 *     attempt and result is kept, and reinstating continues them.
 *   * **End an obligation.** Cancelling a goal ends Brain's pursuit of it. A
 *     customer obligation or cash committed against it is owed regardless, and
 *     is reported as outstanding rather than released (invariant 40).
 *   * **Retry an effect.** Resuming makes already-authorized work claimable
 *     again; the effects inside it are still Step 6's, keyed by work item, so a
 *     resumed bin whose effect already committed replays rather than repeats,
 *     and an effect recorded `UNCERTAIN` is never automatically resent
 *     (invariant 26). Resume reports how many such effects this project holds,
 *     so the person resuming can see them rather than assume.
 *   * **Rewrite history.** Changing the objective keeps the old words on the
 *     event, and work started under the old objective keeps its links until a
 *     person supersedes them — superseding evidence is a correction with a
 *     reason, never an overwrite (§5, invariant 17).
 */
import { getDb } from '../../db/database.ts';
import type { GoalCommitment } from '../../domain/goals.ts';
import type { GoalTarget, Workstream, WorkstreamLink, WorkstreamPurpose } from '../../domain/register.ts';
import { createWorkstream, getWorkstream, linkWorkstream, listLinks, recordWorkstreamEvent, updateWorkstream } from '../../repos/register.ts';
import { binsHeldBy, cancelGoal, pauseGoal, reinstateGoal, resumeGoal, setGoalTerms } from '../../repos/goals.ts';
import { getProject } from '../../repos/projects.ts';
import { SYSTEM_COMMERCIAL_PROJECT_ID } from '../../domain/systemCommercialScope.ts';
import { readObjective, type ObjectiveReading } from '../industry/construction/intent.ts';
import { assistObjective, assistReason, operatorInterpreter, type ObjectiveInterpreter } from './objectiveAssist.ts';
import { liveTargetOn, setTarget, sharedLedgerReason } from './target.ts';
import { restoreGoalResearch, yieldStoppedGoalResearch } from './goalWork.ts';


/** An `unread` entry about a money figure the objective reader could not place (review F4). */
const UNPLACED_MONEY = /could not place|a second amount|a rate, not a total|a range, not one figure|a second (?:capital|per-week|before-proof)/;
export interface DecisionResult {
  ok: boolean;
  /** Why not, in words, when it did not happen. An ordinary outcome. */
  reason: string | null;
  /** What Brain will do because of this, in words. */
  consequence: string;
  /** Effects in this goal's project recorded as UNCERTAIN, never auto-retried. */
  uncertainEffects?: number;
}

/** A target stated as figures rather than words: the terminal's METRIC-AMOUNT-CURRENCY spec. */
export interface ExplicitTarget {
  metric: string;
  amountCents: number;
  currency: string;
  capitalCeilingCents?: number | null;
  hoursCeiling?: number | null;
  capitalBeforeProofCents?: number | null;
  capitalPerWeekCents?: number | null;
}

export type CreateGoalResult =
  | { ok: true; goal: Workstream; reading: ObjectiveReading; target: GoalTarget | null; consequence: string }
  | { ok: false; reason: string; reading: ObjectiveReading };

const toCents = (major: number | null): number | null => (major === null ? null : Math.round(major * 100));

/** The outcome sentence a target states: a monthly run-rate for a recurring objective, a total otherwise. */
function targetOutcome(target: { metric: string; amountCents: number; currency: string }, recurring: boolean): string {
  return recurring
    ? `a monthly recurring run-rate of at least ${target.amountCents / 100} ${target.currency}: ${target.metric} over the trailing month, verified on the ledger`
    : `${target.metric} of at least ${target.amountCents / 100} ${target.currency}, verified on the ledger`;
}

/**
 * The one writer of a new goal from a person's objective (G-2). The HTTP route,
 * the operator's `brain_operator_create_goal` and `npm run goals -- create`
 * all call this, so a goal stated in words and a goal stated as a spec are made
 * the same way: the register row, its terms (the due date), and — for a cash
 * objective — its target on the project's ledger.
 *
 * The words are read by `readObjective`, the construction's own reader, and
 * anything the caller states explicitly (`dueAt`, `target`) wins over the words.
 * A cash objective the words do not fully state — no currency, no deadline — is
 * refused with what was missing, before anything is written; so is one whose
 * ledger another live goal already counts (G-7). An objective that is not about
 * a sum of money is never refused: it becomes a goal measured by its delivered
 * work, its words as the intent.
 */
export async function createGoal(input: {
  projectId: string;
  objective: string;
  title?: string;
  purpose?: WorkstreamPurpose;
  dueAt?: string;
  target?: ExplicitTarget;
  resources?: string | null;
  actorRef: string;
  userId: string | null;
  now?: Date;
  /**
   * The model asked for a second reading where `readObjective` leaves a gap
   * (`objectiveAssist.ts`). Omitted: the operator's first model, when one is
   * configured. Null: the reader alone.
   */
  interpreter?: ObjectiveInterpreter | null;
}): Promise<CreateGoalResult> {
  const now = input.now ?? new Date();
  const objective = input.objective.replace(/\s+/g, ' ').trim();
  let reading = readObjective(objective, now);
  if (input.projectId === SYSTEM_COMMERCIAL_PROJECT_ID) {
    return { ok: false, reason: 'The internal commercial discovery project does not take assigned goals.', reading };
  }
  if (!objective) return { ok: false, reason: 'State the objective in words.', reading };
  // A gap the reader left — a money figure unplaced, no amount, no deadline — is read a second time by a model,
  // and only what the words bear out is taken from it (`objectiveAssist.ts`). The reader's reading otherwise stands.
  if (!input.target && assistReason(reading, { dueAtGiven: input.dueAt !== undefined })) {
    const interpreter = input.interpreter === undefined ? await operatorInterpreter() : input.interpreter;
    reading = await assistObjective(reading, now, interpreter, { dueAtGiven: input.dueAt !== undefined });
  }
  if (!(await getProject(input.projectId))) return { ok: false, reason: 'No project with that id.', reading };

  const dueAt = input.dueAt ?? reading.deadline ?? undefined;
  if (dueAt !== undefined && !Number.isFinite(Date.parse(dueAt))) return { ok: false, reason: 'The due date must be a date.', reading };
  let target: (ExplicitTarget & { amountCents: number }) | null = input.target ?? null;
  if (!target && reading.kind === 'CASH') {
    const missing = [
      ...(reading.currency ? [] : ['the currency']),
      ...(dueAt ? [] : ['a deadline ("within 30 days", "by 2026-12-31")']),
    ];
    if (missing.length) {
      return { ok: false, reason: `This reads as a cash objective, but the words do not state ${missing.join(' or ')}; nothing was created.${reading.unread.length ? ` Unread: ${reading.unread.join('; ')}.` : ''}`, reading };
    }
    // A money figure the reader could not place may be a limit the owner set; a goal created without it
    // would plan as if no ceiling existed (invariant 38; review F4). Ask for it to be restated instead.
    const unplacedMoney = reading.unread.filter((one) => UNPLACED_MONEY.test(one));
    if (unplacedMoney.length) {
      return { ok: false, reason: `These money figures could not be read as the amount or a limit: ${unplacedMoney.join('; ')}. Restate them (for example "with at most $3,000 of capital", "$375 a week"); nothing was created.`, reading };
    }
    target = {
      metric: reading.metric ?? 'SETTLED_CASH',
      amountCents: toCents(reading.amount)!,
      currency: reading.currency!,
      capitalCeilingCents: toCents(reading.capitalCeiling),
      hoursCeiling: reading.hoursCeiling === null ? null : Math.round(reading.hoursCeiling),
      capitalBeforeProofCents: toCents(reading.beforeProof),
      capitalPerWeekCents: toCents(reading.capitalPerWeek),
    };
  }
  if (target) {
    if (!dueAt) return { ok: false, reason: 'A goal with a target needs a deadline: with none there is no window to count money in.', reading };
    const other = await liveTargetOn(input.projectId, target.currency, null, target.metric);
    if (other) return { ok: false, reason: sharedLedgerReason(other, target.currency), reading };
  }

  const goal = await createWorkstream({
    projectId: input.projectId,
    title: (input.title ?? objective).slice(0, 160),
    intent: objective,
    purpose: input.purpose ?? (target ? 'REVENUE_DIRECT' : 'LONG_TERM'),
    createdByUserId: input.userId,
  });
  await recordWorkstreamEvent({
    workstreamId: goal.id,
    kind: 'WORKSTREAM_OPENED',
    summary: `Created from the objective in words: ${objective.slice(0, 200)}`,
    detail: { reading },
    actorRef: input.actorRef,
  });
  /*
   * A monthly recurring target ("$5,000 a month in recurring revenue") is the
   * same target row: the ledger counts settled cash, not subscriptions, so the
   * amount is the monthly run-rate and `readTarget` counts it over the trailing
   * month (`RUN_RATE_DAYS`) for a goal whose words say so. The words are the
   * goal's intent, so nothing new is stored to remember it (§43).
   */
  const recurring = !input.target && reading.recurring === 'MONTHLY';
  const outcome = target ? targetOutcome(target, recurring) : undefined;
  /*
   * A cash target stated as a span ("within 30 days") is a commercial
   * execution window (§119; owner, 2026-11-19): it starts when commercial
   * execution is authorized, so the time spent planning, building and
   * researching before then is not taken out of it. The stored deadline stays
   * empty until the start; every reader derives it (`effectiveDueAt`). A date
   * the caller states explicitly is a date.
   */
  const windowDays = target && !input.dueAt && reading.windowDays ? reading.windowDays : null;
  if (dueAt || outcome || input.userId) {
    await setTerms(goal.id, { outcome, dueAt: windowDays ? null : dueAt ? new Date(dueAt).toISOString() : undefined, ownerUserId: input.userId ?? undefined, ...(windowDays ? { executionWindowDays: windowDays } : {}) }, input.actorRef);
  }
  let set: GoalTarget | null = null;
  if (target) {
    const result = await setTarget({
      goal: (await getWorkstream(goal.id))!,
      metric: target.metric,
      amountCents: target.amountCents,
      currency: target.currency,
      projectId: input.projectId,
      capitalCeilingCents: target.capitalCeilingCents ?? null,
      hoursCeiling: target.hoursCeiling ?? null,
      // What the words say the person has ("a pickup truck", "my weekends are free"), when the caller states none.
      resources: input.resources ?? (reading.resources.length ? reading.resources.join('; ') : null),
      capitalBeforeProofCents: target.capitalBeforeProofCents ?? null,
      capitalPerWeekCents: target.capitalPerWeekCents ?? null,
      now,
    });
    if (!result.ok) {
      // Refused after the row was written (a second writer got there first): the goal is cancelled with the reason, not left half-made.
      await cancel(goal.id, `The target was refused: ${result.reason}`, input.actorRef);
      return { ok: false, reason: result.reason, reading };
    }
    set = result.target;
    await recordWorkstreamEvent({
      workstreamId: goal.id,
      kind: 'GOAL_TARGET_SET',
      summary: `Target: ${target.metric} ${target.amountCents / 100} ${target.currency}${recurring ? ' a month (run-rate over the trailing month)' : ''}${set.capitalCeilingCents !== null ? `, at most ${set.capitalCeilingCents / 100} tied up` : ''}${set.hoursCeiling !== null ? `, at most ${set.hoursCeiling} hours${reading.hoursPerWeek !== null && !input.target ? ` (${reading.hoursPerWeek} a week)` : ''}` : ''}${reading.industry && !input.target ? `, only in ${reading.industry}` : ''}${reading.capitalAssumed && set.capitalCeilingCents === null && !input.target ? `; capital stated without a figure, so at most ${reading.capitalAssumed.amount} is assumed (${reading.capitalAssumed.basis})` : ''}${reading.assisted?.fields.length ? `; read with a model's second reading (${reading.assisted.model}): ${reading.assisted.fields.join(', ')}` : ''}. Counted from now.`,
      detail: { recurring: recurring ? 'MONTHLY' : null, hoursPerWeek: reading.hoursPerWeek, industry: reading.industry, capitalAssumed: set.capitalCeilingCents === null ? reading.capitalAssumed : null, assisted: reading.assisted ?? null },
      actorRef: input.actorRef,
    });
  }
  return {
    ok: true,
    goal: (await getWorkstream(goal.id))!,
    reading,
    target: set,
    consequence: set
      ? `The goal counts ${set.metric} on this project's ${set.currency} ledger from ${set.setAt}; the goal tick plans and searches for it on its next pass.`
      : 'The goal has no figure: it is measured by the work linked to it, and its words are its intent.',
  };
}

async function uncertainEffectsFor(projectId: string | null): Promise<number> {
  if (!projectId) return 0;
  const row = await getDb().get<{ n: number | string }>(
    `SELECT COUNT(*) AS n FROM idempotency_operations WHERE project_id = ? AND state = 'UNCERTAIN'`,
    [projectId],
  );
  return Number(row?.n ?? 0);
}

/**
 * A goal with its own target and a deadline still ahead binds Brain to that
 * metric and that date (GOAL-02). A machine actor — the operator weighing
 * congestion or marginal value — changes how much capacity the goal gets
 * through allocation and priority; it does not stop the goal's condition. Only
 * a person pauses such a goal.
 */
function machinePauseRefusal(goal: Awaited<ReturnType<typeof getWorkstream>>, actorRef: string, now: Date): string | null {
  if (actorRef.startsWith('person:')) return null;
  if (!goal || !goal.target || !goal.dueAt) return null;
  if (goal.archivedAt || goal.cancelledAt) return null;
  const due = Date.parse(goal.dueAt);
  if (!Number.isFinite(due) || due <= now.getTime()) return null;
  return `This goal carries its own target and a deadline still ahead (${goal.dueAt}); that metric and deadline still bind, so only a person may pause it. A machine reduces its capacity through allocation and priority rather than a pause.`;
}

export async function pause(goalId: string, reason: string, actorRef: string, now: Date = new Date()): Promise<DecisionResult> {
  const refusal = machinePauseRefusal(await getWorkstream(goalId), actorRef, now);
  if (refusal) return { ok: false, reason: refusal, consequence: 'Nothing changed.' };
  const moved = await pauseGoal(goalId, reason);
  if (!moved) {
    return { ok: false, reason: 'It is already paused, cancelled or archived.', consequence: 'Nothing changed.' };
  }
  await recordWorkstreamEvent({ workstreamId: goalId, kind: 'GOAL_PAUSED', summary: reason, actorRef });
  return {
    ok: true,
    reason: null,
    consequence:
      'On its next tick Brain holds every live bin this goal pursues. A worker already inside one finishes what it is doing; nothing is cancelled and no attempt is spent.',
  };
}

export async function resume(goalId: string, actorRef: string): Promise<DecisionResult> {
  const goal = await getWorkstream(goalId);
  const moved = await resumeGoal(goalId);
  if (!moved) {
    return { ok: false, reason: 'It is not paused, or it was cancelled — reinstate a cancelled goal instead.', consequence: 'Nothing changed.' };
  }
  const held = await binsHeldBy(goalId);
  const uncertainEffects = await uncertainEffectsFor(goal?.projectId ?? null);
  await recordWorkstreamEvent({
    workstreamId: goalId,
    kind: 'GOAL_RESUMED',
    summary: `Resumed with ${held.length} bin(s) held.`,
    detail: { heldBins: held.map((bin) => bin.id), uncertainEffects },
    actorRef,
  });
  return {
    ok: true,
    reason: null,
    consequence: `On its next tick Brain releases ${held.length} held bin(s) and the dispatcher fires the next free Routine at them; each continues from where it stopped.${
      uncertainEffects
        ? ` ${uncertainEffects} effect(s) in this project are recorded UNCERTAIN — Brain never resends those by itself.`
        : ''
    }`,
    uncertainEffects,
  };
}

export async function cancel(goalId: string, reason: string, actorRef: string): Promise<DecisionResult> {
  const goal = await getWorkstream(goalId);
  const moved = await cancelGoal(goalId, reason);
  if (!moved) {
    return { ok: false, reason: 'It is already cancelled or archived.', consequence: 'Nothing changed.' };
  }
  const yielded = await yieldStoppedGoalResearch(goalId);
  await recordWorkstreamEvent({ workstreamId: goalId, kind: 'GOAL_CANCELLED', summary: reason, detail: { researchYielded: yielded }, actorRef });
  const owed = goal?.commitment === 'CUSTOMER';
  return {
    ok: true,
    reason: null,
    consequence: `Brain stops pursuing it: its live bins are held on the next tick with every attempt and result kept, and reinstating continues them.${
      owed ? ' It was owed to a customer; that obligation is still outstanding and is shown on the goal until it is settled.' : ''
    }`,
  };
}

export async function reinstate(goalId: string, actorRef: string): Promise<DecisionResult> {
  const moved = await reinstateGoal(goalId);
  if (!moved) return { ok: false, reason: 'It is not cancelled.', consequence: 'Nothing changed.' };
  const { GOAL_PRIORITY_BOOST } = await import('../research/packetRunner.ts');
  const restored = await restoreGoalResearch(goalId, GOAL_PRIORITY_BOOST);
  await recordWorkstreamEvent({ workstreamId: goalId, kind: 'GOAL_REINSTATED', summary: 'Reinstated.', detail: { researchRestored: restored }, actorRef });
  return {
    ok: true,
    reason: null,
    consequence: 'On its next tick Brain releases the held bins (unless the goal is also paused) and the work continues where it stopped.',
  };
}

export async function setTerms(
  goalId: string,
  terms: { outcome?: string | null; ownerUserId?: string | null; dueAt?: string | null; commitment?: GoalCommitment; executionWindowDays?: number | null },
  actorRef: string,
): Promise<DecisionResult> {
  const before = await getWorkstream(goalId);
  if (!before) return { ok: false, reason: 'No such goal.', consequence: 'Nothing changed.' };
  /*
   * A goal with a commercial execution window has no calendar deadline until
   * execution starts (§119). A date sent for it — a form echoing the derived
   * date back, a script copying it — would silently turn the window into a
   * countdown again, which is exactly how the owner's 2026-11-19 instruction
   * was lost. A date replaces a window only when the window is cleared in the
   * same decision.
   */
  if (before.executionWindowDays !== null && typeof terms.dueAt === 'string' && terms.executionWindowDays === undefined) {
    return {
      ok: false,
      reason: `This goal's deadline is a ${before.executionWindowDays}-day commercial execution window that starts when commercial execution is authorized${before.executionStartedAt ? ` (started ${before.executionStartedAt.slice(0, 10)})` : ''}, not a date. To replace it with a fixed date, clear the window in the same decision (executionWindowDays: null, or --window none).`,
      consequence: 'Nothing changed.',
    };
  }
  const moved = await setGoalTerms(goalId, terms);
  if (!moved) return { ok: false, reason: 'Nothing to change.', consequence: 'Nothing changed.' };
  await recordWorkstreamEvent({
    workstreamId: goalId,
    kind: 'GOAL_TERMS_SET',
    summary: 'A person set what this goal is for, whose it is, when it is due, or who it is owed to.',
    detail: {
      before: { outcome: before.outcome, ownerUserId: before.ownerUserId, dueAt: before.dueAt, commitment: before.commitment, executionWindowDays: before.executionWindowDays },
      after: terms,
    },
    actorRef,
  });
  return {
    ok: true,
    reason: null,
    consequence: 'Priority is re-derived on the next tick; if this goal moves, the move and the fact that moved it are recorded.',
  };
}

/**
 * A changed objective keeps what it replaced and says what the change leaves
 * standing: every piece of work already linked keeps pursuing, because whether
 * it still serves the new objective is a judgement, and a person makes it by
 * superseding the links that no longer do.
 */
export async function changeObjective(
  goalId: string,
  input: { intent?: string; outcome?: string | null },
  actorRef: string,
): Promise<DecisionResult> {
  const before = await getWorkstream(goalId);
  if (!before) return { ok: false, reason: 'No such goal.', consequence: 'Nothing changed.' };
  if (input.intent === undefined && input.outcome === undefined) {
    return { ok: false, reason: 'Nothing to change.', consequence: 'Nothing changed.' };
  }
  /*
   * The new words are the objective, and a cash objective's words state its
   * target: the amount, the figure counted, its cadence (a monthly run-rate or a
   * total), its deadline and its limits. Rewriting the words while the stored
   * target keeps the old figure would plan the new objective against the old
   * number (planningReliability ho-14), so the target moves with the words,
   * through the one writer of a target (`setTarget`, which records what it
   * replaced). Words that state no amount leave the stored target as it was.
   * Everything is checked before anything is written.
   */
  const now = new Date();
  const reading = input.intent !== undefined ? readObjective(input.intent.replace(/\s+/g, ' ').trim(), now) : null;
  const targetProject = before.target?.projectId ?? before.projectId;
  const restated =
    targetProject && reading && reading.kind === 'CASH' && reading.amount !== null && reading.amount > 0 && reading.currency
      ? {
          metric: reading.metric ?? 'SETTLED_CASH',
          amountCents: toCents(reading.amount)!,
          currency: reading.currency,
          capitalCeilingCents: toCents(reading.capitalCeiling),
          hoursCeiling: reading.hoursCeiling === null ? null : Math.round(reading.hoursCeiling),
          capitalBeforeProofCents: toCents(reading.beforeProof),
          capitalPerWeekCents: toCents(reading.capitalPerWeek),
        }
      : null;
  /*
   * Money in the new words that the reader could not place is refused before anything is written, whether or not the
   * words also state an amount, whenever there is a target to carry it to. Checked only for a restated target, words
   * such as "$1,000 a week" (no amount: "a rate, not a total") were stored with `ok: true` while the target kept
   * counting the old figure — the owner's instruction replaced without blocking (OPERATOR:CAPABILITY_BELOW_TARGET:
   * 53d90a5019e89339). `createGoal` refuses the same words for a cash goal.
   */
  if (reading && (restated || before.target)) {
    const unplacedMoney = reading.unread.filter((one) => UNPLACED_MONEY.test(one));
    if (unplacedMoney.length) {
      return { ok: false, reason: `These money figures could not be read as the amount or a limit: ${unplacedMoney.join('; ')}. Restate them (for example "with at most $3,000 of capital", "$375 a week").`, consequence: 'Nothing changed.' };
    }
  }
  if (restated && reading) {
    if (!reading.deadline && !before.dueAt) {
      return { ok: false, reason: 'A cash objective needs a deadline ("within 30 days", "by 2026-12-31"): with none there is no window to count money in.', consequence: 'Nothing changed.' };
    }
    const other = await liveTargetOn(targetProject!, restated.currency, goalId, restated.metric);
    if (other) return { ok: false, reason: sharedLedgerReason(other, restated.currency), consequence: 'Nothing changed.' };
  }
  if (input.intent !== undefined) await updateWorkstream(goalId, { intent: input.intent });
  const terms: { outcome?: string | null; dueAt?: string } = {};
  if (input.outcome !== undefined) terms.outcome = input.outcome;
  else if (restated) terms.outcome = targetOutcome(restated, reading!.recurring === 'MONTHLY');
  const restatedWindow = restated && reading!.windowDays ? reading!.windowDays : null;
  if (restated && reading!.deadline) terms.dueAt = restatedWindow ? undefined : new Date(reading!.deadline).toISOString();
  // A restated span is the execution window again, unchanged if it has started (§119); a restated date replaces the window.
  if (restatedWindow && !before.executionStartedAt) await setGoalTerms(goalId, { executionWindowDays: restatedWindow, dueAt: null });
  else if (restated && reading!.deadline && !restatedWindow) await setGoalTerms(goalId, { executionWindowDays: null });
  if (terms.outcome !== undefined || terms.dueAt !== undefined) await setGoalTerms(goalId, terms);
  let target: GoalTarget | null = null;
  if (restated) {
    const set = await setTarget({
      goal: (await getWorkstream(goalId))!,
      ...restated,
      projectId: targetProject!,
      resources: before.target?.resources ?? null,
      now,
      actorRef,
    });
    if (!set.ok) return { ok: false, reason: `The words changed, but the target was refused: ${set.reason}`, consequence: 'The new words are stored; the target is as it was.' };
    target = set.target;
  }
  const pursuing = (await listLinks(goalId)).filter((one) => one.relation === 'PURSUES');
  await recordWorkstreamEvent({
    workstreamId: goalId,
    kind: 'GOAL_OBJECTIVE_CHANGED',
    summary: 'The objective changed. What it replaced is kept here.',
    detail: {
      before: { intent: before.intent, outcome: before.outcome, dueAt: before.dueAt, target: before.target },
      after: { ...input, ...(terms.dueAt ? { dueAt: terms.dueAt } : {}), ...(target ? { target, recurring: reading!.recurring } : {}) },
      stillPursuing: pursuing.map((one) => `${one.kind}:${one.ref}`),
    },
    actorRef,
  });
  return {
    ok: true,
    reason: null,
    consequence: pursuing.length
      ? `${pursuing.length} piece(s) of work were started under the previous objective and keep going. Supersede any link that no longer serves the new one; its row and its history stay.`
      : 'No work was linked yet, so nothing was started under the previous objective.',
  };
}

/**
 * Declare that this goal cannot finish before another one does — the one writer
 * of that decision. The cycle rule walks what the other goal depends on,
 * transitively, over live DEPENDS_ON links, and refuses when it reaches this
 * goal: goals waiting on each other would hold each other's bins for ever.
 * A refusal writes nothing. Authorization stays with the caller.
 */
export async function setDependency(
  goalId: string,
  otherGoalId: string,
  by: { actorRef: string; userId: string },
): Promise<DecisionResult & { link?: WorkstreamLink }> {
  if (otherGoalId === goalId) {
    return { ok: false, reason: 'A goal cannot depend on itself.', consequence: 'Nothing changed.' };
  }
  const goal = await getWorkstream(goalId);
  if (!goal) return { ok: false, reason: 'No such goal.', consequence: 'Nothing changed.' };
  const other = await getWorkstream(otherGoalId);
  if (!other) return { ok: false, reason: 'No such goal to depend on.', consequence: 'Nothing changed.' };

  const seen = new Set<string>();
  const queue = [other.id];
  while (queue.length) {
    const next = queue.shift()!;
    if (next === goal.id) {
      return { ok: false, reason: 'That would make the two goals wait on each other for ever.', consequence: 'Nothing changed.' };
    }
    if (seen.has(next)) continue;
    seen.add(next);
    for (const link of await listLinks(next)) {
      if (link.kind === 'WORKSTREAM' && link.relation === 'DEPENDS_ON') queue.push(link.ref);
    }
  }

  const link = await linkWorkstream({
    workstreamId: goal.id,
    kind: 'WORKSTREAM',
    ref: other.id,
    relation: 'DEPENDS_ON',
    label: other.title,
    recordedBy: 'PERSON',
    recordedByUserId: by.userId,
  });
  await recordWorkstreamEvent({
    workstreamId: goal.id,
    kind: 'GOAL_DEPENDENCY_SET',
    summary: `Waits on "${other.title}" until it completes.`,
    detail: { dependsOn: other.id, linkId: link.id },
    actorRef: by.actorRef,
  });
  return {
    ok: true,
    reason: null,
    consequence:
      'Until that goal completes, Brain holds this goal’s live bins so capacity goes to work that can move; it releases them on the first tick after the other goal completes.',
    link,
  };
}
