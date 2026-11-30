# Research-to-plan rehearsal — pass/fail record

Generated 2026-11-30T02:28:34.189Z by `npm run rehearsal` (§125). Every world is an isolated, migrated database; the outside
world is labelled synthetic fixtures (`https://synthetic.rehearsal.test/…`); nothing here is a real business, buyer,
payment or success record, and nothing was written to the real goal. A pass shows the machinery constructs a qualifying
plan when sufficient evidence exists — not that the real goal has that evidence.

**18 of 18 stages pass.**

## PASS — Interpretation: equivalent goal wording

<details><summary>record</summary>

```json
{
  "words": "Collect $10,000 in customer cash within 30 days. $1,000 total, fees included. $300 before paid proof. No owner physical work or routine selling or delivery. At least 90% defensible probability.",
  "restated": "Goal: $10,000 of collected customer payments in 30 days. Maximum TOTAL spending: $1,000, including payment-processing fees. Maximum cumulative spending before proof of demand: $300. The owner does no physical work. A 90% probability is required.",
  "terms": {
    "targetCents": 1000000,
    "currency": "USD",
    "windowDays": 30,
    "totalSpendCapCents": 100000,
    "preProofSpendCapCents": 30000,
    "ownerPhysicalWork": "FORBIDDEN",
    "exclusions": []
  },
  "storedGoalTerms": {
    "targetCents": 1000000,
    "currency": "USD",
    "windowDays": 30,
    "capitalCeilingCents": 100000,
    "capitalBeforeProofCents": 30000,
    "hoursCeiling": null,
    "exclusions": [],
    "ownerPhysicalWork": "FORBIDDEN",
    "requiredProbability": 0.9,
    "proven": false,
    "projectId": "prj_276a41f04b3340dab6a3"
  },
  "contractVersion": 1,
  "contractDigest": "a38d5e9f313e1040bfdacd66",
  "restatementChangedContract": false
}
```

</details>

## PASS — Admission: declared defects refused

<details><summary>record</summary>

```json
{
  "refused": [
    {
      "title": "Synthetic: waiting-room fit-out kit for test-world vets (declared)",
      "why": "ties up $900, more than the $300 allowed",
      "rule": "CAPITAL"
    },
    {
      "title": "Synthetic: records digitisation for test-world councils (declared)",
      "why": "the first money settles after 75 day(s), beyond the 30 left",
      "rule": "DEADLINE"
    },
    {
      "title": "Synthetic: on-site home staging for test-world realtors (declared)",
      "why": "needs the owner's physical work: the service (\"on-site\") would be performed by The owner, personally; the owner does no physical work",
      "rule": "PHYSICAL"
    }
  ]
}
```

</details>

## PASS — Workflow: unfinished candidate keeps the search going

<details><summary>record</summary>

```json
{
  "firstPass": [
    {
      "candidate": "audit",
      "revisionId": "rev_09e55cc61de9_503787",
      "digest": "09e55cc61de9bfa91589f419",
      "status": "CANDIDATE_ONLY",
      "lowerBound": null,
      "problems": [],
      "gaps": [
        "cop_cd68cd5dd27f4eb39e93: deliveryCapacity evidence does not establish this throughput inside the scheduled delivery window",
        "cop_cd68cd5dd27f4eb39e93: paymentFees evidence is missing, including an explicit zero if applicable",
        "cop_cd68cd5dd27f4eb39e93: executionSuccess needs sized joint evidence, or executionDelivery + executionPayment + executionRefund components, for delivered, accepted, settled and unrefunded orders within the plan's turnaround and refund windows",
        "cop_cd68cd5dd27f4eb39e93: executionFixedCosts needs a current source covering this contact volume and window"
      ],
      "arithmetic": {
        "orders": 8,
        "priceCents": 125000,
        "grossCents": 1000000,
        "fixedCents": 0,
        "deliveryCents": 16000,
        "feeCents": 0,
        "totalCents": 16000,
        "contactsPerDay": 100,
        "lastContactDay": 28,
        "contacts": 2800,
        "deliveryDay": 30,
        "settlesDay": 30
      }
    },
    {
      "candidate": "labels",
      "revisionId": "rev_7baf072abf96_239e42",
      "digest": "7baf072abf9603cce4112538",
      "status": "CANDIDATE_ONLY",
      "lowerBound": null,
      "problems": [],
      "gaps": [
        "cop_e26399507a734126832f: deliveryCapacity evidence does not establish this throughput inside the scheduled delivery window",
        "cop_e26399507a734126832f: paymentFees evidence is missing, including an explicit zero if applicable",
        "cop_e26399507a734126832f: executionSuccess needs sized joint evidence, or executionDelivery + executionPayment + executionRefund components, for delivered, accepted, settled and unrefunded orders within the plan's turnaround and refund windows",
        "cop_e26399507a734126832f: executionFixedCosts needs a current source covering this contact volume and window"
      ],
      "arithmetic": {
        "orders": 8,
        "priceCents": 125000,
        "grossCents": 1000000,
        "fixedCents": 0,
        "deliveryCents": 16000,
        "feeCents": 0,
        "totalCents": 16000,
        "contactsPerDay": 100,
        "lastContactDay": 28,
        "contacts": 2800,
        "deliveryDay": 30,
        "settlesDay": 30
      }
    },
    {
      "candidate": "fitout",
      "revisionId": "rev_b08d51c47f31_9011a1",
      "digest": "b08d51c47f31bda01ce49a19",
      "status": "CANDIDATE_ONLY",
      "lowerBound": null,
      "problems": [
        "TOTAL_SPEND_OVER: the steps cost 7200 in all, over the 1000 total-spend cap, whatever the cash sequence states",
        "TOTAL_SPEND_OVER: spending 7200 plus open commitments 0 exceeds the 1000 total-spend cap (receipts do not raise it)"
      ],
      "gaps": [
        "the submitted cash schedule exceeds total spending"
      ],
      "arithmetic": {
        "orders": 8,
        "priceCents": 125000,
        "grossCents": 1000000,
        "fixedCents": 0,
        "deliveryCents": 720000,
        "feeCents": 0,
        "totalCents": 720000,
        "contactsPerDay": 100,
        "lastContactDay": 28,
        "contacts": 2800,
        "deliveryDay": 30,
        "settlesDay": 30
      }
    },
    {
      "candidate": "staging",
      "revisionId": "rev_eda34d76f1a5_6eb2d9",
      "digest": "eda34d76f1a55da06a20bdc1",
      "status": "CANDIDATE_ONLY",
      "lowerBound": null,
      "problems": [
        "STEP_FIELD_ABSENT: the owner may do no physical work; this step gives it to the owner"
      ],
      "gaps": [
        "cop_5d27c4b1c19849999484: hours is assumed (assumption)",
        "cop_5d27c4b1c19849999484: deliveryCapacity evidence does not establish this throughput inside the scheduled delivery window",
        "cop_5d27c4b1c19849999484: paymentFees evidence is missing, including an explicit zero if applicable",
        "cop_5d27c4b1c19849999484: executionSuccess needs sized joint evidence, or executionDelivery + executionPayment + executionRefund components, for delivered, accepted, settled and unrefunded orders within the plan's turnaround and refund windows",
        "cop_5d27c4b1c19849999484: executionFixedCosts needs a current source covering this contact volume and window"
      ],
      "arithmetic": {
        "orders": 8,
        "priceCents": 125000,
        "grossCents": 1000000,
        "fixedCents": 0,
        "deliveryCents": 16000,
        "feeCents": 0,
        "totalCents": 16000,
        "contactsPerDay": 100,
        "lastContactDay": 28,
        "contacts": 2800,
        "deliveryDay": 30,
        "settlesDay": 30
      }
    }
  ],
  "openQuestionsOnFeasible": [
    "executionPayment",
    "executionRefund",
    "executionDelivery",
    "executionSuccess",
    "deliveryCapacity",
    "executionFixedCosts",
    "paymentFees"
  ],
  "continuation": {
    "status": "ACTIVE",
    "actions": [
      {
        "kind": "RESEARCH_QUESTION",
        "state": "READY"
      },
      {
        "kind": "RESEARCH_QUESTION",
        "state": "READY"
      },
      {
        "kind": "RESEARCH_QUESTION",
        "state": "READY"
      },
      {
        "kind": "RESEARCH_QUESTION",
        "state": "READY"
      },
      {
        "kind": "RESEARCH_QUESTION",
        "state": "READY"
      },
      {
        "kind": "RESEARCH_QUESTION",
        "state": "READY"
      },
      {
        "kind": "RESEARCH_QUESTION",
        "state": "READY"
      },
      {
        "kind": "RESEARCH_QUESTION",
        "state": "READY"
      },
      {
        "kind": "RESEARCH_QUESTION",
        "state": "READY"
      },
      {
        "kind": "RESEARCH_QUESTION",
        "state": "READY"
      },
      {
        "kind": "RESEARCH_QUESTION",
        "state": "READY"
      },
      {
        "kind": "RESEARCH_QUESTION",
        "state": "READY"
      },
      {
        "kind": "RESEARCH_QUESTION",
        "state": "READY"
      },
      {
        "kind": "RESEARCH_QUESTION",
        "state": "READY"
      },
      {
        "kind": "RESEARCH_QUESTION",
        "state": "READY"
      },
      {
        "kind": "RESEARCH_QUESTION",
        "state": "READY"
      },
      {
        "kind": "RESEARCH_QUESTION",
        "state": "READY"
      },
      {
        "kind": "RESEARCH_QUESTION",
        "state": "READY"
      },
      {
        "kind": "RESEARCH_QUESTION",
        "state": "READY"
      },
      {
        "kind": "RESEARCH_QUESTION",
        "state": "READY"
      },
      {
        "kind": "RESEARCH_QUESTION",
        "state": "READY"
      },
      {
        "kind": "RESEARCH_QUESTION",
        "state": "READY"
      },
      {
        "kind": "RESEARCH_QUESTION",
        "state": "READY"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      },
      {
        "kind": "VERIFY_RESEARCH",
        "state": "WAITING"
      }
    ]
  },
  "queuedResearch": 0
}
```

