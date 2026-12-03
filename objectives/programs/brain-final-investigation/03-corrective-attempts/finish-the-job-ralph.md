# Finish-the-job ledger, Ralph Loop, restore-objective, deadline enforcement

Scope: `docs/CLAUDE-CODE-INCOMPLETE-ASSIGNMENTS-2026-11-02.md`, `…-2026-11-03-ENFORCEMENT.md`,
`.claude/hooks/finish-job.mjs`, `.claude/hooks/restore-objective.mjs`, `.claude/settings.json`,
`.claude/skills/finish-the-job/`, §112/§113. Labels per `../CONVENTIONS.md`.

## 1. Problem it was meant to solve

REPORTED (`docs/CLAUDE-CODE-INCOMPLETE-ASSIGNMENTS-2026-11-02.md`), from 17 owner sessions 2026-10-08..11-02, five
established causes:

1. CLAUDE.md had grown to 1,008,791 bytes (~265k tokens); a fresh session's first request was 410,942 tokens; long
   sessions hit "Prompt is too long" and compaction summaries marked unfinished requests "(completed)".
2. The report template's first word was DONE, so every stop said DONE.
3. Scope narrowing to the nearest deliverable (PR instead of production) and handing the rest back.
4. The owner's standing order ("Always merge it on your own") was never written where a later session reads.
5. Permission prompts with nobody watching (8.5 h stall on `send_message`).

REPORTED (`…-11-03-ENFORCEMENT.md`): the 11-02 corrections "could not force it"; the $10K session
(`session_01QF5Tk9P9WiYWeXRCMDcviQ`) read NOT_VIABLE, merged a record, scheduled a 6-hour check-in and ended.

## 2. What was implemented

| date | change | evidence |
|---|---|---|
| 2026-11-02 | CLAUDE.md cut 1 MB → ~28 KB; §8+ moved to `docs/ARCHITECTURE-RECORD.md`; 40,000-char budget test; `restore-objective.mjs` re-injects owner words after compaction/resume; DONE/NOT DONE template; send_message pre-approved | FACT: `af36edd20`; `tests/claudeMdBudget.test.ts:20` |
| 2026-11-03 | Finish-the-job: `UserPromptSubmit` hook copies each list item into `.claude/finish-job/<session>.json`; Ralph Loop plugin refuses every stop until `npm run finish -- check` returns DONE/WAITING/BLOCKED/STALLED; tamper guard on `PreToolUse *` | FACT: PR #455 (`6816072b7`, 635 lines) |
| 2026-11-11 | withdrawal of mistaken failing proof; superseded Deploy is not DEPLOY; protected-scope routing | FACT: `1c7a3a360`, `7536f2c32`, `6e1185fe1` |
| 2026-11-17/18 | deadline enforcement (§112) and estimation (§113) folded into the same file | FACT: `04e402325`, #1079 (`8a1114949`) |
| 2026-12-01 | INTENT row and REFEREE REJECTED in the finish gate (§128) | FACT: #1450, #1457, #1469 |

FACT: `finish-job.mjs` grew 635 → 723 → 1,055 → 1,157 → 1,205 lines across `6816072b7`, `7536f2c32`, `04e402325`,
`8a1114949`, `c6177a1d1`. The three hook files total 1,555 lines. `.claude/settings.json` registers 6 hook entries
(2 PreToolUse, 3 SessionStart, 1 UserPromptSubmit); the finish-job hook runs on **every** tool call (`matcher: "*"`).

## 3. Claimed demonstrated

- REPORTED (11-02 doc, "Evidence the corrections work"): first-request tokens 410,942 → 79,472
  (`session_01QF5Tk7rgftgZLGaBk52Uew`); a replay of the 10-15 assignment finished all six items, merged PR #409 itself
  and verified `726f77e` in 50 minutes. This is credible evidence the context cut and template change worked for a
  bounded assignment.
- REPORTED (11-03 doc): `tests/finishJob.test.ts` replays the $10K case, false DONE, genuine DONE, waiting, stall
  bound, cancellation, compaction in a fresh container.

## 4. What the mechanism verifies, and what it cannot (from its own text)

