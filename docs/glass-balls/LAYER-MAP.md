# Glass balls: functional layers, causal map, and repair order

Owner's methodology directive, 2026-12-05 ~14:10Z: repair by layer and shared cause rather than defect by defect, and
keep the original acceptance (`EVALUATOR-BRIEF.md`). These layers are analytical divisions of code that already exists,
not new components. The map is updated after each independent evaluation. Evidence comes from
`docs/execution-repair/FAILURE-CLASSES.md` (06:45 and 12:10 measurement rows) and the evaluator outputs they cite.

## Layers and their dependencies

```
GB2 (opportunities, cash goals)                       GB1 (plans, all goals)
G1 discovery ─► G2 investigation ─► G3 verification   L1 objective & constraint comprehension
                                         │                    │
                                         ▼                    ▼
                                  G4 quantification ═══ L4 quantitative reasoning
                                         │                    │
                                         ▼                    │
                                  G5 prioritization           │
                                         │                    │
                                         ▼                    ▼
                                  G6 combination ───► L3 strategy construction ◄── L2 world understanding & evidence
                                                              │
                                                              ▼
                                                     L5 executable decomposition
                                                              │
                                                              ▼
                                                     L6 whole-plan validation
```

- **Cash goals** (wst_a532, wst_2e93, wst_5e3a) run G1→G6 and the combined portfolio becomes the L3 strategy.
  G4 and L4 are the same arithmetic.
- **Free-form goals** (wst_c5fd, wst_b3f2, wst_df34, wst_ac38) run L1→L3→L4→L5 in the model-written plan. L6 is the
  free-form critic.
- A defect is attributed to the **first** layer whose output is wrong. Everything downstream that inherits it is a
  consequence and is not repaired separately.

## Shared mechanisms by origin layer

The "goals" column is counted from the 06:45 evaluation (all 7 goals) unless the cell names another evaluation; the
cash counts (x/3) and the free-form counts (x/4) are separate populations and are never added. Status reflects the latest
evaluation that names it and the merges since.

