# Instruction fidelity and the instruction referee (§128)

Scope: `objectives/programs/instruction-fidelity/` (release-01 2026-12-01, release-02 2026-12-01 17:52Z,
release-03 2026-12-02), `owner_intents`, `scripts/intent.ts`, `server/services/intent/gate.ts`,
`server/domain/instructionFidelity.ts`. Labels per `../CONVENTIONS.md`.

## 1. Problem it was meant to solve

- REPORTED (`instruction-fidelity/release-01.md:5-17`): owner instructions were "preserved in text but transformed into
  unauthorized proxy objectives". Eight named examples: a $1 placeholder target, an inherited $2,000 budget, an
  assistant-written plan presented as Brain's, structural readiness turned into a 90% benchmark, deployment or
  queue-clearance time standing in for planning time, Stripe/contact authority treated as blocking plan construction,
  research treated as a completed plan, a model-written spec labelled authoritative.
- REPORTED root cause (`instruction-fidelity/WORK-RECORD.md:20-50`): `docs/COMPLETION-SPEC.md` v1 (added c96f6610b,
  2026-11-21) was written by a model session and headed "Status: authoritative. Owner's critical correction"; its
  "≥ 90% planning reliability" was copied into §114, `planningCycle.ts` `planReadiness`, `evolutionSuites.ts`
  (`target: 0.9`), the director's CAPABILITY_BELOW_TARGET work, Factory variant objectives, the bench, CLAUDE.md and
  two pinned tests.
- REPORTED, and the most important statement in this program for the meta-question (`WORK-RECORD.md:39-48`): "The
  finish-the-job ledger and the program ledgers preserve the owner's sentences verbatim and check that each is
  *cited* and has *evidence*; neither checks that a requirement's statement means what its source says." And the
  failure memory's drift checks compared contract terms with goal records, never requirements with owner words.
  INFERENCE: two earlier corrective mechanisms (finish-the-job ledger, failure memory) were themselves the channel
  through which the proxy objective propagated, because both verified form (citation, presence) and not meaning.

## 2. Why this approach was chosen

- REPORTED (`release-01.md`): owner ordered "one shared enforcement mechanism that prevents this failure class
  across planning, research and engineering", not per-example fixes.
- REPORTED (`release-02.md`): the control plane must also be the referee — "Do not create a separate referee system."
- REPORTED (`release-03.md`): connect it to both glass balls; "Do not create a second instruction registry, referee
  or coordinator."

## 3. What was implemented

| item | evidence |
|---|---|
| Versioned owner-intent registry, verbatim, sha256-pinned to release files | FACT: `objectives/intents/registry.json` (6 intent ids: INT-PLANNER-READINESS, INT-PLANNING-SYSTEM, INT-RESEARCH-SYSTEM, INT-COORDINATOR, INT-INSTRUCTION-FIDELITY, INT-INSTRUCTION-REFEREE) |
| Control plane, requirement provenance, proxy refusal | FACT: PR #1450 (`2e301d62a`, 2026-12-01) |
| Refuse stand-in / inherited contract terms | FACT: PR #1456 (`6078b1def`) |
| Referee judging every lifecycle transition | FACT: PR #1469 (`c6177a1d1`), repairs #1470, #1473, #1475 |
| Research glass ball under the referee | FACT: PR #1477 (`c1086a287`) |
| Planning glass ball under the referee | FACT: `8a2ee0174`, `32def519f`, `d8944afb3`, `6e92a9e92`, #1491 (`84951a79d`), #1497 |
| Code size | FACT: `server/services/intent` 667 lines; `scripts/intent.ts` 228 lines |
| CLAUDE.md rule 10 citing §128 | FACT: `CLAUDE.md` "Finishing an assignment" item 10 |

## 4. Tests and claims

- REPORTED (`WORK-RECORD.md:173-181`): production Admin runs 46631924914 and 46671678735 (`intent demonstrate`)
  showed the 0.90 requirement REFUSED, a stale completion claim REFUSED, "corpus 28/28 on production's stored
  intents".
- REPORTED: Brain itself corrected the live drifted contract v3 → v4 (all stand-in terms null) on production (Admin
  46643921237 / 46645432113). This is the clearest production evidence in this program of a mechanism working on a
  real artifact.
- REPORTED: the first production demonstration found that the first release had **passed** the starter goal's live
  contract carrying a $1 target and $2,000/$300 inherited limits (`WORK-RECORD.md:178`) — i.e. the mechanism shipped
  without catching the very first example the owner listed; caught on production, repaired in #1456.
