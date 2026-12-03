# Morning report: overnight work on the engineering-process question (2026-12-03)

Status: **NOT DONE.** The governing assignment asked for a verdict and its smallest decisive experiment, not for an
implementation. The verdict was delivered (`docs/ENGINEERING-PROCESS-DIAGNOSIS-2026-12-03.md`, merged as PR #1568).
The experiment ran overnight and was scored, but it was not decisive (below). Nothing is in production from tonight.

Everything is on branch `claude/engineering-process-diagnosis-oz3tlf`, under
`docs/experiments/blind-retrospective-2026-12-03/`. Nothing was merged or deployed, and no setting, hook, workflow or
permission was changed.

## 1. What was actually implemented

- **Production:** nothing.
- **Staged:** nothing. The governing assignment said "Do not implement anything", and the addendum kept that
  assignment governing.
- **Built:** the experiment's records only, on the branch:
  - a pre-registered protocol and thresholds;
  - an evaluator brief and a reviewer brief, both fixed before any data existed;
  - a scorer;
  - 43 blind packets from real owner sessions, with labels and exclusions;
  - three batches of verdicts;
  - an exploratory audit, an independent review, and an amendment.

## 2. What was independently demonstrated

All of the following were done by fresh agents, separate from this session. None of them was given this session's
summary.

- **The pre-registered score (`SCORE.json`): REFUTED.**
  - Sample: 16 claims the owner later corrected, 24 he did not, 3 unclear.
  - The blind outcome-only judge rejected every corrected claim (R=1.00).
  - It also rejected 21 of the 24 uncorrected claims (A=0.13).
  - So it did not tell the two classes apart (D=0.13, below the 0.20 refutation line).
- **The independent review (`REVIEW.md`) found the score does not answer the question it was meant to.**
  - The unit did not match the judgement. Most claims were partial, or said themselves that the work was not done,
    yet the judge assessed the whole assignment.
  - Restricted to unqualified DONE claims, the same pre-registered rule gives **INCONCLUSIVE**: 4 corrected and
    14 uncorrected claims, D=0.21.
  - Every packet's evidence was chosen by the implementing session. So the run tested "a judge reading the
    session's own tool output", not the intervention in diagnosis §10 (a gate that collects its own claim-time
    production evidence). **It neither confirms nor refutes that intervention.**
- **The exploratory audit (`AUDIT-UNCORRECTED-REJECTS.md`)** checked 14 rejected claims the owner never corrected:
  - 6 were real deficiencies he did not notice;
  - 5 were met, but the evidence was cut from the packet;
  - 2 were misreadings by the evaluator;
  - 1 could not be decided.

  This session spot-checked one claim from each of the two large groups (A02 and B01), and both held up.
- **Amended rerun (`PROTOCOL-AMENDMENT-1.md`, committed before any re-judged verdict).** The thresholds were not
  changed. The changes:
  - the judge is limited to the scope the claim names;
  - one rule for labelling;
  - one rule for redaction;
  - a fresh re-judge.

  The result: n 10/29/4, R 0.70, A 0.31, D 0.01, **REFUTED** (`amended/SCORE-AMENDED.json`).
- **Second independent review (`REVIEW-2.md`).** It found 0 findings that block the score, 3 that affect it, and
  8 notes. Corrections made:
  - A03 relabelled UNCLEAR (S1): D 0.09, still REFUTED.
  - The person who relabelled had seen the verdicts (S2). So four fresh contexts that never saw a verdict relabelled
    all 43 claims, searching the same sources to the same depth for each (`amended/blind-relabel/RESULT.md`). Result:
    n 15/25/3, R 0.80, A 0.32, D 0.12, **REFUTED**.
- **How firm that is.** Across every set of labels, D ranges from 0.01 to 0.24. Support would need 0.40.
  - Whether the result reads REFUTED or INCONCLUSIVE depends on one or two labels.
  - The two labelling passes agree on only 28 of 43 claims (kappa 0.34). "Did the owner or a record correct this?"
    is itself an unreliable ground truth.
- **The robust finding.** A judge reading only the session's own tool output rejected about 70% of the claims nobody
  corrected and about 80% of those later corrected. It does not tell them apart. It also cannot test a gate that
  gathers its own claim-time production evidence: no packet contains any such evidence (review R2).
