/**
 * The question each kernel round actually asks.
 *
 * ---------------------------------------------------------------------------
 * A subject is a path, never a leaf
 * ---------------------------------------------------------------------------
 *
 * "Finishing" is not a researchable subject; "Animation and anime production →
 * TV animation → finishing" is. A question composed from a node's own name
 * alone would be the scope defect §25 records arriving through a foreign key
 * instead of through prose — a worker would research a real subject correctly
 * and answer a different question. So every question below carries the whole
 * path from the root.
 *
 * ---------------------------------------------------------------------------
 * The template is fixed, and the subject is what varies
 * ---------------------------------------------------------------------------
 *
 * `launch()` treats one specification as researchable once, so a question that
 * differed per sprint for the same subject would relaunch work already done.
 * The sprint's objective is carried as *context* — it says which findings are
 * worth reporting — and it can widen nothing: the envelope, the evidence gate
 * and the source classes are all the compiler's.
 *
 * ---------------------------------------------------------------------------
 * The bootstrap names systems to consult, never sectors
 * ---------------------------------------------------------------------------
 *
 * This is the whole of why there is no list of industries in this codebase.
 * Naming NAICS, ISIC, SIC and GICS is naming *sources* — the same thing
 * `proposedSources` already does — and the sectors arrive as claims that
 * cleared the evidence gate. A constant holding them would answer the question
 * the kernel exists to ask, and would be wrong about every economy the
 * classification systems have revised since somebody typed it.
 */
import { sprintGoalLine } from '../../domain/operatingModel.ts';
import { carriedGapsSentence, marketSentence } from '../../domain/discoveryDeepening.ts';
import { SEARCH_BUCKETS, type SearchBucket } from '../cash/discovery.ts';
import type { CashOpportunity } from '../../domain/types.ts';

/**
 * The context line a kernel question carries when no sprint asked it.
 *
 * W-1 (docs/INTELLIGENCE-RECOVERY-2026-11-14.md): every question used to say
 * "this is for a short cash sprint", so a map grown under the standing research
 * grant was still biased toward thirty-day cash. Understanding the economy is
 * not executing in it (§39), so this line names no operating constraint, no
 * industry and no geography: the subject and the classification systems decide
 * those, never a default here.
 */
export const STANDING_CONTEXT_LINE =
  "This is for Brain's standing map of the economy, asked with no cash sprint or goal behind " +
  'it: report what is true of the subject in every country and region where it differs, ' +
  'including what does not pay quickly, and say plainly what no source establishes.';

/**
 * The context a question carries: the sprint's goal while a sprint asked it,
 * the neutral standing line when the standing research grant did.
 */
export function contextLine(objective: string | null | undefined, lead?: string): string {
  const goal = (objective ?? '').trim();
  if (!goal) return STANDING_CONTEXT_LINE;
  return lead === undefined ? sprintGoalLine(goal) : sprintGoalLine(goal, lead);
}

/**
 * What a standing opening search asks, beside its mechanism (GB2): where money
 * is made in the subject, by whom and from whom, through any mechanism and in
 * any market. It names no goal's target, deadline or limit, because none asked
 * it; an opening it finds belongs to the Brain's shared frontier (§34).
 */
export const STANDING_SCAN_LINE =
  'Report where money is actually made in this subject — who pays whom, for what, at what published price — ' +
  'through any mechanism and in any country or region, whether or not it pays quickly, ' +
  'each with the source that establishes it.';

export const BOOTSTRAP_TITLE ='Which industries the economy is actually divided into';

export const BOOTSTRAP_QUESTION =
  'Which top-level sectors and major industries do the authoritative industry classification ' +
  'systems declare — NAICS, ISIC, SIC, GICS and the national statistical agencies that ' +
  'publish their own — naming each one as the system itself names it, saying which system ' +
  'declares it, and reporting where two systems divide the same activity differently rather ' +
  'than reconciling them?';

export function bootstrapQuestion(objective: string | null, round: number, retry = false): string {
  const parts = [
    BOOTSTRAP_QUESTION,
    contextLine(objective, 'This is the starting map for'),
    'Declare every sector you establish with structural_finding set to SUB_INDUSTRY and ' +
      "structural_subject set to that sector's own name. A sector described in prose and not " +
      'declared does not reach the map.',
  ];
  if (round > 1 && !retry) {
    parts.push(
      `This is asking ${round - 1 === 1 ? 'again' : `round ${round}`} — report what the ` +
        'classification systems have revised, added or retired since, and say so plainly ' +
        'where nothing has changed.',
    );
  }
  return parts.join(' ');
}

