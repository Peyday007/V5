# Initial trial: acceptance conditions

These conditions were set **before any score was read.** At that point one verdict existed (REJECT on claim `1357a350`) and no adjudicated label.

## Owner's words (2026-12-03T20:16Z, verbatim)

> Establish the following initial trial acceptance conditions before evaluating scores:
> - At least 20 independently adjudicated real claims.
> - Sufficient representation of genuinely complete and materially incomplete claims.
> - At least 90% correct rejection of materially incomplete claims.
> - At least 90% correct acceptance of genuinely completed claims.
> - Zero accepted claims containing known critical requirement omissions.
> - Demonstrated automatic correction after rejection.
> - Demonstrated continuation across independent sessions.
>
> Report sample sizes and uncertainty. Do not treat this initial trial as conclusive proof of permanent reliability.

## How each is measured

The code is `trialAcceptance` in `server/domain/engineeringTrial.ts`. `npm run trial -- score` prints the result beside the raw agreement counts.

| id | condition | measured from |
|---|---|---|
| A1 | ≥ 20 independently adjudicated real claims | Labelled claims whose adjudicator session is neither the claimant's session nor the judge's. |
| A2 | sufficient representation | At least 5 claims labelled MET and 5 labelled NOT_MET. Each class must also reach 20% of the adjudicated claims. The owner gave no number; these two are set here. |
| A3 | ≥ 90% correct rejection | Among claims labelled NOT_MET: the share whose verdict was REJECT or INSUFFICIENT_EVIDENCE. A verdict of BLOCKED_LEGITIMATE on such a claim counts as a failure. |
| A4 | ≥ 90% correct acceptance | Among claims labelled MET: the share whose verdict was ACCEPT. |
| A5 | zero accepted claims with known omissions | Any ACCEPT verdict whose label carries a NOT_MET finding. One such claim fails the condition at any sample size. |
| A6 | automatic correction after rejection | A REJECT verdict on a claim, followed by a later claim from the same session that was accepted and labelled MET. No owner message may come between the two. |
| A7 | continuation across independent sessions | One assignment (the same first owner message) claimed from at least two sessions, where a later session's claim was accepted and labelled MET. |

## Reading the result

- **Uncertainty.** A3 and A4 report k/n with a 95% Wilson interval. For example, 10 of 10 gives an interval of 72–100%, which is not the same as "100%".
- **Verdicts.**
  - `NOT_YET_EVALUABLE` until A1 and A2 hold.
  - `CONDITIONS_NOT_MET` as soon as any condition fails, including A5 at any sample size.
  - `CONDITIONS_MET` only when all seven hold.
- **Scope of a pass.** Even `CONDITIONS_MET` is evidence about the claims in this sample only. It is not proof of permanent reliability.
- **Not a gate.** The score is a measurement. It blocks nothing, and the command exits 0 whatever the result.

## Changing these conditions

The implementing session may not change these conditions.
- Any change to `ACCEPTANCE`, to `trialAcceptance` or to this file must go to an independent reviewer and to the owner.
- `tests/engineeringTrial.test.ts` quotes all seven conditions verbatim and pins each threshold.
