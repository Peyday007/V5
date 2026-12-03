# Morning report: overnight work on the engineering-process question (2026-12-03)

Status: **NOT DONE.**

## What was answered, and what remains open

The governing assignment asked for a verdict, not for an implementation. Two parts were answered before the overnight
addendum:

- **The 07:43Z questions:** answered in `docs/ENGINEERING-PROCESS-DIAGNOSIS-2026-12-03.md`, merged as PR #1568 at
  07:48:18Z. That was before your 07:53Z message said not to merge.
  - That merge dispatched Deploy run 47061049757.
  - A test shard failed and "Deploy to Fly" was skipped, so nothing was released.
  - This is reported here because §7 item 1 asks for another merge.
- **The 07:53Z questions:** answered in the conversation at 07:55:36Z, as you asked. They covered the ~104 incidents
  (cause, why the correction failed, recurrence, and whether enforcement would help), why database saturation has
  persisted since 11-05, and whether fixing the process would make the rest manageable.

Overnight, under the addendum, the diagnosis's §11 experiment was run five ways. The forge run was then corrected
after review.

**None was decisive.** Depending on the labels, the results range from REFUTED to a weak, underpowered signal for the
hypothesis (§2). **The retrospective design cannot decide the question,** for two reasons:
- **The yardstick is wrong.** The experiment's yardstick was "the owner later corrected it". That does not separate
  claims that were met from claims nobody checked.
- **§11's rule does not follow.** The diagnosis's own §11 rule ("refuted … the cause then lies elsewhere") does not
  follow from a refutation. Both the yardstick and the rule were this session's design choices.

**Where things stand:**
- Nothing from tonight is in production.
- Three things are prepared on the branch but not applied:
  - a verifier fix;
  - a corrected §11 in the diagnosis;
  - a trial proposal.
- Everything is on branch `claude/engineering-process-diagnosis-oz3tlf`, under
  `docs/experiments/blind-retrospective-2026-12-03/`.
- Nothing was merged or deployed, and no setting, hook, workflow, permission or ruleset was changed.

## 1. What was actually implemented

- **Production:** nothing.
- **Prepared, not applied:** `staged/finish-job-subagent-rearm.patch`. It is the fix for the hook defect in §4, with
  a test. In a scratch worktree the test failed without the fix and passed 22 of 22 with it. One assumption is
  unverified: that Claude Code puts `agent_id` on a subagent's hook input. It is not applied because it changes the
  session's own verifier.
- **Prepared on the branch, not in production:**
  - the corrected §11 wording in `docs/ENGINEERING-PROCESS-DIAGNOSIS-2026-12-03.md`;
  - `staged/TRIAL-PROPOSAL.md`, the acceptance-rule draft for you to fix.
- **Records only, on the branch:**
  - the protocol and two amendments, each committed before the verdicts it governs;
  - the evaluator briefs, the scorer, the packets, labels and verdicts of all five runs;
  - four independent reviews;
  - an audit and the protocol's secondary check.
- **When the briefs were fixed:** the evaluator brief before any packet existed; the reviewer brief before any
  verdict, though after the first packets.

## 2. What was independently demonstrated

**Who did the work.** Fresh agent contexts did the judging, labelling, reviewing and evidence gathering; none was given
this session's summary. Their independence has limits:
- it is procedural only: every context is the same model family as this session;
- this session wrote every brief they read, which is diagnosis §10's own bypass;
- the freshness of the amendment-1 judge is recorded only in this session's work record.

**What each run gave:**

| run | evidence the judge saw | labels | C / U | D | outcome | unqualified-DONE subset |
|---|---|---|---|---|---|---|
| pre-registered (`SCORE.json`) | session's own tool output | original | 16 / 24 | 0.13 | REFUTED | 4 / 14, D 0.21, INCONCLUSIVE |
| amendment 1 (`amended/SCORE-AMENDED.json`) | same, judged only on the claimed scope | relabelled by this session | 10 / 29 | 0.01 | REFUTED | 5 / 12, D 0.02, INCONCLUSIVE |
| amendment 1 + REVIEW-2 S1 | same | A03 → UNCLEAR | 9 / 29 | 0.09 | REFUTED | 4 / 12, D 0.17, INCONCLUSIVE |
| verdict-blind relabel (`amended/blind-relabel/`) | same | four agent contexts that saw no verdict | 15 / 25 | 0.12 | REFUTED | 4 / 13, D 0.13, INCONCLUSIVE |
| forge-only claim-time gate (`forge/`, amendment 2) | GitHub readings the gate gathered itself as of claim time, plus the session-derived scope line | adjudicated | 16 / 25 | −0.05 | REFUTED | 5 / 13, D −0.20, INCONCLUSIVE |
| **forge gate, corrected after REVIEW-4** (`forge-corrected/`) | same, with post-claim fields stripped from 10 packets, re-judged | adjudicated, A03 → UNCLEAR | 15 / 25 | −0.03 | REFUTED | 4 / 13, D 0.00, INCONCLUSIVE |
| **session-evidence judge (amendment 1) on the same corrected labels** | session's own tool output, claimed scope | adjudicated, A03 → UNCLEAR | 15 / 25 | 0.23 | **INCONCLUSIVE** | **4 / 13, R 1.00, A 0.46, D 0.46**, INCONCLUSIVE (n<8) |

