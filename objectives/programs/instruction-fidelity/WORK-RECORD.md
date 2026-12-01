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

An independent agent read `release-01.md` first and judged the diff without this record (2026-12-01). Verdict
**FAIL**; each finding went back to the component that owned the defective interpretation (this implementation):

| finding | response |
|---|---|
| O1 provenance never applied to governing requirements; contract terms unvalidated | `contractTermViolations` in `establishContract` refuses every contract number not in the owner's words for the goal (journey: the real path refuses an imported $2,000) |
| O2 stale bindings only reported; no re-derivation or resume | planning and research work bound per goal (`planning:<goal>`, `research:<goal>`); an invalidation resumes the goal's planning/funnel; requirements on the old version are STALE and re-derived from the current one |
| O3 calibration only described | repair-cycle samples are read from the failure memory's own rows each report; the forecast names the missing measurement when fewer than three exist. Running an extra repair purely to time it is not authorized work, so the calibration is the next routed repair, timed |
| O4 audit never automatic, routes nowhere | `auditAndRoute` runs on every finalization the gate passes; findings are DETECTED → investigation → improvement loop |
| O5 Factory plan/review prompts only | kept as prompt context; the enforcing points are the finish checker and Factory completion recording. Open: no parser checks a Factory review's intent findings |
| O6 stored 0.9-target results not invalidated | planningReliability evolution experiments are bound to v1 + the refused interpretation and invalidated on boot |
| U1 MIN_REPAIR_SAMPLES = 3 | the planning cycle's existing minimum (`MIN_MEASURED_SAMPLES`); a method choice, stated in the forecast, not an outcome threshold |
| U2/W1 CORE_LINKS a subset | demand and settlement added to the required links; every other owner link not examined is reported (CHAIN_LINKS_UNEXAMINED), never assumed |
| U3 USABLE_CHAIN sourced to COMPLETION-SPEC | kept as a current-plan check, labelled DERIVED; open: not yet a stored DERIVED requirement |
| P1 research/engineering points record only; labelled ENFORCED | relabelled DETECTS; the refusing points are listed in §128 |
| P2 evidence kinds self-labelled | on operating paths Brain's code assigns them; the MCP judge tool is documented as a check, not a certificate |
| P3 posted price never produced | the reading no longer claims BUYER_AGREEMENT; price nature stays with PRICE_IS_A_PURCHASE / NON_PURCHASE_PRICE |
| P4 assistant plan published as the goal's plan | the owner forbade calling it Brain-produced, not publishing it: the final event now says "constructed by an assistant session and checked by Brain" and records `producer` |
| P5 finish checker's stale check unreachable; keyword proxy check; https counted as production | the ledger is bound to its intent by its own words (stale → refused); a production cmd must read the production host or a production run's log; a ledger asking for a production outcome needs production evidence somewhere |
| P6 review/revision record-only | by design: approval is not evidence, and finalization re-judges; the review event records `approvalCountsAsEvidence:false` |
| P7 readiness inputs | events filtered to planning; critical by family (F01/F02/F07); gate refusals are not counted as repairs |
| C1 non-conflicting v1 superseded | split into `INT-PLANNING-SYSTEM` (governing) and the outcome sentence |
| C2 cents vs dollars | criteria compare in owner units (CTRL-07) |
| C3 conditional rule dead in production | true for the finalize path, where a CONDITIONAL plan never qualifies (the existing financial qualification already refuses it); P12 guards any other claimant |
| W2 a model can write a release file | open (see Unresolved) |
| W3 append-only by convention | Postgres triggers need dollar-quoted bodies the runner forbids; tamper detection on read makes an edited intent govern nothing |
| W4 re-import via another metric, prose, CONSTRAINT kind | refused: AUD-01..03 in the corpus |
| W5 one proof carries every unknown | each unknown needs its own `needs` |

## Completed

- Assignment preserved verbatim (`release-01.md`, commit before implementation); ledger generated (50 requirements
  over 225 source items, every item cited).
- Migration 167 / pg 158: `owner_intents`, `intent_requirements`, `intent_bindings`; boot seeding with verification.
- Domain: intents and hash chain, requirement provenance, 12 proxy policies, the structural rubric, `judgeClaim`,
  bindings and invalidation, `auditIntent`, `structuralReadiness`, `repairCycleSamples`; the corpus (15 mutations,
  6 controls).
- Integration: planning (contract, context, candidates, research answers, revision, check/review, finalize,
  continuation, report), research (funnel, handoff, evidence acceptance, opportunity creation, packet completion,
  report), engineering (MCP and CLI preflight, Factory envelope, plan and review prompts, finish checker INTENT row,
  Factory completion), failure memory (`M-INSTRUCTION-DRIFT`).
- Surfaces: `brain_intent_status`, `brain_intent_propose_requirement`, `brain_intent_judge_claim`,
  `brain_intent_audit`; `GET /api/intents`; admin `intent show` / `intent demonstrate`; `npm run intent`.
- Readiness rebuilt; `planningReliability` target removed; COMPLETION-SPEC v1 and §114 marked superseded; CLAUDE.md
  item 10 replaced.

## Unresolved

- See *Evidence* for what production showed; any item not shown there is open.
- Remaining unknown: a session could write a *new* `release-NN.md` that is not the owner's words. The registry pins
  existing files by sha256 and a test refuses a changed one, but the authenticity of a newly preserved file rests on
  the UserPromptSubmit hook's transcript copy (`owner-words.md`), which is outside the database. Closing it fully needs
  the owner's message to be signed or delivered through an authenticated owner channel.

## Evidence

(Filled from production after release: Postgres suite, Deploy, admin `intent show`, admin `intent demonstrate`.)

## Next actions

1. Merge into `production`; watch the Postgres suite and Deploy to termination.
2. Admin `intent show` and `intent demonstrate` on two live goals; record the output here.
3. Re-run the independent audit against the released tree.
