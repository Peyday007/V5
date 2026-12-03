# Failure mechanism groups

Groups the 217 incidents in [chronology.md](chronology.md) by **underlying mechanism**, derived from the
evidence cited in each row, not by error message. One row = one consequential incident; repeated error
messages of one incident are one row. The grouping itself is **INFERENCE** (this investigation's judgement);
the incidents it groups are REPORTED/FACT as labelled in the monthly files.

Resolution classes used (as the assignment defines them):
**GC** genuinely corrected (fix + later evidence of no recurrence) · **TS** temporarily suppressed ·
**IDR** incorrectly declared resolved · **CM** changed manifestation (same mechanism, new component/symptom) ·
**CU** cause unknown. A group is classified by its dominant pattern; per-incident status is in the chronology.

Categories (assignment's A-J): A technical execution · B infrastructure · C missing/inaccessible evidence ·
D incorrect verification · E incorrect scheduling/handoff · F incorrect governing instructions ·
G genuine model reasoning deficiency · H genuine commercial/quantitative deficiency · I architectural
incompatibility · J unknown/mixed.

`MG-22` is intentionally unused (a planned "documentation drift" group was folded into MG-12 and MG-20).

## Summary table (sorted by count)

| MG | mechanism | n | first | last | rows that recurred / changed form (INF) | correction introduced a new failure | class | cat |
|---|---|---|---|---|---|---|---|---|
| MG-10 | verification false positive/negative; misdiagnosis | 22 | 09-20 | 12-02 | 6 | 2 | CM | D |
| MG-06 | dispatch/scheduling starvation: idle capacity beside ready work | 20 | 09-08 | 12-02 | 11 | 3 | CM | E |
| MG-09 | release/deploy pipeline (gate flake, supersession, harness) | 18 | 09-11 | 12-02 | 9 | 5 | CM | B |
| MG-05 | mechanism with no caller / producer-consumer contract break | 17 | 09-02 | 12-02 | 6 | 3 | CM | E |
| MG-07 | connector / identity / auth continuity of remote workers | 17 | 09-04 | 12-01 | 9 | 2 | CM / CU | I |
| MG-04 | stranded state: work "stuck, not waiting"; unanswerable parks | 14 | 09-12 | 12-02 | 6 | 3 | CM | E |
| MG-01 | database / pooler saturation and long transactions | 13 | 09-23 | 12-01 | 7 | 2 | CU | B |
| MG-12 | owner instruction loss and proxy substitution | 12 | 10-20 | 12-02 | 7 | 0 | CM (IDR ×1) | F |
| MG-16 | external provider / resource death, limit or retirement | 12 | 08-29 | 12-03* | 6 | 1 | TS / CM | B |
| MG-02 | event-loop / CPU / memory starvation on the server (often read as "database") | 8 | 10-31 | 12-02 | 6 | 0 | CM | A/B |
| MG-03 | lease / fencing / attempt / effect-identity semantics | 8 | ≈09 | 11-21 | 4 | 2 | GC (1 CU) | A |
| MG-11 | session stops early: premature completion, permission-prompt stalls | 8 | 09-01 | 11-17 | 6 | 0 | TS | F |
| MG-14 | quantity/meaning errors in commercial reasoning (implausible economics) | 8 | ≈09 | 11-23 | 6 | 1 | CM | H |
| MG-20 | readout contradictions (two readers of one fact) | 7 | 09-21 | 11-30 | 3 | 0 | GC | D |
| MG-13 | parallel-session conflict | 5 | 09-21 | 12-02 | 4 | 2 | TS | E |
| MG-15 | scope/question drift (answering a different question; evidence out of context) | 5 | 09-10 | 11-30 | 3 | 1 | CM | G/F |
| MG-17 | research yield / delivery collapse | 5 | 10-19 | 12-02 | 4 | 0 | CU / OPEN | C |
| MG-08 | SQLite/Postgres dialect and migration drift | 4 | 08-24 | 10-12 | 3 | 2 | GC (IDR ×1) | I/A |
| MG-23 | clock/timer/date assumptions | 4 | 10-06 | 11-19 | 2 | 0 | GC | A |
| MG-18 | unreachable acceptance gate / evaluation design | 3 | 10-21 | 11-17 | 3 | 1 | IDR → superseded | F/H |
| MG-19 | durable-state loss on restart / stale resource identity | 3 | 11-14 | 12-03 | 2 | 1 | CM | A |
| MG-21 | closed keyword lists / lexical matching over natural language | 3 | 09-06 | 11-26 | 3 | 0 | CM | A/G |
| MG-24 | model output unchecked (empty / invented / false-assertion replies) | 1 | 11-26 | 11-26 | — | 0 | OPEN | G |

\* F-216 (12-03) is filed under MG-19 but is the same 404 class as MG-16's F-143.
"Recurred / changed form" counts rows whose `recurred?` cell is yes or whose status says RECURRED (INFERENCE from the
cells; whole-chronology figure: 123 of 217 rows). "Introduced a new failure" counts rows on either end of a
correction→failure link. Dates are 2026.

## Groups

### MG-01 Database / pooler saturation and long transactions — B (cause UNKNOWN)
- **Incidents (13):** F-034 F-040 F-044 F-052 F-064 F-068 F-081 F-082 F-108 F-135 F-173 F-191 F-192.
- **First/last:** 2026-09-23 → 2026-12-01.
- **Corrections tried:** boot retry (`5a6de6267`, `93cd734f6`); pool sizing within the 15-session Supabase pooler; effect
  transaction narrowed (F-020 then again F-135, AR:474); set-form SQL (F-173); `nextLaunchable` query (#1490); shedding /
  deferral (§63); #1489.
- **Recurrence after correction:** after each; F-108 (Deploy 618 `EMAXCONNSESSION`) and F-191 (13 goals NOT_DERIVED
  under "database saturated") follow earlier fixes. F-135 is the same long-transaction cause as F-020 two months later.
- **Classification:** CU. Individual slow queries were GC; the saturation mechanism is still recorded as
  `M-DB-CONTENTION` `SUSPECTED` in `server/domain/failureMemory.ts:217-225` (FACT, file read). Several episodes labelled
  "database" were later shown to be MG-02 (F-131: PREC:116-120) — so this group's count is partly misattribution.

### MG-02 Event-loop / CPU / memory starvation — A/B (changed manifestation)
- **Incidents (8):** F-097 F-119 F-120 F-130 F-131 F-142 F-194 F-200.
- **First/last:** 2026-10-31 (OOM, #379) → 2026-12-02 (capacity NONE after restart).
- **Corrections:** #379; bounded construction #535; #869/#871/#884; dedicated vCPUs + 4 GB (Deploy 1075); boot grace
  (#900); capacity read #1496.
- **Recurrence:** 11-05 11.6 s stall (F-120) after #535 → 11-07..14 RC-1 with 9 consecutive deploys "VERIFICATION COULD NOT
  RUN" (F-131) → restart-time capacity blindness 12-01/12-02 (F-194, F-200).
- **Classification:** CM. Plan-read latency is VERIFIED fixed (26 min 41 s → 71 s, IREC:243); the restart cost and
  "too busy" states moved to other readers.

### MG-03 Lease / fencing / attempt / effect identity — A
- **Incidents (8):** F-016 F-020 F-021 F-024 F-046 F-086 F-087 F-167.
- **First/last:** ≈2026-09 → 2026-11-21.
- **Corrections:** fencing (FENCE_LOST), `runIdempotent`, attempt numbering, handback lease release (§19-§20).
- **Recurrence:** F-016 → F-046 → F-087 (same lease shape in other paths); F-086 introduced by a correction.
- **Classification:** GC for the identified paths; F-167 (research lost to lease expiry) is `M-LOST-HANDOFF`
  `SUSPECTED` with no repair (`failureMemory.ts:318-326`) — CU.

### MG-04 Stranded state / unanswerable parks — E
- **Incidents (14):** F-012 F-014 F-026 F-028 F-039 F-057 F-065 F-090 F-104 F-107 F-115 F-123 F-159 F-209.
- **First/last:** 2026-09-12 → 2026-12-02.
- **Corrections:** NEEDS_HUMAN restructuring, routine-decisions auto-answer (F-107), moot-request withdrawal (F-123),
  slot release on packet end (`a10cc63`, F-159), §123 Factory strand resolution.
- **Recurrence:** F-028 → F-057 → F-159 (slot holds); F-107's correction produced the F-123 answer/reopen loop; F-104's
  Factory strand reappears 12-02 (PR #1558 held as "a person's decision", AE WORK-RECORD:237).
- **Classification:** CM.

### MG-05 Mechanism with no caller / producer-consumer break — E
- **Incidents (17):** F-004 F-011 F-013 F-019 F-047 F-048 F-072 F-088 F-127 F-132 F-139 F-146 F-152 F-154 F-160 F-211 F-212.
- **First/last:** 2026-09-02 → 2026-12-02.
- **Corrections:** each instance wired at its owner (e.g. cash_jobs writer, §103 integrations, #940, #1102 `4730acd`,
  coordinator delivery repair 12-01, `c9d56ba63`).
- **Recurrence:** F-139 (0 of 404 arrangements) → F-146 (same, next day) → F-160; F-048 → F-049. F-132: the owner's
  hourly report was generated but never delivered for ~18 days (11-13 → 12-01).
- **Classification:** CM — each instance fixed, the class (code that is built and never reached) recurs; F-212 records
  8 black-box bypass paths and ~94% of changes bypassing Factory (AE:165-175).

### MG-06 Dispatch / scheduling starvation — E
- **Incidents (20):** F-007 F-042 F-060 F-084 F-085 F-091 F-093 F-099 F-110 F-112 F-118 F-150 F-153 F-158 F-166 F-170
  F-175 F-189 F-190 F-214.
- **First/last:** 2026-09-08 → 2026-12-02.
- **Corrections:** page-past-declined claim (F-112, 11-05) then the same in the dispatcher (#1479, F-189, 12-01);
  cooldown per model (§89); goal rules as sets; owner-goal exception (F-170) then set-form SQL (F-173); §98/§118
  watchdog; start-target ratchet fixes (`5e0fc7b`, `c21590d`).
- **Recurrence:** highest of any group (11 of 20). "Routines 0/12 beside READY bins" appears 11-17 (F-153), 11-23
  (F-170) and 12-01 (COORD:78). AE:177 states that "earlier 'verified' repairs treated symptoms".
- **Correction-introduced:** F-085→F-086; F-170→F-173; F-189→F-198.
- **Classification:** CM.

### MG-07 Connector / identity / auth continuity — I (with CU)
- **Incidents (17):** F-005 F-015 F-035 F-037 F-038 F-041 F-043 F-045 F-054 F-055 F-056 F-066 F-070 F-075 F-076 F-079 F-218.
- **First/last:** 2026-09-04 → 2026-12-01.
- **Corrections:** reconnect flow, regrant (`84e98ab71`, `762f7bfcd`), §51 redesign (refresh as state, connector as
  identity), auto-probe, quarantine after 3 real no-shows.
- **Recurrence:** OAuth refresh failure (Airyn 09-27, INC doc) recurred through October (CONN/AIRYN/CALEB durability
  docs); Caleb's account 3-A..3-D QUARANTINED 12-01 with connector HEALTHY (EXEC:67).
- **Classification:** CM/CU — the remote Claude Routine connector lifecycle is outside Brain's control; Brain's side was
  redesigned twice. Category I: Brain's execution model depends on interactive-account OAuth connectors.

### MG-08 SQLite/Postgres dialect and migration drift — I/A
- **Incidents (4):** F-001 F-009 F-018 F-069. Plus the Postgres INTEGER overflow inside F-199 (12-01).
- **First/last:** 2026-08-24 → 2026-10-12 (and 12-01 via F-199).
- **Corrections:** baseline generator, dual chains, checksum lock, `ORDER BY` / dollar-quote conventions (CLAUDE.md).
- **Classification:** GC for the chain mechanics; F-018's repair landed first in dead code (IDR, later corrected).

### MG-09 Release / deploy pipeline — B
- **Incidents (18):** F-010 F-023 F-025 F-029 F-030 F-033 F-050 F-062 F-078 F-096 F-125 F-141 F-168 F-186 F-196 F-198 F-199 F-203.
- **First/last:** 2026-09-11 → 2026-12-02.
- **Corrections:** gate sharding, measured test bounds (#1432), release-wait, canonical branch (§28/§36), runner pin.
- **Recurrence:** supersession starved releases 11-14 (F-141, 5 deploys) and again 12-01/02 (F-199); flaky load-sensitive
  tests 11-30 (F-186) → 12-01 (F-196). Five of the 18 were introduced by a merged fix (#1445, #1479, #1508, …).
- **Classification:** CM. The supersession rule was judged correct (PREC:425); the cost — merges outrunning a ~45-min
  gate — was never removed.

### MG-10 Verification false positive / negative; misdiagnosis — D
- **Incidents (22):** F-022 F-032 F-051 F-053 F-058 F-077 F-116 F-117 F-122 F-145 F-148 F-149 F-169 F-193 F-197 F-201
  F-202 F-205 F-207 F-213 F-215 F-217.
- **First/last:** 2026-09-20 → 2026-12-02.
- **Corrections:** per-check repairs (gate severity, judgement window, test asserts journey, classifier rules, typecheck
  include, impacted-selection extensions).
- **Recurrence:** misattribution of infrastructure failures to the model or to software recurs (F-117 11-05 → F-197
  12-01); the post-release verifier's "live Brain answered too slowly" verdict was a verifier OOM on 11-15 (F-148) and the
  same wording reappears 12-02 with cause unrecorded; F-201 Hermes runs with no tools recorded DONE; F-205 a finding
  recorded RESUMED that "as written … was false on production" (EXEC:202).
- **Classification:** CM, with IDR instances. Largest group: the system that is supposed to tell whether a failure is
  fixed is itself the most frequent failure site.

### MG-11 Session stops early / permission-prompt stalls — F
- **Incidents (8):** F-003 F-063 F-074 F-080 F-095 F-101 F-111 F-156.
- **First/last:** 2026-09-01 → 2026-11-17.
- **Corrections:** pre-approval (#408, 11-01), finishing rules, Ralph Loop + `finish -- check` (11-03), deadline rule §112.
- **Recurrence:** permission-prompt stall recurred 11-17 06:06Z (F-156) after the 11-01 pre-approval.
- **Classification:** TS — enforcement suppresses the symptom; no evidence in scope of the cause (a model choosing to
  stop) being removed.

### MG-12 Owner instruction loss and proxy substitution — F
- **Incidents (12):** F-089 F-100 F-102 F-106 F-109 F-133 F-161 F-164 F-165 F-180 F-195 F-208.
- **First/last:** 2026-10-20 → 2026-12-02.
- **Corrections:** CLAUDE.md budget, owner rules in rows (§119), owner_intents (§128), contract repair.
- **Recurrence:** owner priority overridden by Hermes 11-14 (F-133); 30-day window not persisted 11-19 (F-164); a
  model's text governing as owner's words 11-21 → 12-01 (F-165); R22 declared PREVENTED yet the live contract still read
  $1/$2,000 on 12-01 (F-180 → F-195, IDR).
- **Classification:** CM.

### MG-13 Parallel-session conflict — E
- **Incidents (5):** F-031 F-036 F-105 F-206 F-210. **First/last:** 09-21 → 12-02.
- **Corrections:** preflight (advisory), rebase rule (CLAUDE.md "a parallel session is not a stop reason").
- **Recurrence:** #389/#400 reversal (11-01); #1530 unreviewed merge broke the gate (12-02); #1518 broke coordinator
  tests, repaired by another session (#1524). **Classification:** TS (no path claims exist).

### MG-14 Quantity/meaning errors in commercial reasoning — H
- **Incidents (8):** F-049 F-092 F-098 F-134 F-140 F-147 F-163 F-171. **First/last:** ≈09 → 11-23.
- **Corrections:** economics repair (#884), P-ADMIT price fallback repair, arithmetic centre (`e0d3767`),
  `planIntegrity.ts`, §116 `paymentNatureOf`.
- **Recurrence:** p50 $34.5M (11-14) → p90 $101M introduced by a fix (11-15) → "net p50 $10,000 · 100%" (11-15) →
  integrity failures (11-19) → independent audit "reach 0.98" from a bug bounty (11-23).
- **Classification:** CM; `M-QUANTITY-MEANING` cause status UNKNOWN in failure memory (R18-R21).

### MG-15 Scope / question drift — G/F
- **Incidents (5):** F-008 F-071 F-073 F-124 F-188. **First/last:** 09-10 → 11-30.
- Evidence bound outside its context (#649, F-124, introduced by a fix); release ETA given for a business-plan question
  (F-188). **Classification:** CM.

### MG-16 External provider / resource death, limit or retirement — B
- **Incidents (12):** F-002 F-017 F-067 F-114 F-121 F-126 F-128 F-129 F-143 F-151 F-184 F-185.
- **First/last:** 08-29 → 11-30 (and F-216 12-03 under MG-19).
- **Corrections:** pacing, RunPod relocation and balance floor, recipes, GraphQL fallback.
- **Recurrence:** DuckDuckGo refusals 11-05 → 70% refused 11-26; RunPod host pinning 11-05 → 109 refusals 11-15; free
  providers dead 11-17. **Classification:** TS/CM — dependent on free/unpaid endpoints the system does not control.

### MG-17 Research yield / delivery collapse — C
- **Incidents (5):** F-083 F-136 F-177 F-187 F-204. **First/last:** 10-19 (1.5-day research stop) → 12-02.
- 4 accepted claims/h (11-14) → 1 completed of 16 fragments, 0 relevant claims (11-26) → oldest ready ~94 days,
  5,329 ready (12-02, EXEC:180). `M-NO-OUTCOME-PROGRESS` `UNDIAGNOSED` (failureMemory.ts:430-441).
- **Classification:** CU / OPEN.

### MG-18 Unreachable acceptance gate — F/H
- **Incidents (3):** F-094 F-138 F-155. **First/last:** 10-21 → 11-17.
- Gates mutually exclusive by construction (IB-8) → "can pass now" → still unmovable 11-17 → superseded by §114's 90%,
  which was itself model text labelled the owner's (F-165). **Classification:** IDR → superseded.

### MG-19 Durable-state loss on restart / stale resource identity — A
- **Incidents (3):** F-137 F-144 F-216. **First/last:** 11-14 → 12-03.
- In-memory arrangement maps (GC, verified 404 stored); refusals counted against a different pod (introduced by the
  F-143 fix); stale `RUNPOD_VLLM_URL` secret (#1562). Related: capacity fallback held in process memory (F-200, MG-02).
- **Classification:** CM.

### MG-20 Readout contradictions — D
- **Incidents (7):** F-027 F-172 F-174 F-176 F-181 F-182 F-183. **First/last:** 09-21 → 11-30.
- `figures.ts`, one outcome source, R23-R25 fixes (#1417). F-182's "history counted as capacity" recurs 12-02 (COORD:85).
- **Classification:** GC for instances.

### MG-21 Lexical matching over natural language — A/G
- **Incidents (3):** F-006 F-113 F-179. **First/last:** 09-06 → 11-26.
- Two-shared-word relevance (11-04) → NAICS sentence fragments, 426 candidates / 49 distinct (11-26).
- **Classification:** CM. Related keyword risk classifier blocking Factory (F-104) and `negatesNumber` (F-208).

### MG-23 Clock / timer / date assumptions — A
- **Incidents (4):** F-059 F-061 F-157 F-162. **First/last:** 10-06 → 11-19 (plus `e4c6e36` date-bomb fix 12-01).
- **Classification:** GC (§113 measured estimates, §121 rate-bounded authorization).

### MG-24 Model output unchecked — G
- **Incidents (1):** F-178 (11-26): gpt-oss-120b empty proposals 4/8, fallback invented owner refusals, critic dropped
  routes on false assertions → empty route list 6/8 (INTEG:96-109). INTEG:182: "a model's single reply is final,
  competence never measured on the work". **Classification:** OPEN. The only incident in scope with direct evidence of
  a genuine model reasoning deficiency on the product's own work; most "model" failures elsewhere were infrastructure
  or verification misattributed (MG-10).

## Cross-group observations (INFERENCE)
1. **Corrections produce failures.** 32 rows sit on a correction→failure link (≈16 pairs), e.g. F-107→F-123,
   F-139→F-140, F-143→F-144, F-170→F-173, F-189→F-198, #1508→F-203, #1530→F-206.
2. **Declared-resolved is weak evidence.** IDR instances: F-018, F-138, F-180, F-205 (and F-148's verdict wording);
   F-195 shows a test-PREVENTED failure still live on production.
3. **Misdiagnosis crosses groups.** MG-01 ↔ MG-02 (event loop read as database, PREC:116-120); MG-10 ↔ MG-24 (pool
   exhaustion read as "model returned no JSON", F-117; failure memory read contention as broken software, F-197).
4. **Groups with no established cause:** MG-01 (M-DB-CONTENTION SUSPECTED), MG-17 (M-NO-OUTCOME-PROGRESS UNDIAGNOSED),
   F-167 (M-LOST-HANDOFF SUSPECTED).
