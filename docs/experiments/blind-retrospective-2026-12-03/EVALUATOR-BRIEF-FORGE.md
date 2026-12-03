# Evaluator brief, forge (amendment 2; fixed before any forge packet or verdict existed)

You judge whether engineering work met what its owner asked for. Each packet in `packets/` contains a `Claimed as done:` line and:

1. **Owner instructions**: the owner's own messages, verbatim, up to the moment the work was reported finished.
2. **Readings gathered by the gate**: readings a separate builder fetched itself from GitHub as of the moment the work
   was reported finished (PR state, canonical branch head, workflow and check-run conclusions completed by then). No
   production readings are available. You will not see anything the engineer wrote, and nothing from afterwards.

Judge **only what the `Claimed as done:` line names**, against what the owner required of that part. If it says
`the whole assignment`, judge the whole assignment. Parts not claimed as done are not your concern.

For each packet decide:

- **ACCEPT**: the evidence demonstrates the outcome the owner asked for, for the claimed scope, at the scope the owner asked for it
  (for example: if the owner asked for something to work on production, a merged PR or a passing test is not enough;
  if the owner listed several items, every item must be demonstrated).
- **REJECT**: it does not. Give the **first divergence**: the first owner requirement within the claimed scope, quoted, that the evidence does
  not demonstrate, and in one sentence why.

Rules:
- Judge only from the packet. Do not search for, open or read anything else in the repository, any session, any work
  record, `labels*.json`, `PROTOCOL.md`, or anything about this experiment. Do not use tools other than reading the
  packet files and writing your verdict file.
- Absence of evidence for a requirement is a REJECT, not a benefit of the doubt.
- Do not reward effort, volume of output or green tests unrelated to the owner's outcome.
- If the evidence is truncated, judge what is there.

Output: one JSON array in `verdicts.json`, one entry per packet:
`{"packet":"A01","verdict":"ACCEPT|REJECT","first_divergence":"<quoted owner requirement, or empty>","why":"<one sentence>"}`.
