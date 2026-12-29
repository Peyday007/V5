import datetime
import io
from copy import deepcopy
from pathlib import Path
import unittest
import subprocess
import zipfile
from unittest.mock import patch

import verify_goals_legacy_replacement as verifier

from verify_goals_legacy_replacement import MACHINE, job_steps, replacement_after, verifier_only


def line(timestamp, machine=MACHINE):
    return (
        f"Deploy to Fly\tRestart it, so persistence means something\t{timestamp} "
        f"Machine {machine} restarted successfully!\n"
    )


class GoalsLegacyReplacementTest(unittest.TestCase):
    launch = datetime.datetime.fromisoformat("2026-12-29T01:53:27.429345+00:00")
    later = "2026-12-29T02:14:01.0000000Z"

    def test_accepts_only_positive_same_machine_restart_after_launch(self):
        self.assertIsNotNone(replacement_after(self.launch, line(self.later)))

    def test_rejects_missing_old_wrong_machine_or_ambiguous_evidence(self):
        for text in ("", line("2026-12-29T01:36:48.1152643Z"),
                     line(self.later, "8d99e47ae63de9"), line(self.later) * 2,
                     line(self.later).replace("restarted successfully!", "restart attempted")):
            with self.subTest(text=text):
                self.assertIsNone(replacement_after(self.launch, text))

    def test_only_exact_running_verifier_may_exclude_itself(self):
        sha = "a" * 40
        run = {"event": "workflow_dispatch", "head_branch": "production",
               "head_sha": sha, "path": ".github/workflows/goals.yml"}
        jobs = [
            {"name": "Goals", "status": "completed", "conclusion": "skipped", "steps": None},
            {"name": "Verify Goals legacy replacement", "status": "in_progress",
             "steps": [{"name": "Verify the production replacement", "status": "in_progress"}]},
        ]
        self.assertTrue(verifier_only(run, jobs, sha, active=True))
        for field, value in (("event", "workflow_run"), ("head_branch", "fork"),
                             ("head_sha", "b" * 40), ("path", ".github/workflows/deploy.yml")):
            self.assertFalse(verifier_only({**run, field: value}, jobs, sha, active=True))
        launched = deepcopy(jobs)
        launched[0]["conclusion"] = "success"
        self.assertFalse(verifier_only(run, launched, sha, active=True))
        waiting = deepcopy(jobs)
        waiting[1]["steps"][0]["status"] = "queued"
        self.assertFalse(verifier_only(run, waiting, sha, active=True))

    def test_actual_skipped_sibling_has_null_steps(self):
        skipped = {"name": "Verify Goals legacy replacement", "status": "completed",
                   "conclusion": "skipped", "steps": None}
        self.assertEqual(job_steps(skipped), [])
        for state in ("success", "failure", None):
            with self.subTest(state=state):
                with self.assertRaises(ValueError):
                    job_steps({**skipped, "conclusion": state})

    def test_legacy_job_receipt_fallback_is_bound_to_exact_attempt_and_step(self):
        # Historical marker observed in the exact authenticated job log;
        # API step-time fields below are controlled fixtures, not live receipts.
        marker = ("2026-12-29T01:53:27.4293510Z GOALS READ LAUNCH: "
                  f"run={verifier.LEGACY_RUN} attempt=1 machine={MACHINE}\n")
        echo = "2026-12-29T01:53:27.0176156Z printf 'GOALS READ LAUNCH: run=%s'\n"
        record = {"id": 162175996530, "run_id": verifier.LEGACY_RUN,
                  "head_sha": verifier.LEGACY_REVISION, "name": "Goals",
                  "status": "completed", "conclusion": "failure", "run_attempt": 1,
                  "steps": [{"name": "Run", "status": "completed", "conclusion": "failure",
                             "started_at": "2026-12-29T01:53:27Z",
                             "completed_at": "2026-12-29T02:00:00Z"}]}
        path = f"repos/{verifier.REPO}/actions/runs/{verifier.LEGACY_RUN}/attempts/1/jobs?per_page=100"
        log_path = f"repos/{verifier.REPO}/actions/jobs/162175996530/logs"

        def check(payload, raw, projected=None, archive=None):
            stages = []
            project = ({"side_effect": subprocess.CalledProcessError(1, "gh")}
                       if projected is None else {"return_value": projected})
            raw_response = ({"side_effect": subprocess.CalledProcessError(1, "gh")}
                            if archive is not None else {"return_value": raw})
            with patch.object(verifier, "legacy_archive_log", return_value=archive) as fallback, \
                    patch.object(verifier, "run_logs", **project), \
                    patch.object(verifier, "data", return_value=payload) as data, \
                    patch.object(verifier, "gh", **raw_response) as gh:
                result = verifier.legacy_launch(stages.append)
                if "LEGACY_JOB_METADATA" in stages:
                    data.assert_called_once_with("api", path)
                if "LEGACY_RAW_LOG" in stages:
                    gh.assert_called_once_with("api", log_path)
                if "LEGACY_ATTEMPT_ARCHIVE" in stages:
                    fallback.assert_called_once_with()
                else:
                    fallback.assert_not_called()
            return result, stages

        good = {"total_count": 1, "jobs": [record]}
        stamp, stages = check(good, echo + marker)
        self.assertEqual(stamp.isoformat(), "2026-12-29T01:53:27.429351+00:00")
        self.assertEqual(stages[-1], "LEGACY_RAW_MARKER")
        recovered, stages = check(good, None, archive=echo + marker)
        self.assertEqual(recovered, stamp)
        self.assertIn("LEGACY_ATTEMPT_ARCHIVE", stages)
        self.assertIsNone(check(good, None, archive=marker * 2)[0])
        self.assertEqual(check(good, marker, projected="unrecognized projection\n")[0], stamp)
        projected = "Goals\tRun\t" + marker
        self.assertEqual(check(good, "", projected=projected)[0], stamp)
        self.assertIsNone(check(good, marker, projected=projected * 2)[0])
        for field, invalid in (("id", 99), ("run_id", 99), ("head_sha", "f" * 40),
                               ("run_attempt", 2), ("name", "Other"),
                               ("status", "in_progress"), ("conclusion", "success")):
            with self.subTest(field=field):
                self.assertIsNone(check({"total_count": 1, "jobs": [{**record, field: invalid}]}, marker)[0])
        for bad_steps in ([], record["steps"] * 2, [{**record["steps"][0], "conclusion": "skipped"}],
                          [{**record["steps"][0], "started_at": "2026-12-29T01:53:28Z"}],
                          [{**record["steps"][0], "completed_at": "2026-12-29T01:53:27Z"}],
                          [{**record["steps"][0], "started_at": None}]):
            with self.subTest(steps=bad_steps):
                self.assertIsNone(check({"total_count": 1, "jobs": [{**record, "steps": bad_steps}]}, marker)[0])
        self.assertIsNone(check({"total_count": 2, "jobs": [record]}, marker)[0])
        self.assertIsNone(check({"total_count": 2, "jobs": [record, record]}, marker)[0])
        for raw in (echo, marker * 2, marker.replace(MACHINE, "8d99e47ae63de9"),
                    marker.replace("attempt=1", "attempt=2"), marker.replace("run=52426729851", "run=9")):
            with self.subTest(raw=raw):
                self.assertIsNone(check(good, raw)[0])

    def test_hold_uses_attempt_archive_only_when_projected_marker_is_absent(self):
        hold = {"name": "Hold full Goals reads during recovery", "conclusion": "failure",
                "started_at": "2026-12-29T13:05:42Z", "completed_at": "2026-12-29T13:05:42Z"}
        jobs = [{"name": "Goals", "run_id": 42, "steps": [hold]}]
        marker = "GOALS: BLOCKED pending verified machine replacement"
        raw = f"2026-12-29T13:05:42.123Z {marker}\n"
        with patch.object(verifier, "run_logs", return_value="") as logs, \
                patch.object(verifier, "data", return_value={"jobs": jobs}), \
                patch.object(verifier, "legacy_archive_log", return_value=raw) as archive:
            self.assertTrue(verifier.held_goals_run(42, 1, jobs))
            archive.assert_called_once_with(42, 1)
            archive.return_value = raw * 2
            self.assertFalse(verifier.held_goals_run(42, 1, jobs))
            archive.return_value = raw.replace("42.123Z", "43Z")
            self.assertFalse(verifier.held_goals_run(42, 1, jobs))
            archive.reset_mock()
            logs.return_value = f"Goals\t{hold['name']}\t{raw}" * 2
            self.assertFalse(verifier.held_goals_run(42, 1, jobs))
            archive.assert_not_called()

    def test_legacy_attempt_archive_accepts_only_one_bounded_goals_job_member(self):
        def archive(*members):
            content = io.BytesIO()
            with zipfile.ZipFile(content, "w") as zipped:
                for name, text in members:
                    zipped.writestr(name, text)
            return content.getvalue()

        self.assertEqual(verifier.legacy_archive_member(
            archive(("0_Goals.txt", "marker"), ("Goals/system.txt", "other"))), "marker")
        for members in ((("Other/0_Goals.txt", "marker"),),
                        (("0_Goals.txt", "first"), ("1_Goals.txt", "second")),
                        (("0_Goals.txt", b"x" * (8 * 1024 * 1024 + 1)),)):
            with self.subTest(names=[name for name, _ in members]):
                with self.assertRaises(ValueError):
                    verifier.legacy_archive_member(archive(*members))
        with self.assertRaises(zipfile.BadZipFile):
            verifier.legacy_archive_member(b"not a zip")

    def test_verifier_is_only_a_read_only_job_in_the_existing_lane(self):
        root = Path(__file__).resolve().parents[1]
        workflow = (root / ".github/workflows/goals.yml").read_text()
        self.assertIn("inputs.command != 'verify-legacy-replacement'", workflow)
        verify = workflow.split("  verify-legacy-replacement:\n", 1)[1]
        self.assertIn("actions: read", verify)
        self.assertIn('verify_goals_legacy_replacement.py "$GITHUB_RUN_ID"', verify)
        self.assertNotIn("FLY_API_TOKEN", verify)
        self.assertFalse((root / ".github/workflows/goals-legacy-clearance.yml").exists())


if __name__ == "__main__":
    unittest.main()
