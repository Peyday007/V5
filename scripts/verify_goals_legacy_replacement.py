"""Read protected receipts for the exact legacy Goals launch; never clears storage."""
import datetime
import io
import json
import os
import re
import subprocess
import sys
import zipfile

REPO = "Peyday007/V5"
LEGACY_RUN = 52426729851
LEGACY_ATTEMPT = 1
LEGACY_REVISION = "9514c5433397e82e96a8607e069bb579b64711e3"
LEGACY_JOB = 162175996530
MACHINE = "8d99e47ae63de8"
REQUIRED_STEPS = {
    "Record what was released",
    "Prove the live Brain is actually shut",
    "Restart it, so persistence means something",
    "Prove it survived the restart",
    "The verdict",
}


def gh(*args):
    # Never print raw workflow output or transport errors.
    return subprocess.run(["gh", *map(str, args)], check=True, text=True, capture_output=True).stdout


def data(*args):
    return json.loads(gh(*args))


def run_logs(run, attempt):
    return gh("run", "view", run, "-R", REPO, "--attempt", attempt, "--log")


def event_stamps(log, job, step, text):
    pattern = (
        rf"^{re.escape(job)}\t{re.escape(step)}\t"
        rf"(\d{{4}}-\d{{2}}-\d{{2}}T\d{{2}}:\d{{2}}:\d{{2}}(?:\.\d+)?Z) {re.escape(text)}$"
    )
    return re.findall(pattern, log, flags=re.MULTILINE)


def exact_event(log, job, step, text):
    stamps = event_stamps(log, job, step, text)
    return datetime.datetime.fromisoformat(stamps[0].replace("Z", "+00:00")) if len(stamps) == 1 else None


def legacy_archive_log(run=LEGACY_RUN, attempt=LEGACY_ATTEMPT):
    path = f"repos/{REPO}/actions/runs/{run}/attempts/{attempt}/logs"
    raw = subprocess.run(["gh", "api", path], check=True, capture_output=True).stdout
    return legacy_archive_member(raw)


def legacy_archive_member(raw):
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        # The exact attempt metadata has already confirmed a single Goals job.
        matches = [info for info in archive.infolist()
                   if re.fullmatch(r"[0-9]+_Goals\.txt", info.filename)]
        if len(matches) != 1 or matches[0].file_size > 8 * 1024 * 1024:
            raise ValueError("Unexpected historical Goals archive member.")
        return archive.read(matches[0]).decode("utf-8")


def legacy_launch(on_stage):
    """Read the exact historical launch, preserving job/step/attempt binding.

    The gh run log projection can fail independently of the underlying job log.
    Only fall back for an absent projection, never for ambiguous projected markers.
    """
    marker = f"GOALS READ LAUNCH: run={LEGACY_RUN} attempt={LEGACY_ATTEMPT} machine={MACHINE}"
    on_stage("LEGACY_PROJECTED_LOG")
    try:
        stamps = event_stamps(run_logs(LEGACY_RUN, LEGACY_ATTEMPT), "Goals", "Run", marker)
    except subprocess.CalledProcessError:
        stamps = []
    if stamps:
        return datetime.datetime.fromisoformat(stamps[0].replace("Z", "+00:00")) if len(stamps) == 1 else None

    # This endpoint is scoped to the original run AND attempt; do not enumerate
    # arbitrary jobs or accept a marker from a different run or step.
    on_stage("LEGACY_JOB_METADATA")
    payload = data("api", f"repos/{REPO}/actions/runs/{LEGACY_RUN}/attempts/{LEGACY_ATTEMPT}/jobs?per_page=100")
    jobs = payload["jobs"]
    if not isinstance(jobs, list) or payload["total_count"] != 1 or len(jobs) != 1:
        return None
    job = jobs[0]
    if (job["id"], job["run_id"], job["head_sha"], job["name"], job["status"], job["conclusion"]) != (
        LEGACY_JOB, LEGACY_RUN, LEGACY_REVISION, "Goals", "completed", "failure",
    ) or job.get("run_attempt", LEGACY_ATTEMPT) != LEGACY_ATTEMPT:
        return None
    steps = [step for step in job_steps(job) if step["name"] == "Run"]
    if len(steps) != 1 or (steps[0]["status"], steps[0]["conclusion"]) != ("completed", "failure"):
        return None
    try:
        start, end = (datetime.datetime.fromisoformat(steps[0][field].replace("Z", "+00:00"))
                      for field in ("started_at", "completed_at"))
    except (AttributeError, KeyError, TypeError, ValueError):
        return None
    if start.tzinfo is None or end.tzinfo is None or end <= start:
        return None

    on_stage("LEGACY_RAW_LOG")
    try:
        raw = gh("api", f"repos/{REPO}/actions/jobs/{LEGACY_JOB}/logs")
    except subprocess.CalledProcessError:
        on_stage("LEGACY_ATTEMPT_ARCHIVE")
        raw = legacy_archive_log()
    on_stage("LEGACY_RAW_MARKER")
    return raw_event_in_window(raw, marker, start, end)


