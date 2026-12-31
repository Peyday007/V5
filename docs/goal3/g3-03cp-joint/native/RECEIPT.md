# G3 changed-path native TypeScript diagnostic slice — 2026-12-31T21:31Z

Exact current source: Peyday007/V5 b1308eaa336ad2769076aee1379a1b885cc0f0b5.
Scope: only cash/{effects,perform,conditions}.ts and quant/{ledger,forecast}.ts, plus necessary direct dependency refresh. Parent owns durable checkpoint and remote write.

Original repository package manifest and strict tsconfig both match remote Git blob identities. The package declares TypeScript ^5.7.2; the existing actual installed compiler is 5.9.3 (compiler.version and compiler-config.sha256). The narrow config changes include list only to the five targets; the native compiler still checks transitively imported source. Dependency scaffold came from previous local G2 actual installed-app scaffold and earlier exact G3 pure source; this is not a complete exact repository closure. source-identities.tsv hashes 44 files (5 target, 37 other directly imported local dependencies, repository config and package manifest); each matches current remote Git blob. Dynamic indirect imports and transitive dependency sources not all exact, complete repository dependencies not installed afresh.

Command: cd app && ./node_modules/.bin/tsc -p tsconfig.g3.json
- Stage 1: exit 2, 497 compiler error header lines (510 output lines); 23 errors in 5 target paths. The earliest directly demonstrated cause was old/missing local direct import files, not proven defects in the exact current target source.
- Stage 2: retrieved current immutable blobs for missing/stale 13 directly imported files, independently Git hash-verified local contents. Exit 2; target errors 0, compiler error headers 440 (454 lines).
- Stage 3: checked remaining 24 directly imported local dependencies for identity; 15 already exact, 9 stale and refreshed from immutable source. All 44 verified identity records now match. Exit 2, 12s; target errors 0, 471 compiler error headers (485 lines). Stage3 log SHA256 e21881a5e110e44c63df60946c749b4c86d99b702991470e76975efe2f42c009; manifest SHA256 b5983eac345b5edd9424f3ce6286b34e076ac5792d2b79b84c7c2d46d6b25338.

Decision: no direct diagnosed native compiler defect in exact five changed files after all direct relative TS imports were exact. This is bounded diagnostic evidence, NOT a successful clean compile/native integration pass. Transitive source mismatch/missing dependencies still generate errors (e.g. DB transactions exports, manufacturing domain, missing domain modules); no cause attributed to actual current source until dependency identity confirmed. Forecast target zero diagnostics already had exact pure-domain/forecast proof and is not new acceptance evidence. No source patch, remote write, production action, cost, or fabricated proof.

Next: parent can reuse this receipt and focus on native PostgreSQL/effect/runtime or current G2/G3 genuine outcome evidence. Full application compile requires exact full dependency closure; no need repeat this slice on unchanged sources.
