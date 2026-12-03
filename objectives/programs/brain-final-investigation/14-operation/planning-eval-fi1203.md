# Held-out end-to-end evaluation `fi1203` (planning + opportunity chains)

The five objectives are listed in `heldout-planning-set.json`. Its hash was fixed in `CLOCK.md` before dispatch.

- **Path:** Brain's own production path, `planning-eval.yml` → `scripts/planningEval.ts create`.
- **Run:** 47060460763, 07:44–07:45 UTC.
- **Raw output:** `fi1203-create-output.txt`.

## Stage 1: objective interpretation (FACT, from the output)

The first stage of the planning chain is the governing objective being read correctly. The deterministic reader is `createGoal`.

| case | owner's words (key terms) | Brain's reading | verdict |
|---|---|---|---|
| pottery | 6 → 25 paying members within 60 days, ≤ $4,000 acquisition spend | OTHER; by 2027-02-01; capital ≤ 4000 | Deadline and cap correct. The member target is kept only as words, not as a term. |
| saascost | bill $9,000 → under $5,000/month within 45 days; uptime ≥ 99.9 % | OTHER; by 2027-01-17; **"$9,000" and "$5,000" unread** | The deadline is read. The target and the constraint are not. |
| ptde | $2,500 net profit within 21 days; ≤ $1,500 capital | CASH 2500 USD by 2026-12-24; capital ≤ 1500 | Correct. Whether "net profit" is distinguished from revenue is UNKNOWN. |
| ontbooks | compliant process before the next quarterly installment; < $50/month | OTHER; **no deadline; "$50" unread** | The relative deadline and the cost cap are lost. |
| waternews | **$1,000 monthly recurring revenue** within 90 days; ≤ 5 h/week | CASH 1000 USD by 2027-03-03; hours ≤ 5 | **Corrected 08:2x.** The goal *does* hold `recurring: MONTHLY` (`intent.ts:831`). The evaluation printout omitted it (`planningEval.ts:111`). The real misread is **hours: 5 h/week read as 5 h in total** (`intent.ts:670`), fixed in `65e97eef3`. |

- **Production identity:** the run printed `SERVING_REVISION b2cec43df7c3…`. This **resolves** the initialization UNKNOWN: production served the canonical tip at 07:45.

**INFERENCE.** Two of the five objectives had a quantitative term misread or dropped (saascost targets; ontbooks deadline and cap; waternews hours limit) by deterministic code before any model reasoned about them. This is a stage-1 instruction-fidelity failure, category A/F, not a reasoning failure.
- The reader appears to understand cash targets only, which matches its design comment: "A cash objective gets its due date and its target on the project's ledger; any other objective becomes a goal with its words as the intent".
- Whether non-cash goals receive any research sprint or plan is read at the 3 h and 6 h points below.

## Readings
(appended at each read)
