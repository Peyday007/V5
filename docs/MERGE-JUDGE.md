# Asking the merge judge for a judgment

The merge judge (`.github/workflows/merge-judge.yml`) reviews every open pull request into `production` whose
current head it has not yet reviewed. Each push to a pull request asks for that judgment by itself:
`Postgres (impacted)` (`.github/workflows/postgres-impacted.yml`) dispatches the judge for the new head. The
15-minute schedule and `pull_request_target` are backstops only: this repository's schedules fire rarely, and its
`pull_request_target` runs fail at startup. A head whose only reviews say "Not judged" is judged again, up to three
times.

To ask for a judgment of one pull request now:

```bash
gh workflow run merge-judge.yml --ref production -f pr=<number>
```

Over the API, which is what a session uses:

```bash
gh api -X POST repos/Peyday007/V5/actions/workflows/merge-judge.yml/dispatches -f ref=production -f 'inputs[pr]=<number>'
```

Dispatching only asks for a judgment. The judge reads `docs/engineering-trial/MERGE-JUDGE-BRIEF.md` as `production`
has it, and posts its review as the judge account. A pull request that touches a path `.github/CODEOWNERS` gives to
the owner alone is never approved by the judge: it waits for the owner's review.
