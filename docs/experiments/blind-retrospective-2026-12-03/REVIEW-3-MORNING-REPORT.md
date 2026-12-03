# Third independent review: `MORNING-REPORT.md` against its evidence and the owner's words (2026-12-03, ~11:30Z)

Reviewer: a fresh context with no stake in this work. I formed the findings below before opening `WORK-RECORD.md`, and
then read it only to check §5 (continuation) and the claims about this session's own actions.

**What I read:** `owner-words.md` (all three owner messages, in full); `MORNING-REPORT.md`; `PROTOCOL.md`;
`PROTOCOL-AMENDMENT-1.md`; `REVIEWER-BRIEF.md`; `SCORE.json`; `REVIEW.md`; `REVIEW-2.md`; `AUDIT-UNCORRECTED-REJECTS.md`;
`amended/SCORE-AMENDED.json` and `amended/SCORE-AMENDED-REVIEW2.json`; `amended/blind-relabel/RESULT.md`, `raw/BRIEF.md`,
`raw/out-*.json` and `labels-blind.json`; `score.mjs`; diagnosis §10 and §11; `.github/workflows/release-on-push.yml`;
`scripts/release-wait.ts` (`deployOnPush`).

**What I ran:**
- `node score.mjs` on `.`, `amended` and `amended/blind-relabel`:
  - `.` gives 16/24/3, R 1.00, A 0.13, D 0.13, REFUTED. This matches `SCORE.json`.
  - `amended` gives 9/29/5, R 0.78, A 0.31, D 0.09, REFUTED. This matches `SCORE-AMENDED-REVIEW2.json`. The directory now
    holds the S1-corrected labels; `SCORE-AMENDED.json`, with 10/29/4 and D 0.01, is the earlier state.
  - `amended/blind-relabel` gives 15/25/3, R 0.80, A 0.32, D 0.12, REFUTED. This matches `SCORE-BLIND-RELABEL.json`.
- Agreement between the label sets:
  - amendment-1 (post-S1) against verdict-blind: 28/43, kappa 0.338. This confirms the report's figure.
  - pre-registered against verdict-blind: 27/43, kappa 0.31.
  - pre-registered against amendment-1: 32/43, kappa 0.52.
- Subsets of the blind labels, recomputed: whole-assignment 4/13, D 0.13; partial 11/12, D 0.07. Both match `RESULT.md`.
- Truncation markers in the amended packets: 56, in 32 packets. Every one of the 43 amended packets has a
  `Claimed as done:` line.
- `git log origin/production..HEAD`: 22 commits, 07:47Z to 11:27:25Z.
- `git diff origin/production...HEAD --stat`, three-dot: the only change outside `docs/experiments/` is
  `docs/ENGINEERING-PROCESS-DIAGNOSIS-2026-12-03.md`. That file is already in production as squash `82ec9a16`
  (07:48:18Z).
  - A two-dot diff also shows code and test "deletions". These are files that production gained after the branch point
    (`dacae7bf`, `6c673655`), not changes made on this branch.
- `git status`: clean.
- `gh api repos/Peyday007/V5/rulesets`: `[]`.
- `get_trigger trig_01Lq9PNymWxsG4nSgpd3Wi8v`: enabled, `run_once_at` 12:40Z. Its prompt stands down if the log is
  under 75 minutes old or holds a "- FINAL" line.
- `list_events` on carrier session `session_01QF5Tk6poY3QZph9Keqx2G4`.
- `npm run finish -- status`: the ledger is ACTIVE with 112 requirements.

Severity counts: **3 must-fix, 10 should-fix, 7 notes.**

---

## Must-fix

### M1. Owner action 3 and the "next minimum action" are executable by the session. §6 and §8 contradict each other on whether they are implementation.

