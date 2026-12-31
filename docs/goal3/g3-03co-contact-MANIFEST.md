# G3-03co confirmed receipt identity and need closure (controlled)

Observed 2026-12-31 21:19:11 UTC. Local disjoint worker, no remote writes. G3 input 98779dd8aa5f0eac960c568277a148ab531585c0 / CP c8e50c547e6384daa280db708de81227aa3f12c7, V4 #2 G3 handoff 8264570425, exact supervisor retry correction 8264815414 is separate worker. G2 current handoff 8265401823. Original blobs read using exact GitHub refs, local copies verified by git hash-object.

## Confirmed contact receipt

- server/services/cash/effects.ts: 12c1583db5f8eef0a0ca46c5ecba4123ccc1a44e -> ca8d9c394c44a09e7cc84acd15d0fff7f74f8257
- server/services/cash/perform.ts: 5780033e63ec352861bdf3718980378d1573a0e6 -> 3cbeb430d484f7dbbaa0bbcbc786c75a3410ac4b
- A bare key on actionsFor (unscoped SQL) previously suppressed actual local confirmed action and let conflicts falsely close uncertainty. Native recordAction returns the winner of ON CONFLICT (project_id, request_key), even if payload differs. Validate same project/opening/key/action/BRAIN/receipt/original grant before audit, current transition or uncertainty resolution; different project row cannot suppress local action. A matching but foreign-only intent is not genuine absent legacy; an operation belonging to a different project is held without writing its reference into local records. Genuine legacy with no previous action may be attributed explicitly at RECORD time by current authority, existing exact recorded legacy action keeps its historically recorded grant. Dedicated conflict need requires explicit reconciliation rather than receipt-only auto-close.
- Reconcile tick routes contact through exact witness (including existing READY continuation) rather than naked key; repeat exact confirmed records do not emit repeated successful result. Continuation still requires current native API grant and does not send.
- Controlled same-input actual native source excerpts and native action/event SQL on isolated SQLite, state/authority/needs/receipt fixtures: 7/20 -> 20/20. Red exit1, green exit0. Thirteen corrections, retained matching local + foreign prior intent, actual original-key current API continuation and denial, genuinely absent legacy, unrelated occurrence, identical uniqueness collision and exact receipt replay. Includes actual beginExecution and actionContext from unchanged exact source. No native PG or real provider.
- Exact reversible contact.patch and TypeScript transform / ESM syntax 2/2, test replay.cjs, red.json/green.json and contact.sha256.

## Unattributed need condition

- server/services/cash/conditions.ts: 0f0f0fa67db6bb1798d69bc9295612e34b038bca -> 103c3aba5370c9776a8ec5231cb1fad6dfc6a319.
- Actual readNeedCondition plus native actionsFor SQL against isolated SQLite with controlled operation read: 6/11 -> 11/11 (red exit1, green exit0). Five false closures corrected: foreign evidence row, foreign provider operation, other opening, wrong commercial action, unconfirmed operation. Valid same local PERSON evidence and null-correlation legacy local reference preserved; explicit attribution conflict cannot auto-verify. Exact reversible conditions.patch; native TS transform / ESM syntax pass. Tests conditions-replay.cjs, conditions-red.json/conditions-green.json, conditions.sha256.

## Unchanged exact test input identities

- server/services/cash/opportunities.ts = 71ee79a9ee97702645d49a56f9dc05f666bb26ba
- server/services/cash/authority.ts = 8d3818cb5cff2c7824857974f138e1119d8a833d
- server/repos/cashActions.ts = 1f29b76ec63ee8e193de04a2361e778e08a8047c
- server/repos/cashMode.ts = 86679bb81a8c8dbc3c17a8117956ed37a1270e3d

No new native market claim or full app/PG/test-suite pass. Prior 86/86 send-time effect and 12/12 continuation results remain scoped to prior receipts; no unchanged source replay. Current fresh 20/20 includes actual changed receipt/reconciliation path plus unchanged native beginExecution API gate. G3 coordinated owner alone performs branch CAS, G2 reads exact delta only. Remaining independent market outcome/plan revalidation, actual final effect/native PG proof and current joint integration are not established by these controlled tests.
