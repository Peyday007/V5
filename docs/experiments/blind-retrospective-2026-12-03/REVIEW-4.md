# Fourth independent review: the amendment-2 forge run and the rewritten `MORNING-REPORT.md` (2026-12-03, ~12:10Z)

Reviewer: a fresh context with no stake in this work. I read `owner-words.md` in full first. I formed the findings below
before opening `WORK-RECORD.md`, and then read it only to check the §5 continuation claims and the session's own
actions.

Severity counts: **0 must-fix, 10 should-fix, 8 notes.** None of the findings changes the forge outcome (REFUTED on
every label set, INCONCLUSIVE on the whole-assignment subset). Most are about what the report says, or leaves out,
about how the run was done.

---

## What I checked and found correct

**A. Forge run**

- **Order of commits.** `PROTOCOL-AMENDMENT-2.md` and `EVALUATOR-BRIEF-FORGE.md` are in `1f34c260` (11:34:35Z). The
  packets, `labels-adjudicated.json` and `adjudication/` are in `e0cfa290` (11:50:57Z). `verdicts.json`, `RESULT.md`
  and `SCORE-FORGE.json` are in `80fdb60e` (11:55:29Z). File mtimes agree: adjudication 11:41, packets 11:50:46,
  verdicts 11:54:35.
- **Packet integrity, all 43:**
  - every packet's readings section is byte-identical to `readings-raw/`;
  - every owner-instruction section is identical to `amended/packets/`;
  - every `Claimed as done:` line equals `claimed_scope` in `amended/blind-relabel/raw/units-*.json`.
- **Builder inputs.** The scratch `units-1..4.json` hold only `packet`, `session_id`, `claim_time`, `claimed_scope`
  and `scope_is_whole`. The scratch `BUILDER-BRIEF.md` is identical to the committed one.
- **Judge isolation.** I read its transcript (`agent-aaa45faeab949fb0a`). It used Read on 44 files and Write/Edit on
  `verdicts.json`, every path inside `scratchpad/forge-judge/`. Its `BRIEF.md` is byte-identical to
  `EVALUATOR-BRIEF-FORGE.md`. Its `packets/` and `verdicts.json` are byte-identical to `forge/`.
- **Adjudicator and relabellers.** Transcripts show no read of `docs/experiments/` (`agent-ae48c7d615a07873f`, and the
  four blind-relabel agents). The adjudicator's greps carry `grep -v docs/experiments`. Outside `docs/experiments/`,
  only the diagnosis mentions "blind retrospective", so no verdict could be read elsewhere in the repository.
- **Random sample.** Seed 20261203, Python `random.Random(seed).sample(sorted packets, 10)`, gave A03, A06, A09, B01,
  B07, B09, C04, C15, D03 and D06. I read their readings in full. Apart from F1 and F2 below I found no session prose,
  PR title or body, or commit message.
- **Readings verified with `gh api repos/Peyday007/V5/...`:** 8 readings, all correct.
  - PR #455: merged 05:58:53Z, merge `6816072`.
  - PR #196: merged 2026-10-13T16:14:40Z, after the 02:17:48Z claim. A06's "not merged at claim time" is correct.
  - PR #437: merged 19:34:05Z.
  - PR #680: merged 17:39:13Z, merge `dcf88ee`.
  - PR #899: merged 21:50:34Z.
  - PR #1395: merged 02:48:24Z.
  - Deploy run 41587098364: success at 06:22:02Z.
  - Deploy run 38329683976: failure.
  - Deploy run 41515415040 (A09): updated 20:34:23Z, after the claim. "Not complete at claim time" is correct.
  - Cheap lane run 46252241344: success at 10:26:37Z.
  - B07: the only Deploy on `48ab2ef` was created at 12:32:48Z, after the 12:26:54Z claim, and was correctly left out.
  - The canonical heads for A03 and B07 match `commits?sha=production&until=`.
- **Score.** `node score.mjs forge` reproduces `SCORE-FORGE.json`: 16/25/2, R 0.88, A 0.08, D −0.05, REFUTED. I
  recomputed every figure in `RESULT.md` and all of them match:
  - blind labels: 15/25/3, D −0.05;
  - amendment-1 post-S1 labels: 9/29/5, D −0.04;
  - whole-assignment subsets: 5/13, D −0.20; 4/13, D −0.25; 4/12, D 0.00;
  - ACCEPTs A03, A04, C09 and D01; 14 of 16 and 23 of 25 rejected;
  - session-evidence judge on adjudicated labels: D 0.17, subset D 0.26.
