import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {restructureEvidenceOf as originalProducer, rowsState} from './producer.ts';
export {rowsState};
export const db=new DatabaseSync(':memory:');
const getDb=()=>({get: async (sql:string,params: any[]) => db.prepare(sql).get(...params)});
const cardFactsForProject=async(_p:string)=>[{id:'controlled',facts:['unchanged']}];
export let mode='actual';
export function setMode(m:string){mode=m;}
import {restructureEvidenceOf as afterProducer} from './producer-after.ts';
export const restructureEvidenceOf=async(p:string,g:string)=>mode==='corrected' ? afterProducer(p,g,{claimsAnsweringScope:async()=>rowsState.rows}) : originalProducer(p,g);
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

export const PLAN_REFRESH_MS = 30 * 60_000;
export const PLAN_EVIDENCE_FLOOR_MS = 2 * 60_000;
export async function planInputsFingerprint(projectId: string, goalId: string, admittedClockCount?: number): Promise<string> {
  const row = await getDb().get<{ o: number | string; ou: string | null; oc: string | null; v: number | string; vu: string | null; m: number | string; g: string | null; f: number | string; fc: string | null; corrections: number | string }>(
    `SELECT (SELECT COUNT(*) FROM cash_opportunities WHERE project_id = ?) AS o,
            (SELECT MAX(updated_at) FROM cash_opportunities WHERE project_id = ?) AS ou,
            (SELECT MAX(created_at) FROM cash_opportunities WHERE project_id = ?) AS oc,
            (SELECT COUNT(*) FROM cash_value_layers WHERE project_id = ?) AS v,
            (SELECT MAX(updated_at) FROM cash_value_layers WHERE project_id = ?) AS vu,
            (SELECT COUNT(*) FROM cash_money_entries WHERE project_id = ?) AS m,
            (SELECT updated_at FROM workstreams WHERE id = ?) AS g,
            (SELECT COUNT(*) FROM construction_facts WHERE source_claim_id IS NOT NULL AND (project_id = ? OR workstream_id = ?)) AS f,
            (SELECT MAX(created_at) FROM construction_facts WHERE source_claim_id IS NOT NULL AND (project_id = ? OR workstream_id = ?)) AS fc,
            (SELECT COUNT(*) FROM workstream_events WHERE workstream_id = ? AND kind = 'FORECAST_CORRECTION') AS corrections`,
    [projectId, projectId, projectId, projectId, projectId, projectId, goalId, projectId, goalId, projectId, goalId, goalId],
  );
  // Fresh current card contents, not an aggregate maximum timestamp: an
  // in-place correction can leave both the count and max unchanged. Bypass
  // the read-scope memo so a reversal during composition remains pending.
  const cards = await cardFactsForProject(projectId);
  const cardKey = sha256(canonicalJson(cards.map(card => canonicalJson(card)).sort()));
  // Accepted scoped restructuring claims can move the portfolio without
  // changing any opening, card, construction fact or money row. Reuse the
  // actual admitted projection; withdrawals and corrections count too.
  const restructuring = await restructureEvidenceOf(projectId, goalId);
  const funding = [...new Set([...restructuring].flatMap(([openingId, answers]) =>
    answers.map(a => canonicalJson([openingId, a.mechanism, a.claimId, a.sourceUrl, a.basis, a.share ?? null, a.termDays ?? null]))))].sort();
  const fundingKey = sha256(canonicalJson(funding));
  // The tick already read the exact ledger scope as of its decision clock.
  // A future occurrence becoming admitted is evidence even if the project
  // row count and the goal's own metric are unchanged (e.g. cost on settled
  // cash). Its observed count belongs to the before-reading evidence, not
  // a new independent scan; the next tick takes afresh from the same reader.
  return [row?.o, row?.ou, row?.oc, row?.v, row?.vu, row?.m, row?.g, row?.f, row?.fc, cards.length, cardKey, fundingKey, row?.corrections,
    ...(admittedClockCount === undefined ? [] : [admittedClockCount])].map((one) => String(one ?? '')).join('|');
}

/**
 * The parts of `planInputsFingerprint` only arriving evidence moves: the
 * project's opening count and the newest opening's `created_at` (positions 0
 * and 2), the append-only project money entry count (position 5), and the count and newest `created_at` of construction facts filed
 * from research claims (positions 7 and 8), and the admitted scoped funding
 * set (position 11), and the goal's append-only forecast correction event count (position 12). The pass cannot consume an arrival, correction or
 * withdrawal that comes while the reading is running.
 *
 * Before 2026-11-17 the fingerprint saw only openings, value layers, money and
 * the goal row, so a research claim that became a construction fact or a card
 * fact — what `construct.ts` builds the plan from — never moved it, and
 * accepted research waited out the half-hour refresh (or, on a goal held
 * NOT_SUPPORTED, was never read at all): production's runpod-report on
 * 04b754ce traced 5 accepted goal claims with "no plan evaluation since".
 */
