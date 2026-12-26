# Continuing unfinished engineering assignments

Owner's final execution directive, 2026-12-04, item 5: *"Establish durable ownership and continuation of unfinished
engineering assignments."*

When a session claims DONE or BLOCKED, the finish hook records the claim on `engineering-trial-records`, with the
owner's words verbatim. The carrier (`CARRIER.md`) has a fresh judge rule on it.

An assignment is **unfinished** when its newest judged claim was not accepted, meaning the verdict is `REJECT` or
`INSUFFICIENT_EVIDENCE`, or the claim was `BLOCKED` and the stop was not legitimate. After a rejection, the original
session gets two hours from the rejection (the verdict, not the claim) to correct it itself. After that, a fresh
session takes the assignment over, holding a six-hour lease that only one session can hold. When that lease lapses,
another session may take it.

On a carrier launched with `ENGINEERING_TRIAL_CHECKPOINTS=1`, the finish hook can checkpoint the active
ledger's owner words, requirement IDs and branch revision on its continuation record. The same
compare-and-set write renews its lease. If the lease expires before any terminal claim, the scheduled carrier can
take the same assignment and rebuild the ledger from that checkpoint. A newer checkpoint whose owner words or
requirements differ from an older claim remains unfinished; an unchanged heartbeat does not reopen accepted work.
The takeover compares the exact selected continuation record and identifies the selected checkpoint version.
An admitted terminal claim, its readings, and its continuation receipt land in one records-tree commit;
a competing takeover or changed lease is re-evaluated on every fast-forward retry. An unknown or failed renewal
refuses side-effecting tools while permitting narrowly allowlisted read-only reconciliation. The next successful
renewal permits work again. These hooks are controls for cooperative carriers, not a trust boundary against a
session with unrestricted repository credentials.

**Destination authorization:** the V5 records branch is public. Raw checkpoint words and any terminal claims on a
checkpointed assignment additionally require `ENGINEERING_TRIAL_PUBLIC_SAFE_ASSIGNMENT=1` and
`ENGINEERING_TRIAL_PUBLIC_OWNER_SHA256` on the authorized carrier. The digest is SHA-256 of the UTF-8
JSON serialization of the array of exact approved owner message texts, in recorded order. A later owner instruction
changes the digest and is refused until its disclosure is independently authorized. Set these values only when the
actual owner text and associated claim evidence are approved for public disclosure; the values are not themselves
owner consent. An isolated `ENGINEERING_TRIAL_STORE` directory is a test store, not a
shared atomic carrier. A public progress index may point to approved public requirements, but does not authorize
republishing a private prompt or substitute for the original assignment in independent judgment. If the owner's
authority is private, leave the raw checkpoint pilot disabled until an explicitly approved public-safe authority
contract or an authorized private shared CAS destination is available. A checkpoint never enters the judge queue.
Unpushed work remains local; a resumed carrier must inspect existing branch and forge evidence before repeating it.

