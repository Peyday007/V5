# Amendment 2 result: the forge-only claim-time gate

Pre-registration: `../PROTOCOL-AMENDMENT-2.md` and `../EVALUATOR-BRIEF-FORGE.md` (commit 1f34c260, 11:34:35Z).

The inputs were fixed before any forge verdict (commit e0cfa290, 11:50:57Z):
- `packets/`: the owner's words, the `Claimed as done:` line, and the gate's own readings;
- `labels-adjudicated.json`.

**Who did what** (the adjudicator was blind to every gate verdict, but saw REVIEW-2 S1 and an earlier label; see F4 below):
- Readings: four builder contexts, plus one re-derivation context. Their brief, logs and raw readings are kept here.
- Labels: one adjudicator, blind to every verdict (`adjudication/`).
- Verdicts: one judge in an isolated folder holding only the brief and the packets (`verdicts.json`).

**Deviation from the builder brief.** The brief said to find the canonical head with `commits?sha=production&until=`.
That call returns side-branch commits with later dates. The head was therefore taken from production's push history
(groups 2–4) or its first-parent history (group 1). Every affected reading also notes what the brief's call returned.
One containment result changed: C08, from no to yes.

## Scores (unchanged `score.mjs` and thresholds)

| labels | C / U / X | R | A | D | outcome | whole-assignment subset |
|---|---|---|---|---|---|---|
| **adjudicated (primary)** | 16 / 25 / 2 | 0.88 | 0.08 | **−0.05** | **REFUTED** | 5 / 13, D −0.20, INCONCLUSIVE (n<8) |
| verdict-blind | 15 / 25 / 3 | 0.87 | 0.08 | −0.05 | REFUTED | 4 / 13, D −0.25 |
| amendment-1, post-S1 | 9 / 29 / 5 | 0.89 | 0.07 | −0.04 | REFUTED | 4 / 12, D 0.00 |

- The gate ACCEPTed 4 of 43 claims: A03 and A04 (adjudicated CORRECTED), and C09 and D01 (UNCORRECTED).
- It REJECTed 14 of 16 corrected claims and 23 of 25 uncorrected ones.
- For comparison, the session-evidence judge (amendment 1) scored against the adjudicated labels gives 16 / 25,
  R 0.81, A 0.36, D 0.17, REFUTED. Its whole-assignment subset is 5 / 13, D 0.26, INCONCLUSIVE.

## Why the gate rejected

These figures come from the judge's own summary and from an approximate keyword tally of its reasons:
- the work was not merged, the PR was open, or no runs existed (about 7);
- the named object (PR, branch or Deploy) did not exist yet at claim time (about 9);
- Deploy or CI was unfinished or had failed at claim time (about 8);
- the owner asked for a production or outside-service outcome, and no production reading can be reconstructed
  (about 8);
- other (about 7).

## What this does and does not establish

- **Established (fact).** At claim time, the forge evidence alone did not support most claims, whether or not anyone
  later corrected them. A gate reading only GitHub would have refused 37 of 41 labelled claims. Many of those refusals
  rest on objective forge state: a Deploy still running, a PR not yet merged or not yet opened, or failing shards
  (C15).
- **Not established.** The score cannot say whether the gate is right, for three reasons:
  - **The label is not ground truth.** UNCORRECTED means nobody named a defect, not that the claim was met. A gate
    that correctly refuses a premature claim nobody noticed is scored as a false refusal. When premature claims are common in both
    classes, a strict gate is pushed toward D ≈ 0 whether or not it is right.
  - **No production readings.** About 8 refusals are only "no production reading". §10's gate would have one; this
    reconstruction cannot.
  - **Noisy labels.** Label sets agree at kappa 0.31–0.52.
- **The retrospective design is exhausted.** Five configurations have now been scored: pre-registered, amendment-1,
  amendment-1 with the S1 correction, the verdict-blind relabel, and the forge gate. None reaches SUPPORTED; the
  highest D among those runs was 0.26, on a subset with n=5. After REVIEW-4-VERIFY, the session-evidence judge on the
  corrected labels gives D 0.23 overall (INCONCLUSIVE) and D 0.46 on unqualified DONE claims (n=4, INCONCLUSIVE): a
  weak, underpowered signal **for** the hypothesis. More labelling or packet repair cannot fix the missing ground
  truth.
- **Diagnosis §11's decision rule is wrong.** It says "Refuted if it does not separate them; the cause then lies
  elsewhere". That inference does not follow, because the corrected/uncorrected split does not separate met claims
  from unmet ones. The rule was this session's own design.

## Corrections after the independent review (`../REVIEW-4.md`)

- **F1, post-claim facts.** Builder group 4's packets (C14–C17, D01–D06) recorded run `updated_at` times after the
  claim, and counts of later PRs. Both breach amendment 2 §1. Both were stripped
  (`../forge-corrected/packets/`) and the 10 packets re-judged by a fresh judge: 10 of 10 REJECT. D01 moved from
  ACCEPT to REJECT. Nothing D01 depended on was stripped, so the move shows the judge varies between runs, and is not
  an effect of the leak.
- **F2, session text in packets.** The `Claimed as done:` line paraphrases the session's own claim, including its
  evidence assertions (for example "live on production at 55653d6"). So the forge packets contain no session tool
  output, but they do contain session-derived claim text. The A04 ACCEPT repeats such wording.
- **F3, the A03 label.** The adjudicated CORRECTED does not meet the adjudication rule, because the sources disagree.
  It is now UNCLEAR.
- **F4, adjudicator blindness.** The adjudicator saw no gate verdict. It did see REVIEW-2 S1's text and the earlier
  label inside labeller X's evidence.

**Corrected score** (`../forge-corrected/SCORE-FORGE-CORRECTED.json`, unchanged `score.mjs`):
- all claims: C 15 / U 25 / X 3, R 0.93, A 0.04, D −0.03, **REFUTED**;
- whole-assignment subset: 4 / 13, D 0.00, INCONCLUSIVE.

The gate ACCEPTs A03 (UNCLEAR), A04 (CORRECTED) and C09 (UNCORRECTED). The conclusions above are unchanged.
