"""
The live agent sessions that can hold a worktree: the ones herdr-core runs,
and the ones a delegate assignment record names for another runtime.
"""
import os
import subprocess
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.realpath(__file__)), "..", "..", "coordinator", "scripts"))
import assignments  # noqa: E402
import fleet  # noqa: E402
from check_error import CheckError  # noqa: E402

AGENT_PROGRAMS = ("claude", "codex")


def herdr_sessions():
    """Each agent session herdr-core runs, with its folder. [] when hc is not on PATH; None when hc is on
    PATH and could not be read."""
    if not fleet.hc_on_path():
        return []
    try:
        terminals = fleet.shared_terminals()
    except (CheckError, ValueError):
        return None
    sessions = []
    for listed, terminal in terminals:
        if terminal is None:
            continue
        argv = (terminal.get("foreground") or {}).get("argv") or []
        started_from_shell = bool(argv) and os.path.basename(argv[0]) in AGENT_PROGRAMS
        if not (fleet.runs_an_agent(listed) or started_from_shell):
            continue
        labels = terminal.get("labels") or {}
        cwd = (terminal.get("foreground") or {}).get("cwd") or terminal.get("cwd")
        sessions.append({
            "address": terminal.get("address") or listed["address"],
            "pid": (terminal.get("foreground") or {}).get("pid"),
            "name": terminal.get("name") or terminal["address"],
            "tab": labels.get("where") or "no tab",
            "cwd": os.path.realpath(cwd) if cwd else "",
            "inbox": labels.get("inbox.status") if labels.get("inbox.needs-you") else None,
        })
    return sessions


def live_sessions():
    """Live agent sessions across Herdr (when installed) and non-Herdr durable assignments.

    Returns None when herdr-core is installed (`hc` on PATH) and could not be read,
    so callers fail closed instead of removing an occupied worktree.
    """
    running_in_herdr = herdr_sessions()
    if running_in_herdr is None:
        return None
    sessions = list(running_in_herdr)
    seen_cwds = {s["cwd"] for s in sessions if s.get("cwd")}
    try:
        external_records = assignments.load_assignments(strict=True)
    except (OSError, ValueError):
        return None
    for record in external_records:
        if record.get("runtime") == "herdr" or not record.get("cwd"):
            continue
        real_cwd = os.path.realpath(record["cwd"])
        if not os.path.isdir(real_cwd) or real_cwd in seen_cwds:
            continue
        seen_cwds.add(real_cwd)
        sessions.append({
            "name": record["name"],
            "tab": record.get("tab_label") or record.get("runtime") or "external",
            "cwd": real_cwd,
            "inbox": None,
        })
    return sessions


def process_parents():
    """{pid: (parent pid, program)} for every process, from ps, or None when ps fails."""
    try:
        listed = subprocess.run(["ps", "-axo", "pid=,ppid=,comm="], capture_output=True, text=True, timeout=30)
    except (OSError, subprocess.TimeoutExpired):
        return None
    if listed.returncode != 0:
        return None
    parents = {}
    for line in listed.stdout.splitlines():
        fields = line.split(None, 2)
        if len(fields) >= 2 and fields[0].isdigit() and fields[1].isdigit():
            parents[fields[0]] = (fields[1], fields[2] if len(fields) == 3 else "")
    return parents


def live_agent_over(pid, parents, sessions):
    """The live agent session that runs pid or one of its ancestors, for a report row, or None.

    An agent session is a live session's process, or a process whose program is an agent program.
    """
    sessions_by_pid = {str(s["pid"]): s for s in sessions if s.get("pid")}
    current, seen = str(pid), set()
    while current in parents and current not in seen:
        seen.add(current)
        parent, program = parents[current]
        if current in sessions_by_pid:
            session = sessions_by_pid[current]
            return f"session {session['name']} in \"{session['tab']}\""
        if os.path.basename(program) in AGENT_PROGRAMS:
            return f"agent process {current} {os.path.basename(program)}"
        current = parent
    return None