def raw_event_in_window(raw, marker, start, end, exclusive_end=False):
    stamps = re.findall(
        rf"^(\d{{4}}-\d{{2}}-\d{{2}}T\d{{2}}:\d{{2}}:\d{{2}}(?:\.\d+)?Z) {re.escape(marker)}$",
        raw, flags=re.MULTILINE,
    )
    if len(stamps) != 1:
        return None
    stamp = datetime.datetime.fromisoformat(stamps[0].replace("Z", "+00:00"))
    return stamp if start <= stamp <= end and (not exclusive_end or stamp < end) else None


def held_goals_run(run, attempt, jobs):
    hold = "Hold full Goals reads during recovery"
    marker = "GOALS: BLOCKED pending verified machine replacement"
    goals = [job for job in jobs if job["name"] == "Goals"]
    if len(goals) != 1:
        return False
    holds = [step for step in job_steps(goals[0]) if step["name"] == hold]
    if len(holds) != 1 or holds[0]["conclusion"] != "failure":
        return False
    try:
        stamps = event_stamps(run_logs(run, attempt), "Goals", hold, marker)
    except subprocess.CalledProcessError:
        stamps = []
    if stamps:
        return len(stamps) == 1
    # The run and attempt are already fixed, and the archive must contain a
    # single Goals job member. Bound the marker to the failed hold step.
    payload = data("api", f"repos/{REPO}/actions/runs/{run}/attempts/{attempt}/jobs?per_page=100")
    exact_goals = [job for job in payload["jobs"] if job["name"] == "Goals"]
    if len(exact_goals) != 1 or exact_goals[0]["run_id"] != run:
        return False
    exact_holds = [step for step in job_steps(exact_goals[0]) if step["name"] == hold]
    if len(exact_holds) != 1 or exact_holds[0]["conclusion"] != "failure":
        return False
    start, end = (datetime.datetime.fromisoformat(exact_holds[0][field].replace("Z", "+00:00"))
                  for field in ("started_at", "completed_at"))
    # REST step timestamps have whole-second precision.
    end += datetime.timedelta(seconds=1)
    return start < end and raw_event_in_window(legacy_archive_log(run, attempt), marker, start, end, exclusive_end=True) is not None


def replacement_after(launch, deploy_log):
    restarted = exact_event(
        deploy_log, "Deploy to Fly", "Restart it, so persistence means something",
        f"Machine {MACHINE} restarted successfully!",
    )
    return restarted if restarted is not None and restarted > launch else None


def job_steps(job):
    steps = job["steps"]
    if steps is None and job["status"] == "completed" and job["conclusion"] == "skipped":
        return []
    if not isinstance(steps, list):
        raise ValueError("Invalid job steps.")
    return steps


def verifier_only(run, jobs, revision, active):
    if (run["event"], run["head_branch"], run["head_sha"], run["path"]) != (
        "workflow_dispatch", "production", revision, ".github/workflows/goals.yml",
    ):
        return False
    by_name = {job["name"]: job for job in jobs}
    if len(jobs) != 2 or set(by_name) != {"Goals", "Verify Goals legacy replacement"}:
        return False
    if by_name["Goals"]["conclusion"] != "skipped" or job_steps(by_name["Goals"]):
        return False
    verification = by_name["Verify Goals legacy replacement"]
    if active and verification["status"] != "in_progress":
        return False
    return any(
        step["name"] == "Verify the production replacement" and
        (step["status"] == "in_progress" if active else step["conclusion"] in {"success", "failure"})
        for step in job_steps(verification)
    )