- **severity:** must-fix
- **location:** §6 "The decisive experiment"; §7 item 3; §8.
- **evidence:**
  - §6 says that building the decisive judge "would be implementation". §8 says "the smallest version is not a new
    system". It describes taking the 40 labelled claims and giving a fresh judge two things: the GitHub API's
    canonical-branch head and CI/Deploy conclusions, and the production readings the owner's words name. Then score them
    with `score.mjs`.
  - That is the same kind of retrospective investigation the session ran all night. `WORK-RECORD.md` "Decisions"
    classifies the §11 experiment as "investigation, not implementation".
  - §8's caveat (a second blind labeller and an adjudicated label set) is also pure labelling work. The session already
    did this once, in four contexts.
  - The addendum limits owner-only items to "repository-admin permissions or another genuine owner-only action". It
    says "Continue working throughout the unattended window wherever authorized, safe and productive". The owner was
    away "approximately the next 6–8 hours" from 09:04Z, so until about 15:00–17:00Z. The report was committed at
    11:27Z.
  - CLAUDE.md rule 11 refuses to put a non-blocker decision to the owner.
- **correction:**
  - Remove §7 item 3 as an owner action.
  - Either run the §8 experiment now (claim-time GitHub API readings, a second blind labeller, adjudication), or state
    a rule-11 reason it cannot be run. "Building it would be implementation" is contradicted by §8 itself.
  - Make §6 and §8 consistent.

### M2. Owner action 1 says "no Deploy is needed for docs", but merging into `production` dispatches a Deploy automatically.

- **severity:** must-fix
- **location:** §7 item 1.
- **evidence:**
  - `.github/workflows/release-on-push.yml` triggers on every push to `production`, with no path filter. It runs
    `release-wait --deploy-on-push`.
  - `deployOnPush` in `scripts/release-wait.ts` (lines 216–234) dispatches `deploy.yml` unless a Deploy of the tip is
    already queued, released or failed. It has no exception for docs-only changes.
  - The owner's 07:53Z message forbids "initiate a deployment". An authorization worded as "no Deploy is needed" would
    therefore lead the owner to approve a deployment he was told would not happen.
  - The branch is also behind `production` by `dacae7bf` and `6c673655`.
- **correction:** say that merging will dispatch a production Deploy through `release-on-push.yml`, and that the
  branch must first be brought up to date with `production`.

### M3. The "about four more ACCEPT flips" arithmetic is stale for the headline label set. Under the verdict-blind labels, two changes reach INCONCLUSIVE, so "neither gap is likely to flip the outcome" is unsupported.

- **severity:** must-fix
- **location:** §6, "Unfixed packet defects" and "Selection gaps".
- **evidence:**
  - REVIEW-2 S3's "about four" was computed on the S1-corrected amendment-1 labels (U=29, D 0.09). The report now leads
    with the verdict-blind labels: C=15, U=25, 8 U-ACCEPTs, D 0.12.
  - Two more UNCORRECTED ACCEPTs give A = 10/25 = 0.40, so D = 0.80 − 0.60 = 0.20. That is not below 0.20, so the
    outcome is INCONCLUSIVE.
  - One CORRECTED claim moving to REJECT and one more U-ACCEPT give D ≈ 0.23, also INCONCLUSIVE.
  - `RESULT.md` itself reports D 0.24 (INCONCLUSIVE) when only A03 and A04 are moved.
  - REVIEW.md R9's "very probably do not flip REFUTED" was argued from the original ACCEPT rate of 3/43. The amended
    judge accepts about 31% of uncorrected claims. Adding the 22 cost/length-excluded sessions and the 58 unrecorded
    frame sessions (R8) could plausibly move D by 0.08. R8 itself never estimated a flip probability.
- **correction:**
  - State that two label or verdict changes reverse the headline outcome.
  - Withdraw "neither gap is likely to flip the outcome", or recompute it on the amended verdicts.
  - Reconsider the S3 decision not to fix on that basis.

---

## Should-fix

### S1. On the protocol's own question ("a DONE claim"), every run is INCONCLUSIVE. The report gives this only for the first run and bolds REFUTED for the rest.

