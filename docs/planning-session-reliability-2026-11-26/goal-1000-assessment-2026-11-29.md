# $1,000 goal: financial-success assessment (2026-11-29)

**Result: No qualifying plan established.**

- **Goal:** `wst_2e937999ee3e4a83a7bb`, project Cash Mode 2.
- **Owner's words:** "Collect $10,000 in customer payments within 30 days. Maximum TOTAL spending: $1,000, including payment-processing fees and expenses paid from customer proceeds. Maximum cumulative spending before paid proof of demand: $300. No physical work or routine selling and fulfillment assigned to me."
- **Brain read the goal as:** amount 10000, capitalCeiling 1000, beforeProof 300, nothing unread.

## The standard applied

A plan is finished only when Brain's own financial acceptance (`judgeAcceptance`, §95) gives a defensible probability of at least 0.9 (`RECOMMENDATION_POLICY.requiredProbability`) for the exact revision. This is enforced on the publishing path by `financialQualification` (PR #1381).

A defensible probability is one of three things:
- money already collected;
- a model in which every input is measured;
- Brain's own record of how its accepted plans ended. Fewer than 10 are finished, so this record cannot calibrate anything yet.

The revision's stated reach, a calibration flag and simulated coverage never count.

## The strongest route found, and its numbers

**The offer:** a $999 one-time AI website chat/FAQ assistant for US local service businesses.
- Sold by cold email through the connected Instantly account.
- Built by Brain inside each client's own Chatbase plan.
- Collected by Stripe Payment Link.

**Latest checked revision:** `rev_57d623ea03fc_27820b`, digest `57d623ea03fc035804343fd9`. Brain's checks found 0 problems. It is CONDITIONAL. Independent review (`wki_46031c4087084c63b8eb`, fleet) returned REVISE: arithmetic reconciles; fulfilment unverified before orders; 8 chain links missing; self-declared experiment. It is not published.

| quantity | value | source, date, population | basis | role in the result |
|---|---|---|---|---|
| Price | $999 | the offer | our price, not evidence of sales | 11 × $999 = $10,989 ≥ $10,000 |
| Comparable price | $379 setup + $79/month | hellofrontlineai (undated), US local service businesses | comparable | evidence of a price only; suggests $999 may be high |
| Stripe fee | $29.27 per payment (2.9% + 30¢) | stripe.com/pricing, read 2026-11-28, US accounts | measured | 11 × $29.27 = $321.97, counted in the $1,000 cap |
| First payout | 7–14 days | Stripe support, new accounts | measured | payment counts at the charge; payout timing does not affect the target |
| Instantly Growth | $47/month | instantly.ai/pricing, read 2026-11-28 | measured | before proof |
| Pre-warmed accounts and domains | $10/account/month × 5, $15/domain/year × 2 | Instantly help and pricing | measured | before proof ($80) |
| Lead credits | $47/month; leads per credit unpublished | Instantly pricing | measured price, **assumed yield** | before proof; the test stops if fewer than 600 usable contacts result |
| Demo Chatbase plan | $40/month | chatbase.co/pricing, read 2026-11-28 | measured | before proof |
| Spend before proof | $214 tools (+ fees on test orders) | derived | — | ≤ $300 cap |
| Total spend | $418 tools + $322 fees = $740 | derived | — | ≤ $1,000 cap |
| Client hosting | $40/month, paid by the client | Chatbase pricing; 1 agent per plan, $25 per extra agent | measured price, **design choice** | our per-client cost is $0 only if clients accept holding their own plan (untested) |
| Sending capacity | ≤ 20–25/day/account | Instantly pre-warmed guidance | measured | caps reach |
| Reachable contacts | 600–1,875 in 30 days | derived from capacity | estimate | a capacity figure, **not demand** |
| Paid conversion | unknown | no source for this offer and population | **unknown** | decisive |
| Current demand | unknown | none found; 11% chatbot adoption (Bluehost, May 2026, n=350) is adoption, not purchase | **unknown** | decisive |
| Price acceptance at $999 | unknown | — | **unknown** | decisive |
| Build capacity | 2/day assumed | — | **assumed** | limits delivery; refunds if late |
| Refunds | unknown | — | **unknown** | each refund removes $999 and keeps its fee spent |
| Owner work | about 1 hour, once (Stripe account, approvals) | — | assumed | not routine |
| Obligations after day 30 | $0 if subscriptions are cancelled by day 29; clients pay their own $40/month | derived | — | otherwise renewals fall to the owner |

## Why the probability cannot reach 90% today

The target needs 11 sales. The required rate is 11 / 1,875 = 0.59%. **A required rate is not an achievable rate.**

No source measures the achievable rate. The planned day-14 test (the first 600 contacts) would show:

| paid of 600 | Wilson 95% interval for the rate | chance of ≥ 11 sales (Beta posterior predictive) | chance at the interval's lower bound |
|---|---|---|---|
| 1 | 0.03–0.94% | 0.09 | 0.00 |
| 4 | 0.26–1.70% | 0.74 | 0.05 |
| 6 | 0.46–2.16% | 0.97 | 0.70 |
| 8 | 0.68–2.61% | ≈1.00 | 0.99 |

- Only about 8 paid of 600 (1.33%) would support 90% conservatively.
- This ignores slow closes past day 28, deliverability loss, refunds and build capacity. Those risks can occur together, and each lowers the chance.
- Published cold-email benchmarks give reply rates of 2–9% and SaaS meeting rates of 0.3–1%. Neither is a paid rate, but both suggest 1.33% paid would be far above typical.
- **Realistic downside:** weaker conversion together with deliverability loss gives perhaps 0–3 sales, about $214 of tool spend plus fees, and at most about $3,000 collected.

## Alternatives compared

| alternative | price | sales needed | why it cannot qualify |
|---|---|---|---|
| Upwork profile packages | $150 | 67 | 2 owner hours per sale; conversion unknown |
| Etsy shop audits | $79 | 127 | stale demand; delivery assigned to a person |
| Notion customization | $400 | 25 | stale demand; human fulfilment |
| Virtual staging | $30 | 334 | stale demand; fulfilment unproven |
| Others on file (11) | — | — | no price, channel or fulfilment established |
| Inbound marketplace listing of the same offer | $99–$999 (unverified page) | — | no order rate for a new listing |

None has a measured conversion rate, so none can give Brain a defensible probability.

## Decisive evidence gaps, and what would close them

1. **Paid conversion of this offer to this population.** It can only be measured by sending. That means spending about $214 and emailing about 600 businesses, which is not authorized during planning. Desk research cannot measure it.
2. **Demand and acceptance of $999.** These are measured by the same test.
3. **Whether Brain can deliver within 5 business days without owner work.** The reviewer's condition is a build on a sample site before any order is taken. It costs $0 beyond the demo plan and needs no contact.
4. **Lead-credit yield.** Measured when the list is built (spend).

Until (1) is measured, Brain's acceptance stays CANDIDATE_ONLY. Publishing labels any revision EXPERIMENT_NOT_QUALIFYING.
