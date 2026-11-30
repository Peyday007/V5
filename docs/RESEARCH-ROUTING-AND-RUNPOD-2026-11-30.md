# Commercial research routing, database contention and RunPod value (2026-11-30)

Goal under examination: `wst_2e937999ee3e4a83a7bb` (Cash Mode 2, $10,000 in 30 days). The goal
was not changed. No buyer or supplier was contacted, no account was created and no paid
resource was started.

All figures are production readings: `dispatch-diagnose.yml` runs 46342025976 (fleet, trace,
liveness, restarts), the `routing-why` and `accepted-by-producer` readings carried from this
branch, `admin.yml` `brain-only show` / `utilization show`, and `cheap-lane.yml runpod-survey`
46342950741.

## 1. What actually held the goal's research

**Brain-only mode does not refuse this goal.** `bin-gates bin_aec9a8d24c98406e961d`:
purpose `PLAY_RESEARCH`, "purpose admits (brain-only mode and the owner-directed exception)",
"linked to an owner-directed goal". The three routine principals (`calebworker1`,
`airynworker2`, `research-airyn-72e123`) hold memberships on the goal's project and claimed its
items 93 times in 24 h. The free lane claimed 57.

What looked like a routing block:

- **"515 executable, 0 active, capacity unexplainedly idle"** is the planning-evaluation fixture
  projects (`planning-evaluation-fm1126b-f02…f30`, 12–22 `PLAY_RESEARCH` bins each). Their goals
  carry an owner and a target, so the owner-directed exception admits them, but no routine
  worker is a member of those projects: 1,249 `DISPATCH_UNROUTED NO_SURFACE_SERVES_THIS_PROJECT`
  an hour. Their backoff outlasts the watchdog's 15-minute unrouted window, so they read as
  executable work beside idle routines. The goal's own bins are not in that count.
- **A routine bin went `NEEDS_HUMAN` at 0/5 attempts** (`bin_aec9…`): the session researched,
  verified and synthesized, could not take the audit (same session as the synthesis, correctly
  refused), released; the next session found nothing claimable while the packet sat
  `NEEDS_HUMAN` between stages, and the bin was made terminal. The free lane filed the packet
  2 h later (`COMPLETE_WITH_GAPS`), so it self-healed. Not changed here.

## 2. Verification was not independent (fixed)

`routing-why`, goal project, 7 days: of 231 completed verifications, **135 were leased by the
same worker principal that held the fragment's research lease** (96 distinct). Mostly
`free-lane-b` checking its own fragments through the other model's route, plus routine sessions
that researched and then verified in one session. `auditAdmission` judged only
`RESEARCH_AUDIT`; `RESEARCH_VERIFY` had no independence rule at all.

Fix: `verifierAdmission` (`server/services/research/auditAdmission.ts`). A verification is
refused to any worker that holds a `SUCCEEDED` research lease on the same fragment, read from
`work_leases` (append-only; not something a worker can declare). A fresh session or a
different model behind the same worker is the same principal. The same rule now feeds
`auditFireFit`, so the dispatcher prefers a routine on another principal for a waiting
verification. Every claim path already composes `auditAdmission` (MCP claim, HTTP route, bin
drain, free lane), so the rule binds everywhere at once. Tests:
`tests/auditIndependence.test.ts` ("verification independence").

## 3. Database contention (demonstrated cause, fixed)

The free lane's controller held both free models at "database connections contended" /
"Brain database saturated" (targets 6–11 of 12) while 4,551 research items waited.

Liveness of the process that ran 02:08–02:53Z: the three most frequent statements were
`SELECT * FROM cash_opportunities WHERE id = $1` (70,311 calls, 560 s of pool wait),
`SELECT * FROM cash_card_facts WHERE opportunity_id = $1` (69,852 calls, 1,201 s wait) and
`SELECT * FROM cash_agreements WHERE opportunity_id = $1` (47,648 calls, 907 s wait): about
2,700 s of aggregate connection wait in 45 minutes. Those three are exactly one opening's record
in `sessionPlanning.ts`, which is also the top in-process frame in the stall profiles. The goal
tick calls `continuePlanning` for every planning goal every five minutes (about 60 goals,
including the evaluation fixtures, 40-odd openings each), and `planningContinuation`,
`planBasis` and the run summary read each opening with three or four separate statements.

