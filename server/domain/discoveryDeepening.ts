/**
 * Progressive deepening of discovery (GB2), as pure rules both askers read:
 * the industry kernel's opening searches (`industry/allocate.ts`) and a goal's
 * lens rotation (`cash/discovery.ts` `openGoalDiscovery`).
 *
 * Production, 2026-12-05: across three goals, 122 industry rounds and not one
 * round 2; 112 finished with unresolved gaps and nothing carried them. A
 * least-asked rotation over a hundred lenses with three live rounds reaches a
 * lens again only after every other lens has been asked, so what one round
 * found was never followed and what it left open was never asked.
 *
 * - **A subject that paid off, or left something open, is asked next.** Its
 *   last round finished (HARVESTED) and filed an opening, or its packet left a
 *   mandatory requirement unresolved. It ranks ahead of every subject never
 *   asked, and a gap round's next question carries what was left open.
 * - **Among those, by yield, not by rotation.** The order is the measured
 *   reading `cash/discoveryYield.ts` already derives (`yieldBalance`): a way of
 *   looking that has produced an opening with a known payer first, then by
 *   useful openings and openings filed.
 * - **Breadth is still reserved.** One pick in four still goes to the
 *   least-explored subject (the kernel's `EXPLORE_EVERY`), so deepening cannot
 *   starve the search of new ground.
 */

/**
 * One pick in this many keeps the plain rotation, so deepening never starves
 * breadth: the same share the kernel reserves for exploration (`EXPLORE_EVERY`).
 */
export const DEEPEN_BREADTH_EVERY = 4;

/** What a subject's last settled round said, for the deepening rule. */
export interface LastRound {
  state: 'OPEN' | 'HARVESTED' | 'ABANDONED';
  found: number | null;
}

/**
 * How many rounds of one question may carry a gap forward. A requirement no
 * source answers in three askings is reported as unanswered, and the subject
 * goes back to the ordinary order rather than holding the head of the queue
 * for ever — a dead end is a watch, not a verdict (§65), and not a loop either.
 */
export const MAX_GAP_ROUNDS = 3;

/** Whether a subject is deepened next: its last round finished and filed something, or left a gap. */
export function deepens(last: LastRound | null | undefined, gaps: readonly string[] = []): boolean {
  if (!last || last.state !== 'HARVESTED') return false;
  return (last.found ?? 0) > 0 || gaps.length > 0;
}

/** The gaps a round may carry forward: none once its question has been asked `MAX_GAP_ROUNDS` times. */
export function carriedGaps(round: number, gaps: readonly string[]): string[] {
  return round < MAX_GAP_ROUNDS ? [...gaps] : [];
}

/** Keep a standing gap until the same requirement has survived three harvested investigations. */
export function standingCarriedGaps(
  current: readonly string[],
  previous: readonly (readonly string[])[],
): string[] {
  if (previous.length < MAX_GAP_ROUNDS - 1) return [...current];
  const identity = (gap: string) => gap.replace(/\s+/g, ' ').trim().toLowerCase();
  const previousKeys = previous.map((gaps) => new Set(gaps.map(identity)));
  return current.filter((gap) => {
    const key = identity(gap);
    return !previousKeys.every((keys) => keys.has(key));
  });
}

/** The yield of one way of looking, as `discoveryYield` counts it. */
export interface SubjectYield {
  openings: number;
  useful: number;
}

/**
 * The order of two subjects by what they are worth asking next, lower first:
 * a deepened subject before any other, then — between two deepened subjects,
 * and only there — the one whose way of looking has yielded (`exploit`), then
 * more useful openings, then more openings. Two subjects neither of which
 * deepens are left to the caller's own order (0), so breadth keeps its rotation.
 */
export function deepeningOrder(
  a: { deepens: boolean; exploit: boolean; yield: SubjectYield | null },
  b: { deepens: boolean; exploit: boolean; yield: SubjectYield | null },
): number {
  if (a.deepens !== b.deepens) return a.deepens ? -1 : 1;
  if (!a.deepens) return 0;
  if (a.exploit !== b.exploit) return a.exploit ? -1 : 1;
  return (b.yield?.useful ?? 0) - (a.yield?.useful ?? 0) || (b.yield?.openings ?? 0) - (a.yield?.openings ?? 0);
}

/** At most this many gaps are carried into one question: the first ones the packet listed. */
export const MAX_CARRIED_GAPS = 6;

/**
 * The sentence a deepening round's question carries: what the previous round's
 * packet left unresolved, verbatim, to be answered first. Empty when nothing
 * was left open.
 */
export function carriedGapsSentence(gaps: readonly string[]): string {
  const list = gaps.map((one) => one.replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, MAX_CARRIED_GAPS);
  if (list.length === 0) return '';
  return (
    `The previous round of this question left ${list.length === 1 ? 'this mandatory requirement' : 'these mandatory requirements'} ` +
    `unresolved, so answer ${list.length === 1 ? 'it' : 'them'} first, with sources, or say plainly that no source establishes ` +
    `${list.length === 1 ? 'it' : 'them'}: ${list.map((one, index) => `(${index + 1}) ${one.slice(0, 300)}`).join(' ')}`
  );
}

/**
 * The sentence naming the market a subject's own words state, or every market
 * when they state none. Never a default country (GB2 finding 5).
 */
export function marketSentence(code: string | null, label: string | null): string {
  if (!code) {
    return 'No market is stated for this subject: report where money is made in it in any country or region, naming the market each finding is about.';
  }
  return (
    `The subject names a market: ${label ?? code} (${code}). Report what is true there first, naming the market each finding is ` +
    'about, and then any other country or region where the same money is made differently.'
  );
}
