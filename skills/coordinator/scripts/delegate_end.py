#!/usr/bin/env python3
"""
End a delegate that has gone quiet, and resume it when something arrives.

  delegate_end.py --list-idle       your delegates quiet for a day or more
  delegate_end.py <agent>           end one of your delegates
  delegate_end.py --resume <agent>  bring an ended delegate back

Run it from the coordinator's terminal. Ending stops the delegate's Claude
Code or Codex process and removes its herdr-core terminal, which closes its tab. Its
worktree, branch, item in the notes and transcript stay, and so do the questions,
tasks and findings in its inbox. fleet_status.py keeps listing it, as ended. The record in
<state_dir>/ended/, named by its session id, holds what resuming
needs, with the text its terminal showed.

A delegate whose turn ended while a background task it started still runs counts as
idle. Ending it stops that task with the session.

How long a delegate has been quiet comes from its Claude Code transcript. A
Codex delegate has none these scripts read, so for one that is settled it is
the time herdr-core last saw its status change.

Ending refuses a delegate that is working, one stopped on a dialog, and one
that is not yours. It also refuses:

  quiet under a day, or no model response found in its transcript
                           pass --now to end it anyway
  items in its inbox       questions, tasks and open findings
  findings in its report   list entries under "## Findings" in its REPORT.md,
                           the file the fleet watcher reads, or a REPORT.md
                           that cannot be read
  no way to tell which     it shares its folder with another delegate, has no
  report is its own        fleet.brief label and has no report under the
                           briefs folder
                           The refusal lists all of these. Relay each question,
                           task and finding to the user in your own inbox,
                           leave a note for the owner of one outside your
                           domain, or close the ones already settled, then
                           pass --relayed

Resuming starts the same session in a new terminal and tab with the same
name and tab label, in the delegate's folder, with the delegate flags. It
runs the cap check first, since a resumed delegate counts toward your three.
Send the delegate its work afterwards. A Codex delegate resumes with
`codex resume <its Codex session id>` when its terminal had the label
codex.session, which codex_session_hook.py sets. Without that label the
refusal says how to resume it with `codex resume` in its folder.

Exit status: 0 done, 1 refused, 2 the command could not run.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import shlex
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import assignments  # noqa: E402
import config  # noqa: E402
import fleet  # noqa: E402
import inbox_state  # noqa: E402
import watch_agents  # noqa: E402
import watch_domain  # noqa: E402
from background_tasks import is_working  # noqa: E402
from delegate_resume import Refused, resume  # noqa: E402
from fleet import CheckError, age  # noqa: E402
from untrusted import one_line  # noqa: E402

THIS_SCRIPT = f"{fleet.SCRIPTS}/delegate_end.py"


def counted(count: int, noun: str) -> str:
    return f"{count} {noun}{'' if count == 1 else 's'}"


def report_holds(herd: fleet.Fleet, domain: str, agent: dict, name: str) -> tuple[str, list[str]]:
    """What the delegate's REPORT.md, found as the fleet watcher finds it, holds back from ending it: a few
    words for --list-idle and the refusal's lines. Both are empty when there is nothing to relay."""
    cwds = [member["agent"]["cwd"] for member in herd.members_of(domain)]
    cwd, brief = agent["cwd"], agent.get("brief")
    cwd_is_shared = cwds.count(cwd) > 1
    path, _ = watch_agents.report_mtime(cwd, watch_domain.watch_name(agent), cwd_is_shared, brief)
    if path is None:
        if brief or not cwd_is_shared:
            return "", []
        return "its report cannot be identified", [
            f"cannot tell which REPORT.md is {name}'s: it shares {cwd} with another delegate, its terminal has "
            "no fleet.brief label, and it has none under the briefs folder. Read the reports there"]
    entries = watch_agents.report_entries(path)
    if entries is None:
        return "its report cannot be read", [f"{name}'s report cannot be read, so its findings are unknown: {path}"]
    findings = entries.get("findings", [])
    if not findings:
        return "", []
    summary = f"its report lists {counted(len(findings), 'finding')}"
    return summary, [f"{name}'s report lists {counted(len(findings), 'finding')}, in {path}:",
                     *(f"  finding: {finding}" for finding in findings)]


