"""Execute the workflow settlement shell against a local Fly CLI stand-in."""

import os
from pathlib import Path
import subprocess
import tempfile
import textwrap
import unittest


ROOT = Path(__file__).resolve().parents[1]
MACHINE = "8d99e47ae63de8"
TARGETS = {
    "settle-attempt-5": ("52221553896-5", "bf61000c007447271d79affd186e9d24a64faeaa"),
    "settle-52388957523-attempt-2": ("52388957523-2", "124bbaec940a588f80d72453db2145588361f5eb"),
    "settle-52412839684-attempt-1": ("52412839684-1", "61a085f3b03a6b37ef6fc64da43c6654c7d24ecc"),
}


class GoalsRecoveryHoldTest(unittest.TestCase):
    def test_only_retained_goal_ids_allow_check_to_proceed(self):
        workflow = (ROOT / ".github/workflows/goals.yml").read_text()
        hold = workflow.split("      - name: Hold full Goals reads during recovery\n", 1)[1]
        script = textwrap.dedent(hold.split("      - uses:", 1)[0].split("        run: |\n", 1)[1])
        primary = "wst_0123456789abcdef0123"
        secondary = "wst_a987654321fedcba0987"
        for goal, other, allowed in (
            ("", "", False),
            (primary, "", True),
            ("", secondary, True),
            (primary, secondary, True),
            ("--scope", "", False),
            ("", "--scope", False),
            ("--scope", secondary, False),
            (primary, "--scope", False),
            ("wst_short", "", False),
            (primary + " ", "", False),
        ):
            with self.subTest(goal=goal, other=other):
                result = subprocess.run(
                    ["bash", "-c", script],
                    env={**os.environ, "G_GOAL": goal, "G_OTHER": other},
                    capture_output=True,
                    text=True,
                    check=False,
                )
                self.assertEqual(result.returncode, 0 if allowed else 1)
                if not allowed:
                    self.assertIn("GOALS: BLOCKED", result.stdout)


class GoalsSettlementTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.scratch = Path(directory.name)
        workflow = (ROOT / ".github/workflows/goals.yml").read_text()
        step = workflow.split("      - name: Read historical Goals settlement\n", 1)[1]
        script = step.split("      - name:", 1)[0].split("        run: |\n", 1)[1]
        self.script = textwrap.dedent(script).replace("/tmp/goals-", f"{self.scratch}/goals-")
        cli = self.scratch / "flyctl"
        cli.write_text(
            """#!/bin/bash
if [[ "$1 $2" == "machine list" ]]; then
  printf '[{"id":"%s","state":"started"}]\\n' "$LIST_MACHINE"
  exit
fi
[[ "$1 $2 $5 $6 $7" == "ssh console --machine 8d99e47ae63de8 -C" ]] || exit 1
FLY_MACHINE_ID="$SSH_MACHINE" bash -c "$8"
"""
        )
        cli.chmod(0o700)

    def run_probe(self, selector, **overrides):
        return subprocess.run(
            ["bash", "-c", self.script],
            cwd=ROOT,
            env={
                **os.environ,
                "PATH": f"{self.scratch}:{os.environ['PATH']}",
                "GITHUB_REF": "refs/heads/production",
                "SETTLEMENT_COMMAND": selector,
                "LIST_MACHINE": MACHINE,
                "SSH_MACHINE": MACHINE,
                **overrides,
            },
            capture_output=True,
            text=True,
            check=False,
        )

    def test_all_selectors_execute_the_remote_command(self):
        verdicts = {
            "GOALS: OK": "TERMINAL_OK",
            "GOALS: INTEGRITY INCOMPLETE": "TERMINAL_INCOMPLETE",
            "GOALS: INTEGRITY FAILED": "TERMINAL_FAILED",
        }
        for selector, (attempt, revision) in TARGETS.items():
            log = self.scratch / f"goals-{attempt}.log"
            for terminal, marker in verdicts.items():
                with self.subTest(selector=selector, terminal=terminal):
                    log.write_text(f"SERVING_REVISION {revision}\nprivate fixture\n{terminal}\n")
                    result = self.run_probe(selector)
                    self.assertEqual(result.returncode, 0, result.stderr)
                    self.assertEqual(result.stdout, f"GOALS SETTLEMENT: {marker}\n")
            log.unlink()

    def test_all_selectors_fail_closed(self):
        for selector, (attempt, revision) in TARGETS.items():
            log = self.scratch / f"goals-{attempt}.log"
            cases = (
                (None, {}),
                ("SERVING_REVISION wrong\nGOALS: OK\n", {}),
                (f"SERVING_REVISION {revision}\nprivate fixture\n", {}),
                (f"SERVING_REVISION {revision}\nGOALS: OK\n", {"SSH_MACHINE": "dead"}),
                (f"SERVING_REVISION {revision}\nGOALS: OK\n", {"LIST_MACHINE": "dead"}),
            )
            for contents, overrides in cases:
                with self.subTest(selector=selector, contents=contents, overrides=overrides):
                    if contents is not None:
                        log.write_text(contents)
                    result = self.run_probe(selector, **overrides)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertEqual(result.stdout, "GOALS SETTLEMENT: UNPROVEN\n")
            log.unlink()

    def test_disabled_full_check_exits_before_any_fly_invocation(self):
        workflow = (ROOT / ".github/workflows/goals.yml").read_text()
        step = workflow.split("      - name: Run\n", 1)[1]
        script = textwrap.dedent(step.split("      - name:", 1)[0].split("        run: |\n", 1)[1])
        cli = self.scratch / "flyctl"
        cli.write_text("#!/bin/bash\nprintf 'unexpected Fly invocation\\n'\nexit 99\n")
        cli.chmod(0o700)
        for setting in ("", "unexpected"):
            with self.subTest(setting=setting):
                result = subprocess.run(
                    ["bash", "-c", script],
                    cwd=ROOT,
                    env={
                        **os.environ,
                        **{f"G_{key}": "" for key in (
                            "GOAL", "OTHER", "PURPOSE", "REASON", "COMMITMENT",
                            "DUE", "PROJECT", "ADMIN", "RESOURCES",
                        )},
                        "PATH": f"{self.scratch}:{os.environ['PATH']}",
                        "G_COMMAND": "check",
                        "G_ADMISSION_ENABLE": setting,
                    },
                    capture_output=True,
                    text=True,
                    check=False,
                )
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stdout, "GOALS ADMISSION: DISABLED\n")

    def test_clearance_requires_verified_exact_revision_before_fly(self):
        workflow = (ROOT / ".github/workflows/goals-legacy-clearance.yml").read_text()
        script = textwrap.dedent(workflow.split("        run: |\n", 1)[1])
        revision = "a" * 40
        for name, command in (
            ("gh", 'echo "$GITHUB_SHA"'),
            ("python3", 'jq -cn --arg revision "$RECEIPT_REVISION" \'{deployed_revision:$revision}\''),
            ("flyctl", 'touch "$FLY_MARKER"; echo "GOALS LEGACY REPLACEMENT: SETTLED"'),
        ):
            tool = self.scratch / name
            tool.write_text("#!/bin/bash\n" + command + "\n")
            tool.chmod(0o700)
        for receipt_revision in ("b" * 40, revision):
            with self.subTest(receipt_revision=receipt_revision):
                marker_file = self.scratch / "fly-accessed"
                result = subprocess.run(
                    ["bash", "-c", script], cwd=ROOT,
                    env={**os.environ, "PATH": f"{self.scratch}:{os.environ['PATH']}",
                         "GITHUB_REPOSITORY": "Peyday007/V5", "GITHUB_SHA": revision,
                         "RECEIPT_REVISION": receipt_revision, "FLY_MARKER": str(marker_file)},
                    capture_output=True, text=True, check=False,
                )
                if receipt_revision == revision:
                    self.assertEqual(result.returncode, 0, result.stderr)
                    self.assertEqual(result.stdout, "GOALS LEGACY REPLACEMENT: SETTLED\n")
                    self.assertTrue(marker_file.exists())
                else:
                    self.assertNotEqual(result.returncode, 0)
                    self.assertFalse(marker_file.exists())

    def test_rejects_unlisted_selector_and_noncanonical_ref(self):
        for selector, overrides in (
            ("unlisted", {}),
            (next(iter(TARGETS)), {"GITHUB_REF": "refs/heads/other"}),
        ):
            with self.subTest(selector=selector):
                result = self.run_probe(selector, **overrides)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout, "")


if __name__ == "__main__":
    unittest.main()