</details>

## PASS — Positive: construction, forecast and selection

Schedule: 10 orders × $1,250.00 = $12,500.00 gross; fixed $150.00 + delivery $200.00 + fees $365.50 = $715.50; 100/day to day 25 (2500 contacts), delivered day 30, settled day 27.

Whole-plan lower bound (Brain's forecast): 95.15% against 90.00% required.

<details><summary>record</summary>

```json
{
  "research": [
    {
      "round": 0,
      "field": "buyerVolume",
      "candidate": "translation",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_e04d8c4010644e378416"
    },
    {
      "round": 0,
      "field": "revenueRange",
      "candidate": "translation",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_9f03191f1bea4fd887d1"
    },
    {
      "round": 0,
      "field": "buyerVolume",
      "candidate": "staging",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_c1e833a3224443dab3f8"
    },
    {
      "round": 0,
      "field": "revenueRange",
      "candidate": "staging",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_14c0639ea53b448ba196"
    },
    {
      "round": 0,
      "field": "buyerVolume",
      "candidate": "labels",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_1c08987a6fd5454980df"
    },
    {
      "round": 0,
      "field": "revenueRange",
      "candidate": "labels",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_c50085abeb694c5b9b53"
    },
    {
      "round": 0,
      "field": "buyerVolume",
      "candidate": "tender",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_e4f943d5459140488bfa"
    },
    {
      "round": 0,
      "field": "revenueRange",
      "candidate": "tender",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_c13300b511f34c57a15d"
    },
    {
      "round": 1,
      "field": "timeToFirstCash",
      "candidate": "tender",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_4f5d4df8ded44044baec"
    },
    {
      "round": 1,
      "field": "requiredCapital",
      "candidate": "tender",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_e6c848896e8544499bdc"
    },
    {
      "round": 1,
      "field": "conversionRates",
      "candidate": "tender",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_4d93458ca6584eefa06b"
    },
    {
      "round": 1,
      "field": "buyingEvidence",
      "candidate": "tender",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_0411dc73993641a68344"
    },
    {
      "round": 1,
      "field": "directCosts",
      "candidate": "tender",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_95bd0209588741fd99ab"
    },
    {
      "round": 1,
      "field": "fulfillment",
      "candidate": "tender",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_ae44a1a55be347cdbae7"
    },
    {
      "round": 1,
      "field": "timeToFirstCash",
      "candidate": "labels",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_9c44b987981c4a6c8174"
    },
    {
      "round": 1,
      "field": "requiredCapital",
      "candidate": "labels",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_03ae7f560e4348199553"
    },
    {
      "round": 1,
      "field": "fulfillment",
      "candidate": "labels",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_373c4c2b4d514d74b276"
    },
    {
      "round": 1,
      "field": "buyingEvidence",
      "candidate": "labels",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_e4b01c8ddd3b43a291b6"
    },
    {
      "round": 1,
      "field": "directCosts",
      "candidate": "labels",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_c2975ccd93a9457980ce"
    },
    {
      "round": 1,
      "field": "conversionRates",
      "candidate": "labels",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_061a314ee1d54baeb4c8"
    },
    {
      "round": 1,
      "field": "requiredCapital",
      "candidate": "staging",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_09a7a7b19305473aa4f5"
    },
    {
      "round": 1,
      "field": "timeToFirstCash",
      "candidate": "staging",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_045fbd9f87e146cb9765"
    },
    {
      "round": 1,
      "field": "buyingEvidence",
      "candidate": "staging",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_97fc5ff7f51f4d79ae88"
    },
    {
      "round": 1,
      "field": "conversionRates",
      "candidate": "staging",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_16865fc0927b4c5c892f"
    },
    {
      "round": 1,
      "field": "directCosts",
      "candidate": "staging",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_743e244aeab447259f95"
    },
    {
      "round": 1,
      "field": "fulfillment",
      "candidate": "staging",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_af1dfee5563147a0a74f"
    },
    {
      "round": 1,
      "field": "timeToFirstCash",
      "candidate": "translation",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_569bc3fd5e144b59bc38"
    },
    {
      "round": 1,
      "field": "fulfillment",
      "candidate": "translation",
      "outcome": "UNANSWERED: no record exists"
    },
    {
      "round": 1,
      "field": "directCosts",
      "candidate": "translation",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_b8c939251cfb481f933e"
    },
    {
      "round": 1,
      "field": "conversionRates",
      "candidate": "translation",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_f5b1597c02444eb7af07"
    },
    {
      "round": 1,
      "field": "requiredCapital",
      "candidate": "translation",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_a793f5a1a14049229ed8"
    },
    {
      "round": 1,
      "field": "buyingEvidence",
      "candidate": "translation",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_685f49a22ace408ab385"
    },
    {
      "round": 1,
      "field": "revenueRange",
      "candidate": "fitout",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_ed8be022655d43f99004"
    },
    {
      "round": 2,
      "field": "directCosts",
      "candidate": "fitout",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_7d4fc2868e9449f284f4"
    },
    {
      "round": 2,
      "field": "timeToFirstCash",
      "candidate": "fitout",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_32ab59ab046d496ca697"
    },
    {
      "round": 2,
      "field": "conversionRates",
      "candidate": "fitout",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_0927e65dcb144af0bee4"
    },
    {
      "round": 2,
      "field": "fulfillment",
      "candidate": "fitout",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_324edf053a4a4a5c9b77"
    },
    {
      "round": 2,
      "field": "buyingEvidence",
      "candidate": "fitout",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_1e39324cbee84d9d883f"
    },
    {
      "round": 2,
      "field": "buyerVolume",
      "candidate": "audit",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_9eef6deab91e442087f9"
    },
    {
      "round": 2,
      "field": "revenueRange",
      "candidate": "audit",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_dba00649a82e40369866"
    },
    {
      "round": 2,
      "field": "buyerVolume",
      "candidate": "fitout",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_be6bf995cfce4a62ad9d"
    },
    {
      "round": 3,
      "field": "timeToFirstCash",
      "candidate": "audit",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_a02fa82e7b3b477eac11"
    },
    {
      "round": 3,
      "field": "requiredCapital",
      "candidate": "audit",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_0492007ab83144e4987d"
    },
    {
      "round": 3,
      "field": "directCosts",
      "candidate": "audit",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_8b6ddae875ac479baf14"
    },
    {
      "round": 3,
      "field": "buyingEvidence",
      "candidate": "audit",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_2980f8ac52d6446eb47a"
    },
    {
      "round": 3,
      "field": "conversionRates",
      "candidate": "audit",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_6d7c987074c44aadbc61"
    },
    {
      "round": 3,
      "field": "fulfillment",
      "candidate": "audit",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_eac7bb56039741c2971d"
    },
    {
      "round": 0,
      "field": "executionRefund",
      "candidate": "staging",
      "outcome": "UNANSWERED: no record exists"
    },
    {
      "round": 0,
      "field": "executionPayment",
      "candidate": "staging",
      "outcome": "UNANSWERED: no record exists"
    },
    {
      "round": 0,
      "field": "executionFixedCosts",
      "candidate": "staging",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_e5a817ecac5c4b08a640"
    },
    {
      "round": 0,
      "field": "executionDelivery",
      "candidate": "staging",
      "outcome": "UNANSWERED: no record exists"
    },
    {
      "round": 0,
      "field": "executionSuccess",
      "candidate": "staging",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_21b4acb17719439e8eec"
    },
    {
      "round": 0,
      "field": "hours",
      "candidate": "staging",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_9ac1608bdfab4756994d"
    },
    {
      "round": 0,
      "field": "deliveryCapacity",
      "candidate": "staging",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_3b55bba792314426ba82"
    },
    {
      "round": 0,
      "field": "paymentFees",
      "candidate": "staging",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_8a00daad4d10424c99d3"
    },
    {
      "round": 0,
      "field": "executionRefund",
      "candidate": "labels",
      "outcome": "UNANSWERED: no record exists"
    },
    {
      "round": 0,
      "field": "paymentFees",
      "candidate": "labels",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_0b05512e16ac4cbb9972"
    },
    {
      "round": 0,
      "field": "executionDelivery",
      "candidate": "labels",
      "outcome": "UNANSWERED: no record exists"
    },
    {
      "round": 0,
      "field": "executionPayment",
      "candidate": "labels",
      "outcome": "UNANSWERED: no record exists"
    },
    {
      "round": 0,
      "field": "executionFixedCosts",
      "candidate": "labels",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_b52a011cedff43c9aa8f"
    },
    {
      "round": 0,
      "field": "executionSuccess",
      "candidate": "labels",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_96276c07cc264a3b83fc"
    },
    {
      "round": 0,
      "field": "deliveryCapacity",
      "candidate": "labels",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_8bd6caba7c0c461aa9b8"
    },
    {
      "round": 0,
      "field": "executionPayment",
      "candidate": "audit",
      "outcome": "UNANSWERED: no record exists"
    },
    {
      "round": 0,
      "field": "executionRefund",
      "candidate": "audit",
      "outcome": "UNANSWERED: no record exists"
    },
    {
      "round": 0,
      "field": "executionDelivery",
      "candidate": "audit",
      "outcome": "UNANSWERED: no record exists"
    },
    {
      "round": 0,
      "field": "executionSuccess",
      "candidate": "audit",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_f0a8ad69c99b44a09f61"
    },
    {
      "round": 0,
      "field": "deliveryCapacity",
      "candidate": "audit",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_c88027ebc9c541069342"
    },
    {
      "round": 0,
      "field": "executionFixedCosts",
      "candidate": "audit",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_dd45c3f93e0443dd9151"
    },
    {
      "round": 0,
      "field": "paymentFees",
      "candidate": "audit",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_65b13a5690194c7f833c"
    },
    {
      "round": 0,
      "field": "fulfillment",
      "candidate": "translation",
      "outcome": "UNANSWERED: no record exists"
    },
    {
      "round": 0,
      "field": "payer",
      "candidate": "staging",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_dd849427c2f3432b8958"
    },
    {
      "round": 0,
      "field": "payer",
      "candidate": "labels",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_b915f02f9c0544da8ea8"
    },
    {
      "round": 0,
      "field": "payer",
      "candidate": "audit",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_35fa498a56fc47fbabf9"
    },
    {
      "round": 0,
      "field": "executionRefund",
      "candidate": "staging",
      "outcome": "UNANSWERED: no record exists"
    },
    {
      "round": 0,
      "field": "executionPayment",
      "candidate": "staging",
      "outcome": "UNANSWERED: no record exists"
    },
    {
      "round": 0,
      "field": "executionDelivery",
      "candidate": "staging",
      "outcome": "UNANSWERED: no record exists"
    },
    {
      "round": 0,
      "field": "executionRefund",
      "candidate": "labels",
      "outcome": "UNANSWERED: no record exists"
    },
    {
      "round": 0,
      "field": "executionDelivery",
      "candidate": "labels",
      "outcome": "UNANSWERED: no record exists"
    },
    {
      "round": 0,
      "field": "executionPayment",
      "candidate": "labels",
      "outcome": "UNANSWERED: no record exists"
    },
    {
      "round": 0,
      "field": "executionPayment",
      "candidate": "audit",
      "outcome": "UNANSWERED: no record exists"
    },
    {
      "round": 0,
      "field": "executionRefund",
      "candidate": "audit",
      "outcome": "UNANSWERED: no record exists"
    },
    {
      "round": 0,
      "field": "executionDelivery",
      "candidate": "audit",
      "outcome": "UNANSWERED: no record exists"
    },
    {
      "round": 0,
      "field": "fulfillment",
      "candidate": "translation",
      "outcome": "UNANSWERED: no record exists"
    }
  ],
  "attempts": [
    {
      "candidate": "audit",
      "revisionId": "rev_b34c078a31c6_176d35",
      "digest": "b34c078a31c6a67175d22f10",
      "status": "CANDIDATE_ONLY",
      "lowerBound": 0.9514733853765036,
      "problems": [],
      "gaps": [
        "exact-plan committee: MARKET_EXPERT could not settle who pays for \"Synthetic: compliance audit pack for test-world clinic operators\"; a specialist review is asked"
      ],
      "arithmetic": {
        "orders": 10,
        "priceCents": 125000,
        "grossCents": 1250000,
        "fixedCents": 15000,
        "deliveryCents": 20000,
        "feeCents": 36550,
        "totalCents": 71550,
        "contactsPerDay": 100,
        "lastContactDay": 25,
        "contacts": 2500,
        "deliveryDay": 30,
        "settlesDay": 27
      }
    },
    {
      "candidate": "labels",
      "revisionId": "rev_5db35a21f726_4b675d",
      "digest": "5db35a21f726a74922ffc1f5",
      "status": "CANDIDATE_ONLY",
      "lowerBound": 0,
      "problems": [],
      "gaps": [
        "the conservative whole-plan lower bound of this exact schedule is 0.0%, below 90.0% (a finding about this plan's inputs, not that the goal cannot be reached)",
        "exact-plan committee: MARKET_EXPERT could not settle who pays for \"Synthetic: shelf-label redesign for test-world grocers\"; a specialist review is asked"
      ],
      "arithmetic": {
        "orders": 10,
        "priceCents": 125000,
        "grossCents": 1250000,
        "fixedCents": 15000,
        "deliveryCents": 20000,
        "feeCents": 36550,
        "totalCents": 71550,
        "contactsPerDay": 100,
        "lastContactDay": 25,
        "contacts": 2500,
        "deliveryDay": 30,
        "settlesDay": 27
      }
    },
    {
      "candidate": "fitout",
      "revisionId": "rev_b08d51c47f31_a0fd76",
      "digest": "b08d51c47f31bda01ce49a19",
      "status": "CANDIDATE_ONLY",
      "lowerBound": null,
      "problems": [
        "TOTAL_SPEND_OVER: the steps cost 7200 in all, over the 1000 total-spend cap, whatever the cash sequence states",
        "TOTAL_SPEND_OVER: spending 7200 plus open commitments 0 exceeds the 1000 total-spend cap (receipts do not raise it)"
      ],
      "gaps": [
        "the submitted cash schedule exceeds total spending"
      ],
      "arithmetic": {
        "orders": 8,
        "priceCents": 125000,
        "grossCents": 1000000,
        "fixedCents": 0,
        "deliveryCents": 720000,
        "feeCents": 0,
        "totalCents": 720000,
        "contactsPerDay": 100,
        "lastContactDay": 28,
        "contacts": 2800,
        "deliveryDay": 30,
        "settlesDay": 30
      }
    },
    {
      "candidate": "staging",
      "revisionId": "rev_83f844bb84b1_a53297",
      "digest": "83f844bb84b1da7f535ac966",
      "status": "CANDIDATE_ONLY",
      "lowerBound": 0.9514733853765036,
      "problems": [
        "STEP_FIELD_ABSENT: the owner may do no physical work; this step gives it to the owner"
      ],
      "gaps": [
        "exact-plan committee: OWNER_PROXY: \"Synthetic: on-site home staging for test-world realtors\" is delivered 10 times — the owner delivers every one: routine owner work, not a business that runs without him [cop_5d27c4b1c19849999484#fulfilment: \"the card names who does the work\"]"
      ],
      "arithmetic": {
        "orders": 10,
        "priceCents": 125000,
        "grossCents": 1250000,
        "fixedCents": 15000,
        "deliveryCents": 20000,
        "feeCents": 36550,
        "totalCents": 71550,
        "contactsPerDay": 100,
        "lastContactDay": 25,
        "contacts": 2500,
        "deliveryDay": 30,
        "settlesDay": 27
      }
    },
    {
      "candidate": "audit",
      "revisionId": "rev_699664e51870_d9fe55",
      "digest": "699664e518703e5be8ff4cc3",
      "status": "ACCEPTED",
      "lowerBound": 0.9514733853765036,
      "problems": [],
      "gaps": [],
      "arithmetic": {
        "orders": 10,
        "priceCents": 125000,
        "grossCents": 1250000,
        "fixedCents": 15000,
        "deliveryCents": 20000,
        "feeCents": 36550,
        "totalCents": 71550,
        "contactsPerDay": 100,
        "lastContactDay": 25,
        "contacts": 2500,
        "deliveryDay": 30,
        "settlesDay": 27
      }
    }
  ],
  "links": {
    "audit": [],
    "labels": [],
    "fitout": [],
    "tender": [
      "SETTLES_IN_TIME: 75 days to usable cash against 30 left"
    ],
    "translation": [
      "FULFILMENT: nobody has established who would do the work"
    ],
    "staging": []
  },
  "accepted": {
    "candidate": "audit",
    "revisionId": "rev_699664e51870_d9fe55",
    "digest": "699664e518703e5be8ff4cc3",
    "status": "ACCEPTED",
    "lowerBound": 0.9514733853765036,
    "problems": [],
    "gaps": [],
    "arithmetic": {
      "orders": 10,
      "priceCents": 125000,
      "grossCents": 1250000,
      "fixedCents": 15000,
      "deliveryCents": 20000,
      "feeCents": 36550,
      "totalCents": 71550,
      "contactsPerDay": 100,
      "lastContactDay": 25,
      "contacts": 2500,
      "deliveryDay": 30,
      "settlesDay": 27
    },
    "cashTrace": {
      "totalSpentCents": 71550,
      "committedOpenCents": 0,
      "preProofCents": 15000,
      "maxExposureCents": 15000,
      "minCashCents": 15000,
      "minCashDay": 1,
      "collectedCents": 1250000,
      "collectedInWindowCents": 1250000,
      "refundsCents": 0,
      "ownerFundedCents": 0,
      "netCents": 1178450
    },
    "legs": [
      {
        "sales": 1,
        "operational": 0.04852661462349639,
        "deals": {
          "p10": 10,
          "p50": 10,
          "p90": 10
        },
        "inputs": [
          {
            "f": "respond",
            "tier": "DIRECT",
            "p10": 0.0728147103811102,
            "p50": 0.08379143506361954,
            "p90": 0.09625110974291683,
            "events": 922,
            "trace": [
              "DIRECT: 1 independent observation(s) of this exact population are enough (p10 0.073, p90 0.096); nothing further was reconstructed."
            ]
          },
          {
            "f": "close",
            "tier": "DIRECT",
            "p10": 0.3653928333784504,
            "p50": 0.4232320023615761,
            "p90": 0.4832547480716892,
            "events": 114,
            "trace": [
              "DIRECT: 1 independent observation(s) of this exact population are enough (p10 0.365, p90 0.483); nothing further was reconstructed."
            ]
          }
        ]
      }
    ],
    "committee": "PASS",
    "forecastBinding": {
      "revisionDigest": "699664e518703e5be8ff4cc3",
      "contractDigest": "a38d5e9f313e1040bfdacd66",
      "scope": "WHOLE_PLAN",
      "engine": {
        "worlds": 2000,
        "basis": "PROBABILITY",
        "reach": 0.9514733853765036,
        "members": [
          "cop_cd68cd5dd27f4eb39e93"
        ]
      },
      "inputsKey": "6052803cf6c3715e873d18ff"
    }
  },
  "currentRevision": "rev_699664e51870_d9fe55"
}
```

</details>

## PASS — Workflow: reviewer objection resolved, publication and completion

Whole-plan lower bound (Brain's forecast): 95.15% against 90.00% required.

<details><summary>record</summary>

```json
{
  "objectedRevision": "rev_699664e51870_d9fe55",
  "blockedBy": [
    "unresolved independent review by rehearsal-skeptic: the complete-order record must be shown to define success as delivered, accepted, settled and unrefunded within this schedule",
    "no independent PASS review of this exact revision; an author review is not independent"
  ],
  "childWithoutAnswer": [
    "REVIEW_CONDITION_UNANSWERED"
  ],
  "childRevision": "rev_764a17a3f938_771888",
  "childDigest": "764a17a3f938f8c62787f490",
  "childLowerBound": 0.9514733853765036,
  "reviews": [
    {
      "revisionId": "rev_699664e51870_d9fe55",
      "reviewer": "rehearsal-skeptic",
      "verdict": "REVISE",
      "reasons": "the complete-order record must be shown to define success as delivered, accepted, settled and unrefunded within this schedule",
      "conditions": [
        {
          "opportunityId": "cop_cd68cd5dd27f4eb39e93",
          "link": "FULFILMENT",
          "basis": "EVIDENCE",
          "field": "executionSuccess",
          "why": "whether the record counts acceptance and refunds inside 5 and 30 days decides the operational bound"
        }
      ]
    },
    {
      "revisionId": "rev_699664e51870_d9fe55",
      "reviewer": "rehearsal-reviewer",
      "verdict": "PASS",
      "reasons": "recomputed the schedule",
      "conditions": []
    },
    {
      "revisionId": "rev_764a17a3f938_771888",
      "reviewer": "rehearsal-skeptic",
      "verdict": "PASS",
      "reasons": "condition answered against executionSuccess",
      "conditions": []
    },
    {
      "revisionId": "rev_764a17a3f938_771888",
      "reviewer": "rehearsal-reviewer",
      "verdict": "PASS",
      "reasons": "recomputed: 10 orders, $12,500 gross, $715.50 costs",
      "conditions": []
    }
  ],
  "final": {
    "revisionId": "rev_764a17a3f938_771888",
    "qualifies": true,
    "goalStatus": "QUALIFYING_PLAN",
    "satisfiesGoal": true
  }
}
```

</details>

## PASS — Workflow: changed evidence invalidates the old approval

Re-check after the change: revision rev_04e4a00ec577_cdf631, financial status CANDIDATE_ONLY; TOTAL_SPEND_OVER: the steps cost 1590.5 in all, over the 1000 total-spend cap, whatever the cash sequence states; TOTAL_SPEND_OVER: spending 1590.5 plus open commitments 0 exceeds the 1000 total-spend cap (receipts do not raise it); the submitted cash schedule exceeds total spending.

<details><summary>record</summary>

```json
{
  "newEvidence": "Synthetic processor fee schedule (revised): 9.9% plus $0.30 per card payment. {\"basisPoints\":990,\"fixedCents\":30}",
  "researchDoorApplied": false,
  "newClaim": "clm_1eec9d1cb06b45d8a81e",
  "staleBecause": [
    "the record of opening cop_cd68cd5dd27f4eb39e93 (its card, facts or agreements) changed since publication",
    "the quantitative evidence or source validity changed since the exact-plan forecast"
  ],
  "finalizeAgain": [
    "the record of opening cop_cd68cd5dd27f4eb39e93 (its card, facts or agreements) changed since publication",
    "the quantitative evidence or source validity changed since the exact-plan forecast"
  ],
  "recheck": {
    "revisionId": "rev_04e4a00ec577_cdf631",
    "status": "CANDIDATE_ONLY",
    "problems": [
      "TOTAL_SPEND_OVER: the steps cost 1590.5 in all, over the 1000 total-spend cap, whatever the cash sequence states",
      "TOTAL_SPEND_OVER: spending 1590.5 plus open commitments 0 exceeds the 1000 total-spend cap (receipts do not raise it)"
    ],
    "gaps": [
      "the submitted cash schedule exceeds total spending"
    ]
  }
}
```

</details>

## PASS — Reasoning: comparable evidence replaces direct demand

Schedule: 10 orders × $1,250.00 = $12,500.00 gross; fixed $150.00 + delivery $200.00 + fees $365.50 = $715.50; 100/day to day 25 (2500 contacts), delivered day 30, settled day 27.

Whole-plan lower bound (Brain's forecast): 95.15% against 90.00% required.

<details><summary>record</summary>

```json
{
  "research": [
    {
      "round": 1,
      "field": "conversionRates",
      "candidate": "physios",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_9a70979e85d645e59ecd"
    },
    {
      "round": 1,
      "field": "conversionRates",
      "candidate": "opticians",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_42739756d90748f59a2a"
    },
    {
      "round": 1,
      "field": "conversionRates",
      "candidate": "dentists",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_d123b8a4e00d468fb9aa"
    },
    {
      "round": 1,
      "field": "conversionRates",
      "candidate": "audit",
      "outcome": "UNANSWERED: no record exists"
    },
    {
      "round": 0,
      "field": "conversionRates",
      "candidate": "audit",
      "outcome": "UNANSWERED: no record exists"
    },
    {
      "round": 0,
      "field": "conversionRates",
      "candidate": "audit",
      "outcome": "UNANSWERED: no record exists"
    }
  ],
  "demandInputs": [
    {
      "f": "respond",
      "tier": "COMPARABLE",
      "p10": 0.05144894433782086,
      "p50": 0.08860815219499849,
      "p90": 0.14803820562322245,
      "events": 67,
      "trace": [
        "DIRECT: no observation of this exact population.",
        "COMPARABLE: 3 independent observation(s) after transfer, spread between populations 0.300 on the logit scale; adjusted: fact:ccf_7cf0f750dbe94586af23 (published-rate selection ×0.7–1), fact:ccf_cff5448575d44bc1a015 (published-rate selection ×0.7–1), fact:ccf_e5dc957b53ce4e0584d9 (published-rate selection ×0.7–1)."
      ]
    },
    {
      "f": "close",
      "tier": "COMPARABLE",
      "p10": 0.25530972365686994,
      "p50": 0.38866952708143754,
      "p90": 0.5333017458829988,
      "events": 20,
      "trace": [
        "DIRECT: no observation of this exact population.",
        "COMPARABLE: 3 independent observation(s) after transfer, spread between populations 0.300 on the logit scale; adjusted: fact:ccf_7cf0f750dbe94586af23 (published-rate selection ×0.7–1), fact:ccf_cff5448575d44bc1a015 (published-rate selection ×0.7–1), fact:ccf_e5dc957b53ce4e0584d9 (published-rate selection ×0.7–1).",
        "Not as precise as wanted; the most precise route was COMPARABLE."
      ]
    }
  ],
  "accepted": {
    "revisionId": "rev_8e8d71786d34_cef569",
    "digest": "8e8d71786d34d1334059ab66",
    "lowerBound": 0.9514733853765036,
    "arithmetic": {
      "orders": 10,
      "priceCents": 125000,
      "grossCents": 1250000,
      "fixedCents": 15000,
      "deliveryCents": 20000,
      "feeCents": 36550,
      "totalCents": 71550,
      "contactsPerDay": 100,
      "lastContactDay": 25,
      "contacts": 2500,
      "deliveryDay": 30,
      "settlesDay": 27
    },
    "legs": [
      {
        "sales": 1,
        "operational": 0.04852661462349639,
        "deals": {
          "p10": 10,
          "p50": 10,
          "p90": 10
        },
        "inputs": [
          {
            "f": "respond",
            "tier": "COMPARABLE",
            "p10": 0.05144894433782086,
            "p50": 0.08860815219499849,
            "p90": 0.14803820562322245,
            "events": 67,
            "trace": [
              "DIRECT: no observation of this exact population.",
              "COMPARABLE: 3 independent observation(s) after transfer, spread between populations 0.300 on the logit scale; adjusted: fact:ccf_7cf0f750dbe94586af23 (published-rate selection ×0.7–1), fact:ccf_cff5448575d44bc1a015 (published-rate selection ×0.7–1), fact:ccf_e5dc957b53ce4e0584d9 (published-rate selection ×0.7–1)."
            ]
          },
          {
            "f": "close",
            "tier": "COMPARABLE",
            "p10": 0.25530972365686994,
            "p50": 0.38866952708143754,
            "p90": 0.5333017458829988,
            "events": 20,
            "trace": [
              "DIRECT: no observation of this exact population.",
              "COMPARABLE: 3 independent observation(s) after transfer, spread between populations 0.300 on the logit scale; adjusted: fact:ccf_7cf0f750dbe94586af23 (published-rate selection ×0.7–1), fact:ccf_cff5448575d44bc1a015 (published-rate selection ×0.7–1), fact:ccf_e5dc957b53ce4e0584d9 (published-rate selection ×0.7–1).",
              "Not as precise as wanted; the most precise route was COMPARABLE."
            ]
          }
        ]
      }
    ]
  },
  "attempts": [
    {
      "candidate": "audit",
      "status": "CANDIDATE_ONLY",
      "lowerBound": null,
      "gaps": [
        "cop_93d04906780246c4880f: deliveryCapacity evidence does not establish this throughput inside the scheduled delivery window",
        "cop_93d04906780246c4880f: paymentFees evidence is missing, including an explicit zero if applicable",
        "cop_93d04906780246c4880f: executionSuccess needs sized joint evidence, or executionDelivery + executionPayment + executionRefund components, for delivered, accepted, settled and unrefunded orders within the plan's turnaround and refund windows",
        "cop_93d04906780246c4880f: executionFixedCosts needs a current source covering this contact volume and window"
      ],
      "problems": []
    },
    {
      "candidate": "audit",
      "status": "CANDIDATE_ONLY",
      "lowerBound": 0.9514733853765036,
      "gaps": [
        "exact-plan committee: MARKET_EXPERT could not settle who pays for \"Synthetic: compliance audit pack for test-world clinic operators\"; a specialist review is asked"
      ],
      "problems": []
    },
    {
      "candidate": "audit",
      "status": "ACCEPTED",
      "lowerBound": 0.9514733853765036,
      "gaps": [],
      "problems": []
    }
  ]
}
```

</details>

## PASS — Reasoning control: a different mechanism is not transferred

<details><summary>record</summary>

```json
{
  "auditLinks": [
    "CONVERSION: 32 new buyer(s) would be offered and nobody knows how many would agree (close rate is bounds only (mechanism))"
  ],
  "research": [
    {
      "round": 1,
      "field": "conversionRates",
      "candidate": "audit",
      "outcome": "UNANSWERED: no record exists"
    },
    {
      "round": 0,
      "field": "conversionRates",
      "candidate": "audit",
      "outcome": "UNANSWERED: no record exists"
    }
  ],
  "attempts": []
}
```

</details>

## PASS — Reasoning: component operational evidence

Whole-plan lower bound (Brain's forecast): 78.80% against 90.00% required.

<details><summary>record</summary>

```json
{
  "components": [
    "executionDelivery",
    "executionPayment",
    "executionRefund"
  ],
  "status": "CANDIDATE_ONLY",
  "lowerBound": 0.7879761300722867,
  "operationalFailureBound": 0.21202386992771327,
  "salesLowerBound": 1,
  "gaps": [
    "the conservative whole-plan lower bound of this exact schedule is 78.8%, below 90.0% (a finding about this plan's inputs, not that the goal cannot be reached)"
  ],
  "revisionId": "rev_42b34d7f3bf2_5454f0"
}
```

</details>

## PASS — Control: lower purchase rate

Schedule: 10 orders × $1,250.00 = $12,500.00 gross; fixed $150.00 + delivery $200.00 + fees $365.50 = $715.50; 100/day to day 25 (2500 contacts), delivered day 30, settled day 27.

Whole-plan lower bound (Brain's forecast): 25.90% against 90.00% required.

<details><summary>record</summary>

```json
{
  "change": {
    "conversionRates": "10,000 out of 100,000 contacted test-world clinic operators replied to the audit-pack email. 500 out of 10,000 leads bought the audit pack; the purchase denominator is the 10,000 leads who answered, not the 100,000 contacts."
  },
  "links": [],
  "lastAttempt": {
    "revisionId": "rev_48b82d798a9c_4770de",
    "digest": "48b82d798a9c2956144ee153",
    "status": "CANDIDATE_ONLY",
    "lowerBound": 0.2589733853765036,
    "arithmetic": {
      "orders": 10,
      "priceCents": 125000,
      "grossCents": 1250000,
      "fixedCents": 15000,
      "deliveryCents": 20000,
      "feeCents": 36550,
      "totalCents": 71550,
      "contactsPerDay": 100,
      "lastContactDay": 25,
      "contacts": 2500,
      "deliveryDay": 30,
      "settlesDay": 27
    },
    "problems": [],
    "gaps": [
      "the conservative whole-plan lower bound of this exact schedule is 25.9%, below 90.0% (a finding about this plan's inputs, not that the goal cannot be reached)"
    ]
  },
  "unanswered": [
    "executionRefund",
    "executionDelivery",
    "executionPayment",
    "executionRefund",
    "executionDelivery",
    "executionPayment",
    "executionRefund",
    "executionDelivery",
    "executionPayment"
  ]
}
```

</details>

## PASS — Control: higher delivery cost

Schedule: 10 orders × $1,250.00 = $12,500.00 gross; fixed $150.00 + delivery $800.00 + fees $365.50 = $1,315.50; 100/day to day 25 (2500 contacts), delivered day 30, settled day 27.

<details><summary>record</summary>

```json
{
  "change": {
    "directCosts": "Delivering one audit pack costs the seller $80, which the synthetic audit studio invoices only after the customer payment settles."
  },
  "links": [],
  "lastAttempt": {
    "revisionId": "rev_b72e1904bf94_0d9bc7",
    "digest": "b72e1904bf94b43bfe4b2fad",
    "status": "CANDIDATE_ONLY",
    "lowerBound": null,
    "arithmetic": {
      "orders": 10,
      "priceCents": 125000,
      "grossCents": 1250000,
      "fixedCents": 15000,
      "deliveryCents": 80000,
      "feeCents": 36550,
      "totalCents": 131550,
      "contactsPerDay": 100,
      "lastContactDay": 25,
      "contacts": 2500,
      "deliveryDay": 30,
      "settlesDay": 27
    },
    "problems": [
      "TOTAL_SPEND_OVER: the steps cost 1315.5 in all, over the 1000 total-spend cap, whatever the cash sequence states",
      "TOTAL_SPEND_OVER: spending 1315.5 plus open commitments 0 exceeds the 1000 total-spend cap (receipts do not raise it)"
    ],
    "gaps": [
      "the submitted cash schedule exceeds total spending"
    ]
  },
  "unanswered": [
    "executionPayment",
    "executionDelivery",
    "executionRefund",
    "executionPayment",
    "executionDelivery",
    "executionRefund",
    "executionPayment",
    "executionDelivery",
    "executionRefund"
  ]
}
```

</details>

## PASS — Control: higher processing fees

Schedule: 10 orders × $1,250.00 = $12,500.00 gross; fixed $150.00 + delivery $200.00 + fees $865.50 = $1,215.50; 100/day to day 25 (2500 contacts), delivered day 30, settled day 27.

<details><summary>record</summary>

```json
{
  "change": {
    "paymentFees": "Synthetic processor fee schedule: 6.9% plus $0.30 per card payment. {\"basisPoints\":690,\"fixedCents\":30}"
  },
  "links": [],
  "lastAttempt": {
    "revisionId": "rev_015c18f97434_49f481",
    "digest": "015c18f97434d6126e8dc580",
    "status": "CANDIDATE_ONLY",
    "lowerBound": null,
    "arithmetic": {
      "orders": 10,
      "priceCents": 125000,
      "grossCents": 1250000,
      "fixedCents": 15000,
      "deliveryCents": 20000,
      "feeCents": 86550,
      "totalCents": 121550,
      "contactsPerDay": 100,
      "lastContactDay": 25,
      "contacts": 2500,
      "deliveryDay": 30,
      "settlesDay": 27
    },
    "problems": [
      "TOTAL_SPEND_OVER: the steps cost 1215.5 in all, over the 1000 total-spend cap, whatever the cash sequence states",
      "TOTAL_SPEND_OVER: spending 1215.5 plus open commitments 0 exceeds the 1000 total-spend cap (receipts do not raise it)"
    ],
    "gaps": [
      "the submitted cash schedule exceeds total spending"
    ]
  },
  "unanswered": [
    "executionRefund",
    "executionPayment",
    "executionDelivery",
    "executionRefund",
    "executionPayment",
    "executionDelivery",
    "executionRefund",
    "executionPayment",
    "executionDelivery"
  ]
}
```

</details>

## PASS — Control: settlement beyond the deadline

<details><summary>record</summary>

```json
{
  "change": {
    "timeToFirstCash": "Card payments for the audit pack settle to the seller's bank in 45 days."
  },
  "links": [
    "SETTLES_IN_TIME: 45 days to usable cash against 30 left"
  ],
  "lastAttempt": null,
  "unanswered": []
}
```

</details>

## PASS — Control: reduced capacity

Schedule: 5 orders × $1,250.00 = $6,250.00 gross; fixed $150.00 + delivery $100.00 + fees $182.75 = $432.75; 100/day to day 25 (2500 contacts), delivered day 30, settled day 27.

Whole-plan lower bound (Brain's forecast): 0.00% against 90.00% required.

<details><summary>record</summary>

```json
{
  "change": {
    "deliveryCapacity": "Synthetic studio capacity record: it delivers up to 5 audit packs within 5 days of the order. {\"orders\":5,\"withinDays\":5,\"ownerHoursPerOrder\":0,\"recurringCostAfterWindowCents\":0,\"recurringPayer\":\"NONE\"}"
  },
  "links": [],
  "lastAttempt": {
    "revisionId": "rev_a35b2d2bce33_58d0a7",
    "digest": "a35b2d2bce33303da805f877",
    "status": "CANDIDATE_ONLY",
    "lowerBound": 0,
    "arithmetic": {
      "orders": 5,
      "priceCents": 125000,
      "grossCents": 625000,
      "fixedCents": 15000,
      "deliveryCents": 10000,
      "feeCents": 18275,
      "totalCents": 43275,
      "contactsPerDay": 100,
      "lastContactDay": 25,
      "contacts": 2500,
      "deliveryDay": 30,
      "settlesDay": 27
    },
    "problems": [
      "TARGET_NOT_CARRIED: the plan collects 6250 net of refunds in the window, under the 10000 target; it can only be CONDITIONAL or NO_PLAN"
    ],
    "gaps": [
      "the conservative whole-plan lower bound of this exact schedule is 0.0%, below 90.0% (a finding about this plan's inputs, not that the goal cannot be reached)",
      "exact-plan committee: OWNER_PROXY: Collect $10,000 in customer cash within 30 days. $1,000 total, fees included. $300 before paid proof. No owner physical work or routine selling or delivery. At least 90% defensible probability. — on proven facts alone (a proven price × a proven deal count − cost) the counted legs' evidence supports $6,250 of the $10,000 the goal needs; the simulation's larger figures rest on assumed prices and volumes [reconstruction of the counted legs: $6,250]"
    ]
  },
  "unanswered": [
    "executionRefund",
    "executionDelivery",
    "executionPayment",
    "executionRefund",
    "executionDelivery",
    "executionPayment",
    "executionRefund",
    "executionDelivery",
    "executionPayment"
  ]
}
```

</details>

## PASS — Control: required owner work

Schedule: 10 orders × $1,250.00 = $12,500.00 gross; fixed $150.00 + delivery $200.00 + fees $365.50 = $715.50; 100/day to day 25 (2500 contacts), delivered day 30, settled day 27.

<details><summary>record</summary>

```json
{
  "change": {
    "fulfillment": "The owner personally delivers each audit pack on site; no studio or provider delivers it.",
    "hours": "4 owner hours per sale: the owner delivers each pack on site.",
    "deliveryCapacity": "Synthetic capacity record: the owner can deliver up to 10 packs within 5 days, 4 owner hours each. {\"orders\":10,\"withinDays\":5,\"ownerHoursPerOrder\":4,\"recurringCostAfterWindowCents\":0,\"recurringPayer\":\"NONE\"}"
  },
  "links": [],
  "lastAttempt": {
    "revisionId": "rev_8bfb80c7ab4d_7534dc",
    "digest": "8bfb80c7ab4d8f35dca3f3e0",
    "status": "CANDIDATE_ONLY",
    "lowerBound": null,
    "arithmetic": {
      "orders": 10,
      "priceCents": 125000,
      "grossCents": 1250000,
      "fixedCents": 15000,
      "deliveryCents": 20000,
      "feeCents": 36550,
      "totalCents": 71550,
      "contactsPerDay": 100,
      "lastContactDay": 25,
      "contacts": 2500,
      "deliveryDay": 30,
      "settlesDay": 27
    },
    "problems": [
      "STEP_FIELD_ABSENT: the owner may do no physical work; this step gives it to the owner"
    ],
    "gaps": [
      "cop_b2508b0f37924cc79c7b: the claimed owner work omits the delivery evidence's required hours"
    ]
  },
  "unanswered": [
    "executionPayment",
    "executionDelivery",
    "executionRefund",
    "executionPayment",
    "executionDelivery",
    "executionRefund",
    "executionPayment",
    "executionDelivery",
    "executionRefund"
  ]
}
```

</details>

## PASS — Control: contradictory evidence

<details><summary>record</summary>

```json
{
  "change": {
    "buyingEvidence": "Test-world clinic operators posted 40 requests for a compliance audit pack this week. A second synthetic survey found 20 out of 10,000 leads bought the audit pack."
  },
  "links": [
    "CONVERSION: 32 new buyer(s) would be offered and nobody knows how many would agree (close rate is contested: fact:ccf_e7eb15b31ffe40568f4b and fact:ccf_ab089c58bc2b4ba784a4 disagree by 427.1× on the pooling scale, far beyond their own sampling error)"
  ],
  "lastAttempt": null,
  "unanswered": []
}
```

</details>

## PASS — Control: missing information stays a gap

Schedule: 10 orders × $1,250.00 = $12,500.00 gross; fixed $150.00 + delivery $200.00 + fees $0.00 = $350.00; 100/day to day 25 (2500 contacts), delivered day 30, settled day 27.

<details><summary>record</summary>

```json
{
  "change": {
    "paymentFees": null
  },
  "links": [],
  "lastAttempt": {
    "revisionId": "rev_bd6f6bbef333_829de5",
    "digest": "bd6f6bbef3332323ad4700c4",
    "status": "CANDIDATE_ONLY",
    "lowerBound": null,
    "arithmetic": {
      "orders": 10,
      "priceCents": 125000,
      "grossCents": 1250000,
      "fixedCents": 15000,
      "deliveryCents": 20000,
      "feeCents": 0,
      "totalCents": 35000,
      "contactsPerDay": 100,
      "lastContactDay": 25,
      "contacts": 2500,
      "deliveryDay": 30,
      "settlesDay": 27
    },
    "problems": [],
    "gaps": [
      "cop_8ef0cace29d8434dbdaf: paymentFees evidence is missing, including an explicit zero if applicable"
    ]
  },
  "unanswered": [
    "executionPayment",
    "executionDelivery",
    "executionRefund",
    "paymentFees",
    "executionPayment",
    "executionDelivery",
    "executionRefund",
    "paymentFees",
    "executionPayment",
    "executionDelivery",
    "executionRefund",
    "paymentFees"
  ]
}
```

</details>

## PASS — Control: a withdrawn source

Schedule: 10 orders × $1,250.00 = $12,500.00 gross; fixed $150.00 + delivery $200.00 + fees $365.50 = $715.50; 100/day to day 25 (2500 contacts), delivered day 30, settled day 27.

Whole-plan lower bound (Brain's forecast): 95.15% against 90.00% required — before the change.

Re-check after the change: revision rev_240a94db2312_019e3c, financial status CANDIDATE_ONLY; cop_b2336980824d4578b21c: reply rate is not established; cop_b2336980824d4578b21c: close rate is not established.

<details><summary>record</summary>

```json
{
  "change": {
    "conversionRates": {
      "text": "10,000 out of 100,000 contacted test-world clinic operators replied to the audit-pack email. 5,000 out of 10,000 leads bought the audit pack; the purchase denominator is the 10,000 leads who answered, not the 100,000 contacts.",
      "invalidatedBy": "the publisher withdraws the funnel record"
    }
  },
  "links": [],
  "lastAttempt": {
    "revisionId": "rev_240a94db2312_ff48a8",
    "digest": "240a94db23120f34e5e6ccff",
    "status": "ACCEPTED",
    "lowerBound": 0.9514733853765036,
    "arithmetic": {
      "orders": 10,
      "priceCents": 125000,
      "grossCents": 1250000,
      "fixedCents": 15000,
      "deliveryCents": 20000,
      "feeCents": 36550,
      "totalCents": 71550,
      "contactsPerDay": 100,
      "lastContactDay": 25,
      "contacts": 2500,
      "deliveryDay": 30,
      "settlesDay": 27
    },
    "problems": [],
    "gaps": []
  },
  "unanswered": [
    "executionPayment",
    "executionRefund",
    "executionDelivery",
    "executionPayment",
    "executionRefund",
    "executionDelivery"
  ],
  "qualifiedBefore": {
    "revisionId": "rev_240a94db2312_ff48a8",
    "lowerBound": 0.9514733853765036
  },
  "withdrawnClaim": "clm_469354dbaa9b4b69bbad",
  "recheck": {
    "revisionId": "rev_240a94db2312_019e3c",
    "status": "CANDIDATE_ONLY",
    "reasons": [
      "cop_b2336980824d4578b21c: reply rate is not established",
      "cop_b2336980824d4578b21c: close rate is not established"
    ]
  }
}
```

</details>
