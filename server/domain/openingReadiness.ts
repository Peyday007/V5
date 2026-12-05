/**
 * What "ready" means for an opening, stage by stage (research-system release 04, F-05).
 *
 * The audit found an opening handed to planning READY with five links resting on ESTIMATE and `unknown: []`: the
 * gate (`markReady`) asked for a four-item card and a tier, and nothing said which of its answers were established and
 * which were Brain's own estimates. ESTABLISHED, ESTIMATE and UNKNOWN are kept distinct here, and the stage follows:
 *
 *  - EXPLORATORY — the opening may enter exploratory planning. Its core links may still rest on estimates or be
 *    unknown; each one is listed, so a plan built on it carries them as unknowns (a CONDITIONAL plan, a test).
 *    Uncertainty does not have to vanish before research hands useful work to planning.
 *  - SUPPORTED — every core link (payer, offer and price, fulfilment, payment) is established by evidence (a sourced
 *    fact) or by a decision a person recorded. Only then may an opening be presented as supported or executable.
 *
 * An opening is never SUPPORTED while a core link rests on an ESTIMATE, and never while its established direct cost
 * per deal is at or above its established price: every deal it adds loses money, which the planner refuses from every
 * combination (`portfolio.ts`), so presenting it to planning as supported hands over a chain planning cannot use
 * (independent evaluation, 2026-12-05: cop_239bf8e5 SUPPORTED at a direct cost of 37 against a price of 5). The
 * caller reads the card's figures (`unitLoss` in engineCard.ts) and passes the reason; an unknown cost or price is no
 * reason and changes nothing (invariant 39). Pure.
 */
/** The plan-revision chain links (`CHAIN_LINKS` in `sessionPlanning.ts`) a core link maps onto. */
type ChainLink = 'REACHABLE_BUYER' | 'OFFER_AND_PRICE' | 'FULFILMENT' | 'SETTLES_IN_TIME' | 'ECONOMICS';

export type LinkEvidence = 'ESTABLISHED' | 'ESTIMATE' | 'UNKNOWN';
export type ReadinessStage = 'EXPLORATORY' | 'SUPPORTED';

/** The links a buyer paying for a delivered offer rests on: who pays, for what at what price, who delivers, how money arrives. */
export const CORE_LINKS = ['PAYER', 'OFFER_AND_PRICE', 'FULFILMENT', 'PAYMENT'] as const;
export type CoreLink = (typeof CORE_LINKS)[number];

/**
 * What each core link is read from: every group must hold, and a group holds on its strongest field. An OWN_CHOICE
 * group is something Brain decides rather than finds — what it offers — so Brain's own answer establishes it; whether
 * buyers pay that price is a fact about the world, established by the price or by evidence of what buyers pay.
 */
export const CORE_LINK_FIELDS: Readonly<Record<CoreLink, ReadonlyArray<{ fields: readonly string[]; ownChoice?: boolean }>>> = {
  PAYER: [{ fields: ['payer'] }],
  OFFER_AND_PRICE: [{ fields: ['offer'], ownChoice: true }, { fields: ['price', 'revenueRange'] }],
  FULFILMENT: [{ fields: ['fulfillment', 'delivery'] }],
  PAYMENT: [{ fields: ['cashDates', 'timeToFirstCash'] }],
};

/** The plan-revision chain link (`CHAIN_LINKS`) a core link stands for, so a revision can carry it as missing. */
export const CORE_CHAIN_LINK: Readonly<Record<CoreLink, ChainLink>> = {
  PAYER: 'REACHABLE_BUYER',
  OFFER_AND_PRICE: 'OFFER_AND_PRICE',
  FULFILMENT: 'FULFILMENT',
  PAYMENT: 'SETTLES_IN_TIME',
};

export interface OpeningReadiness {
  stage: ReadinessStage;
  links: { link: CoreLink; evidence: LinkEvidence; fields: string[] }[];
  /** Core links resting on an estimate: unknowns to a plan, never established. */
  estimates: CoreLink[];
  /** Core links nobody has answered. */
  unknowns: CoreLink[];
  /** Why each deal loses money on established figures (the plan's ECONOMICS link fails), or null. */
  losesMoney?: string | null;
  /** One line a person reads. */
  summary: string;
}

/**
 * The evidence one card entry carries. Accepts the engine card's kinds (FACT / ESTIMATE / DECISION / UNKNOWN) and the
 * card-fact kinds they are read from (EVIDENCE / RECOMMENDATION / DECISION).
 */
