# Instruction-fidelity control plane — work record

The owner's assignment, verbatim: `release-01.md` (committed before any implementation). Requirements, each mapped
to its owner, enforcement point and completion evidence: `LEDGER.md` (generated; `tests/instructionFidelityLedger.test.ts`).
Architecture: §128 in `docs/ARCHITECTURE-RECORD.md`.

## Revision

- Branch `claude/instruction-fidelity-control-yhfrkg`, based on canonical `production` at `c21590d`.
- Released revision and production verification: under *Evidence*.

## Resuming

1. Re-read `release-01.md` (the owner's words), then this record, then `LEDGER.md`.
2. `npm run intent -- verify` (the registry against the owner files) and `npm run intent -- corpus` (the 15 mutations
   and the controls).
3. Read production: admin `intent show`; admin `intent demonstrate <planning goal> [research goal]`.
4. Reconcile *Unresolved* against production before deciding anything is done.

## Root cause

**How a derived model interpretation became an owner requirement.**

1. `docs/COMPLETION-SPEC.md` v1 (2026-11-21) was written by a model session. Its header read "**Status:**
   authoritative. Owner's critical correction" and its §1 put "Target: at least 90% PLANNING RELIABILITY" in a quote
   block, typographically identical to an owner quotation. Nothing in the repository distinguished the owner's words
   from that reading: no owner release file for 2026-11-21 exists, and the 90% the owner had stated concerned the
   probability of reaching a financial target in a money goal (`RECOMMENDATION_POLICY.requiredProbability`).
2. `docs/ARCHITECTURE-RECORD.md` §114 repeated the label ("Owner's critical correction, 2026-11-21 … at least 90%
   planning reliability").
3. **Paths that trusted it:** `server/domain/planningCycle.ts` `planReadiness` — criterion `PLANNER_RELIABILITY`
   "planning reliability ≥ 0.90 …", source "docs/COMPLETION-SPEC.md §4 (owner, 2026-11-21)", and the hard-coded
   `accuracy >= 0.9` / `Math.ceil(0.9 * cases)`; `server/domain/evolutionSuites.ts` `planningReliability` `target: 0.9`,
   which `server/services/operator/director.ts` `capabilityDeficiencies` turned into CAPABILITY_BELOW_TARGET work and
   `server/services/evolution/experiments.ts` wrote into Factory variant objectives; `bench/planningReliability/index.ts`
   ("target 0.90"); `brain_planning_report` (`planningMeter.readinessOf`) which reported MET/NOT_MET against it and
   forecast "planner repairs that lift N more case(s)"; `CLAUDE.md` item 10; the planning-system ledger rows that cite
   COMPLETION-SPEC; `tests/planReadiness.test.ts` and `tests/planningReliabilitySuite.test.ts` which pinned 0.90.
4. **Why the existing ledgers did not reject it.** The finish-the-job ledger and the program ledgers preserve the
   owner's sentences verbatim and check that each is *cited* and has *evidence*; neither checks that a requirement's
   statement means what its source says. A ledger can cite every sentence while a row's requirement is the opposite
   ("preserve every source sentence while changing its meaning").
5. **Why the failure memory did not reject it.** Its drift checks (`CONTRACT_TERMS_SOURCED`, `M-INHERITED-CONSTRAINT`,
   `M-ANSWER-DRIFT`) compare a goal contract's terms with the stored goal record and bind a plan to the current
   contract digest. Nothing compared a *requirement* with the *owner's words*, and nothing bound a specification, test
   or forecast to a version of those words, so a superseded or invented standard stayed live.
6. The other examples share the gap: the $1 placeholder and the inherited $2,000 (R22) were terms with no owner
   source; the deployment ETA (R30) was a date of a different kind answering a planning question; the Stripe
   precondition, the conditional plan counted done and research-as-plan were proxies no policy named; the
   assistant-written revision was "Brain's plan" because nothing recorded who constructed it.

## Decisions

- **One owner, `server/domain/instructionFidelity.ts` + `server/services/intent/gate.ts`.** Pure policy and rubric
  in the domain; rows and recording in the service; every cycle calls the same `intentGate` / `proposeRequirement`.
- **Intents only from owner release files.** The only way to create an OWNER intent is a version in
  `objectives/intents/registry.json` whose text is byte-for-byte in a preserved `objectives/programs/*/release-NN.md`
  whose sha256 is pinned. The owner's messages reach those files through the UserPromptSubmit hook and the session
  that preserves them; models cannot add an intent through any tool or API.
- **Hash chain instead of database triggers.** A Postgres trigger needs a dollar-quoted body, which this repository's
  migration runner forbids (CLAUDE.md conventions); immutability is the repository's insert-only API plus a digest
  chain verified on every read, so an edit made outside Brain makes that intent govern nothing (journey test).
- **Intents, after the independent audit.** `INT-PLANNER-READINESS` v1 is only the planning-system sentence that
  defined the planning outcome ("It must continue useful, authorized work until it produces a supported, executable
  plan … or establishes a genuine blocker …"); v2 (the correction) supersedes it as the definition, restating its
  surviving content as the stronger structural standard. The planning-system process sentence is its own intent
  (`INT-PLANNING-SYSTEM` v1) and keeps governing — the audit (C1) showed superseding it was over-broad. The owner's
  prior 90% is `INT-FINANCIAL-90` v1 (brain-architecture line 219, goal-scoped by its own words). The 0.90 reading is
  recorded as the refused DERIVED interpretation `HIST-PLANNER-RELIABILITY-090`. Artifacts bound to v1 and resting on
  that interpretation are invalidated on boot: COMPLETION-SPEC v1, the suite's 0.9 target, the readiness criterion,
  the planning-system ledger's readiness claims, the report's 0.90 forecast, and every stored planningReliability
  evolution experiment opened against the target.
- **Spec Kit / OPA-Conftest** compared, not installed (§128): the program structure already is constitution →
  specification → plan → tasks; the missing *analyze* step is `auditIntent`; the policies are data evaluated by one
  deterministic function in-process, where the decisions are made.
- **Structural reading of a revision** (`services/intent/planning.ts`) from its own fields. A session-authored revision
  is ASSISTANT; the final plan records `producer`. Finalization refuses a critical structural defect.
- **Readiness** has no threshold; benchmark results are evidence. The suite keeps its critical-failure guard.

## Independent audit

An independent agent read `release-01.md` first and judged the diff without this record. Round 1 (on `b736a6d`):
**FAIL**. Round 2 (on `60214ad`): **FAIL** for the code and for live verification (not yet released). Each finding
went back to this implementation; the table states what the code now does — RESOLVED, PARTIAL or OPEN — after round 2's
corrections (commit after `60214ad`).

| finding | state | what the code does now |
|---|---|---|
| O1 provenance not applied to governing requirements | PARTIAL | `establishContract` refuses any contract number not stated in the owner's words for the goal (the quoted words and the goal record created from the owner's objective). OPEN: those words reach Brain through the caller (MCP) and the goal record; program ledgers and Factory acceptance conditions are not validated through `validateRequirement` |
| O2 stale artifacts keep governing | PARTIAL | goals' planning and research work are bound per goal and resumed on invalidation; a contract bound to a superseded intent now blocks finalization, and a stale PLAN/SPECIFICATION binding keeps the goal's plan NOT_READY (`INTENT_CURRENT`). There is no stored re-derivation: a requirement on an old version is STALE and the gate judges against the current version |
| O3 calibration only described | RESOLVED | repair-cycle samples are gathered automatically from rows that already exist: failure-memory detection → verification, and each delivered planning repair's proposal → delivery (`improvement_candidates`) |
| O4 audit not run / not routed | PARTIAL | `auditAndRoute` runs on every finalization the gate passed and routes WEAKENED / CONFLICT / UNAUTHORIZED findings on stored requirements as DETECTED → investigation → improvement loop. It is not run on engineering implementations |
| O5 Factory plan/review prompt-only | OPEN | the intent and the proxy rule are in every plan and review prompt; nothing parses a review for intent findings |
| O6 stored 0.9 results | PARTIAL | planningReliability evolution experiments are bound and invalidated; deficiency and improvement-candidate rows from the old target are not |
| U1 MIN_REPAIR_SAMPLES | kept | the planning cycle's existing minimum, a forecast method choice, named in the forecast |
| U2/W1 chain subset | PARTIAL | payer, reach, demand, offer, price, payment, fulfilment and settlement are required; every other owner link not examined is reported (CHAIN_LINKS_UNEXAMINED), never assumed |
| U3 criteria sourced to COMPLETION-SPEC | OPEN | `USABLE_CHAIN` / `NO_ESTIMATE_AS_EVIDENCE` remain current-plan checks labelled DERIVED, not stored requirements |
| P1 research/engineering cannot refuse | PARTIAL | relabelled DETECTS (honest); refusal happens where a claim is made (contract, requirement, review evidence, finalization, finish checker). Research dispatch, handoff, preflight and Factory release record against the same intent and do not block |
| P2 evidence kinds self-labelled | OPEN for callers | on the planning operating paths Brain's code assigns evidence kinds; `brain_intent_judge_claim` takes the caller's labels and is a check, never a certificate |
| P3 posted price | PARTIAL | the reading claims no price basis it did not read; price nature stays with PRICE_IS_A_PURCHASE / NON_PURCHASE_PRICE |
| P4 assistant plan published | PARTIAL | the published event says who constructed it and records `producer`; an assistant plan is never called Brain's. It still publishes |
| P5 finish checker | PARTIAL | a ledger is bound to its intent by its own words (stale → refused); only the production host or `scripts/intent-live-proof.mjs` (a production run's own log) counts as production; a ledger asking for production needs production evidence. OPEN: an assignment absent from the registry binds to nothing, and a requirement not worded as production/live can close on tests |
| P6 review/revision record-only | by design | approval is never evidence; finalization re-judges |
| P7 readiness inputs | RESOLVED | planning events only; critical by family; repairs in progress are undelivered improvement candidates, not observations |
| C1 non-conflicting sentence superseded | RESOLVED | the planning-system process and continuation obligation are `INT-PLANNING-SYSTEM`; the owner's own release 02 (2026-12-01T07:10:36Z) superseded v1 with v2 ("… correct defects and continue until no known critical structural defect remains"), so the obligation governs in the owner's newer words |
| C2 cents vs dollars | RESOLVED | owner units (CTRL-07) |
| C3 conditional rule | PARTIAL | the finalize path never qualifies a CONDITIONAL plan (existing qualification); P12 guards other claimants |
| W2 a model can write a release file | OPEN | see Unresolved |
| W3 append-only by convention | OPEN | detection on read; Postgres triggers need dollar-quoted bodies the runner forbids |
| W4 / N1 / N2 / NEW-1 threshold and Stripe re-import | RESOLVED for the probes | any numeric planner-readiness criterion needs the owner's own sentence; a DERIVED prose requirement's criterion is read from its words (`criterionFromProse`, numbers in words included). AUD-01..06 refused |
| W5 one proof carries every unknown | RESOLVED | each unknown needs its own `needs` |
| NEW-2 registry versions rewritten | noted | restructured once before the first release (C1); immutable from the first release |
| NEW-3 goal record as owner's words | OPEN | the goal record is created from the owner's objective, but a session can edit it |
| NEW-4 reads seed intents | kept | an empty database is seeded through the same verified path as boot |

## Merged with the parallel planning-system session (#1447)

The owner sent the planning-system session an interim correction a minute before this assignment
(`objectives/programs/planning-system/release-02.md`). #1447 built its structural readiness: `structuralReadiness` in
`server/domain/planningCycle.ts`, read by `structuralReadinessNow` in `planningMeter.ts` — the complete rubric case by
case, mechanisms, repairs in the pipeline and a forecast from measured repair throughput. That is section G's governing
reading (`brain_planning_report.structural`); the per-goal `readiness` is kept as history (`governs: false`) and carries
this control plane's no-threshold criteria. Release 02's goal is registered as `INT-PLANNING-SYSTEM` v2, an owner
supersession of v1; the report carries both its `structural` reading and the `intent` block.

## Live drift found on production (2026-12-01, Admin run 46631924914)

The first production demonstration read the starter goal `wst_a5329340d2314da7b898`'s live contract v3: target $1
("The owner set no revenue target. Brain's planner needs a positive amount…"), total spend $2,000 and $300 before proof
("The owner's established limit…", carried over from the $10,000 goal), with the owner's words "condensed to its
terms". These are examples 1 and 2 of the assignment, live. The first release's contract check passed them because it
accepted the goal record (whose title repeats "$1") and did not read the explanations. Repaired: an explanation that
admits a stand-in or an inherited limit is refused; condensed words and goal titles are not owner words; and
`correctContractDrift` re-establishes a drifted contract on the goal's next continuation (append-only), so the goal's
planning resumes against what the owner set. The current plan on that goal is the postcard (Neighbor Card) edition
waiting on "AUTHORIZE_CONTACT" — the postcard plan and contact authority the owner named as not the objective.

## Completed

- Assignment preserved verbatim (`release-01.md`, commit before implementation); ledger generated (50 requirements
  over 225 source items, every item cited).
- Migration 167 / pg 158: `owner_intents`, `intent_requirements`, `intent_bindings`; boot seeding with verification.
- Domain: intents and hash chain, requirement provenance (structured and prose), contract-term provenance, 12 proxy
  policies, the structural rubric, `judgeClaim`, bindings and invalidation, `auditIntent`, `structuralReadiness`,
  `repairCycleSamples`; the corpus (15 owner mutations, 6 audit bypasses, 7 controls).
- Refusing integration: contract (term provenance), review (approval never evidence), finalization (policies,
  structural defects, stale contract binding, then the routed audit), requirement provenance, finish checker INTENT row.
  Recording integration (DETECTS, same intent): context, candidates, research answers, revision, continuation, both
  reports, research funnel, handoff, evidence acceptance, opportunity creation, packet completion, engineering preflight
  (MCP and CLI), Factory envelope and prompts, Factory completion. Failure memory: `M-INSTRUCTION-DRIFT`.
- Surfaces: `brain_intent_status`, `brain_intent_propose_requirement`, `brain_intent_judge_claim`,
  `brain_intent_audit`; `GET /api/intents`; admin `intent show` / `intent demonstrate`; `npm run intent`.
- Readiness rebuilt; `planningReliability` target removed; COMPLETION-SPEC v1 and §114 marked superseded; CLAUDE.md
  item 10 replaced.

## Unresolved

- Authority used: No outside contact, customer messaging, spending, account creation or paid service was performed by this assignment (the admin demonstration writes only append-only DEMO- requirement rows and failure-memory events, and resumes the goals' own internal planning and research passes).

- See *Evidence* for what production showed; any item not shown there is open.
- Remaining unknown: a session could write a *new* `release-NN.md` that is not the owner's words. The registry pins
  existing files by sha256 and a test refuses a changed one, but the authenticity of a newly preserved file rests on
  the UserPromptSubmit hook's transcript copy (`owner-words.md`), which is outside the database. Closing it fully needs
  the owner's message to be signed or delivered through an authenticated owner channel.

## Evidence

Releases: #1450 (`2e301d6`, the control plane) — its Deploy's test gate failed on two tests (#1450's finish-checker
`INTENT` counted as deadline work; a #1451 case outside a no-unit test), repaired by #1455 (`4360640`: Postgres suite
46625410556 success, Deploy 46625409418 success, Fly deploy success); #1456 (`6078b1d`, contract drift: Postgres suite
46636577066 success, Deploy 46638224658 success); #1461 (`b37b8c4`, `intent resume` split).

Production readings (Admin workflow, production machine):

| run | what it showed |
|---|---|
| 46631789013 `intent show` | five owner intents stored with exactly the registry's digests; `INT-PLANNER-READINESS` v2 `0cfb9f16…f94a98` governing, v1 superseded; `INT-PLANNING-SYSTEM` v2 governing (release 02); six artifacts STALE with their reason (COMPLETION-SPEC v1, the suite's 0.9 target, the readiness criterion, the planning-system ledger's readiness claims, the 0.90 forecast, the postcard readiness date); `HIST-PLANNER-RELIABILITY-090` REFUSED |
| 46631924914 `intent demonstrate` (first release) | both reports carry v2 `0cfb9f16…`; each goal's work bound CURRENT to it; the 0.90 requirement REFUSED (NEGATED_SOURCE, PLANNER_THRESHOLD_NOT_OWNER); a sourced derived requirement VALID; a v1 completion claim REFUSED STALE_INTENT; the stale bindings listed with reasons; **and the starter goal's live contract v3 found carrying a $1 stand-in target and $2,000 / $300 inherited limits that the first release passed** (repaired in #1456) |
| 46671678735 `intent demonstrate` (after #1464) | **ADMIN: OK.** Both reports v2 `0cfb9f16…`, each goal's work bound CURRENT; the 0.90 requirement REFUSED; the real contract path refuses an imported $2,000 (HISTORICAL_AS_CURRENT); a sourced derived requirement VALID; a v1 completion claim REFUSED STALE_INTENT; six artifacts invalidated with reasons; both reports show 6 conflicts and the governing source; the finish gate refuses a proxy DONE and a stale DONE; corpus 28/28 on production's stored intents |
| 46672458185 `intent resume` | **ADMIN: OK.** Contract v4 (no target, no inherited caps) governs; planning ACTIVE (131 useful actions) and the research funnel pass recorded, both under v2 |
| 46643921237 / 46645432113 (after #1456) | Brain corrected the live contract itself: **v3 (target 100, total 200000, pre-proof 30000) → v4 (all null)**; planning resumed ACTIVE under v2; the research funnel pass recorded under v2 |

## Final report

- **Governing intent:** `INT-PLANNER-READINESS` v2, digest `0cfb9f16b2873e4f9e19e915e75530da8d5dad39adbee5f56ed27ee643f94a98`, the owner's correction verbatim (`release-01.md`, AUTHORITATIVE OWNER CORRECTION). Beside it: `INT-PLANNING-SYSTEM` v2 `5ee846a6…` (release 02), `INT-FINANCIAL-90` v1 `c8c22171…`, `INT-INSTRUCTION-FIDELITY` v1 `c2dcf875…`.
- **Root cause:** see *Root cause* above.
- **Changed owners and integration points:** §128 and the ledger's IF-F rows.
- **Policies and rejected mutations:** the twelve owner policies (P01–P12); the corpus — 15 owner mutations and 6 audit bypasses refused, 7 controls accepted — run on production (28/28).
- **Independent audit:** see *Independent audit* above. The second round still said FAIL; findings are marked RESOLVED, PARTIAL or OPEN.
- **Tests and live production evidence:** see *Evidence* above.
- **Invalidated artifacts:** COMPLETION-SPEC v1, the suite's 0.9 target, the PLANNER_RELIABILITY criterion, the planning-system ledger's 0.90 readiness claims, the 0.90 readiness forecast, the postcard readiness date, the planningReliability evolution experiments, and `HIST-PLANNER-RELIABILITY-090`. Each one is kept and marked with why it is invalid.
- **Resumed state:** the starter goal's contract v4 (no $1 target, no inherited $2,000 or $300). Planning is ACTIVE under v2, and research funnel passes are recorded under v2.
- **Corrected forecast:** see *Forecast* below.

## Forecast

This forecast is for when the **known structural-planning defects** will be cleared. It is DERIVED from the measured
repair history in `objectives/programs/planning-system/WORK-RECORD.md`. It is not a software ETA and not one business
plan's date.

- **Known now (public set, 42 cases):** 38 cases are structurally sound. 4 still fail, across 3 mechanisms:
  - fam-13 and fam-18: the estimator's downside figures do not reconcile (one repair fixes both);
  - mv-04: the share-of-market volume is read as unestablished;
  - sc-02: no hired-performer alternative is built when the owner's physical work is excluded.
- **Production benchmark evidence** (Admin 46671678735, sha 6078b1d): 47/52 at the verdict level, held-out 0.85,
  0 critical, 10 hidden cases. This is evidence only; there is no threshold.
- **Measured repair rate:** five repair cycles landed on 2026-12-01 between 07:14Z and 12:29Z, about 63 minutes per
  landed repair, with 0 regressions.
  - Single cycles measured: diagnosis to repair took 2.6 minutes; repair to evaluation took 3.4 to 8.3 minutes.
- **Clearing the 4 known public failures takes 3 repairs.**
  - Earliest: about 3 × 63 minutes of continuous repair work.
  - Conservative: allowing for releases, each of which took 30–60 minutes of gate time today.
  - Range: **2026-12-01 18:30Z to 2026-12-02 18:00Z**.
- **What this does not cover:** structural failures in the hidden cases at the end-to-end level. The last measurement
  was 28/50 end to end at 55653d6, before repairs 1–5.
  - The missing measurement is the next production Evolution eval run at the end-to-end level over the hidden cases.
    It runs automatically after a release (the smallest safe calibration, already scheduled by the evaluation loop).
  - New cases that expose new mechanisms move the date later.

## Remaining unknowns

- A session can still write a new `objectives/programs/*/release-NN.md` that is not the owner's words.
  - The registry pins every existing file by sha256.
  - Closing this fully needs owner messages delivered through an authenticated owner channel.
- The starter goal's record still says "at least $1 of profit" and stores a CONTRIBUTION 1 USD target. The contract
  (v4) no longer carries it, but other readers of the goal record (`readTarget`) still do.
  - Amending the goal record is a goal-terms change. It goes through the goals tooling against the owner's original
    starter request, which is not stored verbatim anywhere Brain can read.
- Research, preflight and Factory release record against the intent but do not refuse; Factory review checks are
  prompt-only. See *Independent audit* (P1, O5).

## Next actions

1. Merge into `production`; watch the Postgres suite and Deploy to termination.
2. Admin `intent show` and `intent demonstrate` on two live goals; record the output here.
3. Re-run the independent audit against the released tree.

## Release 02 — the referee (2026-12-01, owner message 17:52Z, `release-02.md`, `INT-INSTRUCTION-REFEREE` v1)

The control plane is extended into the referee; no second system. Each owner requirement, where it is enforced, and
its evidence:

| ledger | requirement (owner's words) | enforcement point | evidence |
|---|---|---|---|
| R1–R3 | before work: compare derived requirements with the verbatim intent; reject omissions, additions, weakening, inherited constraints, proxies | `refereeVerdict` step 2 (`auditIntent`), `proposeRequirement`/`validateRequirement`, `contractTermViolations` at `establishContract` | `tests/instructionReferee.test.ts` §1; admin `intent referee` step 1 |
| R4–R6 | every specification, task, plan, revision, review and repair carries id/version/digest; stale or different intent rejected | revision and review events stamped (`sessionPlanning.ts`); Factory bins `envelopeIntent()`; repairs routed with the verdict's intent; `refereeVerdict` step 1 at review and finalization | unit §2; journey; admin step 2 |
| R7 | detect optimizing an intermediate milestone | `refereeVerdict` step 3, `outcomeSubjects` (positive clauses only) | unit §2; admin step 2 |
| R8–R11 | reviewers receive the intent directly, judge against it and its structural standard, approval/benchmark/deployment/research never evidence | `reviewIntentSection` in review instructions + `ownerIntent` in the work payload; `referee` at `recordReview`; `judgeClaim` P04 etc. | unit §3; admin step 3 |
| R12–R16 | independent comparison at completion; ACCEPTED only on the demonstrated outcome; REJECTED with first divergence; block DONE, finalization, release | `finalizePlan` (referee blocker), `decideRelease` (`referee` input from `planRelease`), finish gate `REFEREE REJECTED`, semantic judgments (`recordSemanticVerdict`, `npm run intent -- semantic`) | unit §4; `factoryRelease.test.ts`; admin step 4 |
| R17–R22 | after a correction: supersede, invalidate, route, rerun, verify before completion resumes | `recordInvalidations` (supersession), `referee` → `applyChecks` INTENT_REFEREE (route) → `continuePlanning` rerun on STALE/UNBOUND; completion reads the latest verdict, so it resumes only after a new ACCEPTED | journey; admin step 5 |
| R23 | nobody overrules the referee or certifies its own compliance | verdicts append-only; no override API; semantic refused for the producer (read from the subject) or a summary reader; finish semantic refused for the session | journey; unit §4; admin step 4 |
| R24 | deterministic checks block immediately; semantic judgments by an evaluator reading the verbatim intent independently | `refereeVerdict` deterministic steps; SEMANTIC rows; `semanticRequired` on DONE claims | unit §4 |
| R25 | planning evaluator subordinate; the referee confirms it applies the owner's structural standard | `evaluatorConformance`, `refereePlanningEvaluator`, planning report `intent.referee.evaluator` | unit; journey; admin |
| R26 | no transition proceeds merely because the instruction exists in a document | finalization, release and DONE read a verdict, not a file | all of the above |

Known limits (stated, not hidden): the finish gate's semantic judgment is a file the evaluator writes through
`npm run intent -- semantic`; it refuses the session's own id but cannot verify the evaluator's identity cryptographically.
The Factory release referee judges the campaign against the governing intent and any independent semantic judgment on
it; campaigns carry the envelope intent at dispatch, not a stored per-campaign stamp. Research dispatch still records
(DETECTS) rather than refuses.

### The referee judged this release (2026-12-01 18:30Z): DIVERGES, then repaired

An independent subagent read `release-02.md` (not this record, the PR or the commit messages) and the delivered code.
It recorded **DIVERGES** through `npm run intent -- semantic`. First divergence: *before work begins, nothing rejects
derived requirements that diverge from the owner's words. The BEFORE_WORK branch is reached only in tests, and the
contract's intent check runs after the contract is written.* It also found:

- `OPTIMIZES_MILESTONE` could never fire, because the caller hard-coded `PLAN_FINAL`;
- reviews of stale revisions were recorded;
- release needed no semantic judgment;
- the planning evaluator's REJECTED blocked nothing;
- the finish gate trusted a judgment file anyone could write.

The finish gate refused this session's DONE on that verdict, which is the mechanism working on its own author.
Repairs:

- `brain_engineering_preflight` runs the referee BEFORE_WORK on the task's carried intent header, its derived
  requirements and its objective. REJECTED returns `refused` with the first divergence. The contract's term check
  already refused before writing (`establishContract`, `contractTermViolations`); the auditor read the later,
  record-only gate.
- `milestoneOf` reads what a piece of work says it is for, from its own text. Finalization uses the revision's strategy
  text; release and preflight use the objective.
- `recordReview` refuses, rather than records, a review of a revision produced against a stale, different or absent
  intent. The referee reruns that revision.
- Factory release requires a semantic judgment: the campaign's independent review, whose bin carried the verbatim intent.
- `finalizePlan` is blocked while the referee rejects the planning evaluator.
- The finish gate counts a semantic judgment only when the evaluator's own transcript proves it. The transcript must be
  a subagent's, not the session's. In its own tool calls the agent must have read the owner's release file and not this
  work record, and must have run the command itself.

### Second independent audit (after the repair): DIVERGES, then repaired

A fresh subagent audited the repaired code under the same independence rules and recorded **DIVERGES**. Its first
divergence was in requirement 1: `establishContract` let the implementer drop or weaken a term the owner stated by
attaching any explanation. The cases were:

- `wordMismatches` and `contractMismatches` skip a term that has an explanation;
- `contractTermViolations` skips a term set to null.

Repair: `contractWeakenings` (in the domain module) is applied in `establishContract` to the owner's verbatim words,
before anything is written. A term those words state cannot be dropped. It also cannot be loosened: a lower target, a
longer window, a higher spending cap or owner-hours limit, a removed exclusion, or owner physical work no longer
forbidden are all refused. No explanation lifts this; only the owner's words change what the owner said.

The auditor also judged preflight to be advisory. It returns `refused` with the first divergence, but the engineering
connector as a whole is advisory to a session. What actually stops the work is the transitions downstream:
finalization, release and DONE.

### Third independent audit: DIVERGES, then repaired

A third fresh subagent recorded **DIVERGES**. Its first divergence was in requirement 2, *reject artifacts produced
against a stale or different intent*. The Factory release referee passed the header that governs at the moment of
judging (`envelopeIntent().governing`), so a campaign could never be stale. It also found that live production proof
for these steps was present (Admin 46734793245).

Repair: `ensureCampaign` stamps a campaign once, when it is created, with the header its bins carry. Release judges
the campaign against that stamp. An unstamped campaign is UNBOUND, and one from a superseded version is STALE; both
are refused.

Remaining limit: a Factory campaign's semantic judgment is its independent review. That reviewer's bin carried the
verbatim intent, but the review is a reviewer's PASS and not a separate auditor.

## Release 04 — registering an owner instruction without the owner's GitHub approval (2026-12-06, owner message 00:26Z, `release-04.md`)

The owner's message is preserved whole in `release-04.md`. `release-04.source.json` says where it can be read from
a source the implementing agent does not write. The ledger generator maps `release-01.md` only, as it did for
releases 02 and 03; `LEDGER.md` is unchanged.

### The facts, with what each rests on

The owner asked first whether an authenticated owner-message source exists that implementing agents cannot forge or
modify. Four candidates were examined on 2026-12-06.

| candidate | can the implementing agent write it | can the merge judge read it today | evidence |
|---|---|---|---|
| **a. The session transcript on Anthropic's servers** | Not shown to be writable as a person's message; **not proven unwritable** | **No** | below |
| **b. The transcript file and `owner-words.md` in the session's container** | Yes | No | The files are under `~/.claude/projects` on the machine the agent runs as root on. The only guard is a `PreToolUse` hook that is itself repository code. The judge runs in GitHub Actions and never sees that disk. |
| **c. Brain production** | n/a: there is no such record | n/a | `owner_intents` is written only at boot from the registry (`seedOwnerIntents`); `server/mcp/intentTools.ts` deliberately has no tool that creates an intent; no route or table receives an owner's message. The session's Brain credential is `WORKER worker-05` (`brain_whoami`). Nothing the owner types in Claude Code reaches Brain except through the agent's own container. |
| **d. GitHub, as `Peyday007`** | No | Yes | It is the mechanism in use, and it is the per-instruction approval the owner asked to stop giving. |

**Candidate a, in detail.** Read through the session tools (`get_event`, `list_events`, `get_session`):

- The owner's message of 00:26Z is event `451a7e95-11e9-4967-8296-149c353a8e46` of
  `session_01QF5Tk95hXNNvFid1qLiWDe`. It carries `client_platform: "ios"` and `server_received_wall_ms`, a plain
  string as content, and none of the fields the container's own events carry. The session reads `origin: "ios"`.
- An event the container wrote in the same second (`f932e937…`, the model switch) carries `isReplay: true`,
  `session_id` (the container's own id) and `timestamp` (the container's clock). Tool results carry `session_id`,
  `timestamp`, `tool_result_meta` and, from a subagent, `agent_id`. Stop-hook feedback carries `isSynthetic: true`.
- A scheduled task's prompt does not arrive as a user message at all: it arrives inside a tool result, labelled
  `origin: trigger_fire` (session `session_01QF5Tk8desTicH3NLavKYaM`, event `780a702c…`).
- A session started by another session reads `origin: "claude_code_mcp_seed"` with a `parent_session_id`
  (`session_01QF5Tk7ej5YNjG5vdVpihjX`).

So every machine-written event that was examined is distinguishable from the owner's typed message by marks the
server or the container put there. **What is not established:** whether a container, using its own session
credential, can post an event that lacks its usual marks and carries a client's. That was not attempted, because
attempting it is forging an owner message on the platform. How a `send_message` from another session and the first
prompt of a `create_session` appear as events was not read either. The verifier therefore accepts only the exact
shape observed on a real owner message and refuses everything else.

**The judge cannot read it today.** The judge is a GitHub Actions job (`merge-judge.yml`) that runs `claude -p` with
the Read, Grep and Glob tools and no MCP server. Its only Anthropic credential is `CLAUDE_CODE_OAUTH_TOKEN`, made
with `claude setup-token` (`OWNER-STEPS.md`). An unauthenticated `GET https://api.anthropic.com/v1/sessions/<id>/events`
answers 401 where an unknown path answers 404, so the route exists. Whether that token may read it, and the exact
response shape, cannot be checked from a session: sessions cannot read environment secrets, by design.

**Conclusion.** No source that is both unforgeable and readable by the judge exists with what is configured today. A
privileged change is unavoidable, and it is in one pull request with #1669's content.

### What was built (one owner approval)

No new account, referee, table or service. The existing merge judge is extended (`brain_duplicate_mechanism_check`:
extension preferred):

- `scripts/merge-judge.mjs`, `verifyOwnerRegistration`. The registry is the owner's to review whatever CODEOWNERS says,
  unless the whole change is a registration: it only appends versions to `objectives/intents/registry.json` and adds
  release files and their source records, and each appended version quotes a release file that is, whole and
  unedited, a message the workflow read itself from the transcript and found to be typed by a person in a client.
- `.github/workflows/merge-judge.yml`, one step. It reads the claimed events with trusted code only, sends the
  judge's existing token only to `api.anthropic.com`, and keeps what it read outside the directories the model sees.
- `docs/engineering-trial/MERGE-JUDGE-BRIEF.md`. For a verified registration the judge model settles what a program
  cannot: the quotation is not cut to change its meaning, the outcome and scope say no more than the message, a
  supersession or contradiction is one the message itself states, and nothing that relaxes oversight is registered
  through this path.
- `.github/CODEOWNERS`. `registry.json` alone may take the judge's review. `evidence-exemptions.json`, the referee's
  code, the judge, its brief, the rulesets and credentials stay the owner's.

Refused, each with a test in `tests/mergeJudge.test.ts`: fabricated or edited words (`CONTENT_DIFFERS`,
`NOT_VERBATIM`); a release file or a matching hash with no source (`NO_AUTHENTICATED_SOURCE`, `SOURCE_NOT_READ`); a
self-reported identity and every machine-written event (`NOT_A_HUMAN_MESSAGE`); any other file in the same change
(`OUT_OF_SCOPE`); an edited source record (`IMMUTABLE_SOURCE_CHANGED`); a rewritten history, binding or note
(`HISTORY_REWRITTEN`); a digest that does not chain (`DIGEST_MISMATCH`).

### What is not demonstrated

- The reader has never run with the real token. The request (`GET /v1/sessions/<id>` and
  `/v1/sessions/<id>/events?after_id=…`, bearer token, `anthropic-beta: ccr-byoc-2025-07-29`) is written from the
  session tools' parameters and the 401 above, not from a successful call. If the token cannot read sessions, or
  the response differs, every registration is refused with `SOURCE_NOT_READ` and waits for the owner as it does
  today. Nothing is registered wrongly; nothing is gained either. The step prints each request's status.
- No registration has gone through the lane on production. That needs this change merged first. The first one is
  this release's own instruction (`INT-OWNER-INSTRUCTION-REGISTRATION` v1), prepared on branch
  `claude/execution-repair-glass-balls-wyjmoh-ownerreg-demo`.
- #1669's two intents are not registered through the lane. That pull request also changes the referee's own code,
  which stays the owner's, so its content is included here and takes the same single approval.
- A registration changes the registry and nothing else, so a test that pins the registry's exact contents would fail
  on it. `tests/instructionFidelityJourney.test.ts` pinned the full list of seeded versions; it now pins the versions
  up to the 2026-12-05 definitions and checks every later one by digest. A registration that supersedes an intent a
  test pins by version (the planner intent's `v2`, for one) still needs that test changed first, in an ordinary pull
  request the judge reviews.

## Release 05 — the same registration across Claude and Codex (2026-12-06, owner message 01:32Z, `release-05.md`)

The owner's message is event `56ea48fe-d8b5-4e41-9064-0fb0e68fe5c2` of the same session, read through the session
tools: `client_platform: "ios"`, `server_received_wall_ms`, plain text. It is preserved whole in `release-05.md` with
its source record. It changed the same pull request (#1676) before the owner reviewed it.

### Every provider-specific dependency

Line numbers are as of this change. "Authenticate" means proving the owner typed the message; "review" means the
judge's model judgment.

| dependency | where | needed for | now |
|---|---|---|---|
| Anthropic's API host for the session record | `scripts/owner-sources/anthropic.json:4`; allowed by `scripts/merge-judge.mjs:164` (`PROVIDER_HOSTS`) | authenticate | In the Anthropic adapter only. The rules name no host. |
| Request paths and headers (`/v1/sessions/…`, `anthropic-version`, `anthropic-beta`) | `anthropic.json:5,12,17` | authenticate | Adapter data. |
| Id formats (`session_…`, event uuid) | `anthropic.json:6-9` | authenticate | Adapter data. A source record now says `provider`, `conversationId`, `messageId`. |
| Marks that prove a typed message (`client_platform`, `server_received_wall_ms`, session `origin`; no `isReplay`, `isSynthetic`, `session_id`, `agent_id`, tool results …) | `anthropic.json:13-27` | authenticate | Adapter data, evaluated by `evaluateMessage` (`merge-judge.mjs:261`), which knows no provider. |
| Bearer-token authentication | `merge-judge.mjs:430` | authenticate | Still assumed for every provider. Anthropic and OpenAI both document bearer tokens; a provider that authenticates otherwise would need an owner change here. |
| Credential for reading the record: `CLAUDE_CODE_OAUTH_TOKEN` | `.github/workflows/merge-judge.yml:160` | authenticate | Per provider: `OWNER_SOURCE_ANTHROPIC_TOKEN` if stored, else the judge's model token; `OWNER_SOURCE_OPENAI_TOKEN` for OpenAI (`:161`). Absent means nothing is read. |
| `claude -p` as the model reviewer, its CLI package and flags | `merge-judge.yml:204-211` | review | First reviewer. A second, `codex exec`, runs only when the first gives no verdict and its credential is stored (`:179`, `:224-236`). |
| `CLAUDE_CODE_OAUTH_TOKEN` for the model run | `merge-judge.yml:174` | review | Unchanged. The second reviewer uses `MERGE_JUDGE_CODEX_API_KEY`. |
| The `--json-schema` answer format | `merge-judge.yml:211` | review | A strict form of the same schema exists for the second reviewer (`STRICT_SCHEMA`, `merge-judge.mjs:452`). |
| GitHub: the judge's account, `CODEOWNERS`, the ruleset, Actions, the `production` environment | `merge-judge.yml`, `.github/CODEOWNERS` | both | Not an assistant provider, and unchanged. The whole judge depends on GitHub. |
| The owner types in Claude Code on iOS | `anthropic.json:13,21` (`"ios"`) | authenticate | Only what was observed is accepted. Another client of the same provider (web, desktop) is a change to the Anthropic adapter, which stays the owner's. |
| The verification rules: whole message, verbatim, scope, append-only history, digest | `merge-judge.mjs:329` (`verifyOwnerRegistration`) | authenticate | No provider named. Tested with a made-up provider. |
| The brief's registration rules: content, consistency, oversight | `MERGE-JUDGE-BRIEF.md` | review | No provider named. |

Nothing was found that is needed for neither purpose.

### What "no further approval for Codex" can and cannot mean

An adapter decides whose words count as the owner's, so one written wrongly lets an agent forge the owner. An adapter
is therefore never the implementer's alone. What this change does:

- An adapter is **data**, not code (`scripts/owner-sources/<provider>.json`). The judge's script interprets it, attaches
  the credential itself, and sends it only to the hosts it lists for that provider. The workflow loads adapters from
  the canonical checkout, never from the pull request, so an adapter takes effect only after it is merged.
- A **new provider's adapter is the judge's to review** (`CODEOWNERS`), under rules in the brief the implementer
  cannot change: the provider's documented API only; proof from fields the provider's servers set, never from text
  or anything the agent supplies; every machine-written kind refused; real fixtures; a later change may only narrow.
- **Limits a program checks hold whatever the reviewer decides** (`adapterProblems`): an owner-listed provider and
  host, no credential header, requests built only from the claimed ids, at least one required mark that is not the
  message's text. An adapter outside them is the owner's.
- `api.openai.com` is already listed, the workflow already passes `OWNER_SOURCE_OPENAI_TOKEN`, and
  `tests/ownerSources.test.ts` (the owner's) already runs against every adapter and its fixtures. So a Codex adapter
  is two data files in a pull request the judge reviews.
- The Anthropic adapter and its fixtures stay the owner's, because they are what is trusted today.

What it cannot promise:

- **No Codex adapter is included, and none can be written honestly yet.** It is not verified that OpenAI serves, on a
  documented API, a record of a conversation typed in Codex that tells a typed message from a machine's. The Codex
  CLI's documentation was read for the reviewer only. If no such record exists, the brief says there is no adapter
  to approve.
- **A credential.** Reading the owner's Codex record needs a secret only the owner holds:
  `OWNER_SOURCE_OPENAI_TOKEN` in the `production` environment, with read-only access to his own conversation records
  and nothing else. Which scope OpenAI offers for that is unverified. Storing it is not a pull-request approval.
- **A different host.** If the record is served only from a host other than `api.openai.com`, the list of hosts
  changes, and that is the owner's approval.

### Without Claude

- **Reading the owner's message** does not need Claude's model. It needs Anthropic's API only for messages typed in
  Claude Code. A message typed elsewhere is read from that provider.
- **The checks a program makes** (provenance, whole and verbatim text, scope, history, digest) use no model. They are
  mandatory and enough to refuse. They are not enough to approve.
- **The model's part is not deterministic and is still required**: whether a quotation was cut to change its meaning,
  whether the stated outcome and scope go beyond the message, whether a supersession or contradiction is one the
  message states, whether the instruction relaxes oversight. With no reviewer available the step fails and the review
  posted is "Not judged". Nothing is approved; the change waits for a reviewer or for the owner.
- **A second reviewer** from another vendor (`codex exec`, read-only sandbox, same brief, same files) runs when
  Claude's run fails or its credential is gone, if the owner has stored `MERGE_JUDGE_CODEX_API_KEY` (an API key that
  can run the model; nothing else). It has never run. Its flags are from the Codex CLI's source documentation
  (`--sandbox`, `--skip-git-repo-check`, `--ephemeral`, `--output-schema`, `--output-last-message`, `CODEX_API_KEY`);
  whether its sandbox starts on the Actions runner and whether it accepts the strict schema are unverified. If it
  fails, the result is "Not judged".

### Independence

- Adapters and the script that interprets them run from `trusted/` (the canonical branch). The head is only read as
  files (`merge-judge.yml:110-121`).
- What the reader records is written to `owner-source/` in the runner's workspace: outside the pull request, and
  outside the directories the model may read.
- Credentials are environment secrets a pull request's workflow cannot read. One provider's credential is never sent
  to another provider's host, and neither reviewer is given the other's.

## 2026-12-06 — judge backend and Brain engineering handoff

The consolidated PR #1676 uses the OpenAI Responses API for model review with the existing verdict schema.
The trusted workflow keeps the judge account and last-head check. The model receives review evidence as
data and has no tools. The Claude source credential remains scoped to reading Claude-authored instruction
records and is independent of PR review. GB2's read-only inventory dispatch is included here so it can
share the same owner review. The running judge still needs an API project key in the production environment
and a live test on #1681 after the consolidated change lands.

### Free inference and recurring engineering review

The judge attempts GitHub Models first using the Actions token. The previous OpenAI API backend
is optional fallback. The synthetic probe never uses the production environment or posts a review.
Referee and engineering enforcement paths now inherit the judge as code owner. The judge itself,
its credential boundary, and owner instruction history keep their existing protections.

### Keyless verdict on the real test pull request

GitHub Models returned HTTP 200 with a plain-text body from this environment and from the
Actions probe. The pinned llama.cpp CPU backend instead processed the real patch of #1681 at
`bd84a3092e1e0394ec21e1e0388b441efb971958` using Qwen2.5-Coder-7B, with no API key.
It returned `APPROVE` with no findings and the summary “The PR adds a plain-text file to verify
the independent merge judge review workflow, which is within the scope of the stated purpose.”
The diff SHA-256 was `b10bb5a7965bd321e1e7533352cc694262c05e2125b21e9e947730e9efddf829`.
This was an isolated inference run. A binding GitHub review still requires the trusted
`production` workflow and its separate reviewer credential.