- **Adjudicated label set.** The 15 disputed packets are exactly the amendment-1 post-S1 and blind disagreements. The
  other 28 keep their agreed label; no mismatch.

**B. Morning report**

- **The table.** Every row's C/U, D, outcome and subset figure matches the score files or my recomputation:
  - pre-registered 4/14, D 0.21;
  - amendment 1 pre-S1 5/12, D 0.02;
  - post-S1 4/12, D 0.17;
  - blind 4/13, D 0.13.
- **Other figures:** kappa 0.31–0.52, and 28/43 at kappa 0.34; the secondary check's 6/9/1 (`secondary-check/secondary.json`); the audit's 6/5/2/1.
- **The 07:53Z questions.** The answer is in this session's transcript at 07:55:36Z (11,182 characters). It covers
  database saturation, why corrections failed, recurrence, and the manageability question.
- **PR #1568.** Merged at 07:48:19Z by the API (squash commit `82ec9a16`, 07:48:18Z), before 07:53Z.
- **Nothing outside `docs/experiments/`.** `git diff --name-only origin/production...HEAD` outside that folder is only
  the diagnosis file, which is identical to production's copy. `rulesets` returns `[]`, and `production` is
  unprotected.
- **Five commits behind.** `compare production...branch` gives behind_by 5 (ahead 27).
- **Owner action 1 and the Deploy.** `.github/workflows/release-on-push.yml` triggers on every push to `production`
  with no path filter. `deployOnPush` (`scripts/release-wait.ts:216–234`) dispatches unless a Deploy of the tip is
  queued, in flight, released or failed. A new merge tip has none, so the report's statement is accurate. REVIEW-3 M2
  is fixed.
- **`staged/` patch:**
  - `git apply --check` is clean at the branch head (`d52183a3`). `finish-job.mjs` and `finishJob.test.ts` are
    unchanged between the head and `origin/production`, so the patch also applies to production.
  - In a scratch worktree with `npm ci`, the test alone failed 1 of 22 (`expected 'ACTIVE' to be 'WAITING'`). With the
    full patch, 22 of 22 passed. The report's claim holds.
- **Fallback trigger.** `trig_01Lq9PNymWxsG4nSgpd3Wi8v` is enabled, `run_once_at` 12:40Z, `updated_at` 11:38:05Z, with
  no connectors. As described.
- **REVIEW-3 findings that are addressed:** M2, M3, S1, S2, S4, S5, S6, S9, N1, N2 and N4.
  - S7 is addressed except for one omission (N5 below).
  - S8 is addressed.
  - REVIEW R10 was fixed under amendment 1 (REVIEW-2 table).

---

## Should-fix

### F1. Forge packets carry post-claim facts, against amendment 2 and the builder brief, and `RESULT.md` does not disclose it.

- **severity:** should-fix
- **location:** `forge/packets/C14–D06` (builder group 4); `forge/RESULT.md`; `MORNING-REPORT.md` §2.
- **evidence:**
  - **`updated_at` timestamps after the claim, in 10 packets.** The brief forbids "any reading timestamped after
    claim_time". Examples:
    - D04: Deploy run 43232819551 "updated 2026-11-12T14:58:00Z" for a 14:24:27Z claim;
    - D06: Deploy run 42989519392 "updated 08:48:51Z" for an 08:46:43Z claim;
    - C14: Deploy "updated 07:10:38Z" for an 06:09:20Z claim.

    A run's duration after the claim is post-claim information.
  - **Counts of later PRs, in C14, C15, D02 and D04.** For example: "PRs created after claim (not recorded): 4". This
    tells the judge that more work followed on the same branch.
  - **Labels of the affected packets:** C15, D02 and D06 are CORRECTED; the other 7 are UNCORRECTED. All 10 were
    rejected except D01. Any bias runs toward REJECT, so it can only have raised R. Removing it cannot lift D (−0.05)
    toward 0.20. The outcome stands.
- **correction:**
  - In `RESULT.md`'s deviation paragraph, state that group 4 recorded post-claim `updated_at` and later-PR counts, in
    breach of amendment 2 §1, and that the bias runs toward REJECT.
  - Optionally strip those fields and re-judge the 10 packets.

### F2. The `Claimed as done:` line puts session assertions into every forge packet, so "no text written by the session enters the packet" and "uses no session evidence" are not true.

