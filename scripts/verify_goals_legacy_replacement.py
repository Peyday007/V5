"""Read protected receipts for the exact legacy Goals launch; never clears storage."""
import datetime
import json
import re
import subprocess
import sys

REPO = "Peyday007/V5"
LEGACY_RUN = 52426729851
LEGACY_ATTEMPT = 1
LEGACY_REVISION = "9514c5433397e82e96a8607e069bb579b64711e3"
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


def exact_event(log, job, step, text):
    pattern = (
        rf"^{re.escape(job)}\t{re.escape(step)}\t"
        rf"(\d{{4}}-\d{{2}}-\d{{2}}T\d{{2}}:\d{{2}}:\d{{2}}(?:\.\d+)?Z) {re.escape(text)}$"
    )
    stamps = re.findall(pattern, log, flags=re.MULTILINE)
    return datetime.datetime.fromisoformat(stamps[0].replace("Z", "+00:00")) if len(stamps) == 1 else None


def replacement_after(launch, deploy_log):
    restarted = exact_event(
        deploy_log, "Deploy to Fly", "Restart it, so persistence means something",
        f"Machine {MACHINE} restarted successfully!",
    )
    return restarted if restarted is not None and restarted > launch else None


def receipt():
    old = data("api", f"repos/{REPO}/actions/runs/{LEGACY_RUN}")
    if (old["head_sha"], old["run_attempt"], old["status"]) != (LEGACY_REVISION, LEGACY_ATTEMPT, "completed"):
        return None
    launch = exact_event(
        run_logs(LEGACY_RUN, LEGACY_ATTEMPT), "Goals", "Run",
        f"GOALS READ LAUNCH: run={LEGACY_RUN} attempt={LEGACY_ATTEMPT} machine={MACHINE}",
    )
    if launch is None:
        return None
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
    goals = data("run", "list", "-R", REPO, "--workflow", "Goals", "--limit", 100,
                 "--json", "databaseId,status")
    for run in goals:
        if run["databaseId"] == LEGACY_RUN:
            break
        if run["status"] != "completed":
            return None
        run_id = run["databaseId"]
        run_attempt = data("api", f"repos/{REPO}/actions/runs/{run_id}")["run_attempt"]
        if run_attempt != 1:
            return None
        jobs = data("run", "view", run_id, "-R", REPO, "--attempt", run_attempt, "--json", "jobs")["jobs"]
        steps = [step for job in jobs for step in job["steps"]]
        if any(step["name"] == "Run" and step["conclusion"] != "skipped" for step in steps):
            return None
        if any(step["name"] == "Read historical Goals settlement" and
               step["conclusion"] in {"success", "failure"} for step in steps):
            continue
        hold = "Hold full Goals reads during recovery"
        if not any(step["name"] == hold and step["conclusion"] == "failure" for step in steps):
            return None
        if exact_event(run_logs(run_id, run_attempt), "Goals", hold,
                       "GOALS: BLOCKED pending verified machine replacement") is None:
            return None
    else:
        return None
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
    try:
        result = receipt()
    except (subprocess.CalledProcessError, ValueError, KeyError, TypeError):
        result = None
    if result is None:
        print("GOALS LEGACY REPLACEMENT: UNPROVEN")
        sys.exit(1)
    print(json.dumps(result, sort_keys=True))
