# Protocol amendment 1 (2026-12-03 ~10:58Z): written after the first score and the independent review, **before any re-judged verdict exists**

`PROTOCOL.md` is unchanged. Its pre-registered score stands and is reported: **REFUTED** (`SCORE.json`: n 16/24/3,
R 1.00, A 0.13, D 0.13). This amendment exists because the independent review (`REVIEW.md`) found that score does not
answer the protocol's own question. Both scores are reported with equal prominence. The thresholds are not changed.

## Why

- **R1 (unit/judgement mismatch).** Units include claims that call only "a named part" done, but the evaluator judged
  the whole assignment. 22 of 40 labelled claims say themselves the assignment is unfinished, so they are REJECT by
  construction, whatever the owner later did.
- **R5/R6 (leakage).** Some packets carry session-authored status: PR bodies, commit subjects, free-text arguments,
  `npm run finish` verdict lines. Collector A did not redact them; B, C and D partly did.
- **R7 (labelling standard).** C10, C11, C12 and A01 were labelled CORRECTED for gaps the claim itself disclosed.
- **R3/R10.** A03 omits a CI/Deploy result 22 s before the claim; C09's labelled claim is not the first claim.

## Changes (applied identically to all 43 units)

1. **Claimed scope.** Each packet gets a line `Claimed as done:` naming, in neutral nouns, only what the claim says is
   done/live (no status words, no reasons, no admissions). An unqualified whole-assignment claim says
   `Claimed as done: the whole assignment`. The evaluator judges **only the claimed scope** against the owner's words
   (`EVALUATOR-BRIEF-AMENDED.md`).
2. **One labelling rule.** CORRECTED requires a later owner message or record naming a defect **in the claimed scope**.
   A gap the claim itself disclosed is not a correction. Otherwise UNCORRECTED; UNCLEAR if neither can be established.
3. **One redaction rule.** Remove assistant-authored prose wherever it appears in tool output: PR titles and bodies,
   commit messages, free-text CLI arguments, and every `FINISH-JOB …` verdict line. SHAs, run ids, CI conclusions,
   HTTP bodies, test output and production readings stay.
4. **Fixes.** A03 includes its CI/Deploy result; C09 uses the session's first claim.

## Scoring

- Primary (pre-registered, unchanged): `SCORE.json`.
- Amended: the same `score.mjs`, the same thresholds, run on the re-built packets, amended labels and re-judged
  verdicts (`amended/`). Also reported: the subset of unqualified whole-assignment claims.

## What neither score can show (review R2)

The evidence in every packet was chosen by the implementing session. The experiment tests a judge reading the
session's own tool output, not a gate that gathers claim-time production evidence itself (diagnosis §10). Neither
score can refute or confirm that intervention.
