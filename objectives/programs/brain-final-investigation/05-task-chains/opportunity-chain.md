# Opportunity chain (glass ball two): the actual chain from discovery to downstream use

Code verified at **HEAD `b2cec43`** (2026-12-03, merge of PR #1566). All `path:line` references are under `server/`
unless they say otherwise, at that SHA. Production behaviour is REPORTED from the dated readings named. No production
query was made. Labels follow `../CONVENTIONS.md`.

History and measured results: `../01-history/opportunity-glass-ball.md`.

---

## 0. The chain in one picture (documented intent vs observed)

```
 [S1 Discovery] --cash_opportunities DISCOVERED--> [S2 Screening] --cash_decisions REJECT/HOLD/PRIORITIZE-->
 [S3 Funnel pass (per goal, hourly)] --ADVANCE: cash_needs OPEN--> [S4 Launch: need -> mission -> packet]
 --research_fragments + work_items RESEARCH_FRAGMENT--> [S5 Execution: free lane / GPU / routines]
 --research_claims--> [S6 Gate + independent verify] --accepted claims--> [S7 Synthesis/audit]
 --claims applied--> [S8 Card facts / engine card / readiness] --state EVIDENCE_CARD/READY-->
 [S9 Funnel READY -> handoffTransition] --RESEARCH_FUNNEL_PASS.ready--> [S10 Planning: handoff decisions,
 revisions, allocation/portfolio] --> plan / goal
```

Observed on 2026-12-02 (REPORTED `objectives/programs/research-system/ASSESSMENT-2026-12-02.md` §1, §8):
2,611 unique openings → 2,560 screened → 1,621 with research → 78 with an evidence-backed core chain → **1** READY →
**1** handed over → **0** adopted → **0** combined → **0** executing.

---

## 1. Stage by stage

### S1. Discovery (create opening rows)

| aspect | at HEAD / observed |
|---|---|
| Responsible system | Cash Mode discovery; goal route proposals; index screening (§124); constructed arrangements (§81); feeds, dealflow and puzzle promoters |
| Implementation | `services/cash/discovery.ts`: `SEARCH_BUCKETS` :372 (fixed model-answered templates), `openDiscovery` :570, `openGoalDiscovery` :1113, `fairOrder` :1743 (least-asked first), `BARREN_ROUNDS = 3` :1817, `harvest` :2151, `runDiscovery` :2817, `createOpportunity` call :2320. `services/goals/routeProposal.ts:1768`, `:1878` (`createOpportunity` for route hypotheses). `services/knowledge/discovery.ts`: `runGoalDiscovery` :352, `discoverForLiveGoals` :702, `unexploredForRouteAsk` :820. `domain/opportunityDiscovery.ts:303 screenCombinations`. `services/cash/construct.ts` (constructed arrangements). Row insert: `repos/cashPortfolio.ts:171` (`createOpportunity`). FACT |
| Inputs | Model answers to bucket and lens questions; goal words; Census SUSB, CBP, Nonemployer, QCEW facts (`knowledge_facts`); held offers' card facts; feeds |
| Outputs | `cash_opportunities` rows (state `DISCOVERED`), `cash_discovery_rounds`, `knowledge_*` rows, constructed hypotheses |
| State transitions | Opening: → `DISCOVERED` (`domain/types.ts:7164-7173`: DISCOVERED, EVIDENCE_CARD, READY, EXECUTING, DELIVERING, COLLECTED, DECLINED, ARCHIVED). Duplicate marking via `duplicate_of_id` |
| Dependencies | A Cash Mode on the project (`harvest` returns [] without one, :2156-2157); the free/model route for bucket questions; Census bulk files |
| Execution resources | Discovery questions are research work (rounds → missions → free lane). Index screening is ordinary code over stored facts. FACT (code); the model route that answers is UNKNOWN per item |
| Persistence | `cash_opportunities`, `cash_discovery_rounds`, `knowledge_sources/facts/passes` |
| Scheduling | Russell loop: `runDiscovery(project.id, …)` per active sprint (`services/russell/loop.ts:2209`). Knowledge loop started at boot (`index.ts:992` → `knowledge/pipeline.ts:284 discoverForLiveGoals`). Route proposals inside goal planning. FACT |
| Verification | None at creation. "Market evidence enters afterwards, through the claim gate" (REPORTED assessment :146-147). A §124 candidate counts only when both sides rest on something published (REPORTED §124) |
| Failure behaviour | A bucket with 3 empty rounds stops (`:1817-1850`), with a 24 h cool-off. Abandoned rounds are diagnosed (`diagnoseAbandonedRounds` :2677) |
| Recovery | `staleUnlaunchedRounds` :1487; `reconcileOpportunitySignals` :2942 |
| Downstream consumer | S2 screening; S3 funnel (reads up to 2,000 rows per project, `research/researchOperation.ts:71-76`) |
| Documented vs observed | Intended: discover across industries, **countries**, markets and mechanisms (`release-01.md`). Observed 2026-12-02: 65% of openings are model-proposed route or scout hypotheses; no country field exists; `geography: null` (`cash/discovery.ts:895`); jigsaw combinations 0.3%; 775 duplicates plus 508 sharing a title; the same idea is not merged across routes (lead-safe ×3). `yieldBalance` (`cash/discoveryYield.ts:191`) has **no caller** (FACT, grep). Yield only adds prompt text (`yieldGuidance`, :1311) |

### S2. Screening (should this opening receive research at all?)

| aspect | at HEAD / observed |
|---|---|
| Responsible system | Goal screen and decision record |
| Implementation | `services/cash/screen.ts:83 screenOpportunity` (pure); `services/cash/decisions.ts:58 decideOpportunity`, `:307 decideOpenings`, `:126 recomputeFlaggedDecisions`; `services/cash/worthResearching.ts:247 notWorthResearching` (physical work, marketplace listings, closing windows, too small); `services/goals/materiality.ts` (TOO_SMALL_FOR_GOAL; changed b451d967e, 2026-12-02); `services/cash/retireListings.ts` (`releaseUnworthyResearch`, imported at `russell/loop.ts:170`). FACT |
| Inputs | Card facts (`screenFactsFor` :144), each live goal's limits (`liveGoalLimits` :175) |
| Outputs | `cash_decisions` (verdicts `REJECT`, `HOLD`, `PRIORITIZE`: `domain/cashDecisions.ts:5`), `is_current` flag, with reason; withdrawn `cash_needs` ("Not researched: …") |
| State transitions | Decision per (opening, goal); superseded decisions keep `is_current = 0`. Opening may go `ARCHIVED`/`DECLINED` |
| Scheduling | Inside Cash Mode `operate(project.id)` per tick (`russell/loop.ts:2569`; `cash/operate.ts:2124`) |
| Verification | Deterministic rules; reopen conditions (`cash_reopen_conditions`) |
| Failure behaviour | Unreadable goal terms hold the goal's funnel pass (`GOAL_TERMS_UNREADABLE`, `researchOperation.ts:830`) |
| Downstream | S3 funnel reads `cash_decisions` for this goal only (`researchOperation.ts:105`, :458) |
| Documented vs observed | Observed 2026-12-02: 2,029 openings HOLD with validation BLOCKED; 374 rejected. **Negative card economics do not reject** (Campo −$795; another −$191 stay live, C5). Physical-work and capability failures stay in the top-15 list (#6, #12). REPORTED assessment §2 |

### S3. Research funnel pass (decide which questions get research)

| aspect | at HEAD / observed |
|---|---|
| Responsible system | Research funnel (`INT-RESEARCH-SYSTEM` governs) |
| Implementation | `services/research/researchOperation.ts`: `researchFunnelTick` :1018 (due goals, ≤ 3 per tick, oldest first), `runResearchFunnel` :787, `funnelInputs` :454, `connectAdvanced` :607, `handoffTransition` :968. `domain/researchFunnel.ts`: `runFunnel` (:217 onward), `regretOf` :189, `decisionValue` :203, `byValue` :298. Gate: `services/intent/gate.ts` `transition` (called :815-820). FACT |
| Inputs | Live (`LIVE = ['DISCOVERED','EVIDENCE_CARD','READY']`, :37), non-duplicate openings; this goal's decisions; OPEN `cash_needs`; the goal's latest plan reading (value bounds); the median research-question minutes; previous passes; planning's EXHAUSTED actions (:399-411); goal terms |
| Outputs | `workstream_events` `RESEARCH_FUNNEL_PASS` (shape READY/ADVANCE/WAIT/DEFER/REJECT/DUPLICATE; advanced, deferred, rejected, ready, audit, handoff stages); `RESEARCH_FUNNEL_HELD` on a refusal; reconsideration requests (`repos/cashReconsideration.ts:342`); new or linked `cash_needs` via `raiseNeed` (`services/cash/needs.ts:43`) |
| State transitions | No opening state changes here. A need becomes OPEN (raised) or is linked |
| Execution resources | Ordinary code on the app server and database. No model |
| Persistence | `workstream_events` (append-only) |
| Scheduling | Russell pass `research-funnel` (`russell/loop.ts:1670` → `researchFunnelPass` :1058). Designed interval `FUNNEL_EVERY_MS` 60 min (:29); tick check every 5 min (:31). Under SHEDDING, one goal per throttle interval (#1422) |
| Verification | Referee DISPATCH gate, fail-closed (:815-821). Audit sample ≤ 5 per pass (:33) |
| Failure behaviour | A thrown pass goes to failure memory and the other goals continue (:1036-1041) |
| Recovery | The next due tick re-runs the goal |
| Downstream | S4 (needs), S9 (ready list), the report (`researchReport` :1046) |
| Documented vs observed | **A1 (value tie), FACT at HEAD:** every question gets `costMinutes: null` (:518, :545), so cost is the median (`researchFunnel.ts:199`). Any opening without both bounds gets regret = `spread` (:191, :222). Observed: 3,480,133.724 on every Detroit question (run 46810485522). **A2 (dead openings), FACT at HEAD:** an EXPIRED opening without a REJECT on *this* goal stays in LIVE, and `byValue` sorts any window ≤ 1 day first, past ones included (:298-303). Observed: the top five $10K questions were on EXPIRED openings (run 46810355214). **C1:** `markets: []` (:555). **Cap:** each goal's latest pass advanced exactly 9 (REPORTED assessment :359-361). **Cadence:** about 6.7 h between passes per goal against a designed 60 min (REPORTED `AUDIT-2026-12-01.md:235-236`) |

### S4. Launch: need → mission → packet → fragments

| aspect | at HEAD / observed |
|---|---|
| Responsible system | Cash operate (dependent work), Russell launch, research packets |
| Implementation | `services/cash/operate.ts:1400 startDependentWork` (step at :2285); `services/russell/planning.ts:404 judgeCandidate`; `services/russell/compiler.ts:611 compileMission`; `services/russell/launch.ts:223 launch`; `services/research/startPacket.ts:358 startPacket`; `services/research/packetRunner.ts:1538 advancePacket` (approval envelope, :43); `repos/research.ts:648 createFragments` (fragment dispatch gate). Launch limits `SLOT_FILL_PER_TICK = 5`, `SLOT_FILL_MAX_PER_TICK = 30`, `LAUNCH_FILL_BUDGET_MS = 30_000` (`russell/loop.ts:178-182`); 5 under SHEDDING (:2890). Backlog tiers `research/backlog.ts:54-75` (tier 0 price/plan questions, 1 search rounds, 2 goal opening research). Purpose shares `goals/researchAllocation.ts` (`MIN_PURPOSE_SHARE` 0.03, :73). FACT |
| Inputs | OPEN `cash_needs`, `russell_candidates`, the approval envelope, slot counts |
| Outputs | `russell_missions`, `research_orchestrations` (packets), `research_fragments` (PLANNED/QUEUED), `work_items` RESEARCH_FRAGMENT |
| State transitions | Packet: QUEUED → PLANNING → (AWAITING_APPROVAL) → RESEARCHING → SYNTHESIZING → AUDITING → COMPLETE / COMPLETE_WITH_GAPS / NEEDS_HUMAN / FAILED / CANCELLED / INTERRUPTED / PAUSED_QUOTA (`domain/types.ts:733-752`). Fragment: PLANNED → QUEUED → RUNNING → VALIDATING → ACCEPTED / BLOCKED / REJECTED / CANCELLED / NEEDS_HUMAN (`domain/types.ts:772-782`) |
| Scheduling | Each Russell tick (30 s, `RUSSELL_TICK_MS`) runs the launch pass after reconciliations |
| Verification | Judgement (`answeredByArchive` can end a round), compile refusal, approval envelope (invariant 19) |
| Failure behaviour | Packets can wait for approval: 5 awaiting plan approval on 2026-12-03 (REPORTED surge report :175) |
| Documented vs observed | **Launch rate.** About 20 launches in 2 h against 315–330 launchable ideas (2026-12-02); 324 launchable flagged idle on 2026-12-03. REPORTED. The watchdog change 0a23be892 (2026-12-03) says research slots are not idle while the free lane is backed up, so part of the "idle slot" reading is a false positive. **The binding limit is downstream execution (S5), not slot count.** INFERENCE (rests on the commit message and the S5 readings). **Duplicates:** 1,779 excess open fragments across packets; the Texas lot packet was copied 4× (D6). **Tier order:** tier 0 has 15% decision impact against 75% for opening research (A3, REPORTED); tiers are constants at HEAD (FACT) |

### S5. Execution of research work items

| aspect | at HEAD / observed |
|---|---|
| Responsible system | Durable work queue; free research lane (§85, §86); GPU lane (RunPod); Claude routines (owner-directed goals only, §118) |
| Implementation | `repos/workQueue.ts:508 claimWork` (compare-and-swap on `lease_generation`); `services/freeLane/worker.ts` (claims RESEARCH_FRAGMENT/VERIFY/SYNTHESIZE/AUDIT, :58-61); `services/freeLane/capacity.ts` (`decideTarget`); `mcp/sourceTools.ts:88` `brain_fetch_source` → `services/sources/snapshots.ts:112 readSourceSaved`; `services/sources/excerpts.ts:133 compareFigures`; `.claude/skills/research-worker/SKILL.md`. Routine admission: `purposeAdmitsSql` / `ownerDirectedGoalBinSql` (§84, §118). FACT (code); §-text REPORTED |
| Inputs | Leased work item, fragment assignment (`brain_get_assignment`), sources |
| Outputs | `research_claims` (via `brain_submit_claims`), `SOURCE_READ` events, `source_snapshots` |
| State transitions | work_items QUEUED → LEASED → SUCCEEDED / FAILED / CANCELLED (`domain/types.ts:4762`) |
| Execution resources | Free models via OmniRoute `auto/best-coding` (a router; the served model was unrecorded before #1549); gpt-oss-20b on RunPod at $0.22/h (pod `2hqaqvx1997kff`); routines only for owner-directed goal bins. REPORTED `WORK-RECORD.md:175-200`; `CLAIM-AUDIT-2026-12-02.md:88-97` |
| Scheduling | Free-lane slots pull continuously (controller every 30 s). Routines are fired by the dispatcher |
| Verification | Quotes are copied by Brain from numbered sentences (§86, `sentencesOf`/`citedExcerpt`) |
| Failure behaviour | A retryable fail goes to backoff and the attempt budget. A lease expiry redelivers (REPORTED `WORK-RECORD.md:271-272`) |
| Documented vs observed | **Database-bound.** Free lane held "Brain database saturated" / GPU held "database connections contended" on 11-14, 11-26, 11-30, 12-02 and 12-03 (REPORTED; see history §7b M-A). Backlog 5,173 (12-01) → 5,285 (12-02) → 5,576 (12-03). Queued fragments wait a median 104 h, p90 159 h (12-02). **Unserved projects:** 1,132 intents BLOCKED `NO_SURFACE_SERVES_THIS_PROJECT` (12-02). **Toolkit:** 0 reads on the Detroit persona goal (12-02) |

### S6. Claims gate and independent verification

| aspect | at HEAD / observed |
|---|---|
| Responsible system | Evidence gate; verifier admission |
| Implementation | `services/research/gate.ts:368 applyGate`, `:345 laneFitFailure` (market statistic cannot stand as payer or price), `:954 fragmentPasses`, `:1021 classifyBlock` (WORK_FAULTED, NOTHING_SURVIVED, REQUIRED_LANE_EMPTY, MOSTLY_REJECTED, …, :975-1000). `services/research/submission.ts:366 gateFragment` (`acceptanceTransition` :347, enforced :386-387). `services/research/auditAdmission.ts:119 auditAdmission`, `:123` RESEARCH_VERIFY → `verifierAdmission` (the producer cannot verify its own work, :198). FACT |
| Inputs | Submitted claims (sourceUrl, evidence_lane, excerpt), the verifier's `supportsClaim` / `scopeMatch` verdicts |
| Outputs | `research_claims.accepted`, contradiction marks, fragment ACCEPTED/BLOCKED with a cause |
| Execution resources | RESEARCH_VERIFY items on the same lanes as S5 (a different principal) |
| Scheduling | A verify work item is queued after submission |
| Failure behaviour | A fragment whose claims are mostly rejected is blocked whole; accepted claims inside a BLOCKED fragment do not enter synthesis |
| Documented vs observed | Enforced (FACT). Observed 12-02: 1,136 claims rejected on the $10K project; 49 figure contradictions flagged and **none acted on** (B1); posted price vs paid price and wage-as-price are not checked at the gate (B2, B3); the verifier is the single judgement of support and scope and has **no adversarial test** (B5). Verify items queued: median 17 h, p90 42 h. REPORTED assessment §5, §8 |

### S7. Synthesis and audit

| aspect | at HEAD / observed |
|---|---|
| Implementation | `services/research/packet.ts:143 assessPacket` (mandatory coverage); RESEARCH_SYNTHESIZE and RESEARCH_AUDIT items (`packetRunner.ts`) |
| Outputs | A filed document; packet outcome COMPLETE / COMPLETE_WITH_GAPS / NEEDS_HUMAN |
| Documented vs observed | 11-17: parked rounds with accepted claims at NEEDS_HUMAN or RUNNING were never re-synthesized after their cause was fixed (diagnosis F7, REPORTED). 24 h to 12-02: 82 synthesize and 245 audit items done (REPORTED). For **commercial** opportunity research the decisive path is S8 (claims applied to card facts), not the filed document. INFERENCE (rests on `applyResearchAnswers` reading claims, not documents) |

### S8. Claims applied to openings (quantification)

| aspect | at HEAD / observed |
|---|---|
| Implementation | `services/cash/answers.ts:349 applyResearchAnswers` (called in `operate` :2261 and in planning `sessionPlanning.ts:1369`), `:247 assessResearch`; `services/cash/card.ts:119 evidenceCard`; engine card `cash/engineCard.ts`; `domain/openingReadiness.ts:80 readinessStage` (SUPPORTED only when payer, offer/price, fulfilment and payment are ESTABLISHED); `services/cash/opportunities.ts:425 markReady` (called by `cash/operate.ts:1250`, `:1765`, and `routes/cash.ts:897`); `domain/opportunityModel.ts` (19 dimensions). Monetization filing: `services/cash/monetization/commissionPass.ts:812-813` (`attributeForLane`). FACT |
| Outputs | `cash_card_facts` (kind EVIDENCE / ESTIMATE / RECOMMENDATION), resolved `cash_needs`, opening state EVIDENCE_CARD → READY |
| Failure behaviour | An owed field not taken is DETECTED in failure memory (F-12); RETAINED is computed but not persisted (REPORTED `REPAIR-RECORD.md:32`) |
| Documented vs observed | Observed 12-02: 78 openings with an evidence-backed core chain, 66 with demand/price/costs/acquisition, 31 strict. 509 openings stop at payment and settlement, a link whose answer (payout timing) is largely shared across openings (audit H-2: possible evidence-reuse failure, not investigated). The inventory itself misread production field names until #1510 (`buyingEvidence`, `buyerVolume`, `access`, `directCosts`, `requiredCapital`). REPORTED |

### S9. Funnel READY → handoff to planning

| aspect | at HEAD / observed |
|---|---|
| Implementation | `runFunnel` READY decision when `stage === 'READY_FOR_PLANNING'` (opening state READY/EXECUTING/…) or PROMISING with no decisive question (`researchFunnel.ts:233-271`). `handoffTransition` (`researchOperation.ts:968-1003`): withhold without payer or mechanism; referee RESEARCH_HANDOFF gate; stage per opening (`handoffLinks` :1283). `readyFromPasses` :1179. FACT |
| Outputs | `RESEARCH_FUNNEL_PASS.detail.ready`, `.handoff` stages |
| Downstream | Planning reads handed-over openings from the pass events (`sessionPlanning.ts` `handedOpenings`, then `recordHandoffDecisions` :2437) |
| Documented vs observed | **The handoff is gated on the funnel's verdict, not on the card.** 77 openings with an evidence-backed core chain were never handed over (F5). The one opening handed over (Campo) is re-issued READY on every pass after planning DEFERRED it: `funnelInputs` reads planning EXHAUSTED actions (:399-411) and never the handoff decisions. FACT (code), REPORTED (production) |

### S10. Planning consumption, combination and downstream use

| aspect | at HEAD / observed |
|---|---|
| Implementation | `services/planning/sessionPlanning.ts:2437 recordHandoffDecisions` (ADOPTED / REJECTED / DEFERRED / UNCHANGED_JUSTIFIED, bound to the governing intent; called at :2653); `:2495 handoffConsumption`; `services/planning/researchHandoff.ts:12 readResearchHandoff` (reads `cash_needs` `question:%`); `services/quant/allocation.ts`, `services/goals/allocationReading.ts`, `services/quant/portfolio.ts` (Monte Carlo); `goals/portfolioNeeds.ts sendAllocationNeeds` (remainder becomes research needs). FACT (paths); line-level reads of the allocation files REPORTED from the assessment |
| Outputs | `workstream_events` PLANNING_HANDOFF decisions, plan revisions, plan readings (`gpr_…`) with allocation, new `cash_needs` |
| Scheduling | Planning continuation and brain runs per goal (planning glass ball) |
| Documented vs observed | 12-02: 1 handed over → 1 DEFERRED (EXPLORATORY), 0 ADOPTED. 8 opportunities appear in 68 revisions; **0 revisions combine two openings**. `allocationReading.ts` never fills `synergies`, `dependsOn` or `buyerPools` (C2, REPORTED). Execution: 0 (no commercial authorization) |

---

## 2. Handoff table: where work is lost, stranded, duplicated, mis-decided or delayed

Columns: **H** = handoff; **failure class**; **mechanism (code at `b2cec43`)**; **production evidence (dated)**; **label**.

| # | handoff | failure class | mechanism | production evidence | label |
|---|---|---|---|---|---|
| H1 | Model bucket answer → opening row | **Detached from objective / duplicated** | Discovery is template-driven; yield does not steer (`yieldBalance` uncalled); ideas are not merged across routes | 65% hypotheses; 775 duplicates + 508 same-title; lead-safe ×3 in top 15 (12-02) | FACT (code) / REPORTED |
| H2 | Opening → market/jurisdiction | **Lost** (the attribute is never recorded) | `geography: null` (`cash/discovery.ts:895`); `markets: []` (`researchOperation.ts:555`); no column | Persona goals in Mexico City, Lisbon, Manchester and Toronto exist; their openings carry no market (12-02) | FACT / REPORTED |
| H3 | Opening → screening verdict | **Incorrectly completed** (dead or losing openings kept live) | No rejection on negative card economics or on a failed standing constraint | Campo −$795 READY; #5 −$191; #6, #12 in the top 15 (12-02) | REPORTED |
| H4 | Screening → funnel live set | **Incorrectly prioritised / wasted** | `LIVE` set (:37) plus per-goal REJECT only; `byValue` funds past-closing windows first (`researchFunnel.ts:298-303`) | Texas lot J12/J18: REJECT EXPIRED on 8 days, then funnel REJECT 21 more times; top 5 $10K questions on expired openings (12-02) | FACT / REPORTED |
| H5 | Funnel value → which question is asked | **Arbitrary order** | Constant cost and `spread` regret (`researchFunnel.ts:189-222`; `researchOperation.ts:518,545`) | 3,480,133.724 on every Detroit question; 4 of top 5 tied on $10K (12-02) | FACT / REPORTED |
| H6 | Funnel pass → next pass | **Delayed** | 3 goals per tick, oldest first; 1 goal per interval under SHEDDING; 33 live targeted goals, 30 of them persona or evaluation goals | ≈ 6.7 h between passes per goal vs 60 min designed (12-01); funnel stopped entirely 11-30 17:01 → 22:29 | REPORTED |
| H7 | Funnel ADVANCE → open need | **Capped** | Capacity minutes from measured workers; each goal's latest pass advanced exactly 9 (12-02) | $10K goal waits on 438, Detroit on 496 (12-02) | REPORTED |
| H8 | Need → mission → packet (launch) | **Delayed indefinitely / stranded** | Launch fill 5–30 per tick within 30 s; the backlog serves the newest or highest tier first | Oldest ready item 93.9 d (12-02), later identified as one orphan in a project nobody serves; owner goal project oldest 27.5 d (`execution-reliability/WORK-RECORD.md:191-196`); 7,017 queued ideas, 82% tied to no goal | REPORTED |
| H9 | Packet plan → approval | **Dependent on manual intervention** | `AWAITING_APPROVAL` status ("waiting for a person to say the plan is right", `domain/types.ts:740-742`); approval envelope | 5 packets awaiting plan approval (12-03 surge report :175). Whether an envelope covers them: UNKNOWN | FACT / REPORTED |
| H10 | Packet → duplicate fragments | **Duplicated** | No refusal of a fragment whose question an open one already asks | 1,779 excess open fragments across packets; the 18-fragment Texas packet copied to 4 lots (12-02) | REPORTED |
| H11 | Work item → worker (routing) | **Stranded** | Routines admit only Brain-improvement and owner-directed-goal bins (§84, §118); persona and evaluation projects have no routine member | 1,249 `NO_SURFACE_SERVES_THIS_PROJECT` (11-30); 1,132 blocked, 200/200 bins unserved (12-02) | REPORTED |
| H12 | Work item → free lane / GPU | **Delayed** (database-bound) | Controller halves or holds on DB pressure (§86) | 5,576 waiting, 21 accepted/h, GPU target 16 held (12-03); median fragment wait 104 h (12-02) | REPORTED |
| H13 | Worker → source | **Lost** (unreadable / refused) | Search providers refuse; Firecrawl ceiling; DNS; bot walls | SOURCE_ACCESS 458 blocks/7 d (10-18); 70% of searches refused (11-26) | REPORTED |
| H14 | Worker answer → claim submission | **Lost** | Free-model output fails cite/quote checks; 0-claim answers dropped | 21 accepted vs 80 failed (11-03); 1,116 WORK_FAULTED in 7 d (11-17) | REPORTED |
| H15 | Claim → monetization attribute filing | **Lost** (before 11-17) / **UNKNOWN** after | Lane-id mismatch (diagnosis F6), fixed #1023 (`commissionPass.ts:144,170,812-813`) | 13/515 answered (11-17); no reading after the fix | FACT (fix) / UNKNOWN (effect) |
| H16 | Claims → fragment acceptance | **Incorrectly rejected** (good claims discarded with bad) | A mostly-rejected fragment is blocked whole; accepted claims inside BLOCKED fragments do not enter synthesis | 709 accepted claims in BLOCKED fragments (10-18); 9,890 BLOCKED fragments total (12-02) | REPORTED |
| H17 | Verifier verdict → accepted | **Unmeasured correctness** | Single model verdict, enforced by code | No adversarial test of the real verifier (B5, 12-02) | REPORTED |
| H18 | Figure contradiction → decision | **Lost** (reported only) | `compareFigures` (`sources/excerpts.ts:133`) flags; nothing reopens a link | 49 found, 0 acted on (12-02) | FACT / REPORTED |
| H19 | Source change → plan | **Partly consumed** | `propagateSourceChange` (`sources/changes.ts:63`) reopens openings; planning re-derives on its next revision only | 10 openings reopened, 11 claims unjudged with no owner (12-01) | REPORTED |
| H20 | Parked round → re-synthesis | **Stranded** | Rounds parked NEEDS_HUMAN or RUNNING are not retried after their cause is fixed (F7) | Dozens of cash-mode packets (11-17); 129 + 33 abandoned rounds in 7 d (12-03), cause under investigation | REPORTED; UNKNOWN (fix) |
| H21 | Accepted claims → card facts | **Partly consumed** | `applyResearchAnswers` per Cash tick; RETAINED not persisted | 509 openings stopped at payment although payout-timing claims exist (H-2, not investigated) | REPORTED |
| H22 | Card (core chain established) → funnel READY → handoff | **Stranded** (the cheapest gain) | The handoff reads only the funnel's `ready` list; READY requires state READY or no decisive question | 77 of 78 core-chain openings never handed over (12-02) | FACT / REPORTED |
| H23 | Planning DEFERRED → funnel | **Repeated / no redirection** | `funnelInputs` reads EXHAUSTED actions only (:399-411), not `recordHandoffDecisions` output | Campo re-issued READY on every pass since 11-30 after DEFERRED (12-02) | FACT / REPORTED |
| H24 | Handoff → plan adoption | **Rejected / unadopted** | Planning adopts only into a revision carrying the current intent; EXPLORATORY openings are DEFERRED | 0 ADOPTED (12-02) | REPORTED |
| H25 | Single openings → combination | **Never formed** | Synergy, dependency and buyer-pool fields are never filled (C2) | 0 combined revisions of 68 (12-02) | REPORTED |
| H26 | Research output → progress measurement | **Incorrectly completed / mis-measured** | Coordinator research `verifiedProgress` counts failure-memory repairs only (`domain/coordinator.ts:954`) | Coordinator reported zero research progress (12-02) | FACT / REPORTED |
| H27 | Queued research → staleness | **Delayed indefinitely** | No record of which decision a queued question serves (E4) | 4,998 queued fragments, median 104 h; 944 held on paused goals (12-02) | REPORTED |
| H28 | Goal terms → selection | **Held** (by design) | `GOAL_TERMS_UNREADABLE` holds the pass (`researchOperation.ts:830`); an unreadable referee holds dispatch | Not observed held in the 12-02 assessment; the funnel ran 165 passes in 24 h | FACT / REPORTED |
| H29 | "Too busy to derive" → owner view | **Lost visibility** | Late derivations under pool saturation (#1418 fix; F-14 NOT REPAIRED) | All goals NOT_DERIVED on 11-14 and on 12-01, after a reported fix on 11-30 | REPORTED |

---

## 3. Intended vs observed, summarised

| link | documented intent (where) | observed (dated) |
|---|---|---|
| Discovery breadth | "across industries, countries, markets and monetization mechanisms" (`release-01.md:18`) | No country field; 65% model hypotheses; 0.3% jigsaw (12-02) |
| Investigation order | "decision value per minute" (`WORK-RECORD.md:81-82`) | Ties and expired openings first (12-02); code unchanged at HEAD |
| Verification | "independent principal", contradictions "reported and never averaged" (`WORK-RECORD.md:216`, §126) | Independence enforced; contradictions never acted on |
| Quantification | 11-link engine card, readiness stage (release 04) | 78 core-chain, 31 strict (12-02); negative economics stay live |
| Prioritisation | Tier 0 first (`backlog.ts:54-75`) | Tier 0 has the lowest decision impact (15% vs 75%) |
| Combination | Marginal allocation with synergies, dependencies, pools (`WORK-RECORD.md:83-85`) | 0 combinations; fields never filled |
| Delivery to planning | "A READY opening is planning's" (`WORK-RECORD.md:69-70`) | 1 handed, 0 adopted; 77 core-chain openings stranded |
| Throughput | Free lane grows ×2 while research waits (§86) | Held at 4–8 by DB contention; backlog grew 5,173 → 5,576 (12-01 → 12-03) |

INFERENCE (rests on the handoff table): the chain's losses are not concentrated in one stage. They sit at three
classes of boundary:
1. **Capacity boundaries** (H6, H8, H11, H12): database contention and routing.
2. **Selection boundaries** (H3–H5, H7, H10): value ties, dead openings, duplicates.
3. **Consumption boundaries** (H16, H18, H20–H25): produced evidence that the next owner does not read.

The 12-02 assessment's "cheapest gain" (H22) and its first repairs (H4, H5) are local code changes. At HEAD they are
unimplemented (FACT). Whether fixing them raises qualified, adopted openings is UNKNOWN (history U-8).
