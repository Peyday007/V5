"""Exercise the same checkpoint gate for upload and continuation admission."""

from pathlib import Path
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
REVISION = "1" * 40
HEADER = f"SERVING_REVISION {REVISION}\n"
CHECKPOINT = 'GOALS_INTEGRITY_CHECKPOINT {"results":["OK"]}\n'
TERMINAL = "GOALS: INTEGRITY INCOMPLETE\n"


class CheckpointGateTest(unittest.TestCase):
    def run_gate(self, content, revision=REVISION):
        with tempfile.TemporaryDirectory() as directory:
            log = Path(directory) / "goals.txt"
            if content is not None:
                log.write_text(content)
            return subprocess.run(
                ["bash", ROOT / ".github/scripts/goals-integrity-checkpoint.sh", log, revision],
                capture_output=True,
                text=True,
                check=False,
            )

    def test_extracts_terminal_receipt(self):
        result = self.run_gate(HEADER + CHECKPOINT + TERMINAL)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, '{"results":["OK"]}\n')

    def test_rejects_missing_or_nonterminal_evidence_without_output(self):
        for label, content, revision in [
            ("absent", None, REVISION),
            ("partial snapshot", HEADER + CHECKPOINT, REVISION),
            ("runner timeout", HEADER + CHECKPOINT + "GOALS: FAILED the SSH session did not end within 27m\n", REVISION),
            ("wrong revision", HEADER + CHECKPOINT + TERMINAL, "2" * 40),
            ("wrong order", HEADER + TERMINAL + CHECKPOINT, REVISION),
            ("empty receipt", HEADER + "GOALS_INTEGRITY_CHECKPOINT \n" + TERMINAL, REVISION),
            ("oversized receipt", HEADER + "GOALS_INTEGRITY_CHECKPOINT " + "x" * 24001 + "\n" + TERMINAL, REVISION),
        ]:
            with self.subTest(label=label):
                result = self.run_gate(content, revision)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout, "")


if __name__ == "__main__":
    unittest.main()