- REPORTED (`…-11-03-ENFORCEMENT.md` "Still judgment"): whether evidence proves the requirement; whether a wake
  really was armed (only `run:`/`pr:` checked); whether a message is an assignment (≥ 2 list items, or ≥ 300 chars
  with a work verb).
- REPORTED ("Limits"): STALLED and Ralph's 20-iteration cap end the loop deliberately.
- REPORTED (`instruction-fidelity/WORK-RECORD.md:39-41`): the ledger checks that each requirement is cited and has
  evidence, "neither checks that a requirement's statement means what its source says". The finish ledger was one of
  the carriers of the 0.90 proxy requirement.

## 5. Production record (session behaviour after 2026-11-03)

- FACT (this session, 2026-12-03 07:08Z onward, `npm run finish -- status`): the hook parsed the owner's
  final-investigation packet into **389 requirements**, including separator lines as requirements
  (`R1: "1. PRIMARY OBJECTIVES ====…"`, `R10: "… =================================================="`) and
  context labels mis-attached (`R5: "GLASS BALL TWO: OPPORTUNITY: Individual commercial objectives are separate."`).
  INFERENCE: on long owner packets the ledger's unit of obligation is a line, not a requirement; its count is
  inflated by formatting, which makes a mechanical DONE practically unreachable and pushes sessions to STALLED, the
  Ralph 20-iteration cap, or bulk dismissal.
- FACT (this session): the tamper guard refused a read-only `python3` read of the ledger JSON ("the ledger and the
  Ralph state are written only by `npm run finish`"). The guard classifies by path, not by read/write.
- REPORTED (`autonomous-engineering/CONSOLIDATION.md`, 2026-12-03 05:10Z): the execution-reliability session was
  "idle; its Ralph loop is waiting for 'continue'"; 1 commit (82af456) not on production. The mechanism meant to refuse
  every stop did not keep that session working.
- REPORTED (`CONSOLIDATION-AUDIT-2026-12-03.md` §10 and `AUDIT-consolidation…T0430Z.md` §10): consolidating two
  sessions required transferring each one's finish ledger, triggers and in-flight work; the ledger is per container
  session, so a session's obligations are not visible to another session or to Brain.
- REPORTED (`execution-reliability/WORK-RECORD.md` §6–§16): that program received eight independent evaluations,
  several REJECT; it was never recorded DONE. INFERENCE: the finish check plus independent evaluation produced an
  unbounded loop of "answered, re-evaluated, rejected" rather than a terminal state.
- REPORTED (`REPORT-surge-2026-12-03T0400Z.md` header): the 11 PM Detroit (04:00Z) mandatory report was delivered
  ~04:35Z, late, because "the surge assignment reached this session at about 04:20 UTC, after the session had been
  interrupted" (container exit 137 ~03:15Z, §K.3). §112's deadline machinery cannot enforce a deadline whose
  instruction has not reached a running session.

## 6. CLAUDE.md growth after the cut

- FACT: `CLAUDE.md` is 35,484 characters at HEAD (`b2cec43`), against the 40,000 budget and ~28,000 after
  `af36edd20`; 55 commits touched it since 2026-11-02. Invariants are now 48; the §-index lists 130 sections.
- INFERENCE: the same growth mechanism that produced the 1 MB file (every correction adds a standing rule) is still
  operating, now bounded only by a character budget.

## 7. Verdict

**Changed manifestation.**
- Genuinely corrected (REPORTED, measured): context overflow at session start; the DONE-first template; the lost
  "merge it yourself" order.
- Not corrected: whether evidence proves meaning; long-packet parsing; sessions going idle with the loop armed;
  obligations bound to a container session that can be archived, restarted (exit 137) or superseded by a parallel
  session.
- Introduced: a 1,205-line hook on every tool call; a requirement ledger that is formatting-sensitive; a tamper guard
  that blocks reads; coupling of deadline, referee, deploy and CI checks into one session-local script.
- Same failure category recurred? YES. The final-investigation packet (`release-01.md`) states "technical failures
  continue to interrupt the task chains"; incomplete assignments now present as STALLED ledgers, idle Ralph loops,
  late reports and parallel sessions with divergent instructions rather than as a false DONE.
