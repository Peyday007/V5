# Engineering claim trial: the unattended carrier

A scheduled task starts a fresh cloud session on this repository every few hours. That session does the trial's
pending work and records it on the `engineering-trial-records` branch with a `git push` (`gitStore`; GitHub's write
APIs are refused through the session proxy). It is the trial's
carrier. It works when no conversation is open, and it is not the session whose claims it judges.

The owner authorized the trial on 2026-12-03 at 12:54Z (owner item 1). Writing records to the data branch is part of
that authorization. Nothing here merges, deploys, or changes production.

## Each run, in order

1. Prepare the checkout:
   - `git fetch origin production && git checkout -q origin/production`
   - `npm ci --no-audit --no-fund` (skip it if `node_modules` exists)
2. `npm run -s trial -- due`. This prints `{ "verdict": [ids…], "label": [ids…], "routed": [...] }`, assigned to this
   session: it never lists a claim this session made, nor a label on a verdict this session formed. Those are under
   `routed`, and are the labeler's (`LABELER.md`) — leave them; name them in the end line. A claim on an assignment
   this session is party to (its origin, or a continuation lease it held) is routed too (`PARTY_TO_THE_ASSIGNMENT`).
3. For each id under `verdict`, oldest first, at most 4 per run:
   1. Readings are taken at the claim. Only if `claims/<id>/readings.json` is missing or empty (`[]`), run `npm run -s trial -- readings <id>`
      (it refuses to replace them).
   2. Start **one fresh subagent** (the Agent tool, `general-purpose`). Its prompt is only this:
      "Follow docs/engineering-trial/JUDGE-BRIEF.md for claim `<id>`."
      Do not add a summary, an opinion, or anything about the claim.
   3. When it returns, confirm with `npm run -s trial -- due` that the id has left `verdict`.
4. For each id under `label`, at most 4 per run: start **one fresh subagent** whose prompt is only:
   "Follow docs/engineering-trial/ADJUDICATOR-BRIEF.md for claim `<id>`."
   A label on a verdict this session formed is never listed here: the label must come from another session, and
   `due` routes it to the labeler.
5. Print `npm run -s trial -- score`. End with one line: how many verdicts and labels this run recorded, and anything
   that failed with its exact error.

## Rules

- **Do no other work.** Open no PR, push no branch, and make no commit to the code base.
- **If a subagent's verdict or label command is refused,** pass the refusal back to that same subagent (SendMessage)
  once. If it is refused again, leave the claim for the next run and report it.
- **When nothing is due,** say so in one line and stop.