Fix: `openingRecords` reads all of a call's openings in one statement per table per 200 ids
(`getOpportunitiesByIds`, `cardFactsForMany`, `agreementsForMany`). Each record is exactly what
the single reader returned, so stored plan-basis fingerprints still match. Tests:
`tests/cashPostSale.test.ts` ("openings read in batches"), `tests/planningContinuation.test.ts`.

Concurrency was **not** raised. The free lane's controller grows by itself once its database
pressure clears (§86).

## 4. Throughput: accepted, not submitted

`accepted-by-producer`, gate-settled research fragments, 72 h to 2026-11-30 03:07Z, all projects:

| producer | accepted | failed | accept rate | accepted claims | cost |
|---|---|---|---|---|---|
| Claude routines: airynworker2, calebworker1, research-airyn | 132 | 62 | 68% | 1,166 | subscription, already paid |
| free models: auto/best-coding, auto | 107 | 448 | 19% | 2,787 | $0 |
| GPU gpt-oss-120b (A100 SXM, until stopped 11-29 10:25Z) | 66 | 265 | 20% | 1,197 | ~$121 over ~55 running hours |

Across all producers that is about 4.9 accepted fragments an hour. Most failures are the
evidence gate's: scope/geography mismatch (50), single-source market figures (20), and a URL with no
locator (8).

GPU per dollar, measured: 66 accepted fragments for about $121, which is $1.84 per accepted
fragment, or 1.2 an hour. The free models reached the same accept rate at $0. The GPU slot shares
the lane's database-pool budget, so it added no concurrency the database could take.

## 5. The GPU records, reconciled

- `runpod-stop` (run 46252241344, 2026-11-29 10:25Z) took the GPU out of the lane and stopped pod
  `y7us619p8bi0to`. RunPod now reads it as `EXITED` at $0/h, with a balance of $172.90 (runpod-survey
  46342950741).
- `brain_operator_capacity` still showed `RUNNING`, ready and `BUSY` at $2.19/h. It was serving
  the supervisor's last sample (10:21Z): the supervisor samples only while the GPU is in the
  lane, and the reader never checked the sample's age. **Fixed:** a sample older than 20 minutes is
  reported as `UNOBSERVED`, not ready, with an unknown work state and a restriction that names
  the age (`server/services/cheap/gpuStatus.ts`, `tests/runpodContinuous.test.ts`).
- The spend figures were already right: `windowSpendFromRows` stops billing at the last
  `RUNNING` sample plus one interval. $260.38 since the 2026-11-24 authorization is about 119 h at
  $2.19.
- "accepted24h 128" in that reading counts lane submissions. Only 66 fragments the GPU
  researched in 72 h passed the gate.
- Storage: the recipe uses `volumeInGb: 0` (no network volume). A stopped pod's container disk
  is the only thing that can still bill, and RunPod reports $0/h with the pod `EXITED`.

## 6. A cheaper RunPod configuration

Live prices, runpod-survey 46342950741 (2026-11-30 02:46Z), one card:

| card | VRAM | secure $/h | community $/h | stock | serves |
|---|---|---|---|---|---|
| A100-SXM4-80GB (the existing pod) | 80 | 2.19 | 1.39 | Low | gpt-oss-120b (`gpt-oss-120b-a100`) |
| A100 80GB PCIe | 80 | 2.09 | 1.19 | Low | gpt-oss-120b |
| RTX PRO 6000 Blackwell Server | 96 | 2.69 | 1.69 | High | gpt-oss-120b |
| A40 | 48 | 0.59 | 0.35 | Medium | gpt-oss-20b, Qwen3 32B AWQ |
| RTX 4090 | 24 | 0.89 | 0.34 | High | gpt-oss-20b, Qwen3.8-27B AWQ |
| RTX A4500 | 20 | 0.25 | 0.19 | Low | gpt-oss-20b (`GPUS_20`) |

The cheapest suitable configuration for the existing model is gpt-oss-120b on an A100 80GB
PCIe. That is $2.09/h on secure cloud, but stock was Low. On community cloud it is $1.19/h, which
can be interrupted, and an interruption costs a cold start: about 61 GB of weights loaded onto a
pod with no volume. For a small model it is gpt-oss-20b on an RTX 4090 community ($0.34/h, High
stock) or an A40 secure ($0.59/h). Its benefit is **unmeasured**. Its only earlier attempt
(2026-11-12, A5000) never served in 40 minutes. A model weaker than the 120b would have to beat
the 120b's 20% fragment accept rate before it saves anything, and free models do extraction,
classification and screening at $0 at that same rate.

