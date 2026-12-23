"""
Whether a watcher's exit can still wake the Claude Code session that started it.
"""

import os
import signal
import subprocess
import sys

import fleet
from restart_screen import dialog_on_screen

COMMAND_TIMEOUT_SECONDS = 60


def started_with_trailing_ampersand():
    """A trailing & leaves the process with SIGINT ignored, then orphaned once its shell exits."""
    detached = os.getppid() == 1 or signal.getsignal(signal.SIGINT) == signal.SIG_IGN
    return os.environ.get("CLAUDECODE") == "1" and detached


def parent_shell_gone():
    """Claude Code quit or its Bash wrapper died. Claude Code reports a background task as ended
    when the wrapper dies, so the owner is not messaged: after a quit its terminal holds a plain shell."""
    return os.environ.get("CLAUDECODE") == "1" and os.getppid() == 1


def tell_owner_it_stopped(owner):
    message = ("fleet_watch.py stopped: it was started with a trailing & or lost its parent shell, "
               "so its exit cannot wake this session. Nothing is watching the fleet. "
               "Start it again with Bash run_in_background and no &.")
    print(message, file=sys.stderr, flush=True)
    if owner:
        try:
            dialog = dialog_on_screen(None, fleet.read_screen(owner, 0))
            if dialog:
                print(f"Not sent to {owner}: it shows \"{dialog}\", which the user answers.", file=sys.stderr)
                return
            status = ((fleet.terminal_or_none(owner) or {}).get("status") or {}).get("state")
        except (fleet.CheckError, ValueError):
            status = None
        try:
            subprocess.run(["hc", "send", *fleet.if_still(status), owner, message], capture_output=True,
                           timeout=COMMAND_TIMEOUT_SECONDS)
        except (OSError, subprocess.TimeoutExpired):
            pass