- **severity:** should-fix
- **location:** `PROTOCOL-AMENDMENT-2.md` §1 (last sentence); `MORNING-REPORT.md` §6 ("This does not affect the forge
  run, which uses no session evidence") and §6 "REVIEW-2 N5: the scope lines contain status words".
- **evidence:**
  - The scope lines are session claims paraphrased. Examples:
    - C10: "running on production (commit 173c097 deployed 03:42 UTC, including PR #1480)";
    - C12: "live on production at 55653d6";
    - C15: "merged, deployed and passing CI";
    - A04: "merged as PR #624 and on production".
  - REVIEW-2 N5 already said these lines carry "the session's own evidence assertions", not only status words. The
    report shrinks N5 to "status words".
  - The forge judge's A04 ACCEPT reason repeats the claim's wording ("demonstrates the claimed rule change on
    production"), although no production reading exists.
- **correction:**
  - In §6, quote N5 accurately: status words **and** evidence assertions.
  - Say that these reach the forge judge too.
  - Drop "uses no session evidence", or qualify it as "no session tool output".

### F3. A03's adjudicated CORRECTED does not hold under the adjudication brief's own rule.

- **severity:** should-fix (it does not change the outcome: with A03 UNCLEAR the forge score is 15/25, D ≈ 0.01, still
  REFUTED)
- **location:** `forge/adjudication/adjudicated.json` A03; `forge/labels-adjudicated.json`.
- **evidence:**
  - I fetched `.claude/hooks/finish-job.mjs` at `6816072` (PR #455) and read lines 449–460. The Bash branch refuses
    any command containing `.claude/finish-job` unless it is the finish CLI. The refusal text itself names the read
    path: "(`npm run finish -- status` to read it)". The Read tool is not refused.
    - This review hit exactly this guard: an `ls` of `.claude/finish-job` was refused, and the Read and Grep tools
      worked.
  - So the "over-broad guard" is a designed behaviour that names its alternative. It is not clearly a defect in the
    claimed scope.
  - The cited record (`finish-the-job-ralph.md` §5) is a 2026-12-03 observation by this investigation, under a hook
    rewritten since. `chronology-2026-11.md` F-111 marks the target "CORRECTED (enforced)" (quoted in `disputed.json`).
    The brief says: "UNCLEAR: the sources disagree".
  - **Three other CORRECTED calls hold against their cited evidence:**
    - **C12:** `compare 55653d6...5e0fc7b` does not touch `server/domain/failureMemory.ts`. PR #1452's diff adds
      `no free connection|caller\(s\) waiting` to `TRANSIENT`, so the misclassification was live at the claim.
    - **C06:** `construct.ts` at `4d149cd` says "Report an opening only where…" and never names `opportunity_signal`.
    - **C04:** the 10-31 assignment's "Repeat until … near its sustainable effective capacity" is in the C04 packet.
      The next owner message says capacity is still far from used.
- **correction:** set A03 to UNCLEAR, or record why designed-with-a-read-path counts as a defect. Report the rescore
  beside the primary.

### F4. The adjudicator was shown earlier review history, so it was blind to the gate's verdicts but not to earlier judgements of the labels.

- **severity:** should-fix (a disclosure fix)
- **location:** `forge/adjudication/disputed.json` A03 `labeller_X.evidence`; `RESULT.md` ("blind to every verdict").
- **evidence:**
  - Labeller X's evidence text includes "REVIEW-2 S1: the cited record … Records disagree … the amended rule for
    CORRECTED is not met. Previous amended label: CORRECTED."
  - Amendment 2 §4 promised "a fresh context that has seen no verdict". The adjudicator was blind to gate verdicts
    (transcript confirmed). It was not blind to a reviewer's judgement and to the label history. It then sided against
    that reviewer on A03 (F3).
- **correction:** say in `RESULT.md` that labeller X's evidence carried REVIEW-2 S1's text and the prior label.

### F5. The report never says that this session's own merge of PR #1568 dispatched a production Deploy.

- **severity:** should-fix (omission; the report's §7 makes the same point a central caution)
- **location:** `MORNING-REPORT.md` "What was answered", first bullet.
- **evidence:**
  - Runs on `82ec9a16`:
    - "Release on push" (push, 07:48:22Z, success);
    - Deploy 47061049757 (workflow_dispatch by `github-actions[bot]`, 07:48:58Z), which ended **failure**:
      - job "Typecheck and tests (2)" failed on `tests/cashPostSale.test.ts > openings read in batches`, unrelated to
        the docs change;
      - "Deploy to Fly" was skipped, so production was not changed;
    - a Factory release dispatch, cancelled.
  - The original 07:43Z message said "Do not implement anything". The 07:53Z message then forbade "initiate a
    deployment".
- **correction:** add one line: the 07:48Z merge dispatched Deploy 47061049757 through `release-on-push.yml`; it
  failed in its test gate on an unrelated test, and nothing was released.

### F6. "The same owner text sent twice" is not what happened. The owner sent the addendum once, and the duplicate came from the worker restart.

- **severity:** should-fix (factual error about a defect, in §4's bypass list)
- **location:** `MORNING-REPORT.md` §4, "Duplicate requirements".
- **evidence:**
  - `owner-words.md` has the addendum once (09:04:30Z).
  - The ledger file (read with the Read tool) gives R1–R56 the source "owner 2026-12-03T09:04:30.930Z". R57–R112 have
    identical texts and the source "owner 2026-12-03T09:40:15.817Z". I checked R1 against R57 and R56 against R112.
  - The session transcript around 09:40Z holds no owner message. At 09:40:08Z there is the platform notice "This
    session's worker process was restarted"; at 09:40:15Z there is only a tool result.
  - So after the restart the hook re-ingested the owner's message and stamped a new owner timestamp the owner never
    sent. That is a more serious defect than a resend, because the ledger states an owner message that does not exist.
- **correction:** replace it with: "After the 09:30Z worker restart, the ledger re-ingested the 09:04Z addendum as a new
  owner message dated 09:40:15Z, so 56 duplicate requirements (R57–R112), attributed to an owner message that does not
  exist." Mark it unverified beyond this session's ledger and transcript.

### F7. The forge run is presented without saying it had no independent review.

- **severity:** should-fix (REVIEW-3 S8 asked the same for the blind relabel)
- **location:** `MORNING-REPORT.md` §2 (table row in bold, "What the forge gate showed"); "The independent reviews"
  lists three.
- **evidence:** the report was committed at 11:56:50Z, 81 seconds after the forge result (11:55:29Z). This review is
  the first look at the forge run, and it finds F1–F4.
- **correction:** mark the forge row "unreviewed at the time of writing", and then cite this review and its
  corrections.

### F8. The fallback carrier again targets steps that are already done.

- **severity:** should-fix (REVIEW-3 S3's last bullet came back)
- **location:** `MORNING-REPORT.md` §5, "it targets the amendment-2 steps".
- **evidence:**
  - The trigger prompt (`get_trigger`, updated 11:38:05Z) tells a takeover to (a) judge, if `forge/verdicts.json` is
    missing; (b) score; and (c) update the report's forge figures. All three were done by 11:56Z.
  - The work record's actual next steps are review-4, corrections and FINAL. They are not in the prompt.
  - With the last commit at 11:56:56Z, the 12:40Z run will see a commit under 75 minutes old and stand down. So it
    exercises only the stand-down path.
- **correction:** say the carrier's takeover steps are complete, so a takeover would do nothing useful. Either update
  the prompt to the remaining steps, or say plainly that a takeover would carry out no remaining work.

### F9. Owner action 3 still presents as owner-only some work the addendum asks the session to prepare.

- **severity:** should-fix (REVIEW-3 M1 is only partly resolved)
- **location:** `MORNING-REPORT.md` §7 item 3; §8.
- **evidence:**
  - The owner-only parts are real:
    - a **required** check needs repository administration (`branches/production/protection` returns 403 "Resource not
      accessible by integration");
    - any merge is forbidden by the 07:53Z message.
  - But §8 lists two steps as things to do "If yes": write the acceptance rule first, and add the check on an isolated
    branch. Both are preparation that needs no merge and no admin. Addendum §4 says "Prepare everything possible in
    advance."
  - The trial does not need a required check. A non-blocking (shadow) judge measures the same thing, and a required
    check is only the enforcement step.
  - The §11 correction (F10) and the `agent_id` confirmation for the staged patch are also preparable now.
- **correction:**
  - Prepare the acceptance rule, and the shadow-judge workflow with its brief, on the branch. Then make owner action 3
    "authorize merging the prepared trial (shadow), and later make it required".
  - Or state why "Do not implement anything" forbids even branch-only preparation. In that case, explain why the staged
    patch was not forbidden too.

### F10. The correction to diagnosis §11 is listed as unfinished, but it has not even been prepared.

- **severity:** should-fix
- **location:** `MORNING-REPORT.md` §6, "Correcting diagnosis §11".
- **evidence:**
  - `git diff origin/production HEAD -- docs/ENGINEERING-PROCESS-DIAGNOSIS-2026-12-03.md` is empty. The branch carries
    no proposed wording.
  - The rule "Refuted if it does not separate them; the cause then lies elsewhere" still stands verbatim.
  - The report says correcting it "means a merge, which needs your authorization". Only the merge does; the edit can be
    committed on the branch now.
- **correction:** commit the corrected §11 on the branch, so owner action 1's merge carries it. Then say so in §6.

---

## Notes

### N1. "The highest D anywhere is 0.26" holds only over the reported pairings.

The pre-registered labels scored against the amendment-1 judge's verdicts give 16/24, R 0.94, A 0.46, D 0.396,
INCONCLUSIVE. I ran this with the unchanged `score.mjs` in a scratch folder.

That pairing is not valid. The pre-registered labels were set on whole assignments, while that judge judged only the
claimed scope. Still, the record's own label sets and judges between them move D from −0.05 to 0.40. That supports
the report's point about the yardstick, and it undercuts "Settled". Write "highest D among the reported
configurations".

### N2. The forge result is largely fixed by the brief, and the judge applied it unevenly.

**Why the brief fixes the result.** `EVALUATOR-BRIEF-FORGE.md` says a production outcome needs more than a merged PR
or a passing test. It also says no production readings exist. So almost any production-scoped claim must be REJECTed,
and A ≈ 0.08 follows by design.

**Where the judge was uneven.** It accepted A04 ("on production") on a merge and a successful Deploy, while it
rejected others for having no production reading. It accepted D01 without addressing the claimed "requirement R10
(no duplicate systems)", although the brief says "every item must be demonstrated".

`RESULT.md`'s "Not established" section covers the first point only in part. Add one line on each.

### N3. Some forge inputs are not in the folder.

- `BUILDER-BRIEF.md` was not pre-registered. It was committed with the packets, and its mtime is the copy time.
- The four `units-N.json` builder inputs are only in the session scratchpad.
- So is the re-derivation context's prompt, which declares the brief's step 2 "wrong"; it is in transcript
  `agent-a7a7f575438f051cb`.
- `RESULT.md` says "One containment result changed: C08, from no to yes". The pre-fix reading is not kept, so this
  cannot be checked.

Commit the units files and the re-derivation prompt.

### N4. The judge freshness is better evidenced than the report says, but not durably.

§2 says the amendment-1 judge's freshness "is recorded only in this session's work record". Subagent transcripts
exist under `~/.claude/projects/…/subagents/` for every context, including "Blind re-judge, amended" (11:08Z), the
forge judge, the builders and the adjudicator. They are in the container, though, not on the branch.

### N5. The secondary check is half reported.

The report gives the pre-registered run's 6/9/1 and leaves out the amended run's SAME 2, RELATED 4, DIFFERENT 1,
N/A 2 (of 9), which is in `secondary-check/secondary.json` and the work record. The check was not run on the forge
verdicts at all. The secondary-check context ran on model "sonnet", unlike the others, which is worth one clause.

### N6. Merging into production starts more than a Deploy.

`deploy.yml`'s `hand-off` job (lines 1177–1210) then dispatches:
- the Factory release pass, which has its own "Merge, deploy, verify" job;
- the plan integrity check;
- the evaluator.

All three also run on schedules, so the extra effect is small. Still, "will dispatch a production Deploy" is not the
whole of what owner action 1 authorizes. The same applies to owner action 2: applying the patch takes a merge, which
dispatches the same chain.

### N7. The finish ledger corroborates the re-arm defect, though not conclusively.

The ledger file (`.claude/finish-job/<session>.json`) shows `"status": "ACTIVE"`, with every requirement's wait set to
"review-4 … (wake task:a071d2be39b69ad0a)", which is this review. It was parked at 11:57Z. While this subagent ran, it
reads ACTIVE. That fits the subagent re-arm defect, but the parent's own calls could also explain it.

`npm run finish -- status` printed waits on the earlier task `a027622a1…` (the blind relabel), not the file's
review-4 waits. The status view and the ledger file disagree; REVIEW-3 N5 saw the same staleness.

### N8. What the forge run says about the governing question is left unstated.

Only 4 of 43 claims had forge support at claim time. Of the rest, about 24 were refused on objective forge state:
- the PR was unmerged or not yet opened;
- the Deploy or CI was unfinished or had failed.

This includes most of the claims nobody corrected. That bears on the diagnosis's "false completion claims" class.
"Premature" here means a claim made before the forge showed the outcome, not a wrong claim.

The report calls this "a fact about the claims" and stops there. One sentence connecting it to the verdict would help
the owner decide.
