# G3-03ck final authorized contact wait must fit recovery lease
Exact V5 G3 observed 81b8ba07889c50c520c079b7a1f647d9e37c12bb / CP a9533814e96bb063d324c626e197409b2b06239e, V4 G2 87cd5d535ce9e08e80e860634f50d8de802c1c84 / handoff #8261684074. Local isolated replay only. No new release, grants, calls or reservations, no real contact or provider use.

The previous final gate refused contact only after the 15-minute recovery lease expired. A slow authorization read could complete at t=10m01s, leaving 4m59s, and invoke a mock provider with the configured 5-minute maximum wait. A response that consumes its bound can outlive the executor lease. Equal wait budget and remaining lease also admitted. Reproduced through exact native prepare/outreach/sendCommercialEffect/runExternalEffect/stop reader and writer/SQLite SELECT with controlled dependencies/operation persistence and mock provider. No concurrent PG or actual market incident inferred.

Minimal final gate fix after positive recheck: calculate remaining milliseconds against the already armed recovery deadline; invalid/expired clocks fail closed. If remaining time is not strictly longer than the provider's bounded wait, throw the existing OperationInProgress, leave the conservative SENT marker and avoid provider invocation/possible stale attempt rewrite, exactly as the existing expired gate. Known negative checks within a still-live lease retain existing no-send closure as INTENT/FAILED + recoverable NOT_AUTHORIZED; an expired lease never alters possibly recoverer-owned bookkeeping. Valid >5-minute residual lease and ordinary contact remain admissible. No await inserted between this check and IO. The exact additional check does not serialize SQL dependency reads with external IO, nor prove DB writes settle before the lease threshold.

Controlled **56/58 -> 58/58**, preceding 51/51 contact/replay/stop safeguards retained, 7 added controls including unreadable/expired clock, rejection of too-short and equal remaining time, positive >wait, known hold immediately before lease end and expired-hold no rewrite. Production constants represented exactly by controlled 15-minute deadline and 5-minute provider bound. Current G2-143 projected retry path against the new external.ts **21/21**, matching existing source projection (operate 0f92d69cb16e28d45ff2144aa3f614cb504a170a, idempotency a6e9c81fd02697b90b9d37765c1770d6d6990fd4). No G2 source mutation.

Native remote hashes verified independently at exact V5 G3 head:
- server/services/effects/external.ts 28220959dcc0f91092c392f16adbf4993834415f -> a1bbea01f1336e0e75a19f96119793031bde27f0
- server/services/cash/effects.ts fa76522350dc42ca4995705a8a24353e588609a5
- server/services/cash/authority.ts e23a6f679388f9488f13da25b472e20bf89cbf92 (root precision work is separate)
- server/repos/cashMode.ts 86679bb81a8c8dbc3c17a8117956ed37a1270e3d
- server/services/cash/perform.ts dfb13052655804dcccec9112ece5861bedc96dfd
- server/services/cash/outreach.ts 9baf70da6ddb31833ee8a45975aa39aa93eacdec
- server/repos/cashPortfolio.ts 519dfeec5c1da9f6778db6c9b689258dbf6b0a01
- server/repos/idempotency.ts a6e9c81fd02697b90b9d37765c1770d6d6990fd4

Forward/reverse `lease.patch` reproduces exact source bytes; complete native file node stripTypeScriptTypes transform -> MJS then node --check passes (direct node --check on raw TS under CJS without project module context did not parse TS imported type). Controlled replay invocation:
`node --disable-warning=ExperimentalWarning replay.cjs effects.ts external.before.ts authority.ts cashMode.ts perform.ts outreach.ts cashPortfolio.ts` red exit 1; substitute external.ts green exit 0. G2 existing native harness `experiments/glass_ball/g2_143/g3` retained 21/21; local exact prior retry-composed.cjs and projected source set. See receipt hashes below.
PG executables psql, postgres, pg_ctl absent, no local container runtime binary or dependency-backed PGlite usable found; no new installs, no external services or credentials. Native full PG true concurrent commit/stop and last external dependency read vs independent concurrent change remain explicitly NOT_PROVEN. Next: sole protected release owner arrange native authorized PG replay and reviewed serialization protocol; no speculative locks spanning actual network IO. Actual independently challenged multi-case market receipts also remain absent.
6ffc2870467f02746d834726f5f5b894a40d70f5cd1551eb7a626d028494b14d  lease.patch
f9d14c90832a344dffcebf96241c3ebb123843b1326cf500f24bb44c3920f57f  replay.cjs
ab48004d13448f32ed849f414f524f40038a9dabd892e6b0e3c6fb3719152ba2  red.json
4a5614c3fc98cb3024784ba2bdf69db182d34c188aa2cec508224e5a0de0a95e  green.json
77df0f38fc5115002ef59917c622117e3b4b5d19b4640e153962c68eb1e7cffe  g2-retry-green.json