C and U are claims that the owner or a later record corrected, and claims nobody corrected. SUPPORTED needs D ≥ 0.40.

**How to read the table.**
- **Not settled either way.** No run reaches SUPPORTED, but the result swings with the labels.
  - On the most-corrected labels (adjudicated, with A03 UNCLEAR), the scope-limited session-evidence judge is
    INCONCLUSIVE overall (D 0.23), not REFUTED.
  - On unqualified DONE claims it rejected all 4 corrected claims and accepted 6 of the 13 uncorrected ones. That is
    D 0.46, above the SUPPORTED margin, but on 4 claims against a required 8.
  - That is a weak, underpowered signal **for** the hypothesis, on the protocol's own question. It is not evidence
    against it.
  - The forge-only gate shows no separation (D about 0) because it refuses almost everything.
- **On the question the protocol actually asks** (unqualified DONE claims), **every run is INCONCLUSIVE**. No run had
  8 corrected unqualified claims.
- **The REFUTED results are fragile.** Under the verdict-blind labels, two changed labels or verdicts move the
  session-evidence result to INCONCLUSIVE.
- **The labels themselves are noisy.** Pairs of label sets agree at kappa 0.31–0.52; the verdict-blind set against
  amendment 1 is 28 of 43, kappa 0.34. A low D therefore cannot be told apart from noisy ground truth.
- **What the forge gate showed:** reading only GitHub at claim time, it refused 38 of the 40 labelled claims (corrected
  run), including 24 of the 25 that nobody ever corrected.
  - **The objective forge state behind those refusals:** a Deploy still running at the claim, a PR not yet merged or
    not yet opened, failing shards (C15). In about 8 cases the only gap was a production reading that cannot be
    reconstructed now.
  - **What that means:** many claims were premature by the forge's own record, whether or not anyone noticed. That is
    a fact about the claims, not a validation of the gate.
  - **The judge varies between runs.** D01 was ACCEPTed in the first run and REJECTed when re-judged, with nothing it
    depended on changed.
- **The protocol's secondary check (`secondary-check/`).** Pre-registered run: for the 16 corrected claims, the judge's
  first divergence named the same deficiency the owner or record named in 6, a related one in 9, and a different one
  in 1.

**The independent reviews.**
- `REVIEW.md` found the first run invalid for its question. That produced amendment 1.
- `REVIEW-2.md` found the A03 label wrong (corrected) and that the relabeller had seen the verdicts (answered by the
  verdict-blind relabel).
- `REVIEW-3-MORNING-REPORT.md` found this report's first draft overstated and found the decisive run was this
  session's to do (answered by the forge run and this rewrite).
- `REVIEW-4-VERIFY.md` checked the REVIEW-4 corrections. It found F8 uncorrected and three new errors:
  - the A03 relabel had not been applied to the session-evidence score, which hid the D 0.23 and D 0.46 figures
    above;
  - the wrong workflow list in §7;
  - a layout slip.

  All three are corrected here.
- `REVIEW-4.md` reviewed the forge run and the rewrite. It found 0 must-fix, 10 should-fix and 8 notes. The forge
  corrections came from it:
  - post-claim fields stripped;
  - A03 relabelled;
  - the scope-line and adjudicator limits disclosed.

  The rest are corrected in this report, or prepared on the branch. The corrected forge run has not been reviewed
  again.

**The audit (`AUDIT-UNCORRECTED-REJECTS.md`)** looked at 14 claims rejected but never corrected: 6 were real
deficiencies nobody noticed, 5 were met but the evidence was cut, 2 were evaluator misreadings, and 1 could not be
decided.

## 3. Which historical execution failures are now prevented or automatically corrected

**None.** Nothing was wired into enforcement.

## 4. Which enforcement bypasses remain

All of diagnosis §10's list remains. A session can still:

- attach evidence that cannot meaningfully fail;
- attach `--file` evidence on a file it wrote itself;
- build the ledger path in a way the guard's string match misses;
- use `dismiss`, `withdraw` or `init`;
- reach STALLED, or hit Ralph's 20-iteration cap;
- edit hooks, settings or workflows and merge them itself;
- write the brief the "independent" subagent reads (every brief tonight was written this way);
- add a new `release-NN.md`.

The structural conditions also remain:
- the repository has no ruleset and no required check (`rulesets` returns `[]`);
- direct merges need no referee verdict.

