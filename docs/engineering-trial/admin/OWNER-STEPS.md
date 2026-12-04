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
2. Store it in the **`production` environment**, not at repository level. At repository level, a session's
   workflow could read it. Either:
   - on https://github.com/Peyday007/V5/settings/environments → `production` → **Add environment secret**, named
     `SECRETS_ADMIN_TOKEN`; or
   - on your computer: `gh secret set SECRETS_ADMIN_TOKEN --env production --repo Peyday007/V5` (paste the token when
     asked).
3. Straight away, open https://github.com/Peyday007/V5/actions/workflows/secrets-to-environment.yml and choose **Run workflow**.
   Keep the branch `production` and "delete the repository-level copies" ticked.
   - The run copies every secret's value into the environment.
   - It checks that each one arrived, and deletes nothing if any did not.
   - It then deletes the repository-level copies, and then `SECRETS_ADMIN_TOKEN`.
   - No value is printed.
   - If it warns about secrets that no workflow uses, it cannot read them, but a session's workflow could. Delete them
     on https://github.com/Peyday007/V5/settings/secrets/actions. Nothing outside Actions uses an Actions secret.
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

1. Sign out of GitHub, or use a private window. Create an account at https://github.com/signup named
   **`brain-merge-judge`**, with an email address you control.
   - If that name is taken, pick another and change `@brain-merge-judge` on the first rule line of
     `.github/CODEOWNERS` to it. Do this in the GitHub web editor, on `production`, before step 3.
2. As `Peyday007`, open https://github.com/Peyday007/V5/settings/access → **Add people** → add the new account.
3. As the new account, accept at https://github.com/Peyday007/V5/invitations.
4. Still as the new account, create a **classic** token at https://github.com/settings/tokens/new:
   - **Scope:** `public_repo` only.
   - **Expiration:** 1 year. When it expires, nothing can merge until you replace it. Make the replacement the same
     way and store it under the same name.
   - A fine-grained token cannot reach a repository owned by another user, which is why this one is classic.
   - `public_repo` is enough while the repository is public. If you ever make it private, the token needs `repo`.
5. As `Peyday007`, store the token **in the environment, not the repository**. Either:
   - on https://github.com/Peyday007/V5/settings/environments → `production` → **Add environment secret**, named
     `MERGE_JUDGE_TOKEN`; or
   - `gh secret set MERGE_JUDGE_TOKEN --env production --repo Peyday007/V5`.

6. Open https://github.com/Peyday007/V5/settings/actions → **Workflow permissions**. Make sure **"Allow GitHub
   Actions to create and approve pull requests"** is **unticked**. It is unticked today, which is why Factory's
   revert pull requests are refused. If it were ticked, a workflow a session wrote could approve its own pull request.

7. Give the judge a model to think with. On 2026-12-04 the `Integrations` run reported
   `HAS_CLAUDE_CODE_OAUTH_TOKEN: false`, so this secret does not exist and the judge cannot judge. On your computer:
   - `claude setup-token` (sign in as the Claude account whose plan should pay for judging; it prints a token
     beginning `sk-ant-oat01-`).
   - `gh secret set CLAUDE_CODE_OAUTH_TOKEN --env production --repo Peyday007/V5` and paste it.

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
- Every other path needs the approval of the merge judge (or you): `.github/CODEOWNERS` names the judge as code
  owner of every path. A session's own approval, or one from `github-actions[bot]`, does not count.
- An approval is dismissed when new commits are pushed.
- No force-push and no deletion.
- **One bypass:** a repository admin (you) may merge a pull request past the rules. You cannot approve your own pull
  request, so without this an owner-authored change to an owned path could never merge, and there would be no
  emergency path when production is broken. The bypass covers pull requests only: no one pushes to `production`
  directly. Step 4 keeps sessions from holding admin credentials.

What the records ruleset enforces on `engineering-trial-records`:
- No deletion and no force-push.
- It does not stop an ordinary new commit, so a session can still write a false trial verdict.
- The verdicts that decide merges are the merge judge's GitHub reviews. Only the judge's account can post those, and
  sessions cannot hold its token. The trial's records only measure.

**Session check afterwards:**
- A direct push to `production` is refused.
- A docs-only pull request merges after the judge approves it.
- A pull request that touches `.claude/hooks/` waits for you.

## Step 4 — Make sure no session keeps your administrator access

1. Open https://github.com/settings/apps/authorizations. Under **Claude**, choose **Revoke**.
   - Any token a session obtained as `Peyday007` before you switched the connection stops working.
   - Sessions you start from now on use `crashdummybot`.
2. Open https://github.com/settings/installations → **Claude** → **Configure**, and read the permissions it shows.
   - This is a check only; you cannot change an app's permissions here.
   - If they include *Administration* or *Secrets*, tell a session. Leave the repository access as it is.
3. Under **Personal access tokens** (classic and fine-grained), revoke any token you made for a Claude session.
   GitHub must never hold an admin token where a session can use it.

**Session check afterwards:** sessions already run as `crashdummybot` (`admin: false`). What the revocation removes,
a token minted earlier as you, cannot be listed from a session. So the check is the one that matters: with the
rulesets on, a session's direct push to `production`, and its merge without the judge, are refused.

---

**After step 4, nothing more is needed from you** to keep this enforcement running. The one exception: approving a
pull request that changes a code-owned path. The merge judge refuses those by design.