**Decision: no paid comparison now.** The standing authorization ($2.50/h, one card) would allow
one. But the lane is bound by Brain's database, not by model capacity, and at equal quality the
free models cost $0. A GPU started today would add slots the database pool cannot feed, so the
pod would sit mostly idle. The bounded comparison worth running, once the contention fix shows
the free lane growing past its database hold:

- `cheap-lane.yml runpod-bench` with `recipes: baseline,gpt-oss-20b`, `max_usd_per_hour: 0.40`,
  one temporary pod deleted when the bench ends (the bench's own ceiling). Then, only if it
  serves and scores, `runpod-upgrade` with `gpt-oss-20b` for 4 h of real queued fragments.
- Cap: $0.40/h × 4 h = $1.60, plus the bench at under $0.50. The supervisor's 30-minute idle stop
  and the balance floor ($10) still apply. There is no volume, so nothing bills after deletion.
- Measure: accepted fragments per running hour and per dollar on the same queue against the free
  models (`accepted-by-producer`). Keep it only if it beats them on accepted output per dollar.

## 7. What bounds accepted research now

1. The evidence gate rejects about 80% of model-lane fragments. Model lanes produce plenty of
   submissions; most fail on scope and locators.
2. Database contention from the per-opening reads (fixed above; its effect is read from the free
   lane's next capacity decisions).
3. Routine capacity is the highest-quality lane (68%), and it fired only 23 sessions in the
   last hour. The unrouted planning-evaluation bins inflate its "idle beside work" reading, which
   hides how much executable commercial work actually waits for it.

More compute helps only after the second, and it does nothing for the first.

## 8. After release (production readings, 2026-11-30 07:10–07:40Z)

Released: #1397 in ba4738a (Deploy 46354291761, 04:47Z), #1400/#1402 (Deploy 46360833189), #1403 in
8ee81cc (Deploy 46363655333, attempt 2, 07:10Z; hosted verification passed). Readings: dispatch-diagnose
46371778462 (`routing-why`), admin 46371781249 (`utilization show`).

**Which blocked work now runs.**
- *Independent verification:* since 04:47Z, 25 of 27 completed verifications were leased by a principal
  other than the fragment's researcher. The two exceptions (wki_7b324884 at 05:00Z, wki_92053063 at 05:22Z)
  were leased before #1403 closed the open-lease gap; none since. A verification the researcher cannot take
  now goes to another worker: the other free-lane worker, routed to a model that did not produce the claim,
  or another routine principal.
- *Opening reads:* the per-opening `cash_opportunities` / `cash_card_facts` / `cash_agreements` statements
  (70k / 70k / 48k with ~2,700 s of pool wait per 45 minutes) are no longer among the process's top
  statements. The heaviest statement now waits 0.5 s in total.
- The goal's research was never refused by brain-only mode (§1). It ran before and runs now: routines
  `calebworker1`, `airynworker2` and `research-airyn` and both free-lane workers claim it.

**Actual active workers and accepted research throughput.**
- Routines: 0 running against a target of 12 at the reading. "466 executable" is still mostly the
  planning-evaluation fixture bins no routine can serve (§1). Commercial routine claims in 24 h:
  airynworker2 34, calebworker1 32.
- Free lane: 4 running of 48. Both free models were held at a target of 2: "database connections
  contended" just after the 07:10Z restart, and 12 "Brain database saturated" halvings since 04:47Z.
- Accepted fragments since 04:47Z: 9 in about 2.4 h (about 3.7 an hour; 1 on the goal's project), against
  about 4.9 an hour over the previous 72 h. Four releases restarted Brain in that window, so this reading is
  not yet a clean measure of either fix.

**What still dominates.** Removing the per-opening reads took away the measured contention cause, but the
free lane is still being held by its database-pressure rule. The next cause has to be read from a
process that has run for an hour without a restart, not assumed. Until that is found and the evidence
gate's ~80% rejection rate on model lanes falls, more compute stays idle beside the queue. The GPU
decision in §6 stands.
