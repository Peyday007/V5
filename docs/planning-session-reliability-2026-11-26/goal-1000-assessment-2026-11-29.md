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

## Correction (2026-11-29, later the same day)

The previous version of this section read "0 wins of 2,321 leads" as a conversion rate and concluded that it ruled the target out. That was wrong.

The campaigns tested different offers, the real buying signals were never followed up, and sales were not tracked. A zero obtained that way says nothing about any route's conversion rate, so it is withdrawn as evidence against this goal. The audit follows.

## Audit of the workspace's past campaigns (read-only; nothing sent)

**What was actually tested.** Six campaigns, five different offers:

| campaign | dates | offer |
|---|---|---|
| Venture Cleaning | Apr–May 2026 | commercial cleaning for offices, Michigan |
| Local ad campaign | Apr 2026 | local ads; the campaign record could not be re-read |
| Airyn Mailer | Apr 2026 | a $500 ad spot in a 5,000-home Detroit mailer |
| AI Dispatch | Aug 2026 | a missed-call / after-hours analysis for trades |
| Neighbor Card · Camp Hill (two variants) | Nov 2026 | a $295 category spot on a 9×12 USPS postcard to 4,944 homes, mailed Jan 4 |

None of them tested the $999 chat assistant, and none tested a Brain-delivered digital product.

**Were "interested" replies followed up?** Observed, from each thread:
- Five of the ten "interested" tags are automatic replies: a contact-form acknowledgement, "forwarded to the team", support desks, and a cake-shop bot. They are not buyers.
- Neighbor Card, Interior Furniture Resources asked "Send me a sample of what this looks like" on Nov 12. No reply was sent.
- Neighbor Card, Compass Health Coaching asked "Could you please send an example of the card?" on Nov 23. No reply was sent.
- Neighbor Card, Gameday Men's Health said "You can call to discuss" on Nov 16. One automated question was sent, he answered "Quality leads that can convert into business", and nothing followed. No call happened.
- Neighbor Card, Simply Yoga said "Not our demographic; if you do just Carlisle we may be interested." That is a qualified no.
- Venture Cleaning, a real-estate office asked for a quote on 5,000 sq ft, twice a week, on May 7. A preliminary estimate was sent on May 8. The record ends there.

**Were sales tracked?** No.
- No lead was ever given the status "meeting booked", "meeting completed" or "won".
- No order form or payment link appears in any thread.
- Brain's goal records hold no collected cash.

**Conclusion (from the audit):** the workspace measured reply and interest rates for five different offers. It never measured a paid conversion rate, because no offer was carried through to a sale or a refusal. The useful observed facts are these:
- genuine buying signals exist: 3 real sample or call requests from 443 Neighbor Card leads (0.7%), and 1 quote request from 984 cleaning leads;
- the existing process dropped every one of them.

## Bounded comparison of materially different routes