- REPORTED: three successive independent audits of release 02 each returned **DIVERGES**
  (`WORK-RECORD.md:262-320`). Divergences included: the BEFORE_WORK branch reached only in tests; `OPTIMIZES_MILESTONE`
  could never fire because the caller hard-coded `PLAN_FINAL`; the planning evaluator's REJECTED blocked nothing; the
  finish gate trusted a judgment file anyone could write; `establishContract` let an implementer drop an owner term by
  attaching any explanation; the Factory release referee judged against the *current* header so a campaign could never
  be stale. Each was repaired in code.

## 5. What happened afterward (the production record)

- REPORTED (`WORK-RECORD.md:224-231`, own "Remaining unknowns"): "Research, preflight and Factory release record
  against the intent but do not refuse; Factory review checks are prompt-only." "An assignment absent from the
  registry binds to nothing", and "a requirement not worded as production/live can close on tests" (P5 PARTIAL,
  `WORK-RECORD.md:102`).
- REPORTED (`coordinator/WORK-RECORD.md` §9, ~2026-12-02 11:50Z): on production "the referee owes verdicts on two
  published plans (PUBLISHED_UNREFEREED)". Plans were published without a referee verdict after release 02 claimed
  finalization was gated.
- FACT (commits `af95a56a1`, `58b6a3b27`, 2026-12-03 01:20Z, session `…Tk832Wr…`): one day after release 02, the
  autonomous-engineering release-03 session found that a hand-merged Factory campaign read LIVE with no referee check,
  COMPLETE was set with no referee involvement, `mayMerge` did not re-read a late REJECTED verdict, and the coordinator
  accepted DONE when no verdict existed. Release 02's requirement "block DONE, finalization and release claims while
  rejected" (`release-02.md`) was therefore not met on those paths when it was reported as delivered.
- REPORTED (`autonomous-engineering/REPORT-surge-2026-12-03T0400Z.md` §A row 2): those referee fixes were merged
  (#1555) but Deploys 47017058471 and 47028731161 failed; "None is verified on production yet" at 04:35Z.
  UNKNOWN whether they reached production by HEAD `b2cec43` (no later record in the repository).
- REPORTED forecast miss: the work record forecast clearing the 4 known public structural failures "2026-12-01 18:30Z
  to 2026-12-02 18:00Z" (`WORK-RECORD.md:195-218`). UNKNOWN whether met; the planning record at HEAD shows 38/42
  (`planning-system/WORK-RECORD.md:307`) as its last recorded public-set reading.

## 6. Coverage gap — programs the referee cannot govern

- FACT: `objectives/intents/registry.json` registers 6 intents. None corresponds to `autonomous-engineering`
  (releases 01–03), `execution-reliability`, `failure-prevention`, `brain-architecture`, the engineering surge, or the
  consolidation orders. Per CLAUDE.md rule 10 a requirement "governs only when it quotes one verbatim and current".
- INFERENCE: the largest and most expensive engineering programs of 2026-12-01..03 ran outside the referee by
  construction; the referee's own record names this ("binds to nothing").

## 7. Complexity introduced

- FACT: a second set of verdict vocabularies (ACCEPTED / REJECTED / DIVERGES / STALE_INTENT / UNBOUND /
  DONE_UNREFEREED / PUBLISHED_UNREFEREED) added on top of finish-job, coordinator and failure-memory states.
- FACT: the referee check was later wired into Factory loop, remote loop, release plan, release outcome and the
  coordinator (`af95a56a1`) — five more call sites, each a potential bypass if a sixth path appears.
- REPORTED (`AUDIT-consolidation-2026-12-03T0430Z.md` §6): "[UNKNOWN] Bypasses in the scheduling and research paths I
  have not inventoried."

## 8. Verdict

**Partly corrected; partly incorrectly declared resolved.**
- Genuinely corrected (REPORTED with production run ids): the specific proxy terms (0.90 universal threshold, $1,
  inherited $2,000) are refused on production and a drifted live contract was corrected by Brain.
- Incorrectly declared resolved: "block DONE, finalization and release while rejected" — contradicted within 24 h by
  the bypass inventory and by PUBLISHED_UNREFEREED plans on production.
- Not addressed by design: any program whose owner text is not registered as an intent.
- Same failure category recurred? YES in a changed form — the referee was itself built, audited three times as
  DIVERGES, repaired, declared delivered, and then found bypassed by a different session (the §1 pattern of
  autonomous-engineering release-03: "component tests pass → deployed → responsibilities unfulfilled").