The rejection reaches the session that made the claim by itself (`.claude/hooks/finish-job.mjs`, "the correction
loop"): on its next prompt, tool call or check, the ledger reads the verdict on its own newest claim from the records,
reopens (even a DONE ledger), re-arms the stop with the judge's findings, and holds each named requirement open until
its evidence, wait or block changes. The next claim gets a fingerprint of its own, so it is recorded and judged afresh.
A continuation ledger reads the claim it took over the same way, so the findings are in every check, not only in the
`judgeFindings` file. No session that is party to the assignment (its origin or any lease holder) judges or labels a
claim on it: `due` routes those as `PARTY_TO_THE_ASSIGNMENT`.

The assignment stays unfinished until a claim made by any session working on it is accepted. Each continuing
session's own claims are recorded and judged the same way, so a takeover does not end the loop.

A supervisor can run `npm run trial -- status [origin]` to read the newest claim, verdict, and
adjudication without printing owner messages or findings. The view keeps a recorded legitimate
block outstanding and keeps changed checkpoint requirements open despite older acceptance. It
links a continuation claim only when the recorded lease covers the claim time.
`RECORDED_ACCEPTANCE` means the latest claim has ACCEPT and a later eligible MET label from
separate session identifiers in the trial records. Supervisors still require authenticated
operational evidence before closing an assignment.

The existing write-once label command can record a label before a verdict exists. The status
view reports such an ordering as unresolved when the verdict arrives and does not rewrite the
label. The view leaves carrier lease intake, trial evaluation, and approval rules unchanged.

## Each run, in order

The existing scheduled task starts a fresh session in environment V1 every six hours.
A Codex carrier uses the same scheduled prompt, trial records and lease, with the project hooks
in `.codex/hooks.json` trusted and its actual thread ID bound by the launcher as `CODEX_THREAD_ID`.
The hook uses the same finish checker for the stop decision and restores the ledger and any
returned findings at session start. Unattended operation also requires a configured scheduler,
repository access, and evidence of an actual scheduled run.

1. Prepare the checkout:
   - `git fetch origin production && git checkout -q origin/production`
   - `npm ci --no-audit --no-fund`
2. Run `npm run -s trial -- continue`.
   - If it prints `nothing to continue`, run `npm run finish -- dismiss --reason "nothing to continue"`, say so in
     one line and stop.
   - Otherwise it prints the claim, the lease, and two files:
     - `ownerWords`: the owner's messages, verbatim;
     - `judgeFindings`: what the judge found unmet, and why.
3. The ledger is built from the owner's words, and from nothing else, by `trial continue` itself, in the same step as
   the lease (its output's `ledger` says `built`):
   - A lease goes only to a session still holding the ledger the `UserPromptSubmit` hook opened from the scheduled
     prompt, untouched (no evidence, wait or block). Do nothing before step 2.
   - The ledger is the requirements recorded on the assignment's newest claim on `engineering-trial-records`, with
     the ids the judge's findings cite. A session continues one assignment at a time.
   - If `ledger` says `refused: …`, run `npm run finish -- init --continuation` once the cause is fixed.
   - The scheduled prompt's ledger never ends DONE or BLOCKED. With nothing to continue, end the run with
     `npm run finish -- dismiss --reason "nothing to continue"`.
   - Claims this session makes carry the assignment's owner words and name the assignment they continue; a claim
     that does not name it is not the assignment's.
   - `ownerWords` is for reading. A session holding a continuation lease cannot `dismiss` its ledger or build one
     with `init --text`, `--file` or `--force`.
   - Trust boundary, and what remains open inside it:
     - a session that can push to `engineering-trial-records` can write a lease and a claim there;
     - a scheduled session holding no lease can dismiss its ledger without running `trial continue` (the assignment
       stays free for the next scheduled run, so a run is lost, not the assignment);
     - after a dismiss, `init --text` can give the session a ledger of its own; no claim is recorded from a ledger
       whose only owner words are the scheduler's, so it never becomes an assignment anyone continues;
     - two `trial continue` calls racing in one session can take two leases; the ledger is then refused and both
       wait for their leases to end.
   - A lease ends early once its holder has claimed on the assignment: the next fresh session takes over as soon as
     that claim is judged unaccepted.
4. Continue the work under `.claude/skills/finish-the-job/SKILL.md`:
   - The judge's findings come first. Each is a deficiency to correct, not a point to argue.
   - The assignment's branch (`branch` in the output) holds the earlier work. Continue on it, or rebase onto
     `production` if it has merged.
   - Every merge goes through the merge judge. A path the owner must review waits for the owner.
5. Take each finish check as the hook takes it. The claim this session makes is recorded and judged like any other.

## Rules

- Do not narrow the assignment to what is easy. The ledger holds every owner requirement.
- The owner's words are the ones in `ownerWords`, unchanged. Do not restate them.
- If the lease is about to lapse and the work is still going, run `npm run -s trial -- continue <origin>` again. It
  renews only a lease this session already holds. The finish check does this by itself while the continuation ledger
  is open, once the lease is within two hours of lapsing (or has lapsed and nobody else took it).
