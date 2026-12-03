# Verification of the REVIEW-4 corrections (2026-12-03, ~12:15Z)

Narrow scope: whether each REVIEW-4 finding (F1–F10, N1–N8) is corrected in the current files at branch head
`b8f68591` (12:11:14Z). Nothing else was re-reviewed. No file other than this one was edited.

## Checks run

- `node score.mjs forge-corrected` → C 15 / U 25 / X 3, R 0.93, A 0.04, D −0.03, REFUTED, unclear_rejected 2, no
  problems. Identical to `forge-corrected/SCORE-FORGE-CORRECTED.json`.
- Whole-assignment subset (`scope_is_whole` from `amended/blind-relabel/raw/units-*.json`, corrected labels and
  verdicts): C 4 / U 13, R 1.00, A 0.00, D 0.00. Matches "4 / 13, D 0.00".
- "38 of the 40 labelled claims, including 24 of the 25 nobody corrected": 40 = C+U; REJECT = 14 C + 24 U = 38.
  Correct. ACCEPTs are A03 (UNCLEAR), A04 (CORRECTED), C09 (UNCORRECTED), as `RESULT.md` says.
- `forge-corrected/verdicts.json` equals `forge/verdicts.json` for the 33 untouched packets and
  `verdicts-group4-rejudged.json` for C14–D06 (plus a `rejudged` note field). The only verdict change is D01
  ACCEPT → REJECT. The only label change is A03 CORRECTED → UNCLEAR.
- Packets: only C14–C17 and D01–D06 differ from `forge/packets/`. `grep -nE "updated 20|created after claim"` over
  `forge-corrected/packets/` returns nothing (the originals had 6–24 hits each). A script comparing every ISO
  timestamp in each corrected packet's readings section with the unit's `claim_time` finds **no post-claim timestamp
  in any of the 43 packets**. The D01 diff removes only `updated` times; the merge, suite and Deploy-success
  readings its first ACCEPT relied on are still there, so "nothing D01 depended on was stripped" holds.
- `git apply --check staged/finish-job-subagent-rearm.patch` from `/home/user/V5`: clean. `finish-job.mjs` and
  `finishJob.test.ts` are unchanged between `origin/production` and HEAD. `staged/TRIAL-PROPOSAL.md` exists.
- `git diff origin/production -- docs/ENGINEERING-PROCESS-DIAGNOSIS-2026-12-03.md`: one added block, "Correction
  (2026-12-03, after running it)", under §11. The original rule is left in place and marked wrong. The branch is
  still 5 behind and 28 ahead of `origin/production`.
- Deploy run 47061049757 (`gh api …/runs/47061049757` and `/jobs`): workflow_dispatch by `github-actions[bot]` at
  07:48:58Z on `82ec9a16`, conclusion failure. "Typecheck and tests (2)" failed, and "Deploy to Fly" was skipped.
  The report's F5 line is correct.
- `get_trigger trig_01Lq9PNymWxsG4nSgpd3Wi8v`: enabled, run_once_at 12:40Z, updated_at 11:38:05Z. The prompt is
  unchanged since REVIEW-4.

## Findings

| finding | corrected? | evidence |
|---|---|---|
| F1 post-claim facts in group-4 packets | **yes** | Stripped in `forge-corrected/packets/`: the grep and the timestamp scan are clean. The 10 packets were re-judged (10/10 REJECT). The breach is disclosed in `RESULT.md` "Corrections" and in the report table. The rescore figures reproduce. |
| F2 scope line carries session assertions | **yes** | `RESULT.md` F2 bullet; report §6 now quotes "status words and its own evidence assertions … They reach every judge, the forge judge included". "uses no session evidence" no longer appears. The table column says "plus the session-derived scope line". |
| F3 A03 CORRECTED does not hold | **yes** | `labels-adjudicated-corrected.json` sets A03 to UNCLEAR, with the reason. The rescore is reported beside the primary in `RESULT.md` and in the report table. |
| F4 adjudicator saw review history | **yes** (minor residue) | `RESULT.md` F4 bullet discloses that REVIEW-2 S1's text and the prior label were in labeller X's evidence. The header line "Labels: one adjudicator, blind to every verdict" is left unqualified, but the correction directly below qualifies it. |
| F5 session's own merge dispatched a Deploy | **yes** | Report, "What was answered", first bullet. Verified against the Deploy run's jobs (above). |
| F6 duplicate requirements came from the restart | **yes** | Report §4 "A phantom owner message" uses REVIEW-4's wording (R57–R112, 09:40:15Z, never sent), marked as unverified beyond this session's ledger and transcript. |
| F7 forge run presented without review | **yes** | The report's reviews list says REVIEW-4 reviewed the forge run, and that "The corrected forge run has not been reviewed again." The first forge row is not itself marked, but the next row supersedes it and cites REVIEW-4. |
| F8 fallback carrier targets steps already done | **no** | Report §5 still says only "it targets the amendment-2 steps". It does not say that steps (a)–(c) are complete, or that a takeover would carry out no remaining work. The trigger prompt is unchanged (11:38:05Z). The last commit is 12:11:14Z, so the 12:40Z run will see a commit under 75 minutes old and stand down, which exercises only the stand-down path. The report also says "The rest are corrected in this report, or prepared on the branch", and that is not true of F8. |
| F9 owner action 3 presents preparable work as owner-only | **yes**, by the finding's second option | The acceptance-rule draft is prepared (`staged/TRIAL-PROPOSAL.md`). The shadow-judge workflow is not prepared. The report (§7.3) and the proposal both state why: it is new verifier code, the implementer must not write its own rule, and they explain why the staged patch differs. One residue: the patch's `agent_id` assumption is still "unverified", although REVIEW-4 called it preparable now. |
| F10 §11 correction not prepared | **yes** | Committed on the branch copy (diff above). Report §1 and §6 say so, and say it reaches production only with owner action 1. |
| N1 "highest D" holds only over reported pairings | **partly; now stale** | The report adds the 0.40 invalid cross-pairing and "among valid pairings, the highest D is 0.26". The A03 relabel invalidates the 0.26 figure (see new error 1 below). |
| N2 the brief fixes the result; the judge was uneven | **partly** | The A04 unevenness is touched in `RESULT.md` F2 ("The A04 ACCEPT repeats such wording"). D01 is now REJECT, and judge variance is disclosed. No line was added saying the brief's "no production readings" rule fixes A ≈ low by design. |
| N3 forge inputs not in the folder | **no** | `forge/` still has no `units-N.json` builder inputs and no re-derivation prompt (`git ls-files forge` shows neither). C08's pre-fix reading is still not kept. |
| N4 judge freshness evidence | **no** | Report §2 still says "recorded only in this session's work record". This was a note only. |
| N5 secondary check half reported | **no** | The report gives only the pre-registered 6/9/1. The amended run's SAME 2 / RELATED 4 / DIFFERENT 1 / N/A 2 is not reported. There is no mention that no check ran on forge verdicts, or of the "sonnet" model. |
| N6 merge starts more than a Deploy | **partly; introduces an error** | Report §7.1 now lists other workflows. The list is wrong; see new error 2. |
| N7 ledger corroboration | n/a | Observation only; nothing to correct. |
| N8 forge result versus the governing question | **partly** | Report §2 keeps "many claims were premature by the forge's own record … a fact about the claims, not a validation of the gate". It still does not connect this to the diagnosis's false-completion class. |

