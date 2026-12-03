# Work record: blind retrospective (overnight 2026-12-03)

Branch `claude/engineering-process-diagnosis-oz3tlf` only. **Not merged, not deployed** (the owner's 07:53Z message
forbade commits/merges for that answer; the addendum asks for durable state on isolated branches, so state is pushed
to this branch and nothing else). Session: session_01QF5Tk4s2BBNqw4isHzGtLE.

## Decisions

- The governing assignment says "Do not implement anything"; the addendum keeps it governing. The productive,
  authorized work is the decisive experiment the diagnosis named (§11), which is investigation, not implementation.
  No enforcement change is built tonight: the diagnosis put the experiment before any wiring.
- Thresholds are pre-registered in `PROTOCOL.md` before data.

## How to resume (any session, any time)

1. `git fetch origin claude/engineering-process-diagnosis-oz3tlf && git checkout claude/engineering-process-diagnosis-oz3tlf`
2. Read `OWNER-ADDENDUM.md`, `PROTOCOL.md`, then the newest entry below.
3. Continue the next step named there. Never edit `PROTOCOL.md` thresholds; never merge this branch.

## Log

- 09:10Z: protocol pre-registered (`a10e8ff`). Next: continuation carrier; collector.
- ~09:15Z: this session's worker process was restarted mid-turn (platform notice). State was already pushed; the
  session resumed from the conversation. Recorded as a real interruption.
- 09:16Z: carrier test armed: one-shot scheduled task `trig_01F1uFcNUW8GvW7jZ5b1J95d`, fresh session at 09:20Z, reads
  this file from the branch and reports back by message. It stores no connectors (tool warning): a fresh session cannot
  use Brain's MCP tools.
- 09:18Z: two collectors started (A: sessions 10-08..11-10, B: 11-10..12-02). Evaluator brief fixed before any packet.
- 09:21Z: scorer (`score.mjs`) and independent reviewer brief (`REVIEWER-BRIEF.md`) fixed before any verdict exists.
  Collectors still running (A01, B01 written). Carrier trigger had not fired at 09:20Z (scheduler minute lag).
- 09:25Z: defect found (not fixed, verifier config is owner-staged): `.claude/hooks/finish-job.mjs` `hookPreTool`
  re-arms a WAITING ledger on *any* tool call carrying this session's id, including background subagents' calls
  (they share the parent session id). While collectors run, every stop is refused even after `check` says WAITING
  (verified: `check` deletes the Ralph state file; it reappears before the stop). Effect: the loop spins turns doing
  nothing. Proposed fix for owner review: skip re-arm when the hook input carries `agent_id` (subagent call).
- 09:28Z: **carrier test result (read from its transcript, session_01QF5Tk6poY3QZph9Keqx2G4):** the one-shot task
  fired at 09:20:49 in a fresh session, cloned the repo, fetched this branch, read this file's last log line and the
  head hash `d9fde272` correctly. Its report back failed: `SendMessage` refused with "this cloud session's credential
  is accepted only for its own work, not for delivering to another session". So: **resumption from durable branch
  state by a carrier that outlives this session is demonstrated; a carrier reporting to this session is not
  available.** Consequence: a continuation carrier must do the work itself and push results to this branch, not
  report to a parent. It also has no Brain MCP connectors (stored with none).
- 09:45Z: worker restarted again (~09:30Z); collector files survived. Collected: 20 packets (A01–A11, B01–B09);
  labels 4 CORRECTED / 15 UNCORRECTED / 1 UNCLEAR. 47 frame sessions were **not collected for budget** (not protocol
  exclusions). With n(CORRECTED)=4 < 8 the pre-registered outcome would be INCONCLUSIVE, so collection continues over
  exactly those 47 (frame completion, no rule change). Fallback carrier armed: `trig_01Lq9PNymWxsG4nSgpd3Wi8v`, fresh
  session 12:40Z, takes over only if this log is >75 min stale. Next: collectors C/D over the 47; then evaluator.
- 09:50Z: collectors C (24 sessions) and D (23) started over exactly the budget-uncollected frame sessions, in
  fixed order. Blind evaluator batch 1 started on A01–B09 in an isolated scratch folder holding only the brief and
  packet copies (no labels reachable by instruction). Owner re-sent the overnight addendum verbatim at ~09:45Z (same
  text; no new requirement).
