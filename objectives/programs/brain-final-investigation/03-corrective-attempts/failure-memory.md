# Failure memory and permanent failure prevention

Scope: `objectives/programs/failure-prevention/` (owner text 2026-12-01, ledger 76 requirements over 117 source
items), `server/domain/failureMemory.ts` (1,059 lines), `server/services/failureMemory/` (652 lines), migrations
`166_failure_memory.sql` / pg `157_failure_memory.sql`, and the later extensions by the execution-reliability and
autonomous-engineering programs. Labels per `../CONVENTIONS.md`.

## 1. Problem and why chosen

- REPORTED (`failure-prevention/release-01.md:1-7`): "Prevent established failure mechanisms from recurring … The owner
  must not have to notice each fault, write another repair prompt, advance stages manually or shuttle information
  between sessions." One shared mechanism, integrated into both cycles in the same assignment.
- REPORTED (same, "REUSE EXISTING OWNERS"): extend incidents, engineering evidence, memory, improvement loop, planning
  cycle; no duplicate databases or schedulers.

## 2. Implementation (FACT unless marked)

| step | evidence |
|---|---|
| catalog of mechanisms (M-*), checks at ASSIGNMENT / MONITORING / ACCEPTANCE / COMPLETION / RECOVERY, investigation → improvement candidate → repair → resume → verify | PR #1435 (`03106b2`, 2026-12-01 02:00Z) |
| research-cycle paths, pod-creation check | PR #1439 → `55653d6` |
| throttle of the checks' re-reads | PR #1443 → `e992e75` |
| reopen a repaired failure that recurs | `9360de2f0`, `ce08f179c` (2026-12-02) |
| goal-less execution findings routed to repair; VERIFIED after **6 h without recurrence** | `e0ba87d6a` (2026-12-02 14:43Z, execution-reliability session) |
| "recurrence prevention" commissioned by the autonomous-engineering survey and built by Factory | PR #1550 (merged 2026-12-03 00:37Z) |
| REPAIRED is not VERIFIED; **silence does not verify**; vanished finding is CHECKED not VERIFIED | `e20f4b210`, `46f23bf8f` (2026-12-03 02:54Z, autonomous-engineering session) |
| PLAN_READS_EVIDENCE check (stale 163 h plan assessment) | `7fd778af4` (2026-12-03) |

## 3. Tests and claims

- REPORTED (`failure-prevention/WORK-RECORD.md` "Completed"): 15 + 8 tests; journey tests on real services with two
  labelled synthetic faults; "a real Factory run on a failure-memory candidate has not happened".
- REPORTED (Evidence): Postgres suite 46560667492 8/8, Deploy 46561287312 success on `7894ba2`.

## 4. Production record

| reading | result | source |
|---|---|---|
| 2026-12-01 03:45Z, goal `wst_a53…` | 20 mechanisms, 6 checks executed, 0 prevented / 0 detected / 0 investigations | REPORTED WORK-RECORD Evidence |
| 2026-12-01 04:14Z | 29 checks, 0 prevented, 0 detected; three checks (SCOPE_MATCH_AT_GATE, PRESSURE_DEFERRAL, FIRST_BLOCKED_TRANSITION) had **no caller at all**; the integration audit test passed them "only because their owner files contain an unrelated word" | REPORTED WORK-RECORD "Connection audit" |
| 2026-12-01 06:15Z | 85 checks, 5 prevented (scope mismatches at the evidence gate) | REPORTED "research-system cycle" |
| 2026-12-01 09:10Z | 148 checks, 5 prevented, 5 detected; one DB-pool exhaustion misclassified BROKEN_SOFTWARE_OR_HANDOFF (corrected) | REPORTED "Production reading on 5e0fc7b" |
| load effect | "the failure memory's per-verdict re-reads cost the positive rehearsal research rounds under 3 busy cores"; throttled by #1443 | REPORTED "Unresolved" |
| real repair cycle on production | "needs a real broken-software blocker to occur; none is injected" — not observed | REPORTED "Unresolved" |
| execution finding RESUMED on production | sixth execution-reliability evaluation: "The idle finding was never RESUMED on production, and §12 said it was." | REPORTED `execution-reliability/WORK-RECORD.md` §16 |
| delivered recurrence-prevention (#1550) | Factory "LIVE and verified live"; Brain's loop `DELIVERED_UNMEASURED` / MEASURING; "not yet a verified correction" | REPORTED `autonomous-engineering/WORK-RECORD.md` §7 |
| verification semantics | bypass inventory 2026-12-03: "A delivery counted as a verified repair in failure memory"; "Execution repairs were verified by 6 h of silence"; coordinator "wrote VERIFIED when a finding merely vanished" | REPORTED `autonomous-engineering/WORK-RECORD.md` §8.1 |

## 5. Key observations

- FACT (git): the "verify after 6 h without recurrence" rule was added by one program at 2026-12-02 14:43Z
  (`e0ba87d6a`) and declared a bypass and removed by another program at 2026-12-03 02:54Z (`e20f4b210`), ~12 hours
  later. The coordinator's VERIFIED-on-vanish (`3653fc159`, 2026-12-01 22:03Z) was reversed by `46f23bf8f`
  (2026-12-03). INFERENCE: parallel corrective programs encoded contradictory definitions of "verified" into the same
  owner module within one day.
- REPORTED: the catalog's own rule distinguishes TEST_GUARDED from PREVENTED; 8 mechanisms were TEST_GUARDED only
  (M-UNKNOWN-EFFECT, M-STALE-RESOURCE-IDENTITY, M-GREEN-WHILE-FAILING, M-RELEASE-CONTENTION, M-PHANTOM-CAPACITY,
  M-WINDOW-MEANING, M-CONFIG-HARDWARE, M-RETIRED-INTERFACE).
- REPORTED: root causes left UNKNOWN or SUSPECTED (R29 M-NO-OUTCOME-PROGRESS; R15 lease expiry).
- REPORTED (`REPORT-surge…` §F): DB saturation "UNKNOWN" root cause, "Contained, not corrected", and listed as the
  next limiting dependency for every lane; failure memory classifies it TRANSIENT and routes WAIT_AND_RESUME.
  INFERENCE: the dominant recurring production failure is classified by the memory as transient, so the memory does
  not drive a root-cause repair for it.
- FACT (git, since 2026-11-01): 134 commit subjects/bodies mention idle or starvation; 37 commits touched
  `server/services/engineering/watchdog.ts`, 33 touched `server/services/freeLane/capacity.ts`. REPORTED
  (`autonomous-engineering/WORK-RECORD.md` §8.1): "earlier 'verified' repairs treated symptoms" for free-lane
  starvation.

## 6. Verdict

**Suppressed / changed manifestation.** The mechanism runs on production and has prevented a measurable class
(scope-mismatched claims at the evidence gate — REPORTED, 5 per window). It has not been observed closing a real
repair loop on production. Its definition of "verified" was changed in opposite directions by two programs within a
day. The dominant recurring failure (database contention → starvation) is classified transient and recurs.