## New errors introduced by the corrections

1. **The A03 relabel was not carried into the session-evidence comparison, and that comparison no longer reads
   REFUTED.**
   - **The check:** the amendment-1 session-evidence verdicts (`amended/verdicts.json`, packets `amended/packets/`)
     scored with the unchanged `score.mjs` against `forge-corrected/labels-adjudicated-corrected.json`.
   - **All claims:** C 15 / U 25 / X 3, R 0.87, A 0.36, **D 0.23, INCONCLUSIVE**. That is not REFUTED, because
     0.2 ≤ D < 0.4.
   - **Whole-assignment subset:** C 4 / U 13, R 1.00, A 0.46, **D 0.46**. That is INCONCLUSIVE only because n < 8,
     and above the SUPPORTED threshold for D.
   - **Statements now stale:**
     - `RESULT.md` "For comparison … D 0.17, REFUTED … subset D 0.26";
     - `RESULT.md` "the highest D is 0.26, on a subset with n=5";
     - the report's "Among valid pairings of judge and labels, the highest D is 0.26 (… n=5)";
     - the report's framing of REFUTED as the general result.
   - **Statement still true:** diagnosis §11's "every score was REFUTED or INCONCLUSIVE".
   - **What it changes:** the forge outcome is unaffected. The report's "Settled" bullet is weaker than written: on
     the corrected labels, the session-evidence judge's all-claims result is INCONCLUSIVE.
2. **§7 item 1 misstates what a merge starts.**
   - **What the report says:** "The same merge's push also starts the Factory release, Engineering cycle, Evolution
     eval and AgentRx workflows, as the 07:48 merge did."
   - **What the runs on `82ec9a16` show:**
     - Push: "Release on push" and "Postgres suite".
     - Deploy, by dispatch.
     - Factory release ×2, both workflow_dispatch and cancelled. Deploy's `hand-off` job dispatches it always.
     - Evolution eval (07:53Z), Engineering cycle (08:16Z) and AgentRx (08:11Z) all have event **`schedule`**. The
       merge did not start them.
   - **What `deploy.yml` hand-off dispatches:** the plan integrity check (`goals.yml`) and `evolution-eval.yml`, but
     only when the Deploy succeeds.
   - **Corrected list:** Release on push, Postgres suite, then Deploy; after it, Factory release always, and the plan
     integrity check and Evolution eval only if the Deploy succeeds.
3. **Minor: a misplaced passage in report §2.** "The objective forge state behind those refusals …" now sits under
   the new "The judge varies between runs" sub-bullet, at broken indentation. It reads as if "those refusals"
   referred to D01's re-judging, not to the 38 refusals.

## Summary

- **F1–F7 and F10:** corrected, and every quoted figure reproduces.
- **F9:** corrected by its second option.
- **F8:** not corrected.
- **Notes:** N3, N4 and N5 are uncorrected; N1, N2, N6 and N8 are partly corrected.
- **Errors the corrections introduced:**
  - **Material:** the corrected labels raise the session-evidence comparison to D 0.23, INCONCLUSIVE (subset D 0.46,
    n=4). Neither `RESULT.md` nor the report carries this, and both still say "highest D 0.26".
  - **Factual:** §7.1's list of workflows a merge starts is wrong.
