# Quantitative evidence on the app planning path

The session checker accepts a transferred demand estimate only when it references
an inference produced by Brain's current planner run. A source about another
population alone remains insufficient. This does not impose an own-sales
prerequisite: blanket “only selling” guidance is removed, while the calendar
continues to choose between research and learning during execution. The existing
quant engine decides whether comparable populations or
evidenced components justify the inference.

## Data flow

`reconstruct` → `estimateInput` → `inferredInputs` → the stored Brain run →
planning context and revision checks. Source references, reasoning trace, unit and
predictive quantiles travel together. The response rate is included alongside the
close rate, keeping the two funnel stages distinct.

A revision references a result rather than supplying its own justification flag:

```json
{
  "name": "close",
  "status": "ESTIMATE",
  "value": 0.15,
  "unit": "share",
  "sources": [],
  "needs": null,
  "inference": { "opportunityId": "cop_example", "field": "close" }
}
```

The example number is illustrative. The actual value must match the referenced
engine result's median, in its stated unit. Alternatively set `value: null`;
Brain fills its own median for an explicit ESTIMATE reference, without asking the
author to copy the number. Supplied inconsistent numbers are rejected. The checker refuses missing or
unjustified results, a failed planner run, absent provenance, an unrelated
opening, changed values or units, and calling an inferred result directly
EVIDENCED. Old runs without provenance cannot authorize a transfer; run the planner
again. There is no schema migration.

The plan's financial acceptance remains the existing engine's decision, with
parameter uncertainty and the owner's threshold unchanged. Accepting a quantity
reference neither certifies a financial goal nor replaces independent review.
The app also receives the existing six-role investment committee's findings and
specialist status (NOT_RUN, PENDING or BOUND), rather than starting a second review
framework or presenting deterministic checks as independent model reviews. The
reviewer sees the engine's trace and examines evidence, buyer behavior,
delivery, cash and alternatives; unsupported objections must also be rejected.

## Verification

`tests/sessionQuantTransfer.test.ts` runs the existing reconstruction engine on
sized comparable populations and carries that result through model and planner
exports to the app checker. Controls cover unverified benchmarks, material
population differences, missing provenance, failed runs and altered numbers.
This is evidence of the integration rule, not real-world sales evidence or a
measurement of financial success.
