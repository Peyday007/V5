# A small RunPod worker: prepared, not purchased (2026-11-30)

Nothing here launches, resizes or pays for anything. It is what an inexpensive GPU
worker would do inside the §126 toolkit, what it would cost in full, how its value
would be measured, and the limits that would bind it — so that one authorization
starts a bounded, measured trial instead of a design discussion.

It builds on `docs/RESEARCH-ROUTING-AND-RUNPOD-2026-11-30.md` (the routing session's
reading, which owns the GPU decision), and repeats none of its fixes.

## 1. What the work actually is

After §126 the research pipeline splits into:

| step | who does it | needs a model? |
|---|---|---|
| find candidate URLs | search + the worker's choice | partly (choosing) |
| fetch, save, reuse, refresh, deduplicate | `sources/snapshots.ts` | **no** |
| pick the sentences bearing on the question, keep qualifications | `sources/excerpts.ts` (`excerptsFor`) | **no** |
| parse, filter and compare figures | `figuresIn` / `filterFigures` / `compareFigures` | **no** |
| state claims from numbered excerpt sentences, by lane | a model | **yes — the GPU-suitable step** |
| verify a claim against its source | a different model or a routine | yes |
| judge a plan, decide what to research next | Claude (subscription) | yes, kept there |

So the GPU candidate is narrow: **claim extraction from excerpts already selected by
code**. The free lane already prompts at most `SOURCE_CHARS` (7,000) characters per
source and six sources, so a GPU worker's prompt is ≤ ~45K characters of excerpts plus
the brief — about 12K tokens, inside the existing `gpt-oss-20b` recipe's 64K context.

## 2. Measured requirements and prices

- **Model.** `gpt-oss-20b` (recipe `gpt-oss-20b` in `server/services/cheap/runpodRestore.ts`:
  MXFP4 weights ~14 GB, 64K served context, 16 sequences). Needs ≥ 20 GB VRAM.
- **Demand Brain can feed.** 7–12 concurrent requests (§121, measured); the lane is
  held by the database pool, not by model capacity (routing reading §3, §6).
- **Live prices**, `cheap-lane.yml runpod-survey` run 46357371603 (2026-11-30 05:06Z),
  one card: A40 48 GB secure **$0.59/h**, community $0.35, stock **High**; RTX 4090 24 GB
  secure $0.89, community $0.34, stock Low; RTX A4500 20 GB secure $0.25, community
  $0.19, stock unlisted; L4 24 GB secure $0.69, stock Low. Account: balance $172.90,
  spending $0/h, the old A100 pod `y7us619p8bi0to` EXITED and untouched.
- **What is not known, and is not assumed.** `gpt-oss-20b`'s accept rate and
  throughput on Brain's fragments. Its only attempt (2026-11-12, A5000) never served
  in 40 minutes. The 120b's figures (20% accept, $1.84 per accepted fragment, ~34.5
  jobs per running hour on an H200/A100) say nothing about a smaller model on a cheaper
  card and are not used to predict it.

## 3. The full cost of a run, and the comparison

For a run of `H_work` hours:

```
total $      = rate × (H_load + H_work + H_idle_tail) + storage
H_load       = image pull + weight load until vLLM serves  (measured per run; cold, no volume)
H_idle_tail  = supervisor idle stop: 0.5 h after the last claimable item (§121)
storage      = 0  (recipes use volumeInGb 0; an EXITED pod bills $0/h, read from RunPod)
accepted     = fragments the evidence gate accepted   (not submitted, not jobs)
verification = PLAN_VERIFY / RESEARCH_VERIFY done by a different model (free lane, $0)
               or a routine (subscription) — counted in accepted, never as GPU output
value        = accepted / total $                        → compare to the free models'
               accepted per $ on the same queue (they are $0, so the GPU must add
               accepted fragments the free lane could not produce in the same hours)
```

Rejected outputs are in the denominator implicitly: they consumed `H_work` and are not
in `accepted`. The routing session's `accepted-by-producer` reading supplies `accepted`
per producer; `gpuThroughput.acceptedPerDollar` already prints accepted GPU jobs per
dollar. Nothing new is needed to measure it.

## 4. The bounded trial, when the owner authorizes it

1. `cheap-lane.yml runpod-bench` with `recipes: baseline,gpt-oss-20b` and
   `max_usd_per_hour: 0.60` — a temporary pod deleted when the bench ends.
2. Only if it serves and scores: `runpod-upgrade` with `gpt-oss-20b` on an A40 secure
   ($0.59/h; secure, so no interruption and no second cold load) for 4 hours of real
   queued fragments.
3. **Ceilings that bind in code, not in prose:** the bench's own `max_usd_per_hour`;
   `BRAIN_RUNPOD_AUTHORIZED_USD_PER_HOUR` refuses any dearer card in the decision itself
   (`rateRefusal`); the supervisor's 30-minute idle stop and the $10 balance floor
   (§121); one card per recipe. Worst case: $0.60 × (≈0.5 load + 4 + 0.5) ≈ **$3.00**,
   plus the bench under $0.50.
4. **Keep it only if** accepted fragments per dollar, on the same queue and hours,
   exceeds what the free models added — and stop it otherwise. Record the reading
   either way.

**Preserved:** Brain's data lives in its database and document store, not on the pod;
the trial creates its own pod and never touches the EXITED A100 pod, the free lane's
other routes or any unrelated workload.

## 5. Why not now

The routing session's decision stands: the lane is bound by the database, and the free
models match the 120b's accept rate at $0. A GPU started today would add slots the
database pool cannot feed. §126 lowers the lane's network reads and the Claude workers'
context; it does not change that binding constraint, so it is not a reason to buy.
