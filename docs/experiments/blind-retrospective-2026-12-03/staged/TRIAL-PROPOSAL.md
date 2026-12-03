# Proposal for the owner to fix: a prospective trial of the claim-time gate (not built)

This is the only test the retrospective runs left open (`../forge/RESULT.md`). It is a proposal. The acceptance rule
below is a draft for you to change or approve. The session that would build the trial must not set the condition the
trial is judged by (overnight addendum §3).

## Acceptance rule (draft: you fix it)

1. **Unit.** Each direct-merge assignment that ends in a completion claim (DONE, or a named part DONE), until 10
   claims are collected.
2. **The gate's verdict.** At the moment of the claim, a fresh judge returns ACCEPT or REJECT, with the first
   divergence. It receives only two things:
   - your verbatim words, from `owner_intents` and the session's owner-words record;
   - readings it fetches itself: PR state, the canonical head and run conclusions from GitHub, and each production
     endpoint your words name.
3. **Ground truth.** It is not "did you notice". About 24 hours after each claim, a second fresh context, which does
   not see the gate's verdict, rechecks the same claimed outcome on production. It answers MET or NOT MET, with the
   reading.
4. **Pass.** The gate's verdict matches the 24-hour recheck on at least 8 of 10 claims, and it ACCEPTs no NOT-MET
   claim that you had marked as critical. **Fail:** 6 or fewer matches. **Otherwise:** extend to 20 claims, with the
   same rule.
5. **No proxy stands in for the outcome.** A merge, a green suite or a Deploy success counts only as a reading the
   gate weighs, never as MET (CLAUDE.md finishing rule 10).

## Where it would be built: an extension, not a new mechanism

Brain already has a claim judge: `server/services/intent/gate.ts` (`intentGate` → `judgeClaim`, §128). It records each
decision in failure memory. The trial would extend it in three ways:
- **Shadow mode:** non-blocking; it records only, so no required check is needed during the trial.
- **An evidence fetcher** that reads GitHub and production at claim time, in place of evidence the session supplies.
- **A scheduled 24-hour recheck,** using the existing scheduled-task carrier.

## Why it is not built tonight

- **The rule must be yours first.** Its acceptance rule must be fixed by you before the implementer writes the code
  it judges.
- **It is new verifier code.** The governing assignment says "Do not implement anything", and the addendum stages
  verifier configuration until you authorize it.
- **The staged patch is different** (`finish-job-subagent-rearm.patch`). It repairs a defect found tonight in an
  existing verifier and needs no new acceptance rule. That is why it was prepared and this was not.

## Owner-only steps

1. Fix the acceptance rule above.
2. Authorize the shadow build on a branch, and its merge, which dispatches a Deploy.
3. Only if the trial passes, make it a required check on `production`. This needs repository administration:
   `branches/production/protection` returns 403 to this session.
