# Independent current G3 qualifying state/readback challenge
Existing G3 current exact receiving session 78123689c22ae8b6b7b1d8a3215f871955bb793c, native register 447a9410eacee010b442f561dcd49dcd017a86f6 and contact a800769b4ece9463911855afb8e363fecba396d9. Test focused on qualifying (not conditional) publication, recheck same revision and byte-identical payload new actual CHECK ID, inserted after durable FINAL during original finalize postcommit binding await or after finalize returned, with/without newer actor-matching independent review and without republishing. Valid originally reviewed stable control.

Baseline native controlled SQLite 9/19: both bind-injected cases falsely returned published:true, qualifies:true and a current final; both subsequent-read cases incorrectly retained current qualifying FINAL; all four falsely cleared contact/spend negative gates. Native actual register/finalize/state/negative gate call slices, controlled reviewer/fidelity/financial inputs and binding seam, not commercial evidence or real actor authorization. Contact worker local receiving candidate (snapshot session 698da3272b17ad46a15bf4a5e4e71b17f993d8d6, contact b9fe1ccb830b94f87aaf46a5c96206f11237206b) 19/19, historical current truth and holds corrected; distinct check IDs and valid original control retained. Candidate not a release or independent reviewer. Scope native SQLite; no PG or actual live effects, no remote write.

- qualifying-replay.cjs SHA256 ae2f251af82a31342309c05d544e44cdc1824e12726493ff12174caac0244605
- run.sh SHA256 b183642776802546547492bce3843638eaaa1efd674e8640b1541be2571861fd
- red.json SHA256 ae066d16eaaea0c774f623cfff338768c5c08053df2a3f9caf987f157f0a539d
- candidate.json SHA256 7a97b37b37f5618702bab54f7275874e3afeacb3af160785207ddee58d334bfb

Run with ./run.sh before qualifying-replay.cjs or ./run.sh candidate qualifying-replay.cjs. Sources checked by Git blob hashes embedded in both results. Reuses exact existing controlled G3 native adapter/harness wiring from contact worker, only distinct event timing and actual state/returned qualification conditions changed. 

Final candidate received from contact worker (session e78380292618991e1cc44040e6f3ca125f13bc3b prior to fold, exact receiving fold applied in isolated copy) combined session e737dc58111326f206ba5307ec73a0723707fc08, contact 22c4c68608ffe993df7bf744b6cecd4b9ba37ef1, domain planReady 56ef35cc9b91b43b5fbde0589e639bda3c19c8c9. Final independent replay **19/19** exit 0. Both bind-time false qualifying results now historical-only and holds present; both post-return stale reads held; exact valid stable control retained. No effect clearance treated as authorization.
- final.json SHA256 6304675c81487b219f5b30a09b75319d6f50e70caf62d1c77f369d40b21856a2
