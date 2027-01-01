import hashlib
from importlib.machinery import SourceFileLoader
from pathlib import Path
import types
import unittest


script = Path(__file__).with_name("closeout-observation-history.py")
history = types.ModuleType("history")
SourceFileLoader(history.__name__, str(script)).exec_module(history)
REVISION = "a" * 40
PACKET = "orc_fixture"
KEY = hashlib.sha256(f"closeout-packet-v1\n{REVISION}\n{PACKET}\n".encode()).hexdigest()
TITLE = f"Closeout report [{KEY}]"


class HistoryTests(unittest.TestCase):
    def fixture(self, records, outcomes, lines, current=42, attempt=1, full_listing=False):
        requested = []

        def get(path):
            requested.append(path)
            if path.startswith("actions/workflows/"):
                return {"workflow_runs": records * (100 if full_listing else 1)}
            if path.startswith("check-runs/"):
                job_id = int(path.split("/")[1])
                return [{"title": "closeout observation", "message": text} if isinstance(text, str) else text
                        for text in lines.get(job_id, [])]
            fields = path.split("/")
            rid, nth = int(fields[2]), int(fields[4])
            if len(fields) == 5:
                return {"id": rid, "run_attempt": nth, "status": "completed", "conclusion": "success",
                        "display_title": TITLE, "head_branch": "production", "event": "workflow_dispatch"}
            outcome = outcomes[(rid, nth)]
            return {"jobs": [{"id": rid * 10 + nth, "name": "Read production", "conclusion": "success",
                              "steps": [{"name": "Report", "conclusion": outcome}]}]}

        return lambda: history.receipt_history(get, current, attempt, KEY, REVISION, PACKET), requested

    def record(self, run_id=41, attempt=1, status="completed", title=TITLE):
        return {"id": run_id, "run_attempt": attempt, "status": status, "display_title": title,
                "head_branch": "production", "event": "workflow_dispatch"}

    def receipt(self, run_id=41, attempt=1):
        return f"CLOSEOUT-OBSERVATION: OK key={KEY} revision={REVISION} packet={PACKET} run={run_id} attempt={attempt}"

    def test_reuses_exact_success_while_another_observer_is_pending(self):
        run, requested = self.fixture([self.record(), self.record(43, status="queued")],
                                      {(41, 1): "success"}, {411: [self.receipt()]})
        self.assertEqual(run(), (41, 1))
        self.assertFalse(any("/runs/43/" in path for path in requested))

    def test_reuses_prior_success_of_another_queued_rerun(self):
        for status in ("queued", "pending", "requested"):
            with self.subTest(status=status):
                run, requested = self.fixture([self.record(41, attempt=2, status=status)],
                                              {(41, 1): "success"}, {411: [self.receipt()]})
                self.assertEqual(run(), (41, 1))
                self.assertTrue(any("/runs/41/attempts/1" in path for path in requested))
                self.assertFalse(any("/runs/41/attempts/2" in path for path in requested))

    def test_refuses_ambiguous_prior_receipt_of_another_queued_rerun(self):
        run, _ = self.fixture([self.record(41, attempt=2, status="queued")],
                              {(41, 1): "success"}, {})
        with self.assertRaisesRegex(history.UnreadableHistory, "do not agree"):
            run()

    def test_allows_read_after_prior_failed_attempt_of_another_pending_rerun(self):
        run, requested = self.fixture([self.record(41, attempt=2, status="pending")],
                                      {(41, 1): "failure"}, {})
        self.assertIsNone(run())
        self.assertFalse(any("/runs/41/attempts/2" in path for path in requested))

    def test_checks_earlier_attempt_on_same_run_but_never_current_attempt(self):
        run, requested = self.fixture([self.record(42, attempt=2, status="in_progress")],
                                      {(42, 1): "success"}, {421: [self.receipt(42)]}, attempt=2)
        self.assertEqual(run(), (42, 1))
        self.assertFalse(any("/attempts/2" in path for path in requested))

    def test_checks_previous_attempt_even_when_workflow_listing_omits_current_run(self):
        run, _ = self.fixture([], {(42, 1): "success"}, {421: [self.receipt(42)]}, attempt=2)
        self.assertEqual(run(), (42, 1))

    def test_only_the_single_dedicated_exact_annotation_is_authority(self):
        raw_report = {"title": "report 1/1", "message": self.receipt()}
        for evidence in ([raw_report], [self.receipt(), self.receipt()], [self.receipt() + "\nextra text"]):
            with self.subTest(evidence=evidence):
                run, _ = self.fixture([self.record()], {(41, 1): "success"}, {411: evidence})
                with self.assertRaisesRegex(history.UnreadableHistory, "do not agree"):
                    run()

    def test_allows_retry_after_report_failed_or_was_cancelled_without_a_receipt(self):
        for conclusion in ("failure", "cancelled", "timed_out", "skipped"):
            with self.subTest(conclusion=conclusion):
                run, _ = self.fixture([self.record()], {(41, 1): conclusion}, {})
                self.assertIsNone(run())

    def test_rejects_success_without_exact_attempt_receipt(self):
        run, _ = self.fixture([self.record()], {(41, 1): "success"}, {411: [self.receipt(attempt=2)]})
        with self.assertRaisesRegex(history.UnreadableHistory, "do not agree"):
            run()

    def test_refuses_ambiguous_receipt_even_if_report_failed(self):
        run, _ = self.fixture([self.record()], {(41, 1): "failure"}, {411: [self.receipt()]})
        with self.assertRaisesRegex(history.UnreadableHistory, "do not agree"):
            run()

    def test_refuses_multiple_successful_observations(self):
        run, _ = self.fixture([self.record(), self.record(40)], {(41, 1): "success", (40, 1): "success"},
                              {411: [self.receipt()], 401: [self.receipt(40)]})
        with self.assertRaisesRegex(history.UnreadableHistory, "multiple prior"):
            run()

    def test_refuses_overlapping_active_run_and_incomplete_history(self):
        run, _ = self.fixture([self.record(status="in_progress")], {}, {})
        with self.assertRaisesRegex(history.UnreadableHistory, "still be executing"):
            run()
        run, _ = self.fixture([self.record(title="Closeout report")], {}, {}, full_listing=True)
        with self.assertRaisesRegex(history.UnreadableHistory, "bounded scan"):
            run()


if __name__ == "__main__":
    unittest.main()
