# Bounded operation clock (master packet §69)

- Master packet received: **2026-12-03T07:39:38Z** (transcript timestamp; saved verbatim as `../release-02.md`).
- Deadline (8 h, not extended on failure, session change or new diagnosis): **2026-12-03T15:39:38Z**.
- Independent scheduler (claude-code-remote scheduled tasks, fire into session_01QF5Tk9KWVMzf3QW4uAxnth whatever it is doing):
  - deadline `trig_01BLid67TPNCopgRB5bbbEvM` 15:39:38Z; warning `trig_01X75fytGxBruSn7SyesGVtb` 13:39:48Z
  - observation points (§71): 1 h `trig_01MVFzzTC19MdGw6TZpqeGay` 08:40Z; 3 h `trig_0123ZqfnM237LD5hCnHFTcBA` 10:40Z; 6 h `trig_01HcKkKGYBMnvmS5kbxSU3fy` 13:40Z
- Registered in the finish ledger (`npm run finish -- deadline status`).

## Durability prerequisites (§56), stated honestly
| prerequisite | how it is held | limit |
|---|---|---|
| assignment identity, governing objective | `release-01.md`, `release-02.md` in git | — |
| current state, ownership, required outputs | `WORK-RECORD.md` (append-only), this folder, the finish ledger | ledger is in the container; the record is in git |
| continuation independent of the executor | the scheduled tasks above re-enter the session; a new session resumes from `WORK-RECORD.md` | the scheduled tasks fire into *this* session; if the session is archived they do not start a new one. **This operation is session-supervised, not autonomous**, and is described that way. |
| abandoned-execution detection | the scheduled tasks fire whether or not the session is active | — |

## Held-out planning set (§66)
- Fixed before any result was read: `heldout-planning-set.json`, sha256 `17c27feaf7e5489b441080673c5d3936f77f7b7e52abb55e78c32c9fc4083b9f`, committed before the evaluation was dispatched.
- Five unfamiliar objectives that differ materially in kind: local customer acquisition (pottery), technical cost reduction with no revenue (saascost), cross-border arbitrage (ptde), legal/compliance operations with no revenue (ontbooks), and media subscription (waternew). None is the mailer and none is the $10K goal.
- They run through Brain's own production path: `planning-eval.yml` `create`, run id `fi1203`, with `read` near the 6-hour point.
