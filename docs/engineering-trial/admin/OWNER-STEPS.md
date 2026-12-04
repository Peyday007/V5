# Everything that needs the owner's administrative authority — one list (2026-12-04)

Governing message: the owner's final execution directive, 2026-12-04T05:23:51Z.

**Already done and checked; no action needed:**
- **Sessions act as `crashdummybot`.** From a session, `gh api user` returns `crashdummybot`, and its permissions on
  `Peyday007/V5` are `admin: false, maintain: false, push: true`.
- **Environment V1 has the repository.** The 06:23Z carrier run cloned `Peyday007/V5` in V1.

Do the steps in this order. Steps 1–3 take about 20 minutes together. After each step, the session checks the
result itself, so you have nothing to verify.

---

## Step 1 — Move every Actions secret into the `production` environment

Until you do this, a session can read every secret by pushing a workflow on its own branch.

1. Create a one-time token at https://github.com/settings/personal-access-tokens/new:
   - **Fine-grained token.**
   - **Repository access:** Only select repositories → `Peyday007/V5`.
   - **Repository permissions:** Secrets → *Read and write*; Environments → *Read and write*.
   - **Expiration:** 7 days.
2. Store it as a repository secret named `SECRETS_ADMIN_TOKEN`. Either:
   - on https://github.com/Peyday007/V5/settings/secrets/actions/new; or
   - on your computer: `gh secret set SECRETS_ADMIN_TOKEN --repo Peyday007/V5` (paste the token when asked).
3. Open https://github.com/Peyday007/V5/actions/workflows/secrets-to-environment.yml and choose **Run workflow**.
   Keep the branch `production` and "delete the repository-level copies" ticked.
   - The run copies every secret's value into the environment.
   - It checks that each one arrived, and deletes nothing if any did not.
   - It then deletes the repository-level copies, `SECRETS_ADMIN_TOKEN` last.
   - No value is printed.
   - If it warns about secrets that no workflow uses, it cannot read them. Delete them on
     https://github.com/Peyday007/V5/settings/secrets/actions, unless something outside Actions still needs them.
4. Revoke the token at https://github.com/settings/personal-access-tokens.
5. Do **not** change the environment's **Deployment branches and tags** rule. It must stay a *selected-branch* rule
   naming only `production`, which is how the session found it.
   - "Protected branches only" would let the session-writable `engineering-trial-records` branch into the
     environment once step 3 protects that branch.

**Session checks afterwards:**
- `gh api repos/Peyday007/V5/actions/secrets --jq .total_count` returns `0`.
- Deploy still releases.

## Step 2 — Create the merge judge's account

Every merge into `production` will need one approving review from someone other than the author. Sessions cannot
approve their own pull requests. `.github/workflows/merge-judge.yml` judges each pull request in a fresh model
context and approves or requests changes **as this account**. Its token lives only in the `production` environment,
so no session can use it.

1. Sign out of GitHub, or use a private window. Create an account at https://github.com/signup, for example
   `brain-merge-judge`, with an email address you control.
2. As `Peyday007`, open https://github.com/Peyday007/V5/settings/access → **Add people** → add the new account.
3. As the new account, accept at https://github.com/Peyday007/V5/invitations.
4. Still as the new account, create a **classic** token at https://github.com/settings/tokens/new:
   - **Scope:** `public_repo` only.
   - **Expiration:** 1 year.
   - A fine-grained token cannot reach a repository owned by another user, which is why this one is classic.
5. As `Peyday007`, store the token **in the environment, not the repository**. Either:
   - on https://github.com/Peyday007/V5/settings/environments → `production` → **Add environment secret**, named
     `MERGE_JUDGE_TOKEN`; or
   - `gh secret set MERGE_JUDGE_TOKEN --env production --repo Peyday007/V5`.

**Session check afterwards:** the next pull request receives a review from the new account.

## Step 3 — Turn on the two rulesets

Do this after the session reports step 2's first judge review. If you turn them on earlier, nothing can merge.

Run these on your computer, signed in to `gh` as `Peyday007`, from a checkout of `production`:

```bash
gh api -X POST repos/Peyday007/V5/rulesets --input docs/engineering-trial/admin/ruleset-production.json
gh api -X POST repos/Peyday007/V5/rulesets --input docs/engineering-trial/admin/ruleset-records.json
gh api repos/Peyday007/V5/rulesets --jq '.[] | [.id, .name, .enforcement] | @tsv'   # two active rulesets
```

What the `production` ruleset enforces:
- Changes arrive only by pull request.
- Every pull request needs **one approval from someone other than the last pusher**: the merge judge.
- On the code-owned paths in `.github/CODEOWNERS`, the approval must be **yours**. The judge never approves those
  paths, so a session cannot weaken the judge, the rules or the verdicts.
  - Owned paths: the hooks, workflows, the trial, the intent registry, the verification scripts, the credential
    commands, and the dependency and deploy files.
- An approval is dismissed when new commits are pushed.
- No force-push, no deletion, and **no bypass actors**, so admins are bound too.

What the records ruleset enforces on `engineering-trial-records`:
- No deletion and no force-push.
- It does not stop an ordinary new commit. A forged record is still possible, which the trial's caveat states.
- The binding check is the merge judge, not the trial.

**Session check afterwards:**
- A direct push to `production` is refused.
- A docs-only pull request merges after the judge approves it.
- A pull request that touches `.claude/hooks/` waits for you.

## Step 4 — Make sure no session keeps your administrator access

1. Open https://github.com/settings/apps/authorizations. Under **Claude**, choose **Revoke**.
   - Any token a session obtained as `Peyday007` before you switched the connection stops working.
   - Sessions you start from now on use `crashdummybot`.
2. Open https://github.com/settings/installations → **Claude** → **Configure**. Check that the repository-access
   permissions do **not** include *Administration* or *Secrets*.
3. Under **Personal access tokens** (classic and fine-grained), revoke any token you made for a Claude session.
   GitHub must never hold an admin token where a session can use it.

**Session check afterwards:** from a session, these admin-only reads are refused:
- `gh api repos/Peyday007/V5/hooks`
- `gh api repos/Peyday007/V5/actions/secrets`

---

**After step 4, nothing more is needed from you** to keep this enforcement running. The one exception: approving a
pull request that changes a code-owned path. The merge judge refuses those by design.
