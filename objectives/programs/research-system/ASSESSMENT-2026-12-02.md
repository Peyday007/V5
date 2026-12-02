# Production assessment of the opportunity glass ball — 2026-12-02

Owner text: `release-06.md` (verbatim). Governing objective: `INT-RESEARCH-SYSTEM` v1 (`1e5ad32df3f0…`), general
opportunity intelligence. No individual commercial goal is used as the measure. Read from production on 2026-12-02,
04:00–07:20 UTC (inventory at 07:20Z, serving revision 46f88b3). No spending or outside contact.

Labels: **[FACT]** read from a production row or log (run id given), **[DERIVED]** computed from facts here,
**[CODE]** what the deployed code does (file:line), **[EST]** an estimate with its basis, **[UNKNOWN]** not
established, with what is missing.

Sources:
- Admin runs: `coordinator status` 46809919751, `research backlog` 46810162057, `research funnel` 46810281684,
  `research report` (the $10K goal) 46810355214, `research report` (Detroit persona goal) 46810485522,
  `utilization show` 46810548996, `routines trace` 46810734454, `research inventory` 46831827817 (07:20Z).
- `brain_operator_capacity` at 04:25Z.
- The baseline audit `AUDIT-2026-12-01.md` (2026-12-01 ~20:00Z).


## 15. Owner scorecard (plain language)

