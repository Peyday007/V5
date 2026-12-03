# Glass ball two (opportunity): dated history, measured results, failures, current status

Scope: discover, investigate, verify, quantify, prioritize and combine commercially valuable opportunities across
industries, geographies and monetization mechanisms. This covers the research engine (packets, fragments, claims gate,
synthesis), the saved-source toolkit, discovery and screening, monetization questions, Cash Mode, the research funnel,
ranking, and the handoff to planning.

Compiled 2026-12-03 against HEAD `b2cec43` (merge of PR #1566). No production query was made for this file. Every
production figure below is REPORTED from the document named beside it. Labels follow `../CONVENTIONS.md`.

Companion: `../05-task-chains/opportunity-chain.md` (the stage-by-stage chain at HEAD).

---

## 1. Owner releases (demands) for this glass ball

Owner text lives in `objectives/programs/research-system/release-0N.md`. Dates come from each file's header or the
work record.

| date | release | what the owner demanded (summary; verbatim text in the file) | label |
|---|---|---|---|
| 2026-11-30 | research-system `release-01.md` | "Make Brain exceptionally efficient at discovering, investigating, verifying, quantifying and combining commercially valuable opportunities throughout the global economy. Maximize actionable economic value discovered relative to research time, compute, capital and required owner involvement." Discover across industries, countries, markets and mechanisms. Avoid waste. Avoid overlooking the unconventional. Build evidence-backed models. Combine. Supply planning. Make it transparent. "This is an implementation assignment." | FACT (`release-01.md:1-36`) |
| 2026-12-01 | `release-02.md` | Integrate the Agent Toolkit Team (saved, versioned sources; `brain_fetch_source` / `readSourceSaved`; excerpts; figure comparison; research-worker skill). Route every web-reading research task through it. Deliver decision-ready openings to planning. | FACT (`release-02.md:1-40`) |
| 2026-12-01 | `release-03.md` | Attach the shared instruction-fidelity team and referee. Register the research objective as a governing intent. Make instructions govern actual transitions. | FACT (`release-03.md:1-40`) |
| 2026-12-01 | `release-04.md` | "IMPLEMENT THE OPPORTUNITY GLASS BALL'S AUDIT REPAIRS NOW": F-01..F-15 from `AUDIT-2026-12-01.md`. "No finding disappears because another was fixed." | FACT (`release-04.md:1-40`; quote from `REPAIR-RECORD.md:3-4`) |
| 2026-12-01 | `release-05.md` | Connect the instruction team to BOTH glass balls. A computed refusal must not be discarded. | FACT (`release-05.md:1-40`) |
| 2026-12-02 | `release-06.md` | A full production assessment: inventory, the 15 strongest opportunities, discovery and research intelligence, combination, prioritization, funnel, efficiency, learning, defects, and the fastest path. "Do not substitute architectural descriptions or intended behavior for demonstrated capabilities." | FACT (`release-06.md:1-40`) |

Earlier owner orders that shaped this glass ball. Each is REPORTED from the architecture record or the evidence doc
named.

| date | order | where recorded |
|---|---|---|
| 2026-09-15 | Cash Mode: a temporary section that searches broadly and builds a cash portfolio | `docs/CASH.md` (added 1dd726293) |
| 2026-09-20 | The monetization possibility ledger: keep every way of being paid, not one | `docs/MONETIZATION.md`; §49 |
| 2026-10-14 / 10-18 | Opportunity Intelligence and Research Expansion | `docs/OPPORTUNITY-INTELLIGENCE-PLAN.md` (plan only, against `fd673c6`) |
| 2026-11-02 | "I DO NOT WANT TO PERFORM PHYSICAL WORK" becomes a permanent rule | `docs/CASH-10K-RESULT.md:5-7`; PRs #445, #447, #448 |
| 2026-11-03 | Paid Claude routines do Brain-improvement work only (§84) | `docs/ARCHITECTURE-RECORD.md:14070-14077` |
| 2026-11-04 | Map a reliable autonomous research system and prove it on production (§88) | `docs/evidence/RESEARCH-CAPABILITY-MAP-2026-11-05.md:3-5` |
| 2026-11-05 to 11-08 | The $10K chain: test every stage, repair, select, close gaps | `docs/evidence/10K-*.md` |
| 2026-11-14 | "THE PRIORITY IS THE PLAN. FOCUS RESOURCES THERE." Intelligence recovery (Surge B) | `docs/INTELLIGENCE-RECOVERY-2026-11-14.md:3-6`; §118 |
| 2026-11-23 | "Restore productive utilization of existing resources: Claude routines 0/12" | §118, `docs/ARCHITECTURE-RECORD.md:17195-17197` |
| 2026-11-24 | Brain acquires public commercial knowledge itself (§122) | `docs/ARCHITECTURE-RECORD.md:17446` |
| 2026-11-29 | Discover and compare substantially more, combining buyers, offers and channels (§124) | `docs/ARCHITECTURE-RECORD.md:17624-17627` |

---

## 2. Chronology of implementations, claims and measurements

Each row is one dated event. "Claimed" is what a record said at the time. "Measured" is a production reading with its
run id where one was given.

### 2.1 Foundations (Aug–Oct 2026)

| date | event | claimed | measured / later evidence | label |
|---|---|---|---|---|
| 2026-08-28 | Step 9 research packets: pull-model workers, fragments, gate, verify, synthesize, audit | Packets and fragments with a seven-condition gate | — | REPORTED `docs/RESEARCH-PACKETS.md` (added f804b53e7) |
| 2026-09-15 | Cash Mode and discovery; "Discovery produces the portfolio" | `cash/discovery.ts` created (06dedd8e8) | — | FACT (git) |
| 2026-09-18 | Research Intelligence: "the faculty that decides what to learn" | The run "is live and proven: plan, fragment, verify, gate, synthesize, audit" | — | REPORTED `docs/RESEARCH-INTELLIGENCE-V1.md:16-20` |
| 2026-09-20/23 | Monetization ledger and commissions (`commissionPass.ts` created c6a9acc93, 09-23) | Every way of being paid is preserved and researched | 2026-10-13: "66 asked, 2 answered"; 2026-10-17: "182 monetization questions asked, 6 answered" | REPORTED `docs/SESSION-F-CLOSEOUT-2026-10-13.md:215`; `docs/FRIEND-ACCOUNT-USAGE-AUDIT-2026-10-17.md:181` |
| 2026-10-18 | **Baseline** before Opportunity Intelligence (Cash report run 39088488312, revision 36a2b70) | — | 255 opportunities: QUALIFIED 0, READY_TO_TEST 1. Of 255 found, 143 re-found duplicates. 84 openings permanently dead: nothing could reconsider ROUNDS_SPENT, DISQUALIFIED or EXPIRED. 7 days: 1,177 fragments judged, 163 accepted (13.8%), 1,014 blocked. Block causes: SOURCE_ACCESS 458, SOURCES_UNREADABLE 134, VERIFIER_INSUFFICIENT 134, NO_GATE_VERDICT 129, REQUIRED_LANE_EMPTY 79. 709 accepted claims sat inside BLOCKED fragments. Packets all-time: COMPLETE 88, NEEDS_HUMAN 203, CANCELLED 647. Refinement "stopped: no opening is eligible" | REPORTED `docs/OPPORTUNITY-INTELLIGENCE-BASELINE-2026-10-18.md:1-97` |
| 2026-10-17 | Friend-account usage audit | — | 3,470 routine sessions in 7 days produced 80 accepted completions and 5,615 hand-backs | REPORTED baseline doc :62-66 |
| 2026-10-30 | `brain_fetch_source`: workers read unreachable public sources through Brain (#368) | Sources blocked in the worker's environment become readable | First tool of the research toolkit; see §3 | FACT (git 4dedcb982) |

### 2.2 November: lane changes, the $10K chain, starvation

| date | event | claimed | measured / later evidence | label |
|---|---|---|---|---|
| 2026-11-01 | §81: construct mechanisms nobody published (`cash/construct.ts`, #393) | Brain builds arrangements, labelled as hypotheses | 2026-12-02: 230,627 constructed arrangements generated, 97 judged (40 confirmed, 57 refuted); "99.96% are never judged" | FACT (git 47d6b0ba6); REPORTED `ASSESSMENT-2026-12-02.md:83-84` |
| 2026-11-03 | §84 brain-only mode: commercial (`PLAY_RESEARCH`) bins taken from Claude routines | — | §85: "The restriction displaced the work and named a replacement that did not exist as a worker, and nothing checked" | REPORTED `docs/ARCHITECTURE-RECORD.md:14125-14133` |
| 2026-11-03 | §85 free research lane (`freeLane/worker.ts`, #456) drains commercial research on free models | The free lane is the consumer for displaced commercial research | §86: in 24 h, 21 accepted submissions against 80 that failed Brain's quote-and-cite checks | FACT (git 3fcb709da); REPORTED `docs/ARCHITECTURE-RECORD.md:14181-14184` |
| 2026-11-04 | §33 source-access routes (DIRECT, CONNECTOR, BROWSER, FIRECRAWL, SITEMAP, ARCHIVE) | Every research read goes through `readSource` | — | REPORTED `docs/SOURCE-ACCESS.md` |
| 2026-11-05 | Research capability map before fixes (24 h) | — | `{"WORKING":9,"BROKEN":10,"MISSING":0,"UNPROVEN":5}`. DISCOVERY.SEARCH 1/76. ACCESS.READ 55/127. Free lane: 10 submitted of 99 settled; 0 leases from 20:56Z to 00:05Z | REPORTED `docs/evidence/RESEARCH-CAPABILITY-MAP-2026-11-05.md:13-48` |
| 2026-11-05 | #505/#506 keyless search, endpoint rotation, idle-claim fix | — | One hour later: SEARCH 18/27, READABLE 25/27, ACCESS.READ 359/480. RECOVERY.PROVIDERS 41/174 ("free providers failing three calls in four") | REPORTED same doc :82-109 |
| 2026-11-07 | $10K overnight checkpoint (goal `wst_7b4fcbb5f2384f31b6c3`) | — | Plan NOT_VIABLE: "the 19 held openings reach at most $250 of $10,000 at prices buyers are shown to pay"; 12 of 404 constructed arrangements estimated | REPORTED `docs/evidence/10K-OVERNIGHT-2026-11-07.md:14-18` |
| 2026-11-08 | Goal-to-transaction reasoning loop (§93) | — | Before: best combination reaches target "in 1.4% of swept worlds, with a p50 of $0" | REPORTED `docs/evidence/10K-REASONING-LOOP-2026-11-08.md:9-12` |
| 2026-11-14 | Intelligence recovery starts | — | All five goals `NOT_DERIVED` ("Brain was too busy to derive the goal this run"); free lane "Brain database saturated" | REPORTED `docs/INTELLIGENCE-RECOVERY-2026-11-14.md:27-30` |
| **2026-11-17** | **Failure diagnosis** (`docs/diagnosis/BRAIN-FAILURE-DIAGNOSIS-2026-11-17.md`) | Verdict NO-GO for a paid run | Capped H200 hour: gpt-oss-120b took 27 jobs, **1 accepted claim**. Lane-wide 51–52 accepted claims/h, mostly from free `auto/best-coding`. **$10K goal 0 accepted/h.** Cash report run 44027151112: 820 dives started, 2 qualified ("410 dives per qualified"). **Monetization: 515 asked, 13 ANSWERED, 490 UNRESOLVED.** Possibility ledger 11,529 (BLOCKED 7,172). 7 days: 1,738 of 2,153 fragments blocked (1,116 WORK_FAULTED, 296 NOTHING_SURVIVED, 263 REQUIRED_LANE_EMPTY) | REPORTED diagnosis :5-11, :32, :45 |
| 2026-11-17 | **F6 confirmed:** commercial answers discarded at filing. 10 of 13 monetization attributes are camelCase. Lane ids must match `^[a-z][a-z0-9_]{1,39}$`, so no claim could file on them | "explains '515 asked → 13 answered' mechanically" | — | REPORTED diagnosis :37-41 |
| 2026-11-17 06:12Z | **F6 fix merged**: #1023 (194600a13) asks for the snake_case lane and files either form. #1029 (97c8559ef) stops asking what no published source can answer | — | **At HEAD the fix is present:** `commissionPass.ts:144-145`, `:170` ask for `laneForAttribute(...)`; `:812-813` file through `attributeForLane(lane)`. **Did ANSWERED rise? UNKNOWN.** No later reading of the ANSWERED count exists in the repository. A search of `docs/` and `objectives/` for monetization answered counts after 2026-11-17 finds none. The diagnosis's own VERIFY step ("the cash report's ANSWERED count rises above 13") has no recorded result | FACT (code at `b2cec43`; git); UNKNOWN (effect) |
| 2026-11-17 | Diagnosis F7: "a parked round whose cause has since been fixed is never retried" | — | Not traced to a fix in this compilation | REPORTED diagnosis :50; UNKNOWN (fix) |
| 2026-11-23 | §118: 15 READY bins on the owner-directed $10K goal since 11-14, attempts 0/5; routines 0/12. Exception added: owner-directed goal bins are admitted to routines (c070d2085) | — | 2026-11-30: routine principals claimed the goal project's items 93 times in 24 h | REPORTED `docs/ARCHITECTURE-RECORD.md:17184-17205`; `docs/RESEARCH-ROUTING-AND-RUNPOD-2026-11-30.md:14-20` |
| 2026-11-24 | §122 knowledge acquisition (Census SUSB, CBP, Nonemployer, SEC XBRL); route proposals create opportunities (`routeProposal.ts`, #1298) | — | 2026-12-02: 65% of openings (1,692) originate as Brain's own route or scout proposals, "hypotheses with no published source at creation" | FACT (git b97fa55e0); REPORTED `ASSESSMENT-2026-12-02.md:76-78` |
| 2026-11-26 | Research starvation diagnosis (goals p02, p06, p10) | — | 16 fragments planned; 4 attempts; **1 completed (6%)**; 3 claims; **0 verified claims relevant to the goal**. DuckDuckGo refused 770 of 1,098 (70%); Firecrawl 5 answered, 27 at its daily ceiling. With 16–19 supplied verified facts per goal, usable plans went from 0/3 to 1/3 | REPORTED `docs/RESEARCH-STARVATION-DIAGNOSIS-2026-11-26.md:17-60` |
| 2026-11-26 | Causal investigation: CR-08 (research supply starved) SUPPORTED; CR-18 (goal research parked for a person or routed to an empty routine pool) SUPPORTED, mechanism UNRESOLVED; "CR-08 masks CR-07; fixing CR-08 amplifies CR-07" | — | — | REPORTED `docs/investigation-2026-11-26/ROOT-CAUSES.md:32,139,144` |
| 2026-11-29 | §124 index screening (`knowledge/discovery.ts`, #1392): pair Census buyer populations with offers Brain holds evidence for | — | 2026-12-02: "it only recombines known offers" | FACT (git 017391d94); REPORTED `ASSESSMENT-2026-12-02.md:140-142` |

### 2.3 The research-system program (2026-11-30 → 12-02)

| date | event | claimed | measured / later evidence | label |
|---|---|---|---|---|
| 2026-11-30 | **Release 01** delivered: PR #1411 (7c6ad4439) adds the decision-value funnel (`domain/researchFunnel.ts`), claim integrity, marginal allocation, `brain_research_report`. #1412, #1413 follow | Ledger: 121 requirements. Evidence kinds at HEAD: **112 IMPLEMENTED_TESTED, 8 DOCUMENTED, 1 DEMONSTRATED_RUN**. Bench `researchReliability` 23 cases: accuracy 1, held-out 1 | Tests are synthetic. Production effect: see 12-02 below | FACT (`LEDGER.md` counted at HEAD); REPORTED `WORK-RECORD.md:119-121` |
| 2026-11-30 | §126 saved sources (8e65c1517; `source_snapshots`, migration 165) | Pages saved, reused within 24 h, versioned, excerpted | Bench: network reads 12→8, characters 124,588→52,283, elapsed 8,541→1,002 ms, 14/14 load-bearing passages kept | FACT (git); REPORTED `WORK-RECORD.md:286-293` |
| 2026-11-30 | Reopen: "too busy to derive" (DB pool 8/8 saturated). #1418 keeps late derivations. **The funnel had stopped**: one pass at 17:01, none after, because the pass was deferrable under SHEDDING. #1422 throttles instead | — | 22:29–23:27: funnel passes three goals at a time. Admin run 46539531110: READY 1, ADVANCE 10, WAIT 63, DEFER 374, REJECT 84, DUPLICATE 38 | REPORTED `WORK-RECORD.md:134-191` |
| 2026-11-30 | RunPod: A40 never served in 30 min (run 46401467902, $0.28). gpt-oss-20b at $0.16–0.22/h chosen (run 46494094269: quality 0.82, director 0.70) | "cost per qualified opportunity $5.65, down from $56.22" | The "qualified" figure is the single READY opening, divided into GPU spend | REPORTED `WORK-RECORD.md:96-200`; INFERENCE (what $5.65 measures) |
| 2026-12-01 | **Release 02**: toolkit integration, PR #1449 (ed631bc), deployed with 4360640 (Deploy 46625409418). Source-change propagation (`sources/changes.ts`); `SOURCE_READ` events; report sections `toolkit` and `planningHandoff` | — | 12:33Z, starter goal: 15 network reads, 1 saved, 6 unreadable. Stripe payouts page change at 11:29: 20 claims retained, 11 unjudged, 10 openings reopened. Claims 3,869 accepted, 1,131 rejected. Stopped by link: payment 502, costs 440, offer/price 396, payer 273. The one handoff, Campo (`cop_6ec9dafa…`), had 6 links ESTABLISHED and 5 ESTIMATE | REPORTED `WORK-RECORD.md:203-275` |
| 2026-12-01 | Defect found on production: `toolkit.decisionReady.ready` read 0 while one opening was ready. Fixed (#1460) | — | — | REPORTED `WORK-RECORD.md:281-284` |
| 2026-12-01 ~20:00Z | **Audit** (`AUDIT-2026-12-01.md`, PR #1474, at `a70bdd4`). Findings F-01..F-15 | — | No research objective was registered. The gate was fail-open: the DISPATCH refusal was discarded, `researchOperation.ts:294` then. Selection was goal-blind: the $1 starter goal and the $10K goal had identical reports and an identical 3,542-day forecast. "Useful = filed a document". Routines 0/12 beside 60 waiting. All 13 goals "too busy". Detroit persona goal: median wait 2,305.7 min for 0.5 min of work, 0 toolkit reads. **NOT DEMONSTRATED:** a ready opening consumed by planning; a source change reaching a plan decision; research changing a decision that changed the plan | REPORTED `AUDIT-2026-12-01.md:24-57`, :177-191 |
| 2026-12-01 | **Release 03** (#1477): `INT-RESEARCH-SYSTEM` registered; the gate fails closed at dispatch, fragments, handoff and acceptance | — | 2026-12-02 01:46Z: `research enforce` runs 46789805004 and 46789552856 printed 15 PROBE PASS lines each | REPORTED `REPAIR-RECORD.md:21-22` |
| 2026-12-01 | **Release 04** (#1486, 89629678c): F-03..F-15 repairs. F-09 starvation, F-10 idle routines and F-14 "too busy" **NOT REPAIRED**. F-04, F-15 partly | Dispositions recorded per finding | Repair record says "REPAIRED, NOT YET RELEASED" for most. At HEAD the code is merged (git). Production effect per finding: see 12-02 | FACT (git); REPORTED `REPAIR-RECORD.md:19-41` |
| 2026-12-01 | **Release 05** (#1491, #1497): planning revision and handoff gates; `recordHandoffDecisions` | Planning records ADOPTED / REJECTED / DEFERRED per handed-over opening | 2026-12-02: the one handoff decision recorded is DEFERRED (Campo, EXPLORATORY) | FACT (`sessionPlanning.ts:2437`); REPORTED `ASSESSMENT-2026-12-02.md:27,68` |
| 2026-12-02 | Release pipeline blocked: the Postgres suite failed on 53fb658 (coordinator test race). No deploy after 173c097 until #1506 | — | — | REPORTED `ASSESSMENT-2026-12-02.md:587` |
| **2026-12-02 04:00–10:29Z** | **Release 06 assessment** (`ASSESSMENT-2026-12-02.md`, serving 46f88b3, inventory run 46831827817; re-read runs 46860584320, 46899747685; corrections #1510, #1517, #1532) | — | See §4 | REPORTED |
| 2026-12-02 22:47Z | `materiality.ts`: never screen research TOO_SMALL_FOR_GOAL on an opening a plan modelled (b451d967e) | Fix for a loop: "the goal re-read NEEDS_EVIDENCE with the same evidence missing" | Production effect UNKNOWN | FACT (git) |
| 2026-12-03 01:18Z | Watchdog: research slots are not counted idle while the free lane is backed up (0a23be892). Oldest-ready age is read only over claimable rows | "429 idle research slots" was partly a measurement false positive: launched missions run on the free lane | FACT (git message). INFERENCE: assessment defect D1 ("427 slots idle") overstated capacity | FACT / INFERENCE |
| 2026-12-03 ~00:58–04:00Z | Surge report (engineering session) | — | Free lane: 24 running, **5,576 waiting**, 21 accepted/h, held "Brain database saturated". GPU gpt-oss-20b: 326 accepted in 24 h, slot target 16 held by "database connections contended". Research slots 103/539 running, 2,275 waiting, 324 launchable flagged idle. 129 + 33 abandoned research rounds in 7 days. 5 research packets awaiting plan approval | REPORTED `objectives/programs/autonomous-engineering/REPORT-surge-2026-12-03T0400Z.md:16-29,169-175` |

**Research code after the assessment.** The assessment named A1–A4, B1–B5, C1–C5, D1–D6, E1–E4 and F1–F6 on
2026-12-02. No commit after 2026-12-02 touches `domain/researchFunnel.ts`, `research/backlog.ts`,
`goals/researchAllocation.ts`, `research/gate.ts`, `cash/discovery.ts` or `cash/opportunities.ts`. Last commits:
89629678c (12-01), 89629678c, 54dabbe10 (11-14), a4ca5628a (11-28), 62a2d28a2 (11-26), 89629678c. **FACT** (git log at
`b2cec43`). The A1/A2/A3/C1/C3/E1/F6 code is unchanged at HEAD; see §5.

---

## 3. Research toolkit history (`brain_fetch_source`, saved pages)

| date | change | evidence of use on production | label |
|---|---|---|---|
| 2026-10-30 | `brain_fetch_source` (#368): Brain opens a page for a worker who cannot reach it | — | FACT (git 4dedcb982) |
| 2026-11-04/05 | Access routes (§33) and keyless search (#505/#506) | ACCESS.READ 43%→75% in one hour | REPORTED capability map :82-109 |
| 2026-11-26 | Searches still refused heavily | DuckDuckGo about 70% refused; Firecrawl ceiling hit daily 00:05–00:52Z | REPORTED starvation diagnosis :37-41, :142-143 |
| 2026-11-30 | §126 saved, versioned, excerpted reads (`sources/snapshots.ts:112 readSourceSaved`; `mcp/sourceTools.ts:88,131`) | Bench only (see §2.3) | FACT (code); REPORTED (bench) |
| 2026-12-01 | Release 02: source changes propagate to claims and openings (`sources/changes.ts:63 propagateSourceChange`) | Stripe payouts change: 20 retained, 11 unjudged, 10 reopened. No consumer of `RESEARCH_SOURCE_CHANGED` was demonstrated (audit case A) | REPORTED `WORK-RECORD.md:241-245`; `AUDIT-2026-12-01.md:154` |
| 2026-12-01 | Audit hypothesis H-1: most reads bypass the saved path (22 toolkit reads against 3,860 accepted claims), or reads are not instrumented | Not investigated (`REPAIR-RECORD.md:51`) | REPORTED; UNKNOWN |
| 2026-12-02 | Toolkit active on the $10K project: network 111, saved 113, 49 figure contradictions flagged, **0 acted on**. **Detroit persona goal: 0 reads** | — | REPORTED `ASSESSMENT-2026-12-02.md:201-203,266` |

INFERENCE: the toolkit works where it is called. Whether most research calls it is UNKNOWN; persona-goal research did
not (2026-12-02). Contradiction detection reports but does not change any decision (assessment B1).

---

## 4. Commercial research vs Brain-improvement lanes

| date | lane rule | consequence recorded | label |
|---|---|---|---|
| ≤ 2026-11-02 | Claude routines (owner's and friends' subscriptions) took any bin, commercial included | 7 days to 10-18: 3,470 sessions → 80 accepted completions, 5,615 hand-backs | REPORTED baseline :58-66 |
| 2026-11-03 | §84 brain-only mode: `PLAY_RESEARCH` → `WAITING_FOR_FREE_LANE`, enforced in SQL (`purposeAdmitsSql`) | The free lane answered only closed screening tasks, so commercial research had no consumer | REPORTED §84, §85 |
| 2026-11-03 | §85 free research lane: Brain-side workers `free-lane-a/b` claim RESEARCH_* items for `PLAY_RESEARCH`/`GRUNT` bins | 21 accepted vs 80 failed submissions in 24 h (§86) | REPORTED |
| 2026-11-05..17 | Free providers fail: Cerebras 402 (credits), Groq daily limit, a 404 model; RunPod pod lifecycle | brain-a/brain-b "100% failing" (11-17); `auto` 0% accepted | REPORTED diagnosis :5, :56 |
| 2026-11-23 | §118 exception: owner-directed goal bins admitted to routines | 93 routine claims in 24 h on the goal project (11-30) | REPORTED |
| 2026-11-30 | GPU lane: gpt-oss-20b at ≤ $0.50/h for continuous research; director and planning work stays with routines | 58.4 jobs per running hour (11-30 22:06Z); 326 accepted / 24 h (12-03) | REPORTED `WORK-RECORD.md:175-200`; surge report :28 |
| 2026-11-30 | Persona and planning-evaluation projects: no routine worker is a member | 1,249 `DISPATCH_UNROUTED NO_SURFACE_SERVES_THIS_PROJECT` (11-30); 1,132 intents blocked, 200/200 sampled bins unserved (12-02) | REPORTED routing doc :22-27; `ASSESSMENT-2026-12-02.md:402-404` |
| 2026-12-02/03 | Free lane held at 4 (of 16 GPU) or 8/8 by database contention; 5,285 → 5,576 waiting | "The binding constraint on the free lane is the database, not the model or the GPU" | REPORTED `ASSESSMENT-2026-12-02.md:397`; surge report :27 |
| 2026-12-03 | Survey work on the free router `auto/best-coding` was served by four models from three providers; the served model was not recorded before #1549. gemini-3.1-flash-lite carried 33 of 64 unsupported claims | Engineering survey, not research | REPORTED `objectives/programs/autonomous-engineering/CLAIM-AUDIT-2026-12-02.md:1-8,88-101` |

INFERENCE (rests on the last row and on AUDIT E-CAP naming `auto/best-coding` as a free-lane route): research items
served through the same router may also be answered by a model that is neither recorded nor chosen. Whether this
happens, and what it does to claim quality, is UNKNOWN. It belongs in `09-hypotheses/`.

---

## 5. Claimed-fixed vs later evidence

| defect | claimed fix (date, PR) | later evidence | status at 2026-12-03 |
|---|---|---|---|
| Monetization answers discarded by lane-id mismatch (diagnosis F6) | #1023, 2026-11-17 | Code present at HEAD (`commissionPass.ts:144,170,812-813`). **No reading of ANSWERED after the fix exists in the repository** | FACT (code); **UNKNOWN (effect)** |
| Openings permanently dead (ROUNDS_SPENT, DISQUALIFIED, EXPIRED never reconsidered) | OI plan 10-18; reconsideration queue (`repos/cashReconsideration.ts:342`) | Reopens happen on production (12-01: 10 openings after the Stripe change). **The reverse defect is now present**: EXPIRED and REJECTED openings keep receiving research (A2) | REPORTED; FACT (code, A2 below) |
| Search unavailable (DISCOVERY.SEARCH 1/76) | #505/#506, 11-05 | 18/27 one hour later; 11-26: 70% of DuckDuckGo requests refused | REPORTED; recurring |
| Funnel stops under DB pressure | #1422, 11-30 | Passes resumed 22:29Z (11-30). 12-01: about 6.7 h between passes per goal against a designed 60 min | REPORTED `AUDIT-2026-12-01.md:235-236` |
| "Too busy to derive" | #1418, 11-30 ("all 13 goals at 20:16:27, none said too busy") | 12-01 ~20:10Z: all 13 goals "NOT_DERIVED — too busy" again (F-14, NOT REPAIRED) | REPORTED; recurred within 24 h |
| Intent gate fail-open (F-02) | #1477, 12-01 | Probes PASS 15/15 (runs 46789805004, 46789552856) | REPORTED (probes, not organic traffic) |
| Goal-blind selection (F-03) | #1486, 12-01 | Funnel reads per-goal decisions and terms at HEAD (`researchOperation.ts:454-475`). The production probe "two goals ... produce different decisions" is not recorded in the assessment | FACT (code); UNKNOWN (production) |
| Readiness on estimates (F-05) | #1486 (`domain/openingReadiness.ts:80`) | Campo handed over EXPLORATORY and DEFERRED by planning | REPORTED `ASSESSMENT-2026-12-02.md:27` |
| "Useful" = filed a document (F-11) | #1486 | Measured on production 12-02: impact rates differ by category (19%, 51%, 1%, 72%) | REPORTED `ASSESSMENT-2026-12-02.md:313-322` |
| Ready opening never adopted | Release 05 handoff decisions | One decision: DEFERRED. 0 ADOPTED | REPORTED |
| Value ties (A1), research on dead openings (A2), inverted tiers (A3) | **none** | Code unchanged at HEAD: `researchFunnel.ts:189-191` (unknown bound → `spread`), `:199` (`costMinutes ?? median`), `:298-303` (a window closing ≤ 1 day, past ones included, sorts first); `researchOperation.ts:37` LIVE set; `:518`, `:545` `costMinutes: null`; `research/backlog.ts:54-75` tier constants | FACT (code at `b2cec43`) |
| Research progress metric counts only repairs (E1) | **none** | `domain/coordinator.ts:954`: `verifiedProgress: verifiedFor('RESEARCH')`, failure-memory VERIFIED rows only | FACT (code) |
| Funnel re-issues READY after planning DEFERRED (assessment F6) | **none** | `funnelInputs` reads planning EXHAUSTED (`researchOperation.ts:399-411`) but never the planning handoff decisions (`sessionPlanning.ts:2437`) | FACT (code) |
| No geography (C1) | **none** | `researchOperation.ts:555` `markets: []`; `cash/discovery.ts:895` `geography: null` | FACT (code) |
| Yield does not steer discovery (C3) | **none** | `yieldBalance` (`cash/discoveryYield.ts:191`) and `recordMethodSelection` (`research/methodLibrary.ts:579`) have no callers in `server/` or `scripts/` | FACT (grep at HEAD) |
| Idle research slots (D1) | 0a23be892, 12-03 (measurement only) | The surge report 12-03 still flags 324 launchable ideas idle; the watchdog change says research slots are not idle while the free lane is backed up | FACT (git); open |

---

## 6. Measured output over time (only figures a record gives)

| measure | reading (date, source) |
|---|---|
| Fragment acceptance | 13.8% (7 d to 10-18, baseline). 415 of 2,153 not blocked (7 d to 11-17, diagnosis :45). 2,812 succeeded vs 530 failed (7 d to 12-02, assessment :382,429); 9,890 BLOCKED fragments in total (assessment :350) |
| Accepted claims per hour | ≈ 8/h (1,362 in 7 d to 10-18, derived). 51–52/h lane-wide, **0/h on the $10K goal** (11-17). ≈ 35/h (849 in 24 h, 12-02, derived). Free lane 21/h (12-03 surge report) |
| Monetization questions answered | 2/66 (10-13), 6/182 (10-17), 13/515 (11-17). **After the F6 fix: UNKNOWN** |
| Qualified / ready openings | QUALIFIED 0, READY_TO_TEST 1 (10-18). 2 qualified from 820 dives (11-17). READY 1 (11-30, 12-01, 12-02, the same opening, Campo `cop_6ec9dafa…`, whose card nets −$795). 78 with an evidence-backed core chain and 31 strict plan-ready (12-02), **none handed to the planner** |
| Unique openings | 255 (10-18); 1,294 in one project (11-30 report); 2,611 unique of 3,386 rows (12-02) |
| Adopted by planning | 0 (12-02). 8 opportunities appear in plan revisions; 0 revisions combine two |
| Combinations | 0 (12-02) |
| Free-lane backlog | 5,173 (12-01), 5,285 (12-02), 5,576 (12-03) |

INFERENCE: research **activity** rose by an order of magnitude from October to December (unique openings 255 → 2,611;
accepted claims ≈ 8/h → ≈ 35/h). **Qualified output did not:** one READY opening at 10-18, one at 12-02, and the later
one loses money on its own card. The assessment's verdict "No measurable improvement" in qualified openings
(`ASSESSMENT-2026-12-02.md:30`) is consistent with every dated reading above.

---

## 7. Status

### (a) Claimed vs evidence-backed status (2026-12-03)

| capability (objective verb) | claimed by records | evidence-backed |
|---|---|---|
| Discover | Ledger RS-OBJ-02 "SUFFICIENT ... IMPLEMENTED_TESTED" | **Volume yes** (1,645 new unique openings in 7 d). **Breadth partly:** 65% are model-proposed hypotheses; there is no country field; jigsaw combinations are 0.3%; recall is unmeasured. REPORTED assessment §1, §3 |
| Investigate | Funnel by decision value | **Runs, misdirected.** Value ties (3,480,133.724 on every Detroit question). The top five questions on the $10K goal are about EXPIRED openings. Queued fragments wait a median 104 h. A1/A2 code is unchanged at HEAD (FACT) |
| Verify | Gate plus an independent verifier | **Gate enforced** (FACT: `gate.ts:345,368`; `submission.ts:386-410` holds acceptance on refusal). The verifier's precision and recall are unmeasured (B5). Figure contradictions are reported and never acted on (49 found, 0 rejected) |
| Quantify | Engine card, 11 links, readiness stages | 78 openings with an evidence-backed core chain (REPORTED). Arithmetic errors survive: Campo −$795 and one card at −$191 stay live (C5) |
| Prioritize | Funnel, tiers, allocation | **Inverted:** tier 0 has 15% decision impact against 75% for opening research (A3). Expired openings are funded first (A2) |
| Combine | Portfolio Monte Carlo, allocation | **Not demonstrated:** 0 combined revisions. `allocationReading.ts` never fills `synergies`, `dependsOn` or `buyerPools` (REPORTED; C2) |
| Reach downstream consumers | Handoff with planning decisions | **1 handed over, 0 adopted.** 77 core-chain openings were never handed over because the handoff waits on a funnel READY verdict (F5) |

### (b) Recurring failure mechanisms

| mechanism | incidents (dated) |
|---|---|
| **M-A Database contention throttles research** | 11-05 boot load (#507); 11-14 free lane "database saturated", all goals NOT_DERIVED; 11-26 GPU held 3/8 by "database connections contended"; 11-30 pool 8/8, funnel deferred; 12-01 F-14 all 13 goals "too busy"; 12-02 free lane held at 4; 12-03 free lane and GPU both held. Seven readings over a month, the same cause |
| **M-B Work routed to a consumer that does not exist or cannot take it** | 11-03 §84 displaced work, no consumer (§85); 11-23 READY bins 0/5 attempts, routines forbidden (§118); 11-26 CR-18 parked or routed to an empty pool; 11-30 and 12-02 `NO_SURFACE_SERVES_THIS_PROJECT` (1,249; 1,132) |
| **M-C Research produced but not consumed at the next boundary** | 10-18 709 accepted claims inside BLOCKED fragments; 11-17 F6 answers dropped at filing; 11-17 F7 parked rounds never re-synthesized; 12-01 source change with no consumer (audit A); 12-02 77 core-chain openings never handed over; 49 contradictions never acted on |
| **M-D Selection that cannot discriminate** | 10-18 "no opening is eligible" (two-dive lifetime cap); 12-01 goal-blind selection (F-03); 12-02 value ties (A1); expired openings funded first (A2); tier order constant and inverted (A3); yield computed and never read (C3) |
| **M-E A proxy measured as progress** | 12-01 "useful = filed a document" (F-11); forecast 3,542 days from HOLD verdicts (F-08); 12-02 research "verified progress" counts repairs only (E1, unchanged at HEAD); 11-30 "cost per qualified opportunity $5.65" divides spend by the one READY opening |
| **M-F Free-model output fails Brain's own checks** | §86: 21 accepted vs 80 failed (11-03); 11-05 EXTRACTION.CITED_CLAIMS 10/28; 11-17 gpt-oss-120b 1 accepted claim per hour; 11-17 1,116 WORK_FAULTED in 7 d; 12-03 the router picks the model and it was not recorded |
| **M-G Source access and search refusal** | 10-18 SOURCE_ACCESS 458 blocks; 11-05 DISCOVERY.SEARCH 1/76; 11-26 70% of searches refused, Firecrawl ceiling daily |
| **M-H A fix claimed, its production effect never read back** | F6 (11-17) ANSWERED never re-read; F-03 two-goal probe not recorded; release-04 dispositions "REPAIRED, NOT YET RELEASED"; materiality fix (12-02) |

### (c) Open UNKNOWNs

| # | unknown | what would settle it |
|---|---|---|
| U-1 | Did the 11-17 F6 lane fix raise the monetization ANSWERED share above 13/515? | One read of `monetization_commissions` grouped by state, and of `research_claims.evidence_lane` for commission orchestrations since 2026-11-17 |
| U-2 | What share of research source reads goes through the saved-source path (audit H-1)? | `SOURCE_READ` events against fragment claims, per project |
| U-3 | Which concrete models answer free-lane research items through `auto/best-coding`, and how claim acceptance differs by model | The served-model field (#1549) applied to research items, then acceptance grouped by model |
| U-4 | Discovery recall: are strong opportunities found at all? | No bench exists (assessment §12) |
| U-5 | Precision and recall of the single verifier (support and scope) | Adversarial cases run against the real verifier (B5) |
| U-6 | Whether the release-04 repairs (F-03, F-06, F-07, F-13, F-15) changed production decisions | Two funnel passes on three unlike goals, read through `research report` (`REPAIR-RECORD.md:66-70`); no result recorded |
| U-7 | Whether the 4,998 queued fragments (median 104 h) are still worth doing | Nothing records staleness for queued research (E4) |
| U-8 | Whether qualified openings rise once A1/A2/F5 are fixed | The assessment itself: "necessary, not sufficient" (`ASSESSMENT-2026-12-02.md:610`) |
| U-9 | Whether brain-only mode (§84) is ON at HEAD in production | `admin brain-only show`; not read here |
| U-10 | The 129 + 33 abandoned research rounds in 7 days: cause | The investigation restarted under the surge report's section L; no result recorded |
| U-11 | Whether F7 (parked rounds never retried, 11-17) was repaired | No commit was traced in this compilation |