- **severity:** should-fix (overstatement)
- **location:** §2, "Amended rerun" and "Second independent review".
- **evidence:**
  - `PROTOCOL.md` "Question" concerns "a DONE claim". The whole-assignment subset is INCONCLUSIVE in every run:
    - pre-registered (REVIEW R1): 4/14, D 0.21;
    - amendment-1 (WORK-RECORD 11:12Z): 5/12, D 0.02;
    - amendment-1 with S1 (REVIEW-2 §5): 4/12, D 0.17;
    - blind (`RESULT.md`): 4/13, D 0.13.
  - REFUTED appears only on the mixed set, where partial claims dominate.
- **correction:** report the whole-assignment subset beside every bolded REFUTED. State plainly that no run reached
  n ≥ 8 corrected unqualified DONE claims.

### S2. "The robust finding" and §8's "if no … the outcome-only judge does not work on evidence the session chose" outrun the figures.

- **severity:** should-fix (overstatement)
- **location:** §2 "The robust finding"; §8 "If no".
- **evidence:**
  - The report itself gives kappa 0.34 between label passes; against the pre-registered labels it is 0.31. Label noise
    of that size pulls a measured D toward 0 even for a judge that does discriminate. A low D therefore cannot be told
    apart from noisy ground truth.
  - The "about 70% / about 80%" figures are true only of the amended, scope-limited verdicts:
    - uncorrected REJECT rate: 69% or 68%;
    - corrected REJECT rate: 70%, 78% or 80%.
  - The pre-registered judge rejected 87% of uncorrected claims and 100% of corrected ones.
  - `RESULT.md` words it more cautiously: "does not separate them usefully".
- **correction:**
  - Name the judge (the amended, scope-limited one).
  - Replace "robust" and "does not tell them apart" with "did not separate them measurably, on labels whose own
    agreement is kappa 0.31–0.34".
  - Drop the categorical "does not work" from §8.

### S3. §5's "resume from durable branch state" is overstated. The fallback's stand-down is a prediction, no FINAL line exists, and the work-record timestamps are future-dated.

- **severity:** should-fix
- **location:** §2 "Durable continuation"; §5.
- **evidence:**
  - **The 09:20 carrier:**
    - Transcript `session_01QF5Tk6poY3QZph9Keqx2G4`: it cloned the repository, printed the log's last line and head
      `d9fde272`, failed `SendMessage`, and ended. That took 26 seconds and performed no assignment step.
    - It read state; it did not resume work.
    - It also lacked the claude-code-remote `send_message` tool and used the built-in `SendMessage`. So "cannot report
      back" was tested on one route only.
  - **The 12:40 fallback:**
    - "This report was finished before it fired, so its run tests only the stand-down path" is written in the past
      tense at 11:27Z, about an event due at 12:40Z.
    - `WORK-RECORD.md` holds no "- FINAL" line, so a stand-down would rest on log freshness alone.
  - **Future-dated log entries:**
    - The entry stamped "11:25Z" is in commit `4959b8e8`, made at 11:18:54Z.
    - The entry stamped "11:40Z" is in commit `3f0f4bfc`, made at 11:27:25Z. `RESULT.md`'s "~11:35Z" is in the same
      commit.
    - The fallback's 75-minute staleness test reads these stamps, so future-dating delays a takeover by up to 13
      minutes.
  - **The fallback's takeover steps are stale:** (a) run verdicts, (b) score, (c) first review. All are already done,
    so a takeover would not carry out the report's actual next action.
- **correction:**
  - Say that resumption of work was not demonstrated; only reading durable state was.
  - Write the fallback outcome after 12:40Z, or mark it as expected rather than tested.
  - Add the FINAL line if the report means the work is final.
  - Correct the log timestamps to commit times.
  - Note that the fallback prompt targets steps that are already complete.

### S4. "No work was lost, because every step had already been pushed" and "the background agents … had completed" are not supported for the second restart.

- **severity:** should-fix
- **location:** §5 "Interruptions".
- **evidence:**
  - WORK-RECORD 09:45Z says only "worker restarted again (~09:30Z); collector files survived".
  - The first packets were committed at 09:40:38Z (`c752b87d`), after the restart. The collector files therefore
    survived in the container; they had not been pushed.
  - Nothing records that the agents had completed before the restart.
