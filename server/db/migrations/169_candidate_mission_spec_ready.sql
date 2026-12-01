-- ---------------------------------------------------------------------------
-- CANDIDATE MISSION-SPEC READINESS (2026-12-01, §129)
-- ---------------------------------------------------------------------------
--
-- Whether a candidate's judgment carries a compiled `missionSpec`, as a column,
-- so the research launch window and the research-slot reader stop reading every
-- queued candidate's judgment to ask. Production 2026-12-01: the
-- `judgment LIKE '%"missionSpec"%'` scan over 6,872 queued candidates took 62 s
-- of a 237 s research-slot read, and `nextLaunchable` 162 s.
--
-- Written beside the judgment by its two writers (`recordJudgment`,
-- `attachMissionSpec`). NULL means "not yet derived": the launch predicate then
-- asks the judgment as before, and a tick pass derives queued rows in batches,
-- so no migration rewrites the table at boot.
-- ---------------------------------------------------------------------------

ALTER TABLE russell_candidates ADD COLUMN mission_spec_ready INTEGER;

CREATE INDEX IF NOT EXISTS idx_russell_candidates_launchable ON russell_candidates (state, mission_spec_ready, project_id);