- **Durable continuation:** a one-shot scheduled task started a fresh session at 09:20:49Z. That session cloned the
  repository, read this branch's latest work-record line and head commit correctly, and stopped.

## 3. Which historical execution failures are now prevented or automatically corrected

**None.** Nothing was wired into enforcement tonight. The experiment did not justify wiring it. Building a gate that
collects its own evidence would be implementation, which the governing assignment forbids.

## 4. Which enforcement bypasses remain

All of those listed in the diagnosis remain:

- completion evidence is chosen by the session;
- direct merges need no referee verdict;
- there are no repository rulesets or required checks;
- ledgers are files inside the container;
- the session can edit its own verifier.

Found tonight:

- `finish-job.mjs`'s pre-tool hook re-arms a WAITING ledger on any tool call carrying this session's id, including
  calls made by background subagents. While the subagents ran, every stop was refused even after `check` said WAITING.
- The same owner text sent twice became 56 duplicate requirements (R57–R112).

Both are recorded in the work record, and neither is fixed (verifier configuration is owner-staged).

## 5. Whether unattended continuation worked

**Partly.**

- **Demonstrated:** a fresh session, outliving this one, can start on a schedule and resume from durable branch state.
- **Not available:** that session could not report back. `SendMessage` refused, saying a cloud session's credential is
  for its own work only. A carrier must therefore do the work itself and push.
- **Fallback armed:** `trig_01Lq9PNymWxsG4nSgpd3Wi8v`, a fresh session at 12:40Z, takes over only if the work record
  has been stale for more than 75 minutes, and stands down on a `FINAL` line.
  - This report was finished before it fired, so its run tests only the stand-down path.
  - A real takeover was not exercised tonight. The 09:20Z run is the only demonstrated resumption.
- **Interruptions:** this session's worker restarted twice, at about 09:15Z and 09:30Z. No work was lost, because
  every step had already been pushed. The background agents running during the second restart had completed.
- **Limits:** scheduled sessions store no Brain MCP connectors. This report does not claim that a session-local loop
  guarantees overnight execution.

## 6. What remains unfinished

- **The decisive experiment.** The review's R2 shows the decisive version needs a judge fed independent claim-time
  production readings. With retrospective sessions, those readings can only be reconstructed from what was logged.
  Deciding whether to build that judge is the open question; building it would be implementation.
- **Unfixed packet defects (REVIEW-2 S3, decided not to fix).**
  - 56 entries are cut off mid-entry, and three extractor formats remain.
  - Fixing this would mean re-extracting and re-judging. Per the reviewer's own arithmetic, about four more ACCEPT
    flips would be needed to move D to 0.20, and by R2 no rebuild of evidence the session chose can test the
    intervention.
  - The `Claimed as done:` lines carry status words (N5).
- **Selection gaps.** 22 sessions were excluded for cost or length, which the protocol never allowed, and 58 frame
  sessions were neither sampled nor recorded as excluded (review R8 and R9). Neither gap is likely to flip the
  outcome, but both limit the sample to shorter sessions.

## 7. Owner-only actions (one request)

1. **Authorize or decline merging the experiment records** on branch `claude/engineering-process-diagnosis-oz3tlf`
   into `production`. They are docs only, and no Deploy is needed for docs.
2. **Decide whether to fix the `finish-job.mjs` re-arm defect.** The proposed fix is to skip the re-arm when the hook
   input carries `agent_id`. It is verifier configuration, so it stays staged until you say so.
3. **Decide whether the decisive experiment is worth building:** a judge fed independent claim-time production
   readings. It is not built.

## 8. The next minimum action toward completion

Your decision on owner action 3. It is the only thing that can make the experiment decisive.

- **If yes**, the smallest version is not a new system. Take the 40 claims already labelled and give a fresh judge
  what the gate would have fetched itself at claim time:
  - the canonical branch head and its CI/Deploy conclusions from the GitHub API;
  - the production readings the owner's words name.

  Score it with the same `score.mjs` and the verdict-blind labels.
- **Caveat.** Because the labels agree only at kappa 0.34, a clean result also needs a second blind labeller on the
  same 43 claims and agreement on a single adjudicated label set first.
- **If no**, the record stands as is: the outcome-only judge does not work on evidence the session chose, and the
  diagnosis's §10 intervention remains untested.
