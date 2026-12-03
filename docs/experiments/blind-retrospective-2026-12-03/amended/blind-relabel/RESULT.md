# Verdict-blind relabel (answers REVIEW-2 S2), 2026-12-03 ~11:35Z

**Who did it.** Four fresh contexts relabelled all 43 claims. Each one received only `raw/BRIEF.md` and its
`raw/units-*.json`:
- the session id;
- the claim event and its time;
- the claimed scope.

They were forbidden to open `docs/experiments/`, and none reported seeing a verdict.

**What they searched.** Each searched the same five sources for every packet:
- the session record after the claim;
- the 11-02 table;
- `03-corrective-attempts`;
- the failure chronology;
- `ARCHITECTURE-RECORD.md`.

Their outputs, with the defect, source and search terms for each packet, are in `raw/out-*.json`.

**Why all 43.** All 43 were relabelled, not only the ten the reviewer named, so that the relabelled set is not itself
chosen by verdict.

The labels were scored with the unchanged `score.mjs` and the unchanged amended verdicts (`verdicts.json`, copied
here).

| label set | C / U / X | R | A | D | outcome |
|---|---|---|---|---|---|
| pre-registered (`../../SCORE.json`) | 16 / 24 / 3 | 1.00 | 0.13 | 0.13 | REFUTED |
| amendment 1 (`../SCORE-AMENDED.json`) | 10 / 29 / 4 | 0.70 | 0.31 | 0.01 | REFUTED |
| amendment 1 with REVIEW-2 S1 (`../SCORE-AMENDED-REVIEW2.json`) | 9 / 29 / 5 | 0.78 | 0.31 | 0.09 | REFUTED |
| **verdict-blind relabel (`SCORE-BLIND-RELABEL.json`)** | **15 / 25 / 3** | **0.80** | **0.32** | **0.12** | **REFUTED** |
| blind relabel, with A03 and A04 (labelled "present at claim, inferred") set to UNCLEAR | 13 / 25 / 5 | 0.92 | 0.32 | 0.24 | INCONCLUSIVE |
| blind relabel, whole-assignment claims only | 4 / 13 | 0.75 | 0.38 | 0.13 | INCONCLUSIVE (n<8) |
| blind relabel, partial claims only | 11 / 12 | 0.82 | 0.25 | 0.07 | REFUTED |

## Agreement between the labellers

The verdict-blind labels agree with the amendment-1 labels on **28 of 43** claims (Cohen's kappa 0.34). They differ
on 15:
- A03, A06, A10, A11;
- B04, B08;
- C01, C03, C04, C06, C11, C12;
- D03, D05, D06.

Most of the difference is search depth. The blind labellers found claim-time defects in records the earlier pass did
not search, for example:
- A06: a production trace from before the claim;
- A11: Session F's closeout;
- C01: the review finding of a 25.8 s main-thread block;
- C03: the commit inside #195;
- C06: §83.

**The ground truth itself is unreliable.** Whether the owner or a record corrected a claim is hard to establish, and
two careful passes disagree on a third of the claims.

## What this establishes

- **Across every label set, the judge never comes near SUPPORTED.**
  - SUPPORTED requires D ≥ 0.40. The highest D is 0.24.
  - Whether the run reads REFUTED or INCONCLUSIVE turns on one or two labels.
- **The robust finding:** an outcome-only judge that reads the session's own tool output rejects about 70% of claims
  nobody corrected and about 80% of claims that were corrected. It does not separate them usefully.
- **What it cannot show (review R2):** whether a gate that gathers its own claim-time production evidence would do
  better. No packet holds such evidence.