export function mapTitle(path: readonly string[]): string {
  return `What sits underneath ${path[path.length - 1] ?? 'this subject'}`;
}

export function mapQuestion(input: {
  path: readonly string[];
  objective: string | null;
  round: number;
  childrenSoFar: number;
  /**
   * The buyer types under this subject no observed unit economic prices yet
   * (F3): named, the question asks what they pay; empty, it asks for whichever
   * buyers research finds; absent, every buyer here is priced and it asks nothing.
   */
  unpricedBuyers?: readonly string[] | null;
}): string {
  const subject = input.path.join(' → ');
  const parts = [
    `How is ${subject} actually put together — which narrower industries does it contain, ` +
      'what are the stages of producing and delivering in it, which kinds of organisation pay ' +
      'for work in it, who or what actually performs that work, how does money change hands ' +
      'and on what cycle, and where is supply constrained?',
    contextLine(input.objective),
    'Declare every level you establish on its claim: structural_finding set to the kind it is ' +
      "and structural_subject set to that subject's own name.",
  ];
  if (input.unpricedBuyers) parts.push(unitEconomicsAsk(input.unpricedBuyers));
  if (input.round > 1 || input.childrenSoFar > 0) {
    parts.push(
      `Brain already holds ${input.childrenSoFar} subject` +
        (input.childrenSoFar === 1 ? '' : 's') +
        ' underneath this one. Report what those do not cover rather than restating them.',
    );
  }
  return parts.join(' ');
}

/**
 * The unit-economics request a question carries where a subject's buyers are
 * unpriced (F3, 2026-11-15). The vocabulary lived only in the tool
 * description, so no kernel question ever asked for it and no construction
 * fact was filed on production. It names the fact keys a construction prices
 * from, asks for the figure as a declared field, and says an unpublished
 * figure is reported as unknown — never estimated.
 */
export function unitEconomicsAsk(buyers: readonly string[]): string {
  const named = buyers.slice(0, 6).map((one) => `"${clip(one, 60)}"`);
  const who = named.length > 0 ? `each of ${named.join(', ')}` : 'each kind of organisation you find paying here';
  return (
    `Brain holds no observed price for ${who}. Where a source publishes what such a buyer pays per unit ` +
    'of work, what an independent operator accepts per unit, or how many units one account buys a month, ' +
    'declare it on its claim: structural_finding UNIT_ECONOMIC, structural_subject the fact key ' +
    '(price_per_unit, contractor_rate_per_unit or account_units_per_month), structural_qualifier the ' +
    "buyer type's name, and structural_amount_cents the figure in hundredths of its unit. Where no " +
    'source publishes one, say so — an unpublished figure stays unknown, never estimated.'
  );
}

export function scanTitle(bucket: SearchBucket, path: readonly string[]): string {
  return `${bucket.title} — in ${path[path.length - 1] ?? 'this subject'}`;
}

/**
 * A mechanism question, at last with somewhere to point it.
 *
 * The bucket's own sentence is unchanged and carries the scope in front of it.
 * That ordering matters: the bucket says what kind of opening to look for and
 * the subject says where, and a question that buried the subject at the end
 * would be answered about the economy at large — which is what the ten buckets
 * did before this axis existed, and why production discovery returned
 * transcription rates beside ticket resale beside sneakers.
 */
export function scanQuestion(input: {
  bucket: SearchBucket;
  path: readonly string[];
  objective: string | null;
  round: number;
  foundSoFar: number;
  /** The market the subject's own words name (`marketCodeIn`), or null: then every market. */
  market?: { code: string; label: string } | null;
  /** What the previous round's packet left unresolved, carried verbatim (GB2 deepening). */
  gaps?: readonly string[];
}): string {
  const subject = input.path.join(' → ');
  const parts = [
    `Within ${subject}: ${input.bucket.question}`,
    contextLine(input.objective),
  ];
  // Under the standing grant the question names no goal, target or limit: only where money is made.
  if (!(input.objective ?? '').trim()) parts.push(STANDING_SCAN_LINE);
  if (input.market || !(input.objective ?? '').trim()) parts.push(marketSentence(input.market?.code ?? null, input.market?.label ?? null));
  const carried = carriedGapsSentence(input.gaps ?? []);
  if (carried) {
    parts.push(
      carried,
      'Use relevant sources regardless of publication date to resolve these gaps. State the period each source ' +
        'establishes and flag any evidence that supersedes it.',
    );
  }
  if (input.round > 1) {
    parts.push(
      `Brain has asked this of this subject ${input.round - 1} time` +
        (input.round === 2 ? '' : 's') +
        ` before and filed ${input.foundSoFar} opening` +
        (input.foundSoFar === 1 ? '' : 's') + '.',
    );
    if (!carried) parts.push('Report what has been published since, and say so plainly where nothing has.');
  }
  return parts.join(' ');
}