def receipt(self_run=None, on_stage=lambda stage: None):
    on_stage("LEGACY_RUN_METADATA")
    old = data("api", f"repos/{REPO}/actions/runs/{LEGACY_RUN}")
    if (old["head_sha"], old["run_attempt"], old["status"]) != (LEGACY_REVISION, LEGACY_ATTEMPT, "completed"):
        return None
    launch = legacy_launch(on_stage)
    if launch is None:
        return None
    on_stage("PROTECTED_DEPLOY")
    latest = data("run", "list", "-R", REPO, "--workflow", "Deploy", "--limit", 1,
                  "--json", "databaseId,headSha,status,conclusion,createdAt")
    if not latest or latest[0]["conclusion"] != "success":
        return None
    deploy = latest[0]
    if datetime.datetime.fromisoformat(deploy["createdAt"].replace("Z", "+00:00")) <= launch:
        return None
    deploy_id = deploy["databaseId"]
    attempt = data("api", f"repos/{REPO}/actions/runs/{deploy_id}")["run_attempt"]
    jobs = data("run", "view", deploy_id, "-R", REPO, "--attempt", attempt, "--json", "jobs")["jobs"]
    fly_jobs = [job for job in jobs if job["name"] == "Deploy to Fly" and job["conclusion"] == "success"]
    if len(fly_jobs) != 1 or not REQUIRED_STEPS <= {
        step["name"] for step in fly_jobs[0]["steps"] if step["conclusion"] == "success"
    }:
        return None
    restarted = replacement_after(launch, run_logs(deploy_id, attempt))
    if restarted is None:
        return None
    # Reject later attempts unless their receipts establish that they could not
    # have started another full read.
    on_stage("GOALS_HISTORY")
    goals = data("run", "list", "-R", REPO, "--workflow", "Goals", "--limit", 100,
                 "--json", "databaseId,status")
    found_self = self_run is None
    for run in goals:
        if run["databaseId"] == LEGACY_RUN:
            break
        run_id = run["databaseId"]
        is_self = run_id == self_run
        if run["status"] != ("in_progress" if is_self else "completed"):
            return None
        run_record = data("api", f"repos/{REPO}/actions/runs/{run_id}")
        run_attempt = run_record["run_attempt"]
        if run_attempt != 1:
            return None
        jobs = data("run", "view", run_id, "-R", REPO, "--attempt", run_attempt, "--json", "jobs")["jobs"]
        if is_self:
            if not verifier_only(run_record, jobs, deploy["headSha"], active=True):
                return None
            found_self = True
            continue
        if verifier_only(run_record, jobs, run_record["head_sha"], active=False):
            continue
        steps = [step for job in jobs for step in job_steps(job)]
        if any(step["name"] == "Run" and step["conclusion"] != "skipped" for step in steps):
            return None
        if any(step["name"] == "Read historical Goals settlement" and
               step["conclusion"] in {"success", "failure"} for step in steps):
            continue
        if not held_goals_run(run_id, run_attempt, jobs):
            return None
    else:
        return None
    if not found_self:
        return None
    on_stage("CANONICAL_DEPLOYED_REFS")
    for ref in ("heads/production", "tags/deployed/production"):
        if data("api", f"repos/{REPO}/git/ref/{ref}")["object"]["sha"] != deploy["headSha"]:
            return None
    return {
        "legacy_run": LEGACY_RUN, "legacy_attempt": LEGACY_ATTEMPT,
        "legacy_revision": LEGACY_REVISION, "machine": MACHINE,
        "launch_at": launch.isoformat(), "replacement_at": restarted.isoformat(),
        "deploy_run": deploy_id, "deploy_attempt": attempt, "deployed_revision": deploy["headSha"],
    }


if __name__ == "__main__":
    stages = ["INVOCATION"]
    try:
        self_run = None
        if len(sys.argv) != 1:
            if (len(sys.argv) != 2 or not re.fullmatch(r"[1-9][0-9]*", sys.argv[1]) or
                sys.argv[1] != os.environ.get("GITHUB_RUN_ID") or os.environ.get("GITHUB_ACTIONS") != "true"):
                raise ValueError("Untrusted self run.")
            self_run = int(sys.argv[1])
        result = receipt(self_run, stages.append)
    except (subprocess.CalledProcessError, ValueError, KeyError, TypeError):
        result = None
    if result is None:
        print(f"GOALS LEGACY REPLACEMENT: UNPROVEN ({stages[-1]})", file=sys.stderr)
        sys.exit(1)
    print(json.dumps(result, sort_keys=True))
