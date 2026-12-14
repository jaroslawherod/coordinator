"""
How the fleet watcher learns that CI failed on the default branch of a repo
the domain owns, as watch_issues.py finds those repos. Each poll reads the
newest completed GitHub Actions runs on the repo's default branch with one
REST call per repo. It uses REST because GraphQL has its own rate limit,
which other sessions share.

A workflow's state is its newest completed run that ended red or green. Red
is a conclusion of failure, timed_out or startup_failure, and green is
success. A run that was cancelled or skipped, or ended any other way,
changes nothing. Runs from pull request events are left out, since a fork's
branch can have the default branch's name.

Each repo's record holds the run reported for each workflow that is red, so
a restarted watcher reports no run twice. A new red run of a workflow that
is still red is reported too, and a workflow that was red is reported once
when it turns green. The failed jobs are read only for a run about to be
reported.
"""
from __future__ import annotations

from urllib.parse import quote

from watch_prs import run_json

RED = {"failure", "timed_out", "startup_failure"}
GREEN = {"success"}
RUNS_PER_POLL = 100
JOBS_PER_RUN = 100
default_branches = {}


class ReadFailed(Exception):
    pass


def default_branch(slug):
    """The repo's default branch as GitHub reports it, and why GitHub did not give it. Either is None."""
    if slug in default_branches:
        return default_branches[slug], None
    data, failure = run_json("gh", "api", f"repos/{slug}")
    branch = data.get("default_branch") if isinstance(data, dict) else None
    if not branch:
        return None, failure or "GitHub's answer held no default branch"
    default_branches[slug] = branch
    return branch, None


def latest_runs(slug, branch):
    """Each workflow's newest completed run on the branch that ended red or green, by workflow id, and why
    GitHub did not give them. Either is None."""
    data, failure = run_json("gh", "api", f"repos/{slug}/actions/runs?branch={quote(branch, safe='')}"
                                          f"&status=completed&exclude_pull_requests=true&per_page={RUNS_PER_POLL}")
    runs = data.get("workflow_runs") if isinstance(data, dict) else None
    if not isinstance(runs, list):
        return None, failure or "GitHub's answer held no workflow runs"
    latest = {}
    for run in sorted(runs, key=lambda run: run["id"], reverse=True):
        from_pull_request = (run.get("event") or "").startswith("pull_request")
        if from_pull_request or run.get("head_branch") != branch or run.get("conclusion") not in RED | GREEN:
            continue
        latest.setdefault(str(run["workflow_id"]), run)
    return latest, None


def failed_jobs(slug, run_id):
    """The names of the run's jobs that ended red in their latest attempt, and why GitHub did not give
    them. Either is None."""
    data, failure = run_json("gh", "api", f"repos/{slug}/actions/runs/{run_id}/jobs?filter=latest&per_page={JOBS_PER_RUN}")
    jobs = data.get("jobs") if isinstance(data, dict) else None
    if not isinstance(jobs, list):
        return None, failure or "GitHub's answer held no jobs"
    return [job["name"] for job in jobs if job.get("conclusion") in RED], None


def red_workflows(record):
    red = record.get("red") if isinstance(record, dict) else None
    if not isinstance(red, dict):
        return {}
    return {workflow: entry for workflow, entry in red.items()
            if isinstance(entry, dict) and "run" in entry and "name" in entry}


def repo_lines(slug, red):
    """The repo's lines for this poll. Updates red, each red workflow's reported run."""
    branch, failure = default_branch(slug)
    if not branch:
        raise ReadFailed(failure)
    latest, failure = latest_runs(slug, branch)
    if latest is None:
        raise ReadFailed(failure)
    lines = []
    for workflow, run in sorted(latest.items(), key=lambda item: item[1]["id"]):
        reported = red.get(workflow)
        short_sha = (run.get("head_sha") or "")[:7]
        if run["conclusion"] in GREEN:
            if reported:
                lines.append(f"main green {slug} {reported['name']} · {short_sha}")
                del red[workflow]
            continue
        if reported and reported["run"] == run["id"]:
            continue
        jobs, failure = failed_jobs(slug, run["id"])
        if jobs is None:
            raise ReadFailed(failure)
        name = run.get("name") or run.get("path") or workflow
        lines.append(f"main red {slug} {short_sha} {name} · {', '.join(jobs) or 'no failed job listed'} · "
                     f"{run.get('html_url')}")
        red[workflow] = {"run": run["id"], "name": name}
    return lines


def default_branch_lines(slugs, seen):
    """The lines for this poll's red and green workflows, each repo's new record, and why each failed
    repo's read failed. A repo whose read failed keeps its record and prints nothing, so the next poll
    reads it again."""
    lines, records, failed = [], {}, {}
    for slug in sorted(slugs):
        record = seen.get(slug)
        red = red_workflows(record)
        try:
            new_lines = repo_lines(slug, red)
        except ReadFailed as error:
            failed[slug], records[slug] = str(error), record
            continue
        except Exception as error:
            failed[slug] = f"default branch CI read failed: {type(error).__name__}: {error}"[:300]
            records[slug] = record
            continue
        lines += new_lines
        records[slug] = {"red": red}
    return lines, {slug: record for slug, record in records.items() if record is not None}, failed