**Fixed constraints (the owner's, unchanged):**
- $10,000 of customer payments collected within 30 days;
- at most $1,000 of total spending, including fees and anything paid from proceeds;
- at most $300 spent before proof;
- no physical, routine selling or fulfilment work by the owner;
- a 90% defensible probability.

**One structural fact decides several routes.** Any cost of delivering what is sold counts toward the $1,000 even when customers' money pays for it. A route can therefore qualify only if its delivery cost, acquisition cost and fees together fit in $1,000. Resale, brokerage and printed mail fail that whatever the demand.

Below, **O** = observed, **M** = model or assumption, **C** = conclusion.

### R1. Neighbor Card: shared postcard ad spots (existing channel, real interest)

- **O:** 3 genuine sample or call requests from 443 leads.
- **O:** $295 per spot; the route is 4,944 homes.
- **O (published, read 2026-11-29):** EDDM Retail postage is $0.260 per piece from July 12, 2026 (mailpro.org, 4over4.com, citing USPS Notice 123).
- **O (vendor estimate):** printing 5,000 cards at 6.25×9 costs about $700–900. A 9×12 card costs more (printingforless.com).
- **C:** one drop costs $1,285 in postage plus roughly $700 or more in printing, about $2,000 in total. That exceeds the $1,000 cap before a single sale.
- **C:** $10,000 needs 34 spots at $295, which is more than one card holds, so more than one drop.
- **C: fails the spending cap structurally.** The demand evidence is real but cannot be used inside these limits.

### R2. Commercial-cleaning brokerage (real quote request)

- **O:** one genuine quote request (5,000 sq ft, twice weekly).
- **M:** the subcontractor's labour is paid out of the client's payment.
- **C:** to collect $10,000 the subcontractors must be paid most of it, which far exceeds $1,000. Contracts also bill monthly, so only one month falls inside the 30 days.
- **C: fails the spending cap structurally.**

### R3. Marketplace work against posted jobs (existing demand, established channel)

- **O:** buyers post jobs with budgets, and the platform holds escrow. That is existing demand and a working payment channel.
- **O (secondary sources, 2026):** Upwork's freelancer fee is variable, 0–15% per contract, set when the offer is made (elevatepay.co, upwork.com/resources). Upwork's own fee page was not read directly.
- **C:** at 10% the fee on $10,000 is $1,000, the whole cap. The route fits only if the contracts carry fees of about 6% or less, which cannot be known before the offers are made.
- **M / unknown:** the win rate and time to first contract for a new profile.
- **Existing record (§76):** Brain's freelance-marketplace operation was retired.
- **Owner work:** the account must be in the owner's name, which is a one-time setup.
- **C: does not qualify.** Decisive gaps: the fee rate for this account and the win rate. Neither can be read from existing evidence.

### R4. Brain-delivered digital service, low price (Brain's current planner leader: Notion customization at $400)

- **O:** Brain can produce the deliverable. Direct delivery cost is about $0 apart from tooling.
- **M:** Brain's volume card says "100,000,000 reachable buyers". That is a placeholder, not a measured market.
- **M:** the price is inferred from 4 observations ("bounds only").
- **O:** no sale or offer has ever been made.
- **C:** $10,000 needs 25 sales. Brain's planner rates this route at 84% *coverage*, not probability, and marks it CANDIDATE_ONLY.
- **C: does not qualify.** Decisive gap: the paid rate for this offer in any channel.

### R5. Brain-delivered work at a higher price (1–4 buyers at $2,500–$10,000)

- **M:** fewer sales would be needed, and payment-processing fees shrink. Card payments cost about 2.9% + 30¢; ACH bank debit is 0.8% capped at $5 per payment (Stripe's published rate, not re-read this session).
- **O:** no opening is on file with an evidenced buyer at that price. A B2B purchase that size normally takes longer than 30 days, which is an assumption, not measured here.
- **C: does not qualify.** Decisive gap: whether any buyer exists who pays that much quickly.

### R6. Finishing the dropped warm leads (existing demand, $0 cost)

- **O:** 3–4 genuine open buying signals: two sample requests, one call request, one cleaning quote.
- **C:** the most it could yield is about 3 × $295 plus one cleaning contract, far below $10,000, and the larger part is delivered under routes that fail the cap.
- **C:** worth doing for evidence, but it cannot carry the goal.
- It also needs buyer contact, which is not authorized now.

### R7. AI chat assistant

Treated as not qualifying (owner's instruction, 2026-11-29). It is not used as evidence for or against any other route.

## Result of the comparison

**No qualifying plan established.**
- Three routes with real demand (R1, R2, R6) fail on cost or scale.
- Two routes that fit the cost limits (R4, R5) have no measured demand.
- The route with established existing demand and a working channel (R3) has a fee that may consume the cap, and an unknown win rate.

No route has a measured paid rate for its own offer in its own channel, so none can give a defensible 90%. That is a gap in evidence, not proof that every route fails.

**The strongest candidates, and the evidence that would decide each:**
1. **R3, marketplace work.** The fee rate this account would be charged on contracts of the target size, and a win rate on posted jobs. A public reading of the job feed can measure the volume and budgets of matching jobs without spending or contacting anyone. It cannot measure the win rate.
2. **R4/R5, Brain-delivered digital work.** The paid rate for one concrete offer, and whether a buyer exists at $2,500 or more. This can be measured only by offering it, which needs buyer contact.
3. **R1, the Neighbor Card.** Demand is evidenced but the cost structure exceeds the cap. It is decided by the cost, not by more evidence.