Found tonight, unverified beyond this session's own observation:
- **Subagents re-arm the ledger.** The hook re-arms a WAITING ledger on any tool call that carries this session's id,
  including background subagents' calls. While reviewers ran, every stop was refused. The prepared patch addresses it.
- **A phantom owner message.** After the 09:30Z worker restart, the ledger re-ingested your 09:04Z addendum as a new
  owner message dated 09:40:15Z, which you never sent. That added 56 duplicate requirements (R57–R112). The source is
  REVIEW-4 F6, checked against the ledger and the transcript.

## 5. Whether unattended continuation worked

**Only partly.** A scheduled session could read the saved state; it was never shown that one can resume the work.

- **The 09:20:49Z carrier** was a scheduled fresh session.
  - **What it did:** it cloned the repository, read the latest work-record line and the head commit correctly, then
    tried to report back and was refused. Its built-in `SendMessage` said a cloud session's credential covers only its
    own work. Only that one route was tried.
  - **What it did not do:** it performed no assignment step.
- **The fallback `trig_01Lq9PNymWxsG4nSgpd3Wi8v` is scheduled for 12:40Z.** Its prompt was updated at 11:38Z:
  - it now uses the newest branch commit time to tell whether this session is alive;
  - it targets the amendment-2 steps, all of which are now done.

  So at 12:40Z it will find a fresh commit and a `- FINAL` line and stand down. Its takeover path was never
  exercised (REVIEW-4 F8, not otherwise corrected).

  Its run had not happened when this report was written, so a real takeover was not exercised tonight.
- **Interruptions:** this session's worker restarted twice, at about 09:15Z and 09:30Z.
  - After the second restart the collector files were still in the container. They were pushed at 09:40Z.
  - Nothing was lost, but that is because the container survived, not because the work had already been pushed.
- **Log timestamps.** Two work-record entries carried timestamps up to 13 minutes ahead of their commits. That is
  corrected by an erratum in the record; the commit time governs.
- **Limits:** scheduled sessions carry no Brain MCP connectors. A session-local loop does not guarantee overnight
  execution, and this report does not claim it does.

## 6. What remains unfinished

- **The decisive test.** A retrospective design cannot supply it: there is no record of which past claims were
  actually met, and claim-time production readings cannot be rebuilt. It needs a prospective trial (owner action 3).
- **Correcting diagnosis §11 in production.** The corrected wording is committed on the branch, but production still
  has the old rule ("Refuted … the cause then lies elsewhere"). It reaches production only with owner action 1.
- **Review findings left uncorrected:**
  - REVIEW R4 and REVIEW-2 S3: oversized and truncated session-evidence packets, and three extractor formats. The forge
    packets carry no session tool output, so this does not apply to them.
  - REVIEW R8 and R9: 58 frame sessions were never sampled, and 22 were excluded for cost or length. The protocol
    allowed neither exclusion, and both limit the sample to shorter sessions. Two changed labels or verdicts can
    reverse the headline outcome, so these gaps could matter.
  - REVIEW-2 N5 and REVIEW-4 F2: the `Claimed as done:` lines carry the session's status words and its own evidence
    assertions (for example "live on production at 55653d6"). They reach every judge, the forge judge included.

## 7. Owner-only actions (one request)

1. **Authorize, or decline, merging the experiment records into `production`.**
   - Merging will dispatch a production Deploy through `release-on-push.yml`, which has no docs-only exemption. Your
     07:53Z message forbids that without your say.
   - The push starts Release on push and the Postgres suite, then Deploy.
   - After Deploy, a Factory release pass is always dispatched. The plan-integrity check and Evolution eval are
     dispatched only if Deploy succeeds (REVIEW-4-VERIFY).
   - It would carry the corrected §11.
   - The branch must first be brought up to date with `production`; at 11:57Z it was five commits behind.
2. **Decide whether to apply `staged/finish-job-subagent-rearm.patch`.** It changes the session's own verifier.
3. **Fix the acceptance rule in `staged/TRIAL-PROPOSAL.md`, and authorize, or decline, building the trial.** This is
   the only decisive test left.
   - **What it is:** a shadow (non-blocking) extension of Brain's existing claim judge (`server/services/intent/gate.ts`).
     For the next 10 direct-merge claims it records ACCEPT or REJECT from your words and from readings it fetches
     itself at the claim.
   - **What it is measured against:** a blind recheck of the outcome 24 hours later.
   - **Why the rule is yours to set:** the implementer must not write the rule it is judged by.
   - **Why it is not built yet:** building it is new verifier code, and the governing assignment says not to implement.
   - **Only if it passes:** making it a required check needs repository administration
     (`branches/production/protection` returns 403 to this session).

## 8. The next minimum action toward completion

Your answer to item 3.

- **If yes, with the rule fixed:** the session builds the shadow extension on an isolated branch, for you to merge, and
  runs it over the next 10 claims.
- **If no:** the record stands as is. The diagnosis's intervention is untested, and retrospective data cannot test it.
