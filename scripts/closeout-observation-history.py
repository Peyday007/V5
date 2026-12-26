#!/usr/bin/env python3
"""Find one prior exact Closeout receipt using read-only forge observations."""
import hashlib
import json
import os
import re
import subprocess


class UnreadableHistory(Exception):
    pass


def valid_key(ref, revision, key):
    if not re.fullmatch(r"orc_[A-Za-z0-9_-]+", ref) or not re.fullmatch(r"[a-f0-9]{40}", revision):
        return False
    expected = hashlib.sha256(f"closeout-packet-v1\n{revision}\n{ref}\n".encode()).hexdigest()
    return key == expected


def receipt_history(get, run_id, run_attempt, key, revision, packet):
    title = f"Closeout report [{key}]"
    if not 1 <= run_attempt <= 6:
        raise UnreadableHistory("current run exceeds the attempt history bound")
    # The current run ID comes from GitHub. Read known previous attempts
    # independently of the eventually visible workflow listing.
    matches = [(run_id, attempt) for attempt in range(1, run_attempt)
               if verified_attempt(get, run_id, attempt, key, revision, packet)]
    visited = {run_id}
    # The provider can expire or delete history. This bounded listing reconciles
    # only retained receipts; it is never proof of permanent dispatch uniqueness.
    for page in range(1, 6):
        listing = get(f"actions/workflows/closeout-report.yml/runs?branch=production&event=workflow_dispatch&per_page=100&page={page}")
        runs = listing["workflow_runs"]
        for run in runs:
            if run["display_title"] != title:
                continue
            rid = run["id"]
            if rid in visited:
                continue
            visited.add(rid)
            if run["head_branch"] != "production" or run["event"] != "workflow_dispatch":
                raise UnreadableHistory("correlated run has unexpected branch or event")
            attempts = run["run_attempt"]
            if not isinstance(attempts, int) or not 1 <= attempts <= 5:
                raise UnreadableHistory("correlated run exceeds the attempt history bound")
            if run["status"] in {"queued", "pending", "requested"}:
                # The current attempt has not entered this workflow's concurrency
                # group, but a queued re-run may already have a completed receipt.
                last_completed_attempt = attempts - 1
            elif run["status"] == "completed":
                last_completed_attempt = attempts
            else:
                raise UnreadableHistory("another correlated run may still be executing")
            for attempt in range(1, last_completed_attempt + 1):
                if verified_attempt(get, rid, attempt, key, revision, packet):
                    matches.append((rid, attempt))
        if len(runs) < 100:
            break
    else:
        raise UnreadableHistory("Closeout history exceeds the bounded scan")
    if len(matches) > 1:
        raise UnreadableHistory("multiple prior successful observations")
    return matches[0] if matches else None


def verified_attempt(get, run_id, attempt, key, revision, packet):
    base = f"actions/runs/{run_id}/attempts/{attempt}"
    details = get(base)
    if ((details["id"], details["run_attempt"], details["status"]) != (run_id, attempt, "completed")
            or details["display_title"] != f"Closeout report [{key}]"
            or details["head_branch"] != "production" or details["event"] != "workflow_dispatch"):
        raise UnreadableHistory("attempt is unreadable or incomplete")
    jobs = get(f"{base}/jobs?per_page=100")["jobs"]
    if not jobs and details["conclusion"] in {"cancelled", "startup_failure", "skipped"}:
        return False
    report_jobs = [job for job in jobs if job["name"] == "Read production"]
    if len(report_jobs) != 1:
        raise UnreadableHistory("correlated attempt lacks a unique report job")
    job = report_jobs[0]
    steps = job.get("steps") or []
    report_steps = [step for step in steps if step["name"] == "Report"]
    if not report_steps and job["conclusion"] in {"cancelled", "skipped"}:
        return False
    if len(report_steps) != 1:
        raise UnreadableHistory("correlated attempt lacks a unique report step")
    conclusion = report_steps[0]["conclusion"]
    if conclusion == "skipped":
        return False
    annotations = get(f"check-runs/{job['id']}/annotations?per_page=100")
    if len(annotations) >= 100:
        raise UnreadableHistory("report annotations exceed the bounded scan")
    expected = f"CLOSEOUT-OBSERVATION: OK key={key} revision={revision} packet={packet} run={run_id} attempt={attempt}"
    marked = [row["message"] for row in annotations if row.get("title") == "closeout observation"]
    receipt = marked == [expected]
    if conclusion == "success" and receipt:
        return True
    if conclusion == "success" or marked:
        raise UnreadableHistory("report outcome and exact observation receipt do not agree")
    if conclusion not in {"failure", "cancelled", "timed_out"}:
        raise UnreadableHistory("prior report outcome is unknown")
    return False


def main():
    ref, revision, key = (os.environ[name] for name in ("IN_REF", "EXPECTED_REVISION", "OBSERVATION_KEY"))
    if (os.environ["GITHUB_REF"] != "refs/heads/production" or os.environ["IN_WHAT"] != "packet"
            or os.environ["IN_PROJECT"] or os.environ["IN_CAMPAIGN"] or not valid_key(ref, revision, key)):
        raise UnreadableHistory("invalid correlation key, target revision or packet")

    def get(path):
        repo = os.environ["GITHUB_REPOSITORY"]
        result = subprocess.run(["gh", "api", f"repos/{repo}/{path}"], capture_output=True, check=True, timeout=10)
        return json.loads(result.stdout)

    selected = receipt_history(get, int(os.environ["GITHUB_RUN_ID"]), int(os.environ["GITHUB_RUN_ATTEMPT"]), key, revision, ref)
    if selected:
        run_id, attempt = selected
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as outputs:
            outputs.write(f"replay={run_id}/attempts/{attempt}\n")
        print(f"Reusing exact Closeout observation from run {run_id}, attempt {attempt}")


if __name__ == "__main__":
    try:
        main()
    except (UnreadableHistory, ValueError, TypeError, KeyError, OSError, subprocess.SubprocessError) as error:
        detail = str(error) if isinstance(error, UnreadableHistory) else "forge history could not be read"
        print(f"::error::Closeout history unavailable: {detail}")
        raise SystemExit(1)
