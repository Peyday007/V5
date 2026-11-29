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

## Existing evidence: the owner's own Instantly workspace (read 2026-11-29)

The owner declined the paid test (2026-11-29). The standard is unchanged.

The connected Instantly workspace already holds measured cold-email results from this owner's own sending. I read them without sending anything and without changing anything.

**Basis:** directly measured for this sender. The populations are local service businesses, contractors, nonprofits and households, which are comparable to the target buyers but not identical. The offers differed from the $999 assistant.

| campaign | leads | emails sent | replies | marked "interested" | meeting / won |
|---|---|---|---|---|---|
| Venture Cleaning | 984 | 1,437 | 6 | 1 | 0 |
| AI Dispatch (AI offer to service businesses; closest comparable) | 385 | 1,332 | 6 | 3 | 0 |
| Neighbor Card · Camp Hill | 443 | 1,275 | 14 | 5 | 0 |
| Local ad campaign | — | 1,138 | 5 | 1 | 0 |
| Airyn Mailer | 210 | 202 | 1 | 0 | 0 |
| Neighbor Card · personal | 18 | 47 | 0 | 0 | 0 |
| **all leads in the workspace** | **2,321** | **5,431** | **32** | **10** | **0** |

- No lead reached "meeting booked", "meeting completed" or "won".
- Brain's goal records show no collected cash.

**What that implies.** The target needs 11 payments at $999 from at most about 1,875 contacts in 30 days. The table gives the probability of at least 11, using a Jeffreys-prior beta-binomial predictive, at the measured rate:

| rate used | P(≥ 11 paid of 1,875) |
|---|---|
| measured paid rate, whole workspace (0 of 2,321) | ≈ 0.00 |
| measured paid rate, AI Dispatch (0 of 385) | 0.04 |
| optimistic: every "interested" lead counted as a $999 sale (10 of 2,321) | 0.27 |
| most optimistic: AI Dispatch "interested" counted as sales (3 of 385) | 0.71 |

- Even the most optimistic reading stays below 0.9.
- That reading is not real: "interested" is a reply tag, not a payment.
- None of these figures includes deliverability loss, slow closes, refunds or build capacity. Each of those lowers the probability further.

**Conclusion.** The existing evidence does not merely fail to establish 90%: it points the other way. A defensible 90% cannot be established from what is already known. The owner's own measured history for this channel makes the $10,000-in-30-days target improbable within these limits.

**What the declined paid test could have established, and what it could not**

It could establish:
- the paid rate of the $999 offer among the first ~600 contacts;
- whether buyers accept $999.

It could not establish:
- whether that rate holds across the remaining ~1,275 contacts, given domain fatigue and deliverability;
- refunds;
- delivery within capacity;
- whether enough time remains: the test uses about 14 of the 30 days.

It would only support 90% if about 8 or more of 600 paid. That is a 1.33% paid rate, against this workspace's measured 0 of 2,321 paid and 10 of 2,321 merely interested. The test is therefore not the step that would make the plan qualify; on the evidence, its most likely result is to confirm that the plan does not.

**What could change the answer** (each one is the owner's decision; none is assumed here):
- a smaller target;
- a longer window;
- a larger budget;
- an existing customer base, or a channel with a measured paid rate this workspace does not have.

**Result: No qualifying plan established.** Whether to change the goal is the owner's decision.
