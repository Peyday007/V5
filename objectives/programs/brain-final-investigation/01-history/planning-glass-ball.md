# Glass ball one — planning: dated chronology

Scope: "Reliably produce structurally sound, executable, defensible plans across unfamiliar objectives."
Compiled 2026-12-03 against repository HEAD `b2cec43df` (merge of PR #1566, 2026-12-03 02:02 -0500). The later
`de59caf78` changes only this workspace.
Labels follow `../CONVENTIONS.md`: **F** = FACT (verified here against the repo or git at HEAD), **R** = REPORTED
(an earlier document's claim, not re-verified), **I** = INFERENCE (states what it rests on), **U** = UNKNOWN.
This investigation did not query production. Every production figure below is therefore **R**, cited to the record
that reported it.

Companion: `../05-task-chains/planning-chain.md` (the execution chain as implemented at HEAD).

---

## 0. One-paragraph summary

| # | Statement | Label |
|---|---|---|
| 0.1 | Since 2026-11-02, planning has been specified by at least **nine owner orders**. Their finish lines differed: a 90% financial probability for the $10K plan, then 9/10 usable fresh plans, then ≥27/30 sealed plans, then "≥0.90 planning reliability" (a model's reading), then a structural standard with no number. | F (sources in §1–§6) |
| 0.2 | On fresh objectives with only the objective given, **Brain's own autonomous planner never produced a plan an independent grader called usable**. Recorded results: 0/46 (11-24), 0/12 (dev6, 11-26), 0/30 (fm1126b, 11-26), 0/3 (30Q test, 11-26). | R |
| 0.3 | The pass rates that did reach about 0.9 came from a second path, added 2026-11-26. On that path **Claude Opus sessions write the plan** and Brain checks it, queues an independent review and publishes. They were measured mostly on cases whose openings, buyers and prices were supplied. Bench sets reached 0.67–1.00 (runs 6–16). Raw-objective discovery sets reached 0–0.75 on n=4. | R |
| 0.4 | Since 12-01 the governing standard has been structural (INT-PLANNING-SYSTEM v2). As of the last record (WORK-RECORD 12-02 17:13Z, and commit `029a519`, 12-03 06:57Z), **no fresh objective has completed the full production cycle** (contract → planner → revision → independent review → finalize). The latest fresh starter goal could not admit a route until `029a519`. | R (production observation in the commit message), F (the commit exists) |
| 0.5 | The requirements ledger for the planning-system program has **0 of 104 requirements with evidence kind DEMONSTRATED_RUN**. It covers release 01 only; releases 02–04 are not ledgered. | F |

---

## 1. Pre-program history: the $10K cash goal and its planner (2026-10-28 → 2026-11-23)

The $10K goal (`wst_7b4fcbb5f2384f31b6c3`) was the test bed for almost every planning mechanism before 2026-11-24.

| Date | Event | Source | Label |
|---|---|---|---|
| 10-28 | First goal-model commit (`c9ceae6`, #314): "a closed opening takes no slot" | git | F |
| 11-02 | First $10K plan (central PA, physical work). Verdict: "$10,000 … by Nov 27 is not supported". Owner: "I DO NOT WANT TO PERFORM PHYSICAL WORK" → standing rule `operatingModel.ts` (#445/#447/#448) | `docs/CASH-10K-PLAN-2026-11-02.md`, `docs/CASH-10K-RESULT.md:1-30` | R |
| 11-03 | "Make Brain's own chain produce the plan": quant engine, portfolio optimiser and construction connected | `docs/CASH-10K-BRAIN-PLAN.md:1-25` | R |
| 11-05 | §89: a goal's research is measured at its plan (owner order) | `docs/ARCHITECTURE-RECORD.md` §89 | R |
| 11-08 | §93: reason backward into transactions (owner order) | §93 | R |
| 11-09 | **§95, owner: "a plan with at least 90% defensible probability of collecting $10K … a hard acceptance condition."** This is the origin of "90%": a *financial* probability for *one* goal. | §95, `ARCHITECTURE-RECORD.md:15017-15030` | R (owner quote preserved there) |
| 11-09 | $10K plan rebuilt. Production gate reads CANDIDATE_ONLY; best combination reaches $10K in 0.9% of tested worlds. §99 (reconstruct, don't re-read) begins | `docs/CASH-10K-PLAN-2026-11-09.md:15-30`; §99 | R |
| 11-10 / 11-11 | §101 (many directions, learned methods) and §102 (variable sweep, up to 250,000 combinations), both owner orders on the $10K goal. §101 baseline coverage 4.2% | §101, §102 | R |
| 11-14 | Owner: "take almost any planning objective and construct … the strongest defensible plan". Six-lens recovery: 59 issues → 8 root causes, all "AWAITING VERIFICATION". Production at start: NOT_VIABLE; reconstruction's "best" plan had a median of 34,533,142 at 97.9% coverage | `docs/PLANNING-RECOVERY-2026-11-14.md:1-60` | R |
| 11-14 → 11-17 | Intelligence recovery. The plan read fell from 26 min 41 s to 71 s after Deploy 1075. Model-proposed methods 16/16 refused as off-shape (F9.2) | `docs/INTELLIGENCE-RECOVERY-2026-11-14.md:243,255,299` | R |
| 11-21 | **COMPLETION-SPEC v1 written by a model**, labelled "authoritative … owner's critical correction". It defines done as "≥ 90% PLANNING RELIABILITY". Bench `planningReliability` created; baseline **19/35 = 54.3%**, 5 critical | `docs/COMPLETION-SPEC.md:1-40`; `c96f661` (#1210); `bench/planningReliability/BASELINE.md:1-10` | F (provenance notice in file), R (scores) |
| 11-23 | Independent audit of the $10K plan: "reach 0.98" came almost entirely from a GitHub bug bounty read as a $10,000 price. Without it the reconstruction reached $10K in 0% of worlds. Produced §116 (payment nature) and §117 (six-role committee) | §116, §117; `docs/audits/2026-11-23-10k-plan-audit.md` | R |
| 11-26 | Owner override: $10K goal **PAUSED**. A hand-written plan (`CASH-10K-PLAN-2026-11-26.md`) was produced "outside Brain"; its strongest plan reaches $10K in ~17% of modelled worlds | `docs/CASH-10K-PLAN-2026-11-26.md:1-30` | R |

**I-1.1** Every $10K plan version ended NOT ACCEPTED / CANDIDATE_ONLY, at 0.9%, ~9%, ~17%, or "not supported". So the
financial 90% bar was never met on the goal it was set for. That does not show the planner is defective: the owner's
target may simply be infeasible under the limits, which is what the plans themselves concluded. (Rests on the four
CASH-10K docs.)

---

## 2. History of the "90% / 0.90" threshold

| Date | Form of the 90% | Who set it | Governs what | Source | Label |
|---|---|---|---|---|---|
| 11-09 | ≥ 90% defensible probability of collecting $10K | Owner | $10K goal acceptance (`RECOMMENDATION_POLICY.requiredProbability`, `judgeAcceptance`) | §95 | R |
| 11-14 | Root cause RC-3: "the 90% gate counts simulated worlds as evidence" | Recovery investigation | — | `PLANNING-RECOVERY-2026-11-14.md` RC-3 | R |
| 11-21 | "≥ 90% planning reliability across … unfamiliar objectives" | **A model** (COMPLETION-SPEC v1, §114), labelled as the owner's | Planner completion. Bench `target: 0.9`; `planReadiness` criterion `PLANNER_RELIABILITY` | `COMPLETION-SPEC.md:13-20`; §128 `ARCHITECTURE-RECORD.md:17880-17888` | F (provenance notice), R (wiring as described by §128) |
| 11-24 | "≥ 9 of 10 fresh, feasible requests" usable | Owner (as reported) | Fresh-request planning | `PLANNING-9-10-INVESTIGATION-2026-11-24.md:1-6` | R |
| 11-25 | "≥ 90% of fresh … objectives"; final acceptance ≥ 27/30 sealed, zero critical | Owner (as reported) | Route-generation mission | `PLANNING-ROUTE-GENERATION-2026-11-25.md:1-8`; `PLANNING-MISSION-STATE.md:1-5` | R |
| 11-26 → 11-28 | "accuracy ≥ 0.90 with zero critical" applied to acceptance runs 6–16 | COMPLETION-SPEC §4 | Session-path runs | `planning-session-reliability-2026-11-26/run6…run16/README.md` | R |
| 11-28 | Owner's "financial-success requirement": publishing path enforces 0.9 via `financialQualification` | Owner (as reported), PR #1381 (`93cb229`) | Whether a published plan "meets the goal" | `goal-1000-assessment-2026-11-29.md:9-15`; git | F (commit), R (owner wording) |
| 11-30 | Live report: "planningReliability bench 36/40 = 0.90 (Wilson 0.77–0.96)" — at the same time end-to-end was 23/40 | planning meter | Reported as reliability | `WORK-RECORD.md` live report 11-30 20:55Z | R |
| **12-01 07:10Z** | Release 02: the universal 0.90 is **invalid for readiness**; 42/50 must not be read as 84% | Owner | Planning glass ball | `planning-system/release-02.md:31-45` | F (verbatim file) |
| **12-01 07:11Z** | INT-PLANNER-READINESS v2: "supersedes any record claiming … accuracy ≥ 0.90"; the 90% survives only where a recorded financial goal requires it | Owner (instruction-fidelity release 01) | All planning | `objectives/intents/registry.json` (v2 digest `0cfb9f16b287`) | F |
| 12-01 | COMPLETION-SPEC re-labelled SUPERSEDED; §114 annotated; bench target removed; bound artifacts recorded INVALIDATED | #1450 (`2e301d6`) | — | `COMPLETION-SPEC.md:1-20`; §114 header | F (text), R (invalidation rows) |
| HEAD | `planningMeter` reports `readiness: { governs: false, supersededBy: 'structural …' }`. `finalizePlan` still applies `requiredProbabilityFor` per goal | code | — | `server/services/planning/planningMeter.ts:355`; `sessionPlanning.ts:2204-2214` | F |

**I-2.1** The 90% number moved between three different meanings: one goal's financial probability, a benchmark
pass rate, and a fresh-request usable rate. Through 11-21 → 12-01 the second meaning governed planner "done" without
owner authority (§128 names this root cause). Ten days of acceptance runs (runs 6–16) were judged against it.

---

## 3. Fresh-objective era: Brain's own planner on objective-only requests (2026-11-24 → 11-26)

| Date | Measurement | Result | Stated cause | Source | Label |
|---|---|---|---|---|---|
| 11-24 | 46 fresh feasible requests (10 dev, 30 sealed, 6 live goals), objective only | **0/46 usable** | Route selection (stage B) — a generic "buyers to be found" list; discovery returns marketplace scraps; production research for 5 goals had 0 attempts in 5 days (938 ideas waiting) | `PLANNING-9-10-INVESTIGATION-2026-11-24.md:9-60` | R |
| 11-24 | Same planner given the reviewer's route (supplied facts) | dev 1→9/10; unseen 0→24/30 after repairs #1291/#1292 | Planner handles a supplied route; it does not originate one | same, §3 | R |
| 11-24 | Forecast "verified 9/10 ≈ 70 h (Thu 11-27 13:30 Detroit), range 40–150 h" | **Missed.** No 9/10 objective-only result is on record | — | same, §5 | R (forecast) / I (missed: no later record reports it) |
| 11-25 | dev1 baseline 0/12 (4 critical); dev3 3/12 goals with a credible route, and the plan preferred a weaker one in all 3; dec1125 ~3/10 credible routes | — | 8 handoff breaks in harvest/intake | `PLANNING-MISSION-STATE.md` table; `PLANNING-ROUTE-GENERATION-2026-11-25.md:14-40` | R |
| 11-26 | dev6 (12 goals) on `442a657` | **0/12**: 6 no candidate, 6 QUANT-critical ($18M–$30M readings toward $1.5K–$2K goals) | RC13: generic constructed arrangements that never read the owner | `PLANNING-MISSION-STATE.md`; `PLANNING-FAILURE-MAP.md` §H | R |
| 11-26 | fm1126b, 30 fresh goals on `a8c46995` | **0/30** (NO_CANDIDATE); research never started (RC19), then never launched (RC20) | Coordination: judge window, launch window ranked paused goals' work first | `PLANNING-FAILURE-MAP.md` §H | R |
| 11-26 | 30-question intelligence test, 3 failed goals, verified facts delivered | **0/3 usable (0/12 outputs)**; 3/12 credible-incomplete. Strong-model control also 0/3 | Critic dropped all routes; parser kept none; proposer misused facts | `INTELLIGENCE-TEST-30Q-2026-11-26.md:80-83,152,191-203` | R |
| 11-26 | Model exam, 30 complete-information questions, blind grading | Opus 28/30 (planning 10/11, full plans 4/4); gpt-oss-120b 14/30 (4/11, 0/4); production fallback laguna-xs-2.1 1/30 | RC14: the production reasoning models are below the bar | `docs/model-exam-2026-11-26/REPORT.md:160-211` | R |
| 11-26 | Planning failure map: 75 capabilities, 383 questions | PASS 25 · FAIL 84 · RECHECK 75 · UNKNOWN 199. 20 root causes. **"F. Production evidence of repairs: None verified on production yet."** | RC1–RC20 | `docs/PLANNING-FAILURE-MAP.md:7-13`, §F | F (file text), R (content) |
| 11-26 | Integration diagnosis | Strong route model "present; inert because no key or model is set"; committee model specialists NOT_RUN; improvement loop off | — | `INTELLIGENCE-INTEGRATION-DIAGNOSIS-2026-11-26.md:24-41` | R |

**F-3.1** At HEAD, `strongRouteModels` returns nothing unless `ANTHROPIC_API_KEY` and `BRAIN_ROUTE_MODEL` are set
(`server/services/goals/routeProposal.ts:1521-1526`). The planning-system owner constraint forbids paid model API
access (`release-01.md`, OWNER CONSTRAINTS). **I-3.1** So Brain's autonomous route generation runs on gpt-oss-120b and
free models. Those models measured 0/4 on complete plans (11-26). The same comment block records that a Claude
model wrote usable plans for 7/10 where Brain wrote 0/10 (`routeProposal.ts:1514-1517`).

---

## 4. The session path: Opus writes, Brain checks (2026-11-26 → 11-28)

`88290ae` (11-26): "Opus–Brain goal-to-plan path: goal contract, goal-scoped planning adapter (MCP + CLI), revision
checks, independent review, publication" (F, git). From here on, plan text is authored by a Claude session. Brain
supplies the contract, its planner's reading, research, deterministic checks, the review queue and publication.

| Run | Date | Build | Bench (hidden/held-out) | Raw-objective discovery | All | Critical | Label |
|---|---|---|---|---|---|---|---|
| 1 | 11-26 | — | 15/22 verdict (adapter defect) | — | — | 0 | R |
| 2 | 11-26 | fixed adapter | 20/22 verdict; e2e 12/22; owner-usable 14/22 | — | — | 0 | R |
| 3 (full process) | 11-27 | — | 20/22 | — | — | 0 | R |
| 4 | 11-27 | — | 7/8 | — | — | 0 | R |
| 6 | 11-27 | `48e1ca5` | 18/20 | 0/4 | 18/24 = 0.75 | 0 | R |
| 7 | 11-27 | `cfebfd5` | 13/14 | 1/4 | 14/18 = 0.78 | 0 | R |
| 8 | 11-27 | `a664ccd` | 13/14 | 2/4 | 15/18 = 0.83 | 0 | R |
| 9 | 11-27 | `dc5b81e` | 12/12 | 2/4 | 14/16 = 0.875 | 1 | R |
| 10 | 11-27 | `a5412ec` | 11/12 | 3/4 | 14/16 = 0.875 | 0 | R |
| 11 | 11-28 | `e8ef992` | 12/12 | 1/4 | 13/16 = 0.81 | 0 | R |
| 12 | 11-28 | `30835d5` | 9/12 | 2/4 | 11/16 = 0.69 | 0 | R |
| 13 | 11-28 | `df922b3` | 12/12 | 2/4 | 14/16 = 0.875 | 0 | R |
| 14 | 11-28 | `5519919` | 12/12 | 2/4 | 14/16 = 0.875 | 1 | R |
| 15 | 11-28 | `5603727` | 8/12 | 3/4 | 11/16 = 0.69 | 1 | R |
| 16 | 11-28 | `f458f03` | 12/12 | 3/4 | **15/16 = 0.9375 (Wilson 0.72–0.99)**, declared "met" | 0 | R |

Sources: `docs/planning-session-reliability-2026-11-26/README.md` and `run*/README.md` §Result.

| Observation | Label |
|---|---|
| Runs 6–16 were scored on a different fresh case set each time, written by independent agents. Run-to-run swings (0.69 ↔ 0.94) are as large as the Wilson intervals. No single build was re-measured on a second set. | R (README text), I (variance: rests on the table) |
| Raw-objective discovery, the closest measure to "unfamiliar objective, nothing supplied", was 0/4 → 3/4 over 11 runs. Pooled across runs 6–16: 22/44 = 0.50. | I (arithmetic over the table) |
| Run 16's "met" was declared under the 0.90 standard that release 02 later invalidated. Its one failure (ay-04) was an objective-reader defect, repaired after the frozen build in PR #1372. | R |
| In runs 6–16 the authors were Opus sessions; in runs 12+ five authors and two fleet reviewers took work from Brain's queue "and no author was prompted". The reviewer in run 7 passed a plan that rested on gate-rejected evidence (ae-02; "recorded as a reasoning failure"). | R (`run7-acceptance/README.md`, `run12-acceptance/README.md`) |
| 11-27 app readiness: the production connector had **no `brain_planning_*` tool** until the branch deployed; the author connector lacked `operator:act` | R (`app-readiness.md:1-15`) |
| 11-28 app journey on production goal `wst_5e3a85b8…`: published CONDITIONAL experiment ($999 chat-assistant test) after four reviews (REVISE ×3, then PASS). A submit-schema defect was fixed (#1374). Every `submit_revision` waited for a client to attach; with none, one request waited from 10:54Z to 15:01Z | R (`app-journey-2026-11-28.md`) |

---

## 5. Financial qualification, the $1,000 goal and the starter plan (2026-11-28 → 11-30)

| Date | Event | Result | Source | Label |
|---|---|---|---|---|
| 11-28 | PR #1381: publishing path enforces 0.9 financial success | A checked, reviewed plan is published "as an experiment" unless it qualifies | `93cb229`; `sessionPlanning.ts:2196-2214` | F |
| 11-29 | $1,000-cap goal `wst_2e937999…` ($10K in 30 days) | **"No qualifying plan established."** Best route: $999 chatbot setup via Instantly. Decisive unknowns: paid conversion, current demand, price acceptance. Review REVISE: "8 chain links missing; self-declared experiment" | `goal-1000-assessment-2026-11-29.md:1-60` | R |
| 11-30 | Starter plan (goal `wst_a5329340…`, no numerical target) | Published 20:15Z: revision `rev_0bf28cd9d414_853351`, check 0 problems, independent PASS, `qualifies: false`, `EXPERIMENT_NOT_QUALIFYING` | `docs/starter-plan-2026-11-30/published-plan.json` | R (as Brain returned it) |
| 11-30 | Starter goal's PLAN_REVIEW items waited unclaimed beside 0 of 12 routines. The goal was created through `brain_operator_create_goal`, which records no owner. Fixed by **hard-coding the goal id** into `OWNER_DIRECTED_GOAL_IDS` | finding PLAN-REVIEW-DISPATCH-001 | `server/domain/binPurpose.ts:34-42` | F (code/comment), R (incident) |

---

## 6. Planning-system program (2026-11-30 → 2026-12-03)

### 6.1 Owner releases

| Release | Received | Demanded (abridged) | Verbatim file | Label |
|---|---|---|---|---|
| 01 | 2026-11-30 (preserved `5e17a23`, 06:16Z) | RunPod deployment and routing. The full planning → review → improvement → repair → recheck cycle, continued until a supported executable plan or an evidenced blocker. Meters, forecasts, reports, a ledger. No paid API. No invented thresholds. Starter plans with no target supported directly. $10K kept separate | `planning-system/release-01.md` | F |
| 02 | 2026-12-01 07:10:36Z | The sole goal is structural soundness ("No more and no less"). Invalidate 0.90, postcard date, financial probability, deployment and queue forecasts, Stripe and contact gates. The readiness gate must consume the complete structural rubric. Reclassify failing cases. Repair cycle. Live Detroit-time timeline. 8 completion conditions | `release-02.md` | F |
| 03 | 2026-12-01 | Attach the shared instruction-fidelity team and referee to every planning transition. Prove refusal is enforced downstream on production. Then resume the planning objective | `release-03.md` | F |
| 04 | 2026-12-02 (preserved `d009aac`, 03:29Z) | Show how reasoning validity is checked. Inject plausible structural defects. Evaluate on fresh objectives through real production. Keep the 12-hour estimate scoped to known repairs; the adversarial evaluation is separate | `release-04.md` | F |

### 6.2 Implementations, claims and measured results

| Date (UTC) | Change | Claim / measured | Source | Label |
|---|---|---|---|---|
| 11-30 06:50 | `ba3f1b4`: return paths, blind review window, starter contracts, `planningCycle.ts`, `planningMeter.ts`, RunPod pool recipes. Decision: no Prefect, promptfoo or SigNoz | Ledger 104 reqs over 188 items, "ok, 0 omitted" | `WORK-RECORD.md` Decisions; git | F (commit), R (claims) |
| 11-30 18:42 | `52427c8` (#1417) meter correction, 12 semantic defects (exhausted counted as progress, queue drain presented as completion, etc.) | Tests per defect | `WORK-RECORD.md` "Correction 2026-12-01" table | R |
| 11-30 20:55 | Live report on `2850b19` | ADVANCING; readiness EXPERIMENT_PUBLISHED_NOT_ACHIEVED; 149 unresolved / 163 "satisfied mechanisms"; known-work forecast UNKNOWN (pools unread); outcome UNKNOWN; report took **261.6 s** under 8/8 DB connections; the same CONDITIONAL revision re-published as PLANNING_FINAL 8× in 2.5 h | `WORK-RECORD.md` "Authenticated live report" | R |
| 11-30 → 12-01 | A40 GPU: cause of startup failure = fp8 KV cache on Ampere. Corrected bench **READY 164 s**, quality 0.90, director 0.88 | cheap-lane 46540555236 | `WORK-RECORD.md` | R |
| 12-01 01:07 | Live report on `5db905c` | 217 research questions, 150 open. Asked 79 vs answered 21 per 24 h ("the open set grows"). PLAN_VERIFY queued 354 min behind 106 research items. 0 goals at a qualifying plan | `WORK-RECORD.md` | R |
| 12-01 07:10 | Structural baseline on `e976805`, 40 public cases | **Verdict 36/40; end-to-end 23/40.** Production 50-case: 42/50 verdict, **28/50 e2e** (`55653d6`). Mechanisms: ESTIMATES_CONTRADICT 14, UNSUPPORTED_REACH 2, UNJUSTIFIED_REFUSAL 2 | `WORK-RECORD.md` Release 02 baseline | R |
| 12-01 07:22 | Repair 1 (`e0114b2`/#1447): signed agreements counted in pathway | **23 → 33/40 e2e, 10 fixed, 0 regressed**; diagnosis→repair 2.6 min; repair→eval 3.4 min | same | R |
| 12-01 (#1451) | Repairs 2–4 | Not itemised in the record; public sound 37/42 before repair 5 | `b79fd7d`; `WORK-RECORD.md` cycle 5 | F (commit), U (per-repair effect) |
| 12-01 12:29 | Repair 5 (`737bce6`): one buyer shown is a volume question | **37 → 38/42 sound, verdict 40 → 41/42, 0 regressions** | same | R |
| 12-01 | Explicitly unresolved: fam-13, fam-18 (ESTIMATES_CONTRADICT), mv-04 (UNJUSTIFIED_REFUSAL, rubric disputed), sc-02 (ALTERNATIVES_NOT_COMPARED). Coverage gaps listed: settlement/obligations not steps; posted price, single payer, substituted milestone have no session check; reviewer quality and improver search unchecked; 6 historical classes with no bench case | — | `WORK-RECORD.md` "Known structural failures" and "Coverage map" | R |
| 12-01 → 12-02 | Release 03 integration (`8a2ee01`, `32def51`, `6e92a9e`, #1478, #1491). Audit 1 verdict **DIVERGES** (9 gaps; the wrong governing intent first). Audit 3 verdict **NOT DONE** (2 high, 4 medium) | All high findings "repaired". Still stated: `runBrain`, `admitRoutes` and `submitRevision` recording not held; `pathResearch → startNeedWork` held only by research intent; no production caller passes `subject.requirements`; `readinessOf` reads only the latest review | `WORK-RECORD.md` Release 03 sections | R |
| 12-02 01:43 | Production probes, deploy 46784419804 of `e4c6e36d` | Governing INT-PLANNING-SYSTEM v2 shown; P13 refuses a single goal's plan; P01 refuses deployment-as-outcome; restart preserves intent. **Not demonstrated:** corrected research accepted after a refusal | `WORK-RECORD.md` probes table | R |
| 12-02 04:11 | Defect injection (`7ff28f6`, #1500): 87 injected defects across 6 classes | **67 escaped → 11 escape**; 10 mechanisms repaired; 3 judgment-only cases (UI-3, UI-4, SA-3) left to the reviewer | `WORK-RECORD.md` Release 04 | R |
| 12-02 | Fresh objectives on production (3 goals, incl. `wst_ac38f085…` starter, $300 pre-proof) | 5 defects found **before a plan could be drafted**: target read as capital ceiling (#1499); stated limits lost (#1499); starter "no reading" counted as failure (#1509); starter goal ACTIVE with nothing queued (#1518); "no more than" read as a negation (#1538). Plus one regression introduced by the repair itself (#1518 → #1524) | `WORK-RECORD.md` Release 04 table | R |
| 12-02 02:50 | "Known-defect estimate ≈ 12 h" (by about 14:50Z), scoped to listed check gaps, mv-04, sc-02, hid-03/04/09. Adversarial part: "No date is claimed" | — | `WORK-RECORD.md` Readiness timeline | R |
| 12-03 06:57 | `029a519`: on production `brain_planning_admit_routes` refused the starter goal `wst_ac38f085…` ("no target to plan against"), so "every revision failed 'the plan names no strategy or no admitted opening'". Fixed in #1566 (merged 12-03 07:02Z) | Production effect not yet recorded | git `029a519`, `b2cec43` | F (commit), R (production observation) |

### 6.3 Release-02 completion conditions vs evidence (as of HEAD)

| Condition (release-02.md, COMPLETION) | Evidence | Status | Label |
|---|---|---|---|
| Governing goal shown in production matches the exact goal | 12-02 probe: `intent.governing` = INT-PLANNING-SYSTEM v2 | Met per report | R |
| 90% threshold no longer governs readiness | `planningMeter.ts:355` `governs: false` | Met in code | F |
| Complete structural rubric gates finalization | `finalizePlan` blocks on check problems, review, gate, referee (`sessionPlanning.ts:2132-2193`). 11/87 injected defects still escape deterministic checks; 3 classes rely on the reviewer | Partial | F (code), R (escape count) |
| Historical failure classes in regression cases | Coverage gaps listed 12-01; injection corpus added 12-02. No record that all 17 listed classes are covered | U | R/U |
| Known structural failures repaired or explicitly unresolved | 4 listed unresolved (fam-13, fam-18, mv-04, sc-02) | Met by statement | R |
| **Fresh unfamiliar objectives passed the complete process** | Last record: no fresh goal reached revision → review → finalize. Starter goal blocked on admit_routes until 12-03 | **Not met** | R |
| Defensible structural-readiness timeline in the production report | 12 h estimate for known defects only. "No date" for adversarial part. Whether the 12 h estimate was met: not recorded | Partial / U | R |
| Planning glass ball resumed improving | Repairs merged 12-02 → 12-03 | Activity, yes. Outcome, U | F (commits) |

---

## 7. Planning-system ledger status (`objectives/programs/planning-system/LEDGER.md`)

| Measure | Value | Label |
|---|---|---|
| Requirements / source items | 104 over 188 (release 01 only) | F (`LEDGER.md:9`) |
| Assessment | SUFFICIENT 49, EXTENDED 37, PREPARED 2, PROCESS 16 | F |
| Evidence kind | IMPLEMENTED_TESTED 92 (45 SUFFICIENT + 37 EXTENDED + 1 PREPARED + 9 PROCESS), DOCUMENTED 11, NOT_DEMONSTRATED 1 (PS-RUNPOD-06), **DEMONSTRATED_RUN 0** | F (counted by grep at HEAD) |
| Releases 02–04 in the ledger | None (`grep 'release-0[234]' LEDGER.md` → no match) | F |
| Interpretation | Every requirement claimed met rests on a unit or service test or on a written record. None rests on a recorded production run. The ledger's own legend defines DEMONSTRATED_RUN as "an actual production run showed it". Production evidence that does exist (live reports, probes) is in WORK-RECORD prose, not linked to requirement keys | I (rests on the counts above and on `LEDGER.md:7`) |
| Example | PS-OUT-02 "Continue useful authorized work until a supported executable plan or an evidenced blocker" = SUFFICIENT / IMPLEMENTED_TESTED, evidence `tests/planningContinuation.test.ts` | F |

---

## 8. Claimed fixed vs what later evidence showed

| Claim (date, source) | Later evidence | Label |
|---|---|---|
| 8 root causes "AWAITING VERIFICATION" (11-14, PLANNING-RECOVERY) | 11-24: 0/46 usable objective-only; 11-26 RC13 "generic constructed arrangements" ($18M–$30M readings) reproduces the RC-2/RC-6 class | R |
| 9/10 verified in ≈ 70 h (11-24) | No record of a 9/10 objective-only result. On 11-26 the failure map reports "None verified on production yet" | R / I |
| RC19/RC20 (research never starts/launches) repaired; "RC20 verified on production" (11-26 11:35Z) | 12-01: questions asked ~4× faster than answered; PLAN_VERIFY 354 min behind research; 12-02 coordinator: "5,282 ready with a 28.5 h median wait" for research | R |
| Fleet review removes the need for owner action (11-27, app-readiness) | 11-30: PLAN_REVIEW items unclaimed beside 0/12 routines, fixed by hard-coding a goal id. 7 of 26 PLAN_REVIEW bins in 7 days ended NEEDS_HUMAN (#1414, 11-30). 12-02 ~03:44Z: "2 PLAN_REVIEW items 632 min old with no executor" | R (`binPurpose.ts:36-41`; `autonomous-engineering/evidence/factory-delegation-audit-2026-12-02.md:394`; `coordinator/WORK-RECORD.md:157`) |
| Continuation keeps planning moving on a 5-min tick (11-30, ledger PS-OUT-02) | 12-01: a throttled pass under SHEDDING skipped every continuation all day. 12-02: no `continue_planning` for an hour after a deploy restart. Each fixed in code afterwards | F (comments `goals/plan.ts:6995-7001`, `7064-7068`), R (incidents) |
| Run 16 "standard met" 15/16 (11-28) | Release 02 invalidated the standard. The 12-01 structural baseline on the deterministic bench was e2e 23/40 and production 28/50 | R |
| Starter plans "supported directly" (ledger, 11-30) | 12-02: starter goals failed the money planner, then sat with nothing queued. 12-03: admit_routes refused them. Three successive defects on one path | R |
| Release-03 integration "repaired" after audit 3 (12-02) | Four transitions still not held, listed by the session itself | R |
| Planning "accepted work, 24 h" | 12-02 ~01:5xZ: PLAN_VERIFY 3, PLAN_CONTINUE 3, PLAN_REVIEW 1, against research FRAGMENT 401, VERIFY 209, AUDIT 234, SYNTHESIZE 81, PLAN 38 | R (`execution-reliability/WORK-RECORD.md:114`) |

---

## (a) Current claimed status vs evidence-backed status

| Dimension | Claimed (latest record) | Evidence-backed | Label |
|---|---|---|---|
| Governing objective | INT-PLANNING-SYSTEM v2 (release 02) governs planning calls | True in code (`sessionPlanning.fidelity()` per WORK-RECORD); verified on production 12-02. Note: CLAUDE.md item 10 names INT-PLANNER-READINESS as the readiness standard, so two intent ids describe one objective | F (CLAUDE.md), R |
| Deterministic structural checks | 10 new codes; 11/87 injected defects escape | Bench / unit evidence only | R |
| Bench structural soundness | public 38/42 sound (12-01 12:29Z); hidden transfer "scored by production Evolution eval on release" | Hidden-case result after repairs: not recorded | R / U |
| Fresh objectives end to end on production | "Remaining" (12-02) | **Zero** fresh objectives reached a reviewed revision as of the last record | R |
| Plans produced on owner goals | Starter plan published 11-30 as a non-qualifying experiment; $1,000 goal "no qualifying plan"; $10K paused | No plan on any owner goal qualifies | R |
| Who produces the plan | Session path: "constructed by an assistant session and checked by Brain" (`sessionPlanning.ts:2216`) | Autonomous Brain planner: 0 usable on every fresh objective-only set recorded | F (code), R |
| Readiness date | 12 h for known defects (from 12-02 02:50Z); no date for adversarial evaluation | No measured completion of either | R / U |
| Requirements ledger | 104 claimed met-or-process | 0 DEMONSTRATED_RUN | F |

**I-(a)** Evidence-backed status: Brain does not yet *reliably* produce structurally sound plans for unfamiliar
objectives on production. The deterministic checking layer has measurably improved on a synthetic bench (e2e
23/40 → 38/42; injected-defect escape 67/87 → 11/87). End-to-end production delivery on fresh objectives has not
been demonstrated once. Rests on §6.2, §7 and §8.

---

## (b) Recurring failure mechanisms in planning

| # | Mechanism | Incidents (dated) | Label |
|---|---|---|---|
| M1 | **Proxy substituted for the outcome**: a benchmark rate, deployment, queue drain, reviewer PASS or published experiment read as "planning done" | COMPLETION-SPEC v1 (11-21); run 16 "met" (11-28); live report "36/40 = 0.90" beside e2e 23/40 (11-30); release-02 list; §128 | R |
| M2 | **Owner's words misread at intake**: hours, capital, "keep … after costs", "no more than", target read as capital ceiling | RC15 (11-26); run 16 ay-04 (11-28, #1372); release 04 (#1499, #1538, 12-02); 12/40 and 15/30 phrasings misread (11-24) | R |
| M3 | **Route origination absent or generic**: the planner works only on supplied openings; constructed arrangements ignore the owner | 0/46 (11-24); RC13 (11-26); 0/30 fm1126b; discovery sets ≤ 3/4 | R |
| M4 | **Reasoning model below the bar** on the autonomous path, with a fallback that has no competence floor | Model exam (11-26): gpt-oss 14/30, fallback 1/30; RC14, RC17; strong route model inert without a paid key | R / F |
| M5 | **Economics that do not reconcile**: estimates contradict, stacked multipliers, absurd reach, a bounty counted as a price | 34,533,142 median (11-14); GitHub-bounty reach 0.98 (11-23); $18M–$30M readings (11-26); ESTIMATES_CONTRADICT 14/40 (12-01) | R |
| M6 | **Work stranded between producer and consumer**: research not launched; review/verify items never handed to an eligible worker; continuation skipped under pressure or after restart | RC19/RC20 (11-26); PLAN_VERIFY queued a day (11-30, `dispatch/router.ts:705-712`); PLAN_REVIEW unclaimed, 0/12 routines (11-30); 7/26 PLAN_REVIEW bins NEEDS_HUMAN (11-30); SHEDDING skips continuation (12-01); restart lapse (12-02); 2 PLAN_REVIEW items 632 min (12-02) | R / F (code comments) |
| M7 | **Brain-only admission excludes planning work** unless a goal is "owner-directed" (owner row + target), so goals created through tools fall outside it | Journey 1 (11-27, `brainOnly.ts:84-91`); starter goal hard-coded (11-30, `binPurpose.ts:34-42`) | F (code), R |
| M8 | **Research supply cannot keep pace with planning demand** | 938 ideas at the at-once ceiling (11-24); 69% of searches refused (RC6); asked 79 vs answered 21 per 24 h (12-01); 28.5 h median research wait (12-02) | R |
| M9 | **Unjustified refusal / wrong blocker**: infeasibility declared where evidence was merely missing | BASELINE 11-21 (7 cases); mv-01/03 (run 2); mv-03/mv-04 (12-01); RC12 | R |
| M10 | **Reviewer approves a structurally incomplete plan** | run 7 ae-02 (11-27); release-03 audit 3 finding 1 (a refused PASS let planning stop, 12-02); UI-3/UI-4/SA-3 left to the reviewer (12-02) | R |
| M11 | **Each new path breaks on the next special case** (starter goal: no money reading → nothing queued → no route admission) | #1509, #1518, `029a519` (12-02 → 12-03) | R / F |
| M12 | **Database pressure degrades planning reads and reports** | 26-min plan reads (11-14); report 261.6 s at 8/8 connections (11-30); SHEDDING all day (12-01) | R |

---

## (c) Open UNKNOWNs

| # | Unknown | What would establish it |
|---|---|---|
| U1 | Whether any fresh objective has completed contract → revision → independent review → finalize on production after `029a519` | `brain_planning_state` on `wst_ac38f085…`, `wst_b3f29a77…`, `wst_df34a137…` |
| U2 | Hidden-case (unfamiliar) structural result after repairs 1–5 and the injection repairs | latest `evolution_results` row for `planningReliability` with hidden cases |
| U3 | Whether the 12-hour known-defect estimate (from 12-02 02:50Z) was met | the planning report's `structural` section after 12-02 14:50Z |
| U4 | The share of plan content each component contributes on the session path: Opus author vs Brain's checks vs Brain's planner reading | no record separates them |
| U5 | Whether the session path works with no Claude session available (routines down, or subscription limit) | a planning run with ROUTINES = 0 |
| U6 | Whether the 4 explicitly unresolved cases (fam-13, fam-18, mv-04, sc-02) and hid-03/04/09 were repaired | WORK-RECORD after 12-02 17:13Z (none exists) |
| U7 | Variance of the acceptance measure on one build: no build was scored on two independent case sets | a repeat run on a frozen SHA |
| U8 | Whether the deterministic check layer causes false refusals of sound plans in production (bench only so far) | production refusals vs independent re-grading |
| U9 | Per-repair effect of repairs 2–4 (#1451) | the record does not itemise it |
| U10 | Whether research for planning goals is now answered faster than it is asked | 24 h asked/answered counts after 12-02 |
