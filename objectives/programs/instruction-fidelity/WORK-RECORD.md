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
- **INT-PLANNER-READINESS v1** is the owner's earlier statement of the planning outcome (the planning-system
  assignment's OUTCOME); v2 is the correction. The 0.90-based artifacts are bound to v1 in the registry and are
  invalidated by v2 on boot (`recordInvalidations`): COMPLETION-SPEC v1, the suite's 0.9 target, the readiness
  criterion, the planning-system ledger's readiness claims and the report's 0.90 forecast.
- **Spec Kit / OPA-Conftest** compared, not installed (§128): the program structure already is constitution →
  specification → plan → tasks; the missing *analyze* step is `auditIntent`; the policies are data evaluated by one
  deterministic function in-process, where the decisions are made.
- **Structural reading of a revision** (`services/intent/planning.ts`) from its own fields. A session-authored revision
  is ASSISTANT; the final plan records `producer`. Finalization refuses a critical structural defect.
- **Readiness** has no threshold; benchmark results are evidence. The suite keeps its critical-failure guard.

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