export function entryEvidence(kind: string | null | undefined, answered: boolean): LinkEvidence {
  if (!answered) return 'UNKNOWN';
  switch (kind) {
    case 'FACT':
    case 'EVIDENCE':
    case 'DECISION':
      return 'ESTABLISHED';
    case 'ESTIMATE':
    case 'RECOMMENDATION':
      return 'ESTIMATE';
    default:
      return 'UNKNOWN';
  }
}

/**
 * The stage an opening's card supports. `entries` are its card entries (`cashEngineCard(...).entries`, or any
 * `{ key, kind, value }`); a missing entry is UNKNOWN.
 */
export function readinessStage(entries: ReadonlyArray<{ key: string; kind: string | null; value: string | null }>, opts: { losesMoney?: string | null } = {}): OpeningReadiness {
  const byKey = new Map(entries.map((e) => [e.key, e]));
  const links = CORE_LINKS.map((link) => {
    const groups = CORE_LINK_FIELDS[link];
    const fields = groups.flatMap((g) => [...g.fields]);
    // A group holds on its strongest field; the link is its weakest group. An estimate is never promoted by an unknown.
    const groupStates = groups.map((g) => {
      const states = g.fields.map((f) => {
        const e = byKey.get(f);
        const answered = !!e && e.value !== null && String(e.value).trim() !== '';
        const s = entryEvidence(e?.kind, answered);
        return g.ownChoice && answered && s === 'ESTIMATE' ? 'ESTABLISHED' : s;
      });
      return states.includes('ESTABLISHED') ? 'ESTABLISHED' : states.includes('ESTIMATE') ? 'ESTIMATE' : 'UNKNOWN';
    });
    const evidence: LinkEvidence = groupStates.includes('UNKNOWN') ? 'UNKNOWN' : groupStates.includes('ESTIMATE') ? 'ESTIMATE' : 'ESTABLISHED';
    return { link, evidence, fields };
  });
  const estimates = links.filter((l) => l.evidence === 'ESTIMATE').map((l) => l.link);
  const unknowns = links.filter((l) => l.evidence === 'UNKNOWN').map((l) => l.link);
  const losesMoney = opts.losesMoney?.trim() ? opts.losesMoney.trim() : null;
  const stage: ReadinessStage = estimates.length === 0 && unknowns.length === 0 && !losesMoney ? 'SUPPORTED' : 'EXPLORATORY';
  const lower = (xs: CoreLink[]) => xs.map((x) => x.toLowerCase().replace(/_/g, ' ')).join(', ');
  const summary = losesMoney
    ? `EXPLORATORY: not supported for planning — ${losesMoney}${estimates.length + unknowns.length ? `; ${[estimates.length ? `${lower(estimates)} rest${estimates.length === 1 ? 's' : ''} on an estimate` : '', unknowns.length ? `${lower(unknowns)} ${unknowns.length === 1 ? 'is' : 'are'} unknown` : ''].filter(Boolean).join('; ')}` : ''}; a plan carries its economics as unestablished until the price or the cost changes`
    : stage === 'SUPPORTED'
      ? 'SUPPORTED: payer, offer and price, fulfilment and payment are each established by evidence or a recorded decision'
      : `EXPLORATORY: ready for exploratory planning only — ${[estimates.length ? `${lower(estimates)} rest${estimates.length === 1 ? 's' : ''} on an estimate` : '', unknowns.length ? `${lower(unknowns)} ${unknowns.length === 1 ? 'is' : 'are'} unknown` : ''].filter(Boolean).join('; ')}; a plan carries ${estimates.length + unknowns.length === 1 ? 'it' : 'them'} as unknowns until evidence establishes ${estimates.length + unknowns.length === 1 ? 'it' : 'them'}`;
  return { stage, links, estimates, unknowns, ...(losesMoney ? { losesMoney } : {}), summary };
}

/** The revision chain links an EXPLORATORY opening must carry as missing: its estimated and unknown core links, and ECONOMICS when each deal loses money. */
export function unestablishedChainLinks(r: Pick<OpeningReadiness, 'estimates' | 'unknowns' | 'losesMoney'>): ChainLink[] {
  return [...new Set([...[...r.estimates, ...r.unknowns].map((l) => CORE_CHAIN_LINK[l]), ...(r.losesMoney ? (['ECONOMICS'] as const) : [])])];
}
