import datetime
import unittest

from verify_goals_legacy_replacement import MACHINE, replacement_after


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


if __name__ == "__main__":
    unittest.main()
