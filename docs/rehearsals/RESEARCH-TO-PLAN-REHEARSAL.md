# Research-to-plan rehearsal — pass/fail record

Generated 2026-11-30T01:56:38.395Z by `npm run rehearsal` (§124). Every world is an isolated, migrated database; the outside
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
    "projectId": "prj_95e37a41f97044ecbb81"
  },
  "contractVersion": 1,
  "contractDigest": "6fdba2ea5d1b1956dc6de201",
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
      "revisionId": "rev_db00cc0e7742_6aedb3",
      "digest": "db00cc0e7742ad55305d462b",
      "status": "CANDIDATE_ONLY",
      "lowerBound": null,
      "problems": [],
      "gaps": [
        "cop_f6e05ad6a70e427e949b: deliveryCapacity evidence does not establish this throughput inside the scheduled delivery window",
        "cop_f6e05ad6a70e427e949b: paymentFees evidence is missing, including an explicit zero if applicable",
        "cop_f6e05ad6a70e427e949b: executionSuccess needs sized joint evidence, or executionDelivery + executionPayment + executionRefund components, for delivered, accepted, settled and unrefunded orders within the plan's turnaround and refund windows",
        "cop_f6e05ad6a70e427e949b: executionFixedCosts needs a current source covering this contact volume and window"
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
      "revisionId": "rev_f92491a7c7c8_e232ef",
      "digest": "f92491a7c7c833b1debd63b2",
      "status": "CANDIDATE_ONLY",
      "lowerBound": null,
      "problems": [],
      "gaps": [
        "cop_476a4781d05d44ac9a0b: deliveryCapacity evidence does not establish this throughput inside the scheduled delivery window",
        "cop_476a4781d05d44ac9a0b: paymentFees evidence is missing, including an explicit zero if applicable",
        "cop_476a4781d05d44ac9a0b: executionSuccess needs sized joint evidence, or executionDelivery + executionPayment + executionRefund components, for delivered, accepted, settled and unrefunded orders within the plan's turnaround and refund windows",
        "cop_476a4781d05d44ac9a0b: executionFixedCosts needs a current source covering this contact volume and window"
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
      "revisionId": "rev_85fd81729e10_1ddfbb",
      "digest": "85fd81729e1004a4e82d5c05",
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
      "revisionId": "rev_6ab1fef2c733_4f4728",
      "digest": "6ab1fef2c733a36b0b96ed15",
      "status": "CANDIDATE_ONLY",
      "lowerBound": null,
      "problems": [
        "STEP_FIELD_ABSENT: the owner may do no physical work; this step gives it to the owner"
      ],
      "gaps": [
        "cop_f04dfc9d2a2f4c53a677: hours is assumed (assumption)",
        "cop_f04dfc9d2a2f4c53a677: deliveryCapacity evidence does not establish this throughput inside the scheduled delivery window",
        "cop_f04dfc9d2a2f4c53a677: paymentFees evidence is missing, including an explicit zero if applicable",
        "cop_f04dfc9d2a2f4c53a677: executionSuccess needs sized joint evidence, or executionDelivery + executionPayment + executionRefund components, for delivered, accepted, settled and unrefunded orders within the plan's turnaround and refund windows",
        "cop_f04dfc9d2a2f4c53a677: executionFixedCosts needs a current source covering this contact volume and window"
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
    "executionSuccess",
    "executionFixedCosts",
    "paymentFees",
    "executionDelivery",
    "deliveryCapacity"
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
      "candidate": "fitout",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_2ebe2d5f01124569b65a"
    },
    {
      "round": 0,
      "field": "revenueRange",
      "candidate": "fitout",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_a085ff5ce90a4c8a99ce"
    },
    {
      "round": 0,
      "field": "buyerVolume",
      "candidate": "translation",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_7641f10854d34034a5bd"
    },
    {
      "round": 0,
      "field": "revenueRange",
      "candidate": "translation",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_241adee118cc42ecaf18"
    },
    {
      "round": 0,
      "field": "revenueRange",
      "candidate": "tender",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_771dba2fc9db4f199a89"
    },
    {
      "round": 0,
      "field": "buyerVolume",
      "candidate": "tender",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_9073e81064e84203a87b"
    },
    {
      "round": 0,
      "field": "revenueRange",
      "candidate": "staging",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_9f4477c6162c44e59a5a"
    },
    {
      "round": 0,
      "field": "buyerVolume",
      "candidate": "staging",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_1a227f2c03b1476e9144"
    },
    {
      "round": 1,
      "field": "requiredCapital",
      "candidate": "staging",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_bca4cf9bdd62435bbdc6"
    },
    {
      "round": 1,
      "field": "timeToFirstCash",
      "candidate": "staging",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_69ffdefaaa80438eb22c"
    },
    {
      "round": 1,
      "field": "buyingEvidence",
      "candidate": "staging",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_2454a01c6edb46b0b794"
    },
    {
      "round": 1,
      "field": "conversionRates",
      "candidate": "staging",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_c5b23a2b7db447a18847"
    },
    {
      "round": 1,
      "field": "fulfillment",
      "candidate": "staging",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_0caddbe881c643839567"
    },
    {
      "round": 1,
      "field": "directCosts",
      "candidate": "staging",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_698bc06803cc49558f1c"
    },
    {
      "round": 1,
      "field": "directCosts",
      "candidate": "tender",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_6600221459094df79d63"
    },
    {
      "round": 1,
      "field": "timeToFirstCash",
      "candidate": "tender",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_9d961c44d3464233aca9"
    },
    {
      "round": 1,
      "field": "requiredCapital",
      "candidate": "tender",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_ff1a351907d441078d2a"
    },
    {
      "round": 1,
      "field": "conversionRates",
      "candidate": "tender",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_565b9c3fd82144e38b22"
    },
    {
      "round": 1,
      "field": "fulfillment",
      "candidate": "tender",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_ddaa4795c83c42bbb20b"
    },
    {
      "round": 1,
      "field": "buyingEvidence",
      "candidate": "tender",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_bdc74ceb0534412dbfe4"
    },
    {
      "round": 1,
      "field": "requiredCapital",
      "candidate": "translation",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_9da8c036a03b4f46bb98"
    },
    {
      "round": 1,
      "field": "timeToFirstCash",
      "candidate": "translation",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_ffad5dd7d2f14095b552"
    },
    {
      "round": 1,
      "field": "directCosts",
      "candidate": "translation",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_58da5f3d13f94691898c"
    },
    {
      "round": 1,
      "field": "fulfillment",
      "candidate": "translation",
      "outcome": "UNANSWERED: no record exists"
    },
    {
      "round": 1,
      "field": "buyingEvidence",
      "candidate": "translation",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_9579eb3e4c0e410ca187"
    },
    {
      "round": 1,
      "field": "conversionRates",
      "candidate": "translation",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_d7b192cc995841038b59"
    },
    {
      "round": 1,
      "field": "directCosts",
      "candidate": "fitout",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_8b82c97480114d6ba14f"
    },
    {
      "round": 1,
      "field": "fulfillment",
      "candidate": "fitout",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_6479135c9370428597d2"
    },
    {
      "round": 1,
      "field": "requiredCapital",
      "candidate": "fitout",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_eff98a51e0b54d0bac04"
    },
    {
      "round": 1,
      "field": "timeToFirstCash",
      "candidate": "fitout",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_c89c434e87164a8ba67c"
    },
    {
      "round": 1,
      "field": "conversionRates",
      "candidate": "fitout",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_7d9d29b5f6834fff880f"
    },
    {
      "round": 1,
      "field": "buyingEvidence",
      "candidate": "fitout",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_78ba04441c60424486c7"
    },
    {
      "round": 1,
      "field": "revenueRange",
      "candidate": "audit",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_1f0b600f5c154164a15c"
    },
    {
      "round": 2,
      "field": "conversionRates",
      "candidate": "audit",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_c48add09901e4d439a64"
    },
    {
      "round": 2,
      "field": "requiredCapital",
      "candidate": "audit",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_6f3dff1e2f1b43a99d2a"
    },
    {
      "round": 2,
      "field": "directCosts",
      "candidate": "audit",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_0e68ec86477a4cea8e67"
    },
    {
      "round": 2,
      "field": "timeToFirstCash",
      "candidate": "audit",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_232ee4f9b7cf4f4bb16d"
    },
    {
      "round": 2,
      "field": "fulfillment",
      "candidate": "audit",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_0008dacff64047d0a1be"
    },
    {
      "round": 2,
      "field": "buyingEvidence",
      "candidate": "audit",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_c7055e8ee6624a2d8b6b"
    },
    {
      "round": 2,
      "field": "buyerVolume",
      "candidate": "audit",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_c23a01a0a9fb4ae1ac54"
    },
    {
      "round": 2,
      "field": "buyerVolume",
      "candidate": "labels",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_ebc61c7aa499494a8663"
    },
    {
      "round": 2,
      "field": "revenueRange",
      "candidate": "labels",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_cf498961706344b8b014"
    },
    {
      "round": 3,
      "field": "requiredCapital",
      "candidate": "labels",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_77e217c0a4844279830f"
    },
    {
      "round": 3,
      "field": "conversionRates",
      "candidate": "labels",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_cfb840c6e4fa4bc2ad54"
    },
    {
      "round": 3,
      "field": "timeToFirstCash",
      "candidate": "labels",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_c659338a14824b68a8e8"
    },
    {
      "round": 3,
      "field": "directCosts",
      "candidate": "labels",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_36d497d3cd6d422e8e4a"
    },
    {
      "round": 3,
      "field": "fulfillment",
      "candidate": "labels",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_decacf9fe8174efc9833"
    },
    {
      "round": 3,
      "field": "buyingEvidence",
      "candidate": "labels",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_4f84d95ca7974087b7c3"
    },
    {
      "round": 0,
      "field": "executionSuccess",
      "candidate": "staging",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_30232b023ec94fe7b405"
    },
    {
      "round": 0,
      "field": "executionPayment",
      "candidate": "staging",
      "outcome": "UNANSWERED: no record exists"
    },
    {
      "round": 0,
      "field": "executionRefund",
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
      "field": "deliveryCapacity",
      "candidate": "staging",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_bd9ff00e79ab4638912d"
    },
    {
      "round": 0,
      "field": "paymentFees",
      "candidate": "staging",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_0795f48a16eb4853bb63"
    },
    {
      "round": 0,
      "field": "hours",
      "candidate": "staging",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_62e3086afa5148ad91b3"
    },
    {
      "round": 0,
      "field": "executionFixedCosts",
      "candidate": "staging",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_eb7d8f0300c547eaad7e"
    },
    {
      "round": 0,
      "field": "executionRefund",
      "candidate": "labels",
      "outcome": "UNANSWERED: no record exists"
    },
    {
      "round": 0,
      "field": "executionFixedCosts",
      "candidate": "labels",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_8c2231ccc3194215aca8"
    },
    {
      "round": 0,
      "field": "executionSuccess",
      "candidate": "labels",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_496a07b999264288b81d"
    },
    {
      "round": 0,
      "field": "executionPayment",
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
      "field": "deliveryCapacity",
      "candidate": "labels",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_c6a94838686547e68933"
    },
    {
      "round": 0,
      "field": "paymentFees",
      "candidate": "labels",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_ddfdca3a7aa44161a4ce"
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
      "field": "executionSuccess",
      "candidate": "audit",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_bad533e4d571489d9fee"
    },
    {
      "round": 0,
      "field": "executionFixedCosts",
      "candidate": "audit",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_a12007d344d043fb97aa"
    },
    {
      "round": 0,
      "field": "paymentFees",
      "candidate": "audit",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_7a790d96df014fad8f2d"
    },
    {
      "round": 0,
      "field": "executionDelivery",
      "candidate": "audit",
      "outcome": "UNANSWERED: no record exists"
    },
    {
      "round": 0,
      "field": "deliveryCapacity",
      "candidate": "audit",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_ed433e7dbdfd44628672"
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
      "claimId": "clm_be5ea4ce0f72435092d0"
    },
    {
      "round": 0,
      "field": "payer",
      "candidate": "labels",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_19d8f747611b43d4a0af"
    },
    {
      "round": 0,
      "field": "payer",
      "candidate": "audit",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_439325efad334e9eabb4"
    },
    {
      "round": 0,
      "field": "executionPayment",
      "candidate": "staging",
      "outcome": "UNANSWERED: no record exists"
    },
    {
      "round": 0,
      "field": "executionRefund",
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
      "field": "executionPayment",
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
      "revisionId": "rev_9ff8d34c6b36_d70d81",
      "digest": "9ff8d34c6b3688872fb6513e",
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
      "revisionId": "rev_e5b82e799bd3_b4bc6c",
      "digest": "e5b82e799bd3e241d40152f6",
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
      "revisionId": "rev_85fd81729e10_f4eef9",
      "digest": "85fd81729e1004a4e82d5c05",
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
      "revisionId": "rev_d88a2bb35201_e35a3c",
      "digest": "d88a2bb35201994b6e6f9ade",
      "status": "CANDIDATE_ONLY",
      "lowerBound": 0.9514733853765036,
      "problems": [
        "STEP_FIELD_ABSENT: the owner may do no physical work; this step gives it to the owner"
      ],
      "gaps": [
        "exact-plan committee: OWNER_PROXY: \"Synthetic: on-site home staging for test-world realtors\" is delivered 10 times — the owner delivers every one: routine owner work, not a business that runs without him [cop_f04dfc9d2a2f4c53a677#fulfilment: \"the card names who does the work\"]"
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
      "revisionId": "rev_d3365e397413_925886",
      "digest": "d3365e3974133ff261195e46",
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
    "revisionId": "rev_d3365e397413_925886",
    "digest": "d3365e3974133ff261195e46",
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
      "revisionDigest": "d3365e3974133ff261195e46",
      "contractDigest": "6fdba2ea5d1b1956dc6de201",
      "scope": "WHOLE_PLAN",
      "engine": {
        "worlds": 2000,
        "basis": "PROBABILITY",
        "reach": 0.9514733853765036,
        "members": [
          "cop_f6e05ad6a70e427e949b"
        ]
      },
      "inputsKey": "d8ca2411238d1894ff4a1757"
    }
  },
  "currentRevision": "rev_d3365e397413_925886"
}
```

</details>

## PASS — Workflow: reviewer objection resolved, publication and completion

Whole-plan lower bound (Brain's forecast): 95.15% against 90.00% required.

<details><summary>record</summary>

```json
{
  "objectedRevision": "rev_d3365e397413_925886",
  "blockedBy": [
    "unresolved independent review by rehearsal-skeptic: the complete-order record must be shown to define success as delivered, accepted, settled and unrefunded within this schedule",
    "no independent PASS review of this exact revision; an author review is not independent"
  ],
  "childWithoutAnswer": [
    "REVIEW_CONDITION_UNANSWERED"
  ],
  "childRevision": "rev_97e15598234a_d2a80e",
  "childDigest": "97e15598234abff250aa87e5",
  "childLowerBound": 0.9514733853765036,
  "reviews": [
    {
      "revisionId": "rev_d3365e397413_925886",
      "reviewer": "rehearsal-skeptic",
      "verdict": "REVISE",
      "reasons": "the complete-order record must be shown to define success as delivered, accepted, settled and unrefunded within this schedule",
      "conditions": [
        {
          "opportunityId": "cop_f6e05ad6a70e427e949b",
          "link": "FULFILMENT",
          "basis": "EVIDENCE",
          "field": "executionSuccess",
          "why": "whether the record counts acceptance and refunds inside 5 and 30 days decides the operational bound"
        }
      ]
    },
    {
      "revisionId": "rev_d3365e397413_925886",
      "reviewer": "rehearsal-reviewer",
      "verdict": "PASS",
      "reasons": "recomputed the schedule",
      "conditions": []
    },
    {
      "revisionId": "rev_97e15598234a_d2a80e",
      "reviewer": "rehearsal-skeptic",
      "verdict": "PASS",
      "reasons": "condition answered against executionSuccess",
      "conditions": []
    },
    {
      "revisionId": "rev_97e15598234a_d2a80e",
      "reviewer": "rehearsal-reviewer",
      "verdict": "PASS",
      "reasons": "recomputed: 10 orders, $12,500 gross, $715.50 costs",
      "conditions": []
    }
  ],
  "final": {
    "revisionId": "rev_97e15598234a_d2a80e",
    "qualifies": true,
    "goalStatus": "QUALIFYING_PLAN",
    "satisfiesGoal": true
  }
}
```

</details>

## PASS — Workflow: changed evidence invalidates the old approval

Re-check after the change: revision rev_bef970f60b26_959e84, financial status CANDIDATE_ONLY; TOTAL_SPEND_OVER: the steps cost 1590.5 in all, over the 1000 total-spend cap, whatever the cash sequence states; TOTAL_SPEND_OVER: spending 1590.5 plus open commitments 0 exceeds the 1000 total-spend cap (receipts do not raise it); the submitted cash schedule exceeds total spending.

<details><summary>record</summary>

```json
{
  "newEvidence": "Synthetic processor fee schedule (revised): 9.9% plus $0.30 per card payment. {\"basisPoints\":990,\"fixedCents\":30}",
  "researchDoorApplied": false,
  "newClaim": "clm_80a72c85388d414b9d34",
  "staleBecause": [
    "the record of opening cop_f6e05ad6a70e427e949b (its card, facts or agreements) changed since publication",
    "the quantitative evidence or source validity changed since the exact-plan forecast"
  ],
  "finalizeAgain": [
    "the record of opening cop_f6e05ad6a70e427e949b (its card, facts or agreements) changed since publication",
    "the quantitative evidence or source validity changed since the exact-plan forecast"
  ],
  "recheck": {
    "revisionId": "rev_bef970f60b26_959e84",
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
      "claimId": "clm_aff76700ba58404688e9"
    },
    {
      "round": 1,
      "field": "conversionRates",
      "candidate": "dentists",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_7a2cb4c14e8b4030b076"
    },
    {
      "round": 1,
      "field": "conversionRates",
      "candidate": "opticians",
      "outcome": "VERIFIED and applied to the card",
      "claimId": "clm_75a0c043562b40379439"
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
        "COMPARABLE: 3 independent observation(s) after transfer, spread between populations 0.300 on the logit scale; adjusted: fact:ccf_23d08487f2cb43df99b6 (published-rate selection ×0.7–1), fact:ccf_3d4e555492564300a2e7 (published-rate selection ×0.7–1), fact:ccf_14c70a6500ee45a3be8a (published-rate selection ×0.7–1)."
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
        "COMPARABLE: 3 independent observation(s) after transfer, spread between populations 0.300 on the logit scale; adjusted: fact:ccf_23d08487f2cb43df99b6 (published-rate selection ×0.7–1), fact:ccf_3d4e555492564300a2e7 (published-rate selection ×0.7–1), fact:ccf_14c70a6500ee45a3be8a (published-rate selection ×0.7–1).",
        "Not as precise as wanted; the most precise route was COMPARABLE."
      ]
    }
  ],
  "accepted": {
    "revisionId": "rev_37b246bd5976_e17ac4",
    "digest": "37b246bd59763ddec4097614",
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
              "COMPARABLE: 3 independent observation(s) after transfer, spread between populations 0.300 on the logit scale; adjusted: fact:ccf_23d08487f2cb43df99b6 (published-rate selection ×0.7–1), fact:ccf_3d4e555492564300a2e7 (published-rate selection ×0.7–1), fact:ccf_14c70a6500ee45a3be8a (published-rate selection ×0.7–1)."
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
              "COMPARABLE: 3 independent observation(s) after transfer, spread between populations 0.300 on the logit scale; adjusted: fact:ccf_23d08487f2cb43df99b6 (published-rate selection ×0.7–1), fact:ccf_3d4e555492564300a2e7 (published-rate selection ×0.7–1), fact:ccf_14c70a6500ee45a3be8a (published-rate selection ×0.7–1).",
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
        "cop_937da9dc025d43de9d1d: deliveryCapacity evidence does not establish this throughput inside the scheduled delivery window",
        "cop_937da9dc025d43de9d1d: paymentFees evidence is missing, including an explicit zero if applicable",
        "cop_937da9dc025d43de9d1d: executionSuccess needs sized joint evidence, or executionDelivery + executionPayment + executionRefund components, for delivered, accepted, settled and unrefunded orders within the plan's turnaround and refund windows",
        "cop_937da9dc025d43de9d1d: executionFixedCosts needs a current source covering this contact volume and window"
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
  "revisionId": "rev_932f873cea1d_92c104"
}
```

</details>

## PASS — Control: lower purchase rate

Schedule: 10 orders × $1,250.00 = $12,500.00 gross; fixed $150.00 + delivery $200.00 + fees $365.50 = $715.50; 100/day to day 25 (2500 contacts), delivered day 30, settled day 27.

Whole-plan lower bound (Brain's forecast): 26.90% against 90.00% required.

<details><summary>record</summary>

```json
{
  "change": {
    "conversionRates": "10,000 out of 100,000 contacted test-world clinic operators replied to the audit-pack email. 500 out of 10,000 leads bought the audit pack; the purchase denominator is the 10,000 leads who answered, not the 100,000 contacts."
  },
  "links": [],
  "lastAttempt": {
    "revisionId": "rev_1876558cbd7b_f0ba66",
    "digest": "1876558cbd7bb0725daf24e2",
    "status": "CANDIDATE_ONLY",
    "lowerBound": 0.2689733853765036,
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
      "the conservative whole-plan lower bound of this exact schedule is 26.9%, below 90.0% (a finding about this plan's inputs, not that the goal cannot be reached)"
    ]
  },
  "unanswered": [
    "executionPayment",
    "executionRefund",
    "executionDelivery",
    "executionPayment",
    "executionRefund",
    "executionDelivery",
    "executionPayment",
    "executionRefund",
    "executionDelivery"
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
    "revisionId": "rev_37b3346edf00_3010f1",
    "digest": "37b3346edf006bd0747e2183",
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
    "revisionId": "rev_92186e14aa98_6eac0f",
    "digest": "92186e14aa9870019f4a731f",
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
    "revisionId": "rev_37ef68e4abe9_ee5b15",
    "digest": "37ef68e4abe93f2d2825537a",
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
    "executionPayment",
    "executionRefund",
    "executionDelivery",
    "executionPayment",
    "executionRefund",
    "executionDelivery",
    "executionPayment",
    "executionRefund",
    "executionDelivery"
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
    "revisionId": "rev_e5371c806a05_6a45bd",
    "digest": "e5371c806a054f563992b729",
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
      "cop_1a854f7eb06f486e865f: the claimed owner work omits the delivery evidence's required hours"
    ]
  },
  "unanswered": [
    "executionDelivery",
    "executionPayment",
    "executionRefund",
    "executionDelivery",
    "executionPayment",
    "executionRefund",
    "executionDelivery",
    "executionPayment",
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
    "CONVERSION: 32 new buyer(s) would be offered and nobody knows how many would agree (close rate is contested: fact:ccf_fa109cdcd5204f10a9e5 and fact:ccf_a640a06ae7c4454b816d disagree by 427.1× on the pooling scale, far beyond their own sampling error)"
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
    "revisionId": "rev_38ac6a7dfda7_6e073c",
    "digest": "38ac6a7dfda7a88de6c96599",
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
      "cop_87f6c645edd049df929e: paymentFees evidence is missing, including an explicit zero if applicable"
    ]
  },
  "unanswered": [
    "executionDelivery",
    "executionPayment",
    "executionRefund",
    "paymentFees",
    "executionDelivery",
    "executionPayment",
    "executionRefund",
    "paymentFees",
    "executionDelivery",
    "executionPayment",
    "executionRefund",
    "paymentFees"
  ]
}
```

</details>

## PASS — Control: a withdrawn source

Schedule: 10 orders × $1,250.00 = $12,500.00 gross; fixed $150.00 + delivery $200.00 + fees $365.50 = $715.50; 100/day to day 25 (2500 contacts), delivered day 30, settled day 27.

Whole-plan lower bound (Brain's forecast): 95.15% against 90.00% required — before the change.

Re-check after the change: revision rev_ab22988da33d_e926fc, financial status CANDIDATE_ONLY; cop_1c407f394aed4a56bdcf: reply rate is not established; cop_1c407f394aed4a56bdcf: close rate is not established.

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
    "revisionId": "rev_ab22988da33d_7d9459",
    "digest": "ab22988da33d7f907a807ea6",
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
    "executionDelivery",
    "executionPayment",
    "executionRefund",
    "executionDelivery",
    "executionPayment",
    "executionRefund"
  ],
  "qualifiedBefore": {
    "revisionId": "rev_ab22988da33d_7d9459",
    "lowerBound": 0.9514733853765036
  },
  "withdrawnClaim": "clm_579e68e4567f484fb211",
  "recheck": {
    "revisionId": "rev_ab22988da33d_e926fc",
    "status": "CANDIDATE_ONLY",
    "reasons": [
      "cop_1c407f394aed4a56bdcf: reply rate is not established",
      "cop_1c407f394aed4a56bdcf: close rate is not established"
    ]
  }
}
```

</details>