| Question | Answer | Basis |
|---|---|---|
| How many unique opportunities do we have? | **2,611** after removing 775 rows Brain itself marked as duplicates (3,386 rows in total). Another 508 share a title with an earlier one, so the number of distinct ideas is nearer **2,100** | [FACT] inventory |
| How many are genuinely promising? | **1** carries a promising verdict (the Campo Brokers vehicle-auction access opening). A wider reading: **78** have payer, offer and price, fulfilment and payment all backed by evidence (re-read 10:29Z); none of them has been planned | [FACT] |
| How many are weak or rejected? | **374** rejected or archived. Main reasons: freelance-marketplace listings this operation does not take (93), expired (85), capital too high (50), superseded by a better route. **2,029** more are held with research blocked | [FACT] |
| How many are researched enough to build a plan around today? | **78** can carry a *conditional* plan whose unknowns are named, and **66** have demand, price, costs and acquisition all backed by evidence. The strict count (both at once) is **at most 66**; its exact figure is in the correction note | [FACT] run 46860584320; see the correction note below |
| How many are ready for testing or execution? | **1** marked READY (Campo). The planner reviewed it and **deferred** it as EXPLORATORY, because its offer, fulfilment, demand, acquisition and costs are estimates or unknown. **0** are executing | [FACT] |
| What are our strongest opportunities? | Philadelphia lead-safe certification booking (a city mandate; 6,053 certificates in 3 months; named fulfiller; $79–$99); done-for-you email campaigns for small Shopify stores ($1,000); weekly building-permit report for sub-trades ($99/month); IFTA fuel-tax filing from ELD data ($99 per quarter, due 31 Jan 2027); Google Business Profile optimisation ($300). See §2 | [FACT] card fields; prices are published prices, not proof anyone pays *us* |
| How much commercially useful information per day? | **849** accepted claims in the last 24 h (1,147 not accepted). 2 opportunities reached demand-price-costs-acquisition on evidence and 2 crossed the core-chain bar (re-read 10:29Z). Useful information that changed a decision: **not measured** (see E1) | [FACT] |
| Are we discovering better opportunities than days ago? | **No measurable improvement.** 1,645 new unique openings in 7 days (594 in 72 h, 166 in 24 h, 0 in the last hour), but the ready count is the same single opening as at the 2026-12-01 baseline. 52 of the 78 core-chain openings arrived this week (re-read), the only upward sign | [FACT] |
| What is the main limitation? | **Prioritisation and research intelligence**, then execution. Research goes to openings that cannot win (expired or rejected), every question ties in value, and the acquisition, demand and cost links are not being closed. More capacity would add activity, not qualified openings | [DERIVED] §4, §7, §9 |
| Most consequential defects? | A1 value ties; A2 research on dead openings; A3 the tier order is inverted against measured impact; D1 launches cannot fill idle capacity; E1 progress is measured as repairs, not research | §13 |
| Fastest defensible path? | 1) Unblock the release (done today: PR #1506 merged). 2) Stop funding dead openings and break the tie. 3) Fill idle capacity. 4) Measure decision-changing output. 5) Enforce the checks that only report. 6) Add geography and combination facts | §14 |
| How long? | **≈ 2–3 weeks** of engineering for the known scope [EST]: one release per 1–2 days, at the measured cadence of releases 01–05. The first meaningful milestone, research no longer flowing to dead openings and no tied values, is **≈ 2–4 days** out. Whether qualified openings then rise is [UNKNOWN] | §14 |

**Correction note (10:29Z, run 46860584320).** The first inventory run mis-read three links. It looked for demand,
acquisition and costs under field names production cards do not use (they use `buyingEvidence`, `buyerVolume`,
`access`, `directCosts` and `requiredCapital`), and it let an estimate field hide an evidence field for the same
link. PR #1510 corrected both and is live. Re-read on production: **66** opportunities have demand, price, costs and
acquisition all on evidence (was reported as 0), and **78** have the core chain on evidence (was 68). The inventory
did not yet print how many have both at once, the strict plan-ready count; it is at most 66, and the count is
added to the inventory and re-read after its deploy. The other figures in §1 are from the 07:20Z run and moved
by under 2% in the re-read (2,631 unique, 375 rejected, 1 READY, 0 combinations).

**What this assessment authorised:** nothing commercial. No spending, outside contact or execution.

## 1. Commercial inventory (production, 2026-12-02 07:20Z, run 46831827817)

Counts are of **unique opportunity rows** (`cash_opportunities` without `duplicate_of_id`), not fragments, claims or work
items. Windows are by creation time.

| Category | Total | 1 h | 24 h | 72 h | 7 d | Criterion |
|---|---|---|---|---|---|---|
| Discovered (unique) | 2,611 | 0 | 166 | 594 | 1,645 | An opportunity row not marked as a duplicate |
| Screened | 2,560 | 0 | 165 | 588 | 1,639 | Has a decision, a funnel verdict or a validation state |
| Rejected | 374 | 0 | 7 | 63 | 188 | ARCHIVED/DECLINED, or a current REJECT on any goal |
| Promising | 1 | 0 | 0 | 0 | 0 | Live, and a current PRIORITIZE, ever READY in the funnel, or state READY |
| Preliminary research | 1,399 | 0 | 68 | 357 | 841 | Live, with 1–6 research fragments |
| Deep research | 222 | 0 | 0 | 0 | 20 | Live, with more than 6 fragments |
| Awaiting material evidence | 685 | 0 | 95 | 333 | 590 | Live, with open fragments or validation PENDING/RUNNING |
| Demand, price, costs and acquisition established | 66 | 0 | 2 | 19 | 60 | All four links backed by EVIDENCE (re-read 10:29Z, run 46860584320) |
| Core chain supported (payer, offer/price, fulfilment, payment) | 78 | 0 | 2 | 17 | 52 | All four core links backed by EVIDENCE (re-read 10:29Z) |
| Enough to build a plan around now | 78 (conditional) / ≤ 66 (strict) | | | | | Core chain supported, or the handoff says SUPPORTED. Strict: all seven links |
| Ready for commercial testing | 1 | 0 | 0 | 0 | 0 | State READY |
| Ready for or in execution | 0 | | | | | EXECUTING, DELIVERING or COLLECTED |
| Combined with another opportunity | 0 | | | | | Appears with another opportunity in one plan revision |
| Delivered to the planner | 1 | 0 | 0 | 1 | 1 | Funnel verdict READY (Campo) |
| Consumed by the planner | 8 | | | | | An ADOPTED handoff, or named in a plan revision. All 8 come from revisions; the one handoff decision is DEFERRED |

Other readings [FACT]:
- **State:** DISCOVERED 2,371, ARCHIVED 239, READY 1.
- **Validation:** BLOCKED 2,029, none 257, PENDING 157, COMPLETE 101, RUNNING 64, NEEDS_PERSON 3.
- **Mechanisms:** explicit paid request 713, productised service 708, existing buying signal 396, pain-triggered
  implementation 154, temporary exploit 129, resale/asset 106, subcontracted fulfilment 103, information asymmetry 97,
  supply/demand mismatch 92, diagnostic 53, capability arbitrage 51, jigsaw combination **9**.
- **Origin:** 1,692 (65%) come from Brain's own route or scout proposals, which are hypotheses with no published source
  at creation. The rest come from published sources: Wikipedia 93, Freelancer.com about 50, state and city
  procurement, auctions and so on.
- **Industries:** 831 distinct labels. 919 have none. The top five labelled industries hold 40% of the labelled
  rows (e-commerce, moving, real estate, home services, pet services). There is no country field (§3).
- **Planner:** 68 plan revisions (12 in 24 h). 8 opportunities appear in revisions. **0 revisions combine two
  opportunities.** 10 final plans cover 3 opportunities.
- **Constructed arrangements:** 230,627 generated (6,916 in 24 h). 4,294 evaluated, 201 picked, 97 judged
  (40 confirmed, 57 refuted). 99.96% are never judged.

## 2. The 15 strongest distinct opportunities

**How they are ranked:** by how many links are backed by evidence, then by verdicts. Nothing is ranked by projected
revenue. Every price below is a **published market price** [FACT, from the card's source]. It is not evidence that a
buyer would pay *Brain*.

**Common to all 15:**
- None has been planned.
- Every one but Campo is HOLD (MISSING_FACTS) on the goals that read it.
- **Automation potential** is not recorded on any card [UNKNOWN].
- **Competitive position** is not recorded on any card [UNKNOWN].
- **Time to first revenue** is the card's payment-timing fact. For the card-paid offers that is Stripe's published
  payout schedule (about 7–14 days after a first sale) [FACT]. The time to make the first sale is [UNKNOWN].

| # | Opportunity (id) | Who pays, for what | Mechanism / where | Price [FACT] | Capital / hours [card] | Evidence for demand and price | Acquisition / fulfilment | Material unknowns | Readiness / plan today? | What would make it actionable |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Lead-safe certification booking for Philadelphia landlords (`eb44f652`) | Landlords of pre-1978 rentals; the city requires a lead-safe certificate before a rental licence | Pain-triggered; Philadelphia | $79–$99 per booking | $0 / 2 h | City dataset: 6,053 certificates in 3 months; Thumbtack price listings | Thumbtack request forms (route); named fulfiller Lead Safe Resources | Whether landlords would book through a broker; the fulfiller's margin | Core chain ESTABLISHED. HOLD MISSING_FACTS | Fulfiller's referral terms; the conversion of a cold landlord list |
| 2 | Done-for-you email campaigns for small Shopify stores (`7833dae6`) | Store owners, for holiday and January campaigns | Productised service; US (unstated) | $1,000 | $250 / 0 | A Shopify Community job post (dated) | Cold email (Instantly); Brain writes, a person reviews | Response and close rates for this population; seasonality | Core chain ESTABLISHED. HOLD | Measured reply rate on a comparable list |
| 3 | AI chat assistant for HVAC contractors (`d9967d43`) | HVAC firms, monthly | Productised; US | $379 | $0 / 0.5 h | Competitor price | Cold email | Demand evidence is thin (no buyer signal on the card) | Core chain ESTABLISHED. HOLD | A buyer-side signal and the churn rate |
| 4 | Philadelphia lead-safe certification broker (`de66788c`) | Same as #1 | Productised | $79 | $0 / 0.5 h | Thumbtack hires | Thumbtack | **The card's economics net $0** (price = fulfiller cost) | Core chain ESTABLISHED. HOLD | Duplicate idea of #1; should merge |
| 5 | Lead-safe certification broker (`8c7d44dc`) | Same as #1 | Pain-triggered | $99 | $0 / 0.5 h | City dataset | Rental-licence list | **The card's economics are −$191** | Core chain ESTABLISHED. HOLD | Duplicate of #1; the arithmetic shows it loses money as modelled |
| 6 | DC government "national digital newspaper program" service (`76e389df`) | A DC authority, via an aggregator listing | Temporary exploit; DC | $325,000 | $7 / — | The solicitation itself | Email or telephone to the NEH | Eligibility, the bid requirements, capacity to deliver a federal programme | Core chain ESTABLISHED. HOLD | Almost certainly infeasible for this operation; should be screened out on delivery capability |
| 7 | Fun For Kidz magazine paid submissions (`42eee22d`) | The magazine, per accepted piece | Explicit paid request; Ohio | not on the card | $1.69 / — | Published submission guidelines | Postal submission | Acceptance rate, payment amount | Core chain ESTABLISHED. HOLD | Tiny value |
| 8 | Google Business Profile optimisation (`13e673c7`) | Small local businesses | Productised; US | $300 | $0 / 0.5 h | Upwork job listings | Cold email (CAN-SPAM noted) | Conversion from cold email | Core chain ESTABLISHED. HOLD | Reply-rate measurement |
| 9 | Live2D model resale to VTubers (`ebb27fff`) | New VTubers | Information asymmetry; global | $200 | — | A blog citing VTuber model prices | not on the card | Supply source, rights | Core chain ESTABLISHED. HOLD | Supplier terms |
| 10 | Shared direct-mail postcard slots (`481dec0c`) | Local businesses, per slot | Productised; US | $500 per slot | **$1,300** / — | Operator-trainer statements | Lists built from Google Maps | Fill rate before print | Core chain ESTABLISHED; **REJECT CAPITAL_TOO_HIGH** on one goal | Pre-sold slots before printing |
| 11 | Virtual staging for listing agents (`583759f5`) | Listing agents, per photo | Productised; US | $10 per photo | $60 / **48 h** | Published per-photo prices | not on the card | Volume per agent | Core chain ESTABLISHED. HOLD | Agent demand; automation of the staging |
| 12 | TaskRabbit furniture assembly (`821eba07`) | Consumers | Existing buying signal | $150 | $0 / 2 h | TaskRabbit listing | TaskRabbit | **Physical work by the owner**, which the owner's rules exclude | Core chain ESTABLISHED. HOLD | Should be screened out (owner does no physical work, §91) |
| 13 | AI virtual staging per photo (`16b034f1`) | Listing agents | Productised; US | $30 | $192 / — | BoxBrownie price; an OnlineJobs post | Texas licensee open data | Volume | **REJECT CAPITAL_TOO_HIGH** on one goal | — |
| 14 | Weekly building-permit report for sub-trades (`9b52a12b`) | Specialty trades and suppliers, monthly | Existing buying signal; one metro | $99 | $0 / 0 | not on the card | Cold email | Demand evidence missing | Core chain ESTABLISHED. HOLD | A buyer signal |
| 15 | IFTA Q4-2026 fuel-tax filing from ELD data (`2c26edb3`) | Small interstate carriers | Existing buying signal; US | $99 per quarter | $150 / 0.05 h | A TruckersReport thread; FMCSA census emails | FMCSA census | Deadline 31 Jan 2027; the liability of filing | Core chain ESTABLISHED; REJECT CAPITAL_TOO_HIGH on one goal | Liability terms; the deadline makes it time-bound |

**Also the only READY opening:** Campo Brokers vehicle-auction access (`6ec9dafa`). Its card prices it at $5 against
$800 of money out, which is **−$795 as modelled**. The planner deferred it as EXPLORATORY.

**What the list shows** [DERIVED]:
- Four of the 15 are the same idea: lead-safe certification (#1, #4 and #5), and virtual staging (#11 and #13).
  Duplicates of an idea are not merged when they come from different routes.
- Two have card arithmetic that loses money (#5, and Campo).
- Two fail the owner's standing constraints (#6 on capability; #12 on physical work) and should not be on the list.
- The strongest genuine candidates are #1, #2, #8, #14 and #15. Each lacks exactly the three links nobody researches
  (demand, acquisition, costs; §4).


## 3. Discovery intelligence

**How Brain decides where to look** [CODE]:
- **General discovery** asks a hard-coded list of model-answered question templates, `SEARCH_BUCKETS`
  (`cash/discovery.ts:372-493`). The buckets cover paid requests, supply/demand mismatch, arbitrage, jigsaw, broad
  economy and intermediation.
  - Order: least-asked mechanism first, then least-asked bucket (`fairOrder`, :1743-1797).
  - A bucket stops after 3 empty rounds (`BARREN_ROUNDS`), with a 24-hour cool-off between rounds.
- **Goal search rounds** rotate through 12 fixed lenses, industry-map nodes, role lenses and open-world lenses
  (`openGoalDiscovery`, :1113). They are ordered by times asked, never by yield.
- **Index screening** (§124, `knowledge/discovery.ts:352`) pairs US Census buyer populations with offers Brain already
  holds evidence for (`screenCombinations`, `domain/opportunityDiscovery.ts:303`). It is grounded in market evidence,
  but it only recombines known offers.
- **Constructed arrangements** (`construct.ts`) include model-invented designs (`composeInvented`, :1335). These carry
  no claim and are labelled FORWARD.

**What makes something worth discovering:** a model proposes it inside a template. It becomes an opportunity row once
its card has a named payer, offer and channel. Market evidence enters afterwards, through the claim gate.

**Yield does not steer where Brain looks** [CODE]:
- `discoveryYield` only adds a sentence to the prompt (`yieldGuidance`, :1311).
- `yieldBalance` (`discoveryYield.ts:191`) has no callers.
- The only mechanical redirection is "found nothing three times".

**Geography is effectively absent** [CODE]:
- `cash_opportunities` has no country column.
- Discovery passes `geography: null` (`discovery.ts:895`).
- The funnel sets `markets: []` (`researchOperation.ts:553`).
- The index data is US-national.

Brain therefore cannot report, or deliberately vary, the countries it explores. Persona goals in Mexico City, Lisbon,
Manchester and Toronto exist [FACT, funnel run], but the opportunities found for them carry no market field.

Concentration, repetition, origin and examples [FACT, inventory]:
- **Origin:** 65% of openings are Brain's own route hypotheses, not published market evidence. Published-source
  discoveries (procurement, auctions, paid requests) are the minority.
- **Concentration:**
  - Labelled industries are spread (831 labels; top five hold 40%).
  - Mechanisms concentrate: explicit paid requests and productised services are 54%; jigsaw combinations are 0.3%.
- **Repetition:**
  - 775 rows marked duplicate, plus 508 more sharing a title.
  - The same idea recurs across routes: lead-safe certification ×3 and virtual staging ×2 in the top 15.
- **Examples:**
  - *Strong, original:* the Philadelphia lead-safe mandate.
  - *Repetitive:* 4 Texas jewellery lots with one copied packet.
  - *Weak:* the DC $325,000 solicitation (beyond delivery capability).
  - *Rejected:* 93 freelance listings, outside this operation's scope.

## 4. Research intelligence

**How the next investigation is chosen** [CODE]:
- The funnel orders questions by `decisionValue = regret × (1 + reusedBy) / cost` (`domain/researchFunnel.ts:203`).
- **Cost is always the same value.** `costMinutes` is always null, so the median question time is used.
- **Openings outside the current plan allocation all get the same maximum regret** (`spread`), because their bounds
  are `{low: null, high: price}` (:507, :191, :233).
- **Result:** most questions tie. Production shows this [FACT]:
  - Detroit persona goal: 3,480,133.724 on every listed question (run 46810485522).
  - $10K goal: 1,217,906.267 on four of the top five (run 46810355214).
  - The ranking cannot distinguish a consequential uncertainty from a minor one.
- **Research flows to rejected openings.** On the $10K goal, the five highest-valued open questions are about
  openings already rejected as EXPIRED (top value 3,805,957, a St. Louis print-and-mail bid).
  - Expired openings stay in the live set `['DISCOVERED','EVIDENCE_CARD','READY']` (`researchOperation.ts:37`).
  - `byValue` funds openings closing within a day, including ones already past (`researchFunnel.ts:298`).
  - The report's verdict reads project-wide decisions while the funnel reads this goal's (:459 vs :1061).
- **Ordering by link exists.** Questions name the missing link: payer, price, delivery, payment timing. But the tie
  above means order within an opening and across openings is effectively arbitrary.

**Per-capability judgment:**
- *Identifies consequential uncertainties*: partly. Questions name the missing core link [FACT]. But 509 openings stop
  at payment and settlement, a link whose answer (payout timing) is largely shared across openings.
- *Appropriate order*: no. Ties and expired openings, above.
- *Suitable sources*: yes for fetched sources. The toolkit (saved and versioned reads) is active on the $10K project
  [FACT: network 111, saved 113, 49 figure contradictions found]. It is not used on the Detroit goal: 0 reads, so
  that goal's research is model-only.
- *Recognizes insufficient or inapplicable evidence*: yes at the gate. Unsourced claims are rejected, declared scope
  is checked, and market-size statements are kept out of the payer and price lanes (`gate.ts:239`, :345). 1,136 claims
  were rejected on the $10K project [FACT].
- *Advertised price vs willingness to pay*: partly, and only downstream. A payout or non-exchange price becomes UNKNOWN
  (`paymentNature.ts`, `goalScenario.ts:2470`). "Posted vs paid" is a challenge item, not a gate (`quant/challenge.ts:571`).
- *Reachable demand vs market size*: partly. The lane-fit regex stops a market statistic standing as a payer or price.
  Buyer counts come from national Census rows without geography.
- *Acquisition, conversion, competition, fulfilment, settlement*: all are links on the card. The handoff shows 11
  links per opening [FACT].
- *Economics without invented inputs*: yes in planning. An unknown stays unknown, and the probability engine refuses
  ungrounded inputs (mechanism cases mv-01..05 are refused [FACT, impacted run output]).
- *Stops on invalidated openings*: no. Research questions remain on EXPIRED or REJECTED openings, above.
- *Recognizes diminishing returns*: weakly.
  - F-13 (release 04) stops repeating an exhausted method on unchanged evidence.
  - No value-of-information stop exists across an opening.
- *Redirects to stronger openings*: no measured effect. Strength does not enter `decisionValue` except through
  regret against the plan cut.

Research histories (production rows, run 46831827817) [FACT]:

| Opening | From discovery to now | What Brain learned | Decisions it changed | Still unknown | Did it resolve what mattered? |
|---|---|---|---|---|---|
| **Texas Facilities Commission gold-jewellery lots J12/J18** (`f5a08ae3`) | Found 2026-10-16. 18 fragments (all BLOCKED), 62 claims (12 accepted). REJECT EXPIRED on 8 successive days (11-08 → 11-14). The funnel then rejected it as EXPIRED **21 more times**, 11-30 → 12-02 | Lot weights and bids; the auction closed 2026-10-29 | None after 10-29: the opening was dead | Resale price, buyer, costs | **No.** Substantial research that never reached payer or price, then continued for a month after the auction closed |
| **Texas lots J10, J24 and J20** (`b064456e`, `af9c9356`, `cef3f088`) | The same 18-fragment packet, copied to each lot. 66–72 claims each | J20: payer, fulfilment and payment established | REJECT EXPIRED repeatedly | Resale demand, costs | **No.** The same research was run four times (one packet per lot), all after or around the close |
| **PublicSurplus iMac 27" lot** (`6df4caf7`) | 18 fragments, 0 done | Payer and fulfilment established | — | Price, payment, demand | **No.** The heaviest effort tier with nothing completed |
| **Campo Brokers vehicle-auction access** (`6ec9dafa`, the only READY) | Found 2026-09-17 by a jigsaw question. 5 fragments (1 accepted, 4 blocked), 21 claims (18 accepted). HOLD NO_CAPITAL_ROUTE_TO_CONFIRM daily 11-09 → 11-24. The funnel has said **READY on every pass** since 11-30. The planner handoff **DEFERRED** it (EXPLORATORY) | The payer, access route, eligibility, payout timing and disqualifiers are all evidence | The handoff now records a planner decision (release 05) | Whether any unlicensed buyer would pay a third party on top of Campo. The card's own economics are −$795 | **Partly.** It learned enough to show the offer does not pay as modelled, but the funnel keeps calling it READY, so nothing redirects |
| **Philadelphia lead-safe certification booking** (`eb44f652`) | Created 2026-11-30 as a route. **2 fragments, both done**. Core chain established within about 2 days | City mandate, 6,053 recent certificates, named fulfiller and price, Stripe payout timing | HOLD MISSING_FACTS on three goals | Whether landlords use a broker; the fulfiller's referral margin | **Yes for the core chain, cheaply.** The best ratio of research to resolution in the inventory |

The contrast is the finding. The two efficient histories start from a specific buyer obligation and research the
links in order. The wasteful ones are scrape-derived listings: the funnel cannot stop on them (A2), and the same
packet is copied once per lot (D6).

## 5. Structural soundness of research

| Check | Enforcement | Where |
|---|---|---|
| A claim has a source | Code, rejects | `gate.ts:368` `applyGate` |
| The source supports the claim | Model verdict (independent verifier), then code enforces it | `submission.ts:390-404` |
| Source applies to buyer, geography, time, definitions | The verifier's `scopeMatch` judgment, enforced by code. UNSTATED geography passes | `gate.ts:239` |
| Market statistic used as payer or price | Code (regex) | `laneFitFailure` `gate.ts:345` |
| Contradictory evidence reconciled | Contested without a note → rejected. Figure divergences are **reported only** | `excerpts.ts:133` `compareFigures` |
| Estimate justified for its use | Planning: ESTIMATE ≠ ESTABLISHED (release 04 F-05) | `openingReadiness.ts:80` |
| Assumptions visible downstream | Yes: card facts keep kind; the handoff lists estimates and unknowns | `researchHandoff.ts` |
| Economics follow from inputs | Planning engine and committee (code rules + model specialists that can only downgrade) | `goals/committee.ts:65` |
| Missing dependencies | Card links; handoff withholds an opening with no payer or mechanism | release 03 `handoffTransition` |
| Attractiveness confused with size or popularity | Partly guarded by lane fit; nothing ranks by size | — |
| Posted price as willingness to pay | Downstream challenge only, not at the gate | `quant/challenge.ts:571` |
| Wage as price | Planning-session regex only, not at the research gate | `sessionPlanning.ts:831` |
| Evidence transfer across populations | Range widened. No bridging logic exists | `goalScenario.ts:1400` |
| Weak opportunities passing | READY needs an evidence card and tier, and estimates no longer pass as SUPPORTED | `markReady` `cash/opportunities.ts:425` |
| Strong opportunities wrongly rejected | Rejected openings are audited (funnel `audit[]`), but research also keeps flowing to them (§4) | — |

**Single point of judgment:** the verifier's support and scope verdict. No adversarial test exercises the real
verifier (§12).

**Defects caught** [FACT]:
- Payout-as-price and one-payer-as-population are refused by the planning mechanism cases (impacted run, mv-02 and mv-03).
- 1,136 claims were rejected on the $10K project, and 35 were marked contradicted.
- A Stripe payouts page change kept 20 claims and reopened 10 openings (audit).

**Defects that survived:**
- The one ready opening was handed over with 5 of 11 links as ESTIMATE, before release 04 (audit case C).
- 49 figure contradictions were detected by the toolkit and none were rejected [FACT, run 46810355214].

## 6. Opportunity combination

**What exists** [CODE]:
- Portfolio Monte Carlo (`quant/portfolio.ts:1133`, exhaustive to 12 openings). It models:
  - shared outreach capacity;
  - correlated risk groups;
  - a shared market key;
  - upstream gating;
  - mutually exclusive share levels.
- `compareArrangements` checks that alternatives are not channel variants of one offer (release 04 F-15). The check
  is wording-based.

**What is missing** [CODE]: the plan's allocation (`quant/allocation.ts:144`) supports `synergies`, `dependsOn` and
`buyerPools`, but `allocationReading.ts` never fills them in. Combinations are therefore sums of independent tranches
against owner hours and capital. Complementary offers, shared channels and supplier-to-buyer matches appear only as
prompt text in the JIGSAW bucket.

Combinations found in production [FACT, run 46831827817]:
- **0 plan revisions combine two or more opportunities** (68 revisions, 8 opportunities in revisions).
- 10 final plans cover 3 opportunities, one each.
- 9 opportunities carry the JIGSAW_COMBINATION mechanism. The best of them, Campo, is a supplier-to-buyer pairing that
  research showed loses money as modelled.
- The portfolio simulation evaluates bundles inside planning runs, but no bundle has reached a revision.
- **There is no combination to show.**

**Conclusion** [DERIVED]: Brain can allocate across openings, but it cannot yet represent why a combination is worth
more than its parts.

**What prevents it:** no producer writes synergy, dependency or shared-buyer facts into the allocation. Card facts
have no field for them, and no research question asks for them.

## 7. Commercial selection and prioritization

**Ranking:**
- The backlog tier comes first (`research/backlog.ts:55`): goal price or plan question = 0, goal search = 1, goal
  opening research = 2, other = 3.
- Within the funnel, `decisionValue` (§4).
- Purpose shares shift claim priority (`researchAllocation.ts:332`).

**Commercial value vs research cost, time, capital and owner time:** cost is a constant (§4). Capital and owner time
enter only through goal constraints at screening and planning, not into research priority.

**Measured allocation** [FACT, backlog run]:
- 7,017 queued research ideas: 5,725 (82%) are tied to no goal, and 944 are held on paused goals.
- Over 7 days, completed research by category, with "decision impact" as recorded by release 04 F-11 [FACT]:

| Category | Done (7 days) | With decision impact |
|---|---|---|
| GOAL_PRICE_QUESTION | 398 | 75 (19%) |
| GOAL_SEARCH_ROUND | 221 | 112 (51%) |
| OTHER | 153 | 150 |
| GOAL_PLAN_QUESTION | 107 | 1 (1%) |
| GOAL_OPENING_RESEARCH | 96 | 69 (72%) |
| OPENING_RESEARCH | 63 | 61 |
| OPENING_QUESTION | 13 | 9 |

**What the measurements say** [DERIVED]:
- The two tiers funded first (tier 0) have the lowest decision impact:
  - 76 impacts from 505 price and plan questions (15%);
  - 249 from 333 opening-research items (75%).
- Priority is inverted against measured usefulness.

**Better allocation** [DERIVED]:
- Fund opening research and search rounds ahead of plan-question tiers until their impact rate falls.
- Stop funding questions on EXPIRED or REJECTED openings.
- Re-order with a non-constant cost and a bounded regret.

**Stranding** [FACT]:
- The oldest ready research item has waited 135,196 min (93.9 days) (coordinator).
- Recently executed items wait minutes (medianWait 4.15 min).
- Selection serves the newest or highest tier and leaves the old tail stranded. Whether that tail is still worth
  doing is [UNKNOWN]; nothing records staleness for queued research.

**Does the planner narrow discovery?** Planner-driven tiers are funded first, but 82% of the backlog is goal-free
discovery, so discovery is not starved by the planner. It is starved by the launch rate (§9).

## 8. Research funnel performance (unique opportunities, run 46831827817)

| Stage | Entering | Advancing | Rejected | Waiting | Conversion to next | Waiting time | Main cause of stagnation |
|---|---|---|---|---|---|---|---|
| Discovery | 2,611 | 2,560 screened | — | 51 unscreened | 98% | minutes | — |
| Screening | 2,560 | 1,621 with research | 374 | 565 with no research yet | 63% | — | Most are HOLD (MISSING_FACTS) with research BLOCKED |
| Preliminary investigation (1–6 fragments) | 1,399 | — | — | 685 awaiting evidence | — | queued fragments: **median 104 h, p90 159 h**; oldest from 2026-08-29 | Launch rate (D1); 9,890 BLOCKED fragments |
| Deep investigation (>6 fragments) | 222 | — | — | — | — | — | The packet is copied across near-identical lots |
| Quantification (core chain on evidence) | 78 | 78 | — | — | **4.8% of the researched** | — | 66 also have demand, price, costs and acquisition on evidence (re-read 10:29Z) |
| Independent verification | validation COMPLETE 101 | — | — | 64 running, 157 pending | — | verify items queued: median 17 h, p90 42 h | 335 verify items queued |
| Planning readiness (READY) | 1 | 1 delivered | — | — | **1 of 78** | — | The funnel's READY needs a funnel pass; 9 ADVANCE per goal is a cap |
| Planner consumption | 1 handed off; 8 in revisions | 0 ADOPTED | 1 DEFERRED | — | 0% adopted | — | The one ready opening is weak |
| Combination | 0 | — | — | — | — | — | Synergy is not represented (§6) |
| Execution | 0 | — | — | — | — | — | No authorisation in this assessment |

**Funnel passes** [FACT]: 285 in 72 h, 165 in 24 h. Ever: 464 advanced, 645 deferred, 132 rejected, 1 ready. Each
goal's latest pass advances exactly **9** openings (a cap) and leaves most WAITING. The $10K goal waits on 438 and the
Detroit persona goal on 496.

**Where the greatest loss happens** [DERIVED]:
1. **Screening to quantification: 2,569 → 78** (re-read).
   - Most loss here is not rejection. It is openings parked HOLD (MISSING_FACTS) whose research is BLOCKED (9,890
     blocked fragments) or queued for 4–7 days.
   - This is *preventable* failure to develop, not healthy rejection.
2. **Quantification to planning: 78 → 1.**
   - 77 openings have an evidence-backed core chain and were never handed to a planner, because no funnel pass
     marked them READY.
   - The handoff is gated on the funnel's verdict, not on the card's state.
   - This is the cheapest gain available: work already done is not consumed.

**Healthy vs preventable rejection:**
- **Healthy:** the 374 rejections (freelance listings outside scope, expired, capital too high, superseded).
- **Preventable:**
  - research continuing on 34 open fragments on rejected openings, and on expired lots;
  - 1,779 duplicate open fragments across packets;
  - the 67 core-chain openings that never reached the planner.

**Is completed work consumed?** Partly:
- 2,812 fragments succeeded in 7 days, producing 11,088 accepted claims.
- But only 8 opportunities reached a plan revision, and none was adopted from the handoff.


## 9. Execution and resource efficiency — reconciling the coordinator's conditions

| Reported condition | Current reading | Reconciliation |
|---|---|---|
| 33 running research workflows | [FACT] 33 live targeted goals in `research funnel`; the coordinator counts each goal's funnel as "RUNNING" | These are goals with recent funnel passes, not concurrent executions. Current concurrent executions: free lane 6–20 in flight, research slots 105–112 running |
| 30 completed / 9 failed per hour | [FACT] coordinator 04:27Z window: 46 done / 8 failed. 24 h: 401 fragments, 197 verify, 82 synthesize, 245 audit, 38 plan done; 113 failed | About 15% of items fail; the failure mix is in the inventory |
| 5,280 ready tasks | [FACT] free-lane waiting 5,285 | Persistent: 5,264 at 02:52Z → 5,285 at 04:23Z. Inflow exceeds service |
| 28.5-hour median queue wait | [FACT] now: median wait of executed items 4.15 min; oldest ready 93.9 days | The 28.5 h figure was the wait over the ready queue. Executed items are picked fresh, so the old tail starves. Both are true; they measure different populations |
| 4,984 duplicated fragments | Counted from identical payloads. The inventory counts open fragments with the same question, within one packet and across packets | By question text: 1,779 excess open fragments across packets (309 groups) and 21 within packets [FACT]. Identical payloads across goals can be legitimate per-goal research; the Texas lots show copied packets that are not |
| 304 duplicated verification items | Same payload rule | See the inventory |
| 429 idle research slots | [FACT] 427 idle; 315–332 launchable ideas waiting; the count falls 3–5 per pass (02:30Z 330 → 04:26Z 315) | The slots are a permission limit, not workers. The launch pass is the bottleneck: about 20 launches in 2 h |
| Database connection contention | [FACT] free lane held at target 4 (of 16 GPU slots) "database connections contended"; GPU running, $0.22/h, 333 accepted jobs / 24 h | The binding constraint on the free lane is the database, not the model or the GPU |
| Stale leases | [FACT] 1 research and 2 support items with no heartbeat for 15+ min | Small; reclaimed at lease expiry |
| Zero verified research progress (24 h) | [CODE] `coordinator.ts:902`, `:934`: research "verified progress" counts only failure-memory repairs reaching VERIFIED | A measurement defect. It counts no research output (verified claims, qualified openings, planner adoptions) |

**Further constraints** [FACT]:
- **Routine dispatch:** 1,132 intents BLOCKED on `NO_SURFACE_SERVES_THIS_PROJECT`, and 200 of 200 sampled research
  bins sit in projects no enabled Routine serves (routines trace). The Routines pool is therefore not usable for that
  research.
- **Authentication:** 4 Routine surfaces (Caleb 3-A…D) exhausted automatic recovery on `NO_MCP`, and Factory surface 1
  needs reauthentication. These need an account holder's hands (`brain_operator_capacity`).

**Would more capacity help?** [DERIVED] Not materially, for three reasons:
- The free lane is held by database contention, not by slots.
- Research slots are idle because launches are slow.
- Routines cannot reach the projects holding the work.

More capacity would add activity, not qualified openings, until the following are fixed:
- the launch rate;
- the database contention;
- project membership for Routines;
- the prioritization defects (§4, §7).

Shares of the work [FACT, inventory; DERIVED where marked]:
- **Producing accepted claims:** 849 claims a day (24 h).
- **Repeating:**
  - Open duplicate fragments: 1,779 excess across packets and 21 within packets. This means the same question text
    in another packet. Some of it is legitimate per-goal research; the Texas lots show much of it is not.
  - Identical payloads alone were not counted, per the instruction.
- **On rejected openings:** 34 open fragments. A further cost comes from funnel and question value on expired openings
  (§4).
- **Waiting:** 4,998 queued fragments (median 104 h); 335 verify items (median 17 h).
- **Failing and retried:**
  - 530 fragment failures in 7 days against 2,812 successes (16%).
  - 3,149 fragments have failed in total.
- **Completed but not consumed:** 67 core-chain openings never handed to the planner (§8).

## 10. Learning and continuous improvement

**Baseline:** the audit of 2026-12-01 ~20:00Z. Earlier figures exist only as release notes.

| Measure | Baseline | Now | Change |
|---|---|---|---|
| Accepted claims, $10K project | 3,860 | 3,864 | +4 in ≈8 h [FACT] |
| Rejected / contradicted claims | 1,140 / 25 | 1,136 / 35 | [FACT] |
| Ready openings ($10K) | 1 (cop_6ec9dafa) | the same 1 | none |
| Openings stopped at payment and settlement | 505 | 509 | +4 |
| Detroit goal: accepted claims / open questions / ready | 182 / 236 / 0 | 193 / 248 / 0 | +11 claims, +12 questions, 0 ready |
| Decision-ready per day | — | 0.14 ($10K), UNKNOWN (Detroit) | [FACT] |

**Engineering activity vs demonstrated capability:**
- Releases 03–05 (instruction enforcement, F-03..F-13 repairs, both-glass-ball gating) are deployed. The gating is
  verified on production by probes.
- None yet shows a change in commercial output. Qualified openings are flat.

**Learning wired to behaviour** [CODE]:
- Reasoning-method UCB (`reasoning/learning.ts`).
- The exploration reserve sized from useful unfamiliar screening (`researchOperation.ts:577`).

**Learning that is report or prompt only:**
- Discovery yield.
- Method rules.
- The diagnosis string.
- `recordMethodSelection` has no callers.

**Defects found by the system itself:** the coordinator found and routed starvation, stale-lease, duplicate-work and
idle-slot findings [FACT]. The failure memory routes instruction drift (release 05 probes). The research defects in
§4 and §7 were found by this assessment, not by the system.

**Why the coordinator reports zero:** the definition counts repairs, not research output (§9). The real output
measure is also flat, so even a corrected metric would show near zero qualified progress over 24 h.

## 11. Integration with support systems

| System | Implemented | Active in production | Independently verified | Producing its intended effect |
|---|---|---|---|---|
| Instruction fidelity / referee | Yes (releases 03, 05) | Yes | Yes: `research enforce` 15/15 (runs 46789805004, 46805151667) | Yes for holds. It does not address prioritization or output |
| Failure memory | Yes | Yes: M-INSTRUCTION-DRIFT PREVENTED/DETECTED on probes | Yes (probes) | Partly. The research prioritization defects in §4 never became failure entries |
| Research toolkit (saved sources) | Yes | Yes on the $10K project (224 reads); **0 reads on the Detroit goal** | Release 02 bench | Partly. Not used on persona goals |
| Scheduling / execution | Yes | Yes | Coordinator findings | No. Free lane database-bound, slots launch-bound, Routines unserved |
| Coordinator | Yes | Yes (hourly report delivered 04:16Z) | — | Partly. Its research progress metric is wrong (§9), and probe subjects count as planning "verified progress" |
| Planning glass ball | Yes: funnel `ready[]` → handoff decisions (release 04/05) | Yes | Release 05 tests; production probe | Weak. 1 ready opening, not adopted (handoff decisions recorded this release) |

**Broken or unconsumed paths:**
- Figure contradictions are detected but never acted on.
- Discovery yield is computed but never steers.
- Expired and rejected openings still receive research.
- `NO_SURFACE_SERVES_THIS_PROJECT` waits on an operator write that nobody owns.
- The research toolkit is absent from persona-goal research.

## 12. Generalization and adversarial evaluation

**Existing:**
- `bench/planningReliability`: 18 visible and 17 held-out cases, structural cases, and mechanism cases mv-01..05 run
  through the real six-role committee [FACT: committee refuses all five in the impacted run].
- `bench/researchReliability/cases.ts`: pure-function cases covering funnel, admission, misreading, injection and
  allocation.

**Missing** [CODE]:
- Discovery recall: whether good openings are found at all.
- Geography or jurisdiction mismatch.
- Adversarial claims against the *real verifier* (support and scope judgment).
- The tie in funnel value.
- Expired or rejected openings receiving research.
- Divergent figures.
- Wage as price at the gate.
- Evidence transfer across populations.
- Complementary combinations.
- Model-invented REVERSE designs.

**Susceptibility** [DERIVED]:

| Failure | Assessment |
|---|---|
| Attractive but invalid opportunity | Guarded at planning by the committee; not at discovery |
| Large market, inaccessible buyers | Partly guarded by lane fit; no geography; buyer counts are national |
| Correct evidence, wrong conclusion | Depends on the single verifier; untested |
| Unsupported profitability | Guarded (unknowns stay unknown) |
| Hidden acquisition or fulfilment cost | Links exist on the card; no cost-completeness check |
| Misleading statistics | Lane fit only |
| Incorrect combination | Not detectable, because synergies are not modelled |
| Unfamiliar strong opportunity overlooked | Exploration reserve exists; recall is unmeasured |
| Repeated research never resolving | F-13 catches repeats on unchanged evidence. Tie and expired-opening funding defeat it in practice |

Detection is mechanism-based where a check exists (price nature, lane fit, readiness). Where there is no check, it
depends on the model.

## 13. Complete defect inventory, grouped by cause

Each entry gives: evidence; type (DESIGN, IMPLEMENTATION, MEASUREMENT, OPERATIONS, ACCESS); owner (the code that
must change); correction; and the test that shows it is resolved.

### Cause A — research value cannot tell questions apart

| ID | Defect | Evidence | Type | Owner | Correction | Resolved when |
|---|---|---|---|---|---|---|
| A1 | `decisionValue` ties: cost is a constant median; unbounded openings get the same maximum regret | §4: 3,480,133.724 on every Detroit question; 4 of top 5 tied on $10K | DESIGN | `domain/researchFunnel.ts:191-233` | Cost from the question's lane history; regret bounded by the opening's own price × measured close rate, not `spread` | Bench case: two questions of differing consequence on one goal never tie; production top-10 has ≥8 distinct values |
| A2 | EXPIRED and REJECTED openings stay live and receive the highest research value | §4: top 5 on the $10K goal are expired; `researchOperation.ts:37` | IMPLEMENTATION | `researchOperation.ts:37`, `researchFunnel.ts:298`, report verdict scope (:459 vs :1061) | Exclude openings with a current REJECT decision or a past close date from the live set; one decision scope for report and funnel | `research report` shows no open question on an opening with a current REJECT; bench case |
| A3 | Tier 0 (price and plan questions) is funded first but has the lowest measured decision impact (15% vs 75%) | §7 table | DESIGN | `research/backlog.ts:55`, `researchAllocation.ts:332` | Order tiers by measured impact rate per category, recomputed daily from F-11's rows | 7-day impact rate of funded work rises; the tier order is read from rows, not a constant |
| A4 | No value-of-information stop per opening; no redirection to stronger openings | §4 | DESIGN | funnel | Stop an opening's research when the expected change in its plan value falls below the cost of a question | Bench: an opening whose remaining questions cannot change its verdict gets no new work |

### Cause B — the checks that exist report but do not enforce

| ID | Defect | Evidence | Type | Owner | Correction | Resolved when |
|---|---|---|---|---|---|---|
| B1 | Figure contradictions detected, never acted on | 49 found, 0 rejected (run 46810355214) | IMPLEMENTATION | `excerpts.ts:133` → claim gate | A divergent figure on a load-bearing link reopens the link and raises a reconciliation question | Contradictions with no open question = 0 |
| B2 | Posted price as willingness to pay is checked downstream only | `quant/challenge.ts:571` | DESIGN | `gate.ts` lane fit | A PRICE claim must state its nature (posted, quoted, paid); posted alone stays ESTIMATE | Gate case |
| B3 | Wage as price is checked only in planning sessions | `sessionPlanning.ts:831` | IMPLEMENTATION | `gate.ts` | Move the regex check to the research gate | Gate case |
| B4 | Evidence transfer across populations only widens the range | `goalScenario.ts:1400` | DESIGN | scenario | Require a stated bridge (same buyer type, same channel) or keep it UNKNOWN | Bench case |
| B5 | The verifier is the single judgment of support and scope, with no adversarial test | §5, §12 | MEASUREMENT | `bench/researchReliability` | Adversarial cases run against the real verifier | Measured precision and recall reported |

### Cause C — the knowledge model has no field for what the objective asks

| ID | Defect | Evidence | Type | Owner | Correction | Resolved when |
|---|---|---|---|---|---|---|
| C1 | No geography on opportunities; discovery passes `geography: null`; the funnel sets `markets: []` | §3 | DESIGN | `cash_opportunities` (migration), `discovery.ts:895`, `researchOperation.ts:553` | Add market or jurisdiction as a card fact read from the source, UNKNOWN when unstated (invariant 34) | Inventory reports openings by country |
| C2 | Combinations cannot express synergy, dependency or shared buyers | §6: `allocationReading.ts` never fills `synergies`, `dependsOn`, `buyerPools` | DESIGN | `allocationReading.ts`, card facts | Card facts for shared buyer and supplier-to-buyer links; research questions ask for them | A revision combining two openings carries a non-empty synergy or dependency |
| C3 | Discovery yield never steers where Brain looks | `yieldBalance` has no callers | IMPLEMENTATION | `discovery.ts` `fairOrder` | Order buckets and lenses by yield of qualified openings, with an exploration reserve | Bucket order changes with yield; recall bench |

| C4 | The same idea is not merged across routes (lead-safe ×3, virtual staging ×2 in the top 15) | §2 | INTELLIGENCE | `duplicate_of_id` marking | Mark an idea duplicate on payer + offer + market, not on title | No idea appears twice in the strongest list |
| C5 | Cards whose own arithmetic loses money (Campo −$795, #5 −$191) or that break standing owner constraints (physical work, federal-programme capability) stay live and rank high | §2 | VERIFICATION | screening | Reject on negative card economics or a failed standing constraint, with the reason | No live opening with negative card economics |

### Cause D — execution capacity is bound by things other than slots

| ID | Defect | Evidence | Type | Owner | Correction | Resolved when |
|---|---|---|---|---|---|---|
| D1 | **EXECUTION_STARVATION** (coordinator readiness defect 1): 5,285 ready; oldest 93.9 days; launch pass ≈20 per 2 h; 427 slots idle | §9 | OPERATIONS | launch pass (`researchOperation` launcher), free-lane controller | Launch to fill idle slots each pass; age enters selection so the tail is either served or retired as stale | Idle slots beside launchable work = 0 for 24 h; oldest ready < 7 days or retired with a reason |
| D2 | **STALE_LEASE** (coordinator readiness defect 2): items with no heartbeat for 15+ min | §9: 1 research, 2 support | OPERATIONS | lease reclaim | Reclaim at the heartbeat deadline, not only lease expiry | Coordinator shows 0 stale leases on 3 consecutive passes |
| D3 | Free lane held at 4 of 16 by database contention | §9 | OPERATIONS | DB pool, §61/§63 | Measure the contending queries; cut the heaviest | Free-lane target rises above 4 with no contention reading |
| D4 | 1,132 intents blocked on `NO_SURFACE_SERVES_THIS_PROJECT`; 200/200 bins unserved | `routines trace` 46810734454 | OPERATIONS | Routine surface membership (scheduling session) | Route the work to a project a surface serves, or add the project to a surface | Blocked count falls to 0 |
| D5 | 4 Routine surfaces exhausted on `NO_MCP`; Factory surface 1 needs reauth | `brain_operator_capacity` | ACCESS | account holder | Reconnect | Surfaces report healthy |
| D6 | Duplicate open fragments (same question, same or other packets) | inventory | IMPLEMENTATION | fragment proposal | Refuse a fragment whose question an open one already asks | Duplicate open fragments = 0 |

### Cause E — measurement says the wrong thing

| ID | Defect | Evidence | Type | Owner | Correction | Resolved when |
|---|---|---|---|---|---|---|
| E1 | Research "verified progress" counts only failure-memory repairs | `coordinator.ts:902`, `:934` | MEASUREMENT | coordinator | Count verified claims on core links, openings reaching READY, planner adoptions | The coordinator's figure equals the inventory's counts |
| E2 | Probe subjects count as planning verified progress | coordinator | MEASUREMENT | coordinator | Exclude subjects tagged as probes | Probe runs leave the figure unchanged |
| E3 | Learning is report-only for discovery yield, method rules and diagnosis; `recordMethodSelection` has no callers | §10 | IMPLEMENTATION | `reasoning/learning.ts`, discovery | Wire each to the decision it is meant to change | Each has a caller that changes an order |
| E4 | Queued research has no staleness record | §7 | MEASUREMENT | work items | Record the decision a queued question serves; retire it when that decision is made | Inventory shows the stale share |

### Cause F — integration gaps

| ID | Defect | Evidence | Type | Owner | Correction | Resolved when |
|---|---|---|---|---|---|---|
| F1 | The research toolkit is not used on persona goals (Detroit: 0 reads) | §4 | IMPLEMENTATION | persona-goal fragment path | Route persona-goal fragments through the toolkit like the $10K project | Detroit reads > 0 |
| F2 | The prioritization defects never became failure-memory entries | §11 | DESIGN | failure memory detectors | Detectors for A1 (ties) and A2 (research on rejected openings) | Failure memory records them on production |
| F3 | The single ready opening has not been adopted by a plan | §10 | DESIGN | handoff (release 05) | Planner decides ADOPT/DEFER with a reason (recorded since release 05) | A handoff decision exists for cop_6ec9dafa |
| F5 | 77 openings with an evidence-backed core chain were never handed to the planner; the handoff waits on a funnel READY verdict | §8: 78 core-chain, 1 delivered | INTEGRATION | `researchHandoff.ts`, the funnel | Hand over any live opening whose core chain is evidence-backed, as CONDITIONAL with its unknowns | Delivered ≥ core-chain count |
| F6 | The funnel re-issues READY for Campo on every pass after the planner deferred it, so nothing redirects | §4 histories | INTEGRATION | funnel | A DEFERRED handoff with a reason changes the funnel verdict until the evidence changes | Campo leaves READY or gains new evidence |
| F4 | Release pipeline: the Postgres suite failed on production 53fb658 (coordinator test raced a background pass), so no deploy reached Fly after 173c097 | runs 46817467241, 46817593032 | IMPLEMENTATION | `tests/coordinator.test.ts` | PR #1506 awaits the in-flight pass | Deploy of the canonical tip reaches Fly |

## 14. Integrated path to readiness

The order follows dependency: nothing upstream of a qualified opening matters until research reaches qualifying
work, and qualifying work cannot run until capacity is launched.

1. **Unblock the release (F4).** In progress: PR #1506. Estimate: hours.
2. **Stop funding dead openings (A2)** and **break the value tie (A1).** Both are local code changes in the funnel with
   bench cases. They redirect the existing research budget at once, with no new capacity. Estimate: 1–2 days.
3. **Launch into idle capacity (D1, D2, D6).** Fill idle slots each pass; reclaim on heartbeat; refuse duplicate
   fragments. Estimate: 1–2 days.
4. **Order tiers by measured impact (A3) and fix the progress metric (E1, E2).** The metric must exist before the
   effect of steps 2–3 can be measured. Estimate: 1 day.
5. **Enforce the checks that report (B1–B3) and use the toolkit on persona goals (F1).** Estimate: 2–3 days.
6. **Add geography and combination facts (C1, C2) and steer discovery by yield (C3).** Needs a migration on both
   chains. Estimate: 3–5 days.
7. **Measurement of the remaining susceptibilities (B4, B5, E3, E4, F2) and recall benches.** Estimate: 3–5 days.
8. **Operations outside code (D3–D5).** D4 belongs to the scheduling session; D5 needs an account holder.

**Estimate** [EST]: about 2–3 weeks of engineering for steps 1–7, based on the release cadence of releases 01–05
(one release per 1–2 days). Readiness is the structural standard of `INT-PLANNER-READINESS`, not a numerical
threshold, so the test is the resolution column above, read on production. Whether qualified openings then rise is
[UNKNOWN]: the defects above explain why they have not, but fixing them is necessary, not sufficient.
