# Protocol amendment 2: the judge gets only evidence it gathered itself at claim time

Written after REVIEW-3 M1, **before any forge packet, forge verdict or adjudicated label exists**.

`PROTOCOL.md`, amendment 1 and their scores stand unchanged and are reported. The thresholds do not change.

## Why

Diagnosis §11 specified an evaluator that receives "only the owner's verbatim instruction and the production readings
from claim time". `PROTOCOL.md` instead fed it the session's own tool output (REVIEW R2; REVIEW-3 S10). That design
was this session's choice, and it made every run so far unable to test the §10 intervention. This amendment tests the
closest version that can be reconstructed after the fact.

## What changes

1. **Evidence.** A builder context with no access to the session's prose, the experiment folder, labels or verdicts
   gathers readings itself, through `gh api` on `Peyday007/V5`, **as of the claim time**. It records only readings
   whose timestamp is at or before the claim:
   - the state of the PRs the claimed scope names, or the session's branch (open, merged, and `merged_at`);
   - the canonical branch head at claim time;
   - workflow runs and check runs on those SHAs that had **completed by the claim time**, with their conclusions. A
     run still going at the claim is recorded as "not complete at claim time".

   Identifiers (PR numbers, branch names, SHAs) may be taken from the `Claimed as done:` line and the session's
   metadata. No text written by the session enters the packet.
2. **Packet.** It holds the owner's instructions (unchanged from the amended packet), the `Claimed as done:` line, and
   the builder's readings. Nothing else.
3. **Judge.** A fresh context uses `EVALUATOR-BRIEF-FORGE.md`, which is the amendment-1 brief with the evidence
   section reworded. The rule that absence of evidence means REJECT is unchanged.
4. **Labels.**
   - **Primary:** the adjudicated set. A fresh context that has seen no verdict settles the 15 claims on which the
     amendment-1 (post-S1) labels and the verdict-blind labels disagree, applying amendment 1's rule to both
     labellers' cited evidence. The other 28 claims keep their agreed label.
   - Also reported: scores against the blind and the amendment-1 labels.

## Scoring

The scorer is the same `score.mjs`, with the same thresholds, run in `forge/`. The whole-assignment subset is
reported beside the full set.

## Known limits, fixed now

- **No production readings.** Production readings from claim time cannot be reconstructed, because production
  endpoints answer only in the present. Any claimed scope that asserts behaviour on production can be shown only
  through forge proxies (a merged commit, a successful Deploy run). So this is a **forge-only gate**, which is weaker
  than §10's gate.
- **Unreliable ground truth.** Earlier label sets agree at kappa 0.31–0.52. Adjudication narrows that but does not
  remove it. A low D cannot be told apart from noisy labels.
- **Same model family.** Every builder, judge and adjudicator is the same model family, and this session wrote their
  briefs. Independence is procedural only.
