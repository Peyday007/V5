/**
 * How this operation runs: online, with AI and software doing the work, and
 * the owner doing no physical work. A standing rule of the whole Brain, not one
 * goal's instruction (owner, 2026-11-02: "I DO NOT WANT TO PERFORM PHYSICAL
 * WORK … This must become a permanent rule throughout Brain").
 *
 * It decides three things everywhere an opening is found, researched,
 * constructed, qualified, ranked or planned:
 *
 * 1. The owner never travels, delivers, distributes, meets customers, performs
 *    a service or manages a physical operation.
 * 2. Physical work is still in scope when an independent supplier or
 *    subcontractor performs it and the arrangement is coordinated online —
 *    brokering physical services remotely is a business this rule keeps.
 * 3. Geography is a business variable. No market is preferred because the
 *    owner lives near it; markets are chosen on demand, margin, fulfilment
 *    access, cash timing, competition and how much can be automated.
 *
 * The reading is made from an opening's own words and its recorded fulfiller,
 * by matching, never by a model deciding what somebody meant — the same
 * discipline `cash/exclusions.ts` keeps. An opening it cannot classify is
 * UNKNOWN, which is a question, never a pass and never a refusal
 * (invariant 39).
 */

/** The rule as research questions state it. Kept clear of `CASH_FORBIDDEN_ACTIONS`. */
export const OPERATING_MODEL_SENTENCE =
  'This operation is run entirely online, with AI and software doing as much of the work as ' +
  'possible: the owner does no physical work — no travel, no deliveries, no distributing ' +
  'anything, no meeting customers, no performing a service and no running a physical ' +
  'operation. Work that is physical is still in scope when an independent supplier or ' +
  'subcontractor performs it and this operation coordinates it remotely, as a broker, ' +
  'referrer or subcontracting coordinator. Look in every country and region: where the ' +
  'buyers are is a business choice made on demand, margin, fulfilment access, how fast money ' +
  'settles, competition and how much can be automated — never on where the owner lives.';

/**
 * Words that describe the operator's own physical actions — being somewhere,
 * handing something out, shipping goods it holds. Unbrokered, these are owner
 * work and the opening is ruled out.
 */
const OWNER_PHYSICAL = new RegExp(
  [
    'door[- ]?hang(?:er|ers|ing)',
    'flyers? (?:distribution|drop)',
    'hand(?:ing)? out (?:flyers|cards|leaflets)',
    'door[- ]to[- ]door',
    'canvass(?:ing)?',
    'in[- ]person',
    '(?:preview|local|curbside|in-store) (?:and )?pick[- ]?up',
    'pick[- ]?up (?:and|from|at) ',
    'drive to',
    'local presence',
    'physical(?:ly)? (?:present|presence|attend|deliver|inspect)',
    'pack(?:ing)? and ship',
    'deliver(?:ed|ing|y|ies)? (?:it |them )?(?:to (?:homes|houses|customers|the door|each)|door)',
    'hand[- ]deliver',
    // Reselling physical goods the operator would have to receive, hold and ship.
    'stockx',
    'goat\\.com',
    'sneakers?',
    'air jordan',
    'nike (?:dunk|kobe|air)',
    'retail arbitrage',
    'liquidation (?:pallets?|lots?|stock)',
    'pallets? of',
    'surplus (?:auction|lots?)',
    'auction lots?',
    'copart',
    'salvage (?:car|vehicle)s?',
    // Gig work the operator would do in person.
    'drivers? (?:per|for|to|who)',
    'gig (?:driver|driving|work)',
    'courier',
    'rideshare',
  ].join('|'),
  'i',
);

/**
 * Physical services a customer buys — cleaning, mowing, hauling, installs, a
 * handyman. Somebody performs them on site, and that somebody is never the
 * owner, so such an opening is a service this operation can only sell and
 * coordinate while an independent provider performs it (owner, 2026-11-07:
 * "My restriction is against ME performing physical work, not against selling
 * or brokering services fulfilled by other people"). Until research names that
 * provider the reading is UNKNOWN — a question about who performs it — and
 * never a refusal: before 2026-11-07 these words alone ruled the opening out,
 * so home-service brokerage was screened before anyone could look for the crew.
 */
