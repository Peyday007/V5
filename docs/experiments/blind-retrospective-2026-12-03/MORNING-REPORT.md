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
- **Amended rerun:** AMENDED-RESULT-PENDING.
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
  has been stale for more than 75 minutes. FALLBACK-RESULT-PENDING.
- **Interruptions:** this session's worker restarted twice, at about 09:15Z and 09:30Z. No work was lost, because
  every step had already been pushed. The background agents running during the second restart had completed.
- **Limits:** scheduled sessions store no Brain MCP connectors. This report does not claim that a session-local loop
  guarantees overnight execution.

## 6. What remains unfinished

- **The decisive experiment.** The review's R2 shows the decisive version needs a judge fed independent claim-time
  production readings. With retrospective sessions, those readings can only be reconstructed from what was logged.
  Deciding whether to build that judge is the open question; building it would be implementation.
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

NEXT-ACTION-PENDING.
