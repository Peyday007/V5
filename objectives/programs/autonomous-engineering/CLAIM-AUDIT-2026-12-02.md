# Survey claim audit — 2026-12-02 (owner question: "which model produced the ~50% unsupported rate")

## Model and provider

- Every survey claim came from the route alias `auto/best-coding` on the free switchboard (northline-cheap.fly.dev, OmniRoute).
- The concrete upstream model and provider behind each call were **not recorded**. `chatFor` sends `model: endpoint.model` and keeps no `model` field from the response. That is a measurement gap, not an answer.
- The GPU route (`openai/gpt-oss-20b`, RunPod) produced 0 claims. All 44 of its system calls across 4 runs failed:
  - stale pod URL (HTTP 404);
  - 105–137 s timeouts per system.

## Claims per run

The free lane was the only producer of claims.

| run | Brain records available to the model | claims (status other than UNTESTED) | matched by checker | refused | refused % |
|---|---|---|---|---|---|
| 46966435518 | none | 41 | 41 | — | no checker yet |
| 46967860553 | engineering only | 56 | 56 | — | no checker yet |
| 46968520087 | none | 35 | 35 | — | no checker yet |
| 46969639904 | inventory 52 | 88 | 26 | 62 | 70% |
| 46972057133 | deficiencies 18 | 51 | 26 | 25 | 49% |
| 46982276392 | deficiencies 18 | 99 | 22 | 77 | 78% |
| 46990129901 | deficiencies 18, inventory 53, engineering 30 | 61 | 27 | 34 | 56% |
| **checked runs total** | | **299** | **101** | **198** | **66%** |

Correction to the earlier statement:
- The refusal rate is 66% across the four checked runs, not "about half".
- It is a rate of claims the checker could not match. It is **not** a rate of false claims.

## Hand audit of all 34 refusals in the full-context run (46990129901)

| class | n | items |
|---|---|---|
| True or sourced, wrongly refused (checker false negative) | 18 | <ul><li>12 opportunity claims quoting `docs/OPPORTUNITY-INTELLIGENCE-PLAN.md`. They are 6 distinct claims, each emitted twice. "listOpportunities has no LIMIT" is re-verified true at `server/repos/cashPortfolio.ts:296`.</li><li>The research figures (28.5 h wait, 429 idle slots, 4,984 duplicates) quote the owner's `research-system/release-06.md`, but are mislabelled "Coordinator reports".</li><li>5 black-box implementation claims: `evolution-eval.yml`, `scripts/evolution.ts`, `selectVariant` in `server/domain/evolution.ts`, `evolution_approach_stats`, `evolution_hidden_cases`. Existence is verified; behaviour is not.</li></ul> |
| Demonstrably false | 2 | <ul><li>Coordinator "release-lane routing NOT_FULFILLED", with evidence that describes a success.</li><li>Black box "engineering list shows only REJECTED", while the list held BUILDING and BLOCKED candidates.</li></ul> |
| Insufficient evidence | 14 | <ul><li>Inference stretched to another responsibility (planning visibility from a capacity timeout).</li><li>Absence taken as proof ("No evidence suggests…" → FULFILLED).</li><li>Vague generalities ("Records exist but are not preventing recurrence").</li><li>An id-only citation ("L-1 record.").</li><li>`RX-…` ids not found in its inputs.</li><li>PRs #1518/#1526 called "undetected breaking merges" without proof.</li></ul> |

Estimated model error in this run:
- 16 of 61 claims (26%) unsupported or wrong;
- 2 of 61 (3%) demonstrably false.

The 27 claims the checker accepted were not independently re-verified here.

## Cause

1. **Verification mechanism (largest share).** The checker's corpus is Brain records, workflow health and capacity only (`bench/engineering/survey.ts:431`). It excludes:
   - the objective documents the model is told to read;
   - all code.

   A claim quoting the objective or describing code therefore cannot pass, true or not. This accounts for 18 of the 34 refusals.
2. **Inadequate tool access.** The survey model gets objective text and file names but cannot open code, unlike the investigator, which reads files and runs tests. Implementation claims are inferred from documents and file names.
3. **Insufficient context.** In 3 of the 4 checked runs, parts of Brain's records were unreadable:
   - pooler `EMAXCONNSESSION`;
   - 2/2 pool connections in use.

   The worst refusal rate (78%) came in the run missing both inventory and engineering. The run with complete records was 56%.
4. **Model reasoning (real, smaller).** About 26% of claims in the full-context run:
   - overreach;
   - absence-as-evidence;
   - self-contradiction;
   - misattributed sources;
   - duplicated output.

## Corrections following from this

- Record the served model and provider from each response.
- Ground claims against the objective text and code too, labelled by source:
  - a quote of an objective or document says what was intended or assessed, not observed behaviour;
  - a code claim must cite path:line that exists.
- Give the survey the investigator's read tools for code-level responsibilities.
- Distinguish "refused: false" from "refused: unsupported" in the summary.

## Update 2026-12-03 ~01:00 UTC — the served model, measured (production watch run 47005583201, after #1549)

The route alias `auto/best-coding` is a router. In this run it sent the 11 system surveys to four models from three providers:

| served model | provider | systems | claims | accepted by the checker | refused, quotes its document | refused, unsupported |
|---|---|---|---|---|---|---|
| gemini-3.1-flash-lite | gemini | 8 | 64 | 26 | 5 | 33 (52%) |
| openai/gpt-oss-120b | groq | 1 | 6 | 6 | 0 | 0 |
| openai/gpt-oss-20b | groq | 1 | 14 | 0 | 14 | 0 |
| poolside/laguna-xs-2.1 | nvidia | 1 | 0 | 0 | 0 | 0 |

- Most claims in the earlier runs most likely came from the same router mix; those runs did not record the served model, so this is inferred, not measured.
- With one run and one system per model outside gemini, the sample is far too small to rank the models.
- What it establishes:
  - Which model answered is a variable of the result.
  - The unsupported share sits mainly with gemini-3.1-flash-lite, the "lite" model the router chose most often.
- Next experiment: the same survey with the route pinned to one model per run, compared on accepted / documented / unsupported.
