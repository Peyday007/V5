import datetime
from copy import deepcopy
from pathlib import Path
import unittest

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