def _idle_phrase(hours: int) -> str:
    return "a day" if hours == 24 else "1 hour" if hours == 1 else f"{hours} hours"


def list_idle(herd: fleet.Fleet, domain: str, now: dt.datetime) -> int:
    effective = config.effective_config(domain)
    if domain in set(effective["keep_running"]):
        print(f"{domain} is in keep_running, so its delegates are not ended.")
        return 0
    inbox_enabled = effective["inbox"] != "off"
    idle_hours = effective["idle_hours"]
    idle_window = dt.timedelta(hours=idle_hours)
    rows = []
    for member in herd.members_of(domain):
        agent = member["agent"]
        if agent["status"] == "blocked" or is_working(agent):
            continue
        since = fleet.quiet_since(agent, now)
        if since is None or now - since < idle_window:
            continue
        items = sum(count for count, _ in inbox_state.inbox_items(agent)) if inbox_enabled else 0
        name = agent.get("name") or agent["address"]
        report_summary = report_holds(herd, domain, agent, name)[0]
        held = [f"its inbox holds {counted(items, 'item')}"] if items else []
        held += [report_summary] if report_summary else []
        rows.append((since, name, member["task"], " and ".join(held)))
    if not rows:
        print(f"No delegate of yours has been quiet for {_idle_phrase(idle_hours)}.")
        return 0
    print(f"Quiet for {_idle_phrase(idle_hours)} or more: {len(rows)} of your delegates. End each with:")
    for since, name, task, held in sorted(rows):
        relay = f"   {held}: relay first, then add --relayed" if held else ""
        print(f"  {THIS_SCRIPT} {shlex.quote(name)}   # [{one_line(task)}] quiet {age(since, now)}{relay}")
    print("Each keeps its worktree, branch and item in the notes. Resume one with --resume <agent> "
          "when a review, an answer or a check result arrives for it. A Codex one without a codex.session label is "
          "resumed with `codex resume` in its folder.")
    return 0


def refuse_unrelayed(herd: fleet.Fleet, domain: str, agent: dict, name: str, *, inbox_enabled: bool = True) -> None:
    """Refuse while the delegate's inbox or report holds something to relay, listing all of it at once."""
    held = []
    items = inbox_state.inbox_items(agent) if inbox_enabled else []
    if items:
        held += [f"{name}'s inbox holds {counted(sum(count for count, _ in items), 'item')}:", *(f"  {one_line(line, 300)}" for _, line in items)]
    held += report_holds(herd, domain, agent, name)[1]
    if held:
        listed = "\n".join(held)
        where = "in your own inbox" if inbox_enabled else "in your reply and your notes"
        raise Refused(f"{listed}\nRelay each question, task and finding to the user {where}, leave a note "
                      "for the owner of a finding outside your domain, or close the ones already settled, then "
                      "pass --relayed")


def write_record(path: Path, record: dict) -> None:
    """The record holds what the terminal showed, so only the user can read it."""
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(path.parent, 0o700)
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
    with os.fdopen(descriptor, "w", encoding="utf-8") as opened:
        os.fchmod(opened.fileno(), 0o600)
        opened.write(json.dumps(record, indent=1))