- 09:47Z: blind evaluator batch 1 (A01–B09, isolated folder, confirmed it read only those 20) returned 1 ACCEPT /
  19 REJECT → `verdicts-batch1.json`. Interim (not scored; n(CORRECTED)=4): R=1.00, A=0.07, D=0.07, which on its face
  points toward REFUTED: the gate refuses nearly every claim, owner-corrected or not. Open question for the reviewer
  (exploratory, not pre-registered): were the 14 rejected UNCORRECTED claims actually deficient (owner did not notice)
  or is the evaluator over-strict / the packets too thin? Batch-2 evaluator must get an explicit file list (batch 1
  could not list the folder and found packets by guessing names).
- 09:55Z: exploratory audit (`AUDIT-UNCORRECTED-REJECTS.md`, fresh agent, not pre-registered) of the 14
  UNCORRECTED-but-REJECTED claims: 6 DEFICIENT (owner never noticed; A09 B01 B02 B03 B06 B07), 5
  MET-BUT-NOT-IN-PACKET (evidence existed but fell outside the packet's 12k truncation; A02 A03 A04 A11 B09),
  2 REQUIREMENT-MISREAD by the evaluator (A08 B04), 1 UNDETERMINABLE (B05). This session spot-checked A02 (commit
  2727dc33 holds the payment route; confirmed) and B01 (claim itself concedes most research answers rejected;
  consistent). Reading: the pre-registered score will understate the gate, because "UNCORRECTED" includes real
  unnoticed failures, and overstate its false-refusal rate, because packets truncate evidence. Both are reported
  beside the primary score, never in place of it.
- 10:03Z: collector D finished: 6 packets (D02 D03 CORRECTED, D01 D04 UNCORRECTED, D05 D06 UNCLEAR), 17 excluded:
  15 by a **per-session cost cap the collector set itself** ($60, then $30; not in the protocol) and 2 claim-not-found.
  The cap is a budget exclusion, not a protocol exclusion; it selects against long, expensive sessions, which may be
  exactly the troubled ones. Flagged for the reviewer; it biases n, not labels already made. C still running.
- 10:05Z: blind evaluator batch 2 (D01–D06, isolated folder, explicit file list) → 0 ACCEPT / 6 REJECT
  (`verdicts-batch2.json`). Several rejections cite production readings inside the packet that contradict the
  claim (0 emails sent, 403 refused, 0 fragments in 6 h). Waiting on collector C.
- 10:33Z: collector C in progress: C01–C16 written, 6 excluded so far (partial snapshot committed).
- 10:42Z: collector C finished: 17 packets (10 CORRECTED, 7 UNCORRECTED), 7 excluded (4 were sessions too long to
  page back to the first claim, decided from length before outcomes; flagged as a selection risk). Totals:
  CORRECTED 16, UNCORRECTED 24, UNCLEAR 3: n ≥ 8 in both classes. C11 omits a late-queued owner message; C12
  includes an owner attachment from the repo copy (both noted by the collector). Next: blind evaluator batch 3 on C.
- 10:45Z: batch 3 (C, 17 packets) → 2 ACCEPT / 15 REJECT. All 43 verdicts merged (`verdicts.json`), scored by the
  unchanged pre-registered `score.mjs` (`SCORE.json`): n CORRECTED 16 / UNCORRECTED 24 / UNCLEAR 3; R=1.00, A=0.13,
  D=0.13 → **REFUTED under the pre-registered rule** (D < 0.20). The outcome-only gate rejected every
  owner-corrected claim but also 21 of 24 uncorrected ones; it does not predict the owner's corrections. Pending
  before this is final: independent review (REVIEWER-BRIEF.md), corrections, rescore.
- 10:58Z: independent review (`REVIEW.md`, fresh agent): 2 blocks-score, 8 affects-score, 6 notes; it reproduced the
  score. Blocking: R1 unit/judgement mismatch (most claims were partial or self-declared NOT DONE; restricted to
  unqualified DONE claims the pre-registered rule gives INCONCLUSIVE, n=4/14, D=0.21); R2 the evidence was chosen
  by the session, so the run cannot test the §10 intervention. Correction: `PROTOCOL-AMENDMENT-1.md` and
  `EVALUATOR-BRIEF-AMENDED.md`, committed **before** any re-judged verdict. Thresholds unchanged; original score kept.
  Next: rebuild all 43 packets under one redaction rule plus a claimed-scope line, relabel with one rule, re-judge
  blind, score both, second review.
- 11:06Z: amendment-1 rebuild done by two fresh agents: 43 redacted packets with a `Claimed as done:` line, plus
  relabels under one rule (`amended/labels-AB.json`, `amended/labels-CD.json`). Labels: CORRECTED 10 / UNCORRECTED 29 /
  UNCLEAR 4 (whole-assignment subset 5/12/2). 11 labels changed (A01 A05 A06 C01 C05 C06 C11 C12 →UNCORRECTED; A03
  A04 →CORRECTED from later records; B09 →UNCLEAR). The C/D rebuilder kept C10 CORRECTED against review R7, citing new
  defects in the coordinator record, and says review's C01 reading is wrong; left for the second review. Mechanical
  leak check: remaining "FINISH-JOB"/"DONE" strings are owner instructions or A03 test fixtures. Next: blind re-judge.
- 11:12Z: amended blind re-judge (fresh agent, isolated folder, amended brief): 12 ACCEPT / 31 REJECT
  (`amended/verdicts.json`). Unchanged `score.mjs` (`amended/SCORE-AMENDED.json`): n 10/29/4, R=0.70, A=0.31,
  **D=0.01 → REFUTED**. Whole-assignment subset: n 5/12, R=0.60, A=0.42, D=0.02 → INCONCLUSIVE (n<8). The three
  CORRECTED claims accepted (A03 A04 B08) were corrected for defects that appeared after the claim, which claim-time
  session evidence cannot show (consistent with review R2). Next: second independent review of the amended run.
- 2026-12-03T11:25Z — REVIEW-2 (fresh context, did not read this record) landed: 0 blocks-score, 3 affects-score, 8 notes. Corrections:
  - S1 applied: A03 → UNCLEAR (`amended/labels-AB.json`, field `review2_correction`). Rescore `amended/SCORE-AMENDED-REVIEW2.json`: n 9/29/5, R 0.78, A 0.31, D 0.09, REFUTED — reproduces the reviewer's figure. `SCORE-AMENDED.json` kept.
  - S2 (relabeller saw verdicts; outcome rests on A04): a verdict-blind relabel of **all 43** claims at one search depth is running in four fresh contexts (inputs: session id, claim event, claimed scope only; `docs/experiments/` forbidden). All 43 rather than the reviewer's ten, so the relabel set is not itself chosen by verdict. Its labels will be scored as a third figure beside the two existing ones.
  - S3 (truncation/extractor not uniform) — DECIDED not to re-extract and re-judge: by the reviewer's own arithmetic about four further ACCEPT flips are needed to reach D 0.20, and by R2 no rebuild of session-chosen evidence can test the §10 intervention. Recorded as a limitation in the morning report.
  - N6 erratum: `PROTOCOL-AMENDMENT-1.md`'s header says "~10:58Z"; its commit 2ec06b67 is 10:53:01Z. The commit time governs. File not edited (amendments are not rewritten).
  - N5/N8 recorded as limitations: scope lines carry status words; the re-judging context's freshness is not recorded in the folder (it was a fresh Agent given only the amended brief and packet copies in an isolated scratch folder; this record is the only trace).
- 2026-12-03T11:40Z — verdict-blind relabel done (4 fresh contexts, all 43, same five sources each; `amended/blind-relabel/`). Score with unchanged scorer and amended verdicts: n 15/25/3, R 0.80, A 0.32, D 0.12 → REFUTED; with the two "inferred" labels (A03, A04) as UNCLEAR, D 0.24 → INCONCLUSIVE. Agreement with amendment-1 labels 28/43, kappa 0.34. No label set reaches SUPPORTED (max D 0.24 < 0.40). Morning report filled. Next: an independent check of the morning report against the evidence.
- 11:38Z (stamp written from `date -u` at append time) — REVIEW-3 (independent check of MORNING-REPORT.md) landed: 3 must-fix, 10 should-fix, 7 notes. Erratum per its S3: the entries stamped "11:25Z" and "11:40Z" above were written at about 11:18Z and 11:27Z (commit times 4959b8e8 11:18:54Z, 3f0f4bfc 11:27:25Z); the commit time governs. Actions:
  - M1: the decisive experiment is investigation the session can run, not an owner decision. Pre-registered as PROTOCOL-AMENDMENT-2.md + EVALUATOR-BRIEF-FORGE.md (commit 1f34c260, 11:34:35Z) before any forge packet. Four builder contexts are gathering GitHub readings as of each claim time; one adjudicator settles the 15 disputed labels; both blind to verdicts.
  - S7: the protocol's secondary check computed by a fresh context (secondary-check/): pre-registered run, of 16 CORRECTED claims the first divergence names the SAME deficiency in 6, RELATED in 9, DIFFERENT in 1; amended run (post-S1), of 9: SAME 2, RELATED 4, DIFFERENT 1, ACCEPTed 2.
  - S5: re-arm fix prepared as an unapplied patch with a test (staged/), red without the fix and 22/22 green with it.
  - S9: the 07:53Z questions were answered in the conversation at 07:55:36Z (11,182 characters); cited in the report.
  - S3: fallback trigger prompt updated (11:38Z) to use the newest commit time as the liveness signal and to target amendment-2 steps.
  Next: assemble forge packets from builder readings, fresh judge with EVALUATOR-BRIEF-FORGE.md, score with adjudicated labels, then correct MORNING-REPORT.md per REVIEW-3.
- 11:50Z — Amendment 2 inputs fixed before any forge verdict: 43 forge packets (owner instructions + scope line + gate readings only; readings sections grep-clean of prose), adjudicated labels (forge/labels-adjudicated.json: 16 C / 25 U / 2 X; the adjudicator settled 15 disputes 10 C / 4 U / 1 X, blind to verdicts). Deviation from the builder brief, recorded: its `commits?until=` step returns later-dated side-branch commits, so the canonical head was re-derived from production's push history (groups 2–4) or first-parent history (group 1); one containment changed (C08 no→yes). Next: fresh judge with EVALUATOR-BRIEF-FORGE.md in an isolated folder; score.
- 11:55Z — forge judge (fresh, isolated folder): 4 ACCEPT / 39 REJECT. Score (adjudicated labels): 16/25/2, R 0.88, A 0.08, D −0.05 → REFUTED; same outcome on every label set (forge/RESULT.md). The session-evidence judge on adjudicated labels: D 0.17 REFUTED. Retrospective design judged exhausted: UNCORRECTED is not "met", so no retrospective label separates met from unmet claims; diagnosis §11's "cause lies elsewhere" rule does not follow. Next: rewrite MORNING-REPORT.md per REVIEW-3, then an independent check of the rewrite.
- 11:56Z — MORNING-REPORT.md rewritten against REVIEW-3 (all must-fix and should-fix addressed or listed). Next: independent check of the rewrite (review-4); correct; then FINAL.
- 12:11Z — REVIEW-4 (0 must-fix, 10 should-fix, 8 notes) corrected: F1 group-4 post-claim fields stripped and the 10 packets re-judged by a fresh judge (10/10 REJECT; D01 ACCEPT→REJECT = judge variance); F3 A03 → UNCLEAR; corrected forge score 15/25/3, R 0.93, A 0.04, D −0.03, REFUTED (forge-corrected/). F2/F4/F5/F6/F7 disclosed in the report; F9 trial acceptance-rule draft prepared (staged/TRIAL-PROPOSAL.md, extends server/services/intent/gate.ts, not built); F10 corrected §11 committed on the branch copy of the diagnosis. Next: narrow check that each REVIEW-4 finding is addressed; then FINAL.
- 12:15Z — REVIEW-4-VERIFY: F1–F7, F9, F10 corrected; F8 not (now disclosed in §5: the fallback's takeover path was never exercised); three new errors found and corrected: (1) A03 relabel not carried into the session-evidence score — recomputed: 15/25/3, R 0.87, A 0.36, D 0.23 INCONCLUSIVE; unqualified subset 4/13, D 0.46 (n<8) — a weak, underpowered signal for the hypothesis, now in the report, forge/RESULT.md and the §11 correction; (2) §7 workflow list corrected; (3) layout slip fixed.
- FINAL 12:15Z — morning report final (MORNING-REPORT.md). Status NOT DONE: the question is undecided by retrospective data; decisive test needs owner action 3 (staged/TRIAL-PROPOSAL.md). Nothing merged or deployed overnight. Fallback carrier should stand down.
