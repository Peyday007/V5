# Autonomous engineering — one authoritative record (consolidated 2026-12-03)

The authoritative management session is the one on branch `claude/autonomous-engineering-reliability-4rheye`. The owner appointed it on 2026-12-03 in "AUTHORITATIVE ENGINEERING SESSION CONSOLIDATION". This file is the index of every instruction that governs autonomous engineering. Each instruction is kept verbatim in its own file. Nothing here paraphrases one in a way that replaces it.

## Governing instructions (all in force, cumulative)

| # | instruction | received | verbatim |
|---|---|---|---|
| 1 | Release 01: earn responsibility for maintaining Brain through demonstrated competence | 2026-12-02 09:23Z | `release-01.md` |
| 2 | Release 02: six concurrent capabilities, visibility, predictions, milestone reports (15 min, 1, 3, 6 and 12 h) | 2026-12-02 20:17Z | `release-02.md` |
| 3 | Release 03: permanent engineering reliability and autonomous maintenance (18 sections) | 2026-12-03 00:57Z | `release-03.md` |
| 4 | Engineering surge and permanent infrastructure resilience: report at 11 PM Detroit | 2026-12-03 | owner-words in the session ledger; the report is `REPORT-surge-2026-12-03T0400Z.md` |
| 5 | Surge follow-up: 13 questions, begin immediately | 2026-12-03 | answered in the surge report |
| 6 | Session consolidation audit (diagnostic) | 2026-12-03 04:25Z | `AUDIT-consolidation-2026-12-03T0430Z.md` (this session); `CONSOLIDATION-AUDIT-2026-12-03.md` (first session) |
| 7 | Authoritative engineering session consolidation | 2026-12-03 ~04:45Z | this file and the session ledger (R1984 onward) |

The acceptance conditions of every instruction remain in force. Corrections and acceptance changes recorded by the first session are in `ACCEPTANCE-CHANGES.md`.

## What was absorbed from the first session (`autonomous-engineering-incubation-mu2nng`)

| item | disposition |
|---|---|
| Commit 703b42c (claim audit: served models) | Already on production; nothing to do |
| Commit 7426f82 (release 02 six-hour report) | Merged into this branch (b8903a1) |
| Commit 511300f (PR #1550 delegated correction live) | Merged; the work-record conflict was resolved by keeping both sessions' entries |
| Commit 3e0eb04 (its consolidation audit) | Merged |
| Records: SCORECARD, CAPABILITY-MATRIX, MEASUREMENTS, BLOCKERS, INFRASTRUCTURE, CLAIM-AUDIT, REPORT*, evidence/ | Already shared through the common history; maintained here from now on |
| PR #1550 (first delegated correction, `imp_b46bf6a31c724ce49d58`) | Owned here; waiting on Brain's improvement-loop measurement (DELIVERED_UNMEASURED) |
| Factory campaigns and PRs #1552–#1559 | Owned here; tracked through `brain_operator_engineering` |
| 12-hour report due 08:15 UTC (release 02: sustained throughput, responsibilities ready to assume, complete remaining scope and estimate, defensible accountability assessment) | Owned here; deadline registered (trig_01VeqtjiZofxmFGcNqfFcuYF, warning trig_0146MAoF2SAzDCVYbcz3Rx8F), acceptance R1984 |
| Trigger `trig_01Pi6mD9RXfaWiixEG9MQ84G` ("Engineering 12h report", fires into the archived first session at 08:15Z) | Disabled only after the transfer above was registered. Disabled, not deleted, so its history stays |
| Release-02 milestone triggers trig_015Gq7DCe25BryDoSqD3nDT8, trig_015Tha6Cpx4wTt1kXaCTVdVx, trig_01CMQKn7CiDPLGKjmTa9jja3 | Already fired (21:15, 23:15, 02:15) |

The first session (`session_01QF5Tk97o3auVvvbRBtTrky`) was already archived at 04:30Z. This session did not terminate it.

## Other sessions: inventory and ownership (none terminated, none paused)

| session / branch | state (2026-12-03 05:10Z) | owns | interface with this session |
|---|---|---|---|
| Dependable scheduling, execution and recovery (`…74aws1`, session_01QF5Tk7Dz4KxoSi5g6Hranu) | idle; its Ralph loop is waiting for "continue"; 1 commit (82af456) not on production | dispatch, fire backoff, execution recovery | This session does not edit `server/services/dispatch*` while 82af456 is unreleased. Findings in its area go to it through the coordinator |
| RunPod deployment and planning system (`…ol6j2x`, session_01QF5Tk6n7p1CkWtuTrGTq78) | idle; branch fully released | GPU pod lifecycle, planning system | GPU endpoint discovery in CI reuses its resolver and does not change it |
| Brain research system (`…t3o6dd`) | 1 commit (81a639c, assessment record) not on production | research pipeline | The research-handoff and abandoned-round repairs reuse its owners' code, and that session is told through the coordinator |
| Autonomous engineering incubation (`…ygomwi`, session_01QF5Tk4jsothf6yMyf3C2JE) | archived; branch fully released | — (superseded by release 01/02 work) | none |

## One reporting stream

Owner reports come from this session only: `REPORTS-release-03.md` plus the coordinator (`brain_coordinator post_status`, project `prj_22fb4fec295f403a8a22`).

## SUSPENDED 2026-12-03 ~06:55 UTC by the owner ("IMMEDIATE STRATEGIC PRIORITY CHANGE")

The autonomous engineering incubation, the engineering surge and general infrastructure hardening are suspended as independent objectives. Do not resume without explicit owner authorization. The two glass balls (planning, opportunity) are the primary objectives. Infrastructure work is allowed only under the owner's rule 4: (A) a demonstrated blocker of a glass ball, (B) an essential safeguard, or (C) a small correction that materially speeds glass-ball work.

**State at suspension (for resumption without reconstruction):**

| item | state |
|---|---|
| Release 01/02/03 and surge requirements | Open in the session ledger. Evidence so far is in WORK-RECORD §8.1–8.5 and REPORTS-release-03.md |
| #1562 (pre-merge Postgres gate, release-on-push, watch self-clock, CI GPU lane) | Merged fe20995; live in CI. Canonical red fixed by #1564 (4ddded9) |
| #1565 (batch 2: database read amplification, research-round treadmill, Factory plan exhaustion and rollback 403, selector root-file gap) | Being settled. Justified under rule 4: the database saturation blocks both glass balls (production reads time out at 60 s); the round treadmill retires research rounds before they report (opportunity) |
| Survey memory write failure (`remembered:false`) | Investigation stopped at suspension. Partial work is on branch `worktree-agent-acdec4c95e0d86a23`, unverified |
| Interruption and recovery experiments | Not run beyond the natural container restart, recorded in REPORTS-release-03.md |
| Factory #1559 (ENG-RELEASE-LANE) | Held: inert in production, no forge token |
| Factory #1558 (ablation gap test) | Verified (KILLED), not merged; suspended with the program |
| PR #1550 (first delegated correction) | Live; Brain's measurement pending; no action |
| Engineering watch (cron, Postgres-suite trigger, `next-tick`), ablation, release-on-push, PR Postgres check | Kept running: existing safeguards and operational mechanisms, not expansion |
| 08:15Z report deadline | Delivered as the owner's new glass-ball progress report (the owner replaced the reporting focus) |
