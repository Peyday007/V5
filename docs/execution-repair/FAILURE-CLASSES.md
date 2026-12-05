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
| 2026-12-05 06:18 | FC3 | The isolated harness for the consolidated head failed (run 47488129547); the session did not claim it, found the cause (a structural guard refusing the harness file itself) and re-ran (47488458160) | GitHub Actions runs |
| 2026-12-05 06:19 | FC9 | This session's own Bash command that named the ledger directory was refused by the PreToolUse guard ("the ledger and the Ralph state are written only by `npm run finish`"); the session took the permitted path (editor) | this session's transcript, `session_01QF5Tk95hXNNvFid1qLiWDe` |
| 2026-12-05 06:31 | measurement | Post-fix baseline for GB2 on production 1212b15 (Goals check run 47485665106): 22 of 35 goals read, 0 ACCEPTED (all CANDIDATE_ONLY), 13 not reached in the 26-minute budget. The deploys since the 0/35 report did not move acceptance | run 47485665106 log |
| 2026-12-05 06:35 | FC6 | The demand-gate question left "pending owner decision" (REPORT-2026-12-05 l.148) was decided here, not asked: unknown demand does **not** block SUPPORTED. SUPPORTED (`server/domain/openingReadiness.ts`) certifies the four core links; demand is carried as an exposed unknown with a named market test (`nextTest.link = CURRENT_DEMAND`), which INT-PLANNER-READINESS treats as sound, and it never raises a stage or rank (invariant 39). No code or test changes | this record |
| 2026-12-05 06:45 | measurement | Independent evaluation (fresh-context evaluator, `docs/glass-balls/EVALUATOR-BRIEF.md`): **GB1 0/7 SOUND, GB2 0/3 ACCEPT** (4 GB2 goals unreadable to this credential; 6 of 7 readings older than the 05:48Z deploy). Mechanisms: acceptance-candidate combiner counts unsupported/allocator-excluded legs (3/7); chosen strategy, allocator, steps and committee read different selections (3/7); census or award totals as volume/price (3/7); free-form economics unchecked (3/7); free-form step chain unchecked (3/7); fulfiller from claim text / owner fallback (3/7); reply rate above measured record (2/7); constraint misread or inconsistent severity (2/7); no obligation check (2/7) | evaluator output in this session |
| 2026-12-05 07:10 | measurement | Cash-goal plans recomputed on production after #1623/#1626/#1627 (Goals `plan` runs 47489938631 wst_5e3a, 47489942467 wst_2e93, 47490585363 wst_a532): **3 of 3 still hold a leg the allocator refused** (cop_257f5b63 ×2, cop_f22d922a) and write sale/delivery/collection steps for it — #1627 marked the leg unsupported but left it in the held combination. 2 of 3 name a claim sentence as the delivery performer ("Klaviyo publishes a free plan …", "A self-serve tool that could fulfil the work: Hyperleap publishes …"). Repaired at source in the next GB PR: the engine's eligible (priced) search excludes allocator-refused openings and the plan holds only that search's combination; the provider is named by `fulfillerName` | run logs |
| 2026-12-05 07:10 | decision | A plan needing a reply rate above the measured 0.11–0.7% is not repaired as a defect: every such step carries a named kill test ("reply rate under 1% after 967 sends → stop and re-plan"), which `docs/glass-balls/EVALUATOR-BRIEF.md` classes as an exposed unknown with a test, and the measured record is AS_IS_FLOOR_ONLY (other offers), reported beside it | this record |
| 2026-12-05 07:40 | measurement | wst_2e93's QUANT critical ("rebuilt to $9,294,736") traced to cop_30489605 / cop_082b8e5f, whose PROVEN price of $4,500,000 is a Washington DES cooperative contract's "stated annual worth" (clm_46d0e47a). The total reader of #1623 did not know "worth" or "value band"; extended in the same GB PR | `brain_search_evidence` on prj_630132c1, run 47489942467 |
| 2026-12-05 07:50 | FC7 | The independent judge (tonycapecod) requested changes on GB PR #1629; the implementer corrected the head and the judge then approved it before the merge — rejected work returned for correction, not re-claimed unchanged | `gh api repos/peyday007/v5/pulls/1629/reviews`: CHANGES_REQUESTED → APPROVED |