def end(herd: fleet.Fleet, domain: str, target: str, now: dt.datetime, relayed: bool, end_now: bool) -> int:
    effective = config.effective_config(domain)
    if domain in set(effective["keep_running"]):
        raise Refused(f"the user chose to keep {domain}'s delegates running")
    idle_window = dt.timedelta(hours=effective["idle_hours"])
    member = next(
        (m for m in herd.members_of(domain) if target in (m["agent"].get("name"), m["agent"]["address"])), None
    )
    if member is None:
        raise Refused(f"{target} is not a live delegate of {domain}; only its own coordinator ends a delegate")
    agent, task = member["agent"], member["task"]
    name = agent.get("name") or fleet.session_of(agent)[:fleet.SHORT_SESSION_ID]
    if is_working(agent):
        raise Refused(f"{name} is working")
    if agent["status"] == "blocked":
        raise Refused(f"{name} is stopped on a dialog or a question, which is the user's to answer")
    since = fleet.quiet_since(agent, now)
    if since is None and not end_now:
        where = ("no settled status from its Codex session" if agent.get("program") == fleet.CODEX
                 else f"no model response found in {name}'s transcript")
        raise Refused(f"{where}, so how long it has been quiet is unknown; "
                      "pass --now to end it anyway")
    if since is not None and now - since < idle_window and not end_now:
        raise Refused(f"{name} responded {age(since, now)} ago, under {_idle_phrase(effective['idle_hours'])}; pass --now to end it anyway")
    if not relayed:
        refuse_unrelayed(herd, domain, agent, name, inbox_enabled=effective["inbox"] != "off")

    fleet.check_runtime(agent.get("runtime"))
    slug, branch, _, _ = fleet.repo_of(agent["cwd"], herd.checkouts)
    session_id = fleet.session_of(agent)
    terminal_text = fleet.run(["hc", "read", "--lines", "80", agent["address"]])
    existing = (assignments.find_assignment(session=session_id) if session_id else None) or {}
    terminal_info = fleet.terminal_or_none(agent["address"]) or {}
    terminal_labels = terminal_info.get("labels") or {}
    tab_label = agent["tab_label"] or existing.get("tab_label") or f"{domain} [{task}]"
    record = dict(
        name=name, task=task, domain=domain, tab_label=tab_label, session=session_id,
        program=agent["program"], brief=existing.get("brief") or agent.get("brief"),
        model=existing.get("model") or agent.get("model") or terminal_labels.get("fleet.model"),
        effort=existing.get("effort") or agent.get("effort") or terminal_labels.get("fleet.effort"),
        cwd=agent["cwd"], repo=slug, branch=branch, ended_at=now.isoformat(),
        quiet_since=since.isoformat() if since else None, terminal_text=terminal_text,
        session_made_by_fleet=terminal_labels.get("fleet.session") == session_id,
        codex_session=terminal_labels.get("codex.session") if agent["program"] == fleet.CODEX else None,
    )
    if not record["session"]:
        raise CheckError(f"no session id found for {name}, so it could not be resumed. To end it anyway, run "
                         f"`hc kill {agent['address']}`, then `hc rm {agent['address']}`")
    path = fleet.ended_record_path(record["session"])
    write_record(path, record)
    try:
        fleet.end_terminal(agent["address"])
    except CheckError as error:
        if any(fleet.session_of(a) == record["session"] for a in fleet.load_agents()):
            path.unlink()
            raise CheckError(f"{name} still runs, so it was not ended: {error}")
        print(f"{name}'s session ended, but its terminal record stayed: {error}")
    assignments.remove_assignment(record["session"], expected_address=agent["address"])
    stopped = f" Its leftover tasks stopped with it ({one_line(agent['still_running'])})." if agent.get("still_running") else ""
    if agent.get("program") != fleet.CODEX or record["codex_session"]:
        how_to_resume = f"\n  {THIS_SCRIPT} --resume {name}"
    elif record["session_made_by_fleet"]:
        how_to_resume = f" `codex resume` in {agent['cwd']}, picking its session from the list"
    else:
        how_to_resume = f" `codex resume {record['session']}` in {agent['cwd']}"
    print(f"ended {name}.{stopped} Its worktree, branch and item in the notes stay. Resume it with:{how_to_resume}")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("agent", nargs="?", help="the delegate's name or terminal address")
    parser.add_argument("--list-idle", action="store_true", help="list your delegates quiet for a day or more")
    parser.add_argument("--resume", action="store_true", help="resume the ended delegate")
    parser.add_argument("--relayed", action="store_true",
                        help="its inbox's questions, tasks and findings, and its report's findings, are relayed or settled")
    parser.add_argument("--now", action="store_true", help="end it though it responded within the last day")
    args = parser.parse_args()
    if not args.list_idle and not args.agent:
        parser.error("name a delegate, or pass --list-idle")

    try:
        herd = fleet.Fleet()
        domain = herd.own_domain()
        now = dt.datetime.now(dt.timezone.utc)
        if args.list_idle:
            return list_idle(herd, domain, now)
        if args.resume:
            return resume(herd, domain, args.agent)
        return end(herd, domain, args.agent, now, args.relayed, args.now)
    except Refused as refusal:
        print(f"REFUSED  {refusal}")
        return 1
    except (CheckError, OSError, KeyError, ValueError, subprocess.TimeoutExpired) as error:
        print(f"delegate_end: could not run: {type(error).__name__}: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