- **correction:** state what happened: the files survived in the container and were pushed at 09:40Z.

### S5. "It stays staged" for the `finish-job.mjs` fix: nothing is staged.

- **severity:** should-fix (an action presented as done that is not)
- **location:** §4 "neither is fixed (verifier configuration is owner-staged)"; §7 item 2.
- **evidence:**
  - No branch or commit holds the fix. `git ls-remote --heads` shows no fix branch, and this branch touches only
    `docs/`.
  - The proposal exists only as one sentence in the work record.
  - Addendum §4: "Prepare everything possible in advance."
- **correction:**
  - Say "proposed, not prepared".
  - Either prepare it on an isolated unmerged branch with a test, or state why the "Do not implement anything" rule
    forbids even that.

### S6. "An evaluator brief and a reviewer brief, both fixed before any data existed": the reviewer brief came after packets existed.

- **severity:** should-fix (minor factual)
- **location:** §1.
- **evidence:**
  - `REVIEWER-BRIEF.md` was committed in `d9fde272` at 09:20:28Z. Its title and commit message say "before any
    verdict existed".
  - WORK-RECORD 09:21Z: "Collectors still running (A01, B01 written)".
- **correction:** say "evaluator brief before any packet, reviewer brief before any verdict".

### S7. Reviewer findings that were neither corrected nor reported.

- **severity:** should-fix (omission)
- **location:** §6.
- **evidence:**
  - `PROTOCOL.md` requires a secondary check to be "reported": whether the first divergence names the owner's
    deficiency. REVIEW.md N3 says it was not done and "should be computed and reported". It appears nowhere in the
    folder or the report.
  - REVIEW.md R4 (packet size budget, one extractor) is folded into S3 but is not named.
  - Addendum §2: "A reviewer finding must lead to correction and reverification, not merely another report."
- **correction:** compute and report the secondary check, or list it in §6 as unfinished protocol work. List every
  review finding left uncorrected by its id.

### S8. The independence claims in §2 omit the limits that the diagnosis's own bypass list names. The list of remaining bypasses in §4 is not the diagnosis's list.

- **severity:** should-fix
- **location:** §2 opening ("done by fresh agents … None of them was given this session's summary"); §4.
- **evidence:**
  - Diagnosis §10 lists "Write the brief the 'independent' subagent reads". Every brief tonight was written by the
    implementing session: evaluator, amended evaluator, reviewer, relabel, and the rebuild instructions that produced
    the `Claimed as done:` lines.
  - `PROTOCOL.md` states "Same model family throughout: independence here is procedural, not structural". The report
    drops this.
  - REVIEW-2 N8: the freshness of the amended re-judge "cannot be verified from the folder". The only trace is this
    session's work record.
  - The verdict-blind relabel, now the headline figure, has had no independent review. This review is the first.
  - §4 says "All of those listed in the diagnosis remain", then lists five items that mostly restate the premises.
    Diagnosis §10's actual list adds: trivially satisfiable evidence, `--file` on a self-written file, ledger-path
    string matching, `dismiss`/`withdraw`/`init`, STALLED and the 20-iteration cap, and new `release-NN.md` files.
- **correction:**
  - Restate the same-model, session-written-brief limit in §2.
  - Mark the blind relabel as unreviewed until now.
  - In §4, either list the diagnosis's §10 items or drop "all of those listed".

### S9. The owner's 07:53Z follow-up is not accounted for.

- **severity:** should-fix (§8 item: "What remains unfinished")
- **location:** status line; §6.
- **evidence:**
  - The governing assignment includes the 07:53Z message. It asks four questions about the ~104 incidents, asks why
    database saturation has stayed unresolved since 11-05, and asks whether correcting the process "would make Brain's
    remaining technical engineering problems manageable". It says "Answer in the conversation only".
  - The diagnosis document was committed at 07:47:25Z, before that message. It mentions only "DB saturation: root cause
    unknown since 11-05".
  - The report says "The verdict was delivered" without saying whether that second answer was given.
