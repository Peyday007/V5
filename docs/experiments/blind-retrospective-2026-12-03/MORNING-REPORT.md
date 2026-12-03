# Morning report: overnight work on the engineering-process question (2026-12-03)

Status: **NOT DONE.**

## What was answered, and what remains open

The governing assignment asked for a verdict, not for an implementation. Two parts were answered before the overnight
addendum:

- **The 07:43Z questions:** answered in `docs/ENGINEERING-PROCESS-DIAGNOSIS-2026-12-03.md`, merged as PR #1568 at
  07:48:18Z. That was before your 07:53Z message said not to merge.
- **The 07:53Z questions:** answered in the conversation at 07:55:36Z, as you asked. They covered the ~104 incidents
  (cause, why the correction failed, recurrence, and whether enforcement would help), why database saturation has
  persisted since 11-05, and whether fixing the process would make the rest manageable.

Overnight, under the addendum, the diagnosis's §11 experiment was run five ways.

**None was decisive. The retrospective design cannot decide the question,** for two reasons:
- **The yardstick is wrong.** The experiment's yardstick was "the owner later corrected it". That does not separate
  claims that were met from claims nobody checked.
- **§11's rule does not follow.** The diagnosis's own §11 rule ("refuted … the cause then lies elsewhere") does not
  follow from a refutation. Both the yardstick and the rule were this session's design choices.

**Where things stand:**
- Nothing from tonight is in production.
- One fix is prepared but not applied.
- Everything is on branch `claude/engineering-process-diagnosis-oz3tlf`, under
  `docs/experiments/blind-retrospective-2026-12-03/`.
- Nothing was merged or deployed, and no setting, hook, workflow, permission or ruleset was changed.

## 1. What was actually implemented

- **Production:** nothing.
- **Prepared, not applied:** `staged/finish-job-subagent-rearm.patch`. It is the fix for the hook defect in §4, with
  a test. In a scratch worktree the test failed without the fix and passed 22 of 22 with it. One assumption is
  unverified: that Claude Code puts `agent_id` on a subagent's hook input. It is not applied because it changes the
  session's own verifier.
- **Records only, on the branch:**
  - the protocol and two amendments, each committed before the verdicts it governs;
  - the evaluator briefs, the scorer, the packets, labels and verdicts of all five runs;
  - three independent reviews;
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
| **forge-only claim-time gate** (`forge/`, amendment 2) | only GitHub readings the gate gathered itself, as of claim time | adjudicated | 16 / 25 | −0.05 | REFUTED | 5 / 13, D −0.20, INCONCLUSIVE |

C and U are claims that the owner or a later record corrected, and claims nobody corrected. SUPPORTED needs D ≥ 0.40.

**How to read the table.**
- **Settled:** no run supports the idea that a judge working from what can be reconstructed after the fact separates
  the claims you corrected from the ones nobody corrected. The highest D anywhere is 0.26 (session evidence,
  adjudicated labels, unqualified subset with n=5).
- **On the question the protocol actually asks** (unqualified DONE claims), **every run is INCONCLUSIVE**. No run had
  8 corrected unqualified claims.
- **The REFUTED results are fragile.** Under the verdict-blind labels, two changed labels or verdicts move the
  session-evidence result to INCONCLUSIVE.
- **The labels themselves are noisy.** Pairs of label sets agree at kappa 0.31–0.52; the verdict-blind set against
  amendment 1 is 28 of 43, kappa 0.34. A low D therefore cannot be told apart from noisy ground truth.
- **What the forge gate showed:** reading only GitHub at claim time, it refused 37 of the 41 labelled claims, including
  23 of the 25 that nobody ever corrected. The objective forge state behind those refusals: a Deploy still running at
  the claim, a PR not yet merged or not yet opened, failing shards (C15). In about 8 cases the only gap was a
  production reading that cannot be reconstructed now. So many claims were premature by the forge's own record,
  whether or not anyone noticed. That is a fact about the claims, not a validation of the gate.
- **The protocol's secondary check (`secondary-check/`).** Pre-registered run: for the 16 corrected claims, the judge's
  first divergence named the same deficiency the owner or record named in 6, a related one in 9, and a different one
  in 1.

**The independent reviews.**
- `REVIEW.md` found the first run invalid for its question. That produced amendment 1.
- `REVIEW-2.md` found the A03 label wrong (corrected) and that the relabeller had seen the verdicts (answered by the
  verdict-blind relabel).
- `REVIEW-3-MORNING-REPORT.md` found this report's first draft overstated and found the decisive run was this
  session's to do (answered by the forge run and this rewrite).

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
- **Duplicate requirements.** The same owner text sent twice became 56 duplicate requirements (R57–R112).

## 5. Whether unattended continuation worked

**Only partly.** A scheduled session could read the saved state; it was never shown that one can resume the work.

- **The 09:20:49Z carrier** was a scheduled fresh session.
  - **What it did:** it cloned the repository, read the latest work-record line and the head commit correctly, then
    tried to report back and was refused. Its built-in `SendMessage` said a cloud session's credential covers only its
    own work. Only that one route was tried.
  - **What it did not do:** it performed no assignment step.
- **The fallback `trig_01Lq9PNymWxsG4nSgpd3Wi8v` is scheduled for 12:40Z.** Its prompt was updated at 11:38Z:
  - it now uses the newest branch commit time to tell whether this session is alive;
  - it targets the amendment-2 steps.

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
- **Correcting diagnosis §11.** Its decision rule ("Refuted … the cause then lies elsewhere") does not follow, as
  above. The merged diagnosis still says it. Correcting it means a merge, which needs your authorization.
- **Review findings left uncorrected:**
  - REVIEW R4 and REVIEW-2 S3: oversized and truncated session-evidence packets, and three extractor formats. This
    does not affect the forge run, which uses no session evidence.
  - REVIEW R8 and R9: 58 frame sessions were never sampled, and 22 were excluded for cost or length. The protocol
    allowed neither exclusion, and both limit the sample to shorter sessions. Two changed labels or verdicts can
    reverse the headline outcome, so these gaps could matter.
  - REVIEW-2 N5: the scope lines contain status words.

## 7. Owner-only actions (one request)

1. **Authorize, or decline, merging the experiment records into `production`.**
   - Merging will dispatch a production Deploy through `release-on-push.yml`, which has no docs-only exemption. Your
     07:53Z message forbids that without your say.
   - The branch must first be brought up to date with `production`; at 11:57Z it was five commits behind.
2. **Decide whether to apply `staged/finish-job-subagent-rearm.patch`.** It changes the session's own verifier.
3. **Decide whether to run a prospective trial.** This is the only decisive test left.
   - **Smallest version:** for the next ~10 direct-merge assignments, a required check runs a fresh judge. The judge
     gets only your verbatim words and readings it fetches itself at the claim (GitHub plus the production endpoints
     your words name).
   - **What it is measured against:** an independent recheck of the same outcome 24 hours later, not against whether
     you happened to notice.
   - **Why you must decide it:** it adds a required check and touches the verifier and workflow paths, so it is
     verifier configuration and a repository-control change.

## 8. The next minimum action toward completion

Your answer to item 3.

- **If yes:** write the trial's acceptance rule first, so the implementer cannot set its own pass condition. Then add
  the check on an isolated branch, for you to merge.
- **If no:** the record stands as is. The diagnosis's intervention is untested, and retrospective data cannot test it.