// Money receipts (5), current card content (9/10), admitted restructuring (11)
// and durable correction notes (12), plus clock-admitted money (13), can move
// between reads.
const ARRIVAL_PARTS = new Set([0, 2, 5, 7, 8, 9, 10, 11, 12, 13]);

/**
 * The inputs a reading was actually taken over. Pure.
 *
 * Reading a plan runs a scenario and is slow, and an opening harvested while it
 * runs is not in the model the reading used. So what a new opening moves (its
 * count and newest `created_at`) comes from `before`, taken before the read,
 * and an opening filed during the read still reads as new evidence on the next
 * pass instead of waiting out the half-hour. What the pass's own writes move
 * (the openings' and value layers' `updated_at`, the goal
 * row) comes from `after`, taken once the pass is over, so the plan's own
 * research on its openings never causes a perpetual re-read. Duplicate or late
 * triggers stay bounded by the evidence floor and the one scenario slot.
 */
export function inputsTakenOver(before: string, after: string): string {
  const b = before.split('|');
  const a = after.split('|');
  if (b.length !== a.length) return after;
  /*
   * There is one rule for what counts as an arrival, and no exception for the
   * pass's own rounds: a round opened by `widenGoalSearch` files nothing during
   * the pass (its openings are harvested fragment by fragment once research is
   * gated, in a later tick), so every opening it finds arrives after the
   * reading and is evidence that reading never saw.
   */
  return a.map((part, i) => (ARRIVAL_PARTS.has(i) ? b[i]! : part)).join('|');
}

/**
 * Whether a goal's plan is due now. Pure. Never read: due. Past the half-hour:
 * due. Inside it: due once the floor has passed and the inputs differ from the
 * ones the last reading was taken over (unknown after a restart counts as
 * different, which costs one early read).
 */
export function planDue(input: { now: number; since: number; inputs: string | null; lastInputs: string | undefined }): 'FIRST' | 'REFRESH' | 'EVIDENCE' | null {
  if (!input.since) return 'FIRST';
  const age = input.now - input.since;
  if (age >= PLAN_REFRESH_MS) return 'REFRESH';
  if (age >= PLAN_EVIDENCE_FLOOR_MS && input.inputs !== null && input.inputs !== input.lastInputs) return 'EVIDENCE';
  return null;
}

/**
 * Goals a repair has just unblocked: their next pass reads the plan and widens
 * the search at once, instead of waiting out the half-hour refresh. Set by the
 * improvement loop when a goal's capability check clears a gap (§88), so a
 * released repair resumes the goal on the next tick with nobody asking.
 */

export async function attach(projectId:string,id:string, openings:any[]){const target={projectId},goal={id};
    // An unavailable projection is not an empty answer set. Let the existing
    // plan reader degrade/retry rather than publish and consume a false hold.
    const answered = await restructureEvidenceOf(target.projectId, goal.id);
    const withAnswers = (one: PlannedOpening): PlannedOpening => {
      const evidence = answered.get(one.opportunity.id);
      return evidence?.length ? { ...one, restructureEvidence: evidence } : one;
    };
return openings.map(withAnswers);
}
export async function nativeHeldDue(now:Date,since:number,lastInputsValue:string){const id='g',projectId='p',admittedClockCount=0,busy=false;const repairedGoals=new Map(),floorRequests=new Map(),lastReadings=new Map([[id,{acceptance:{status:'NOT_SUPPORTED'}}]]),lastInputs=new Map([[id,lastInputsValue]]);
      const fingerprint = async (): Promise<string | null> => (projectId ? planInputsFingerprint(projectId, id, admittedClockCount) : null);
      const inputs = since && now.getTime() - since >= PLAN_EVIDENCE_FLOOR_MS && now.getTime() - since < PLAN_REFRESH_MS ? await fingerprint() : null;
      const repaired = repairedGoals.get(id);
      const floor = floorRequests.get(id);
      let due = busy
        ? null
        : repaired !== undefined
          ? 'REPAIRED'
          : (planDue({ now: now.getTime(), since, inputs, lastInputs: lastInputs.get(id) }) ?? (floor !== undefined && !lastReadings.has(id) ? 'FLOOR' : null));
      // A goal arithmetic rules out (C-10) is not re-read on the clock alone: only a change to its terms or inputs can change that.
      const held = lastReadings.get(id);
      if (due === 'REFRESH' && held?.acceptance.status === 'NOT_SUPPORTED' && projectId && (await fingerprint()) === lastInputs.get(id)) due = null;
return due;
}