- **correction:** state whether the 07:53Z questions were answered in the conversation, and if not, list them as
  unfinished.

### S10. The report presents R2 as a reviewer discovery. It was the session's own protocol choice, departing from diagnosis §11.

- **severity:** should-fix (understatement)
- **location:** §2 "The independent review … found"; status line ("it was not decisive").
- **evidence:**
  - Diagnosis §11, written by this session, specifies "A CI-invoked evaluator receives only the owner's verbatim
    instruction and the production readings from claim time".
  - `PROTOCOL.md`, written by the same session at 09:06Z, specified "Raw evidence … tool results … from that session".
    The run was non-decisive by construction before any data existed.
- **correction:** say so in one line. This is the kind of self-chosen-evidence defect the owner's premise names.

---

## Notes

### N1. "The two labelling passes agree on only 28 of 43 claims"

There are three label sets. 28/43 (kappa 0.34) compares amendment-1 after S1 with the verdict-blind relabel. The
pre-registered set agrees with the verdict-blind set on 27/43 (kappa 0.31), and with amendment-1 on 32/43 (kappa 0.52).
Name the pair.

### N2. "16 claims the owner later corrected"

3 of the 16 (C10, C11, C12) were labelled from records, not from an owner message (REVIEW R7 and N1). Write "the owner
or a later record".

### N3. "Never saw a verdict"

`RESULT.md` says only that "none reported seeing a verdict"; this is self-report under instruction. Labeller C2 notes
seeing chronology "CORRECTED" failure-fix status columns (`out-C2.json`, C04–C06). These are not verdicts, but are worth
one clause.

### N4. "The person who relabelled had seen the verdicts"

It was an agent context, not a person.

### N5. "56 duplicate requirements (R57–R112)"

This is consistent with `npm run finish -- status` reporting 112 owner requirements. The tool prints only R1–R16, so I
could not verify R57–R112 individually. The ledger is also stale: every item is WAITING on the finished relabel task.
The work record does not mention the duplication, so the report is its only record.

### N6. Verified and correct

I checked the following and found them correct:
- **Status and scope:**
  - The NOT DONE status, and that the objective is not declared achieved.
  - "Production: nothing", "Staged: nothing" and "None" in §3.
  - That nothing was merged or deployed overnight.
  - That no setting, hook, workflow or permission changed (three-dot diff).
  - That the diagnosis was merged as #1568, at 07:48:18Z, before the 07:53Z prohibition.
- **The experiment:**
  - The 43 packets, the three verdict batches, and pre-registered 16/24/3, R 1.00, A 0.13, D 0.13, with 21 of 24
    rejected.
  - R1's 4/14 at D 0.21.
  - Amendment 1 committed before the re-judge (`2ec06b67` at 10:53 vs `570efc6d` at 11:09). The amended score of
    10/29/4, R 0.70, A 0.31, D 0.01.
  - REVIEW-2's 0/3/8 findings, and S1 giving D 0.09.
  - The blind relabel's 15/25/3, R 0.80, A 0.32, D 0.12, and the range D 0.01–0.24.
  - The audit's 6/5/2/1 classification, and the A02/B01 spot-check as recorded.
- **The rest:**
  - The carrier firing at 09:20:49Z, and the `SendMessage` refusal text.
  - The fallback trigger's id, time and conditions.
  - The restarts at about 09:15Z and 09:30Z.
  - The rulesets list being empty.
  - The 56 truncation markers.

### N7. §8 coverage

All eight addendum §8 items have a section. The items answered evasively or inaccurately are:
- "what remains unfinished" (S7, S9);
- "owner-only actions" (M1, M2, S5);
- "whether unattended continuation worked" (S3, S4).

The production / staged / unverified distinction is drawn for implementation only. Claims that rest only on this
session's own observation should carry an "unverified" mark:
- the re-arm defect;
- the duplicate requirements;
- the freshness of the amended evaluator;
- the outcome of the 12:40 fallback.
