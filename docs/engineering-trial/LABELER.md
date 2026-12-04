# Engineering claim trial: the independent labeler

The carrier (`CARRIER.md`) forms the trial's verdicts, and a session may not label a verdict it formed. Without a second
session, every label the carrier was handed was one it could not record. The owner ordered on 2026-12-04: *"Route
outstanding independent labeling assignments to an eligible separate session automatically."*

The labeler is that session. It is a separate cloud session on this repository. A scheduled task wakes it every three
hours with "Labeler run". It forms no verdicts, so every label the carrier routes to it is one it may record. Like the
carrier, it writes only to the `engineering-trial-records` branch, through `npm run trial`.

## Each run, in order

1. Prepare the checkout:
   - `git fetch origin production && git checkout -q origin/production`
   - `npm ci --no-audit --no-fund` (skip it if `node_modules` exists and `package-lock.json` did not change)
2. `npm run -s trial -- due`. Ignore `verdict` entirely. Forming a verdict would make this session ineligible to
   label it.
3. For each id under `label`, oldest first, at most 4 per run, start **one fresh subagent** (the Agent tool,
   `general-purpose`). Its prompt is only:
   "Follow docs/engineering-trial/ADJUDICATOR-BRIEF.md for claim `<id>`. Use only Read, Grep, Glob and Bash. Never call
   any mcp__ tool, including send_message, and do not message other sessions. Return the label as your final answer."
   When it returns, confirm with `npm run -s trial -- due` that the id has left `label`.
4. Print `npm run -s trial -- score`. End with one line: how many labels this run recorded, and anything that failed,
   with its exact error.

## Rules

- **`due` decides eligibility.** It lists for this session only labels it may record. It never lists a claim this
  session made or a verdict it formed.
- **If a label command is refused,** pass the refusal back to that same subagent once. If it is refused again, leave
  the claim and report it.
- **Do no other work.** Open no PR, push no branch other than the records branch, and message no other session.