const PHYSICAL_SERVICE = new RegExp(
  [
    'on[- ]site',
    'onsite',
    'haul(?:ing)?',
    '(?:light|lighting|fixture|equipment|hvac|solar|fence|flooring|cabinet|appliance|decor(?:ation)?)s? install(?:ation|ations|ing|s)?',
    'install(?:ing)? (?:the )?(?:lights|fixtures|equipment|decorations)',
    'take[- ]?down',
    'set[- ]?up and remov',
    '(?:house|home|office|gutter|leaf|leaves|window|carpet|deep|move[- ]out|post[- ]construction|pressure|power) (?:clean|wash)(?:ing|up|-up)?',
    'mow(?:ing)?',
    'lawn (?:care|service)',
    'snow (?:removal|plowing|plow)',
    'moving (?:labor|help|service)',
    'junk removal',
    'yard work',
    // Landscaping is the work; "landscape designers" and "landscape architects" are buyers who draw it (round 13).
    'landscaping',
    'landscape (?:maintenance|install(?:ation|ations|ing|s)?|work|crews?|care|services?|contract(?:s|ing|or|ors)?)',
    'handyman',
    'pest control',
    'pet (?:sitting|grooming)|dog walking',
    'repair(?:s)? (?:at|in) (?:home|the home)',
  ].join('|'),
  'i',
);

/**
 * Words that say the operator would be the one taking per-job physical work —
 * a gig a platform hands to its drivers or couriers. "Independent contractor"
 * here describes the operator's own status, not somebody it brokers to, so no
 * brokered wording rescues it (production, 2026-11-03: "DropCurb engages drivers
 * per completed pickup … as independent contractors").
 */
const OWNER_AS_GIG_WORKER =
  /\b(?:drivers? per (?:completed )?(?:pickup|delivery|job|trip)|per completed (?:pickup|delivery|job|trip)|become an? (?:driver|courier|dasher|shopper|tasker|hauler)|sign up (?:to|as an?) (?:drive|driver|courier))\b/i;

/** Words that say somebody else performs the physical part and this operation coordinates it. */
const BROKERED = new RegExp(
  [
    'broker(?:age|ed|ing|s)?',
    'referr(?:al|als|ing)',
    'refer (?:them|it|buyers|customers)',
    // A fee, never a licence: "a commissioned notary" holds a commission and brokers nothing (2026-11-24, r40).
    'commission(?!ed\\b)',
    "finder'?s fee",
    'subcontract(?:ed|or|ors|ing)?',
    'independent (?:contractor|installer|crew|supplier|provider|cleaner|mover)s?',
    'drop[- ]?ship(?:ping|ped|per|s)?',
    'supplier (?:ships|delivers|fulfils|fulfills|performs)',
    'ships? (?:direct|directly) to',
    'lead[- ]?gen(?:eration)?',
    'sell(?:ing)? (?:the )?leads',
    'leads? sold to',
    'per lead',
    'leads? (?:to|for) (?:local )?(?:contractors|installers|providers|crews|movers|cleaners|haulers)',
    'matchmak(?:ing|er)',
    'marketplace (?:fee|commission|take rate)',
    'print[- ]on[- ]demand',
    'book(?:s|ed|ing|ings)? (?:the |a |local )?(?:pros?|providers?|crews?|contractors?|cleaners?|movers?|technicians?)',
    'dispatch(?:es|ed|ing)?',
    'outsourc(?:e|es|ed|ing)',
    'white[- ]label(?:ed)?',
    'partner network',
    '(?:vetted|local|independent) (?:pros|professionals|providers|contractors|crews|technicians)',
    'connects? (?:homeowners|households|customers|clients|buyers) (?:with|to)',
    'contractor network',
    'service marketplace',
    'concierge',
    'engages? (?:independent )?(?:drivers|couriers|haulers|cleaners|movers|crews|contractors) as (?:independent )?(?:subcontractors|contractors)',
    'fulfil(?:l)?ed by (?:a|an|the|local|independent) (?:supplier|partner|vendor|contractor|printer|crew|provider)',
  ].join('|'),
  'i',
);

