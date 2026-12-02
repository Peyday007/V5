# Production assessment of the opportunity glass ball — 2026-12-02

Owner text: `release-06.md` (verbatim). Governing objective: `INT-RESEARCH-SYSTEM` v1 (`1e5ad32df3f0…`), general
opportunity intelligence. No individual commercial goal is used as the measure. Read from production on 2026-12-02,
04:00–05:30 UTC, serving revision 173c097 (release 04 + 05). No spending or outside contact.

Labels: **[FACT]** read from a production row or log (run id given), **[DERIVED]** computed from facts here,
**[CODE]** what the deployed code does (file:line), **[EST]** an estimate with its basis, **[UNKNOWN]** not
established, with what is missing.

Sources:
- Admin runs: `coordinator status` 46809919751, `research backlog` 46810162057, `research funnel` 46810281684,
  `research report` (the $10K goal) 46810355214, `research report` (Detroit persona goal) 46810485522,
  `utilization show` 46810548996, `routines trace` 46810734454, `research inventory` INVENTORY_RUN.
- `brain_operator_capacity` at 04:25Z.
- The baseline audit `AUDIT-2026-12-01.md` (2026-12-01 ~20:00Z).

<!-- INVENTORY-SECTIONS -->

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

Concentration, repetition, origin and examples are in the inventory sections above (from `research inventory`).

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

Research histories are in the inventory section.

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

Combinations found in production are in the inventory section.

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

<!-- FUNNEL-SECTION -->

## 9. Execution and resource efficiency — reconciling the coordinator's conditions

| Reported condition | Current reading | Reconciliation |
|---|---|---|
| 33 running research workflows | [FACT] 33 live targeted goals in `research funnel`; the coordinator counts each goal's funnel as "RUNNING" | These are goals with recent funnel passes, not concurrent executions. Current concurrent executions: free lane 6–20 in flight, research slots 105–112 running |
| 30 completed / 9 failed per hour | [FACT] coordinator 04:27Z window: 46 done / 8 failed. 24 h: 401 fragments, 197 verify, 82 synthesize, 245 audit, 38 plan done; 113 failed | About 15% of items fail; the failure mix is in the inventory |
| 5,280 ready tasks | [FACT] free-lane waiting 5,285 | Persistent: 5,264 at 02:52Z → 5,285 at 04:23Z. Inflow exceeds service |
| 28.5-hour median queue wait | [FACT] now: median wait of executed items 4.15 min; oldest ready 93.9 days | The 28.5 h figure was the wait over the ready queue. Executed items are picked fresh, so the old tail starves. Both are true; they measure different populations |
| 4,984 duplicated fragments | Counted from identical payloads. The inventory counts open fragments with the same question, within one packet and across packets | Identical payloads across goals can be legitimate per-goal research. Semantics in the inventory section |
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

The fractions of work that are useful, repeated, on rejected openings, waiting or retrying are in the inventory section.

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
