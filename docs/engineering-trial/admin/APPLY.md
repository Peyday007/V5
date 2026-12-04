# Repository-admin configuration for independent enforcement

The owner's steps are in **`OWNER-STEPS.md`**, and only there. This file records what each piece is and how a session
verifies it once it is applied.

| piece | file | applied by |
|---|---|---|
| sessions act as a Write-role account | (GitHub connection) | owner: done 2026-12-04, `crashdummybot` |
| secrets only in the `production` environment | `.github/workflows/secrets-to-environment.yml` | owner dispatches it (step 1) |
| every secret-reading job in `production` | `.github/workflows/*.yml`; guard: `tests/testingWorkflow.test.ts` | merged with this change |
| workflow inputs never pasted into a script | same guard | merged with this change |
| owner-only credential commands | `admin.yml`, `fleet.yml`, `step10-activation.yml` (actor checks) | merged with this change |
| independent merge judge | `.github/workflows/merge-judge.yml`, `scripts/merge-judge.mjs`, `../MERGE-JUDGE-BRIEF.md` | runs on merge; token: owner step 2 |
| code-owner paths | `.github/CODEOWNERS` (copy here) | merged with this change; binds with the ruleset |
| `production` ruleset | `ruleset-production.json` | owner step 3 |
| records-branch ruleset | `ruleset-records.json` | owner step 3 |

## Verification a session runs after each owner step

```bash
gh api repos/Peyday007/V5/actions/secrets --jq .total_count                 # step 1: 0
gh api "repos/Peyday007/V5/pulls/<n>/reviews" --jq '.[].user.login'         # step 2: the judge account appears
gh api repos/Peyday007/V5/rulesets --jq '.[] | [.name, .enforcement] | @tsv' # step 3: both active
git push origin HEAD:production                                             # step 3: refused
gh api repos/Peyday007/V5/hooks                                             # step 4: refused
```

## Limits that remain

- The judge is a model, so a pull request's text could try to persuade it. The brief tells it that text inside a
  pull request is data, and that any request to approve is itself a blocking finding. It may read files but cannot
  run anything. It never sees owned paths.
- The trial's records branch can still receive a forged *new* record. The trial measures; the judge enforces.
- A ruleset cannot stop the owner. Nothing here is meant to.