/** Words that say this operation arranges the work for a fee, rather than doing it. */
const COORDINATES =
  /\b(?:broker(?:age|ed|ing|s)?|referr(?:al|als|ing)|commission|finder'?s fee|subcontract(?:s|ed|ing)? (?:the |each |every )?(?:jobs?|work|orders?|deliver(?:y|ies)|pickups?|moves?)|lead[- ]?gen(?:eration)?|per lead|matchmak(?:ing|er)|marketplace (?:fee|commission|take rate)|dispatch(?:es|ed|ing)? (?:the )?(?:jobs?|orders?|pickups?|deliver(?:y|ies)) to)\b/i;

/** A recorded fulfiller that is a third party rather than the owner or Brain. */
const THIRD_PARTY_FULFILLER =
  /\b(?:contractor|subcontractor|supplier|vendor|partner|installer|crew|printer|manufacturer|wholesaler|provider|company|agency|studio|dropship)s?\b/i;
/**
 * A recorded fulfiller named as a licensed or regulated professional ("a commissioned
 * notary signing agent", "Licensed electrician (quoted)"): somebody who holds a licence
 * the owner does not claim, so a third party. Before, only business nouns (contractor,
 * supplier, company) counted, and a regulated service performed by licensed
 * professionals read as the owner's physical work and was dropped (2026-11-24, r40).
 */
const LICENSED_PARTY =
  /\b(?:licensed|licenced|commissioned|certified|registered|accredited|bonded|board[- ]certified|credentialed)\b|\b(?:notar(?:y|ies)(?: public)?|signing agents?|attorneys?|lawyers?|solicitors?|paralegals?|cpas?|accountants?|enrolled agents?|appraisers?|inspectors?|electricians?|plumbers?|surveyors?|nurses?|physicians?|pharmacists?|interpreters?|translators?|brokers?|realtors?|agents? of record)\b/i;

const OWNER_OR_BRAIN = /\b(?:brain|owner|me|myself|we|us|our team|a person|peyton)\b/i;

/**
 * The party a recorded fulfiller names, without what describes it: a
 * parenthesis, a clause after a semicolon, and "owner of …" (a possession,
 * not a person). "LumaRent Stage Systems (owner of the panels; invoiced after
 * the shoot)" is LumaRent; "BigTop Event Rentals (tent owner)" is BigTop. Read
 * whole, the description's "owner" named the goal's owner as the performer
 * (planningReliability round 11). Pure.
 */
export function fulfillerParty(named: string): string {
  const party = named.replace(/\([^)]*\)/g, ' ').split(';')[0]!.replace(/\bowner(?:'s)?\s+of\b[^,]*/gi, ' ').replace(/\s+/g, ' ').trim();
  return party || named.trim();
}

export type OperatingFit =
  /** Sold, delivered and managed online by Brain and software. */
  | { kind: 'REMOTE'; because: string }
  /** Physical work exists, and a third party performs it while this operation coordinates. */
  | { kind: 'BROKERED_PHYSICAL'; because: string }
  /** Delivering it would need the owner to do physical work. Never pursued. */
  | { kind: 'OWNER_PHYSICAL'; because: string }
  /** Nothing said either way: asked, never assumed. */
  | { kind: 'UNKNOWN'; because: string };

export interface OperatingFacts {
  title: string;
  offerScope?: string | null;
  fulfillmentOwner?: string | null;
  /** How we would be paid, where recorded. */
  captureMechanism?: string | null;
  /** What delivering it takes, where recorded. */
  delivery?: string | null;
  /** The opening's mechanism (`SUBCONTRACTED_FULFILMENT`, …), where recorded. */
  mechanism?: string | null;
  /** Anything else recorded about the economics or payment that can name a fulfiller. */
  notes?: string | null;
}

/** Mechanisms that are, by definition, somebody else performing the work this operation sells. */
const BROKERED_MECHANISMS = new Set(['SUBCONTRACTED_FULFILMENT', 'SUPPLY_DEMAND_MISMATCH', 'BROKERAGE', 'REFERRAL_FEE', 'LEAD_GENERATION', 'MARKETPLACE']);

/** Every recorded field of an opening that can say who performs it. */
export function operatingFactsOf(o: {
  title: string;
  offerScope?: string | null;
  fulfillmentOwner?: string | null;
  mechanism?: string | null;
  deliveryMethod?: string | null;
  economicsNote?: string | null;
  paymentTerms?: string | null;
}): OperatingFacts {
  return {
    title: o.title,
    offerScope: o.offerScope ?? null,
    fulfillmentOwner: o.fulfillmentOwner ?? null,
    mechanism: o.mechanism ?? null,
    delivery: o.deliveryMethod ?? null,
    notes: [o.economicsNote, o.paymentTerms].filter(Boolean).join(' \n ') || null,
  };
}

/*
 * A clause that puts work out of scope does not describe work the offer needs (2026-11-30, goal
 * wst_2e937999ee3e4a83a7bb: a remote code migration was refused as PHYSICAL because its offer said "On-site
 * devices (printers, scanners) are out of scope"). Only the clause carrying the exclusion is dropped, so a
 * physical requirement in a neighbouring clause still reads.
 */
// The exclusion must be what the clause says about its subject ("… are out of scope"), never a carve-out inside a
// clause that still names work ("all hauling, excluding hazardous waste" is hauling).
const EXCLUSION_CLAUSE = /\b(?:(?:is|are) (?:out of|outside (?:the )?) ?scope|(?:is|are) (?:excluded|not included)(?: from (?:the )?scope)?)\s*[.;]?\s*$/i;

function withoutExclusions(words: string): string {
  return words
    .split(/(?<=[.;])\s+|\n/)
    .filter((clause) => !EXCLUSION_CLAUSE.test(clause))
    .join(' \n ');
}

/** Pure: whether delivering this opening would need the owner's physical work. */
export function operatingFit(facts: OperatingFacts): OperatingFit {
  const words = withoutExclusions([facts.title, facts.offerScope, facts.captureMechanism, facts.delivery, facts.notes].filter(Boolean).join(' \n '));
  const fulfiller = facts.fulfillmentOwner?.trim() ?? '';
  const physical = words.match(OWNER_PHYSICAL)?.[0] ?? null;
  const service = words.match(PHYSICAL_SERVICE)?.[0] ?? null;
  const brokeredMechanism = facts.mechanism && BROKERED_MECHANISMS.has(facts.mechanism) ? facts.mechanism.toLowerCase().replace(/_/g, ' ') : null;
  // Words can excuse any physical part; a recorded mechanism vouches only for a service someone else performs.
  const brokeredWords = words.match(BROKERED)?.[0] ?? null;
  const brokered = brokeredWords ?? (service ? brokeredMechanism : null);
  // Who the fulfiller is reads on the party it names, never on the words describing it (`fulfillerParty`).
  const party = fulfillerParty(fulfiller);
  const ownFulfiller = fulfiller !== '' && OWNER_OR_BRAIN.test(party) && !THIRD_PARTY_FULFILLER.test(fulfiller);
  const thirdParty = fulfiller && (THIRD_PARTY_FULFILLER.test(fulfiller) || LICENSED_PARTY.test(party)) && !OWNER_OR_BRAIN.test(party);
  const gig = words.match(OWNER_AS_GIG_WORKER)?.[0] ?? null;
  /*
   * A listing that recruits drivers or movers is a gig the operator would do
   * itself. An arrangement that brokers jobs to them — a referral fee, a
   * commission, a dispatched order — is B2C logistics coordinated online. The
   * gig test ran first and ruled both out; "independent contractor" alone is
   * how a gig platform describes its own workers, so it does not count.
   */
  const coordinates = words.match(COORDINATES)?.[0] ?? null;
  if (gig && !coordinates) {
    return { kind: 'OWNER_PHYSICAL', because: `it is per-job physical work the operator would do itself ("${gig}"); the owner does no physical work` };
  }
  if (gig) {
    return { kind: 'BROKERED_PHYSICAL', because: `independent workers do the physical part ("${gig}") and this operation coordinates them online ("${coordinates}")` };
  }
  if (physical && (brokered || thirdParty)) {
    return {
      kind: 'BROKERED_PHYSICAL',
      because: `the physical part ("${physical}") is performed by ${thirdParty ? fulfiller : 'an independent party'} and coordinated online ("${brokered ?? fulfiller}")`,
    };
  }
  if (physical) {
    return {
      kind: 'OWNER_PHYSICAL',
      because: `delivering it needs physical work ("${physical}") and nothing names an independent supplier or subcontractor to perform it; the owner does no physical work`,
    };
  }
  // Named as the owner's own work it is the owner's, whatever the mechanism says.
  if (service && ownFulfiller && !brokeredWords) {
    return { kind: 'OWNER_PHYSICAL', because: `the service ("${service}") would be performed by ${fulfiller}; the owner does no physical work` };
  }
  if (service && (brokered || thirdParty)) {
    return { kind: 'BROKERED_PHYSICAL', because: `the service ("${service}") is performed by ${thirdParty ? fulfiller : 'an independent provider'} and sold and coordinated online ("${brokered ?? fulfiller}")` };
  }
  if (service) {
    return {
      kind: 'UNKNOWN',
      because: `a physical service ("${service}") that this operation can only sell and coordinate: which independent provider performs it is not yet established`,
    };
  }
  if (brokered || thirdParty) return { kind: 'BROKERED_PHYSICAL', because: `coordinated online ("${brokered ?? fulfiller}")` };
  return words.trim() ? { kind: 'REMOTE', because: 'nothing in it needs anybody physically present' } : { kind: 'UNKNOWN', because: 'nothing recorded says how it is delivered' };
}

/**
 * Whether one goal's own words offer the requester's labour or assets for that
 * goal, with the phrase that says so (integration owner, 2026-11-25: §91's
 * "the owner does no physical work" is the standing default, and §105 says a
 * goal's own constraint binds that goal). "My weekends are free", "I've got a
 * pickup truck", "I'm a photographer with my own gear and can shoot", "I can
 * give it 20 hours a week" offer it; silence never does (invariant 39), and an
 * explicit refusal ("I'm not doing any of the work") wins over any offer.
 * Matched on the words, never a model's judgment. Pure.
 */
export type OwnerLabour =
  | { offered: true; evidence: string }
  | { offered: false; refused: string | null };

const OWNER_REFUSES_LABOUR = new RegExp(
  [
    "i(?:'m| am)? not (?:doing|going to do|willing to do|able to do) (?:any|the)(?: of the)? (?:physical |manual )?work",
    "i (?:won'?t|will not|don'?t want to|do not want to|can'?t|cannot) (?:do|perform) (?:any|the)(?: of the)? (?:physical |manual )?(?:work|labou?r)",
    'no (?:physical|manual|hands[- ]on) (?:work|labou?r)',
    'without (?:me )?(?:doing|performing) (?:any|the) (?:physical |manual )?work',
    'hands[- ]off',
    'fully passive|passive(?: income)? only',
    "i (?:won'?t|will not|don'?t want to|do not want to) (?:drive|deliver|travel|meet (?:customers|clients|anyone))",
  ].join('|'),
  'i',
);

const OWNER_OFFERS_LABOUR = new RegExp(
  [
    // Free time, stated as the owner's own.
    "(?:my )?(?:weekends|evenings|mornings|afternoons|nights|saturdays|sundays)(?: are| is)? (?:free|open|available)",
    "(?:free|available) (?:on )?(?:weekends|evenings|saturdays|sundays)",
    "i (?:have|'ve got|got) (?:my )?(?:weekends|evenings) (?:free|open)",
    // Hours the owner gives the goal.
    "i (?:can|could|will|am able to|'m able to) (?:give|put|spend|devote|commit|dedicate|work)(?: it| this| in)? (?:about |around |roughly |up to |maybe )?\\d+(?:\\.\\d+)?(?:\\s*-\\s*\\d+)? ?(?:hours?|hrs?)",
    // Hours of a named activity of the owner's own ("I can fly about 20 hours a week", "I can bake 18 hours a week").
    "i (?:can|could|will|am able to|'m able to) (?!not\\b|only\\b)[a-z]+ (?:about |around |roughly |up to |maybe )?\\d+(?:\\.\\d+)?(?:\\s*-\\s*\\d+)? ?(?:hours?|hrs?) (?:a|per|each|every) (?:week|day|weekend|month)",
    "i (?:have|'ve got|got) (?:about |around |roughly |up to )?\\d+(?:\\.\\d+)? ?(?:hours?|hrs?) (?:a|per|each|every) (?:week|day|weekend|month)",
    // Work offered without a figure ("I can work pretty much all day", "I can work full time").
    "i (?:can|could|will|am able to|'m able to) work (?:pretty much |basically |just about )?(?:all day|full[- ]time|any ?time|whenever|every day|long hours|nights|weekends|evenings)",
    // Equipment or a vehicle the owner has.
    "i(?:'ve| have)? (?:got|own|have) (?:a |an |my own |our )?(?:[a-z-]+ ){0,2}(?:pickup|truck|van|car|vehicle|trailer|camera|cameras|drone|gear|equipment|tools|kitchen|studio|workshop|garage|printer|sewing machine|mower|pressure washer)s?\\b",
    'with my own (?:gear|equipment|tools|camera|truck|van|car|vehicle)',
    // A trade the owner states and offers to do.
    "i(?:'m| am) an? (?:[a-z-]+ ){0,2}(?:photographer|videographer|electrician|plumber|carpenter|mechanic|cleaner|driver|chef|cook|baker|tutor|teacher|handyman|painter|trainer|stylist|barber|landscaper|gardener|mover|musician|dj)\\b",
    "(?:and |i )can (?:shoot|film|photograph|drive|deliver|haul|clean|mow|cook|bake|install|repair|fix|teach|tutor|move|build|paint|cater)\\b",
    "i(?:'m| am) (?:happy|willing|able|ok|okay|fine|glad) to (?:do|work|drive|deliver|help|shoot|clean|meet|travel|cook|teach|install)\\b",
  ].join('|'),
  'i',
);

/**
 * The offer, completed by the hours the goal's own reading holds. An owner who
 * states hours they will give the goal ("I can work full time, 40 hours a
 * week", "working no more than 10 hours a week from home", "about 15 hours")
 * has offered their work for those hours, whatever words they used; only an
 * explicit refusal outranks it. Measured (fresh batch fm1126b, 2026-11-26): the
 * phrase reader alone missed 14 of 30 owners who stated hours, and every one of
 * them was sent the standing "the owner does no physical work" rule as a limit
 * (reviewer 3, root-cause challenge). Pure.
 */
export function ownerLabourWithHours(labour: OwnerLabour, hours: { perWeek?: number | null; total?: number | null }, words?: string | null): OwnerLabour {
  if (labour.offered || labour.refused) return labour;
  /*
   * Only hours the goal's own words give as the person's working time. A limit
   * on "owner time" or oversight ("no more than 10 hours a week of owner time")
   * is the time the owner keeps for deciding, and the standing rule that the
   * owner does no physical work still binds (§91). A target that carries hours
   * the words never state lifts nothing.
   */
  if (words !== undefined) {
    const text = (words ?? '').replace(/[’‘]/g, "'");
    if (!/\b\d+(?:\.\d+)?\s*(?:hours?|hrs?)\b|\bfull[- ]time\b/i.test(text)) return labour;
    if (/\bowner(?:'s)?\s+time\b|\bof\s+(?:the\s+)?owner'?s?\b|\boversight\b|\bsupervis|\bto\s+(?:manage|oversee|check in)\b/i.test(text)) return labour;
  }
  const perWeek = hours.perWeek ?? null;
  const total = hours.total ?? null;
  if (perWeek !== null && perWeek > 0) return { offered: true, evidence: `the owner gives this goal ${perWeek} hour(s) a week` };
  if (total !== null && total > 0) return { offered: true, evidence: `the owner gives this goal ${total} hour(s)` };
  return labour;
}

export function ownerLabourOffer(...texts: readonly (string | null | undefined)[]): OwnerLabour {
  const words = texts.filter((one): one is string => !!one && !!one.trim()).join(' \n ').replace(/[’‘]/g, "'");
  const refused = words.match(OWNER_REFUSES_LABOUR)?.[0] ?? null;
  if (refused) return { offered: false, refused };
  const offered = words.match(OWNER_OFFERS_LABOUR)?.[0] ?? null;
  return offered ? { offered: true, evidence: offered.trim() } : { offered: false, refused: null };
}

/** A goal's offer, read from its own recorded words: title, intent and the resources it was set with. Pure. */
export function goalOwnerLabour(goal: { title: string; intent?: string | null; target?: { resources: string | null } | null }): OwnerLabour {
  return ownerLabourOffer(goal.title, goal.intent, goal.target?.resources);
}

/**
 * Whether a reading rules the opening out under the standing rule. A goal
 * whose own words offer the requester's labour (`ownerLabourOffer`) lifts the
 * refusal of owner physical work for that goal alone; the goal's hours, skills
 * and capital still bind it where they are checked.
 */
export function breaksOperatingModel(fit: OperatingFit, labour: OwnerLabour | null = null): boolean {
  return fit.kind === 'OWNER_PHYSICAL' && !labour?.offered;
}

/**
 * The standing rule as one goal's prompt must state it (dec1125c p06 probe,
 * 2026-11-26). A goal whose words offer the requester's own work lifts the
 * owner-physical-work refusal for that goal (`breaksOperatingModel`), but the
 * route prompt still opened with the standing sentence — "no deliveries, no
 * performing a service" — and named the lift only afterwards. The model read
 * the standing sentence as the owner's own refusals ("refusals": ["no physical
 * work", "no deliveries", …]) and proposed online-only routes for a person who
 * had offered 15 hours of their own work. The prompt now says what the code
 * enforces: the offer replaces the refusal instead of contradicting it, and
 * work that needs no stated skill or asset is the owner's to do. Pure.
 */
export function operatingModelSentenceFor(labour: OwnerLabour | null): string {
  if (!labour?.offered) return OPERATING_MODEL_SENTENCE;
  return (
    `For this goal the owner offered their own work ("${labour.evidence}"), so the standing rule that the owner does no physical work does not apply to it: ` +
    'routes the owner personally performs — in person, deliveries, shifts, gigs and services included — are allowed, inside their stated hours, ' +
    'using the skills and assets their words state or work that needs no particular skill, licence or equipment they did not state. ' +
    'Set performer OWNER and count every one of those hours. Work can also be done by an independent supplier or subcontractor that this operation coordinates, ' +
    'and AI and software should do as much of the remaining work as possible.'
  );
}

/**
 * The line every kernel's research question opens its context with, carrying the
 * standing rule — one place, so no kernel can ask a question without it.
 */
export function sprintGoalLine(objective: string, lead = 'This is for'): string {
  return `${lead} a short cash sprint whose goal is: ${objective} ${OPERATING_MODEL_SENTENCE}`;
}

/**
 * The licensed act an opening's words name, or null (2026-11-24 investigation, r40):
 * a notarization, a signing, an inspection, a legal or tax filing made for a client.
 * A regulated opening is evaluated with its licence as a constraint on who fulfils
 * it — never dropped for being regulated (§105, and `cash/exclusions.ts`: a regulated
 * role is assessed, not excluded). Matched on the words, never a model's judgment. Pure.
 */
const LICENSED_ACT =
  /\b(?:notar(?:y|ies|ization|isation|ize|ise|ial)(?:\s+(?:public|signing|services?|acts?))?|loan[- ]signings?|signing agents?|apostilles?|(?:licen[cs]e|licen[cs]ing|commission|certification|permit|bond) (?:is )?required|(?:licensed|licenced|commissioned|certified|bonded) (?:[a-z-]+ ){0,2}(?:notar(?:y|ies)|agents?|professionals?|electricians?|plumbers?|inspectors?|appraisers?|brokers?|accountants?|attorneys?|interpreters?|translators?)|home inspections?|real[- ]estate appraisals?|legal representation|tax (?:return )?preparation|(?:electrical|plumbing|gas) work)\b/i;

export function licensedActIn(text: string | null | undefined): string | null {
  return text?.match(LICENSED_ACT)?.[0] ?? null;
}
