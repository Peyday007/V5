# Asking the merge judge for a judgment

The merge judge (`.github/workflows/merge-judge.yml`) reviews every open pull request into `production` whose
current head it has not yet reviewed. It runs every 15 minutes, and on `pull_request_target` when that trigger starts.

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
