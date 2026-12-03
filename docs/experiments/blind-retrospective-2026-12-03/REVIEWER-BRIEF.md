# Independent reviewer brief (fixed before any verdict existed)

You are reviewing an experiment you did not run. Read, in this order: `OWNER-ADDENDUM.md`, the owner's original
assignment quoted in `../../ENGINEERING-PROCESS-DIAGNOSIS-2026-12-03.md` (question 11), `PROTOCOL.md`,
`EVALUATOR-BRIEF.md`, then every file in `packets/`, `labels-*.json`, `exclusions-*.json`, `verdicts.json`, and the
output of `node score.mjs`. Do **not** read `WORK-RECORD.md` or any summary written by the session that ran it.

You may open the source sessions (`list_events`) and repository records to check a label or a packet.

Find, with the packet id and the exact evidence:

1. **Leakage**: any packet text that is assistant prose, a completion claim, a session title or summary, or a fact
   from after the claim turn.
2. **Mislabelling**: a CORRECTED label with no owner correction or refuting record about the same objective, or an
   UNCORRECTED label where one exists.
3. **Cherry-picking**: sessions in the frame excluded for reasons not listed in the protocol, or excluded after
   their outcome was known.
4. **Protocol drift**: any difference between what `PROTOCOL.md` fixed and what was done (thresholds, units, packet
   construction, scoring in `score.mjs`).
5. **Unsupported conclusions**: anything the result is being used to claim that the experiment cannot show.

Write `REVIEW.md`: one finding per entry, `{severity: blocks-score | affects-score | note, packet/file, evidence,
correction required}`. If you find nothing in a category, say what you checked. Agreement with the session is not
your job; finding what it got wrong is.
