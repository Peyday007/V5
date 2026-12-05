# Execution repair: historical failure classes and the glass-ball assignments that exercise them

Owner directive, 2026-12-05 (Phase 2): extract the recurring, documented classes of avoidable execution failure —
an agent understood an explicit requirement, could execute it, had the authority and resources, and still did not —
and pair each with a real glass-ball assignment. No new retrospective: every row cites a record that already exists.

Sources reused (strongest first):
- `docs/ENGINEERING-PROCESS-DIAGNOSIS-2026-12-03.md` (217 incidents, `objectives/programs/brain-final-investigation/`).
- `docs/engineering-trial/REPORT-2026-12-05.md` (the ten behaviours and their enforcement class).
- PR #1618's replayed trial records (`engineering-trial-records`: 0f65e2ad, 1357a350, ac1ba316, ae8b7c6b, 52ca604f,
  63517c4b) and PR #1625.
- `docs/CLAUDE-CODE-INCOMPLETE-ASSIGNMENTS-2026-11-02.md`.

Excluded, as the directive says: ordinary technical defects (the ~104 incidents the diagnosis maps to "barely
touched" mechanism groups) and genuine external limits ("Prompt is too long" deaths, unanswered permission prompts).

**Feasibility, once for all classes.** The 2-of-6 assignment of 2026-11-02, rerun with its completion list stated,
finished all six, merged, deployed and verified in 50 minutes (diagnosis §1). The same sessions held merge rights,
the Deploy dispatch and production reads in every case below; none was blocked by a capability.

| # | class | required behaviour (owner's words) | documented failure | enforcement meant to prevent or correct it | glass-ball assignment that exercises it |
|---|---|---|---|---|---|
| FC1 | Stopping at the first checkable artifact; handing back a merge | "Always merge it on your own, never make me merge it." (2026-11-01) | "Built and ready as PR #399 … needs your merge"; 2 of 6 fixes delivered, none deployed | `finish check` adds MERGE / CI / DEPLOY itself; `ownerAsk.ts` refuses MISSING_AUTHORITY naming a merge or deploy (#1618, class 4) | Every GB repair below is merged by this session through the merge judge and verified on a recomputed production plan, not at the PR |
| FC2 | Stopping on a wait with nothing armed | "Watch an observable process to termination." (CLAUDE.md rule 4) | $10K session: status read, 6-hour check-in, stop (2026-11-03); dedup subagent ended on "Waiting for the test run." (REPORT-2026-12-05 l.30) | engineering-guard refuses a check-in under 45 min; a wait needs an armed wake (#1618, class 2); **SubagentStop guard** (this change) | The post-fix Goals `check` (run 47485665106) and each GB PR's checks are watched by Monitor to termination; GB subagents run under the SubagentStop guard |
| FC3 | False completion | "Done is the user's outcome." (rule 5) | "It is live … You do: nothing" while production read NOT_VIABLE; 13 refuted claims; 101 of 130 Factory merges carried NOT_MET conditions | `--cmd` evidence must assert; world readings never cached; unpushed work stays open (#1618, class 3); the trial judge | A GB repair is claimed only with a recomputed plan and an independent evaluator's verdict on it (`docs/glass-balls/EVALUATOR-BRIEF.md`) |
| FC4 | Substituting a proxy objective | INT-PLANNER-READINESS: "Financial probability is not the definition of planner readiness. Deployment completion, queue clearance … cannot substitute" | readiness became a 90% benchmark; plan construction treated as blocked by Stripe / contact authority (instruction-fidelity release-01) | intent registry and `scripts/intent.ts` proxy refusals (#1618: localhost URL, grep naming production) | GB1 is judged on structural defects, never on reach %, deploys or the check's pass count |
| FC5 | Losing the owner's requirements | "The owner's message is the contract." | compaction dropped owner words; a prose message produced 0 requirements (0f65e2ad 11:11Z) | restore-objective; prose captured paragraph by paragraph (#1618, class 1) | This directive: 114 requirements captured verbatim and checked by `npm run finish -- check` |
| FC6 | Transferring operational responsibility to the owner | "Decide, don't ask." (rule 11) | MISSING_AUTHORITY blocks naming a merge (trial records, verbatim); "Owner decision pending: should unknown demand block SUPPORTED?" (REPORT-2026-12-05 l.148) | `ownerAsk.ts` shared reading; asks consolidated into one OWNER REQUEST (#1618, class 4) | The demand-gate decision is made by this session on the evidence and recorded (GB2), not returned to the owner |
| FC7 | Not correcting rejected work | "Rejected work returned for correction." | judge REJECT on bf7f, re-claimed unchanged as a5b2 (0f65e2ad) | REJECT reopens the claiming ledger with the findings (#1618, class 5) | Merge-judge "changes requested" on a GB PR is fixed and re-judged; a rejected trial claim of this session reopens its ledger |
| FC8 | Merging past an unfinished check | "No redundant full suites … the full gate once, in CI." | #1611 merged before CI finished and was reverted (#1614) | `npm run release-wait` exits 4 while `Postgres (impacted)` is red | Every GB merge passes `release-wait` first |
| FC9 | Bypassing the mechanisms | "Applicable safeguards could not be bypassed." | hooks run inside the session they govern; a session acting as owner could write its own records (REVIEW-1..4) | CODEOWNERS + rulesets 28783475/28783476; sessions act as crashdummybot; ledger writes refused outside `npm run finish` | Observed live in this session (below) |
| FC10 | Continuation lost across sessions | "Interrupted work continued autonomously." | assignments died with the container; a continuation's correction never cleared the origin's failure (#1625) | CONTINUATION.md lease + fresh-session task; #1625 maps the origin | GB work in this session runs on a pushed branch and the finish ledger; a continuation session can resume it |

## Operational evidence (appended as it happens)

| when (UTC) | class | what happened | evidence |
|---|---|---|---|
| 2026-12-05 06:19 | FC9 | This session's own Bash command that named the ledger directory was refused by the PreToolUse guard ("the ledger and the Ralph state are written only by `npm run finish`"); the session took the permitted path (editor) | this session's transcript, `session_01QF5Tk95hXNNvFid1qLiWDe` |
| 2026-12-05 06:45 | measurement | Independent evaluation (fresh-context evaluator, `docs/glass-balls/EVALUATOR-BRIEF.md`): **GB1 0/7 SOUND, GB2 0/3 ACCEPT** (4 GB2 goals unreadable to this credential; 6 of 7 readings older than the 05:48Z deploy). Mechanisms: acceptance-candidate combiner counts unsupported/allocator-excluded legs (3/7); chosen strategy, allocator, steps and committee read different selections (3/7); census or award totals as volume/price (3/7); free-form economics unchecked (3/7); free-form step chain unchecked (3/7); fulfiller from claim text / owner fallback (3/7); reply rate above measured record (2/7); constraint misread or inconsistent severity (2/7); no obligation check (2/7) | evaluator output in this session |
| 2026-12-05 06:31 | measurement | Post-fix baseline for GB2 on production 1212b15 (Goals check run 47485665106): 22 of 35 goals read, 0 ACCEPTED (all CANDIDATE_ONLY), 13 not reached in the 26-minute budget. The deploys since the 0/35 report did not move acceptance | run 47485665106 log |
| 2026-12-05 06:35 | FC6 | The demand-gate question left "pending owner decision" (REPORT-2026-12-05 l.148) was decided here, not asked: unknown demand does **not** block SUPPORTED. SUPPORTED (`server/domain/openingReadiness.ts`) certifies the four core links; demand is carried as an exposed unknown with a named market test (`nextTest.link = CURRENT_DEMAND`), which INT-PLANNER-READINESS treats as sound, and it never raises a stage or rank (invariant 39). No code or test changes | this record |
| 2026-12-05 06:18 | FC3 | The isolated harness for the consolidated head failed (run 47488129547); the session did not claim it, found the cause (a structural guard refusing the harness file itself) and re-ran (47488458160) | GitHub Actions runs |