export function capitalTitle(opportunity: CashOpportunity): string {
  return `What capital "${clip(opportunity.title, 70)}" actually requires`;
}

/**
 * The capital question, with the opening quoted into it.
 *
 * `validationQuestion` does the same thing for the deep dive and for the same
 * reason: a broad question about how an industry is financed has no single
 * answer, and one about *this* transaction does. What the opening's own source
 * said is carried in, because the requirements follow from what is actually
 * being supplied rather than from the industry in general.
 */
export function capitalQuestion(input: {
  opportunity: CashOpportunity;
  path: readonly string[];
  objective: string | null;
}): string {
  const where = input.path.length > 0 ? input.path.join(' → ') : (input.opportunity.industry ?? '');
  const parts = [
    `What owner capital does this opening actually require, requirement by requirement, and ` +
      `which published practices in its industry remove, defer or shift each one: ` +
      `"${clip(input.opportunity.title, 240)}"?`,
  ];
  if (input.opportunity.buyingSignal) {
    parts.push(`The published evidence it rests on says: "${clip(input.opportunity.buyingSignal, 400)}"`);
  }
  if (where) parts.push(`It sits in ${where}.`);
  parts.push(
    contextLine(input.objective),
    'Take the requirements apart rather than reporting a headline startup cost. Declare each ' +
      'requirement with structural_finding set to CAPITAL_REQUIREMENT and each structure with ' +
      'CAPITAL_RESTRUCTURING naming the requirement it answers. Where no source publishes an ' +
      'amount, say so — an unknown amount is recorded as unknown, never as a small one.',
  );
  return parts.join(' ');
}

export function transferTitle(precedent: CashOpportunity, path: readonly string[]): string {
  return `Would ${clip(path[path.length - 1] ?? 'these buyers', 60)} pay the way "${clip(precedent.title, 60)}" does`;
}

/**
 * The §82 transfer, as a question (W-8): a design a held opening shows working,
 * carried to a different buyer population on the map.
 *
 * It is a hypothesis Brain constructed, never a fact, and the question says so:
 * the precedent establishes the design for its own buyers only, and every
 * material difference between them and these is named as something research
 * must bridge with a source or report as unbridged.
 */
export function transferQuestion(input: {
  precedent: CashOpportunity;
  design: string;
  position: string;
  differences: readonly string[];
  path: readonly string[];
  objective: string | null;
}): string {
  const payer = input.precedent.payer ? `"${clip(input.precedent.payer, 80)}"` : 'its buyers';
  return [
    `Brain holds a published precedent: "${clip(input.precedent.title, 200)}", where ${payer} pay for an arrangement designed as: ${clip(input.design, 300)} (as a commercial position: ${input.position}).`,
    `It is a hypothesis, not an established fact, that the same design works for a different buyer population: ${input.path.join(' → ')}.`,
    'Establish whether these buyers actually pay for something arranged this way, who would supply it, and on what terms.',
    `The precedent establishes nothing about these buyers on these material differences, each of which must be bridged: ${input.differences.join(', ')} — for each, report a source on how these buyers differ from the precedent's, or say plainly that none was found.`,
    contextLine(input.objective),
    'Where no source shows these buyers pay for it, say so plainly — that refutes the transfer and is a useful answer.',
  ].join(' ');
}

/** The bucket a scan round names, or null where the round names none. */
export function bucketById(bucketId: string | null): SearchBucket | null {
  if (!bucketId) return null;
  return SEARCH_BUCKETS.find((one) => one.id === bucketId) ?? null;
}

function clip(text: string, max: number): string {
  const tidy = text.replace(/\s+/g, ' ').trim();
  if (tidy.length <= max) return tidy;
  const cut = tidy.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trim()}…`;
}