| # | origin layer | mechanism | downstream consequences | goals | status |
|---|---|---|---|---|---|
| M1 | G4/L4 quantification | a census, reachable-buyer count, contract or award total read as deal volume or unit price | D8, O3 → D3 margins, O4 ranking, O5 combination | 3/3 cash | partly repaired (#1623, #1630, #1640); census-as-volume still present at 12:10 |
| M2 | G1 discovery | near-identical offerings are not merged | O1 → O5 one buyer counted twice, O4 ranking | 2/3 cash (12:10: 3/3) | open |
| M3 | G6 combination | the provisional portfolio admits legs that are unsupported or that the allocator excluded | D2, D3, O2, O4, O5 → L3 chooses an unexecutable plan | 3/3 cash | partly repaired (#1630: no refused leg held); unexecutable or duplicate legs still admitted at 12:10 |
| M4 | L3 strategy (selection of record) | the chosen strategy, allocator, steps, variables pass and committee read different selections | D8 | 3/3 cash | summary repaired (#1642); the variables pass still reads another plan |
| M5 | G2/L5 investigation, decomposition | fulfiller taken from claim text (a software tool named as fulfiller), or "owner delivers" when FULFILMENT is lacking | D6, D3 | 3/3 cash | repaired (#1630), verified at 12:10; **regressed** at 17:00 (2/3); lane open with N1 |
| N1 | G3 verification | a buyer, price, cash or fulfiller graded PROVEN while the opening's own card says the source contradicts the offer (population, mode, closed RFP, different offer shape) | O2 → D2 SUPPORTED outcome, committee PASS | 3/3 cash (17:00) | open (found 17:00) |
| M6 | L6 validation (free-form) | the critic does not check the economics arithmetic: gross counted as payout, cost lines missing | D2, D3 | 3/4 free-form | open |
| M7 | L6 validation (free-form) | the critic does not check the step chain for a producer, buyer, collection and acquisition step | D1, D4, D6, D7 | 3/4 free-form | open |
| M8 | L1 comprehension | a constraint is misread, or the same assumption is graded at different severities | D1, D8 | 2/4 free-form | no-physical-work misreading repaired (#1642) |
| M9 | L6 validation (free-form) | no legal or regulatory obligation check | D9 | 2/4 free-form | open |
| M10 | L2 evidence | the reply rate is the convention range, not the measured 0.11–0.70% | D2 | 2/3 cash | recorded design decision (AS_IS_FLOOR_ONLY); the as-is reach is reported |
| M11 | G3 verification | leg support is computed inconsistently across goals (cop_257f) | D8 | 1/3 cash | open |
| M12 | L5 decomposition | the step builder drops a leg the candidate counts | D4 | 1/3 cash | open |

M6, M7 and M9 are one mechanism: the free-form critic judges prose and runs no structural checks. One repair at L6
covers three of the four free-form goals' critical defects.

## Repair order

Ordered by downstream reach, i.e. how many later layers and goals inherit each mechanism:

1. **M1, quantification (G4/L4):** every later layer of all three cash goals reads the inflated figure.
2. **M2 + M3, discovery dedup and the combination gate (G1, G6):** they decide which legs L3 can choose. Both live in
   the cash portfolio, so one lane takes both.
3. **M6/M7/M9, free-form structural validation (L6):** independent of 1–2 (different code); three of four free-form goals.
4. **M4, one selection of record (L3):** after 2, because the portfolio decides what the selection is.
5. **M11, M12:** single-goal; taken when 1–4 are measured.

17:00 revision: N1 (G3) sits upstream of everything that reads a PROVEN grade and appears in 3/3 cash goals, so it
runs now beside M4, together with the M5 regression (same evidence path). M12 joins M4 (the step builder reads the
selection of record).

Lanes 1, 2 and 3 touch disjoint code and run in parallel, on existing workers, each through the merge judge.

## Acceptance per layer

A layer is **reliable** only when both of these hold:

- **Production:** in two consecutive independent evaluations, no defect originates in it across every goal that
  exercises it (k/n with n = every such goal, never one example).
- **Diverse inputs:** its regression tests exercise at least three objective shapes that differ in industry, mechanism
  and geography, including one it previously failed and one it never saw.

The assembled system is measured end to end at every evaluation, whatever the state of each layer, by the brief's
GB1 and GB2 verdicts, which remain the acceptance requirement.

## Measurements

| when | revision | GB1 sound | GB2 accept | layers with an originating defect (goals) |
|---|---|---|---|---|
| 06:45 | 1212b15 and earlier (pre-#1623) | 0/7 | 0/3 | G4 3, G1 2, G6 3, L3 3, L5 3, L6 3, L1 2, L2 2, G3 1 |
| 12:10 | fbe04c0 | 0/4 (3 free-form STALE) | 0/3 | G4 3, G1 3, G6 3, L3 3 (variables pass), L1 1 (b3f2) |
| 17:00 | cash only: b85f4cd (a532), 240ce15 (2e93), f06ec9c (5e3a) — all contain #1642, none #1653/#1654/#1656 | 0/3 cash | 0/3 | of 3 cash goals: G1 3, G3 3, G4 3, G6 3, L3 3, G5 2, L5 2, G2 1, L1 1, L4 1, L6 1, L2 0. 30 originating defects, 10 inherited. By mechanism: M4 7, M1 6, M3 4, M2 3, N1 3 (new), M5 2 (regressed), M11 2, M8 1, M9 1, N3 1 (held leg's cost range reaches its price) |

The 17:00 reading measures #1642 alone: M1 (census volume), M2 and M3 were repaired by #1656 and #1654 after these
readings were taken, so their persistence here is expected and is re-measured on the release containing a30cb87. Next
lanes, opened 17:00: N1 + M5 (G2/G3) and M4 + M12 (L3/L5), on disjoint code.
