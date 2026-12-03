# Section L: Resource and time accounting (§79-L)

Window: **07:39:38Z → 15:39:38Z** (8 h, `../14-operation/CLOCK.md`). Final figures are appended at close.

| Item | Figure | Basis |
|---|---|---|
| Execution duration | 8 h window | CLOCK.md |
| Active session time | About 5 h 40 min. The session was idle about 2 h 20 min (08:22–10:41Z) after a worker restart. | `15-final/I-…` I-2 |
| Waiting on the release path | Merge 08:18:48Z → live about 11:09Z: **2 h 51 min** | Actions runs 47065441831, 47066267059 |
| Engineering effort | One session plus 5 investigation subagents (routing, verification, DB/release, opportunity chain, objective reader), early in the window. One corrective PR (#1569, 6 fixes), about 33 investigation-record commits on the branch. | git, PR #1569 |
| Computing: CI | 1 PR impacted Postgres check; 1 full Postgres suite (8 shards) + 1 re-run of shard 1; 1 Deploy test matrix (4 jobs) + gate re-run; 6 planning-eval dispatches (1 create of 5, 1 create of 1, 1 retire, 2 reads, 1 questions) | Actions |
| Computing: production | Light reads only (`brain_operator_capacity`, `brain_owner_latest_report`, `brain_operator_goals`, `brain_research_report`). 6 evaluation goals created, 1 of them retired. | tool log |
| Model inference | 1 questions probe on `gpu:openai/gpt-oss-20b` (32 s). The fi1203 goals' own research runs on the shared free lane and GPU. | eval output |
| Known costs | **No new paid service or recurring cost.** The GPU is a standing authorization ($0.22/h, $2.47 today Brain-wide, not attributable to this operation alone). CI minutes are within the existing plan. | `brain_operator_capacity` gpu |
| Useful completed work | 6 code fixes merged and live. 2 demonstrated on production (F1, F4); 1 enforced and read back (F7). Investigation record sections A–N. 5 held-out goals running. One fair-condition model probe. | sections F, G, H |
| Unsuccessful attempts | 1 evaluation read killed by a deploy (about 30 min lost). The Deploy and Postgres suite of `6c673655a` failed once on noise. | I-1, I-3 |
| Owner interventions | **None** during the window | — |
